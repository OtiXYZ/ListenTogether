import Foundation

struct NativeLobbyRoom: Identifiable {
    let id: String
    let name: String
    let requiresCode: Bool
    let onlineCount: Int

    init?(_ row: [String: Any]) {
        guard let id = row["id"] as? String, UUID(uuidString: id) != nil,
              let name = row["name"] as? String, !name.isEmpty,
              let requiresCode = row["requiresCode"] as? Bool,
              let count = row["onlineCount"] as? Int, count >= 0 else { return nil }
        self.id = id
        self.name = name
        self.requiresCode = requiresCode
        self.onlineCount = count
    }
}

struct NativeRoomJoin {
    let code: String
    let expectedRoomId: String?

    var body: [String: Any] {
        var data: [String: Any] = ["action": "join", "code": code]
        if let expectedRoomId { data["expectedRoomId"] = expectedRoomId }
        return data
    }

    static func validCode(_ code: String) -> Bool {
        code.range(of: #"^[^\p{C}\p{Z}]{4,64}\z"#, options: .regularExpression) != nil
    }

    // Accept a code, a link or the full message copied from the share sheet.
    // A malformed link must never fall back to a code-only join.
    static func parse(_ input: String) -> Self? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        let links = text.split(whereSeparator: \.isWhitespace).filter {
            $0.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*://"#, options: .regularExpression) != nil
        }
        if links.isEmpty {
            return validCode(text) ? Self(code: text, expectedRoomId: nil) : nil
        }
        guard links.count == 1, let url = URLComponents(string: String(links[0])),
              url.scheme == "https", url.user == nil, url.password == nil, url.port == nil || url.port == 443,
              let host = url.host,
              (host == "music.otisuki.xyz" && url.path == "/join.html")
                || (["otisuki.xyz", "music-direct.otisuki.xyz"].contains(host) && url.path == "/music/join.html"),
              let raw = url.percentEncodedFragment ?? url.percentEncodedQuery else { return nil }
        let query = raw.replacingOccurrences(of: "+", with: "%20")
        guard let items = URLComponents(string: "?" + query)?.queryItems,
              Set(items.map(\.name)).count == items.count else { return nil }
        let room = items.first { $0.name == "room" }
        if let room, UUID(uuidString: room.value ?? "") == nil { return nil }
        if let field = items.first(where: { $0.name == "code" }) {
            guard let code = field.value?.precomposedStringWithCanonicalMapping, validCode(code) else { return nil }
            return Self(code: code, expectedRoomId: room?.value)
        }
        guard let id = room?.value else { return nil }
        return Self(code: "", expectedRoomId: id)
    }
}

func nativeRoomInviteText(roomId: String, name: String, code: String) -> String {
    var params = URLComponents()
    var fields = [URLQueryItem(name: "room", value: roomId), URLQueryItem(name: "name", value: name)]
    if !code.isEmpty { fields.insert(URLQueryItem(name: "code", value: code), at: 0) }
    params.queryItems = fields
    // URLSearchParams readers treat literal plus signs as spaces.
    let fragment = (params.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
    let link = "https://music.otisuki.xyz/join.html#" + fragment
    return "来同频一起听「\(name)」\n\(link)" + (code.isEmpty ? "" : "\n房间口令：\(code)")
}
