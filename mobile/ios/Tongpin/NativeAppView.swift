import AVFoundation
import MediaPlayer
import SwiftUI

private struct NativeRoomClock {
    private struct Sample {
        let at: ContinuousClock.Instant
        let serverTime: Double
        let networkDelay: Double
    }

    private var fallback: Sample?
    private var samples: [Sample] = []

    mutating func estimate(serverTime: Double, serverReceivedAt: Double?,
                           requestStartedAt: ContinuousClock.Instant?, now: ContinuousClock.Instant) -> Double {
        if fallback == nil { fallback = Sample(at: now, serverTime: serverTime, networkDelay: .infinity) }
        if let requestStartedAt {
            let serverDuration = serverTime - (serverReceivedAt ?? serverTime)
            let delay = Self.milliseconds(requestStartedAt.duration(to: now)) - serverDuration
            if serverDuration >= 0, (-5...1_000).contains(delay) {
                samples.removeAll { $0.at.duration(to: now) > .seconds(120) }
                let networkDelay = max(0, delay)
                let bestDelay = min(networkDelay, samples.map(\.networkDelay).min() ?? .infinity)
                if networkDelay <= bestDelay + max(10, bestDelay * 0.25) {
                    samples.append(Sample(at: now, serverTime: serverTime + networkDelay / 2, networkDelay: networkDelay))
                    if samples.count > 12 { samples.removeFirst(samples.count - 12) }
                    let estimates = samples.filter { $0.networkDelay <= bestDelay + max(10, bestDelay * 0.25) }
                        .map { $0.serverTime + Self.milliseconds($0.at.duration(to: now)) }.sorted()
                    let midpoint = estimates.count / 2
                    let center = estimates.count.isMultiple(of: 2)
                        ? (estimates[midpoint - 1] + estimates[midpoint]) / 2 : estimates[midpoint]
                    fallback = Sample(at: now, serverTime: center, networkDelay: bestDelay)
                }
            }
        }
        // Push frames describe playback intent. They cannot measure their own delivery delay.
        return fallback.map { $0.serverTime + Self.milliseconds($0.at.duration(to: now)) } ?? serverTime
    }

    private static func milliseconds(_ duration: Duration) -> Double {
        let parts = duration.components
        return Double(parts.seconds) * 1_000 + Double(parts.attoseconds) / 1e15
    }
}


private final class NetEaseRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum NativeNetEasePublicAudio {
    static func secureCDN(_ url: URL, upgradingRedirect: Bool = false) -> URL? {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
              parts.scheme == "https" || (upgradingRedirect && parts.scheme == "http"),
              parts.host?.lowercased().hasSuffix(".music.126.net") == true,
              parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443,
              parts.fragment == nil, url.pathExtension.lowercased() == "mp3" else { return nil }
        parts.scheme = "https"
        return parts.url
    }

    static func resolve(_ outerURL: URL) async throws -> URL? {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 5
        let session = URLSession(configuration: configuration, delegate: NetEaseRedirectDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        let deadline = ContinuousClock.now + .seconds(5)
        var destination = outerURL
        var visited = Set<URL>()
        // Inspect the response header without downloading an entire recording.
        for _ in 0..<4 {
            let remaining = ContinuousClock.now.duration(to: deadline).components
            let timeout = min(3, Double(remaining.seconds) + Double(remaining.attoseconds) / 1e18)
            guard timeout > 0, visited.insert(destination).inserted else { return nil }
            var request = URLRequest(url: destination, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
            request.httpShouldHandleCookies = false
            request.setValue("bytes=0-4095", forHTTPHeaderField: "Range")
            request.setValue("audio/mpeg, audio/mp3", forHTTPHeaderField: "Accept")
            let (body, response) = try await session.bytes(for: request)
            body.task.cancel()
            guard let http = response as? HTTPURLResponse, http.url == destination else { return nil }
            if [200, 206].contains(http.statusCode), ["audio/mpeg", "audio/mp3"].contains(http.mimeType ?? "") {
                return destination
            }
            guard [301, 302, 303, 307, 308].contains(http.statusCode),
                  let location = http.value(forHTTPHeaderField: "Location"),
                  let redirect = URL(string: location, relativeTo: destination)?.absoluteURL,
                  let secure = secureCDN(redirect, upgradingRedirect: true) else { return nil }
            destination = secure
        }
        return nil
    }
}

enum NativePlaybackChecks {
    // JSON numbers also bridge to Bool. Only an actual JSON boolean can
    // authorize the mobile CDN hosts or FLAC format.
    private static func flag(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }

    static func kugouURL(_ result: [String: Any], trackId: String) -> URL? {
        let fields: Set<String> = ["source", "trackId", "kind", "url", "quality", "requestedQuality",
                                   "qualityLimited", "fallbackReason", "expiresAt", "preview",
                                   "serverReceivedAt", "serverTime", "accountSource", "shared",
                                   "roomDirect", "playbackVersion"]
        let account = flag(result["accountSource"])
        guard trackId.range(of: #"\Akugou:[0-9A-F]{32}\z"#, options: .regularExpression) != nil,
              result["source"] as? String == "kugou", result["trackId"] as? String == trackId,
              result["kind"] as? String == "full", result.keys.allSatisfy(fields.contains),
              result["preview"] == nil || flag(result["preview"]) == false,
              result["accountSource"] == nil || account != nil,
              result["shared"] == nil || flag(result["shared"]) != nil,
              result["roomDirect"] == nil || flag(result["roomDirect"]) != nil,
              result["playbackVersion"] == nil || (result["playbackVersion"] is NSNumber && flag(result["playbackVersion"]) == nil),
              let value = result["url"] as? String, value.utf8.count < 512,
              value.range(of: #"\Ahttps://(?:sharefs(?:\.tx)?|fsandroid|fsmobile\.tx)\.kugou\.com/[A-Za-z0-9_-]{12}/[A-Za-z0-9_-]{32}/v3/[A-Za-z0-9_-]{32}/yp/full/[A-Za-z0-9_-]{1,180}\.(?:mp3|flac)\z"#,
                          options: .regularExpression) != nil,
              let url = URL(string: value), url.absoluteString == value,
              account == true || url.host?.hasPrefix("sharefs") == true else { return nil }
        if url.pathExtension == "flac" {
            guard account == true, let quality = result["quality"] as? [String: Any],
                  quality["format"] as? String == "flac", flag(quality["lossless"]) == true else { return nil }
        }
        return url
    }

    static func matchesDuration(_ actual: Double, expected: Double) -> Bool {
        actual.isFinite && actual > 0 && (expected == 0 || abs(actual - expected) <= 3)
    }

    // AVPlayerItem can become ready before its duration is known. A nil
    // sample means this item was replaced, not that metadata is pending.
    @MainActor
    static func waitForDuration(expected: Double, deadline: ContinuousClock.Instant?,
                                sample: () -> Double?) async throws -> Bool {
        let grace = ContinuousClock.now + .milliseconds(2500)
        let limit = min(deadline ?? grace, grace)
        while true {
            try Task.checkCancellation()
            guard let actual = sample() else { return false }
            if actual.isFinite && actual != 0 { return matchesDuration(actual, expected: expected) }
            guard ContinuousClock.now < limit else { return false }
            try await Task.sleep(until: min(.now + .milliseconds(100), limit), clock: .continuous)
        }
    }
}

struct MusicTrack: Identifiable, Hashable {
    let id: String
    let title: String
    let artist: String
    let album: String
    let duration: Double
    let cover: String
    let platform: String
    let catalogPage: URL?
    let kugouRestricted: Bool
    let catalogPlayable: Bool
    let catalogOnly: Bool
    let kugouOnDemand: Bool
    let vip: Bool
    let requestedBy: String?
    let recommendationReason: String?

    static func playlistTracks(_ playlist: [String: Any]) -> [MusicTrack] {
        let importedKugou = playlist["platform"] as? String == "kugou"
        return (playlist["tracks"] as? [Any] ?? []).compactMap { MusicTrack($0, importedKugou: importedKugou) }
    }

    init?(_ value: Any?) {
        self.init(value, importedKugou: false)
    }

    private init?(_ value: Any?, importedKugou: Bool) {
        guard let item = value as? [String: Any], let id = item["id"] as? String, !id.isEmpty else { return nil }
        self.id = id
        self.title = item["title"] as? String ?? "未命名歌曲"
        self.artist = item["artist"] as? String ?? "未知艺术家"
        self.album = item["album"] as? String ?? ""
        let length = (item["duration"] as? NSNumber)?.doubleValue ?? 0
        self.duration = length.isFinite ? max(0, min(length, 86_400)) : 0
        self.cover = item["cover"] as? String ?? ""
        self.platform = item["platform"] as? String ?? id.split(separator: ":").first.map(String.init) ?? ""
        if platform == "kugou" || platform == "bodian" {
            let kugou = platform == "kugou"
            let pattern = kugou ? #"\Akugou:[A-F0-9]{32}\z"# : #"\Abodian:[1-9][0-9]{0,19}\z"#
            guard id.range(of: pattern, options: .regularExpression) != nil else { return nil }
            let sourceID = id.dropFirst(platform.count + 1)
            let page = kugou ? "https://www.kugou.com/song/#hash=\(sourceID)"
                : "https://h5app.kuwo.cn/m/bodian/playMusic.html?uid=-1&musicId=\(sourceID)&opusId="
            guard let url = URL(string: page) else { return nil }
            self.catalogPage = url
            // JSON numbers bridge to Bool too. Only an explicit false allows personal playback.
            let flag = item["catalogOnly"] as? NSNumber
            self.catalogPlayable = flag.map { CFGetTypeID($0) == CFBooleanGetTypeID() && !$0.boolValue } ?? false
            // Room requests are evaluated separately against live membership.
            self.catalogOnly = !catalogPlayable && (importedKugou || item["catalogOnly"] != nil)
        } else {
            self.catalogPage = nil
            self.catalogPlayable = false
            self.catalogOnly = false
        }
        let restricted = item["kugouRestricted"] as? NSNumber
        self.kugouRestricted = platform == "kugou" && restricted.map {
            CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue
        } == true
        self.kugouOnDemand = platform == "kugou" && catalogPlayable && item["catalogOrigin"] as? String == "kugou"
        self.vip = item["vip"] as? Bool ?? false
        self.requestedBy = item["requestedBy"] as? String
        self.recommendationReason = nativeRecommendationReason(item)
    }
}

enum NativeHomeFeed: String, Identifiable {
    case qqDaily = "qq.daily"
    case neteaseDaily = "netease.daily"
    case neteaseRadar = "netease.radar"
    case qqChart = "qq.chart"
    case neteaseChart = "netease.chart"

    var id: String { rawValue }
    static let personal: [NativeHomeFeed] = [.qqDaily, .neteaseDaily, .neteaseRadar]
    var isPersonal: Bool { Self.personal.contains(self) }
    var kind: String { self == .neteaseRadar ? "radar" : (isPersonal ? "daily" : "chart") }
    var platform: String { self == .qqDaily || self == .qqChart ? "qq" : "netease" }
    var platformTitle: String { platform == "qq" ? "QQ 音乐" : "网易云" }
    var kindTitle: String {
        if self == .neteaseRadar { return "私人雷达" }
        guard isPersonal else { return "热歌榜" }
        return platform == "qq" ? "每日 30 首" : "每日推荐"
    }
    var title: String { "\(platformTitle) · \(kindTitle)" }
    var path: String { "/api/home-music?platform=\(platform)&kind=\(kind)" }
}

struct NativeHomeFeedResult {
    enum Status: String {
        case ready, unavailable
        case authorizationRequired = "authorization-required"
    }

    let status: Status
    let tracks: [MusicTrack]
    let updatedAt: Date?
    let authorizationURL: URL?
    let credentialStored: Bool
    let authorized: Bool
    let connected: Bool
    let fetchedAt = Date()

    init(_ value: [String: Any], feed: NativeHomeFeed, previous: NativeHomeFeedResult? = nil) {
        status = Status(rawValue: value["status"] as? String ?? "") ?? .unavailable
        var seen = Set<String>()
        tracks = status == .ready ? (value["tracks"] as? [Any] ?? []).compactMap(MusicTrack.init).filter {
            $0.platform == feed.platform && seen.insert($0.id).inserted
        } : []
        let timestamp = (value["updatedAt"] as? NSNumber)?.doubleValue ?? 0
        updatedAt = timestamp.isFinite && timestamp > 0 && timestamp < 253_402_300_800_000
            ? Date(timeIntervalSince1970: timestamp / 1_000) : nil
        authorizationURL = Self.authorizationLink(value["authorizationUrl"], platform: feed.platform)
        credentialStored = value["credentialStored"] as? Bool ?? previous?.credentialStored ?? false
        authorized = value["authorized"] as? Bool ?? previous?.authorized ?? (status == .ready)
        connected = value["connected"] as? Bool ?? previous?.connected ?? false
    }

    private static func authorizationLink(_ rawValue: Any?, platform: String) -> URL? {
        let hosts = platform == "qq" ? ["y.qq.com"] : ["music.163.com", "developer.music.163.com", "openapi.music.163.com"]
        guard let rawValue = rawValue as? String, let url = URL(string: rawValue),
              url.scheme == "https", let host = url.host, hosts.contains(host),
              url.user == nil, url.password == nil, url.port == nil || url.port == 443 else { return nil }
        return url
    }
}

struct NativeTrackVersion: Identifiable {
    let track: MusicTrack
    let availability: String
    let quality: String?

    var id: String { track.id }
    var available: Bool { availability == "available" }

    init?(_ value: Any) {
        guard let fields = value as? [String: Any], let track = MusicTrack(fields) else { return nil }
        self.track = track
        availability = fields["availability"] as? String ?? "unverified"
        quality = (fields["quality"] as? [String: Any])?["label"] as? String
    }
}

struct NativeRecordingGroup: Identifiable {
    let tracks: [MusicTrack]
    var id: String { tracks[0].id }

    private struct Key: Hashable {
        let title: String
        let artists: [String]
        let editions: [String]
    }
    private static let editionPattern = try! NSRegularExpression(
        pattern: #"\b(?:live|remaster(?:ed)?|acoustic|instrumental|karaoke|demo|remix|edit)\b|现场|演唱会|翻唱|重制|伴奏|纯音乐|混音"#
    )

    private static func normalize(_ value: String) -> String {
        value.precomposedStringWithCompatibilityMapping.lowercased()
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func key(_ track: MusicTrack) -> Key? {
        let title = normalize(track.title)
        let separators = #" +[/&,] +|[、；]"#
        let artists = Array(Set(normalize(track.artist)
            .replacingOccurrences(of: separators, with: "\n", options: .regularExpression)
            .split(separator: "\n").map { normalize(String($0)) }.filter { !$0.isEmpty })).sorted()
        guard !title.isEmpty, !artists.isEmpty, track.duration.isFinite, track.duration > 0 else { return nil }
        let editionText = normalize(track.title + " " + track.album)
        let matches = editionPattern.matches(in: editionText, range: NSRange(editionText.startIndex..., in: editionText))
        let editions = Array(Set(matches.compactMap { Range($0.range, in: editionText).map { String(editionText[$0]) } })).sorted()
        return Key(title: title, artists: artists, editions: editions)
    }

    static func group(_ tracks: [MusicTrack], combine: Bool) -> [Self] {
        guard combine else { return tracks.map { Self(tracks: [$0]) } }
        var groups: [[MusicTrack]] = []
        var matches: [Key: [Int]] = [:]
        for track in tracks {
            let key = key(track)
            let compatible = key.flatMap { matches[$0] }?.first { index in
                groups[index].allSatisfy {
                    abs($0.duration - track.duration) <= min(4, min($0.duration, track.duration) * 0.02)
                }
            }
            if let compatible { groups[compatible].append(track) }
            else {
                if let key { matches[key, default: []].append(groups.count) }
                groups.append([track])
            }
        }
        return groups.map { Self(tracks: $0) }
    }
}

@MainActor
final class NativeAppModel: ObservableObject {
    @Published var username: String?
    @Published var profileAvatar: [String: Any]?
    @Published private(set) var searchResults: [MusicTrack] = [] {
        didSet { searchGroups = NativeRecordingGroup.group(searchResults, combine: searchPlatform == "all") }
    }
    private(set) var searchGroups: [NativeRecordingGroup] = []
    @Published private(set) var searchQualities: [String: String] = [:]
    @Published var searchPlatform = "all"
    @Published var searchSubmitted = false
    @Published var isSearching = false
    @Published private(set) var previewTrack: MusicTrack?
    @Published private(set) var previewLoading = false
    @Published var roomActivities: [[String: Any]] = []
    @Published private(set) var recentRoomTracks: [MusicTrack] = []
    @Published private(set) var localRoomPaused = false
    @Published private(set) var recoveringRoomSync = false
    @Published private(set) var roomConnectionLost = false
    @Published private(set) var followingRoom = false
    @Published var playbackOrder = "off"
    @Published private(set) var roomPlaybackMode = "sequential"
    @Published private(set) var roomSongPool: [MusicTrack] = []
    @Published private(set) var isChangingRoomPlayback = false
    @Published var canNext = false
    @Published var sleepAfterTrack = false
    @Published private(set) var sleepDeadline: Date?
    @Published private(set) var listenedSeconds = 0.0
    @Published var playbackQuality: String?
    @Published var isPreparing = false
    @Published private(set) var isWaitingForRoomStart = false
    @Published private(set) var canRetryPlayback = false
    @Published private(set) var recoveringSource = false
    @Published private(set) var roomSourceSharing: [String: Bool]?
    @Published private(set) var sharingAccounts = Set<String>()
    @Published private(set) var mySharing = Set<String>()
    @Published private(set) var playbackUsesSharedSource = false
    @Published var joinCode = ""
    @Published var loginName = ""
    @Published var tracks: [MusicTrack] = []
    @Published private(set) var discoveryTracks: [MusicTrack] = []
    @Published private(set) var homeFeeds: [NativeHomeFeed: NativeHomeFeedResult] = [:]
    @Published private(set) var loadingHomeFeeds = Set<NativeHomeFeed>()
    @Published var favorites: [MusicTrack] = []
    @Published var history: [MusicTrack] = []
    @Published var playlists: [[String: Any]] = []
    @Published var current: MusicTrack?
    @Published var queue: [MusicTrack] = []
    @Published var roomName = "独自听"
    @Published var roomMembers: [[String: Any]] = []
    @Published var roomId: String?
    @Published var isPlaying = false
    @Published private(set) var localAudioPlaying = false
    @Published private(set) var playsElsewhere = false
    @Published var position: Double = 0
    @Published var errorMessage: String?
    @Published var isLoading = false
    @Published var searchText = ""
    @Published var roomCode = ""
    @Published var newRoomName = "一起听"
    // nil means a protected room restored without its code. Open rooms share by ID alone.
    @Published private(set) var roomInviteCode: String?
    @Published var tab = 0

    let baseURL: URL
    private let recoverLocalServer: (@Sendable () async throws -> Void)?
    private let soloDevice: String
    let player = AVPlayer()
    private let previewPlayer = AVPlayer()
    private var previewGeneration = 0
    private var previewSuppressesMain = false
    private var timer: Timer?
    private var positionObserver: Any?
    private var pendingNativeSeek: (id: UUID, settledAt: Double?)?
    private var currentPlaybackVersion = 0
    private var loadedTrackId: String?
    private var playbackGeneration = 0
    private var snapshotGeneration = 0
    private var revision = 0
    private var acceptedServerTime = -Double.infinity
    private var roomClock = NativeRoomClock()
    private var scopeGeneration = 0
    private var startAt: ContinuousClock.Instant?
    private var startTimestamp: Double?
    private var playbackSampleAt = ContinuousClock.now
    private var playTime = 0.0
    private struct PlaybackIntent: Equatable {
        let trackId: String
        let version: Int
    }
    private var currentIntent: PlaybackIntent? {
        current.map { PlaybackIntent(trackId: $0.id, version: currentPlaybackVersion) }
    }
    private var failedIntent: PlaybackIntent?
    private var sourceRecoveryUsed = false
    private struct SourceRecovery {
        let deadline: ContinuousClock.Instant
        let fresh: Bool
        let quality: String?

        var remaining: Double {
            let duration = ContinuousClock.now.duration(to: deadline).components
            return Double(duration.seconds) + Double(duration.attoseconds) / 1e18
        }
    }
    private var roomTransitionPending = false
    private var readyIntent: PlaybackIntent?
    private var readyRetryAt = ContinuousClock.now
    private var readyTask: Task<Void, Never>?
    private var playbackSyncTask: Task<Void, Never>?
    private var preparingTask: Task<Void, Never>?
    private var preparingTaskID: UUID?
    private var preparingToAnnounce = false
    private var pendingSeek: Double?
    private var seekTask: Task<Void, Never>?
    private var toggleScope: Int?
    private var historyRecorded = false
    private var roomStreamTask: Task<Void, Never>?
    private var roomStreamHealthy = false
    private var lastRoomSnapshot = ContinuousClock.now
    private var lastRoomRead = ContinuousClock.now
    private var roomGraceDeadline: ContinuousClock.Instant?
    private var roomGraceTask: Task<Void, Never>?
    private var searchGeneration = 0
    private var qualityTask: Task<Void, Never>?
    private var discoveryArtist: String?
    @Published private var soloListenVersion = 0
    private var recommendationRequest: UUID?
    private var recommendationProfile: [String] = []
    private var recommendationRefreshAt = Date.distantPast
    @Published private(set) var roomRecapRevision: Int?
    @Published private(set) var loadingRecommendations = false
    var homeProfile: [String] {
        [username ?? "", String(soloListenVersion), "favorites"] + favorites.prefix(20).map(\.id) + ["history"] + history.prefix(20).map(\.id)
            + ["playlists"] + playlists.map { "\($0["id"] ?? ""):\($0["updatedAt"] ?? "")" }
    }
    private var homeFeedRequests: [NativeHomeFeed: UUID] = [:]
    private var homeSession = UUID()
    private var sleepTask: Task<Void, Never>?
    private var lastAudioTime: Double?
    private var lastSavedListenedSeconds = 0.0
    private var localListenedSeconds = 0.0
    private lazy var listeningTime: NativeListeningTime = NativeListeningTime(request: { [weak self] method, body in
        guard let self else { throw CancellationError() }
        return try await self.request("/api/listening-stats", method: method, body: body)
    }, onChange: { [weak self] in
        guard let self else { return }
        self.listenedSeconds = self.listeningTime.totalSeconds
    })
    private var polling = false
    private(set) var lastPlaybackIssue: (trackId: String, date: Date, message: String, diagnostics: [String: Any])?
    private var playerObserver: NSObjectProtocol?
    private var playerFailureObserver: NSObjectProtocol?
    private var playerStatusObserver: NSKeyValueObservation?
    private var nowPlayingTrack: MusicTrack?
    private var nowPlayingRate: Double?
    private var nowPlayingArtwork: MPMediaItemArtwork?
    private var nowPlayingArtworkTask: Task<Void, Never>?
    private var remoteCommandTargets: [(MPRemoteCommand, Any)] = []

    private enum RemotePlaybackAction: Sendable {
        case play, pause, toggle, previous, next
        case seek(Double)
    }

    init(baseURL: URL, recoverLocalServer: (@Sendable () async throws -> Void)? = nil) {
        self.baseURL = baseURL
        self.recoverLocalServer = recoverLocalServer
        let preferences = UserDefaults.standard
        if let saved = preferences.string(forKey: "tongpin.solo.device"),
           saved.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil {
            soloDevice = saved
        } else {
            let created = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
            preferences.set(created, forKey: "tongpin.solo.device")
            soloDevice = created
        }
        player.volume = Float(UserDefaults.standard.object(forKey: "tongpin.player.defaultVolume") as? Double ?? 1)
        playerObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main) { [weak self] notification in
            let endedItem = notification.object as? AVPlayerItem
            Task { @MainActor in
                guard let self, let endedItem else { return }
                if self.previewPlayer.currentItem === endedItem {
                    self.stopPreview()
                    return
                }
                guard self.player.currentItem === endedItem, self.isPlaying, !self.isWaitingForRoomStart,
                      !self.localRoomPaused, !self.recoveringRoomSync, !self.roomConnectionLost,
                      let track = self.current, self.loadedTrackId == track.id,
                      NativePlaybackChecks.matchesDuration(endedItem.duration.seconds, expected: track.duration) else { return }
                let scope = self.scopeGeneration
                let intent = self.currentIntent
                if self.roomId == nil, !self.playsElsewhere, let intent, track.duration > 0 {
                    let path = self.scoped("/api/history")
                    let result = try? await self.request(path, method: "POST",
                        body: ["trackId": track.id, "playbackVersion": intent.version], timeout: 4)
                    guard self.scopeGeneration == scope else { return }
                    if let version = result?["soloListenVersion"] as? Int {
                        self.soloListenVersion = max(self.soloListenVersion, version)
                    }
                }
                guard self.scopeGeneration == scope, self.currentIntent == intent, self.player.currentItem === endedItem,
                      self.isPlaying, !self.playsElsewhere else { return }
                try? await self.mutate("ended")
                try? await self.refresh()
            }
        }
        playerFailureObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: .main) { [weak self] notification in
            let failedItem = notification.object as? AVPlayerItem
            Task { @MainActor in
                guard let self, let failedItem else { return }
                if self.previewPlayer.currentItem === failedItem {
                    self.stopPreview()
                    self.errorMessage = "这条 B 站视频暂时无法试听。"
                    return
                }
                guard self.player.currentItem === failedItem, !self.isPreparing, self.failedIntent == nil else { return }
                if let track = self.current, !self.sourceRecoveryUsed, !self.recoveringRoomSync,
                   !self.roomConnectionLost, self.isPlaying, !self.localRoomPaused {
                    self.sourceRecoveryUsed = true
                    let scope = self.scopeGeneration
                    self.cancelPreparation()
                    self.recoveringSource = true
                    let taskID = UUID()
                    self.preparingTaskID = taskID
                    self.preparingTask = Task { [weak self] in
                        guard let self else { return }
                        try? await self.prepare(track, announce: false, recovery: SourceRecovery(
                            deadline: .now + .seconds(9), fresh: true, quality: nil
                        ))
                        if self.preparingTaskID == taskID, self.scopeGeneration == scope {
                            self.preparingTask = nil
                            self.preparingTaskID = nil
                            self.recoveringSource = false
                        }
                    }
                    return
                }
                let message = "已取得音源，但本机播放中断。"
                let notice = message + "可在「我的」提交 Bug 反馈。"
                self.rememberPlaybackIssue(notice)
                self.errorMessage = notice
                self.resetTransport()
                self.failedIntent = self.currentIntent
                self.canRetryPlayback = self.currentIntent != nil
                if self.roomId == nil { try? await self.mutate("pause"); try? await self.refresh(sync: false) }
            }
        }
        playerStatusObserver = player.observe(\.timeControlStatus, options: [.new]) { @Sendable [weak self] _, _ in
            Task { @MainActor [weak self] in
                self?.sampleLocalPlayback()
                self?.updateNowPlaying()
            }
        }
        positionObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.sampleLocalPlayback() }
        }
    }

    private var roomPath: String { scoped("/api/room") }
    var queueRevision: Int { revision }
    private static let roomPoolModes = ["random", "fair-random", "weighted-random", "balanced-random"]
    var usesRandomRoomPool: Bool { roomId != nil && Self.roomPoolModes.contains(roomPlaybackMode) }
    var roomTracks: [MusicTrack] { usesRandomRoomPool ? roomSongPool : queue }

    func canRequestInRoom(_ track: MusicTrack) -> Bool {
        roomId != nil && track.kugouRestricted && roomSourceSharing?["kugou"] == true
    }

    func isQueued(_ track: MusicTrack) -> Bool {
        if usesRandomRoomPool { return roomSongPool.contains { $0.id == track.id } }
        return current?.id == track.id || queue.contains { $0.id == track.id }
    }
    private var spacesActionPath: String { "/api/spaces?device=\(soloDevice)" }
    func scoped(_ path: String) -> String {
        path + (path.contains("?") ? "&" : "?") + "space=" + scope
            + (roomId.map { "&roomId=\(query($0))" } ?? "&device=\(soloDevice)")
    }
    func query(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&=+#?"))) ?? ""
    }

    private var scope: String { roomId == nil ? "solo" : "room" }
    private func endpoint(_ path: String) -> URL { URL(string: baseURL.absoluteString + String(path.dropFirst()))! }

    private func withLocalConnection<Result>(_ operation: () async throws -> Result) async throws -> Result {
        let generation = scopeGeneration
        do {
            return try await operation()
        } catch let error as URLError where error.code == .cannotConnectToHost {
            guard let recoverLocalServer else { throw error }
            // No request reached the loopback listener. A second connect cannot replay a completed mutation.
            try Task.checkCancellation()
            try await recoverLocalServer()
            try Task.checkCancellation()
            guard generation == scopeGeneration else { throw CancellationError() }
            return try await operation()
        }
    }

    func request(_ path: String, method: String = "GET", body: [String: Any]? = nil, timeout: TimeInterval = 25, recognition: (clip: Data, consent: String)? = nil) async throws -> [String: Any] {
        var request = URLRequest(url: endpoint(path), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let recognition {
            guard path == "/api/song-recognition", method == "POST" else { throw URLError(.badURL) }
            request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
            request.setValue(recognition.consent, forHTTPHeaderField: "X-AudD-Consent")
            request.httpBody = recognition.clip
        } else if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await withLocalConnection { try await URLSession.shared.data(for: request) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard (200..<300).contains(status) else {
            let nested = value["error"] as? [String: Any]
            var info: [String: Any] = [
                NSLocalizedDescriptionKey: nested?["message"] as? String ?? value["message"] as? String ?? "请求没有完成，请稍后再试。",
            ]
            info["providerCode"] = nested?["code"] as? String
            info["playback"] = nested?["playback"] as? [String: String]
            throw NSError(domain: "TongpinAPI", code: status, userInfo: info)
        }
        return value
    }

    func start() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let session = try await request("/api/session?space=solo")
            if let user = session["user"] as? [String: Any], let name = user["username"] as? String {
                username = name
                restoreListeningTime(for: name)
                await loadActiveRoom()
                try await refresh()
                startPolling()
            }
        } catch { errorMessage = error.localizedDescription }
    }

    func login(register: Bool = false) async {
        guard !isLoading else { return }
        let name = loginName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else {
            errorMessage = "先写一个昵称吧。"
            return
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let requested = register ? (try await request("/api/register?space=solo", method: "POST", body: ["username": name]))["username"] as? String ?? name : name
            _ = try await request("/api/login?space=solo", method: "POST", body: ["username": requested])
            username = requested
            restoreListeningTime(for: requested)
            await loadActiveRoom()
            try await refresh()
            startPolling()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func refresh(sync: Bool = true, includeLibrary: Bool = true) async throws {
        snapshotGeneration += 1
        let generation = snapshotGeneration
        let playbackScope = scopeGeneration
        if roomId != nil { lastRoomRead = .now }
        let requestStartedAt = ContinuousClock.now
        let result = try await request(scoped(includeLibrary ? "/api/bootstrap" : "/api/room"),
                                       timeout: roomId != nil && !includeLibrary ? 5 : 25)
        guard generation == snapshotGeneration, playbackScope == scopeGeneration else { return }
        if includeLibrary {
            playlists = result["playlists"] as? [[String: Any]] ?? []
            favorites = (result["favorites"] as? [Any] ?? []).compactMap(MusicTrack.init)
            history = (result["history"] as? [Any] ?? []).compactMap(MusicTrack.init)
            if let user = result["user"] as? [String: Any] {
                if let name = user["username"] as? String, name != username { renameListeningUser(to: name) }
                profileAvatar = user["avatar"] as? [String: Any]
            }
        }
        applySnapshot(result, sync: sync, requestStartedAt: requestStartedAt)
    }

    private func applySnapshot(_ result: [String: Any], sync: Bool = true, requestStartedAt: ContinuousClock.Instant? = nil) {
        guard let room = result["room"] as? [String: Any],
              result["playbackScope"] as? String == scope,
              result["roomId"] as? String == roomId,
              let newRevision = (room["revision"] as? NSNumber)?.intValue else { return }
        let version = (room["playbackVersion"] as? NSNumber)?.intValue ?? 0
        guard version >= currentPlaybackVersion || !acceptedServerTime.isFinite else { return }
        let measured = (result["serverTime"] as? NSNumber)?.doubleValue
        let serverTime = (measured?.isFinite == true ? measured : nil) ?? Date().timeIntervalSince1970 * 1000
        guard newRevision > revision || (newRevision == revision && serverTime > acceptedServerTime) else { return }
        let recovering = recoveringRoomSync || roomConnectionLost
        revision = newRevision
        acceptedServerTime = serverTime
        lastRoomSnapshot = .now
        endRoomSyncRecovery()
        let estimatedTime = roomId == nil || measured?.isFinite != true ? serverTime : roomClock.estimate(
            serverTime: serverTime, serverReceivedAt: (result["serverReceivedAt"] as? NSNumber)?.doubleValue,
            requestStartedAt: requestStartedAt, now: lastRoomSnapshot
        )
        applyRoom(room, serverTime: estimatedTime, sync: sync, recovered: recovering)
    }

    private func applyRoom(_ room: [String: Any], serverTime: Double, sync: Bool, recovered: Bool) {
        listeningTime.updateClock(serverTime)
        defer { updateNowPlaying() }
        let track = MusicTrack(room["current"])
        let version = (room["playbackVersion"] as? NSNumber)?.intValue ?? 0
        let trackChanged = current?.id != track?.id
        let playbackChanged = trackChanged || version != currentPlaybackVersion
        let priorSharing = roomSourceSharing
        let platforms = room["sourceSharing"] as? [String: [String: Any]]
        let sharing = platforms?.compactMapValues { $0["active"] as? Bool }
        let connected = Set((platforms ?? [:]).compactMap { $0.value["connected"] as? Bool == true ? $0.key : nil })
        let mine = Set((platforms ?? [:]).compactMap { $0.value["mine"] as? Bool == true ? $0.key : nil })
        if sharingAccounts != connected { sharingAccounts = connected }
        if mySharing != mine { mySharing = mine }
        if trackChanged {
            sourceRecoveryUsed = false
            recoveringSource = false
            cancelPreparation()
            resetTransport()
        }
        if playbackChanged { failedIntent = nil }
        current = track
        queue = (room["queue"] as? [Any] ?? []).compactMap(MusicTrack.init)
        let roomPlayback = room["roomPlayback"] as? [String: Any] ?? [:]
        let mode = roomPlayback["mode"] as? String ?? "sequential"
        roomPlaybackMode = roomId != nil && Self.roomPoolModes.contains(mode) ? mode : "sequential"
        roomSongPool = roomId == nil ? [] : (roomPlayback["pool"] as? [Any] ?? []).compactMap(MusicTrack.init)
        roomName = room["roomName"] as? String ?? "独自听"
        roomMembers = room["members"] as? [[String: Any]] ?? []
        roomActivities = room["activities"] as? [[String: Any]] ?? []
        roomRecapRevision = roomId == nil ? nil : room["recapRevision"] as? Int
        recentRoomTracks = roomId == nil ? [] : Array((room["recentPlayed"] as? [Any] ?? []).prefix(15)).compactMap(MusicTrack.init)
        if roomSourceSharing != sharing { roomSourceSharing = sharing }
        if let track, priorSharing?[track.platform] != true, sharing?[track.platform] == true {
            failedIntent = nil
        } else if let track, (playbackUsesSharedSource || isPreparing),
                  priorSharing?[track.platform] == true, sharing?[track.platform] == false {
            cancelPreparation()
            resetTransport()
        }
        currentPlaybackVersion = version
        canRetryPlayback = failedIntent != nil && failedIntent == currentIntent
        let order = room["playbackOrder"] as? [String: Any] ?? [:]
        playbackOrder = order["shuffle"] as? Bool == true ? "shuffle" : order["repeat"] as? String ?? "off"
        canNext = roomId != nil ? roomPlayback["canNext"] as? Bool ?? !queue.isEmpty : order["canNext"] as? Bool ?? !queue.isEmpty
        sleepAfterTrack = room["sleepAfterTrack"] as? Bool ?? false
        let playing = track != nil && (room["playing"] as? Bool ?? false)
        let remote = roomId == nil && room["soloOutput"] as? String == "remote"
        playsElsewhere = remote
        let localPlaying = playing && !remote
        let changedPlaying = isPlaying != localPlaying
        isPlaying = localPlaying
        let updatedAt = (room["updatedAt"] as? NSNumber)?.doubleValue ?? 0
        playbackSampleAt = .now
        let newStart = (room["startAt"] as? NSNumber)?.doubleValue
        if newStart != startTimestamp {
            startTimestamp = newStart
            startAt = newStart.flatMap { $0.isFinite && $0 > serverTime
                ? playbackSampleAt + .seconds(min(25, ($0 - serverTime) / 1000)) : nil }
        }
        roomTransitionPending = !remote && track != nil && room["transition"] is [String: Any]
        isWaitingForRoomStart = roomTransitionPending || (localPlaying && startAt.map { $0 > .now } == true)
        playTime = ((room["position"] as? NSNumber)?.doubleValue ?? 0) + (playing && updatedAt > 0 ? max(0, (serverTime - updatedAt) / 1000) : 0)
        if let track, track.duration > 0 { playTime = min(playTime, track.duration) }
        if loadedTrackId != track?.id || player.currentItem?.status != .readyToPlay || remote { position = playTime }
        if remote {
            cancelPreparation()
            if player.currentItem != nil || isPreparing { resetTransport() }
            return
        }
        guard let track else { position = 0; return }
        guard sync else { return }
        let actual = player.currentTime().seconds
        let drifted = recovered && actual.isFinite && abs(synchronizedPosition(of: track) - actual) > 0.5
        synchronizeTransport(track, reposition: playbackChanged || changedPlaying || drifted)
    }

    private func loadActiveRoom() async {
        guard let value = try? await request("/api/spaces"), let room = value["room"] as? [String: Any] else { return }
        setPlaybackRoom(room["id"] as? String, restoreLocalPause: true)
        if roomId != nil {
            if room["requiresCode"] as? Bool == false { roomInviteCode = "" }
            tab = 1
        }
    }

    func loadRecommendations(refresh: Bool = false) async {
        let profile = homeProfile
        guard username != nil, !Task.isCancelled else { return }
        if !refresh, recommendationProfile == profile, Date() < recommendationRefreshAt { return }
        let token = UUID()
        recommendationRequest = token
        let session = homeSession
        func active() -> Bool { !Task.isCancelled && recommendationRequest == token && homeSession == session }
        loadingRecommendations = true
        defer {
            if recommendationRequest == token {
                recommendationRequest = nil
                loadingRecommendations = false
            }
        }
        let result = try? await request("/api/recommendations?view=discover")
        guard active() else { return }
        if let fresh = result?["tracks"] as? [Any], result?["view"] as? String == "discover" {
            discoveryTracks = fresh.compactMap(MusicTrack.init)
            if let personal = result?["forYou"] as? [Any] {
                tracks = personal.compactMap(MusicTrack.init)
                recommendationProfile = profile
                recommendationRefreshAt = Date().addingTimeInterval(480)
                return
            }
        }
        // Legacy servers return a starter shelf separately. Preserve a loaded
        // personal shelf during transient failures and retry on the next refresh.
        if tracks.isEmpty || result != nil {
            let starter = try? await request("/api/recommendations")
            guard active() else { return }
            if let items = starter?["tracks"] as? [Any] { tracks = items.compactMap(MusicTrack.init) }
        }
        if result?["view"] as? String != "discover", result != nil || discoveryTracks.isEmpty { await loadLegacyDiscovery() }
        if active() {
            recommendationProfile = profile
            recommendationRefreshAt = Date().addingTimeInterval(result == nil ? 30 : 300)
        }
    }

    func enqueueRoomSelection(_ track: MusicTrack, from id: String, receipt: [String: Any]) async throws {
        guard roomId == id, !isQueued(track) else { return }
        var fields = receipt
        fields["trackId"] = track.id
        try await mutate("enqueue", fields)
    }

    func loadPersonalHomeFeeds(refresh: Bool = false, accountChanged: Bool = false) async {
        if accountChanged {
            for feed in NativeHomeFeed.personal {
                homeFeedRequests.removeValue(forKey: feed)
                loadingHomeFeeds.remove(feed)
                homeFeeds.removeValue(forKey: feed)
            }
        }
        await withTaskGroup(of: Void.self) { group in
            for feed in NativeHomeFeed.personal {
                group.addTask { [weak self] in await self?.loadHomeFeed(feed, refresh: refresh || accountChanged) }
            }
        }
    }

    func loadHomeFeed(_ feed: NativeHomeFeed, refresh: Bool = false) async {
        guard username != nil, !Task.isCancelled else { return }
        if !refresh, homeFeedRequests[feed] != nil { return }
        if !refresh, let previous = homeFeeds[feed],
           Calendar.current.isDateInToday(previous.fetchedAt), Date().timeIntervalSince(previous.fetchedAt) < 300 { return }

        let requestID = UUID()
        homeFeedRequests[feed] = requestID
        loadingHomeFeeds.insert(feed)
        defer {
            if homeFeedRequests[feed] == requestID {
                homeFeedRequests.removeValue(forKey: feed)
                loadingHomeFeeds.remove(feed)
            }
        }

        do {
            let value = try await request(feed.path)
            guard homeFeedRequests[feed] == requestID, !Task.isCancelled else { return }
            homeFeeds[feed] = NativeHomeFeedResult(value, feed: feed, previous: homeFeeds[feed])
        } catch {
            guard homeFeedRequests[feed] == requestID, !Task.isCancelled else { return }
            let previous = homeFeeds[feed]
            homeFeeds[feed] = NativeHomeFeedResult([
                "authorizationUrl": previous?.authorizationURL?.absoluteString as Any,
                "credentialStored": previous?.credentialStored ?? false,
                "authorized": previous?.authorized ?? false,
                "connected": previous?.connected ?? false
            ], feed: feed, previous: previous)
        }
    }

    func setQQHomeCredential(_ apiKey: String?) async throws {
        let path = "/api/home-music/qq/credential"
        let session = homeSession
        if let apiKey {
            let result = try await request(path, method: "POST", body: ["apiKey": apiKey])
            guard session == homeSession else { return }
            homeFeedRequests.removeValue(forKey: .qqDaily)
            loadingHomeFeeds.remove(.qqDaily)
            homeFeeds[.qqDaily] = NativeHomeFeedResult(result, feed: .qqDaily, previous: homeFeeds[.qqDaily])
        } else {
            _ = try await request(path, method: "DELETE", body: [:])
            guard session == homeSession else { return }
            let previous = homeFeeds[.qqDaily]
            homeFeeds[.qqDaily] = NativeHomeFeedResult([
                "status": "authorization-required", "authorized": false, "credentialStored": false,
                "authorizationUrl": previous?.authorizationURL?.absoluteString as Any
            ], feed: .qqDaily, previous: previous)
            await loadHomeFeed(.qqDaily, refresh: true)
        }
    }

    private func loadLegacyDiscovery() async {
        let candidates = favorites + history
        guard let artist = candidates.map(\.artist).first(where: { !$0.isEmpty && $0.count <= 80 && $0 != "未知艺术家" }),
              artist != discoveryArtist, let username else { return }
        discoveryArtist = artist
        do {
            let result = try await request("/api/recommendations?artist=\(query(artist))")
            guard self.username == username, discoveryArtist == artist else { return }
            let known = Set(tracks.map(\.id) + candidates.map(\.id))
            discoveryTracks = (result["tracks"] as? [Any] ?? []).compactMap(MusicTrack.init).filter { !known.contains($0.id) }
        } catch {
            if self.username == username, discoveryArtist == artist { discoveryArtist = nil }
        }
    }

    func selectSearchPlatform(_ platform: String) {
        guard platform != searchPlatform else { return }
        stopPreview()
        searchGeneration += 1
        searchPlatform = platform
        searchResults = []
        qualityTask?.cancel()
        searchQualities = [:]
        searchSubmitted = false
        isSearching = false
    }

    func search() async {
        stopPreview()
        searchGeneration += 1
        let generation = searchGeneration
        qualityTask?.cancel()
        searchQualities = [:]
        let term = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        searchSubmitted = !term.isEmpty
        guard !term.isEmpty else { searchResults = []; isSearching = false; return }
        isSearching = true
        defer { if generation == searchGeneration { isSearching = false } }
        do {
            let result = try await request(scoped("/api/search?q=\(query(term))&platform=\(searchPlatform)&limit=20"))
            guard generation == searchGeneration else { return }
            searchResults = (result["tracks"] as? [Any] ?? []).compactMap(MusicTrack.init).filter { $0.platform != "bodian" }
            if searchPlatform == "bilibili" { loadSearchQualities(for: searchResults, generation: generation) }
            if searchPlatform == "kugou",
               let status = (result["platforms"] as? [[String: Any]])?.first(where: { $0["platform"] as? String == searchPlatform }),
               status["state"] as? String == "error" {
                errorMessage = status["message"] as? String ?? "搜索暂时不可用，请稍后重试。"
            }
        } catch { if generation == searchGeneration { searchResults = []; errorMessage = error.localizedDescription } }
    }

    func clearSearch() {
        stopPreview()
        searchGeneration += 1
        searchText = ""
        searchResults = []
        qualityTask?.cancel()
        searchQualities = [:]
        searchSubmitted = false
        isSearching = false
    }

    private func loadSearchQualities(for tracks: [MusicTrack], generation: Int) {
        // Explicit Bilibili searches show the highest account-available result without starting audio.
        qualityTask = Task { [weak self] in
            for track in tracks {
                guard let self, !Task.isCancelled, self.searchGeneration == generation else { return }
                let path = self.scoped("/api/resolve?trackId=\(self.query(track.id))&quality=auto&metadata=1")
                let result = try? await self.request(path)
                guard !Task.isCancelled, self.searchGeneration == generation else { return }
                self.searchQualities[track.id] = (result?["quality"] as? [String: Any])?["label"] as? String ?? "暂无音质信息"
            }
        }
    }

    func previewBilibili(_ track: MusicTrack) async {
        guard track.platform == "bilibili" else { return }
        if previewTrack?.id == track.id { stopPreview(); return }
        // Keep the main player paused when replacing one active preview with another.
        previewGeneration += 1
        previewPlayer.pause()
        previewPlayer.replaceCurrentItem(with: nil)
        let generation = previewGeneration
        previewTrack = track
        previewLoading = true
        do {
            let result = try await request(scoped("/api/resolve?trackId=\(query(track.id))&quality=auto&preview=1"))
            guard generation == previewGeneration else { return }
            guard let source = playbackURL(result) else { throw URLError(.resourceUnavailable) }
            let item = AVPlayerItem(url: source)
            previewPlayer.replaceCurrentItem(with: item)
            let deadline = ContinuousClock.now + .seconds(12)
            while item.status == .unknown, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(100))
                guard generation == previewGeneration else { return }
            }
            guard item.status == .readyToPlay else { throw item.error ?? URLError(.cannotDecodeContentData) }
            previewSuppressesMain = true
            player.pause()
            previewLoading = false
            previewPlayer.volume = player.volume
            try? AVAudioSession.sharedInstance().setActive(true)
            previewPlayer.play()
            updateNowPlaying()
        } catch {
            guard generation == previewGeneration else { return }
            stopPreview()
            if !Task.isCancelled { errorMessage = "这条 B 站视频暂时无法试听。\(error.localizedDescription)" }
        }
    }

    func stopPreview(restore: Bool = true) {
        guard previewTrack != nil else { return }
        defer { if restore { updateNowPlaying() } }
        let resume = restore && previewSuppressesMain && isPlaying
        previewGeneration += 1
        previewPlayer.pause()
        previewPlayer.replaceCurrentItem(with: nil)
        previewTrack = nil
        previewLoading = false
        previewSuppressesMain = false
        guard resume, let track = current else { return }
        if roomId != nil {
            // Room time continues during a local preview. Refresh to the live position before resuming.
            Task { try? await refresh(includeLibrary: false) }
        } else { synchronizeTransport(track) }
    }

    func play(_ track: MusicTrack) async {
        guard !track.catalogOnly || canRequestInRoom(track) else { return }
        guard !isLoading else { return }
        guard !playsElsewhere else { promptToContinueHere(); return }
        stopPreview()
        let playbackScope = scopeGeneration
        let roomID = roomId
        let addingToExistingPool = usesRandomRoomPool && current != nil
        isLoading = true
        defer { isLoading = false }
        do {
            if roomID == nil {
                try await mutate("select", ["trackId": track.id], sync: false)
                guard playbackScope == scopeGeneration, roomId == nil else { return }
                if let current, current.id == track.id { try await prepare(current, announce: true) }
            } else {
                try await mutate("enqueue", ["trackId": track.id])
                guard playbackScope == scopeGeneration, roomId == roomID else { return }
                if current?.id == track.id, !isPlaying, !addingToExistingPool { try await prepare(track, announce: true) }
            }
        } catch { errorMessage = error.localizedDescription }
    }

    func playCollection(_ playlistId: String, startingAt track: MusicTrack? = nil) async {
        if roomId != nil {
            if let track { await play(track) }
            return
        }
        guard track?.catalogOnly != true else { return }
        guard !playsElsewhere else { promptToContinueHere(); return }
        stopPreview()
        do {
            var values: [String: Any] = ["playlistId": playlistId]
            if let track { values["trackId"] = track.id }
            try await mutate("play-list", values, sync: false)
            if let current { try await prepare(current, announce: true) }
        } catch { errorMessage = error.localizedDescription }
    }

    func versions(for track: MusicTrack) async throws -> [NativeTrackVersion] {
        let quality = UserDefaults.standard.string(forKey: "tongpin.player.quality") ?? "auto"
        let result = try await request(scoped("/api/versions?trackId=\(query(track.id))&quality=\(query(quality))"))
        return (result["tracks"] as? [Any] ?? []).compactMap(NativeTrackVersion.init).filter { $0.track.platform != "bodian" || $0.track.id == track.id }
    }

    func replaceVersion(with track: MusicTrack, matching currentId: String) async throws {
        guard roomId == nil, !playsElsewhere, current?.id == currentId, track.id != currentId else {
            throw NSError(domain: "TongpinPlayback", code: 409, userInfo: [NSLocalizedDescriptionKey: "当前播放已变化，请重新打开版本列表。"])
        }
        stopPreview()
        let quality = UserDefaults.standard.string(forKey: "tongpin.player.quality") ?? "auto"
        try await mutate("replace-source", ["trackId": track.id, "quality": quality])
    }

    func add(_ track: MusicTrack) async { await roomAction("enqueue", ["trackId": track.id]) }
    func playNext(_ track: MusicTrack) async { await roomAction("play-next", ["trackId": track.id]) }
    func removeFromQueue(_ track: MusicTrack) async { await roomAction("remove", ["trackId": track.id]) }
    func setSourceSharing(_ platform: String, enabled: Bool, in expectedRoom: String) async throws {
        guard roomId == expectedRoom else { throw CancellationError() }
        let version = scopeGeneration
        var data: [String: Any] = ["platform": platform, "enabled": enabled, "roomId": expectedRoom]
        if enabled { data["consent"] = "sharing-v1" }
        _ = try await request(scoped("/api/room/source-sharing"), method: "POST", body: data)
        guard version == scopeGeneration else { throw CancellationError() }
        try await refresh(includeLibrary: false)
    }

    func setRoomPlaybackMode(_ mode: String) async {
        guard roomId != nil, mode == "sequential" || Self.roomPoolModes.contains(mode), mode != roomPlaybackMode,
              !isChangingRoomPlayback else { return }
        let playbackScope = scopeGeneration
        isChangingRoomPlayback = true
        defer { if playbackScope == scopeGeneration { isChangingRoomPlayback = false } }
        await roomAction("room-playback-mode", ["mode": mode])
    }
    func reorderQueue(_ track: MusicTrack, before: MusicTrack?) async {
        guard roomId == nil else { return }
        await roomAction("reorder", ["trackId": track.id, "beforeTrackId": before?.id as Any? ?? NSNull(), "revision": revision])
    }
    func clearQueue() async { await roomAction("clear-queue", ["revision": revision]) }
    func setSleepAfterTrack(_ enabled: Bool) async {
        if enabled { cancelSleepTimer() }
        await roomAction("sleep-after-track", ["enabled": enabled])
    }

    func setSleepMinutes(_ minutes: Int?) {
        cancelSleepTimer()
        guard let minutes, minutes > 0, roomId == nil else { return }
        let deadline = Date().addingTimeInterval(Double(minutes) * 60)
        sleepDeadline = deadline
        sleepTask = Task { [weak self] in
            if let self, self.sleepAfterTrack { await self.roomAction("sleep-after-track", ["enabled": false]) }
            do { try await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow))) }
            catch { return }
            guard let self, self.sleepDeadline == deadline else { return }
            self.sleepDeadline = nil
            if self.roomId == nil, self.isPlaying { await self.togglePlayback() }
        }
    }

    private func cancelSleepTimer() {
        sleepTask?.cancel()
        sleepTask = nil
        sleepDeadline = nil
    }
    func setPlaybackOrder(_ mode: String) async {
        await roomAction("playback-order", ["shuffle": mode == "shuffle", "repeat": ["one", "all"].contains(mode) ? mode : "off"])
    }

    private func roomAction(_ action: String, _ values: [String: Any] = [:]) async {
        guard !playsElsewhere else { promptToContinueHere(); return }
        do { try await mutate(action, values) }
        catch { errorMessage = error.localizedDescription }
    }

    private func mutate(_ action: String, _ values: [String: Any] = [:], sync: Bool = true) async throws {
        if roomId != nil, recoveringRoomSync || roomConnectionLost {
            throw NSError(domain: "TongpinAPI", code: 503, userInfo: [NSLocalizedDescriptionKey: "房间正在恢复同步，请稍后再操作。"])
        }
        var body = values
        body["action"] = action
        body["currentId"] = current?.id as Any? ?? NSNull()
        body["playbackVersion"] = currentPlaybackVersion
        let playbackScope = scopeGeneration
        let result = try await request(roomPath, method: "POST", body: body)
        guard playbackScope == scopeGeneration else { return }
        snapshotGeneration += 1
        applySnapshot(result, sync: sync)
    }

    private func resetTransport() {
        saveListeningTime()
        lastAudioTime = nil
        pendingNativeSeek = nil
        playbackGeneration += 1
        playbackSyncTask?.cancel()
        playbackSyncTask = nil
        cancelReadyTask()
        readyIntent = nil
        readyRetryAt = .now
        player.pause()
        player.currentItem?.cancelPendingSeeks()
        player.replaceCurrentItem(with: nil)
        loadedTrackId = nil
        localAudioPlaying = false
        playbackQuality = nil
        playbackUsesSharedSource = false
        historyRecorded = false
        preparingToAnnounce = false
        isPreparing = false
        clearNowPlaying()
    }

    private func cancelReadyTask() {
        guard readyTask != nil else { return }
        readyTask?.cancel()
        readyTask = nil
        player.cancelPendingPrerolls()
        player.currentItem?.cancelPendingSeeks()
    }

    private func cancelPreparation() {
        preparingTask?.cancel()
        preparingTask = nil
        preparingTaskID = nil
        recoveringSource = false
    }

    private func hasBufferedAudio(_ item: AVPlayerItem, at target: Double) -> Bool {
        item.isPlaybackLikelyToKeepUp || item.loadedTimeRanges.contains {
            let range = $0.timeRangeValue
            return range.start.seconds <= target + 0.05 && CMTimeRangeGetEnd(range).seconds > target + 0.1
        }
    }

    private func prerollAudio() async -> Bool {
        guard player.status == .readyToPlay else { return false }
        let generation = playbackGeneration
        let timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(3)) }
            catch { return }
            if let self, self.playbackGeneration == generation { self.player.cancelPendingPrerolls() }
        }
        defer { timeout.cancel() }
        return await player.preroll(atRate: 1)
    }

    private func reportReadyIfNeeded(_ intent: PlaybackIntent) {
        guard roomTransitionPending, readyTask == nil, readyIntent != intent,
              readyRetryAt <= .now, player.status == .readyToPlay,
              let item = player.currentItem, item.status == .readyToPlay else { return }
        let generation = playbackGeneration
        let duration = item.duration.seconds
        guard NativePlaybackChecks.matchesDuration(duration, expected: current?.duration ?? 0) else { return }
        readyTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.playbackGeneration == generation, self.currentIntent == intent, !Task.isCancelled {
                    self.readyTask = nil
                }
            }
            guard await self.player.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero),
                  !Task.isCancelled, self.roomTransitionPending, self.currentIntent == intent else { return }
            if !self.hasBufferedAudio(item, at: 0) {
                guard await self.prerollAudio() else {
                    if !Task.isCancelled { self.readyRetryAt = .now + .milliseconds(750) }
                    return
                }
            }
            guard !Task.isCancelled, generation == self.playbackGeneration,
                  self.roomTransitionPending, self.currentIntent == intent else { return }
            do {
                try await self.mutate("ready")
                if !Task.isCancelled, generation == self.playbackGeneration, self.currentIntent == intent {
                    self.readyIntent = intent
                }
            } catch {
                if !Task.isCancelled, generation == self.playbackGeneration, self.currentIntent == intent {
                    self.readyRetryAt = .now + .milliseconds(750)
                }
            }
        }
    }

    private func synchronizeTransport(_ track: MusicTrack, reposition: Bool = false) {
        guard let intent = currentIntent, intent.trackId == track.id, !playsElsewhere, !roomConnectionLost, !recoveringRoomSync else { return }
        if previewSuppressesMain {
            playbackSyncTask?.cancel()
            playbackSyncTask = nil
            player.pause()
            return
        }
        if !roomTransitionPending { cancelReadyTask() }
        if !isPlaying && !roomTransitionPending {
            playbackSyncTask?.cancel()
            playbackSyncTask = nil
            player.pause()
            if isPreparing && (!preparingToAnnounce || reposition) { cancelPreparation(); resetTransport() }
            if loadedTrackId == track.id, reposition {
                lastAudioTime = nil
                player.currentItem?.cancelPendingSeeks()
                let generation = playbackGeneration
                let seekID = holdNativeSeekClock()
                player.seek(to: CMTime(seconds: playTime, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { @Sendable [weak self] finished in
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        self.releaseCompletedNativeSeek(seekID)
                        if finished, self.playbackGeneration == generation, self.currentIntent == intent {
                            self.sampleLocalPlayback()
                            self.updateNowPlaying(force: true)
                        }
                    }
                }
            }
            return
        }

        guard loadedTrackId == track.id else {
            guard !isPreparing, preparingTask == nil, failedIntent != intent else { return }
            let playbackScope = scopeGeneration
            let taskID = UUID()
            preparingTaskID = taskID
            preparingTask = Task { [weak self] in
                guard let self else { return }
                if self.scopeGeneration == playbackScope, self.currentIntent == intent,
                   self.isPlaying || self.roomTransitionPending {
                    try? await self.prepare(track, announce: false)
                }
                guard self.preparingTaskID == taskID else { return }
                self.preparingTask = nil
                self.preparingTaskID = nil
                // A newer snapshot may have arrived while the resolver was running.
                if self.currentIntent != intent, let current = self.current {
                    self.synchronizeTransport(current)
                }
            }
            return
        }

        if roomTransitionPending {
            playbackSyncTask?.cancel()
            playbackSyncTask = nil
            player.pause()
            reportReadyIfNeeded(intent)
            return
        }

        if localRoomPaused {
            player.pause()
            return
        }
        if reposition {
            playbackSyncTask?.cancel()
            playbackSyncTask = nil
            player.currentItem?.cancelPendingSeeks()
        }
        guard playbackSyncTask == nil else { return }
        let local = player.currentTime().seconds
        let expected = synchronizedPosition(of: track)
        guard reposition || player.rate == 0 || (roomId != nil && local.isFinite && abs(local - expected) > 1.25) else { return }
        let generation = playbackGeneration
        let targetStart = startAt
        playbackSyncTask = Task { [weak self] in
            guard let self else { return }
            defer { if !Task.isCancelled { self.playbackSyncTask = nil } }
            if let targetStart, targetStart > .now {
                self.player.pause()
                do { try await Task.sleep(until: targetStart, clock: .continuous) }
                catch { return }
            }
            guard !Task.isCancelled, self.playbackGeneration == generation,
                  self.currentIntent == intent, self.isPlaying, !self.roomTransitionPending,
                  !self.localRoomPaused, !self.recoveringRoomSync, !self.roomConnectionLost,
                  !self.previewSuppressesMain, !self.playsElsewhere else { return }
            self.isWaitingForRoomStart = false
            let position = self.synchronizedPosition(of: track)
            let mediaPosition = self.player.currentTime().seconds
            if !mediaPosition.isFinite || abs(mediaPosition - position) > 0.15 {
                self.lastAudioTime = nil
                let seekID = self.holdNativeSeekClock()
                _ = await self.player.seek(to: CMTime(seconds: position, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
                self.releaseCompletedNativeSeek(seekID)
            }
            guard !Task.isCancelled, self.playbackGeneration == generation,
                  self.currentIntent == intent, self.isPlaying, !self.roomTransitionPending,
                  !self.localRoomPaused, !self.recoveringRoomSync, !self.roomConnectionLost,
                  !self.previewSuppressesMain, !self.playsElsewhere else { return }
            self.player.play()
            self.sampleLocalPlayback()
            self.updateNowPlaying(force: true)
        }
    }

    private func prepare(_ track: MusicTrack, announce: Bool, recovery: SourceRecovery? = nil) async throws {
        guard let requested = currentIntent, track.id == requested.trackId, !playsElsewhere else { return }
        if isPreparing {
            guard announce, roomId == nil, !preparingToAnnounce else { return }
            // A solo play tap takes precedence over the automatic load from the restored session.
            cancelPreparation()
        }
        resetTransport()
        let generation = playbackGeneration
        isPreparing = true
        preparingToAnnounce = announce
        defer {
            if generation == playbackGeneration {
                isPreparing = false
                preparingToAnnounce = false
                updateNowPlaying()
            }
        }
        let quality = recovery?.quality ?? UserDefaults.standard.string(forKey: "tongpin.player.quality") ?? "auto"
        var sourceKind: String?
        var resolvedFullSource = false
        var lossyRetry = false
        var announceAttempted = false
        do {
            if let recovery, recovery.remaining <= 0 { throw URLError(.timedOut) }
            let refresh = recovery?.fresh == true ? "&refresh=1" : ""
            let result = try await request(scoped("/api/resolve?trackId=\(query(track.id))&quality=\(query(quality))" + refresh),
                                           timeout: recovery.map { max(0.1, $0.remaining) } ?? 25)
            guard generation == playbackGeneration, current?.id == track.id, announce || isPlaying || roomTransitionPending else { return }
            let kind = result["kind"] as? String
            if kind == "preview" || result["preview"] is [String: Any] || result["preview"] as? Bool == true { sourceKind = "preview" }
            else if kind == "unknown" { sourceKind = "unknown" }
            guard let candidate = playbackURL(result, track: track), kind == "full" || kind == "client-check",
                  sourceKind == nil else { throw URLError(.resourceUnavailable) }
            let source: URL
            if kind == "client-check", result["secureUrl"] == nil {
                guard let verified = try await NativeNetEasePublicAudio.resolve(candidate) else { throw URLError(.resourceUnavailable) }
                guard generation == playbackGeneration, current?.id == track.id else { return }
                source = verified
            } else { source = candidate }
            resolvedFullSource = kind == "full"
            lossyRetry = resolvedFullSource && (result["quality"] as? [String: Any])?["lossless"] as? Bool == true
                && ["auto", "lossless", "hires"].contains(quality)
            let item = AVPlayerItem(url: source)
            player.replaceCurrentItem(with: item)
            player.volume = Float(UserDefaults.standard.object(forKey: "tongpin.player.defaultVolume") as? Double ?? 1)
            try? AVAudioSession.sharedInstance().setActive(true)
            let deadline = recovery?.deadline ?? ContinuousClock.now + .seconds(12)
            while item.status == .unknown, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(100))
                guard generation == playbackGeneration else { return }
            }
            guard generation == playbackGeneration else { return }
            guard item.status == .readyToPlay else { throw item.error ?? URLError(.cannotDecodeContentData) }
            let matches = try await NativePlaybackChecks.waitForDuration(expected: track.duration, deadline: recovery?.deadline) {
                guard generation == playbackGeneration, player.currentItem === item, item.status == .readyToPlay else { return nil }
                return item.duration.seconds
            }
            guard !Task.isCancelled, generation == playbackGeneration, player.currentItem === item,
                  current?.id == track.id else { return }
            let requiresReference = kind == "client-check" || track.catalogPage != nil || recovery != nil
            guard matches, !requiresReference || track.duration > 0 else {
                throw URLError(.cannotDecodeContentData)
            }
            if announce, currentIntent == requested, !isWaitingForRoomStart, !isPlaying {
                let target = playTime
                let seeked = await player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
                guard generation == playbackGeneration, currentIntent == requested else { return }
                guard seeked else { throw URLError(.cannotDecodeContentData) }
                if !hasBufferedAudio(item, at: target) {
                    guard await prerollAudio() else { throw URLError(.timedOut) }
                }
                guard generation == playbackGeneration, currentIntent == requested else { return }
            }
            loadedTrackId = track.id
            playbackQuality = kind == "full" ? (result["quality"] as? [String: Any])?["label"] as? String : nil
            playbackUsesSharedSource = roomId != nil && result["shared"] as? Bool == true
            failedIntent = nil
            canRetryPlayback = false
            isPreparing = false
            preparingToAnnounce = false
            if announce, currentIntent == requested, !isWaitingForRoomStart, !isPlaying {
                announceAttempted = true
                try await mutate("play")
            } else {
                synchronizeTransport(track, reposition: true)
            }
        } catch {
            guard generation == playbackGeneration, !Task.isCancelled else { return }
            let sourceError = error as NSError
            let platformLogin = (sourceError.userInfo["playback"] as? [String: String])?["platformLogin"]
            let retryableProvider = sourceError.domain == "TongpinAPI" &&
                [429, 500, 502, 503, 504].contains(sourceError.code) &&
                !["missing", "incomplete", "rejected"].contains(platformLogin ?? "")
            let retryableNetwork = (error as? URLError).map {
                [.cannotConnectToHost, .notConnectedToInternet, .networkConnectionLost, .timedOut].contains($0.code)
            } ?? false
            if recovery == nil, !sourceRecoveryUsed, !announceAttempted,
               !recoveringRoomSync, !roomConnectionLost, currentIntent == requested,
               resolvedFullSource || retryableProvider || retryableNetwork {
                sourceRecoveryUsed = true
                recoveringSource = true
                isPreparing = false
                preparingToAnnounce = false
                let retry = SourceRecovery(deadline: .now + .seconds(9), fresh: resolvedFullSource && !lossyRetry,
                                           quality: lossyRetry ? "high" : nil)
                let scope = scopeGeneration
                defer { if scope == scopeGeneration && current?.id == track.id { recoveringSource = false } }
                if !resolvedFullSource {
                    do { try await Task.sleep(for: .milliseconds(2100)) }
                    catch { return }
                }
                guard !Task.isCancelled, generation == playbackGeneration, currentIntent == requested else { return }
                try await prepare(track, announce: announce, recovery: retry)
                return
            }
            if (error as NSError).domain == "TongpinAPI", (error as NSError).code == 409 {
                // An updated room intent should win over a delayed local play command.
                failedIntent = loadedTrackId == nil ? currentIntent : nil
                canRetryPlayback = failedIntent != nil
                isPreparing = false
                preparingToAnnounce = false
                try? await refresh(includeLibrary: false)
                return
            }
            let failure = error as NSError
            let apiError = failure.domain == "TongpinAPI" ? failure : nil
            let playback = apiError?.userInfo["playback"] as? [String: String]
            var code = "MEDIA_UNAVAILABLE"
            let message: String
            if apiError != nil, [401, 502, 503, 504].contains(failure.code) || playback != nil {
                message = failure.localizedDescription
            } else if apiError != nil, ["AUDIO_UNAVAILABLE", "LOSSLESS_UNAVAILABLE"].contains(apiError?.userInfo["providerCode"] as? String ?? "") {
                message = "音乐平台未提供这首歌的可播放音源。"
            } else if let sourceKind {
                code = "FULL_AUDIO_REQUIRED"
                message = sourceKind == "preview" ? "平台只提供试听片段，暂时无法播放完整版。" : "平台尚未确认这首歌的完整播放权限。"
            } else if let recovery, recovery.remaining <= 0 {
                code = "SOURCE_RECOVERY_TIMEOUT"
                message = "恢复音源超时，可重试或到原平台确认是否能播放。"
            } else if let urlError = error as? URLError,
                      [.cannotConnectToHost, .notConnectedToInternet, .networkConnectionLost, .timedOut].contains(urlError.code) {
                code = "NETWORK_ERROR"
                message = "连接暂时中断，可稍后重试。"
            } else {
                message = "这首歌暂时无法播放。"
            }
            let guidance = playback?["resolveStage"] == "audio-url" && ["missing", "incomplete", "rejected"].contains(playback?["platformLogin"] ?? "")
                ? "音乐账号入口在「我的 → 设置」。" : "可在「我的」提交 Bug 反馈。"
            let notice = message + guidance
            rememberPlaybackIssue(notice, code: code, apiError: apiError, quality: quality, sourceKind: sourceKind)
            resetTransport()
            failedIntent = currentIntent
            canRetryPlayback = failedIntent != nil
            errorMessage = notice
            throw NSError(domain: "TongpinPlayback", code: 1, userInfo: [NSLocalizedDescriptionKey: notice])
        }
    }

    private func synchronizedPosition(of track: MusicTrack) -> Double {
        guard isPlaying else { return playTime }
        let anchor = max(startAt ?? playbackSampleAt, playbackSampleAt)
        let elapsed = anchor.duration(to: .now).components
        let progress = playTime + max(0, Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18)
        return track.duration > 0 ? min(progress, track.duration) : progress
    }

    private func playbackURL(_ result: [String: Any], track: MusicTrack? = nil) -> URL? {
        if result["source"] as? String == "kugou" {
            guard let track, track.platform == "kugou", track.catalogPage != nil else { return nil }
            return NativePlaybackChecks.kugouURL(result, trackId: track.id)
        }
        if track?.catalogPage != nil {
            guard result["source"] as? String == "catalog-media", result["kind"] as? String == "full",
                  let path = result["mediaPath"] as? String,
                  path.range(of: #"\A/api/catalog/media/[a-f0-9]{32}\z"#, options: .regularExpression) != nil else { return nil }
            return endpoint(scoped(path))
        }
        if let value = result["url"] as? String, let url = URL(string: value), url.scheme == "https",
           url.host != nil, url.user == nil, url.password == nil {
            if result["kind"] as? String == "client-check" {
                guard let track, track.platform == "netease", let id = track.id.split(separator: ":").last,
                      id.range(of: "^[0-9]{1,20}$", options: .regularExpression) != nil,
                      value == "https://music.163.com/song/media/outer/url?id=\(id).mp3" else { return nil }
                guard let secureField = result["secureUrl"] else { return url }
                guard let secureValue = secureField as? String, let secure = URL(string: secureValue) else { return nil }
                return NativeNetEasePublicAudio.secureCDN(secure)
            }
            return url
        }
        if let path = result["mediaPath"] as? String, path.hasPrefix("/api/bilibili/media/") { return endpoint(scoped(path)) }
        return nil
    }

    private func rememberPlaybackIssue(_ message: String, code: String = "MEDIA_UNAVAILABLE", apiError: NSError? = nil,
                                       quality: String? = nil, sourceKind: String? = nil) {
        guard let current else { return }
        let date = Date()
        let localTime = player.currentItem?.currentTime().seconds ?? 0
        let playback = apiError?.userInfo["playback"] as? [String: String]
        var diagnostics: [String: Any] = [
            "action": "media-error", "trackId": current.id,
            "code": apiError?.userInfo["providerCode"] as? String ?? code,
            "currentTime": localTime.isFinite ? localTime : 0,
            "expectedPosition": position.isFinite ? position : 0,
            "time": Int(date.timeIntervalSince1970 * 1000),
        ]
        diagnostics["status"] = apiError?.code
        diagnostics["resolveStage"] = playback?["resolveStage"]
        diagnostics["platformLogin"] = playback?["platformLogin"]
        if let requestedQuality = playback?["requestedQuality"] ?? quality,
           ["auto", "standard", "high", "lossless", "hires"].contains(requestedQuality) {
            diagnostics["requestedQuality"] = requestedQuality
        }
        diagnostics["sourceKind"] = sourceKind
        lastPlaybackIssue = (current.id, date, message, diagnostics)
    }

    private var localNowPlayingTrack: MusicTrack? {
        guard let current, loadedTrackId == current.id, player.currentItem?.status == .readyToPlay,
              !playsElsewhere, !previewSuppressesMain, !roomConnectionLost else { return nil }
        return current
    }

    var canSeekFromLyrics: Bool {
        localNowPlayingTrack != nil && !isWaitingForRoomStart && !isPreparing && !recoveringRoomSync
    }

    private func updateNowPlaying(force: Bool = false) {
        guard let track = localNowPlayingTrack else { clearNowPlaying(); return }
        if nowPlayingTrack?.id != track.id {
            clearNowPlaying()
            installRemoteCommands(trackId: track.id)
        }
        let trackChanged = nowPlayingTrack != track
        let coverChanged = nowPlayingTrack?.cover != track.cover
        nowPlayingTrack = track
        if coverChanged { loadNowPlayingArtwork(track.cover) }

        let commands = MPRemoteCommandCenter.shared()
        let available = !isPreparing && !isWaitingForRoomStart
        let duration = player.currentItem?.duration.seconds ?? 0
        let length = duration.isFinite && duration > 0 ? duration : track.duration
        commands.playCommand.isEnabled = available
        commands.pauseCommand.isEnabled = available
        commands.togglePlayPauseCommand.isEnabled = available
        commands.nextTrackCommand.isEnabled = available && canNext
        commands.previousTrackCommand.isEnabled = available && roomId == nil
        commands.changePlaybackPositionCommand.isEnabled = available && length > 0

        let rate = player.timeControlStatus == .playing ? Double(player.rate) : 0
        guard force || trackChanged || nowPlayingRate != rate else { return }
        let time = player.currentTime().seconds
        let elapsed = max(0, time.isFinite ? time : position)
        nowPlayingRate = rate
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title,
            MPMediaItemPropertyArtist: track.artist,
            MPMediaItemPropertyAlbumTitle: track.album,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: length > 0 ? min(length, elapsed) : elapsed,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1,
            MPNowPlayingInfoPropertyPlaybackRate: rate,
        ]
        if length > 0 { info[MPMediaItemPropertyPlaybackDuration] = length }
        if let nowPlayingArtwork { info[MPMediaItemPropertyArtwork] = nowPlayingArtwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func loadNowPlayingArtwork(_ cover: String) {
        nowPlayingArtworkTask?.cancel()
        nowPlayingArtwork = nil
        guard let url = NativeArtwork.url(from: cover) else { return }
        nowPlayingArtworkTask = Task { [weak self] in
            guard let thumbnail = await NativeArtwork.load(from: url, maxPixelSize: 512), !Task.isCancelled,
                  let self, self.localNowPlayingTrack?.cover == cover else { return }
            let image = UIImage(cgImage: thumbnail)
            self.nowPlayingArtwork = MPMediaItemArtwork(boundsSize: image.size) { @Sendable _ in image }
            self.updateNowPlaying(force: true)
        }
    }

    private func clearNowPlaying() {
        guard nowPlayingTrack != nil else { return }
        nowPlayingArtworkTask?.cancel()
        nowPlayingArtworkTask = nil
        nowPlayingArtwork = nil
        nowPlayingRate = nil
        nowPlayingTrack = nil
        for (command, target) in remoteCommandTargets {
            command.isEnabled = false
            command.removeTarget(target)
        }
        remoteCommandTargets = []
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func installRemoteCommands(trackId: String) {
        let playbackScope = scopeGeneration
        let generation = playbackGeneration
        let commands = MPRemoteCommandCenter.shared()
        func register(_ command: MPRemoteCommand, action: @escaping @Sendable (MPRemoteCommandEvent) -> RemotePlaybackAction?) {
            let handler: @Sendable (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus = { [weak self] event in
                guard event.command.isEnabled else { return .noActionableNowPlayingItem }
                guard let action = action(event) else { return .commandFailed }
                Task { @MainActor [weak self] in
                    guard let self, self.scopeGeneration == playbackScope, self.playbackGeneration == generation,
                          let track = self.localNowPlayingTrack, track.id == trackId,
                          !self.isPreparing, !self.isWaitingForRoomStart else { return }
                    await self.performRemotePlayback(action, track: track)
                }
                return .success
            }
            remoteCommandTargets.append((command, command.addTarget(handler: handler)))
        }
        register(commands.playCommand) { _ in .play }
        register(commands.pauseCommand) { _ in .pause }
        register(commands.togglePlayPauseCommand) { _ in .toggle }
        register(commands.nextTrackCommand) { _ in .next }
        register(commands.previousTrackCommand) { _ in .previous }
        register(commands.changePlaybackPositionCommand) { event in
            guard let change = event as? MPChangePlaybackPositionCommandEvent, change.positionTime.isFinite else { return nil }
            return .seek(change.positionTime)
        }
    }

    private func performRemotePlayback(_ action: RemotePlaybackAction, track: MusicTrack) async {
        switch action {
        case .play:
            if localRoomPaused { await toggleLocalRoomPause(); return }
            if isPlaying { synchronizeTransport(track) }
            else { await togglePlayback() }
        case .pause:
            if isPlaying && !localRoomPaused { await togglePlayback() }
        case .toggle:
            if localRoomPaused { await toggleLocalRoomPause() }
            else { await togglePlayback() }
        case .next:
            if canNext { await next() }
        case .previous:
            if roomId == nil { await previous() }
        case .seek(let seconds):
            seek(seconds)
        }
    }

    func togglePlayback() async {
        guard !recoveringRoomSync, !roomConnectionLost, !recoveringSource else { return }
        if playsElsewhere { await continueHere(); return }
        guard let current, !isLoading, !isPreparing, !isWaitingForRoomStart, toggleScope == nil else { return }
        let playbackScope = scopeGeneration
        toggleScope = playbackScope
        defer { if toggleScope == playbackScope { toggleScope = nil } }
        stopPreview(restore: false)
        do {
            if localRoomPaused {
                try await mutate(isPlaying ? "pause" : "play")
            } else if isPlaying && failedIntent == currentIntent {
                sourceRecoveryUsed = false
                try await prepare(current, announce: false)
            } else if isPlaying {
                try await mutate("pause")
            } else if loadedTrackId == current.id {
                try await mutate("play")
            } else {
                try await prepare(current, announce: true)
            }
        } catch { errorMessage = error.localizedDescription }
    }

    func toggleLocalRoomPause() async {
        guard let roomId, let username, !followingRoom else { return }
        if !localRoomPaused {
            localRoomPaused = true
            UserDefaults.standard.set(["user": username, "room": roomId], forKey: "tongpin.room.localPause")
            playbackSyncTask?.cancel()
            playbackSyncTask = nil
            player.currentItem?.cancelPendingSeeks()
            player.pause()
            sampleLocalPlayback()
            updateNowPlaying(force: true)
            return
        }
        let scope = scopeGeneration
        let previous = lastRoomSnapshot
        followingRoom = true
        defer { if scope == scopeGeneration { followingRoom = false } }
        do {
            try await refresh(sync: false, includeLibrary: false)
            guard scope == scopeGeneration, self.roomId == roomId else { return }
            guard lastRoomSnapshot > previous, !recoveringRoomSync, !roomConnectionLost else {
                errorMessage = "暂时读不到房间最新进度，连接恢复后再跟回。"
                return
            }
            localRoomPaused = false
            UserDefaults.standard.removeObject(forKey: "tongpin.room.localPause")
            if let current { synchronizeTransport(current, reposition: true) }
        } catch {
            guard scope == scopeGeneration else { return }
            await handleRoomReadFailure(error, scope: scope)
            if self.roomId == roomId { errorMessage = "暂时读不到房间最新进度，连接恢复后再跟回。" }
        }
    }

    func requeueRoomTrack(_ track: MusicTrack) async {
        guard roomId != nil, recentRoomTracks.contains(where: { $0.id == track.id }),
              current?.id != track.id, !roomTracks.contains(where: { $0.id == track.id }) else { return }
        do { try await mutate("enqueue", ["trackId": track.id]) }
        catch where (error as NSError).userInfo["providerCode"] as? String == "already-queued" {}
        catch { errorMessage = error.localizedDescription }
    }

    func next() async {
        guard !playsElsewhere else { promptToContinueHere(); return }
        await roomAction(roomId == nil ? "next" : "vote")
    }

    func previous() async {
        guard roomId == nil else { return }
        guard !playsElsewhere else { promptToContinueHere(); return }
        do {
            let wasPlaying = isPlaying
            try await mutate("previous", sync: !wasPlaying)
            if wasPlaying, let current {
                if loadedTrackId == current.id {
                    let generation = playbackGeneration
                    let intent = currentIntent
                    let finished = await player.seek(to: CMTime(seconds: playTime, preferredTimescale: 600))
                    if finished, generation == playbackGeneration, intent == currentIntent {
                        sampleLocalPlayback()
                        updateNowPlaying(force: true)
                    }
                } else {
                    try await prepare(current, announce: !isPlaying)
                }
            }
        } catch { errorMessage = error.localizedDescription }
    }

    func seek(_ seconds: Double) {
        guard let current, seconds.isFinite, !playsElsewhere, !isWaitingForRoomStart else { return }
        pendingSeek = min(max(0, seconds), current.duration > 0 ? current.duration : seconds)
        guard seekTask == nil else { return }
        let playbackScope = scopeGeneration
        seekTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if !Task.isCancelled {
                    self.seekTask = nil
                    self.pendingSeek = nil
                }
            }
            // Each POST uses the version returned by the preceding seek.
            while self.scopeGeneration == playbackScope, self.current?.id == current.id,
                  !self.isWaitingForRoomStart, let target = self.pendingSeek {
                self.pendingSeek = nil
                do { try await self.mutate("seek", ["position": target]) }
                catch {
                    try? await self.refresh(includeLibrary: false)
                    if self.scopeGeneration == playbackScope, !Task.isCancelled { self.errorMessage = error.localizedDescription }
                    return
                }
            }
        }
    }

    func continueHere() async {
        guard roomId == nil, playsElsewhere, !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        stopPreview(restore: false)
        // Force a fresh prepare so the AVPlayer honors the takeover startAt and current time.
        resetTransport()
        do { try await mutate("takeover") }
        catch { errorMessage = error.localizedDescription }
    }

    private func promptToContinueHere() {
        errorMessage = "另一台设备正在播放。请先在播放器选择「在这台继续听」。"
    }

    func requestFavorite(_ track: MusicTrack) async throws {
        let addBilibili = track.platform == "bilibili" && !favorites.contains { $0.id == track.id }
        let updated = try await request(scoped(addBilibili ? "/api/favorites/bilibili" : "/api/favorites"), method: "POST", body: ["trackId": track.id])
        if let entries = updated["favorites"] as? [Any] { favorites = entries.compactMap(MusicTrack.init) }
        else { try await refresh() }
    }

    func createRoom() async {
        let code = roomCode.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        guard code.isEmpty || NativeRoomJoin.validCode(code) else {
            errorMessage = "房间口令需要 4 到 64 个字符，不能包含空格。"
            return
        }
        await enterRoom(["action": "create", "code": code, "name": newRoomName, "listed": true], code: code)
    }

    func joinRoom(_ room: NativeLobbyRoom? = nil, code: String = "") async {
        let target: NativeRoomJoin
        if let room {
            let input = code.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
            guard !room.requiresCode || NativeRoomJoin.validCode(input) else {
                errorMessage = "请输入有效的房间口令。"
                return
            }
            target = NativeRoomJoin(code: room.requiresCode ? input : "", expectedRoomId: room.id)
        } else {
            guard let input = NativeRoomJoin.parse(joinCode) else {
                errorMessage = "请输入有效的房间口令或同频邀请链接。"
                return
            }
            target = input
        }
        await enterRoom(target.body, code: target.code)
    }

    private func enterRoom(_ data: [String: Any], code: String) async {
        guard !isLoading, roomId == nil else { return }
        isLoading = true
        defer { isLoading = false }
        let playbackScope = scopeGeneration
        do {
            let result = try await request(spacesActionPath, method: "POST", body: data)
            guard playbackScope == scopeGeneration else { return }
            guard let room = result["room"] as? [String: Any], let id = room["id"] as? String,
                  data["expectedRoomId"] == nil || data["expectedRoomId"] as? String == id else {
                errorMessage = "房间已失效，请刷新大厅后重试。"
                return
            }
            stopPreview(restore: false)
            cancelSleepTimer()
            setPlaybackRoom(id)
            roomInviteCode = code
            tab = 1
            try await refresh()
            startRoomStream()
        } catch { errorMessage = error.localizedDescription }
    }

    func verifyRoomInvite(_ code: String, roomId expected: String) async throws {
        let generation = scopeGeneration
        guard roomId == expected else { throw CancellationError() }
        let result = try await request(spacesActionPath, method: "POST",
            body: ["action": "verify-invite", "expectedRoomId": expected, "code": code])
        guard scopeGeneration == generation, roomId == expected else { throw CancellationError() }
        guard (result["room"] as? [String: Any])?["id"] as? String == expected else {
            throw NSError(domain: "TongpinAPI", code: 409, userInfo: [NSLocalizedDescriptionKey: "当前房间已改变，请重新打开邀请。"])
        }
        roomInviteCode = code
    }

    func leaveRoom() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        let playbackScope = scopeGeneration
        let leavingRoom = roomId
        stopRoomStream()
        do {
            _ = try await request(spacesActionPath, method: "POST", body: ["action": "leave"])
            guard playbackScope == scopeGeneration, roomId == leavingRoom else { return }
            stopPreview(restore: false)
            cancelSleepTimer()
            setPlaybackRoom(nil)
            try await refresh()
        } catch {
            guard playbackScope == scopeGeneration, roomId == leavingRoom else { return }
            errorMessage = error.localizedDescription
            startRoomStream()
        }
    }

    func logout() async {
        saveListeningTime()
        do {
            _ = try await request("/api/logout", method: "POST", body: [:])
            clearLocalSession()
        } catch { errorMessage = error.localizedDescription }
    }

    private func clearLocalSession() {
        stopPreview(restore: false)
        cancelSleepTimer()
        setPlaybackRoom(nil, force: true)
        timer?.invalidate()
        current = nil
        playsElsewhere = false
        username = nil
        profileAvatar = nil
        lastPlaybackIssue = nil
        listenedSeconds = 0
        localListenedSeconds = 0
        listeningTime.setUser(nil)
        lastSavedListenedSeconds = 0
        discoveryArtist = nil
        recommendationRequest = nil
        recommendationProfile = []
        soloListenVersion = 0
        recommendationRefreshAt = .distantPast
        loadingRecommendations = false
        discoveryTracks = []
        homeSession = UUID()
        homeFeedRequests = [:]
        homeFeeds = [:]
        loadingHomeFeeds = []
        tab = 0
        clearSearch()
        tracks = []
        favorites = []
        history = []
        playlists = []
    }

    func loadLyricDocument() async throws -> NativeLyricsDocument {
        guard let current else { return NativeLyricsDocument() }
        let result = try await request(scoped("/api/lyrics?trackId=\(query(current.id))"))
        return NativeLyricsDocument(lrc: result["lrc"] as? String ?? result["lyrics"] as? String ?? "",
                                    translation: result["translation"] as? String ?? "",
                                    instrumental: result["instrumental"] as? Bool ?? false,
                                    wordLyrics: result["wordLyrics"] as? [String: String])
    }

    private func setPlaybackRoom(_ id: String?, force: Bool = false, restoreLocalPause: Bool = false) {
        guard force || roomId != id else { return }
        roomInviteCode = nil
        joinCode = ""
        roomCode = ""
        stopRoomStream()
        scopeGeneration += 1
        snapshotGeneration += 1
        revision = 0
        acceptedServerTime = -.infinity
        roomClock = NativeRoomClock()
        endRoomSyncRecovery()
        lastRoomSnapshot = .now
        lastRoomRead = .now
        let saved = restoreLocalPause ? UserDefaults.standard.dictionary(forKey: "tongpin.room.localPause") : nil
        localRoomPaused = id != nil && saved?["room"] as? String == id && saved?["user"] as? String == username
        if !localRoomPaused { UserDefaults.standard.removeObject(forKey: "tongpin.room.localPause") }
        followingRoom = false
        recoveringSource = false
        sourceRecoveryUsed = false
        recentRoomTracks = []
        roomRecapRevision = nil
        seekTask?.cancel()
        seekTask = nil
        pendingSeek = nil
        toggleScope = nil
        cancelPreparation()
        resetTransport()
        current = nil
        isPlaying = false
        position = 0
        queue = []
        roomSongPool = []
        roomPlaybackMode = "sequential"
        isChangingRoomPlayback = false
        canNext = false
        roomId = id
        roomSourceSharing = nil
        sharingAccounts.removeAll()
        mySharing.removeAll()
        startAt = nil
        startTimestamp = nil
        roomTransitionPending = false
        roomConnectionLost = false
        isWaitingForRoomStart = false
        failedIntent = nil
        canRetryPlayback = false
    }

    private func stopRoomStream() {
        roomStreamTask?.cancel()
        roomStreamTask = nil
        roomStreamHealthy = false
    }

    private func startRoomStream() {
        guard roomId != nil, roomStreamTask == nil else { return }
        let playbackScope = scopeGeneration
        var request = URLRequest(url: endpoint(scoped("/api/room/events")), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        roomStreamTask = Task { [weak self] in
            var retrySeconds = 1.0
            while !Task.isCancelled, self?.scopeGeneration == playbackScope {
                do {
                    guard let stream = try await self?.withLocalConnection({
                        try await URLSession.shared.bytes(for: request)
                    }) else { return }
                    let (bytes, response) = stream
                    guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                          http.mimeType == "text/event-stream" else { throw URLError(.badServerResponse) }
                    var event = ""
                    for try await line in bytes.lines {
                        guard let self, !Task.isCancelled, self.scopeGeneration == playbackScope else { return }
                        if line.hasPrefix("event: ") { event = String(line.dropFirst(7)) }
                        else if line.hasPrefix("data: ") {
                            if event == "session-error" {
                                let payload = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(6).utf8)) as? [String: Any]
                                let code = (payload?["error"] as? [String: Any])?["code"] as? String ?? ""
                                let status = code == "unauthorized" ? 401 : code.hasPrefix("space-") ? 403 : 503
                                await self.handleRoomReadFailure(NSError(domain: "TongpinAPI", code: status), scope: playbackScope)
                                throw URLError(.badServerResponse)
                            }
                            if event == "room", line.utf8.count <= 1_000_000,
                               let snapshot = try JSONSerialization.jsonObject(with: Data(line.dropFirst(6).utf8)) as? [String: Any] {
                                self.applySnapshot(snapshot)
                                self.roomStreamHealthy = true
                                retrySeconds = 1
                            }
                            event = ""
                        }
                    }
                } catch { /* The ordinary room poll stays active while the event stream reconnects. */ }
                guard !Task.isCancelled, self?.scopeGeneration == playbackScope else { return }
                self?.roomStreamHealthy = false
                do { try await Task.sleep(for: .seconds(retrySeconds)) }
                catch { return }
                retrySeconds = min(15, retrySeconds * 2)
            }
        }
    }

    private func endRoomSyncRecovery() {
        roomGraceTask?.cancel()
        roomGraceTask = nil
        roomGraceDeadline = nil
        recoveringRoomSync = false
        roomConnectionLost = false
    }

    private func stopStaleRoomAudio() {
        endRoomSyncRecovery()
        roomConnectionLost = true
        playbackSyncTask?.cancel()
        playbackSyncTask = nil
        cancelReadyTask()
        player.pause()
        sampleLocalPlayback()
        updateNowPlaying(force: true)
    }

    private func beginRoomSyncRecovery(since: ContinuousClock.Instant = .now) {
        guard roomId != nil, !recoveringRoomSync, !roomConnectionLost else { return }
        let deadline = since + .seconds(5)
        let at = player.currentTime().seconds
        guard deadline > .now, isPlaying, !localRoomPaused, !isWaitingForRoomStart,
              at.isFinite, current != nil, loadedTrackId == current?.id, player.timeControlStatus == .playing,
              let item = player.currentItem, item.loadedTimeRanges.contains(where: { range in
                  let time = range.timeRangeValue
                  return time.start.seconds <= at + 0.05 && CMTimeRangeGetEnd(time).seconds > at + 0.15
              }) else {
            stopStaleRoomAudio()
            return
        }
        recoveringRoomSync = true
        roomGraceDeadline = deadline
        playbackSyncTask?.cancel()
        playbackSyncTask = nil
        let scope = scopeGeneration
        roomGraceTask = Task { [weak self] in
            do { try await Task.sleep(until: deadline, clock: .continuous) }
            catch { return }
            if let self, self.scopeGeneration == scope { self.stopStaleRoomAudio() }
        }
    }

    private func handleRoomReadFailure(_ error: Error, scope: Int) async {
        guard scope == scopeGeneration, roomId != nil, !Task.isCancelled else { return }
        let failure = error as NSError
        if failure.domain == "TongpinAPI", failure.code == 403 {
            stopStaleRoomAudio()
            return
        }
        beginRoomSyncRecovery()
        if failure.domain == "TongpinAPI", failure.code == 401,
           let session = try? await request("/api/session?space=solo", timeout: 5),
           scope == scopeGeneration, (session["user"] as? [String: Any])?["username"] as? String != username {
            clearLocalSession()
        }
    }

    private func startPolling() {
        timer?.invalidate()
        startRoomStream()
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.username != nil, !self.isLoading else { return }
                self.listeningTime.tick()
                if self.roomId != nil, self.lastRoomSnapshot.duration(to: .now) >= .seconds(21) {
                    self.beginRoomSyncRecovery(since: self.lastRoomSnapshot + .seconds(21))
                }
                guard !self.polling else { return }
                if self.roomStreamHealthy, !self.isWaitingForRoomStart, !self.recoveringRoomSync, !self.roomConnectionLost,
                   self.lastRoomRead.duration(to: .now) < .seconds(15) { return }
                self.polling = true
                defer { self.polling = false }
                let playbackScope = self.scopeGeneration
                do { try await self.refresh(includeLibrary: false) }
                catch { await self.handleRoomReadFailure(error, scope: playbackScope) }
            }
        }
    }

    private func holdNativeSeekClock() -> UUID {
        let id = UUID()
        pendingNativeSeek = (id, nil)
        if localAudioPlaying { localAudioPlaying = false }
        return id
    }

    private func releaseCompletedNativeSeek(_ id: UUID) {
        guard pendingNativeSeek?.id == id else { return }
        let observed = player.currentTime().seconds
        if isPlaying, observed.isFinite {
            pendingNativeSeek?.settledAt = observed
        } else {
            pendingNativeSeek = nil
        }
    }

    private func sampleLocalPlayback() {
        let track = localNowPlayingTrack
        // Read the current item on the main actor instead of forwarding a queued sample from an old item.
        let value = player.currentTime().seconds
        if let deadline = roomGraceDeadline,
           deadline <= .now || player.timeControlStatus != .playing {
            stopStaleRoomAudio()
            return
        }
        let clockPlaying = track != nil && value.isFinite && isPlaying && !isWaitingForRoomStart
            && player.timeControlStatus == .playing
        // A remote asset can move its reported playhead before it has decoded the seek target.
        if let settledAt = pendingNativeSeek?.settledAt, !isPlaying || (clockPlaying && value > settledAt + 0.02) {
            pendingNativeSeek = nil
        }
        let clockAvailable = pendingNativeSeek == nil
        let playing = clockPlaying && clockAvailable
        if localAudioPlaying != playing { localAudioPlaying = playing }
        if clockAvailable, track != nil, value.isFinite {
            let observed = max(0, value)
            if position != observed { position = observed }
        }
        guard playing, let track else {
            lastAudioTime = nil
            saveListeningTime()
            return
        }
        if !historyRecorded && !recoveringRoomSync && !roomConnectionLost {
            historyRecorded = true
            let scope = scopeGeneration
            let generation = playbackGeneration
            let path = scoped("/api/history")
            Task {
                if let result = try? await request(path, method: "POST", body: ["trackId": track.id]),
                   scopeGeneration == scope, playbackGeneration == generation {
                    history = (result["history"] as? [Any] ?? []).compactMap(MusicTrack.init)
                }
            }
        }
        guard player.volume > 0, !player.isMuted else {
            lastAudioTime = nil
            saveListeningTime()
            return
        }
        if let previous = lastAudioTime, (0...1.5).contains(value - previous) {
            localListenedSeconds += value - previous
            listeningTime.record(value - previous)
            listenedSeconds = listeningTime.totalSeconds
            if localListenedSeconds - lastSavedListenedSeconds >= 5 { saveListeningTime() }
        }
        lastAudioTime = value
    }

    private func restoreListeningTime(for username: String) {
        localListenedSeconds = UserDefaults.standard.double(forKey: "tongpin.listened.\(username)")
        lastSavedListenedSeconds = localListenedSeconds
        listeningTime.setUser(username, legacy: localListenedSeconds)
        listenedSeconds = listeningTime.totalSeconds
        listeningTime.tick(force: true)
    }

    private func saveListeningTime() {
        guard let username, localListenedSeconds > lastSavedListenedSeconds else { return }
        listeningTime.persist()
        UserDefaults.standard.set(localListenedSeconds, forKey: "tongpin.listened.\(username)")
        lastSavedListenedSeconds = localListenedSeconds
    }

    func renameListeningUser(to name: String) {
        if let previous = username, previous != name {
            saveListeningTime()
            listeningTime.rename(name)
            UserDefaults.standard.set(localListenedSeconds, forKey: "tongpin.listened.\(name)")
            UserDefaults.standard.removeObject(forKey: "tongpin.listened.\(previous)")
        }
        username = name
        listenedSeconds = listeningTime.totalSeconds
    }

    deinit {
        timer?.invalidate()
        if let positionObserver { player.removeTimeObserver(positionObserver) }
        sleepTask?.cancel()
        qualityTask?.cancel()
        roomStreamTask?.cancel()
        roomGraceTask?.cancel()
        playbackSyncTask?.cancel()
        preparingTask?.cancel()
        readyTask?.cancel()
        seekTask?.cancel()
        nowPlayingArtworkTask?.cancel()
        for (command, target) in remoteCommandTargets {
            command.isEnabled = false
            command.removeTarget(target)
        }
        if nowPlayingTrack != nil { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
        if let playerObserver { NotificationCenter.default.removeObserver(playerObserver) }
        if let playerFailureObserver { NotificationCenter.default.removeObserver(playerFailureObserver) }
    }
}

struct Artwork: View {
    let url: String
    let size: CGFloat
    var body: some View {
        AsyncImage(url: URL(string: url)) { phase in
            if let image = phase.image { image.resizable().scaledToFill() }
            else { ZStack { LinearGradient(colors: [Color(hex: 0xC8D8E5), Color(hex: 0xE5D8CE)], startPoint: .topLeading, endPoint: .bottomTrailing); Image(systemName: "music.note").font(.system(size: size * 0.32, weight: .light)).foregroundStyle(.white.opacity(0.9)) } }
        }.frame(width: size, height: size).clipped()
    }
}

struct BrandMark: View {
    let size: CGFloat
    let radius: CGFloat

    var body: some View {
        Image(decorative: "TongpinBrand")
            .resizable()
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.fontWeight(.semibold).foregroundStyle(.white).frame(maxWidth: .infinity).padding(14).background(Color(hex: 0x416D92).opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: 13)) }
}

extension MusicTrack {
    var platformLabel: String { ["netease": "网易云", "qq": "QQ 音乐", "bilibili": "B 站", "kugou": "酷狗", "bodian": "波点"][platform] ?? "音源" }
    var platformColor: UInt { ["netease": 0xC85C52, "qq": 0x4A8B63, "bilibili": 0xB25479, "kugou": 0x2474B9, "bodian": 0x187D76][platform] ?? 0x60758A }
    var durationLabel: String { String(format: "%d:%02d", Int(duration) / 60, Int(duration) % 60) }
}


extension Color {
    init(hex: UInt) { self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255) }
}
