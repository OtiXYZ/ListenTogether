import Foundation
import Network
import OSLog

/// Serves the bundled interface on loopback and proxies JSON/media API calls.
/// The native URLSession owns the server's HttpOnly login cookie; page scripts
/// never receive that cookie or make cross-origin credentialed requests.
final class LocalAppServer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private struct ClientRequest {
        let method: String
        let target: String
        let headers: [String: String]
        let body: Data
    }

    private final class ProxyClient {
        let connection: NWConnection
        var responseStarted = false

        init(connection: NWConnection) { self.connection = connection }
    }

    private enum ListenerPhase { case idle, starting, ready, waiting, stopping, restarting }

    private let queue = DispatchQueue(label: "xyz.otisuki.tongpin.local-http")
    private let logger = Logger(subsystem: "xyz.otisuki.tongpin", category: "LocalAppServer")
    private let assetsURL: URL
    private let remoteBaseURL: URL
    private var session: URLSession!
    // Listener state is confined to queue. The session and cookies survive a rebind.
    private var listener: NWListener?
    private var boundPort: NWEndpoint.Port?
    private var listenerPhase = ListenerPhase.idle
    private var readyWaiters: [CheckedContinuation<URL, Error>] = []
    private var clients: [Int: ProxyClient] = [:]
    private var taskByConnection: [ObjectIdentifier: URLSessionDataTask] = [:]
    private let clientsLock = NSLock()

    init(assetsURL: URL, remoteBaseURL: URL) {
        self.assetsURL = assetsURL
        self.remoteBaseURL = remoteBaseURL
        super.init()
        let delegateConfiguration = URLSessionConfiguration.default
        delegateConfiguration.httpShouldSetCookies = true
        delegateConfiguration.httpCookieAcceptPolicy = .always
        delegateConfiguration.requestCachePolicy = .reloadIgnoringLocalCacheData
        delegateConfiguration.timeoutIntervalForRequest = 20
        delegateConfiguration.timeoutIntervalForResource = 120
        self.session = URLSession(configuration: delegateConfiguration, delegate: self, delegateQueue: nil)
    }

    func start() async throws -> URL {
        try await ensureListener(rebind: false)
    }

    func recover() async throws {
        _ = try await ensureListener(rebind: true)
    }

    private func ensureListener(rebind: Bool) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                if !rebind, self.listenerPhase == .ready, let port = self.boundPort {
                    continuation.resume(returning: self.localURL(port))
                    return
                }
                self.readyWaiters.append(continuation)
                guard self.readyWaiters.count == 1 else { return }
                if let listener = self.listener {
                    self.listenerPhase = .restarting
                    listener.cancel()
                } else {
                    self.bindListener()
                }
            }
        }
    }

    private func localURL(_ port: NWEndpoint.Port) -> URL {
        URL(string: "http://127.0.0.1:\(port.rawValue)/music/")!
    }

    private func bindListener() {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: boundPort ?? .any)
        do {
            let listener = try NWListener(using: parameters)
            self.listener = listener
            listenerPhase = .starting
            listener.stateUpdateHandler = { [weak self, weak listener] state in
                guard let self, let listener, self.listener === listener else { return }
                self.listenerStateChanged(state, listener: listener)
            }
            listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
            listener.start(queue: queue)
            queue.asyncAfter(deadline: .now() + .seconds(5)) { [weak self, weak listener] in
                guard let self, let listener, self.listener === listener,
                      self.listenerPhase == .starting else { return }
                self.listenerPhase = .stopping
                self.finishListening(.failure(URLError(.timedOut)))
                listener.cancel()
            }
        } catch {
            finishListening(.failure(error))
        }
    }

    private func listenerStateChanged(_ state: NWListener.State, listener: NWListener) {
        switch state {
        case .ready:
            guard listenerPhase == .starting || listenerPhase == .waiting,
                  let port = listener.port else { return }
            boundPort = port
            listenerPhase = .ready
            finishListening(.success(localURL(port)))
        case .waiting:
            if listenerPhase == .ready { listenerPhase = .waiting }
        case .failed(let error):
            logger.error("Loopback listener failed")
            if listenerPhase != .restarting {
                listenerPhase = .stopping
                finishListening(.failure(error))
            }
            listener.cancel()
        case .cancelled:
            let restart = listenerPhase == .restarting
            self.listener = nil
            listenerPhase = .idle
            if restart { bindListener() }
            else { finishListening(.failure(URLError(.cannotConnectToHost))) }
        default: break
        }
    }

    private func finishListening(_ result: Result<URL, Error>) {
        let waiters = readyWaiters
        readyWaiters.removeAll()
        for waiter in waiters { waiter.resume(with: result) }
    }

    private func accept(_ connection: NWConnection) {
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection, state == .cancelled else { return }
            self.cancelProxy(for: connection)
        }
        connection.start(queue: queue)
        receive(connection, buffer: Data())
    }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self, weak connection] data, _, complete, error in
            guard let self, let connection else { return }
            var accumulated = buffer
            if let data { accumulated.append(data) }
            if let request = self.parse(accumulated) {
                self.handle(request, over: connection)
            } else if error == nil, !complete, accumulated.count <= 1_100_000 {
                self.receive(connection, buffer: accumulated)
            } else {
                self.reply(status: 400, contentType: "text/plain", body: Data(), over: connection)
            }
        }
    }

    private func parse(_ data: Data) -> ClientRequest? {
        guard let boundary = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        guard let header = String(data: data[..<boundary.lowerBound], encoding: .utf8) else { return nil }
        let lines = header.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ")
        guard parts.count == 3, parts[2].hasPrefix("HTTP/1."),
              ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].contains(String(parts[0])) else {
            return ClientRequest(method: "INVALID", target: "/", headers: [:], body: Data())
        }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            headers[String(line[..<colon]).lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let length = Int(headers["content-length"] ?? "0") ?? -1
        guard (0...1_000_000).contains(length) else {
            return ClientRequest(method: "INVALID", target: "/", headers: [:], body: Data())
        }
        let bodyStart = boundary.upperBound
        guard data.count >= bodyStart + length else { return nil }
        return ClientRequest(method: String(parts[0]), target: String(parts[1]), headers: headers,
                             body: data.subdata(in: bodyStart..<(bodyStart + length)))
    }

    private func handle(_ request: ClientRequest, over connection: NWConnection) {
        guard request.method != "INVALID",
              let components = URLComponents(string: request.target),
              let path = components.percentEncodedPath.isEmpty ? Optional("/music/") : Optional(components.percentEncodedPath),
              !path.contains("%") && !path.contains("\\") else {
            reply(status: 400, contentType: "text/plain", body: Data(), over: connection)
            return
        }
        let finalSegment = path.split(separator: "/").last.map(String.init) ?? ""
        if path.hasPrefix("/music/api/") {
            proxy(request, path: path, query: components.percentEncodedQuery, over: connection)
        } else if path == "/music/" || path == "/music" || !finalSegment.contains(".") {
            serve("music.html", method: request.method, over: connection)
        } else if path.hasPrefix("/music/") {
            let relative = String(path.dropFirst("/music/".count))
            serve(relative, method: request.method, over: connection)
        } else {
            reply(status: 404, contentType: "text/plain", body: Data(), over: connection)
        }
    }

    private func serve(_ relative: String, method: String, over connection: NWConnection) {
        let pieces = relative.split(separator: "/")
        guard !relative.hasPrefix("/"), !pieces.contains(".."), !pieces.contains("."),
              let mime = Self.mimeType(relative) else {
            reply(status: 404, contentType: "text/plain", body: Data(), over: connection)
            return
        }
        let file = assetsURL.appending(path: relative).standardizedFileURL
        guard file.path.hasPrefix(assetsURL.standardizedFileURL.path + "/"),
              let data = try? Data(contentsOf: file) else {
            reply(status: 404, contentType: "text/plain", body: Data(), over: connection)
            return
        }
        reply(status: 200, contentType: mime, body: method == "HEAD" ? Data() : data,
              extraHeaders: ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"], over: connection)
    }

    private func proxy(_ request: ClientRequest, path: String, query: String?, over connection: NWConnection) {
        guard var components = URLComponents(url: remoteBaseURL, resolvingAgainstBaseURL: false) else {
            reply(status: 502, contentType: "text/plain", body: Data(), over: connection)
            return
        }
        let apiPath = String(path.dropFirst("/music".count))
        let mount = remoteBaseURL.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if mount.isEmpty {
            components.percentEncodedPath = apiPath
        } else if mount == "music" {
            components.percentEncodedPath = "/music" + apiPath
        } else {
            components.percentEncodedPath = "/" + mount + apiPath
        }
        components.percentEncodedQuery = query
        guard let url = components.url else {
            reply(status: 400, contentType: "text/plain", body: Data(), over: connection)
            return
        }
        var upstream = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
        upstream.httpMethod = request.method
        if !request.body.isEmpty { upstream.httpBody = request.body }
        for name in ["accept", "content-type", "range"] {
            if let value = request.headers[name] { upstream.setValue(value, forHTTPHeaderField: name) }
        }
        if apiPath == "/api/song-recognition", request.method == "POST" {
            upstream.setValue(request.headers["x-audd-consent"], forHTTPHeaderField: "X-AudD-Consent")
        }
        upstream.setValue(remoteBaseURL.origin, forHTTPHeaderField: "Origin")
        upstream.setValue(remoteBaseURL.absoluteString, forHTTPHeaderField: "Referer")
        upstream.setValue("application/json, text/event-stream, */*", forHTTPHeaderField: "Accept")
        if path.hasSuffix("/api/room/events") { upstream.timeoutInterval = 86_400 }
        let task = session.dataTask(with: upstream)
        let identifier = ObjectIdentifier(connection)
        clientsLock.lock()
        clients[task.taskIdentifier] = ProxyClient(connection: connection)
        taskByConnection[identifier] = task
        clientsLock.unlock()
        task.resume()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        clientsLock.lock()
        let client = clients[dataTask.taskIdentifier]
        client?.responseStarted = true
        clientsLock.unlock()
        guard let client else { completionHandler(.cancel); return }
        let headers = Self.responseHeaders(http)
        send(Data("HTTP/1.1 \(http.statusCode) \(Self.reason(http.statusCode))\r\n\(headers)\r\n".utf8), to: client.connection)
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        clientsLock.lock()
        let client = clients[dataTask.taskIdentifier]
        clientsLock.unlock()
        guard let client else { return }
        let prefix = Data(String(data.count, radix: 16).utf8) + Data("\r\n".utf8)
        send(prefix + data + Data("\r\n".utf8), to: client.connection)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        clientsLock.lock()
        let client = clients.removeValue(forKey: task.taskIdentifier)
        if let client { taskByConnection.removeValue(forKey: ObjectIdentifier(client.connection)) }
        clientsLock.unlock()
        guard let client else { return }
        if !client.responseStarted {
            let code = (error as? URLError)?.code
            logger.error("Upstream request failed before response (URL error \(code?.rawValue ?? 0, privacy: .public))")
            let failure: (status: Int, code: String, message: String)
            switch code {
            case .timedOut: failure = (504, "upstream-timeout", "同频服务器响应超时，请稍后重试。")
            case .notConnectedToInternet: failure = (503, "offline", "当前没有网络连接。请检查网络后重试。")
            default: failure = (502, "upstream-unavailable", "暂时无法连接同频服务器，请稍后重试。")
            }
            let body = (try? JSONSerialization.data(withJSONObject: ["error": ["code": failure.code, "message": failure.message]])) ?? Data()
            reply(status: failure.status, contentType: "application/json", body: body, over: client.connection)
        } else if error == nil {
            client.connection.send(content: Data("0\r\n\r\n".utf8), completion: .contentProcessed { _ in client.connection.cancel() })
        } else {
            client.connection.cancel()
        }
    }

    private func cancelProxy(for connection: NWConnection) {
        let id = ObjectIdentifier(connection)
        clientsLock.lock()
        let task = taskByConnection.removeValue(forKey: id)
        if let task { clients.removeValue(forKey: task.taskIdentifier) }
        clientsLock.unlock()
        task?.cancel()
    }

    private func send(_ data: Data, to connection: NWConnection) {
        connection.send(content: data, completion: .contentProcessed { error in if error != nil { connection.cancel() } })
    }

    private func reply(status: Int, contentType: String, body: Data, extraHeaders: [String: String] = [:], over connection: NWConnection) {
        var headers = ["Content-Type": contentType, "Content-Length": String(body.count), "Connection": "close"]
        headers.merge(extraHeaders) { _, new in new }
        let fields = headers.map { "\($0.key): \($0.value)\r\n" }.joined()
        let response = Data("HTTP/1.1 \(status) \(Self.reason(status))\r\n\(fields)\r\n".utf8) + body
        connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
    }

    private static func responseHeaders(_ response: HTTPURLResponse) -> String {
        var values = ["Transfer-Encoding: chunked", "Connection: close", "Cache-Control: no-store", "X-Content-Type-Options: nosniff"]
        for key in ["Content-Type", "Content-Range", "Accept-Ranges", "WWW-Authenticate"] {
            if let value = response.value(forHTTPHeaderField: key), !value.contains("\r"), !value.contains("\n") {
                values.append("\(key): \(value)")
            }
        }
        return values.joined(separator: "\r\n") + "\r\n"
    }

    private static func reason(_ status: Int) -> String {
        switch status {
        case 200: return "OK"; case 201: return "Created"; case 202: return "Accepted"
        case 204: return "No Content"; case 206: return "Partial Content"; case 301: return "Moved Permanently"
        case 302: return "Found"; case 304: return "Not Modified"; case 400: return "Bad Request"
        case 401: return "Unauthorized"; case 403: return "Forbidden"; case 404: return "Not Found"
        case 405: return "Method Not Allowed"; case 409: return "Conflict"; case 413: return "Payload Too Large"
        case 429: return "Too Many Requests"; case 500: return "Internal Server Error"; case 502: return "Bad Gateway"
        case 503: return "Service Unavailable"; case 504: return "Gateway Timeout"; default: return "Response"
        }
    }

    private static func mimeType(_ path: String) -> String? {
        switch URL(fileURLWithPath: path).pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"; case "js": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"; case "json": return "application/json"
        case "txt": return "text/plain; charset=utf-8"; case "svg": return "image/svg+xml"
        case "png": return "image/png"; case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"; case "woff": return "font/woff"; case "woff2": return "font/woff2"
        case "wasm": return "application/wasm"; default: return nil
        }
    }
}

private extension URL {
    var origin: String { "\(scheme ?? "https")://\(host ?? "otisuki.xyz")\(port.map { ":\($0)" } ?? "")" }
}
