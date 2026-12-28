import SwiftUI
import WebKit
import OSLog

struct NativeLyricsDocument: Equatable {
    var lrc: String = ""
    var translation: String = ""
    var instrumental: Bool = false
    var wordLyrics: [String: String]? = nil
}

private let playerPaper = Color(red: 1, green: 0.978, blue: 0.943)
private let playerAccent = Color(red: 0.26, green: 0.42, blue: 0.57)

private struct PlayerCover {
    let url: URL
    let image: CGImage
    let palette: PlayerPalette

    static func load(from url: URL) async -> PlayerCover? {
        guard let image = await NativeArtwork.load(from: url, maxPixelSize: 1024), !Task.isCancelled else { return nil }
        return PlayerCover(url: url, image: image, palette: PlayerPalette.sample(image))
    }
}

private struct PlayerPalette: Equatable {
    let accent: UInt
    let secondary: UInt
    let background: UInt

    static let resonance = Self(accent: 0x121118, secondary: 0x0D0C12, background: 0x07070A)
    static let neutral = Self(accent: 0x494C54, secondary: 0x3C3F46, background: 0x25272B)

    var webColors: [String] {
        [accent, secondary, background].map { String(format: "#%06X", Int($0)) }
    }

    static func sample(_ image: CGImage) -> Self {
        guard let pixels = NativeArtwork.sample(image)?.pixels else { return .neutral }
        var buckets: [Int: (sum: SIMD3<Double>, weight: Double)] = [:]
        for index in stride(from: 0, to: pixels.count, by: 4) {
            let alpha = Double(pixels[index + 3])
            guard alpha >= 38 else { continue }
            let rgb = SIMD3(Double(pixels[index]), Double(pixels[index + 1]), Double(pixels[index + 2])) / alpha
            let lightness = (rgb.min() + rgb.max()) / 2
            let saturation = (rgb.max() - rgb.min()) / max(0.01, 1 - abs(2 * lightness - 1))
            // Keep borders and lettering from dominating the color of the artwork.
            let toneWeight = (lightness < 0.08 || lightness > 0.94) ? 0.04 : 1 - abs(lightness - 0.5)
            let weight = alpha / 255 * toneWeight * (0.2 + 1.8 * saturation)
            let bin = SIMD3<Int>(rgb * 15)
            let key = (bin.x << 8) | (bin.y << 4) | bin.z
            buckets[key, default: (.zero, 0)].sum += rgb * weight
            buckets[key, default: (.zero, 0)].weight += weight
        }

        let ranked = buckets.sorted {
            $0.value.weight == $1.value.weight ? $0.key < $1.key : $0.value.weight > $1.value.weight
        }
        guard let first = ranked.first?.value else { return .neutral }
        let dominant = first.sum / first.weight
        func score(_ bucket: (sum: SIMD3<Double>, weight: Double)) -> Double {
            let offset = bucket.sum / bucket.weight - dominant
            return pow(bucket.weight, 0.75) * (0.06 + (offset * offset).sum() / 3)
        }
        let second = ranked.dropFirst().prefix(47).max { score($0.value) < score($1.value) }?.value
        let secondary = second.map { $0.sum / $0.weight } ?? dominant
        return Self(accent: tone(dominant, lightness: 0.36),
                    secondary: tone(secondary, lightness: 0.30),
                    background: tone(dominant, lightness: 0.20))
    }

    private static func tone(_ rgb: SIMD3<Double>, lightness: Double) -> UInt {
        let originalLightness = (rgb.min() + rgb.max()) / 2
        let chroma = rgb.max() - rgb.min()
        let saturation = chroma / max(0.01, 1 - abs(2 * originalLightness - 1))
        let softenedChroma = min(0.64, saturation * 0.78) * 2 * lightness
        let tinted = (rgb - originalLightness) * (softenedChroma / max(0.01, chroma)) + lightness
        let channels = SIMD3<UInt>((tinted * 255).rounded(.toNearestOrAwayFromZero))
        return (channels.x << 16) | (channels.y << 8) | channels.z
    }
}

private extension NativeAppModel {
    var showsSharedPlayback: Bool { roomId != nil && playbackUsesSharedSource && isPlaying }

    var transportLabel: String {
        if playsElsewhere { return "在这台继续听" }
        if isWaitingForRoomStart { return "即将同步播放" }
        if isPreparing { return "正在获取音源" }
        if canRetryPlayback && !localRoomPaused { return "重试播放" }
        if roomId != nil { return isPlaying ? "共享暂停" : "共享播放" }
        return isPlaying ? "暂停" : "播放"
    }

    var transportSymbol: String {
        if playsElsewhere { return "arrow.down.to.line" }
        if isWaitingForRoomStart || isPreparing { return "hourglass" }
        if canRetryPlayback && !localRoomPaused { return "arrow.clockwise" }
        return isPlaying ? "pause.fill" : "play.fill"
    }
}

struct NativeMiniPlayer: View {
    @ObservedObject var model: NativeAppModel
    var openPlayer: () -> Void
    @AppStorage(NativePreferences.miniGradient) private var miniGradient = true
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @State private var showQueue = false

    var body: some View {
        if let track = model.current {
            HStack(spacing: 5) {
                Button(action: openPlayer) {
                    HStack(spacing: 10) {
                        PlayerArtwork(url: track.cover).frame(width: 42, height: 42).clipShape(Circle())
                        VStack(alignment: .leading, spacing: 3) {
                            Text(track.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                            Text(subtitle(for: track))
                                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("打开播放器，\(track.title)")
                .accessibilityIdentifier("player.open")
                VStack(alignment: .trailing, spacing: 3) {
                    Text(platformName(track.platform)).font(.system(size: 9, weight: .semibold))
                        .padding(.horizontal, 5).padding(.vertical, 2)
                        .foregroundStyle(theme == .resonance ? theme.ink : sourceTint(track.platform))
                        .background(theme == .resonance ? theme.soft : sourceTint(track.platform).opacity(0.1), in: Capsule())
                    if let quality = model.playbackQuality, !quality.isEmpty {
                        Text(quality).font(.system(size: 8, weight: .medium)).foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: 60)
                Button { Task { await model.togglePlayback() } } label: {
                    Image(systemName: model.transportSymbol)
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 31, height: 31)
                        .overlay(Circle().strokeBorder(.primary.opacity(0.52), lineWidth: 1.3))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(model.transportLabel)
                .disabled(model.isWaitingForRoomStart || model.isPreparing || model.recoveringRoomSync || model.roomConnectionLost)
                Button { showQueue = true } label: {
                    Image(systemName: "list.bullet").font(.system(size: 19, weight: .medium))
                        .frame(width: 36, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(model.usesRandomRoomPool ? "点歌池" : "待播列表")
                .accessibilityIdentifier("player.queue")
            }
            .buttonStyle(.plain)
            .padding(.leading, 8).padding(.trailing, 5).padding(.vertical, 3)
            .background {
                Capsule().fill(theme.panel)
                if miniGradient {
                    Capsule().fill(LinearGradient(colors: [theme.tint, theme.panel], startPoint: .leading, endPoint: .trailing))
                }
                GeometryReader { geometry in
                    let fraction = track.duration > 0 ? min(1, max(0, model.position / track.duration)) : 0
                    Rectangle().fill(theme.accent.opacity(0.08)).frame(width: geometry.size.width * fraction)
                }.clipShape(Capsule())
            }
            .overlay(Capsule().strokeBorder(theme.line, lineWidth: 1))
            .shadow(color: .black.opacity(0.10), radius: 9, y: 3)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .sheet(isPresented: $showQueue) { NativePlaybackQueue(model: model) }
        }
    }

    private func subtitle(for track: MusicTrack) -> String {
        if model.playsElsewhere { return "另一台设备正在播放" }
        if model.localRoomPaused { return "本机已暂停" }
        if model.recoveringRoomSync { return "正在恢复同步…" }
        if model.roomConnectionLost { return "正在重连…" }
        if model.recoveringSource { return "正在恢复这首歌的音源…" }
        if model.isWaitingForRoomStart { return "即将同步播放" }
        if model.isPreparing { return "正在获取音源…" }
        if model.canRetryPlayback { return "播放失败 · 点播放重试" }
        if model.showsSharedPlayback { return "正在使用会员增益" }
        return track.artist
    }

    private func platformName(_ platform: String) -> String {
        switch platform {
        case "netease": "网易云"
        case "qq": "QQ 音乐"
        case "bilibili": "B 站"
        case "kugou": "酷狗"
        case "bodian": "波点"
        default: "未知音源"
        }
    }

    private func sourceTint(_ platform: String) -> Color {
        switch platform {
        case "netease": Color(red: 0.64, green: 0.23, blue: 0.20)
        case "qq": Color(red: 0.26, green: 0.49, blue: 0.31)
        case "bilibili": Color(red: 0.67, green: 0.26, blue: 0.45)
        case "kugou": Color(hex: 0x2474B9)
        case "bodian": Color(hex: 0x187D76)
        default: playerAccent
        }
    }
}

struct NativePlaybackView: View {
    @ObservedObject var model: NativeAppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(NativePreferences.lyricsStyle) private var lyricStyle = "tempera"
    @AppStorage(NativePreferences.theme) private var appTheme: NativeTheme = .defaultTheme
    @AppStorage("tongpin.player.showTranslation") private var showTranslation = false
    @AppStorage(NativePreferences.showVolume) private var showVolume = false
    @State private var showsLyrics = false
    @State private var showQueue = false
    @State private var songToSwitch: MusicTrack?
    @State private var lyrics: NativeLyricsDocument?
    @State private var loadedLyricRequest: LyricRequest?
    @State private var lyricError: String?
    @State private var lyricRetry = 0
    @State private var cover: PlayerCover?
    @State private var sliderValue = 0.0
    @State private var editingSlider = false
    @State private var volume = 0.65
    @State private var wheelCenterY: Double?

    var body: some View {
        ZStack {
            backdrop
            if let track = model.current {
                if showsLyrics, let lyrics = lyricDocument(for: track), lyricStyle != "scroll", lyricStyle != "kinetic" {
                    NativeEmbeddedLyrics(url: model.baseURL.appending(path: "lyrics-embed.html"), track: track,
                                         document: lyrics, position: model.position, playing: model.localAudioPlaying,
                                         style: lyricStyle, showTranslation: false, reduceMotion: reduceMotion,
                                         layer: "background", wheelCenterY: wheelCenterY, palette: palette.webColors)
                        .opacity(0.7)
                        .ignoresSafeArea()
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                    LinearGradient(colors: [.clear, .black.opacity(0.12), .black.opacity(0.42)],
                                   startPoint: .top, endPoint: .bottom)
                        .ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
                }
                GeometryReader { geometry in
                    let landscape = geometry.size.width >= 660 && geometry.size.height <= 540
                    VStack(spacing: 0) {
                        header
                            .padding(.horizontal, 24)
                            .padding(.bottom, landscape ? 1 : 12)
                        if landscape {
                            HStack(spacing: 30) {
                                measuredPane(track, square: min(320, geometry.size.height - 65))
                                playbackControls(track).frame(maxWidth: 410)
                            }
                            .padding(.horizontal, 26)
                        } else {
                            measuredPane(track, square: min(345, geometry.size.width - 60, geometry.size.height * 0.49))
                            playbackControls(track)
                                .frame(maxWidth: 450)
                                .padding(.top, 15)
                                .padding(.horizontal, 30)
                                .padding(.bottom, geometry.size.height < 650 ? 5 : 20)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .onPreferenceChange(PlayerPaneCenter.self) { center in
                        let height = geometry.size.height + geometry.safeAreaInsets.top + geometry.safeAreaInsets.bottom
                        wheelCenterY = height > 0 ? center / height : nil
                    }
                }
            } else {
                VStack(spacing: 15) {
                    Text("还没有正在播放的歌曲").font(.headline)
                    Button("返回") { dismiss() }.buttonStyle(.bordered)
                }
            }
        }
        .foregroundStyle(playerPaper)
        .preferredColorScheme(.dark)
        .onAppear {
            sliderValue = model.position
            volume = Double(model.player.volume)
        }
        .onChange(of: model.position) { _, value in
            if !editingSlider { sliderValue = value }
        }
        .task(id: coverURL) {
            guard let url = coverURL else {
                cover = nil
                return
            }
            guard cover?.url != url else { return }
            let loaded = await PlayerCover.load(from: url)
            if !Task.isCancelled, url == coverURL { cover = loaded }
        }
        .task(id: lyricTaskKey) {
            lyrics = nil
            loadedLyricRequest = nil
            lyricError = nil
            guard let request = lyricTaskKey else { return }
            do {
                let document = try await model.loadLyricDocument()
                guard !Task.isCancelled, request == lyricTaskKey else { return }
                lyrics = document
                loadedLyricRequest = request
            } catch {
                guard !Task.isCancelled, request == lyricTaskKey, !(error is CancellationError) else { return }
                lyricError = error.localizedDescription
                loadedLyricRequest = request
            }
        }
        .sheet(isPresented: $showQueue) { NativePlaybackQueue(model: model) }
        .sheet(item: $songToSwitch) { song in NativeTrackVersionsView(model: model, song: song) }
    }

    private var coverURL: URL? { NativeArtwork.url(from: model.current?.cover) }
    private var currentCover: PlayerCover? { cover?.url == coverURL ? cover : nil }
    private var palette: PlayerPalette { appTheme == .resonance ? .resonance : currentCover?.palette ?? .neutral }

    private struct LyricRequest: Equatable {
        let trackID: String
        let roomID: String?
        let retry: Int
    }

    private var lyricTaskKey: LyricRequest? {
        guard showsLyrics, let trackID = model.current?.id else { return nil }
        return LyricRequest(trackID: trackID, roomID: model.roomId, retry: lyricRetry)
    }

    private func lyricDocument(for track: MusicTrack) -> NativeLyricsDocument? {
        guard loadedLyricRequest?.trackID == track.id, loadedLyricRequest == lyricTaskKey else { return nil }
        return lyrics
    }

    private var lyricAvatar: NativeLyricAvatar? {
        guard lyricStyle == "cappella" else { return nil }
        let name = model.username ?? "你"
        let profile = model.profileAvatar
        return NativeLyricAvatar(label: name, initials: profile?["text"] as? String ?? String(name.prefix(1)),
                                 color: profile?["color"] as? String ?? "#a3ad94", url: profile?["image"] as? String)
    }

    private var backdrop: some View {
        GeometryReader { geometry in
            ZStack {
                LinearGradient(colors: [Color(hex: palette.accent), Color(hex: palette.secondary), Color(hex: palette.background)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                if let currentCover, appTheme != .resonance {
                    Image(decorative: currentCover.image, scale: 1).resizable().scaledToFill()
                        .frame(width: geometry.size.width + 120, height: geometry.size.height + 120)
                        .clipped().blur(radius: 63).saturation(0.92)
                        .opacity(0.45)
                        .transition(.opacity)
                }
                LinearGradient(stops: [
                    .init(color: .black.opacity(0.18), location: 0),
                    .init(color: .black.opacity(0.36), location: 0.54),
                    .init(color: .black.opacity(0.58), location: 1)
                ], startPoint: .topLeading, endPoint: .bottomTrailing)
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
            .clipped()
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.28), value: palette)
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    private var header: some View {
        HStack {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left").font(.system(size: 19, weight: .medium))
                    .frame(width: 42, height: 42)
                    .background(.white.opacity(0.08), in: Circle())
                    .overlay(Circle().strokeBorder(.white.opacity(0.15), lineWidth: 1))
            }
            .accessibilityLabel("返回")
            .accessibilityIdentifier("player.close")
            Spacer()
            Text(model.roomId == nil ? "独自听" : "\(model.roomMembers.count) 人正在同频")
                .font(.caption2).foregroundStyle(playerPaper.opacity(0.63))
        }
        .buttonStyle(.plain)
    }

    private func measuredPane(_ track: MusicTrack, square: CGFloat) -> some View {
        mediaPane(track, square: square).background {
            GeometryReader { geometry in
                Color.clear.preference(key: PlayerPaneCenter.self, value: geometry.frame(in: .global).midY)
            }
        }
    }

    private func mediaPane(_ track: MusicTrack, square: CGFloat) -> some View {
        let roomId = model.roomId
        return ZStack {
            if showsLyrics, let lyrics = lyricDocument(for: track) {
                NativeEmbeddedLyrics(url: model.baseURL.appending(path: "lyrics-embed.html"), track: track,
                                     document: lyrics, position: model.position, playing: model.localAudioPlaying,
                                     style: lyricStyle, showTranslation: showTranslation, reduceMotion: reduceMotion,
                                     palette: palette.webColors, theme: appTheme.rawValue, avatar: lyricAvatar,
                                     canSeek: model.canSeekFromLyrics) { seconds in
                    guard model.roomId == roomId, model.current?.id == track.id, model.canSeekFromLyrics else { return }
                    model.seek(seconds)
                }
                    .accessibilityIdentifier("player.lyricsPane")
                    .transition(.opacity)
            } else if showsLyrics {
                VStack(spacing: 12) {
                    if let lyricError, loadedLyricRequest == lyricTaskKey {
                        Text("歌词暂时加载失败").font(.subheadline.weight(.semibold))
                        Text(lyricError).font(.caption).foregroundStyle(playerPaper.opacity(0.7))
                        Button("重试") { lyricRetry += 1 }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("player.lyricsRetry")
                    } else {
                        ProgressView("正在加载歌词…").font(.subheadline)
                    }
                }
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)
            } else {
                Group {
                    if let currentCover {
                        Image(decorative: currentCover.image, scale: 1).resizable().scaledToFill()
                    } else {
                        Image(systemName: "music.note").font(.title3)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .background(Color(hex: palette.secondary))
                    }
                }
                .frame(width: max(50, square), height: max(50, square))
                .clipShape(RoundedRectangle(cornerRadius: appTheme.cardRadius(12)))
                .overlay(RoundedRectangle(cornerRadius: appTheme.cardRadius(12)).strokeBorder(.white.opacity(0.15), lineWidth: 1))
                .shadow(color: .black.opacity(0.33), radius: 24, y: 15)
                .accessibilityLabel("专辑封面")
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
    }

    private func playbackControls(_ track: MusicTrack) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(playbackStatus)
                        .font(.system(size: appTheme == .resonance ? 11 : 8, weight: .semibold))
                        .tracking(appTheme == .resonance ? (playbackStatus == "NOW PLAYING" ? 1.6 : 0) : 2.4)
                        .lineLimit(1, reservesSpace: true)
                        .foregroundStyle(playerPaper.opacity(0.58))
                    Text(track.title).font(.system(size: appTheme == .resonance ? 30 : 27, weight: .semibold)).lineLimit(1)
                    Text(track.artist).font(.system(size: appTheme == .resonance ? 15 : 13)).lineLimit(1)
                        .foregroundStyle(playerPaper.opacity(0.75))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                let liked = model.favorites.contains { $0.id == track.id }
                Button {
                    Task {
                        do { try await model.requestFavorite(track) }
                        catch { model.errorMessage = error.localizedDescription }
                    }
                } label: {
                    Image(systemName: liked ? "heart.fill" : "heart")
                        .font(.system(size: 24, weight: .regular))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(liked ? "取消喜欢" : "添加到我喜欢")
            }
            seekBar(track)
            transport
            if model.canRetryPlayback, let issue = model.lastPlaybackIssue, issue.trackId == track.id {
                Text(issue.message)
                    .font(.caption)
                    .foregroundStyle(playerPaper)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("player.playbackIssue")
            }
            if model.playsElsewhere {
                Button { Task { await model.continueHere() } } label: {
                    Text("在这台继续听")
                        .font(.footnote.weight(.medium))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(playerPaper.opacity(0.10), in: Capsule())
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(model.isLoading)
                .accessibilityIdentifier("player.continueHere")
            }
            if showVolume {
                HStack(spacing: 12) {
                    Image(systemName: "speaker.wave.2").font(.system(size: 12))
                    Slider(value: $volume).tint(playerPaper)
                        .accessibilityLabel("本机音量")
                        .onChange(of: volume) { _, value in model.player.volume = Float(value) }
                }
                .foregroundStyle(playerPaper.opacity(0.64))
                .padding(.horizontal, 35)
            }
            // The audio quality clears while a new track is resolving. Keep the controls anchored.
            Text("音质")
                .font(.caption2)
                .hidden()
                .frame(maxWidth: .infinity)
                .overlay {
                    HStack(spacing: 16) {
                        if let quality = model.playbackQuality, !quality.isEmpty {
                            Text(quality).font(.caption2).lineLimit(1)
                        }
                        if model.roomId == nil {
                            Button { songToSwitch = track } label: {
                                Label("切换版本", systemImage: "arrow.left.arrow.right").font(.caption2.weight(.semibold))
                            }
                            .buttonStyle(.plain)
                            .disabled(model.playsElsewhere)
                            .accessibilityIdentifier("player.versions")
                        }
                    }
                    .foregroundStyle(playerPaper.opacity(0.68))
                }
                .padding(.top, 10)
        }
    }

    private var playbackStatus: String {
        if model.playsElsewhere { return "另一台设备正在播放" }
        if model.localRoomPaused { return "本机已暂停" }
        if model.recoveringRoomSync { return "正在恢复同步…" }
        if model.roomConnectionLost { return "正在重连…" }
        if model.recoveringSource { return "正在恢复这首歌的音源…" }
        if model.isWaitingForRoomStart { return "即将同步播放" }
        if model.isPreparing { return "正在获取音源…" }
        if model.canRetryPlayback { return "播放失败 · 点播放重试" }
        if model.showsSharedPlayback { return "正在使用会员增益" }
        return model.isPlaying ? "NOW PLAYING" : "已暂停"
    }

    private func seekBar(_ track: MusicTrack) -> some View {
        let maximum = max(1, track.duration)
        let displayed = min(maximum, max(0, editingSlider ? sliderValue : model.position))
        return VStack(spacing: 0) {
            GeometryReader { geometry in
                let width = max(1, geometry.size.width - 8)
                let fraction = displayed / maximum
                ZStack(alignment: .leading) {
                    Capsule().fill(playerPaper.opacity(0.25)).frame(height: 3)
                    Capsule().fill(playerPaper.opacity(0.83)).frame(width: width * fraction + 4, height: 3)
                    Circle().fill(playerPaper).frame(width: 8, height: 8).offset(x: width * fraction)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard !model.isWaitingForRoomStart else { return }
                        editingSlider = true
                        sliderValue = maximum * min(1, max(0, (value.location.x - 4) / width))
                    }
                    .onEnded { _ in
                        if editingSlider && !model.isWaitingForRoomStart { model.seek(sliderValue) }
                        editingSlider = false
                    })
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("播放进度")
                .accessibilityValue(playbackTime(displayed))
                .accessibilityAdjustableAction { direction in
                    guard !model.playsElsewhere && !model.isWaitingForRoomStart else { return }
                    switch direction {
                    case .increment: model.seek(min(maximum, displayed + 10))
                    case .decrement: model.seek(max(0, displayed - 10))
                    @unknown default: break
                    }
                }
            }
            .allowsHitTesting(!model.playsElsewhere && !model.isWaitingForRoomStart)
            .frame(height: 28)
            HStack {
                Text(playbackTime(displayed))
                Spacer()
                Text(playbackTime(track.duration))
            }
            .font(.caption2.monospacedDigit())
            .foregroundStyle(playerPaper.opacity(0.64))
        }
        .padding(.top, 11)
    }

    private var transport: some View {
        HStack(spacing: 0) {
            if model.roomId == nil { playbackOptions.disabled(model.playsElsewhere) }
            else {
                transportButton(model.localRoomPaused ? "headphones" : "pause.circle",
                                label: model.localRoomPaused ? "跟回房间" : "仅暂停本机", id: "player.localPause") {
                    Task { await model.toggleLocalRoomPause() }
                }
                .disabled(model.followingRoom || model.localRoomPaused && model.roomConnectionLost)
            }
            transportButton(showsLyrics ? "record.circle" : "text.alignleft", label: showsLyrics ? "切换到封面" : "切换到歌词", id: "player.toggleLyrics") {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.24)) { showsLyrics.toggle() }
            }
            transportButton(model.transportSymbol, label: model.transportLabel,
                            id: "player.playPause", size: model.playsElsewhere ? 19 : 33) {
                Task { await model.togglePlayback() }
            }
            .disabled(model.isWaitingForRoomStart || model.isPreparing || model.recoveringRoomSync || model.roomConnectionLost)
            transportButton("forward.end.fill", label: model.roomId == nil ? "下一首" : "投票切歌", id: "player.next") {
                Task { await model.next() }
            }
            .disabled(!model.canNext || model.playsElsewhere || model.isWaitingForRoomStart)
            .opacity(model.canNext && !model.playsElsewhere && !model.isWaitingForRoomStart ? 1 : 0.37)
            if model.roomId == nil {
                transportButton("list.bullet", label: model.usesRandomRoomPool ? "点歌池" : "待播列表", id: "player.fullQueue", size: 19) { showQueue = true }
            }
        }
        .padding(.top, 12)
    }

    private var playbackOptions: some View {
        Menu {
            Button { Task { await model.previous() } } label: { Label("上一首", systemImage: "backward.end") }
            Menu("播放顺序", systemImage: "repeat") {
                ForEach([("off", "顺序播放", "arrow.right"), ("all", "列表循环", "repeat"), ("one", "单曲循环", "repeat.1"), ("shuffle", "随机播放", "shuffle")], id: \.0) { entry in
                    Button { Task { await model.setPlaybackOrder(entry.0) } } label: {
                        Label(entry.1, systemImage: model.playbackOrder == entry.0 ? "checkmark" : entry.2)
                    }
                }
            }
            Menu("睡眠定时", systemImage: "timer") {
                if let deadline = model.sleepDeadline {
                    Text("将在 \(deadline.formatted(date: .omitted, time: .shortened)) 暂停")
                }
                ForEach([15, 30, 45, 60, 90, 120], id: \.self) { minutes in
                    Button("\(minutes) 分钟") { model.setSleepMinutes(minutes) }
                }
                Button("本曲结束后暂停") { Task { await model.setSleepAfterTrack(true) } }
                Button("关闭定时") {
                    model.setSleepMinutes(nil)
                    Task {
                        if model.sleepAfterTrack { await model.setSleepAfterTrack(false) }
                    }
                }
            }
        } label: {
            Image(systemName: model.sleepAfterTrack || model.sleepDeadline != nil ? "timer" : "ellipsis.circle")
                .font(.system(size: 20, weight: .medium))
                .frame(maxWidth: .infinity, minHeight: 54)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("播放顺序与睡眠定时")
    }

    private func transportButton(_ icon: String, label: String, id: String, size: CGFloat = 21,
                                 action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: size, weight: .medium))
                .frame(maxWidth: .infinity, minHeight: 54)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

private struct NativeTrackVersionsView: View {
    @ObservedObject var model: NativeAppModel
    let song: MusicTrack
    @Environment(\.dismiss) private var dismiss
    @State private var versions: [NativeTrackVersion] = []
    @State private var loading = true
    @State private var switching = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section(song.title) {
                    if loading { ProgressView("正在检查各平台音源…") }
                    else if versions.isEmpty && error == nil { Text("暂时没有其他可确认的版本").foregroundStyle(.secondary) }
                    ForEach(versions) { version in
                        Button { Task { await choose(version) } } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(version.track.platformLabel).font(.subheadline.weight(.semibold))
                                    Text(version.quality ?? description(for: version)).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if version.id == song.id { Text("当前来源").font(.caption).foregroundStyle(.secondary) }
                                else if version.available { Image(systemName: "arrow.left.arrow.right") }
                            }
                        }
                        .disabled(switching || !version.available || version.id == song.id || model.playsElsewhere)
                        .accessibilityIdentifier("player.version.\(version.id)")
                    }
                    if switching { ProgressView("正在切换来源…") }
                    if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                }
            }
            .navigationTitle("切换版本")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
        }
        .task {
            do { versions = try await model.versions(for: song) }
            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            loading = false
        }
    }

    private func description(for version: NativeTrackVersion) -> String {
        switch version.availability {
        case "available": "可播放"
        case "unavailable": "暂时不可播放"
        default: "暂未确认"
        }
    }

    private func choose(_ version: NativeTrackVersion) async {
        guard !switching, version.available else { return }
        switching = true
        error = nil
        defer { switching = false }
        do {
            try await model.replaceVersion(with: version.track, matching: song.id)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

private struct PlayerPaneCenter: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private struct NativePlaybackQueue: View {
    @ObservedObject var model: NativeAppModel
    @AppStorage(NativePreferences.theme) private var theme: NativeTheme = .defaultTheme
    @Environment(\.dismiss) private var dismiss
    @State private var confirmClear = false
    @State private var editMode: EditMode = .inactive
    @State private var isSavingOrder = false
    @State private var snapshot: NativePlaylistSnapshot?
    @State private var savedQueue = false
    @State private var showSearch = false

    var body: some View {
        NavigationStack {
            List {
                if savedQueue { Text("已保存待播歌单").font(.footnote).foregroundStyle(.secondary) }
                if let track = model.current {
                    Section("正在播放") { row(track, icon: model.isPlaying ? "waveform" : "pause.fill") }
                }
                Section {
                    if model.roomTracks.isEmpty {
                        Text(model.usesRandomRoomPool ? "点歌池为空，添加歌曲后会随机选出下一首。" : "待播列表为空").foregroundStyle(.secondary)
                    }
                    ForEach(model.roomTracks) { track in
                        row(track, icon: nil, status: poolStatus(track))
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                if model.roomId == nil || model.usesRandomRoomPool {
                                    Button("移除", role: .destructive) { Task { await model.removeFromQueue(track) } }
                                }
                            }
                            .contextMenu {
                                if model.roomId == nil {
                                    Button("下一首播放", systemImage: "text.line.first.and.arrowtriangle.forward") {
                                        Task { await model.playNext(track) }
                                    }
                                }
                                if model.roomId == nil || model.usesRandomRoomPool {
                                    Button(model.usesRandomRoomPool ? "从点歌池移除" : "移除", systemImage: "xmark", role: .destructive) {
                                        Task { await model.removeFromQueue(track) }
                                    }
                                }
                            }
                            .moveDisabled(isSavingOrder)
                    }
                    .onMove(perform: model.roomId == nil ? moveQueue : nil)
                } header: {
                    Text("\(model.usesRandomRoomPool ? "点歌池" : "接下来") · \(model.roomTracks.count)")
                } footer: {
                    if model.usesRandomRoomPool {
                        Text("按点歌先后展示。下一首随机抽取，播完或投票切歌后自动移除。")
                    }
                }
            }
            .environment(\.editMode, $editMode)
            .navigationTitle(model.roomId == nil ? "个人待播列表" : model.usesRandomRoomPool ? "房间点歌池" : "正在一起听")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                if model.roomId == nil {
                    ToolbarItemGroup(placement: .primaryAction) {
                        if model.queue.count > 1 {
                            Button(editMode == .active ? "结束编辑" : "排序") {
                                withAnimation { editMode = editMode == .active ? .inactive : .active }
                            }
                        }
                        if !model.queue.isEmpty && editMode == .inactive {
                            Button("存为歌单", systemImage: "music.note.list") {
                                snapshot = .queue(revision: model.queueRevision)
                            }
                            .accessibilityIdentifier("queue.savePlaylist")
                            Button("清空", role: .destructive) { confirmClear = true }
                        }
                    }
                } else if model.usesRandomRoomPool {
                    ToolbarItem(placement: .primaryAction) {
                        Button("加歌", systemImage: "plus") {
                            model.clearSearch()
                            model.searchPlatform = "all"
                            showSearch = true
                        }
                        .accessibilityIdentifier("queue.pool.add")
                    }
                }
            }
            .confirmationDialog("清空待播列表？", isPresented: $confirmClear, titleVisibility: .visible) {
                Button("清空待播列表", role: .destructive) { Task { await model.clearQueue() } }
            } message: { Text("正在播放的歌曲将继续播放。") }
            .sheet(item: $snapshot) { source in
                NativePlaylistSnapshotView(model: model, source: source, onSave: { savedQueue = true })
            }
            .sheet(isPresented: $showSearch) { NativeSearchView(model: model, palette: theme) }
        }
        .presentationDragIndicator(.visible)
    }

    private func moveQueue(_ offsets: IndexSet, to target: Int) {
        let queue = model.queue
        guard !isSavingOrder, offsets.count == 1, let index = offsets.first,
              queue.indices.contains(index), (0...queue.count).contains(target) else { return }
        let before = target == queue.count ? nil : queue[target]
        isSavingOrder = true
        Task {
            await model.reorderQueue(queue[index], before: before)
            isSavingOrder = false
        }
    }

    private func poolStatus(_ track: MusicTrack) -> String? {
        guard model.usesRandomRoomPool else { return nil }
        if model.current?.id == track.id { return "当前歌曲" }
        return model.queue.first?.id == track.id ? "随机下一首" : nil
    }

    private func row(_ track: MusicTrack, icon: String?, status: String? = nil) -> some View {
        HStack(spacing: 12) {
            PlayerArtwork(url: track.cover).frame(width: 42, height: 42).clipShape(RoundedRectangle(cornerRadius: 7))
            VStack(alignment: .leading, spacing: 3) {
                Text(track.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text(track.artist).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                if let status { Text(status).font(.caption2).foregroundStyle(playerAccent) }
            }
            Spacer()
            if let icon { Image(systemName: icon).foregroundStyle(playerAccent) }
            else { Text(playbackTime(track.duration)).font(.caption.monospacedDigit()).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PlayerArtwork: View {
    let url: String

    var body: some View {
        AsyncImage(url: URL(string: url)) { phase in
            if let image = phase.image { image.resizable().scaledToFill() }
            else {
                ZStack {
                    LinearGradient(colors: [Color(red: 0.66, green: 0.55, blue: 0.45), Color(red: 0.38, green: 0.42, blue: 0.49)],
                                   startPoint: .topLeading, endPoint: .bottomTrailing)
                    Image(systemName: "music.note").font(.title3).foregroundStyle(.white.opacity(0.84))
                }
            }
        }
        .clipped()
        .accessibilityHidden(true)
    }
}

private func playbackTime(_ seconds: Double) -> String {
    let value = seconds.isFinite ? Int(max(0, min(seconds, 86400))) : 0
    return String(format: "%d:%02d", value / 60, value % 60)
}

private struct NativeLyricAvatar: Equatable {
    let label: String
    let initials: String
    let color: String
    let url: String?
}

private struct NativeEmbeddedLyrics: UIViewRepresentable {
    let url: URL
    let track: MusicTrack
    let document: NativeLyricsDocument?
    let position: Double
    let playing: Bool
    let style: String
    let showTranslation: Bool
    let reduceMotion: Bool
    var layer = "lyrics"
    var wheelCenterY: Double? = nil
    let palette: [String]
    var theme = NativeTheme.defaultTheme.rawValue
    var avatar: NativeLyricAvatar? = nil
    var canSeek = false
    var onSeek: ((Double) -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator(page: self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        if onSeek != nil { configuration.userContentController.add(context.coordinator, name: "lyricSeek") }
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.page = self
        context.coordinator.update(view)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "lyricSeek")
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private let logger = Logger(subsystem: "xyz.otisuki.tongpin", category: "EmbeddedLyrics")
        var page: NativeEmbeddedLyrics
        private var ready = false
        private var previousPayload: Payload?
        private var previousClock: Clock?
        private var previousPalette: [String]?
        private var clockSequence = 0

        private struct Payload: Equatable {
            let track: MusicTrack
            let document: NativeLyricsDocument?
            let style: String
            let showTranslation: Bool
            let layer: String
            let theme: String
            let avatar: NativeLyricAvatar?
        }

        private struct Clock: Equatable {
            let seconds: Double
            let playing: Bool
            let reducedMotion: Bool
            let wheelCenterY: Double?
            let canSeek: Bool
        }

        init(page: NativeEmbeddedLyrics) { self.page = page }

        func update(_ view: WKWebView) {
            guard ready else { return }
            let clock = Clock(seconds: page.position.isFinite ? page.position : 0, playing: page.playing,
                              reducedMotion: page.reduceMotion, wheelCenterY: page.wheelCenterY, canSeek: page.canSeek)
            let payload = Payload(track: page.track, document: page.document, style: page.style,
                                  showTranslation: page.showTranslation, layer: page.layer, theme: page.theme, avatar: page.avatar)
            clockSequence += 1
            var clockArguments: [String: Any] = ["seconds": clock.seconds, "playing": clock.playing,
                                                 "reducedMotion": clock.reducedMotion, "trackId": page.track.id,
                                                 "sequence": clockSequence, "canSeek": clock.canSeek]
            if let center = clock.wheelCenterY { clockArguments["wheelCenterY"] = center }
            guard let clockJSON = encode(clockArguments) else { return }
            if previousPayload != payload {
                let track: [String: Any] = ["id": page.track.id, "title": page.track.title, "artist": page.track.artist,
                                            "album": page.track.album, "coverUrl": page.track.cover,
                                            "duration": page.track.duration.isFinite ? page.track.duration : 0]
                var data: [String: Any] = ["track": track, "lrc": page.document?.lrc ?? "",
                                           "translation": page.document?.translation ?? "",
                                           "instrumental": page.document?.instrumental ?? false,
                                           "loading": page.document == nil, "style": payload.style,
                                           "showTranslation": payload.showTranslation, "layer": payload.layer,
                                           "theme": payload.theme, "palette": page.palette]
                if let avatar = payload.avatar {
                    data["avatar"] = ["label": avatar.label, "initials": avatar.initials, "color": avatar.color,
                                       "url": avatar.url ?? ""]
                }
                if let wordLyrics = page.document?.wordLyrics { data["wordLyrics"] = wordLyrics }
                guard let trackJSON = encode(data) else { return }
                previousPayload = payload
                view.evaluateJavaScript("window.tongpinLyrics.setTrack(\(trackJSON), \(clockJSON))") { [weak self] _, error in
                    guard let self, let error else { return }
                    self.logger.error("Initial lyric bridge failed: \(error.localizedDescription, privacy: .public)")
                    self.previousPayload = nil
                }
            } else {
                if previousClock != clock {
                    view.evaluateJavaScript("window.tongpinLyrics.updateClock(\(clockJSON))")
                }
                if previousPalette != page.palette,
                   let paletteJSON = encode(["trackId": page.track.id, "colors": page.palette]) {
                    view.evaluateJavaScript("window.tongpinLyrics.setPalette(\(paletteJSON))")
                }
            }
            previousClock = clock
            previousPalette = page.palette
        }

        private func encode(_ payload: [String: Any]) -> String? {
            guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
            return String(data: data, encoding: .utf8)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "lyricSeek", message.frameInfo.isMainFrame, message.frameInfo.request.url == page.url,
                  page.layer == "lyrics", page.canSeek, let data = message.body as? [String: Any],
                  data["trackId"] as? String == page.track.id, let seconds = data["seconds"] as? Double,
                  seconds.isFinite, seconds >= 0, page.track.duration <= 0 || seconds <= page.track.duration else { return }
            page.onSeek?(seconds)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            previousPayload = nil
            previousClock = nil
            previousPalette = nil
            update(webView)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url, let frame = action.targetFrame else {
                decisionHandler(.cancel)
                return
            }
            let foliaURL = page.url.deletingLastPathComponent().appending(path: "folia/index.html")
            if frame.isMainFrame {
                decisionHandler(url == page.url ? .allow : .cancel)
            } else {
                decisionHandler(url == foliaURL || url.absoluteString == "about:blank" ? .allow : .cancel)
            }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            ready = false
            webView.load(URLRequest(url: page.url))
        }
    }
}
