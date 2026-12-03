import Foundation
import SwiftUI

private let nativeReasonLabels = [
    "favorite": "来自收藏歌手", "playlist": "来自歌单歌手", "editorial": "同频精选",
    "favorite-track": "你收藏的歌", "solo-track": "最近独听过", "solo-repeat": "独听时反复播放",
    "solo-transition": "你曾接着听", "album-next": "同专辑后续曲目", "solo-artist": "最近独听的歌手",
    "playlist-track": "来自你的歌单", "playlist-neighbor": "和喜欢的歌收在同一张歌单",
    "playlist-neighbor-artist": "来自相关歌单中的歌手", "similar-track": "相似歌曲",
    "shared-seeds": "符合多首歌的偏好", "chart": "来自热歌榜"
]

func nativeRecommendationReason(_ item: [String: Any]) -> String? {
    guard let kind = item["discoveryReason"] as? String, let label = nativeReasonLabels[kind] else { return nil }
    guard let detail = item["reasonDetail"] as? String, !detail.isEmpty else { return label }
    switch kind {
    case "chart": return detail
    case "solo-transition": return "你曾在《\(detail)》之后播放"
    case "similar-track", "shared-seeds":
        return "和《\(detail)》相似" + ((item["alsoReason"] as? String).map { " · " + $0 } ?? "")
    default: return "\(label) · \(detail)"
    }
}

func nativeRoomInviteText(roomId: String, name: String, code: String) -> String {
    var params = URLComponents()
    params.queryItems = [URLQueryItem(name: "code", value: code), URLQueryItem(name: "room", value: roomId),
                         URLQueryItem(name: "name", value: name)]
    var url = URLComponents()
    url.scheme = "https"
    url.host = "otisuki.xyz"
    url.path = "/music/join.html"
    // URLSearchParams readers treat literal plus signs as spaces.
    url.percentEncodedFragment = params.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    guard let link = url.url else { return "来同频一起听「\(name)」\n房间口令：\(code)" }
    return "来同频一起听「\(name)」\n\(link.absoluteString)\n房间口令：\(code)"
}

struct NativeRoomInviteView: View {
    @ObservedObject var model: NativeAppModel
    let roomId: String
    let palette: NativeTheme
    @State private var entering = false
    @State private var code = ""
    @State private var message = ""
    @State private var pending = false

    var body: some View {
        if let known = model.roomInviteCode {
            ShareLink(item: nativeRoomInviteText(roomId: roomId, name: model.roomName, code: known)) {
                Label("分享房间邀请", systemImage: "square.and.arrow.up")
            }.buttonStyle(NativeActionStyle(palette: palette)).accessibilityIdentifier("room.invite.share")
        } else if entering {
            VStack(alignment: .leading) {
                SecureField("当前房间口令", text: $code).textFieldStyle(.roundedBorder)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().accessibilityIdentifier("room.invite.code")
                if !message.isEmpty { Text(message).font(.caption).foregroundStyle(palette.muted) }
                HStack {
                    Button(pending ? "正在核对…" : "核对口令") {
                        let input = code.trimmingCharacters(in: .whitespacesAndNewlines)
                        pending = true
                        Task {
                            defer { pending = false }
                            do { try await model.verifyRoomInvite(input, roomId: roomId); code = "" }
                            catch { message = error.localizedDescription }
                        }
                    }.disabled(pending || code.isEmpty).accessibilityIdentifier("room.invite.verify")
                    Button("取消") { code = ""; message = ""; entering = false }.disabled(pending)
                }.frame(minHeight: 44)
            }
        } else {
            Button { entering = true } label: { Label("输入口令以分享房间", systemImage: "square.and.arrow.up") }
                .buttonStyle(NativeActionStyle(palette: palette)).accessibilityIdentifier("room.invite.enter")
        }
    }
}

struct NativeRoomSuggestionsView: View {
    @ObservedObject var model: NativeAppModel
    let roomId: String
    let palette: NativeTheme
    @State private var rows: [MusicTrack] = []
    @State private var reasons: [String: String] = [:]
    @State private var receipt: String?
    @State private var loadedKey: [String] = []
    @State private var reload = 0
    @State private var pending = false

    private var key: [String] {
        let queued = model.roomTracks.map(\.id).filter { $0 != model.current?.id }
        guard roomId == model.roomId, queued.count <= 1, !model.roomConnectionLost, !model.recoveringRoomSync else { return [] }
        return [roomId, model.current?.id ?? "", String(reload)] + queued + ["recent"] + model.recentRoomTracks.prefix(3).map(\.id)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let receipt, loadedKey == key, !rows.isEmpty {
                Text("点歌建议").font(.headline)
                ForEach(rows) { track in
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(track.title).font(.subheadline.bold())
                            Text([track.artist, reasons[track.id]].compactMap { $0 }.joined(separator: " · "))
                                .font(.caption).foregroundStyle(palette.muted)
                        }
                        Spacer()
                        Button("点这首") {
                            guard !pending, loadedKey == key else { return }
                            pending = true
                            Task {
                                defer { pending = false }
                                do { try await model.enqueueRoomSelection(track, from: roomId, receipt: ["suggestionId": receipt]) }
                                catch {
                                    if model.roomId == roomId {
                                        model.errorMessage = error.localizedDescription
                                        reload += 1
                                    }
                                }
                            }
                        }.disabled(pending || model.isQueued(track)).accessibilityIdentifier("room.suggest." + track.id)
                    }.frame(minHeight: 44)
                }
            }
        }.task(id: key) {
            let requestKey = key
            rows = []; receipt = nil; loadedKey = []
            guard !requestKey.isEmpty else { return }
            do {
                let value = try await model.request(model.scoped("/api/room-suggestions"), timeout: 10)
                guard !Task.isCancelled, key == requestKey, let token = value["suggestionId"] as? String,
                      let tracks = value["tracks"] as? [[String: Any]] else { return }
                rows = tracks.compactMap(MusicTrack.init)
                var parsed: [String: String] = [:]
                for row in tracks {
                    if let id = row["id"] as? String { parsed[id] = row["reason"] as? String }
                }
                reasons = parsed; loadedKey = requestKey; receipt = token
            } catch { /* Older servers and unavailable suggestions leave the normal room queue visible. */ }
        }
    }
}

private struct NativeRecapEntry: Identifiable {
    let id: Int, sessionId: Int, ordinal: Int
    let started: Date, sessionStart: Date
    let track: MusicTrack
    init?(_ value: [String: Any]) {
        guard let id = value["sequence"] as? Int, let sessionId = value["sessionId"] as? Int,
              let ordinal = value["ordinal"] as? Int, let start = value["startedAt"] as? Double,
              let sessionStart = value["sessionStartedAt"] as? Double, let track = MusicTrack(value["track"]) else { return nil }
        self.id = id; self.sessionId = sessionId; self.ordinal = ordinal; self.track = track
        self.started = Date(timeIntervalSince1970: start / 1000)
        self.sessionStart = Date(timeIntervalSince1970: sessionStart / 1000)
    }
}

struct NativeRoomRecapsView: View {
    @ObservedObject var model: NativeAppModel
    let roomId: String
    @Environment(\.dismiss) private var dismiss
    @State private var entries: [NativeRecapEntry] = []
    @State private var expanded = Set<Int>()
    @State private var before: Int?
    @State private var loading = false
    @State private var placing = false
    @State private var status = ""
    @State private var failedLoadWasOlder: Bool?

    private static let format: Date.FormatStyle = {
        var format = Date.FormatStyle(date: .numeric, time: .shortened, locale: Locale(identifier: "zh_CN"))
        format.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        return format
    }()
    private var sections: [(id: Int, rows: [NativeRecapEntry])] {
        Dictionary(grouping: entries, by: \.sessionId).map { (id: $0.key, rows: Array($0.value.reversed())) }.sorted { $0.id > $1.id }
    }

    var body: some View {
        NavigationStack {
            List {
                Text("按房间开播顺序记录。停止播放满 30 分钟后，再开播会另起一场。时间为北京时间。").font(.footnote).foregroundStyle(.secondary)
                ForEach(sections, id: \.id) { section in
                    DisclosureGroup(isExpanded: Binding(get: { expanded.contains(section.id) }, set: { on in
                        if on { expanded.insert(section.id) } else { expanded.remove(section.id) }
                    })) {
                        ForEach(section.rows) { entry in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text("\(entry.ordinal). \(entry.track.title)")
                                    Text("\(entry.started.formatted(Self.format)) · \(entry.track.artist) · \(entry.track.requestedBy.map { $0 + " 点歌" } ?? "点歌人未记录")")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(model.isQueued(entry.track) ? "已在播放列表" : model.usesRandomRoomPool ? "加入点歌池" : "加入队列") {
                                    guard !placing else { return }
                                    placing = true
                                    Task {
                                        defer { placing = false }
                                        do {
                                            try await model.enqueueRoomSelection(entry.track, from: roomId, receipt: ["recapSequence": entry.id])
                                            status = "已点《\(entry.track.title)》。"
                                        } catch { status = error.localizedDescription }
                                    }
                                }.font(.footnote).buttonStyle(.borderless).disabled(placing || model.isQueued(entry.track) || model.roomConnectionLost || model.recoveringRoomSync)
                                    .accessibilityIdentifier("room.recap.enqueue." + String(entry.id))
                            }
                        }
                    } label: { Text((section.rows.first?.sessionStart.formatted(Self.format) ?? "") + " 开始") }
                }
                if loading { ProgressView("正在读取…") }
                if !status.isEmpty { Text(status).font(.footnote) }
                if before != nil || failedLoadWasOlder != nil {
                    Button(failedLoadWasOlder != nil ? "重试读取" : "加载更早曲目") { Task { await load(older: failedLoadWasOlder ?? true) } }.disabled(loading)
                }
            }
            .navigationTitle("共听回顾").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task { await load(older: false) }
            .refreshable { await load(older: false) }
            .onChange(of: model.roomId) { _, id in if id != roomId { dismiss() } }
        }
    }

    private func load(older: Bool) async {
        guard !loading, roomId == model.roomId else { return }
        loading = true
        defer { loading = false }
        let query = older ? before.map { "?before=\($0)" } ?? "" : ""
        do {
            let result = try await model.request(model.scoped("/api/room-recaps" + query))
            guard !Task.isCancelled, roomId == model.roomId else { return }
            let page = (result["entries"] as? [[String: Any]] ?? []).compactMap(NativeRecapEntry.init)
            if older { entries.append(contentsOf: page) }
            else {
                entries = page
                if let newest = page.first?.sessionId { expanded.insert(newest) }
            }
            before = result["before"] as? Int
            status = entries.isEmpty ? "还没有场次记录。下一次在这个房间开播时，歌曲会出现在这里。" : ""
            failedLoadWasOlder = nil
        } catch { if !Task.isCancelled { status = error.localizedDescription; failedLoadWasOlder = older } }
    }
}
