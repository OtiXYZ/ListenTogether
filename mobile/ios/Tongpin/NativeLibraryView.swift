import CoreImage.CIFilterBuiltins
import ImageIO
import PhotosUI
import SwiftUI
import UIKit

enum NativePreferences {
    static let theme = "tongpin.theme"
    static let quality = "tongpin.player.quality"
    static let defaultVolume = "tongpin.player.defaultVolume"
    static let miniGradient = "tongpin.player.miniGradient"
    static let showVolume = "tongpin.player.showVolume"
    static let lyricsStyle = "tongpin.player.lyricsStyle"
}

enum NativeTheme: String, CaseIterable, Identifiable {
    case resonance, green, blue, pink, yellow, night

    static let defaultTheme: NativeTheme = .resonance

    var id: String { rawValue }
    var name: String {
        switch self {
        case .resonance: "星律"
        case .green: "薄荷绿"
        case .blue: "雾蓝"
        case .pink: "浅粉"
        case .yellow: "奶油黄"
        case .night: "夜间"
        }
    }

    var canvas: Color { Color(hex: values.0) }
    var panel: Color { Color(hex: values.1) }
    var soft: Color { Color(hex: values.2) }
    var tint: Color { Color(hex: values.3) }
    var line: Color { self == .resonance ? .white.opacity(0.06) : Color(hex: values.4) }
    var ink: Color { Color(hex: values.5) }
    var muted: Color { Color(hex: values.6) }
    var accent: Color { Color(hex: values.7) }
    var art: Color { Color(hex: values.8) }
    var hero: Color { self == .resonance ? panel : tint }
    var dark: Bool { self == .night || self == .resonance }
    var onAccent: Color {
        switch self {
        case .resonance: canvas
        case .night: Color(hex: 0x222327)
        default: .white
        }
    }
    var colorScheme: ColorScheme { dark ? .dark : .light }
    var pageTitle: Font { self == .resonance ? .system(size: 30, weight: .semibold) : .system(size: 28, weight: .bold) }
    var statistic: Font { self == .resonance ? .title2.weight(.light).monospacedDigit() : .headline.monospacedDigit() }
    var selectedIndicator: Color { self == .resonance ? Color(hex: 0xB9A6FF) : accent }
    func cardRadius(_ standard: CGFloat) -> CGFloat { self == .resonance ? 22 : standard }

    private var values: (UInt, UInt, UInt, UInt, UInt, UInt, UInt, UInt, UInt) {
        switch self {
        case .resonance: (0x07070A, 0x121118, 0x19181F, 0x23222B, 0x202027, 0xF3F1F6, 0xB5B1C1, 0xF3F1F6, 0x2C2A35)
        case .green: (0xF8FAF6, 0xFCFDFB, 0xEEF4ED, 0xDEEADE, 0xDCE6DB, 0x27352A, 0x516352, 0x3F654A, 0xCBDED0)
        case .blue: (0xF5F8FB, 0xFCFDFF, 0xECF2F9, 0xDCE8F5, 0xDBE4EF, 0x233347, 0x4C5F75, 0x3B6188, 0xCBDCED)
        case .pink: (0xFCF7F8, 0xFFFDFD, 0xFAEFF2, 0xF3DFE6, 0xEFDEE4, 0x3E2B34, 0x6E505E, 0x895068, 0xEDCDD8)
        case .yellow: (0xFCFAF2, 0xFFFEF9, 0xF8F2E0, 0xF2E8C9, 0xEDE4CB, 0x3D3423, 0x665A3E, 0x775D29, 0xF0E1B0)
        case .night: (0x202124, 0x292A2E, 0x303137, 0x3A3B42, 0x3D3E45, 0xF1F1F3, 0xD0D1D6, 0xDBDCE1, 0x43454E)
        }
    }
}

private struct NativePlaylist: Identifiable {
    let id: String
    let name: String
    let platform: String
    let tracks: [MusicTrack]
    let cover: String
    let refreshOnOpen: Bool
    let partial: Bool
    let total: Int
    let updatedAt: Int64?
    let canOrganize: Bool

    init?(_ value: [String: Any]) {
        guard let id = value["id"] as? String, !id.isEmpty else { return nil }
        self.id = id
        name = value["name"] as? String ?? "未命名歌单"
        platform = value["platform"] as? String ?? "custom"
        let rows = value["tracks"] as? [Any] ?? []
        tracks = MusicTrack.playlistTracks(value)
        cover = value["cover"] as? String ?? tracks.first?.cover ?? ""
        refreshOnOpen = value["refreshOnOpen"] as? Bool ?? false
        partial = value["partial"] as? Bool ?? false
        total = value["total"] as? Int ?? tracks.count
        updatedAt = (value["updatedAt"] as? NSNumber)?.int64Value
        canOrganize = platform == "custom" && updatedAt != nil && rows.count == tracks.count
    }

    var isImported: Bool { ["netease", "qq", "kugou"].contains(platform) }
    var isCustom: Bool { platform == "custom" }
}

private enum LibraryCollection: Identifiable {
    case playlist(NativePlaylist)
    case favorites, history, bilibili

    var id: String {
        switch self {
        case .playlist(let playlist): playlist.id
        case .favorites: "favorites"
        case .history: "history"
        case .bilibili: "bilibili-favorites"
        }
    }

    var title: String {
        switch self {
        case .playlist(let playlist): playlist.name
        case .favorites: "我喜欢的音乐"
        case .history: "最近播放"
        case .bilibili: "B 站收藏"
        }
    }

    var icon: String {
        switch self {
        case .playlist: "music.note.list"
        case .favorites: "heart.fill"
        case .history: "clock"
        case .bilibili: "play.rectangle"
        }
    }
}

private enum LibraryAction: String, Identifiable {
    case create, importList, bilibili
    var id: String { rawValue }
    var title: String {
        switch self {
        case .create: "新建歌单"
        case .importList: "导入歌单"
        case .bilibili: "添加 B 站视频"
        }
    }
}

struct NativeLibraryView: View {
    @ObservedObject var model: NativeAppModel
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @State private var collection: LibraryCollection?
    @State private var action: LibraryAction?
    @State private var notice: String?
    @State private var pendingImportID: String?
    @State private var ignoredImportIDs = Set<String>()

    private var saved: [NativePlaylist] { model.playlists.compactMap(NativePlaylist.init) }
    private var likedCount: Int { model.favorites.count }
    private var videos: [MusicTrack] { model.favorites.filter { $0.platform == "bilibili" } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                libraryHeader
                if let notice {
                    HStack {
                        if pendingImportID != nil { ProgressView().controlSize(.small) }
                        Text(notice).font(.footnote)
                        Spacer()
                        Button {
                            if let pendingImportID { ignoredImportIDs.insert(pendingImportID) }
                            withAnimation(.easeInOut(duration: 0.25)) { self.notice = nil }
                        } label: {
                            Image(systemName: "xmark").font(.footnote.weight(.semibold))
                                .frame(width: 40, height: 36)
                        }
                        .accessibilityLabel("关闭导入提示")
                    }
                    .padding(.leading, 14)
                    .background(theme.soft, in: RoundedRectangle(cornerRadius: 12))
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }
                HStack(alignment: .top, spacing: 15) {
                    Button {
                        collection = .bilibili
                    } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            libraryArtwork(videos.first?.cover ?? "", systemImage: "play.rectangle", count: videos.count, theme: theme)
                                .aspectRatio(1, contentMode: .fit)
                            Text("B 站收藏").font(.subheadline.weight(.semibold))
                            Text("B 站").font(.caption2.weight(.semibold)).foregroundStyle(theme.accent)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("library.bilibili")
                    VStack(spacing: 8) {
                        shortcut("我喜欢", count: likedCount, collection: .favorites)
                        shortcut("最近播放", count: model.history.count, collection: .history)
                    }
                    .aspectRatio(1, contentMode: .fit)
                    .frame(maxWidth: .infinity)
                }
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 15), GridItem(.flexible())], alignment: .leading, spacing: 20) {
                    ForEach(saved) { playlist in
                        Button {
                            collection = .playlist(playlist)
                        } label: {
                            VStack(alignment: .leading, spacing: 8) {
                                libraryArtwork(playlist.cover, systemImage: "music.note.list", count: playlist.tracks.count, theme: theme)
                                    .aspectRatio(1, contentMode: .fit)
                                Text(playlist.name).font(.subheadline.weight(.semibold)).lineLimit(2)
                                Text(libraryPlatformName(playlist.platform)).font(.caption2.weight(.medium))
                                    .foregroundStyle(theme.muted)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("library.playlist.\(playlist.id)")
                    }
                }
                if saved.isEmpty {
                    VStack(spacing: 10) {
                        Image(systemName: "music.note.list").font(.title2).foregroundStyle(theme.accent)
                        Text("每个人，都有自己的音乐私藏").font(.subheadline.weight(.semibold))
                        Button("导入网易云、QQ 或酷狗歌单") { action = .importList }
                            .font(.footnote.weight(.semibold))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
                }
                Text("歌单与收藏，跟着你的名字保存。")
                    .font(.caption2)
                    .foregroundStyle(theme.muted)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 20)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            NativeLibraryTabHeader(title: "我的音乐", subtitle: "把喜欢的，都留在这里", theme: theme) {
                Button { action = .importList } label: {
                    Image(systemName: "plus").font(.system(size: 19, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("导入歌单")
                .accessibilityIdentifier("library.import")
            }
        }
        .foregroundStyle(theme.ink)
        .tint(theme.accent)
        .sheet(item: $collection) { value in
            NativeCollectionView(model: model, collection: value)
        }
        .sheet(item: $action) { value in
            LibraryInputSheet(action: value, submit: submit)
        }
        .refreshable { try? await model.reloadNativePlaylists() }
        .task(id: model.username) {
            pendingImportID = nil
            ignoredImportIDs.removeAll()
            try? await model.reloadNativePlaylists()
            await refreshImportStatus()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) }
                catch { break }
                if pendingImportID != nil { await refreshImportStatus() }
            }
        }
    }

    private var libraryHeader: some View {
        HStack(spacing: 12) {
            Text("我的歌单").font(.title3.weight(.semibold))
            Text("\(saved.count + 1)").font(.caption.monospacedDigit()).foregroundStyle(theme.muted)
            Spacer(minLength: 0)
            Button { action = .create } label: {
                Label("新建歌单", systemImage: "plus").font(.caption.weight(.medium))
            }
            Button { action = .importList } label: {
                Label("导入歌单", systemImage: "square.and.arrow.down").font(.caption.weight(.medium))
            }
        }
        .frame(minHeight: 44)
        .buttonStyle(.plain)
    }

    private func shortcut(_ label: String, count: Int, collection value: LibraryCollection) -> some View {
        Button { collection = value } label: {
            HStack(spacing: 10) {
                Image(systemName: value.icon)
                    .font(.system(size: 17, weight: .medium))
                    .frame(width: 36, height: 36)
                    .foregroundStyle(theme.accent)
                    .background(theme.tint, in: RoundedRectangle(cornerRadius: 9))
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.footnote.weight(.semibold))
                    Text("\(count) 首").font(.caption2).foregroundStyle(theme.muted)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 9)
            .frame(maxHeight: .infinity)
            .background(theme.soft, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(theme.line) }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("library.\(value.id)")
    }

    private func submit(_ action: LibraryAction, text: String, refresh: Bool, requestID: String) async throws {
        let response: [String: Any]
        switch action {
        case .create:
            response = try await model.request("/api/playlists", method: "POST", body: ["name": text, "requestId": requestID])
        case .importList:
            response = try await model.request("/api/playlists/import", method: "POST",
                                               body: ["url": text, "refreshOnOpen": refresh, "background": true])
        case .bilibili:
            return
        }
        if let playlist = response["playlist"] as? [String: Any] {
            model.adoptNativePlaylist(playlist)
            withAnimation(.easeInOut(duration: 0.25)) {
                notice = action == .create ? "已新建《\(playlist["name"] as? String ?? text)》" :
                    "已导入《\(playlist["name"] as? String ?? text)》"
            }
        } else if let job = response["job"] as? [String: Any], let id = job["id"] as? String {
            pendingImportID = id
            ignoredImportIDs.remove(id)
            withAnimation(.easeInOut(duration: 0.25)) { notice = "已开始导入歌单…" }
        }
    }

    private func refreshImportStatus() async {
        guard let response = try? await model.request("/api/playlists/import"),
              let jobs = response["jobs"] as? [[String: Any]], !Task.isCancelled else { return }
        let job = jobs.first { $0["id"] as? String == pendingImportID }
            ?? jobs.first { ["queued", "running"].contains($0["status"] as? String ?? "") }
        guard let job, let id = job["id"] as? String else { return }
        let status = job["status"] as? String ?? ""
        let message: String
        switch status {
        case "succeeded":
            pendingImportID = nil
            try? await model.reloadNativePlaylists()
            message = "已导入《\(job["name"] as? String ?? "歌单")》 · \(job["imported"] as? Int ?? 0) 首"
        case "failed":
            pendingImportID = nil
            message = job["error"] as? String ?? "导入失败，请稍后重试。"
        case "queued", "running":
            pendingImportID = id
            message = "正在导入歌单…"
        default:
            return
        }
        if !ignoredImportIDs.contains(id), message != notice {
            withAnimation(.easeInOut(duration: 0.25)) { notice = message }
        }
    }
}

private struct NativeLibraryTabHeader<Actions: View>: View {
    let title: String
    let subtitle: String?
    let theme: NativeTheme
    @ViewBuilder let actions: () -> Actions

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(theme.pageTitle).accessibilityAddTraits(.isHeader)
                if let subtitle { Text(subtitle).font(.footnote).foregroundStyle(theme.muted) }
            }
            Spacer(minLength: 0)
            actions()
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 16)
        .background(theme.canvas)
    }
}

private func libraryArtwork(_ url: String, systemImage: String, count: Int? = nil, theme: NativeTheme) -> some View {
    Color.clear
        .overlay {
            GeometryReader { geometry in
                ZStack {
                    LinearGradient(colors: [theme.tint, theme.art], startPoint: .topLeading, endPoint: .bottomTrailing)
                    Image(systemName: systemImage)
                        .font(.system(size: min(geometry.size.width, geometry.size.height) * 0.28, weight: .light))
                        .foregroundStyle(theme.accent)
                    if let cover = URL(string: url), cover.scheme == "https" || cover.scheme == "http" {
                        AsyncImage(url: cover) { image in
                            image.resizable().scaledToFill()
                        } placeholder: { Color.clear }
                        .frame(width: geometry.size.width, height: geometry.size.height)
                        .clipped()
                    }
                }
            }
        }
        .overlay(alignment: .topTrailing) {
            if let count {
                Label(String(count), systemImage: "music.note.list")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(theme.ink)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(.regularMaterial, in: Capsule())
                    .padding(8)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 13))
        .accessibilityHidden(true)
}

private func libraryPlatformName(_ platform: String) -> String {
    switch platform {
    case "netease": "网易云"
    case "qq": "QQ 音乐"
    case "kugou": "酷狗音乐"
    case "bilibili": "B 站"
    default: "自建歌单"
    }
}

private extension NativeAppModel {
    func reloadNativePlaylists() async throws {
        let value = try await request("/api/playlists")
        if let rows = value["playlists"] as? [[String: Any]] { playlists = rows }
    }

    func adoptNativePlaylist(_ playlist: [String: Any]) {
        guard let id = playlist["id"] as? String else { return }
        if let index = playlists.firstIndex(where: { $0["id"] as? String == id }) {
            playlists[index] = playlist
        } else {
            playlists.insert(playlist, at: 0)
        }
    }
}

private struct LibraryInputSheet: View {
    let action: LibraryAction
    var titleOverride: String? = nil
    let submit: (LibraryAction, String, Bool, String) async throws -> Void
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var refreshOnOpen = false
    @State private var isWorking = false
    @State private var error: String?
    @State private var submittedName: String?
    @State private var requestID = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var placeholder: String {
        switch action {
        case .create: "歌单名称"
        case .importList: "粘贴网易云、QQ 或酷狗歌单分享链接"
        case .bilibili: "粘贴 B 站视频分享链接"
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(placeholder, text: $text, axis: action == .create ? .horizontal : .vertical)
                        .lineLimit(1...3)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .accessibilityIdentifier("library.input")
                        .onSubmit { if !trimmed.isEmpty { Task { await save() } } }
                    if action == .importList { Toggle("打开时更新", isOn: $refreshOnOpen) }
                } footer: {
                    if action == .create { Text("歌单名最多 40 个字。") }
                    if action == .importList { Text("从公开歌单导入。打开时更新会保留原歌单顺序，导入歌单为只读。") }
                }
                if let error {
                    Text(error).foregroundStyle(.red).font(.footnote)
                }
                Button {
                    Task { await save() }
                } label: {
                    HStack {
                        Spacer()
                        if isWorking { ProgressView().controlSize(.small) }
                        Text(action == .importList ? "开始导入" : "确定").fontWeight(.semibold)
                        Spacer()
                    }
                }
                .disabled(trimmed.isEmpty || (action == .create && trimmed.unicodeScalars.count > 40) || isWorking)
            }
            .navigationTitle(titleOverride ?? action.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(isWorking) } }
        }
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(isWorking)
    }

    private func save() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        error = nil
        if submittedName != nil, submittedName != trimmed {
            requestID = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        }
        submittedName = trimmed
        do {
            try await submit(action, trimmed, refreshOnOpen, requestID)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

enum NativePlaylistSnapshot: Identifiable {
    case queue(revision: Int)
    case imported(id: String, updatedAt: Int64?)

    var id: String {
        switch self {
        case .queue: "queue"
        case .imported(let id, _): id
        }
    }

    var title: String {
        switch self {
        case .queue: "待播存为歌单"
        case .imported: "复制到自建歌单"
        }
    }

    var values: [String: Any] {
        switch self {
        case .queue(let revision): return ["kind": "queue", "revision": revision]
        case .imported(let id, let updatedAt):
            var result: [String: Any] = ["kind": "playlist", "id": id]
            if let updatedAt { result["updatedAt"] = updatedAt }
            return result
        }
    }
}

struct NativePlaylistSnapshotView: View {
    @ObservedObject var model: NativeAppModel
    let source: NativePlaylistSnapshot
    var onSave: (() -> Void)? = nil

    var body: some View {
        LibraryInputSheet(action: .create, titleOverride: source.title) { _, name, _, requestId in
            let response = try await model.request("/api/playlists", method: "POST",
                                                   body: ["name": name, "requestId": requestId, "source": source.values])
            if let playlist = response["playlist"] as? [String: Any] { model.adoptNativePlaylist(playlist) }
            onSave?()
        }
    }
}

private struct NativeCollectionView: View {
    @ObservedObject var model: NativeAppModel
    let collection: LibraryCollection
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var filter = ""
    @State private var refreshing = false
    @State private var error: String?
    @State private var confirmRemoval = false
    @State private var showBilibiliLink = false
    @State private var showBilibiliSearch = false
    @State private var showSearch = false
    @State private var snapshot: NativePlaylistSnapshot?
    @State private var organizer: NativePlaylistOrganizer.Session?
    @State private var notice: String?

    private var playlist: NativePlaylist? {
        guard case .playlist(let original) = collection else { return nil }
        return model.playlists.first { $0["id"] as? String == original.id }.flatMap(NativePlaylist.init) ?? original
    }

    private var isBilibili: Bool { collection.id == "bilibili-favorites" }
    private var tracks: [MusicTrack] {
        switch collection {
        case .playlist: playlist?.tracks ?? []
        case .favorites: model.favorites
        case .history: model.history
        case .bilibili: model.favorites.filter { $0.platform == "bilibili" }
        }
    }

    private var filteredTracks: [MusicTrack] {
        let needle = filter.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return tracks }
        return tracks.filter { [$0.title, $0.artist, $0.album].contains { $0.localizedStandardContains(needle) } }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    collectionHeader
                    Divider().overlay(theme.line)
                    controls
                    if refreshing {
                        ProgressView("正在更新歌单…").padding(.vertical, 12)
                    }
                    if let error {
                        Text(error).font(.footnote).foregroundStyle(theme.muted)
                            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                            .background(theme.soft, in: RoundedRectangle(cornerRadius: 10))
                    }
                    if let notice { Text(notice).font(.footnote).foregroundStyle(theme.muted) }
                    if let playlist, playlist.partial {
                        Text("已保存 \(playlist.tracks.count) / \(playlist.total) 首，部分曲目未能读取。")
                            .font(.footnote).foregroundStyle(theme.muted)
                    }
                    if playlist?.platform == "kugou", !tracks.isEmpty {
                        Text("点播时由酷狗确认能否完整播放。标有「原曲页」的歌曲仅支持跳转查看。")
                            .font(.footnote).foregroundStyle(theme.muted)
                    }
                    if !refreshing { trackList }
                }
                .padding(20)
            }
            .background(theme.canvas)
            .navigationTitle(playlist == nil ? collection.title : "歌单")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() } }
                if let playlist {
                    ToolbarItem(placement: .primaryAction) {
                        if playlist.canOrganize && !playlist.tracks.isEmpty {
                            Menu("整理", systemImage: "line.3.horizontal.decrease") {
                                ForEach(NativePlaylistOrganizeMode.allCases) { mode in
                                    Button(mode.title, systemImage: mode.icon) {
                                        organizer = .init(playlist: playlist, mode: mode, targets: model.playlists.compactMap(NativePlaylist.init))
                                    }
                                        .accessibilityIdentifier("library.organize.\(mode.rawValue)")
                                }
                            }.accessibilityIdentifier("library.organize")
                        } else if playlist.isImported {
                            Button("复制到自建", systemImage: "doc.on.doc") {
                                snapshot = .imported(id: playlist.id, updatedAt: playlist.updatedAt)
                            }
                            .disabled(refreshing)
                            .accessibilityIdentifier("library.copyImported")
                        }
                    }
                }
            }
            .confirmationDialog("移除这张歌单？", isPresented: $confirmRemoval, titleVisibility: .visible) {
                Button("移除歌单", role: .destructive) { Task { await removePlaylist() } }
                Button("取消", role: .cancel) {}
            } message: {
                Text("这会从我的音乐移除这张歌单。")
            }
            .sheet(isPresented: $showBilibiliLink) {
                LibraryInputSheet(action: .bilibili) { _, text, _, _ in
                    let result = try await model.request(model.scoped("/api/favorites/bilibili"), method: "POST", body: ["url": text])
                    if let favorites = result["favorites"] as? [Any] { model.favorites = favorites.compactMap(MusicTrack.init) }
                }
            }
            .sheet(isPresented: $showSearch) {
                if let playlist { NativeAddToPlaylistView(model: model, playlist: playlist) }
            }
            .sheet(isPresented: $showBilibiliSearch) {
                NativeSearchView(model: model, palette: theme)
            }
            .sheet(item: $snapshot) { source in
                NativePlaylistSnapshotView(model: model, source: source, onSave: { notice = "已复制到我的歌单。" })
            }
            .sheet(item: $organizer) { session in
                NativePlaylistOrganizer(model: model, session: session) { notice = $0 }
            }
        }
        .foregroundStyle(theme.ink)
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
        .task(id: collection.id) {
            if let playlist, playlist.refreshOnOpen { await refreshPlaylist(playlist) }
        }
        .onDisappear { if isBilibili { model.stopPreview() } }
    }

    private var collectionHeader: some View {
        HStack(spacing: 18) {
            libraryArtwork(playlist?.cover ?? "", systemImage: collection.icon, theme: theme)
                .frame(width: 108, height: 108)
            VStack(alignment: .leading, spacing: 7) {
                Text(collection.title).font(.title3.bold()).lineLimit(3)
                if let playlist {
                    Text(libraryPlatformName(playlist.platform) + (playlist.isImported ? " · 只读" : ""))
                        .font(.caption.weight(.semibold)).foregroundStyle(theme.accent)
                }
                Text(isBilibili ? "\(tracks.count) 条视频" : "\(tracks.count) 首歌曲")
                    .font(.caption).foregroundStyle(theme.muted)
                if model.roomId == nil {
                    let canPlay = !refreshing && tracks.contains { !$0.catalogOnly }
                    Button {
                        Task { await model.playCollection(collection.id) }
                    } label: {
                        Label("播放全部", systemImage: "play.fill").font(.footnote.weight(.semibold))
                            .padding(.horizontal, 12).padding(.vertical, 8)
                            .foregroundStyle(theme.onAccent)
                            .background(theme.accent, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(!canPlay)
                    .opacity(canPlay ? 1 : 0.6)
                    .accessibilityIdentifier("library.play-all")
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var controls: some View {
        HStack(spacing: 10) {
            Label(isBilibili ? "视频列表" : "歌曲列表", systemImage: "list.bullet")
                .font(.subheadline.weight(.semibold))
            Text(String(tracks.count)).font(.caption).foregroundStyle(theme.muted)
            Spacer(minLength: 0)
            if isBilibili {
                Button {
                    model.selectSearchPlatform("bilibili")
                    showBilibiliSearch = true
                } label: {
                    Label("搜索视频", systemImage: "magnifyingglass")
                }
                Button { showBilibiliLink = true } label: {
                    Label("添加链接", systemImage: "link.badge.plus")
                }
            }
            if let playlist {
                if playlist.isCustom {
                    Button { showSearch = true } label: { Label("添加歌曲", systemImage: "plus") }
                }
                if playlist.isImported {
                    Menu {
                        Button {
                            Task { await setRefresh(for: playlist, enabled: !playlist.refreshOnOpen) }
                        } label: {
                            Label(playlist.refreshOnOpen ? "关闭打开时更新" : "开启打开时更新",
                                  systemImage: playlist.refreshOnOpen ? "checkmark.circle.fill" : "circle")
                        }
                        Button { Task { await refreshPlaylist(playlist) } } label: {
                            Label("立即更新", systemImage: "arrow.clockwise")
                        }
                    } label: {
                        Label("打开时更新", systemImage: playlist.refreshOnOpen ? "checkmark.circle.fill" : "circle")
                    }
                    .disabled(refreshing)
                }
                Button(role: .destructive) { confirmRemoval = true } label: {
                    Image(systemName: "trash").frame(width: 36, height: 44)
                }
                .accessibilityLabel("移除歌单")
            }
        }
        .font(.caption.weight(.medium))
        .frame(minHeight: 44)
    }

    @ViewBuilder private var trackList: some View {
        if !tracks.isEmpty {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(theme.muted)
                TextField("在列表内搜歌名、歌手或专辑", text: $filter)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("library.filter")
                if !filter.isEmpty {
                    Button { filter = "" } label: { Image(systemName: "xmark.circle.fill") }
                        .accessibilityLabel("清除搜索")
                }
            }
            .padding(12).background(theme.panel, in: RoundedRectangle(cornerRadius: 11))
            .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(theme.line) }
        }
        if filteredTracks.isEmpty {
            VStack(spacing: 10) {
                Image(systemName: "music.note.list").font(.title2).foregroundStyle(theme.accent)
                Text(tracks.isEmpty ? "这里还没有歌曲" : "没有匹配的歌曲").font(.subheadline.weight(.semibold))
            }
            .padding(.vertical, 26).frame(maxWidth: .infinity)
        } else {
            LazyVStack(spacing: 0) {
                ForEach(Array(filteredTracks.enumerated()), id: \.offset) { index, track in
                    HStack(spacing: 9) {
                        Text(String(format: "%02d", index + 1))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(theme.muted)
                            .frame(width: 22)
                        if track.catalogOnly, !model.canRequestInRoom(track), let page = track.catalogPage {
                            Link(destination: page) {
                                HStack {
                                    libraryTrackLabel(track, theme: theme)
                                    Label("原曲页", systemImage: "arrow.up.right.square").font(.footnote).fixedSize()
                                }
                            }
                            .accessibilityIdentifier("library.source." + track.id)
                        } else {
                            Button {
                                Task {
                                    if model.roomId == nil { await model.playCollection(collection.id, startingAt: track) }
                                    else { await model.play(track) }
                                }
                            } label: {
                                libraryTrackLabel(track, theme: theme)
                            }
                            .buttonStyle(.plain)
                        }
                        if isBilibili {
                            NativeBilibiliPreviewButton(model: model, track: track)
                            NativeBilibiliQualityButton(model: model, track: track)
                        }
                        if let playlist, playlist.isCustom {
                            Button {
                                Task { await removeTrack(track, from: playlist) }
                            } label: {
                                Image(systemName: "minus.circle")
                                    .frame(width: 40, height: 44)
                            }
                            .accessibilityLabel("移除\(track.title)")
                        } else if isBilibili || collection.id == "favorites" {
                            Button {
                                Task { try? await model.requestFavorite(track) }
                            } label: {
                                Image(systemName: "heart.fill")
                                    .frame(width: 40, height: 44)
                            }
                            .accessibilityLabel("取消收藏\(track.title)")
                        }
                    }
                    .padding(.vertical, 8)
                    Divider().overlay(theme.line)
                }
            }
        }
    }

    private func refreshPlaylist(_ playlist: NativePlaylist) async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        error = nil
        do {
            let result = try await model.request("/api/playlists/\(playlist.id)/refresh", method: "POST", body: [:])
            if let updated = result["playlist"] as? [String: Any] { model.adoptNativePlaylist(updated) }
        } catch {
            guard !Task.isCancelled else { return }
            self.error = "更新失败，显示上次保存的歌单。\(error.localizedDescription)"
        }
    }

    private func setRefresh(for playlist: NativePlaylist, enabled: Bool) async {
        do {
            let result = try await model.request("/api/playlists/\(playlist.id)", method: "PATCH", body: ["refreshOnOpen": enabled])
            if let updated = result["playlist"] as? [String: Any] { model.adoptNativePlaylist(updated) }
        } catch { self.error = error.localizedDescription }
    }

    private func removePlaylist() async {
        guard let playlist else { return }
        do {
            _ = try await model.request("/api/playlists/\(playlist.id)", method: "DELETE", body: [:])
            model.playlists.removeAll { $0["id"] as? String == playlist.id }
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func removeTrack(_ track: MusicTrack, from playlist: NativePlaylist) async {
        do {
            let result = try await model.request(model.scoped("/api/playlists/\(playlist.id)/tracks"), method: "DELETE", body: ["trackId": track.id])
            if let updated = result["playlist"] as? [String: Any] { model.adoptNativePlaylist(updated) }
        } catch { self.error = error.localizedDescription }
    }
}

private enum NativePlaylistOrganizeMode: String, CaseIterable, Identifiable {
    case reorder, move, dedupe
    var id: String { rawValue }

    var title: String {
        switch self {
        case .reorder: "排序"
        case .move: "移到其他歌单"
        case .dedupe: "去重建议"
        }
    }

    var icon: String {
        switch self {
        case .reorder: "arrow.up.arrow.down"
        case .move: "arrow.right.square"
        case .dedupe: "square.on.square"
        }
    }
}

private struct NativePlaylistOrganizer: View {
    struct Session: Identifiable {
        let id = UUID()
        let playlist: NativePlaylist
        let mode: NativePlaylistOrganizeMode
        let targets: [NativePlaylist]
        let duplicates: [Int: Int]

        init(playlist: NativePlaylist, mode: NativePlaylistOrganizeMode, targets: [NativePlaylist]) {
            self.playlist = playlist
            self.mode = mode
            self.targets = targets.filter { $0.id != playlist.id && $0.canOrganize }
            duplicates = mode == .dedupe ? NativePlaylistOrganizer.findDuplicates(in: playlist.tracks) : [:]
        }
    }

    @ObservedObject var model: NativeAppModel
    let playlist: NativePlaylist
    let mode: NativePlaylistOrganizeMode
    let onSave: (String) -> Void
    private let targets: [NativePlaylist]
    private let duplicates: [Int: Int]
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var order: [Int]
    @State private var selected = Set<Int>()
    @State private var targetId = ""
    @State private var saving = false
    @State private var confirmRemoving = false
    @State private var error: String?

    init(model: NativeAppModel, session: Session, onSave: @escaping (String) -> Void) {
        self.model = model
        playlist = session.playlist
        mode = session.mode
        self.onSave = onSave
        targets = session.targets
        duplicates = session.duplicates
        _order = State(initialValue: Array(playlist.tracks.indices))
    }

    private var rows: [Int] { mode == .dedupe ? duplicates.keys.sorted() : order }
    private var target: NativePlaylist? { targets.first { $0.id == targetId } }
    private var ready: Bool {
        guard !saving else { return false }
        switch mode {
        case .reorder: return order.elementsEqual(playlist.tracks.indices) == false
        case .move: return !selected.isEmpty && target != nil
        case .dedupe: return !selected.isEmpty
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if mode == .move {
                    Section {
                        if targets.isEmpty { Text("先在我的音乐新建一个目标歌单。").foregroundStyle(.secondary) }
                        else {
                            Picker("目标歌单", selection: $targetId) {
                                Text("选择自建歌单").tag("")
                                ForEach(targets) { target in Text(target.name).tag(target.id) }
                            }.accessibilityIdentifier("library.organize.target")
                        }
                    }
                }
                Section(playlist.name) {
                    if rows.isEmpty { Text("没有可以合并的重复歌曲").foregroundStyle(.secondary) }
                    if mode == .dedupe && !rows.isEmpty {
                        Text("勾选要移除的重复项，对应的保留版本会留在歌单。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(rows, id: \.self) { index in
                        if mode == .reorder {
                            libraryTrackLabel(playlist.tracks[index], theme: theme)
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("library.organize.order.\(index)")
                        } else {
                            Button { toggle(index) } label: { selectableRow(index) }
                                .accessibilityAddTraits(selected.contains(index) ? .isSelected : [])
                                .accessibilityIdentifier("library.organize.row.\(index)")
                        }
                    }
                    .onMove(perform: mode == .reorder ? shift : nil)
                }
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
            .environment(\.editMode, .constant(mode == .reorder ? .active : .inactive))
            .navigationTitle(mode.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(mode == .dedupe ? "移除所选" : "保存") {
                        if mode == .dedupe { confirmRemoving = true }
                        else { Task { await save() } }
                    }
                    .disabled(!ready)
                    .accessibilityIdentifier("library.organize.save")
                }
            }
            .confirmationDialog("移除 \(selected.count) 首重复歌曲？", isPresented: $confirmRemoving, titleVisibility: .visible) {
                Button("移除重复项", role: .destructive) { Task { await save() } }
                Button("取消", role: .cancel) {}
            }
        }
        .tint(theme.accent)
        .interactiveDismissDisabled(saving)
    }

    private func selectableRow(_ index: Int) -> some View {
        HStack(spacing: 12) {
            Image(systemName: selected.contains(index) ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(theme.accent)
            VStack(alignment: .leading, spacing: 5) {
                libraryTrackLabel(playlist.tracks[index], theme: theme)
                if let keep = duplicates[index] {
                    let retained = playlist.tracks[keep]
                    Text("保留第 \(keep + 1) 首 · \(retained.platformLabel)")
                        .font(.caption2).foregroundStyle(theme.muted)
                }
            }
        }.frame(minHeight: 44).contentShape(Rectangle())
    }

    private func toggle(_ index: Int) {
        guard !saving else { return }
        if selected.contains(index) { selected.remove(index) }
        else { selected.insert(index) }
    }

    private func shift(_ source: IndexSet, _ destination: Int) {
        guard !saving else { return }
        order.move(fromOffsets: source, toOffset: destination)
    }

    private func save() async {
        guard ready, let updatedAt = playlist.updatedAt else { return }
        var values: [String: Any] = ["action": mode.rawValue, "updatedAt": updatedAt]
        switch mode {
        case .reorder: values["order"] = order
        case .move:
            guard let target, let targetVersion = target.updatedAt else { return }
            values["indices"] = selected.sorted()
            values["targetId"] = target.id
            values["targetUpdatedAt"] = targetVersion
        case .dedupe: values["indices"] = selected.sorted()
        }
        saving = true
        error = nil
        defer { saving = false }
        do {
            let result = try await model.request("/api/playlists/\(model.query(playlist.id))/organize", method: "POST", body: values)
            if let changed = result["playlist"] as? [String: Any] { model.adoptNativePlaylist(changed) }
            if let changed = result["targetPlaylist"] as? [String: Any] { model.adoptNativePlaylist(changed) }
            if mode == .move {
                let moved = result["moved"] as? Int ?? 0
                let skipped = result["skipped"] as? Int ?? 0
                onSave(skipped > 0 ? "已移动 \(moved) 首，目标已有的 \(skipped) 首留在原歌单。" : "已移动 \(moved) 首。")
            } else {
                onSave(mode == .reorder ? "已保存排序。" : "已移除 \(selected.count) 首重复项。")
            }
            dismiss()
        } catch {
            self.error = error.localizedDescription
            if (error as NSError).code == 409 { try? await model.reloadNativePlaylists() }
        }
    }

    private struct DuplicateKey: Hashable {
        let fields: [String]
        let duration: Double

        init?(_ track: MusicTrack) {
            guard ["qq", "netease"].contains(track.platform), track.duration.isFinite, track.duration > 0 else { return nil }
            let fields = [track.title, track.artist, track.album].map {
                $0.precomposedStringWithCanonicalMapping.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
            }
            let placeholders = ["", "未命名歌曲", "未知艺术家", "未知专辑", "unknown", "unknown artist", "unknown album"]
            guard !fields.contains(where: { placeholders.contains($0) }) else { return nil }
            self.fields = fields
            duration = track.duration
        }
    }

    private static func findDuplicates(in tracks: [MusicTrack]) -> [Int: Int] {
        var ids: [String: Int] = [:]
        var sources: [String: [DuplicateKey: Int]] = [:]
        var duplicates: [Int: Int] = [:]
        for (index, track) in tracks.enumerated() {
            let key = DuplicateKey(track)
            let opposite = track.platform == "qq" ? "netease" : "qq"
            if let keep = ids[track.id] ?? key.flatMap({ sources[opposite]?[$0] }) { duplicates[index] = keep }
            else {
                ids[track.id] = index
                if let key, sources[track.platform]?[key] == nil { sources[track.platform, default: [:]][key] = index }
            }
        }
        return duplicates
    }
}

private func libraryTrackLabel(_ track: MusicTrack, theme: NativeTheme) -> some View {
    HStack(spacing: 10) {
        Artwork(url: track.cover, size: 43).clipShape(RoundedRectangle(cornerRadius: 7))
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Text(track.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text(track.platformLabel).font(.caption2).foregroundStyle(theme.accent)
                if track.vip { Text("VIP").font(.caption2.bold()).foregroundStyle(.orange) }
            }
            Text(track.artist + " · " + track.durationLabel).font(.caption).lineLimit(1).foregroundStyle(theme.muted)
        }
        Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
}

private struct NativeAddToPlaylistView: View {
    @ObservedObject var model: NativeAppModel
    let playlist: NativePlaylist

    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var results: [MusicTrack] = []
    @State private var savingTracks = Set<String>()
    @State private var isSearching = false
    @State private var didSearch = false
    @State private var error: String?

    private var saved: Set<String> {
        let current = model.playlists.first { $0["id"] as? String == playlist.id }.flatMap(NativePlaylist.init)
        return Set((current?.tracks ?? playlist.tracks).map(\.id))
    }

    var body: some View {
        NavigationStack {
            List {
                HStack {
                    TextField("搜索歌曲、歌手或专辑", text: $query)
                        .submitLabel(.search)
                        .onSubmit { Task { await search() } }
                    Button("搜索") { Task { await search() } }.buttonStyle(.borderless)
                }
                if let error { Text(error).foregroundStyle(.red).font(.footnote) }
                if isSearching { ProgressView("正在搜索…") }
                if didSearch && results.isEmpty && !isSearching { Text("没有匹配的歌曲").foregroundStyle(.secondary) }
                ForEach(results) { track in
                    HStack {
                        libraryTrackLabel(track, theme: theme)
                        Button {
                            Task { await add(track) }
                        } label: {
                            if savingTracks.contains(track.id) { ProgressView().controlSize(.small) }
                            else { Image(systemName: saved.contains(track.id) ? "checkmark" : "plus.circle") }
                        }
                        .buttonStyle(.borderless)
                        .disabled(saved.contains(track.id) || savingTracks.contains(track.id))
                        .accessibilityLabel("添加\(track.title)")
                    }
                }
            }
            .navigationTitle("添加歌曲")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
        }
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !isSearching else { return }
        isSearching = true
        defer { isSearching = false }
        error = nil
        do {
            let path = "/api/search?" + "q=\(model.query(text))&platform=all&limit=20"
            let response = try await model.request(model.scoped(path))
            results = (response["tracks"] as? [Any] ?? []).compactMap(MusicTrack.init)
            didSearch = true
        } catch { self.error = error.localizedDescription }
    }

    private func add(_ track: MusicTrack) async {
        guard savingTracks.insert(track.id).inserted else { return }
        defer { savingTracks.remove(track.id) }
        error = nil
        do {
            let result = try await model.request(model.scoped("/api/playlists/\(playlist.id)/tracks"), method: "POST", body: ["trackId": track.id])
            if let updated = result["playlist"] as? [String: Any] { model.adoptNativePlaylist(updated) }
        } catch { self.error = error.localizedDescription }
    }
}

struct NativeProfileView: View {
    @ObservedObject var model: NativeAppModel
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @State private var showSettings = false
    @State private var showAbout = false
    @State private var showDownloads = false
    @State private var showContact = false
    @State private var showFeedback = false
    @State private var sendingFeedback = false
    @State private var feedbackMessage: String?
    @State private var collection: LibraryCollection?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(spacing: 16) {
                    NativeProfileAvatar(avatar: model.profileAvatar, name: model.username ?? "", theme: theme)
                    Text(model.username ?? "我的")
                        .font(.title2.weight(.semibold))
                        .accessibilityAddTraits(.isHeader)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 12)

                VStack(spacing: 16) {
                    Divider().overlay(theme.line)
                    HStack(spacing: 10) {
                        statistic(model.playlists.count, "我的歌单") { model.tab = 2 }
                        statistic(model.favorites.count, "喜欢的音乐") { collection = .favorites }
                        statistic(model.history.count, "最近播放") { collection = .history }
                        VStack(spacing: 6) {
                            Text(String(format: "%.2f", model.listenedSeconds / 3600)).font(theme.statistic)
                            Text("已听小时").font(.caption2).foregroundStyle(theme.muted)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    Divider().overlay(theme.line)
                }

                VStack(spacing: 0) {
                    Button { showSettings = true } label: {
                        NativeOptionRow("设置", icon: "gearshape", theme: theme)
                    }
                    .accessibilityIdentifier("profile.settings")
                    Divider().overlay(theme.line)
                    Button { showFeedback = true } label: {
                        NativeOptionRow("Bug 反馈", icon: "exclamationmark.bubble", theme: theme, value: "发送播放情况")
                    }
                    .disabled(sendingFeedback)
                    .accessibilityIdentifier("profile.feedback")
                    Divider().overlay(theme.line)
                    Button { showDownloads = true } label: {
                        NativeOptionRow("App 下载", icon: "arrow.down.to.line", theme: theme)
                    }
                    .accessibilityIdentifier("profile.downloads")
                    Divider().overlay(theme.line)
                    Button { showContact = true } label: {
                        NativeOptionRow("联系我", icon: "envelope", theme: theme)
                    }
                    .accessibilityIdentifier("profile.contact")
                    Divider().overlay(theme.line)
                    Button { showAbout = true } label: {
                        NativeOptionRow("关于", icon: "info.circle", theme: theme)
                    }
                    .accessibilityIdentifier("profile.about")
                }
                .buttonStyle(.plain)

                if let feedbackMessage {
                    Text(feedbackMessage).font(.footnote).foregroundStyle(theme.muted)
                        .padding(.vertical, 4)
                }
            }
            .padding(20)
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            NativeLibraryTabHeader(title: "我的", subtitle: nil, theme: theme) { EmptyView() }
        }
        .foregroundStyle(theme.ink)
        .tint(theme.accent)
        .sheet(isPresented: $showSettings) { NativeSettingsView(model: model) }
        .sheet(isPresented: $showAbout) { NativeAboutView(model: model) }
        .sheet(isPresented: $showDownloads) { NativeDownloadsView(theme: theme) }
        .sheet(isPresented: $showContact) { NativeContactView(theme: theme) }
        .sheet(item: $collection) { NativeCollectionView(model: model, collection: $0) }
        .confirmationDialog("发送播放情况？", isPresented: $showFeedback, titleVisibility: .visible) {
            Button("发送反馈") { Task { await sendFeedback() } }
            Button("取消", role: .cancel) {}
        } message: {
            Text("发送当前歌曲、播放进度和设备的播放状态，用于排查故障。")
        }
    }

    private func statistic(_ count: Int, _ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Text(String(count)).font(theme.statistic)
                Text(title).font(.caption2).foregroundStyle(theme.muted)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func sendFeedback() async {
        guard !sendingFeedback else { return }
        sendingFeedback = true
        defer { sendingFeedback = false }
        let localTime = model.player.currentTime().seconds
        var context: [String: Any] = [
            "surface": "ios",
            "playing": model.isPlaying,
            "currentTime": localTime.isFinite ? localTime : 0,
            "expectedPosition": model.position.isFinite ? model.position : 0,
        ]
        if let current = model.current,
           current.id.range(of: #"^(netease|qq|bilibili):[A-Za-z0-9_-]{1,80}$"#, options: .regularExpression) != nil {
            context["trackId"] = current.id
        }
        if let item = model.player.currentItem {
            context["readyState"] = item.status.rawValue
            if let error = item.error as NSError? { context["mediaErrorCode"] = error.code }
        }
        var payload: [String: Any] = ["context": context, "events": []]
        if let issue = model.lastPlaybackIssue,
           (0...900).contains(Date().timeIntervalSince(issue.date)),
           issue.trackId.range(of: #"^(netease|qq|bilibili):[A-Za-z0-9_-]{1,80}$"#, options: .regularExpression) != nil {
            payload["failure"] = issue.diagnostics
        }
        do {
            _ = try await model.request("/api/client-diagnostics/feedback", method: "POST", body: payload)
            feedbackMessage = "播放情况已发送。"
        } catch let error as NSError where error.code == 429 {
            feedbackMessage = "已发送过反馈，请两分钟后再试。"
        } catch {
            feedbackMessage = "暂时无法发送反馈。\(error.localizedDescription)"
        }
    }
}

struct NativeSettingsView: View {
    @ObservedObject var model: NativeAppModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @AppStorage(NativePreferences.miniGradient) private var miniGradient = true
    @AppStorage(NativePreferences.showVolume) private var showVolume = false
    @AppStorage(NativePreferences.defaultVolume) private var defaultVolume = 1.0
    @AppStorage(NativePreferences.quality) private var quality = "auto"
    @State private var confirmLogout = false

    static let qualityOptions = [
        ("auto", "自动 · 最高可用"), ("standard", "标准"), ("high", "高品质"),
        ("lossless", "无损"), ("hires", "Hi-Res")
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    settingsGroup("外观") {
                        NavigationLink {
                            themePicker
                        } label: {
                            NativeOptionRow("主题", icon: "paintpalette", theme: theme, value: theme.name)
                        }
                        Divider().overlay(theme.line)
                        NavigationLink {
                            NativeLyricsStyleView()
                        } label: {
                            NativeOptionRow("播放页", icon: "waveform", theme: theme)
                        }
                        .accessibilityIdentifier("settings.lyrics-style")
                        Divider().overlay(theme.line)
                        Toggle("底栏渐变背景", isOn: $miniGradient)
                            .padding(.vertical, 10)
                    }

                    settingsGroup("播放") {
                        NavigationLink {
                            qualityPicker
                        } label: {
                            NativeOptionRow("本机播放音质", icon: "music.note", theme: theme,
                                            value: Self.qualityOptions.first { $0.0 == quality }?.1)
                        }
                        Divider().overlay(theme.line)
                        Toggle("显示播放器音量条", isOn: $showVolume).padding(.vertical, 10)
                        Divider().overlay(theme.line)
                        VStack(spacing: 4) {
                            HStack {
                                Text("默认音量")
                                Spacer()
                                Text(String(format: "%.0f%%", defaultVolume * 100))
                                    .font(.caption.monospacedDigit()).foregroundStyle(theme.muted)
                            }
                            Slider(value: $defaultVolume, in: 0...1, step: 0.01)
                                .accessibilityLabel("默认音量")
                        }
                        .padding(.vertical, 7)
                        Divider().overlay(theme.line)
                        NavigationLink {
                            ScrollView {
                                Text("音源由所选音乐平台提供。歌曲无法按所选音质播放时，以平台提供的完整可播放音源为准。实际音质也会受账号权益、设备和网络影响。")
                                    .font(.body).padding(20)
                            }
                            .navigationTitle("播放与音源说明")
                        } label: {
                            NativeOptionRow("播放与音源说明", icon: "info.circle", theme: theme)
                        }
                    }

                    settingsGroup("账号") {
                        NavigationLink {
                            NativeAvatarSettingsView(model: model)
                        } label: {
                            NativeOptionRow("设置头像", icon: "person.crop.circle", theme: theme)
                        }
                        Divider().overlay(theme.line)
                        NavigationLink {
                            NativeRenameView(model: model)
                        } label: {
                            NativeOptionRow("修改名字", icon: "pencil", theme: theme)
                        }
                        Divider().overlay(theme.line)
                        NavigationLink {
                            NativeMusicAccountsView(model: model)
                        } label: {
                            NativeOptionRow("音乐账号", icon: "music.note.list", theme: theme)
                        }
                        .accessibilityIdentifier("settings.music-accounts")
                    }

                    Button(role: .destructive) { confirmLogout = true } label: {
                        Label("退出登录", systemImage: "rectangle.portrait.and.arrow.right")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.red)
                }
                .padding(20)
            }
            .background(theme.canvas)
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() } } }
            .confirmationDialog("确定退出登录？", isPresented: $confirmLogout, titleVisibility: .visible) {
                Button("退出登录", role: .destructive) {
                    Task {
                        await model.logout()
                        if model.username == nil { dismiss() }
                    }
                }
                Button("取消", role: .cancel) {}
            }
        }
        .foregroundStyle(theme.ink)
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
    }

    private var themePicker: some View {
        List {
            ForEach(NativeTheme.allCases) { option in
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) { theme = option }
                } label: {
                    HStack(spacing: 14) {
                        HStack(spacing: 0) {
                            option.canvas.frame(width: 24)
                            option.art.frame(width: 24)
                            option.accent.frame(width: 24)
                        }
                        .frame(height: 28)
                        .clipShape(Capsule())
                        .overlay { Capsule().strokeBorder(option.line) }
                        Text(option.name)
                        Spacer()
                        if theme == option { Image(systemName: "checkmark").foregroundStyle(theme.selectedIndicator) }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(theme == option ? .isSelected : [])
            }
        }
        .navigationTitle("主题")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var qualityPicker: some View {
        List {
            Section {
                ForEach(Self.qualityOptions, id: \.0) { option in
                    Button {
                        quality = option.0
                    } label: {
                        HStack {
                            Text(option.1)
                            Spacer()
                            if quality == option.0 { Image(systemName: "checkmark").foregroundStyle(theme.accent) }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(quality == option.0 ? .isSelected : [])
                }
            } header: {
                Text("优先播放")
            } footer: {
                Text("此设置只影响这台设备。将在下次载入音源时应用，实际音质取决于平台提供的完整音源。")
            }
        }
        .navigationTitle("本机播放音质")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func settingsGroup<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(theme.muted)
            VStack(spacing: 0, content: content)
                .font(.subheadline)
                .padding(.horizontal, 14)
                .background(theme.panel, in: RoundedRectangle(cornerRadius: theme.cardRadius(14)))
                .overlay { RoundedRectangle(cornerRadius: theme.cardRadius(14)).strokeBorder(theme.line) }
                .buttonStyle(.plain)
        }
    }
}

private struct NativeOptionRow: View {
    let title: String
    let icon: String
    let theme: NativeTheme
    var value: String?

    init(_ title: String, icon: String, theme: NativeTheme, value: String? = nil) {
        self.title = title
        self.icon = icon
        self.theme = theme
        self.value = value
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon).foregroundStyle(theme.muted).frame(width: 23)
            Text(title).font(.subheadline)
            Spacer(minLength: 0)
            if let value { Text(value).font(.caption).foregroundStyle(theme.muted) }
            Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(theme.muted)
        }
        .frame(minHeight: 50)
        .contentShape(Rectangle())
    }
}

private struct NativeLyricsStyleView: View {
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @AppStorage(NativePreferences.lyricsStyle) private var lyricsStyle = "tempera"
    @AppStorage("tongpin.player.showTranslation") private var showTranslation = false
    static let styles = [
        ("scroll", "经典 · AM 风格"), ("kinetic", "立体运镜"), ("classic", "流光"),
        ("cadenza", "心象"), ("partita", "云阶"), ("fume", "浮名"),
        ("monet", "莫奈"), ("cappella", "群唱"), ("tilt", "倾诉"),
        ("claddagh", "回环"), ("diorama", "镜台"), ("pendolo", "时计"),
        ("sonnet", "商籁"), ("tempera", "凝彩"), ("lumiere", "绘光"),
        ("hanabi", "花火"), ("machi", "町景"), ("nebbia", "雾笺"), ("still", "静止")
    ]

    var body: some View {
        List {
            Section {
                Toggle("显示歌词翻译", isOn: $showTranslation)
            } footer: {
                Text("歌曲提供译词时显示。")
            }
            Section("歌词动效") {
                ForEach(Self.styles, id: \.0) { style in
                    Button { lyricsStyle = style.0 } label: {
                        HStack(spacing: 12) {
                            styleThumbnail(style.0)
                            Text(style.1)
                            Spacer()
                            if lyricsStyle == style.0 {
                                Image(systemName: "checkmark").foregroundStyle(theme.accent)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(lyricsStyle == style.0 ? .isSelected : [])
                }
            }
        }
        .navigationTitle("播放页")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func styleThumbnail(_ style: String) -> some View {
        let fileName = style == "scroll" ? "classic" : style == "kinetic" ? "kinetic" : "folia-\(style)"
        let url = Bundle.main.url(forResource: fileName, withExtension: "webp", subdirectory: "WebAssets/playback-previews")
        return Group {
            if let url, let image = UIImage(contentsOfFile: url.path) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                theme.tint.overlay { Image(systemName: "waveform").foregroundStyle(theme.accent) }
            }
        }
        .frame(width: 52, height: 46)
        .clipped()
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .accessibilityHidden(true)
    }
}

struct NativeProfileAvatar: View {
    let avatar: [String: Any]?
    let name: String
    let theme: NativeTheme
    var size: CGFloat = 66

    var body: some View {
        ZStack {
            if let dataURL = avatar?["image"] as? String,
               let image = imageFromDataURL(dataURL, prefix: "data:image/jpeg;base64,") {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                let rgb = (avatar?["color"] as? String).flatMap { UInt($0.dropFirst(), radix: 16) }
                (rgb.map { Color(hex: $0) } ?? theme.accent)
                Text(avatar?["text"] as? String ?? String(name.prefix(2)))
                    .font(size < 50 ? .system(size: size * 0.42, weight: .semibold) : .title2.weight(.semibold))
                    .foregroundStyle(theme.onAccent)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay { Circle().strokeBorder(theme.line, lineWidth: size < 50 ? 1 : 3) }
        .accessibilityHidden(true)
    }
}

private func imageFromDataURL(_ value: String, prefix: String) -> UIImage? {
    guard value.hasPrefix(prefix), value.utf8.count < 1_500_000,
          let data = Data(base64Encoded: String(value.dropFirst(prefix.count))) else { return nil }
    return UIImage(data: data)
}

private struct NativeAvatarSettingsView: View {
    @ObservedObject var model: NativeAppModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @State private var color = "#3F654A"
    @State private var text = ""
    @State private var photo: PhotosPickerItem?
    @State private var imageDataURL: String?
    @State private var saving = false
    @State private var error: String?

    private let colors = ["#3F654A", "#3B6188", "#895068", "#775D29", "#666C80", "#A45748"]

    var body: some View {
        Form {
            Section {
                NativeProfileAvatar(avatar: draft, name: model.username ?? "", theme: theme, size: 76)
                    .frame(maxWidth: .infinity)
                    .padding(8)
                PhotosPicker(selection: $photo, matching: .images) {
                    Label("选择照片", systemImage: "photo")
                }
                TextField("最多两个字", text: $text)
                    .onChange(of: text) { _, newValue in
                        if newValue.count > 2 { text = String(newValue.prefix(2)) }
                        imageDataURL = nil
                    }
                HStack {
                    ForEach(colors, id: \.self) { swatch in
                        Button {
                            color = swatch
                            imageDataURL = nil
                        } label: {
                            Circle().fill(Color(hex: UInt(swatch.dropFirst(), radix: 16) ?? 0))
                                .frame(width: 28, height: 28)
                                .overlay {
                                    if color == swatch && imageDataURL == nil {
                                        Image(systemName: "checkmark").font(.caption.weight(.bold)).foregroundStyle(.white)
                                    }
                                }
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("头像颜色 \(colors.firstIndex(of: swatch).map { $0 + 1 } ?? 1)")
                    }
                }
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            Button("保存头像") { Task { await save(draft) } }.disabled(saving)
            if model.profileAvatar != nil {
                Button("恢复默认头像", role: .destructive) { Task { await save(nil) } }.disabled(saving)
            }
        }
        .navigationTitle("设置头像")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            text = model.profileAvatar?["text"] as? String ?? String((model.username ?? "").prefix(2))
            color = model.profileAvatar?["color"] as? String ?? colors[0]
            imageDataURL = model.profileAvatar?["image"] as? String
        }
        .onChange(of: photo) { _, selected in
            guard let selected else { return }
            Task { await loadPhoto(selected) }
        }
    }

    private var draft: [String: Any] {
        if let imageDataURL { return ["image": imageDataURL] }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return ["text": trimmed.isEmpty ? String((model.username ?? "同频").prefix(2)) : trimmed, "color": color]
    }

    private func save(_ avatar: [String: Any]?) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let result = try await model.request("/api/profile/avatar", method: "PUT", body: ["avatar": avatar as Any? ?? NSNull()])
            model.profileAvatar = result["avatar"] as? [String: Any]
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func loadPhoto(_ photo: PhotosPickerItem) async {
        do {
            guard let data = try await photo.loadTransferable(type: Data.self),
                  let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 160
                  ] as CFDictionary) else {
                error = "无法读取这张照片。"
                return
            }
            let image = UIImage(cgImage: thumbnail)
            for quality in [0.8, 0.65, 0.5, 0.35] {
                if let jpeg = image.jpegData(compressionQuality: quality) {
                    let value = "data:image/jpeg;base64," + jpeg.base64EncodedString()
                    if value.utf8.count <= 24_000 {
                        guard photo == self.photo else { return }
                        imageDataURL = value
                        error = nil
                        return
                    }
                }
            }
            error = "照片压缩后仍然太大，请换一张试试。"
        } catch { self.error = "无法读取这张照片。" }
    }
}

private struct NativeRenameView: View {
    @ObservedObject var model: NativeAppModel
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var saving = false
    @State private var error: String?

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            Section {
                TextField("新名字", text: $name)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            } footer: {
                Text("名字包含 1 到 16 个字。每 24 小时可以改一次。")
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            Button("保存名字") { Task { await save() } }
                .disabled(saving || trimmed.isEmpty || trimmed == model.username || trimmed.unicodeScalars.count > 16)
        }
        .navigationTitle("修改名字")
        .navigationBarTitleDisplayMode(.inline)
        .task { name = model.username ?? "" }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let result = try await model.request("/api/profile/name", method: "POST", body: ["username": trimmed])
            model.renameListeningUser(to: (result["user"] as? [String: Any])?["username"] as? String ?? trimmed)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

private struct NativeDownloadsView: View {
    private let downloadVersion = "2.2.1"
    let theme: NativeTheme
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    package("macOS", "Apple 芯片 · \(downloadVersion) 测试版", "DMG", "https://music.otisuki.xyz/app-downloads/Tongpin-\(downloadVersion)-Mac-arm64.dmg")
                    Divider().overlay(theme.line)
                    package("Windows", "x64 · \(downloadVersion) 自解压测试版", "EXE", "https://music.otisuki.xyz/app-downloads/Tongpin-\(downloadVersion)-Windows-x64.exe")
                    Divider().overlay(theme.line)
                    package("Android", "手机和平板 · \(downloadVersion)", "APK", "https://music-direct.otisuki.xyz/music/downloads/Tongpin-Android-latest.apk")
                }
                .padding(20).frame(maxWidth: 440)
            }
            .background(theme.canvas)
            .foregroundStyle(theme.ink).tint(theme.accent)
            .navigationTitle("App 下载")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() } } }
        }
        .preferredColorScheme(theme.colorScheme)
    }

    private func package(_ platform: String, _ detail: String, _ format: String, _ url: String) -> some View {
        Link(destination: URL(string: url)!) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(platform).font(.headline).foregroundStyle(theme.ink)
                    Text(detail).font(.caption).foregroundStyle(theme.muted)
                }
                Spacer()
                Label("下载 \(format)", systemImage: "arrow.down.to.line").font(.subheadline).fixedSize()
            }
            .frame(minHeight: 44)
        }
    }
}

private struct NativeContactView: View {
    let theme: NativeTheme
    @Environment(\.dismiss) private var dismiss
    @State private var copied = ""
    @State private var original = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    contactRow("我的 QQ", number: "2593956137")
                    Divider().overlay(theme.line)
                    contactRow("QQ 群号", number: "203610804")
                    Button { original.toggle() } label: {
                        Image("qq-group").resizable()
                            .aspectRatio(contentMode: original ? .fit : .fill)
                            .frame(width: 260, height: original ? 260 * 2289 / 1284 : 260)
                            .scaleEffect(original ? 1 : 1.28)
                            .clipShape(RoundedRectangle(cornerRadius: 16))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(original ? "收起原图" : "查看群二维码原图")
                    Text(original ? "再次点击图片可收起原图。" : "用 QQ 扫码加群，点击二维码查看原图。")
                        .font(.footnote).foregroundStyle(theme.muted)
                }
                .padding(20).frame(maxWidth: 440)
            }
            .background(theme.canvas)
            .foregroundStyle(theme.ink).tint(theme.accent)
            .navigationTitle("联系我")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() } } }
        }
        .preferredColorScheme(theme.colorScheme)
    }

    private func contactRow(_ title: String, number: String) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.caption).foregroundStyle(theme.muted)
                Text(number).font(.headline.monospacedDigit()).textSelection(.enabled)
            }
            Spacer()
            Button(copied == number ? "已复制" : "复制") {
                UIPasteboard.general.string = number
                copied = number
            }
            .buttonStyle(.bordered)
            .accessibilityLabel(copied == number ? "已复制" : "复制" + title)
        }
    }
}

private struct NativeAboutView: View {
    @ObservedObject var model: NativeAppModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @AppStorage("tongpin.agreementAccepted") private var accepted = false
    @State private var confirmRevoke = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(spacing: 12) {
                        BrandMark(size: 66, radius: 17)
                        Text("同频").font(.title2.bold())
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 18)
                    .listRowBackground(Color.clear)
                }
                Section {
                    LabeledContent("当前版本", value: "v" + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""))
                    Link("项目所有者 · @OtiXYZ", destination: URL(string: "https://github.com/OtiXYZ")!)
                    Link("协作者 · @TheSatchel", destination: URL(string: "https://github.com/TheSatchel")!)
                    Link("开源许可证与源码", destination: URL(string: "https://github.com/OtiXYZ/ListenTogether")!)
                    NavigationLink("用户协议与数据说明") {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 16) {
                                Text("需要的权限").font(.headline)
                                Text("联网用于连接房间和播放音乐。App 可以在后台继续播放。设置头像时，App 会读取你选择的照片。")
                                Text("会保存什么").font(.headline)
                                Text("昵称、头像、歌单、收藏和播放历史随账号保存。点击「Bug 反馈」时会发送当前播放情况，帮助排查故障。")
                            }
                            .padding(20)
                        }
                        .navigationTitle("用户协议与数据说明")
                    }
                }
                Section {
                    Button("取消同意用户协议", role: .destructive) { confirmRevoke = true }
                }
            }
            .navigationTitle("关于")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() } } }
            .confirmationDialog("取消同意并退出登录？", isPresented: $confirmRevoke, titleVisibility: .visible) {
                Button("取消同意", role: .destructive) {
                    Task {
                        await model.logout()
                        if model.username == nil {
                            accepted = false
                            dismiss()
                        }
                    }
                }
                Button("继续使用", role: .cancel) {}
            }
        }
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
    }
}

private enum MusicAccountProvider: String, CaseIterable, Identifiable {
    case netease, qq, bilibili
    var id: String { rawValue }
    var title: String { libraryPlatformName(rawValue) }
    var scanner: String {
        switch self {
        case .netease: "网易云音乐 App"
        case .qq: "QQ App"
        case .bilibili: "哔哩哔哩 App"
        }
    }

    var symbol: String {
        switch self {
        case .netease: "music.note"
        case .qq: "headphones"
        case .bilibili: "play.rectangle"
        }
    }

    func officialURL(_ value: Any?) -> URL? {
        let hosts: Set<String>
        switch self {
        case .netease: hosts = ["music.163.com", "y.music.163.com"]
        case .qq: hosts = ["y.qq.com", "i.y.qq.com", "c.y.qq.com", "ssl.ptlogin2.qq.com", "xui.ptlogin2.qq.com", "ptlogin2.qq.com"]
        case .bilibili: hosts = ["passport.bilibili.com", "account.bilibili.com"]
        }
        guard let url = validatedHTTPS(value, hosts: hosts) else { return nil }
        if self == .bilibili {
            let path = url.host == "account.bilibili.com" ? "/h5/account-h5/auth/scan-web" : "/qrcode/h5/login"
            guard url.path == path else { return nil }
        }
        return url
    }
}

private func validatedHTTPS(_ value: Any?, hosts: Set<String>) -> URL? {
    guard let value = value as? String, value.utf8.count <= 8_192,
          let url = URL(string: value), url.scheme == "https",
          let host = url.host, hosts.contains(host),
          url.user == nil, url.password == nil, url.port == nil || url.port == 443 else { return nil }
    return url
}

struct NativeMusicAccountsView: View {
    @ObservedObject var model: NativeAppModel
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @State private var loading = true
    @State private var accounts: [String: Any] = [:]
    @State private var support: [String: Bool] = [:]
    @State private var needsBrowserContext = true
    @State private var error: String?
    @State private var provider: MusicAccountProvider?
    @State private var disconnecting: MusicAccountProvider?
    @State private var loadGeneration = UUID()

    var body: some View {
        List {
            Section {
                Text("在另一台设备打开对应的官方 App 扫码，并在平台内确认。退出同频后，本次登录的音乐账号会断开。")
                    .font(.footnote).foregroundStyle(theme.muted)
                if loading { ProgressView("正在读取音乐账号…") }
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
            ForEach(MusicAccountProvider.allCases) { option in
                accountSection(option)
            }
        }
        .navigationTitle("音乐账号")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .task { await model.loadHomeFeed(.qqDaily) }
        .refreshable {
            async let qqDaily: Void = model.loadHomeFeed(.qqDaily, refresh: true)
            await load()
            await qqDaily
        }
        .sheet(item: $provider, onDismiss: { Task { await reloadAfterMusicLogin() } }) { option in
            NativeAccountLoginView(model: model, provider: option) {
                await reloadAfterMusicLogin()
            }
        }
        .confirmationDialog("断开音乐账号？", isPresented: Binding(
            get: { disconnecting != nil }, set: { if !$0 { disconnecting = nil } }
        ), titleVisibility: .visible, presenting: disconnecting) { option in
            Button("断开\(option.title)", role: .destructive) {
                Task {
                    do {
                        _ = try await model.request("/api/music-accounts/\(option.rawValue)", method: "DELETE", body: [:])
                        switch option {
                        case .qq: await model.refreshHomeAuthorization(.qqDaily)
                        case .netease: await model.refreshHomeAuthorization(.neteaseDaily)
                        case .bilibili: break
                        }
                        await load()
                    } catch { self.error = error.localizedDescription }
                }
            }
            Button("取消", role: .cancel) {}
        }
    }

    private func accountSection(_ option: MusicAccountProvider) -> some View {
        let status = accounts[option.rawValue] as? [String: Any] ?? [:]
        let connected = status["connected"] as? Bool == true
        let supported = support[option.rawValue] == true
        let daily = model.homeFeeds[.qqDaily]
        return Section {
            Label(option.title, systemImage: option.symbol).font(.headline)
            if option == .qq {
                NativeOptionRow("播放登录", icon: "headphones", theme: theme,
                                value: loading ? "正在读取" : connected ? "已连接" : "未连接")
                    .accessibilityIdentifier("accounts.qq.playback-status")
            }
            if connected {
                Text(status["nickname"] as? String ?? "已连接").font(.footnote).foregroundStyle(theme.muted)
                if option == .qq && supported {
                    Button("重新扫码连接") { provider = option }
                        .accessibilityIdentifier("accounts.qq.reconnect")
                }
                Button(option == .qq ? "断开播放登录" : "断开连接", role: .destructive) { disconnecting = option }
                    .accessibilityIdentifier("accounts.\(option.rawValue).disconnect")
            } else if loading {
                Text("正在读取…").font(.footnote).foregroundStyle(theme.muted)
            } else if supported && (option != .netease || !needsBrowserContext) {
                Button(option == .qq ? "扫码连接播放账号" : "扫码连接") { provider = option }
            } else {
                Text(supported ? "此服务需要在网页使用网易云官方验证才能连接。" : "当前服务暂未开启此平台登录。")
                    .font(.footnote)
                    .foregroundStyle(theme.muted)
            }
            if option == .qq {
                NavigationLink {
                    NativeQQDailyAuthorizationView(model: model)
                } label: {
                    NativeOptionRow("每日 30 首授权", icon: "calendar", theme: theme,
                                    value: model.loadingHomeFeeds.contains(.qqDaily) ? "正在读取" : daily?.authorized == true ? "已授权" : "未授权")
                }
                .accessibilityIdentifier("accounts.qq.daily")
            }
        }
    }

    private func load() async {
        let generation = UUID()
        loadGeneration = generation
        loading = true
        defer { if loadGeneration == generation { loading = false } }
        error = nil
        do {
            let result = try await model.request("/api/music-accounts")
            guard loadGeneration == generation else { return }
            accounts = result["accounts"] as? [String: Any] ?? [:]
            support = result["support"] as? [String: Bool] ?? [:]
            needsBrowserContext = (result["requiresBrowserContext"] as? [String: Bool])?["netease"] ?? true
        } catch {
            if loadGeneration == generation { self.error = error.localizedDescription }
        }
    }

    private func reloadAfterMusicLogin() async {
        async let dailyFeeds: Void = model.loadHomeDailyFeeds(refresh: true)
        await load()
        await dailyFeeds
    }
}

private struct NativeQQDailyAuthorizationView: View {
    @ObservedObject var model: NativeAppModel
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @State private var credential = ""
    @State private var changingCredential = false
    @State private var confirmDisconnect = false
    @State private var errorMessage: String?

    private var result: NativeHomeFeedResult? { model.homeFeeds[.qqDaily] }
    private var authorizationURL: URL {
        result?.authorizationURL ?? URL(string: "https://y.qq.com/n/ryqq_v2/qqmusic_skills")!
    }

    var body: some View {
        List {
            Section {
                Text("连接你的 QQ 音乐账号后，首页会显示「QQ 音乐 · 每日 30 首」。推荐授权与播放授权分别管理。")
                    .font(.subheadline).foregroundStyle(theme.muted)
                if result?.authorized == true {
                    Label("已授权", systemImage: "checkmark.circle.fill").foregroundStyle(theme.accent)
                } else {
                    Link("前往 QQ 音乐获取 API Key", destination: authorizationURL)
                    SecureField("QQ 音乐 API Key", text: $credential)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("accounts.qq.daily.key")
                    Button(changingCredential ? "正在授权…" : "授权 QQ 音乐", action: submitCredential)
                        .disabled(changingCredential || credential.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("accounts.qq.daily.authorize")
                }
                if let errorMessage { Text(errorMessage).font(.footnote).foregroundStyle(.red) }
            }
            if result?.credentialStored == true || result?.authorized == true {
                Section {
                    Button("断开推荐授权", role: .destructive) { confirmDisconnect = true }
                        .disabled(changingCredential)
                        .accessibilityIdentifier("accounts.qq.daily.disconnect")
                }
            }
        }
        .navigationTitle("QQ 音乐 · 每日 30 首")
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.loadHomeFeed(.qqDaily, refresh: true) }
        .confirmationDialog("断开 QQ 音乐推荐授权？", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button("断开授权", role: .destructive) { changeCredential(nil) }
            Button("取消", role: .cancel) {}
        }
    }

    private func submitCredential() {
        let key = credential.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return }
        credential = ""
        changeCredential(key)
    }

    private func changeCredential(_ key: String?) {
        guard !changingCredential else { return }
        changingCredential = true
        errorMessage = nil
        Task {
            defer { changingCredential = false }
            do { try await model.setQQHomeCredential(key) }
            catch let error as NSError {
                switch error.code {
                case 400, 401, 403, 422:
                    errorMessage = key == nil ? "暂时无法断开推荐授权，请稍后再试。" : "QQ 音乐授权未完成。请检查 API Key 后重试。"
                case 429: errorMessage = "操作太频繁，请稍后再试。"
                default: errorMessage = "暂时无法更新 QQ 音乐授权，请稍后再试。"
                }
            }
        }
    }
}

private struct NativeAccountLoginView: View {
    @ObservedObject var model: NativeAppModel
    let provider: MusicAccountProvider
    let onQQConnected: () async -> Void
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var attempt = UUID()
    @State private var flowID: String?
    @State private var qrCode: UIImage?
    @State private var officialLink: URL?
    @State private var verificationURL: URL?
    @State private var verificationRequired = false
    @State private var retryingVerification = false
    @State private var loading = true
    @State private var status = "正在生成二维码…"
    @State private var error: String?
    @State private var authorized = false
    @State private var qqLoginTask: Task<Void, Never>?

    private var finishingQQ: Bool {
        provider == .qq && flowID != nil && !authorized && error == nil
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if loading { ProgressView() }
                    if let qrCode, !authorized, !verificationRequired, error == nil {
                        Image(uiImage: qrCode).interpolation(.none).resizable().scaledToFit()
                            .frame(width: 216, height: 216)
                            .padding(12).background(.white, in: RoundedRectangle(cornerRadius: 15))
                            .accessibilityLabel("登录二维码")
                    }
                    Text(status).font(.subheadline.weight(.semibold))
                        .multilineTextAlignment(.center)
                    if let error { Text(error).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
                    if let officialLink, !authorized, !verificationRequired, error == nil {
                        Link("在本机打开官方页面", destination: officialLink)
                    }
                    if let verificationURL, verificationRequired {
                        Link("打开网易云安全验证", destination: verificationURL)
                        Button("查询验证状态") {
                            Task { await checkVerification() }
                        }
                        .disabled(retryingVerification)
                    }
                    if !authorized && (error != nil || (verificationRequired && verificationURL == nil)) {
                        Button("重新获取二维码") { attempt = UUID() }
                    }
                    if finishingQQ {
                        Text("在 QQ 确认后，同频会继续查询连接状态。")
                            .font(.footnote).foregroundStyle(theme.muted)
                        Button("取消扫码", role: .cancel) {
                            qqLoginTask?.cancel()
                            if let id = flowID {
                                flowID = nil
                                Task { await cancel(id) }
                            }
                            dismiss()
                        }
                    }
                    if authorized { Button("完成") { dismiss() }.buttonStyle(.borderedProminent) }
                }
                .frame(maxWidth: .infinity).padding(24)
            }
            .background(theme.canvas)
            .navigationTitle(provider.title + " · 扫码连接")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
        }
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
        .task(id: attempt) {
            if provider == .qq {
                // QQ may confirm just as the sheet closes. Keep the server
                // poll alive until it succeeds, expires or is cancelled.
                qqLoginTask?.cancel()
                let task = Task { await login() }
                qqLoginTask = task
                await task.value
            } else {
                await login()
            }
        }
        .onDisappear {
            if finishingQQ { return }
            qqLoginTask?.cancel()
            guard let id = flowID, !authorized else { return }
            Task { await cancel(id) }
        }
    }

    private func login() async {
        let thisAttempt = attempt
        if let flowID { await cancel(flowID) }
        guard !Task.isCancelled, attempt == thisAttempt else { return }
        flowID = nil
        qrCode = nil
        officialLink = nil
        verificationURL = nil
        verificationRequired = false
        loading = true
        error = nil
        status = "正在生成二维码…"
        do {
            let response = try await model.request(path("login"), method: "POST", body: [:])
            guard let id = response["flowId"] as? String, UUID(uuidString: id) != nil else {
                throw failure("平台没有返回有效的扫码会话。")
            }
            guard !Task.isCancelled, attempt == thisAttempt else {
                Task { await cancel(id) }
                return
            }
            flowID = id
            let url = provider.officialURL(response["qrUrl"])
            officialLink = url
            if let png = response["qrImage"] as? String {
                qrCode = imageFromDataURL(png, prefix: "data:image/png;base64,")
            }
            if qrCode == nil, let url { qrCode = makeQRCode(url.absoluteString) }
            guard qrCode != nil else { throw failure("平台没有返回有效的二维码。") }
            status = "用另一台设备的\(provider.scanner)扫码"
            loading = false

            let interval = max(2, min(10, (response["pollIntervalMs"] as? Double ?? 2_000) / 1_000))
            let fallback = Date().addingTimeInterval(120)
            let expires = (response["expiresAt"] as? Double).map { Date(timeIntervalSince1970: $0 / 1_000) } ?? fallback
            while Date() < expires {
                try await Task.sleep(for: .seconds(interval))
                guard !Task.isCancelled, attempt == thisAttempt else { return }
                let result = try await poll(id)
                guard !Task.isCancelled, attempt == thisAttempt else { return }
                if try apply(result) {
                    if provider == .qq && authorized { await onQQConnected() }
                    return
                }
            }
            throw failure("二维码已过期，请重新获取。")
        } catch {
            guard !Task.isCancelled, attempt == thisAttempt else { return }
            loading = false
            status = "暂时无法连接"
            self.error = error.localizedDescription
            if let flowID { await cancel(flowID); self.flowID = nil }
        }
    }

    private func checkVerification() async {
        guard let id = flowID, !retryingVerification else { return }
        retryingVerification = true
        defer { retryingVerification = false }
        do {
            let result = try await poll(id)
            _ = try apply(result)
        } catch {
            self.error = error.localizedDescription
            verificationRequired = false
        }
    }

    private func apply(_ result: [String: Any]) throws -> Bool {
        switch result["state"] as? String {
        case "authorized":
            status = "音乐账号已连接"
            authorized = true
            verificationRequired = false
            return true
        case "scanned":
            status = "已扫码，请在官方 App 内确认"
        case "waiting":
            status = "等待扫码或确认，稍后可再次查询"
        case "verification_required":
            verificationRequired = true
            verificationURL = validatedHTTPS(result["verificationUrl"], hosts: ["music.163.com", "st.music.163.com", "c.dun.163.com", "ac.dun.163.com"])
            status = result["message"] as? String ?? "平台要求额外安全验证。"
            return true
        case "expired":
            throw failure("二维码已过期，请重新获取。")
        default:
            throw failure("平台暂时无法返回扫码状态。")
        }
        return false
    }

    private func poll(_ id: String) async throws -> [String: Any] {
        try await model.request(path("poll"), method: "POST", body: ["flowId": id])
    }

    private func cancel(_ id: String) async {
        _ = try? await model.request(path("cancel"), method: "POST", body: ["flowId": id])
    }

    private func path(_ action: String) -> String { "/api/music-accounts/\(provider.rawValue)/\(action)" }

    private func failure(_ message: String) -> NSError {
        NSError(domain: "TongpinMusicAccount", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private func makeQRCode(_ text: String) -> UIImage? {
        let generator = CIFilter.qrCodeGenerator()
        generator.message = Data(text.utf8)
        guard let output = generator.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: image)
    }
}

struct NativeBilibiliPreviewButton: View {
    @ObservedObject var model: NativeAppModel
    let track: MusicTrack

    private var active: Bool { model.previewTrack?.id == track.id }

    var body: some View {
        Button { Task { await model.previewBilibili(track) } } label: {
            Group {
                if active && model.previewLoading { ProgressView().controlSize(.small) }
                else { Image(systemName: active ? "stop.fill" : "headphones") }
            }
            .frame(width: 38, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(active ? model.previewLoading ? "取消加载试听" : "停止试听" : "试听\(track.title)")
        .accessibilityIdentifier("bilibili.preview.\(track.id)")
    }
}

struct NativeBilibiliQualityButton: View {
    @ObservedObject var model: NativeAppModel
    let track: MusicTrack
    @State private var loading = false
    @State private var detail: String?
    @State private var hasQuality = false
    @State private var showDetail = false

    var body: some View {
        Button {
            if hasQuality { showDetail = true }
            else { Task { await lookup() } }
        } label: {
            Group {
                if loading { ProgressView().controlSize(.small) }
                else { Image(systemName: "waveform").font(.footnote.weight(.semibold)) }
            }
            .frame(width: 34, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(loading)
        .accessibilityLabel("查询\(track.title)的音质")
        .alert("B 站音质", isPresented: $showDetail) {
            Button("好", role: .cancel) {}
        } message: {
            Text(detail ?? "平台未提供音质参数。")
        }
    }

    private func lookup() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let path = model.scoped("/api/resolve?trackId=\(model.query(track.id))&metadata=1")
            let response = try await model.request(path)
            detail = label(response["quality"] as? [String: Any] ?? [:])
            hasQuality = response["quality"] is [String: Any]
        } catch {
            detail = "暂时查不到这条视频的音质。\(error.localizedDescription)"
        }
        showDetail = true
    }

    private func label(_ quality: [String: Any]) -> String {
        let format = (quality["format"] as? String ?? "").uppercased()
        let bitrate = positive(quality["bitrate"])
        let sampleRate = positive(quality["sampleRate"])
        let bitDepth = positive(quality["bitDepth"])
        let lossless = quality["lossless"] as? Bool == true
        var parts: [String] = []
        if !format.isEmpty { parts.append(format) }
        if lossless {
            let hiRes = quality["level"] as? String == "hires"
                && bitDepth > 0 && sampleRate > 0 && (bitDepth > 16 || sampleRate > 48_000)
            parts.append(hiRes ? "Hi-Res" : "无损")
        }
        if bitrate > 0 { parts.append("\(Int((bitrate / 1_000).rounded())) kbps") }
        if bitDepth > 0 { parts.append("\(Int(bitDepth)) bit") }
        if sampleRate > 0 { parts.append(String(format: "%g kHz", sampleRate / 1_000)) }
        return parts.isEmpty ? "平台未提供可确认的音质参数。" : parts.joined(separator: " · ")
    }

    private func positive(_ value: Any?) -> Double {
        let number = (value as? NSNumber)?.doubleValue ?? 0
        return number.isFinite && number <= 100_000_000 ? max(number, 0) : 0
    }
}

struct NativeSaveTrackView: View {
    @ObservedObject var model: NativeAppModel
    let track: MusicTrack
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var working = false
    @State private var error: String?
    @State private var showingCreate = false

    private var playlists: [NativePlaylist] {
        model.playlists.compactMap(NativePlaylist.init).filter(\.isCustom)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    libraryTrackLabel(track, theme: theme)
                }
                Section("自建歌单") {
                    if playlists.isEmpty {
                        Text("这里还没有自建歌单。").foregroundStyle(.secondary)
                    }
                    ForEach(playlists) { playlist in
                        let containsTrack = playlist.tracks.contains { $0.id == track.id }
                        Button {
                            Task { await save(in: playlist) }
                        } label: {
                            Label(playlist.name, systemImage: containsTrack ? "checkmark.circle.fill" : "music.note.list")
                                .lineLimit(1)
                        }
                        .disabled(working || containsTrack)
                    }
                    Button("新建歌单并保存", systemImage: "plus") { showingCreate = true }
                        .disabled(working)
                }
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
            .navigationTitle("存到歌单")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(working) } }
            .sheet(isPresented: $showingCreate) {
                LibraryInputSheet(action: .create) { _, name, _, id in
                    let response = try await model.request("/api/playlists", method: "POST", body: ["name": name, "requestId": id])
                    guard let row = response["playlist"] as? [String: Any],
                          let playlist = NativePlaylist(row) else { return }
                    model.adoptNativePlaylist(row)
                    try await add(to: playlist)
                }
            }
        }
        .tint(theme.accent)
        .preferredColorScheme(theme.colorScheme)
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(working)
    }

    private func save(in playlist: NativePlaylist) async {
        guard !working else { return }
        working = true
        defer { working = false }
        do {
            try await add(to: playlist)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func add(to playlist: NativePlaylist) async throws {
        let path = model.scoped("/api/playlists/\(playlist.id)/tracks")
        let response = try await model.request(path, method: "POST", body: ["trackId": track.id])
        if let saved = response["playlist"] as? [String: Any] { model.adoptNativePlaylist(saved) }
    }
}
