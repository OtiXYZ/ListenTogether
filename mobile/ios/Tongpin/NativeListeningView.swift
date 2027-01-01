import ImageIO
import SwiftUI
import UIKit

struct NativeAppView: View {
    @StateObject private var model: NativeAppModel
    @AppStorage(NativePreferences.theme) private var palette: NativeTheme = .defaultTheme
    @AppStorage("tongpin.player.miniGradient") private var miniGradient = true
    @AppStorage("tongpin.agreementAccepted") private var consent = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var showPlayer = false
    @State private var showSearch = false
    @State private var showTerms = false
    @State private var showLeave = false
    @State private var roomInfo = false
    @State private var roomHistoryOpen = false
    @State private var showingRoomRecaps = false
    @State private var showingSharing = false
    @State private var registering = false
    @State private var homeFeedPath: [NativeHomeFeed] = []

    private var connectedPersonalFeeds: [NativeHomeFeed] {
        NativeHomeFeed.personal.filter { model.homeFeeds[$0]?.connected == true }
    }
    private var homeFeedCards: [NativeHomeFeed] { connectedPersonalFeeds + [.qqChart] }

    init(baseURL: URL, recoverLocalServer: (@Sendable () async throws -> Void)? = nil) {
        _model = StateObject(wrappedValue: NativeAppModel(baseURL: baseURL, recoverLocalServer: recoverLocalServer))
    }

    var body: some View {
        Group {
            if model.username != nil, consent { main }
            else { welcome }
        }
        .background(palette.canvas.ignoresSafeArea())
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .preferredColorScheme(palette.colorScheme)
        .task(id: consent) { if consent, model.username == nil { await model.start() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && model.tab == 0 && consent { Task { await model.loadPersonalHomeFeeds() } }
        }
        .onChange(of: homeFeedCards) { _, cards in
            if let selected = homeFeedPath.last, !cards.contains(selected) {
                homeFeedPath.removeAll()
            }
        }
        .onChange(of: model.username) { _, _ in homeFeedPath.removeAll() }
        .alert("同频", isPresented: Binding(get: { model.errorMessage != nil }, set: { if !$0 { model.errorMessage = nil } })) {
            Button("知道了", role: .cancel) { model.errorMessage = nil }
        } message: { Text(model.errorMessage ?? "") }
        .fullScreenCover(isPresented: $showPlayer) { NativePlaybackView(model: model) }
        .sheet(isPresented: $showSearch) { NativeSearchView(model: model, palette: palette) }
        .sheet(isPresented: $showingRoomRecaps) {
            if let id = model.roomId {
                NativeRoomRecapsView(model: model, roomId: id).id(id)
            }
        }
        .sheet(isPresented: $showingSharing) {
            if let id = model.roomId { RoomSharingSettings(model: model, roomId: id).id(id) }
        }
        .onChange(of: model.roomId) { _, _ in
            showingRoomRecaps = false
            showingSharing = false
        }
        .sheet(isPresented: $showTerms) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Text("需要的权限").font(.headline)
                        Text("联网用于连接房间和播放音乐。手机版可以后台播放。设置头像时，会读取你选择的图片。")
                        Text("会保存什么").font(.headline)
                        Text("昵称、头像、歌单、收藏和收听记录会随账号保存，方便下次继续使用。总收听时长保存在服务器，多端共用，重叠时间只计算一次。用于去重的近期收听时间段保留 30 天，之后只保留累计时长。")
                        Text("点击「Bug 反馈」时会发送当时的播放情况，无需填写。你可以在「我的 → 关于」取消同意。")
                    }.padding(24)
                }
                .navigationTitle("用户协议")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { showTerms = false } } }
            }
        }
    }

    private var welcome: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(spacing: 12) {
                    BrandMark(size: 50, radius: palette.cardRadius(15))
                    Text("同频").font(.title2.bold())
                }
                Text("把耳机里的世界，\n分你一半。").font(palette == .resonance ? palette.pageTitle : .system(size: 35, weight: .bold)).padding(.top, 38)
                Text("在一起听大厅找个房间，或邀请朋友一起听歌。")
                    .foregroundStyle(palette.muted).lineSpacing(7)
                TextField("你的昵称", text: $model.loginName).textInputAutocapitalization(.never)
                    .autocorrectionDisabled().submitLabel(.go).padding(15)
                    .background(palette.panel, in: RoundedRectangle(cornerRadius: palette == .resonance ? 27 : 13))
                    .accessibilityIdentifier("login.name")
                    .onSubmit { if consent { submitLogin() } }
                HStack(spacing: 6) {
                    Button { consent.toggle() } label: {
                        Label("我已阅读并同意", systemImage: consent ? "checkmark.circle.fill" : "circle")
                    }.buttonStyle(.plain).accessibilityIdentifier("login.agreement")
                    Button("用户协议") { showTerms = true }
                }.font(.footnote)
                Button(registering ? "注册并进入" : "进入同频", action: submitLogin)
                    .buttonStyle(NativeActionStyle(palette: palette, prominent: true))
                    .disabled(!consent || model.isLoading).opacity(consent ? 1 : 0.55)
                    .accessibilityIdentifier("login.submit")
                if registering {
                    Text("注册后请在此设备登录。").font(.footnote).foregroundStyle(palette.muted)
                }
                Button(registering ? "已有昵称？返回登录" : "还没有昵称？注册") {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { registering.toggle() }
                }
                    .font(.footnote).disabled(model.isLoading)
            }.padding(26)
        }.scrollDismissesKeyboard(.interactively)
    }

    private func submitLogin() {
        guard model.username == nil, !model.isLoading else { return }
        Task { await model.login(register: registering) }
    }

    private var main: some View {
        VStack(spacing: 0) {
            Group {
                switch model.tab {
                case 1: room
                case 2: NativeLibraryView(model: model)
                case 3: NativeProfileView(model: model)
                default: homeNavigation
                }
            }
            .frame(maxWidth: 660, maxHeight: .infinity)
            .frame(maxWidth: .infinity)
            VStack(spacing: 0) {
                NativeMiniPlayer(model: model, openPlayer: { if model.current != nil { showPlayer = true } })
                HStack(spacing: 2) {
                    tab(0, "首页", "house", "home")
                    tab(1, "一起听", "person.2", "room")
                    tab(2, "我的音乐", "music.note.list", "library")
                    tab(3, "我的", "person.crop.circle", "profile")
                }.padding(.horizontal, 9).padding(.top, 3)
                    .padding(.bottom, palette == .resonance ? 6 : 0)
                    .background {
                        if palette == .resonance { Capsule().fill(.ultraThinMaterial) }
                    }
                    .padding(.horizontal, palette == .resonance ? 12 : 0)
            }
            .background {
                if miniGradient {
                    LinearGradient(colors: [palette.canvas, palette.hero], startPoint: .top, endPoint: .bottom)
                } else { palette.canvas }
            }.background(alignment: .bottom) { (miniGradient ? palette.hero : palette.canvas).ignoresSafeArea(edges: .bottom) }
        }
    }

    private func tab(_ index: Int, _ title: String, _ icon: String, _ id: String) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { model.tab = index }
        } label: {
            VStack(spacing: 4) {
                Image(systemName: icon).font(.system(size: 18, weight: model.tab == index ? .semibold : .medium))
                Text(title).font(.system(size: 11, weight: model.tab == index ? .semibold : .regular))
            }.foregroundStyle(model.tab == index ? palette.accent : palette.muted)
                .padding(.top, 8)
                .frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
                .overlay(alignment: .bottom) {
                    if palette == .resonance && model.tab == index {
                        Circle().fill(palette.selectedIndicator).frame(width: 4, height: 4).accessibilityHidden(true)
                    }
                }
        }.buttonStyle(.plain)
        .accessibilityIdentifier("tab." + id)
        .accessibilityAddTraits(model.tab == index ? .isSelected : [])
    }

    private func header(_ title: String, subtitle: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(palette.pageTitle).accessibilityAddTraits(.isHeader)
            if let subtitle { Text(subtitle).font(.footnote).foregroundStyle(palette.muted) }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 16)
    }

    private var homeNavigation: some View {
        NavigationStack(path: $homeFeedPath) {
            home
                .navigationTitle("首页")
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: NativeHomeFeed.self) { feed in
                    NativeHomeFeedView(model: model, feed: feed, palette: palette)
                        .toolbar(.visible, for: .navigationBar)
                }
        }
        .transaction { if reduceMotion { $0.disablesAnimations = true } }
    }

    private var home: some View {
        VStack(spacing: 0) {
            header("首页")
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Button { presentSearch() } label: {
                        Label("搜索歌名、歌手或专辑", systemImage: "magnifyingglass")
                            .font(.subheadline).foregroundStyle(palette.muted)
                            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                            .padding(.horizontal, 14).background(palette.panel, in: RoundedRectangle(cornerRadius: palette.cardRadius(15)))
                            .overlay { RoundedRectangle(cornerRadius: palette.cardRadius(15)).strokeBorder(palette.line) }
                    }.buttonStyle(.plain).accessibilityIdentifier("home.search")
                    if model.roomId == nil, let current = model.current {
                        sectionTitle("继续听")
                        Button {
                            if model.playsElsewhere { Task { await model.continueHere() } }
                            else {
                                showPlayer = true
                                if !model.isPlaying { Task { await model.togglePlayback() } }
                            }
                        } label: {
                            HStack(spacing: 12) {
                                Artwork(url: current.cover, size: 52).clipShape(.rect(cornerRadius: 9))
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(current.title).font(.subheadline.bold()).lineLimit(1)
                                    Text(model.playsElsewhere ? "另一台设备正在播放 · 在这台继续听"
                                         : current.artist + (model.position >= 1 ? " · " + time(model.position) : ""))
                                        .font(.caption).foregroundStyle(palette.muted).lineLimit(1)
                                }
                                Spacer()
                                Image(systemName: model.playsElsewhere ? "arrow.down.to.line" : model.isPlaying ? "waveform" : "play.fill")
                                    .font(.system(size: 14, weight: .semibold)).foregroundStyle(palette.accent)
                                    .frame(width: 38, height: 38).background(palette.panel, in: Circle())
                            }.padding(10).background(palette.hero, in: RoundedRectangle(cornerRadius: palette.cardRadius(14)))
                        }.buttonStyle(.plain).accessibilityIdentifier("home.continue")
                    }
                    platformMusic
                    sectionTitle("为你推荐")
                    if model.tracks.isEmpty {
                        Text(model.loadingRecommendations ? "正在找推荐歌曲…" : "可以先搜索一首想听的歌。").font(.subheadline).foregroundStyle(palette.muted).padding(.vertical, 15)
                    }
                    ForEach(model.tracks) { track in nativeTrackRow(track, fromSearch: false) }
                    sectionTitle("发现新歌")
                    if model.discoveryTracks.isEmpty {
                        Text("开始听歌后，这里会推荐你可能喜欢的歌。").font(.subheadline).foregroundStyle(palette.muted).padding(.vertical, 8)
                    }
                    ForEach(model.discoveryTracks) { track in nativeTrackRow(track, fromSearch: false) }
                }.padding(.horizontal, 20).padding(.bottom, 18)
            }
            .refreshable {
                async let homeFeeds: Void = model.loadPersonalHomeFeeds(refresh: true)
                await model.loadRecommendations(refresh: true)
                await homeFeeds
            }
        }
        .task(id: model.homeProfile) { await model.loadRecommendations() }
        .task { await model.loadPersonalHomeFeeds() }
    }

    private var platformMusic: some View {
        Group {
            if !connectedPersonalFeeds.isEmpty { sectionTitle("平台推荐") }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: homeFeedCards.count == 4 ? 2 : homeFeedCards.count), spacing: 8) {
                ForEach(homeFeedCards) { feed in homeFeedCard(feed) }
            }
            .padding(.top, connectedPersonalFeeds.isEmpty ? 20 : 0)
        }
    }

    private func homeFeedCard(_ feed: NativeHomeFeed) -> some View {
        let isChart = !feed.isPersonal
        let title = isChart ? "热歌榜" : feed.title
        let provider = isChart ? "QQ · 网易云" : feed.platformTitle
        let summary = isChart ? "QQ 音乐和网易云" : homeFeedSummary(feed)
        let report = isChart ? nil : model.homeFeeds[feed]
        let cover = NativeArtwork.url(from: report?.tracks.first?.cover)
        return NavigationLink(value: feed) {
            HomeFeedTile(motif: HomeFeedMotif(feed: feed), title: feed.kindTitle, provider: provider,
                         date: report?.updatedAt ?? .now, coverURL: cover, palette: palette)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(summary)
        .accessibilityIdentifier(isChart ? "home.charts" : "home.feed." + feed.id)
    }

    private func homeFeedSummary(_ feed: NativeHomeFeed) -> String {
        guard let report = model.homeFeeds[feed] else { return "正在加载…" }
        switch report.status {
        case .ready:
            return report.tracks.isEmpty ? "暂无歌曲" : "\(report.tracks.count) 首歌曲"
        case .authorizationRequired:
            return "需要授权"
        case .unavailable:
            return "暂时无法加载"
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text).font(.system(size: 20, weight: .bold)).accessibilityAddTraits(.isHeader)
            .padding(.top, 24).padding(.bottom, 10)
    }

    private func presentSearch() {
        model.clearSearch()
        model.searchPlatform = "all"
        showSearch = true
    }

    private func nativeTrackRow(_ track: MusicTrack, fromSearch: Bool) -> some View {
        NativeSongRow(model: model, track: track, palette: palette, fromSearch: fromSearch)
    }

    private var room: some View {
        VStack(spacing: 0) {
            if model.roomId == nil {
                header("一起听大厅")
                NativeRoomGate(model: model, palette: palette)
            } else {
                HStack(spacing: 4) {
                    header(roomInfo ? "房间" : "一起听", subtitle: roomInfo ? model.roomName : "同一首歌，同一个此刻")
                    Button { presentSearch() } label: { Image(systemName: "magnifyingglass").frame(width: 44, height: 44) }
                        .accessibilityLabel("点歌").accessibilityIdentifier("room.search")
                    Button { withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.23)) { roomInfo.toggle() } } label: {
                        Image(systemName: "gearshape").frame(width: 36, height: 44)
                    }.accessibilityLabel("房间设置")
                }.padding(.trailing, 12)
                HStack(spacing: 4) {
                    roomTab("一起听", selected: !roomInfo) { roomInfo = false }
                    roomTab("房间", selected: roomInfo) { roomInfo = true }
                }.padding(4).background(palette.soft, in: RoundedRectangle(cornerRadius: palette == .resonance ? 23 : 12))
                    .padding(.horizontal, 20).padding(.bottom, 12)
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            if model.recoveringRoomSync {
                                Text("正在恢复同步…").font(.caption).foregroundStyle(palette.muted)
                            } else if model.roomConnectionLost {
                                Text("正在重连…").font(.caption).foregroundStyle(palette.muted)
                            }
                            Spacer()
                            Button { Task { await model.toggleLocalRoomPause() } } label: {
                                Label(model.localRoomPaused ? "跟回房间" : "仅暂停本机",
                                      systemImage: model.localRoomPaused ? "play" : "pause")
                                    .frame(minHeight: 44)
                            }
                            .disabled(model.followingRoom || model.localRoomPaused && model.roomConnectionLost)
                            .accessibilityIdentifier("room.localPause")
                        }
                        if roomInfo {
                            if model.roomRecapRevision != nil {
                                Button { showingRoomRecaps = true } label: {
                                    Label("共听回顾", systemImage: "clock.arrow.circlepath").frame(minHeight: 44)
                                }.accessibilityIdentifier("room.recaps")
                            }
                            roomHistory
                            roomPlaybackSettings
                            roomSourceSharing
                            sectionTitle("一起听的人")
                            ForEach(Array(model.roomMembers.enumerated()), id: \.offset) { _, item in
                                let name = item["name"] as? String ?? item["id"] as? String ?? "听众"
                                HStack(spacing: 12) {
                                    NativeProfileAvatar(avatar: roomAvatar(for: item, name: name), name: name,
                                                        theme: palette, size: 38)
                                    Text(name).font(.subheadline)
                                }
                                .padding(.vertical, 6)
                                .accessibilityElement(children: .combine)
                            }
                            if let id = model.roomId {
                                NativeRoomInviteView(model: model, roomId: id, palette: palette).id(id)
                            }
                            Button("离开房间", role: .destructive) { showLeave = true }.buttonStyle(NativeActionStyle(palette: palette))
                            sectionTitle("最近动态")
                            if model.roomActivities.isEmpty { Text("还没有新动态。").foregroundStyle(palette.muted) }
                            ForEach(Array(model.roomActivities.prefix(20).enumerated()), id: \.offset) { _, activity in
                                let member = activity["memberId"] as? String ?? ""
                                let song = activity["trackTitle"] as? String ?? ""
                                let kind = activity["type"] as? String
                                let detail = kind == "request" ? "\(member) 点了《\(song)》" : kind == "skip" ? "发起了切歌投票" : "\(member) 加入房间"
                                let person = model.roomMembers.first { $0["id"] as? String == member }
                                HStack(alignment: .top, spacing: 10) {
                                    if kind == "skip" {
                                        Image(systemName: "forward.end.fill")
                                            .font(.system(size: 13, weight: .semibold))
                                            .foregroundStyle(palette.accent)
                                            .frame(width: 32, height: 32)
                                            .background(palette.tint, in: Circle())
                                            .accessibilityHidden(true)
                                    } else {
                                        NativeProfileAvatar(avatar: roomAvatar(for: person, name: member), name: member,
                                                            theme: palette, size: 32)
                                    }
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(detail).font(.subheadline)
                                        Text(relativeTime(activity["time"] as? Double))
                                            .font(.caption).foregroundStyle(palette.muted)
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .padding(.vertical, 5)
                                .accessibilityElement(children: .combine)
                            }
                        } else {
                            VStack(alignment: .leading, spacing: 14) {
                                HStack { Label(model.roomName, systemImage: "circle.fill"); Spacer(); Text("\(model.roomMembers.count) 人在线") }
                                    .font(.caption).foregroundStyle(palette.accent)
                                if let track = model.current {
                                    Button { showPlayer = true } label: {
                                        HStack(spacing: 14) {
                                            Artwork(url: track.cover, size: 68).clipShape(.rect(cornerRadius: 12))
                                            VStack(alignment: .leading, spacing: 6) {
                                                Text(track.title).font(.title3.bold())
                                                Text(track.artist).font(.subheadline).foregroundStyle(palette.muted)
                                            }.lineLimit(1)
                                            Spacer()
                                            Image(systemName: "play.circle")
                                        }
                                    }.buttonStyle(.plain)
                                } else {
                                    Label("喜欢的音乐，放在一起", systemImage: "record.circle")
                                        .font(.title3.bold()).padding(.vertical, 14)
                                }
                                HStack {
                                    Button { presentSearch() } label: { Label("点一首歌", systemImage: "plus") }
                                        .buttonStyle(NativeActionStyle(palette: palette, prominent: true))
                                    Button("投票切歌") { Task { await model.next() } }
                                        .buttonStyle(NativeActionStyle(palette: palette)).disabled(!model.canNext)
                                }
                            }.padding(15).background(palette.hero, in: RoundedRectangle(cornerRadius: palette.cardRadius(16)))
                            sectionTitle("\(model.usesRandomRoomPool ? "点歌池" : "接下来播放") · \(model.roomTracks.count)")
                            if model.usesRandomRoomPool {
                                Text("按点歌先后展示。下一首随机抽取，播完或投票切歌后自动移除。")
                                    .font(.footnote).foregroundStyle(palette.muted)
                            }
                            if model.roomTracks.isEmpty {
                                VStack(spacing: 10) {
                                    Image(systemName: "music.note.list").font(.title2)
                                    Text(model.usesRandomRoomPool ? "往点歌池放几首喜欢的歌" : "下一首，想听什么？").font(.headline)
                                    Button("从我的音乐点歌") { model.tab = 2 }.font(.subheadline)
                                }.frame(maxWidth: .infinity).padding(28).foregroundStyle(palette.muted)
                            }
                            ForEach(model.roomTracks) { track in roomQueueRow(track) }
                            if let id = model.roomId {
                                NativeRoomSuggestionsView(model: model, roomId: id, palette: palette).id(id)
                            }
                        }
                    }.padding(.horizontal, 20).padding(.bottom, 22)
                }
            }
        }
        .confirmationDialog("确定离开房间？", isPresented: $showLeave, titleVisibility: .visible) {
            Button("离开房间", role: .destructive) { Task { await model.leaveRoom(); roomInfo = false } }
        }
    }

    private var roomPlaybackSettings: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionTitle("播放方式")
            Picker("播放方式", selection: Binding(get: { model.roomPlaybackMode }, set: { mode in
                Task { await model.setRoomPlaybackMode(mode) }
            })) {
                Text("按点歌顺序").tag("sequential")
                Text("随机播放").tag("random")
                Text("公平随机").tag("fair-random")
                Text("加权随机").tag("weighted-random")
                Text("均衡随机").tag("balanced-random")
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .disabled(model.isChangingRoomPlayback)
            .accessibilityIdentifier("room.playbackMode")
            Text(roomPlaybackDescription)
                .font(.footnote).foregroundStyle(palette.muted)
        }
        .modifier(RoomCard(palette: palette))
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.23), value: model.roomPlaybackMode)
    }

    private var roomPlaybackDescription: String {
        switch model.roomPlaybackMode {
        case "random": return "从点歌池中随机抽一首，每首歌机会相同。播过自动移除。"
        case "fair-random": return "先随机抽人，再随机抽歌。每人每轮一首，播过自动移除。"
        case "weighted-random": return "按每人剩余歌数的平方根抽人，再随机抽歌。点得越多，机会越大。"
        case "balanced-random": return "每次等概率抽人，再随机抽歌。同一个人可以连续抽中。"
        default: return "按点歌先后依次播放。切换为随机播放后，当前歌曲和待播歌曲会加入点歌池。"
        }
    }

    private var roomHistory: some View {
        DisclosureGroup("房间播放记录", isExpanded: $roomHistoryOpen) {
            if model.recentRoomTracks.isEmpty { Text("还没有近期播过的歌曲。").foregroundStyle(palette.muted) }
            let destination = model.usesRandomRoomPool ? "点歌池" : "队列"
            ForEach(model.recentRoomTracks) { track in
                let queued = model.current?.id == track.id || model.roomTracks.contains { $0.id == track.id }
                HStack {
                    VStack(alignment: .leading) {
                        Text(track.title).font(.subheadline)
                        Text(track.artist).font(.caption).foregroundStyle(palette.muted)
                    }
                    Spacer()
                    Button(queued ? "已在\(destination)" : "加入\(destination)") { Task { await model.requeueRoomTrack(track) } }
                        .buttonStyle(.borderless)
                        .disabled(queued || model.recoveringRoomSync || model.roomConnectionLost)
                        .accessibilityLabel("把\(track.title)加入\(destination)")
                }.padding(.vertical, 4)
            }
        }
        .onChange(of: model.roomId) { _, _ in roomHistoryOpen = false }
    }

    private func roomQueueRow(_ track: MusicTrack) -> some View {
        HStack(spacing: 10) {
            Artwork(url: track.cover, size: 46).clipShape(.rect(cornerRadius: 7))
            VStack(alignment: .leading, spacing: 4) {
                Text(track.title).font(.subheadline.bold()).lineLimit(1)
                Text(track.artist).font(.caption).foregroundStyle(palette.muted).lineLimit(1)
                if model.usesRandomRoomPool {
                    if model.current?.id == track.id {
                        Text("当前歌曲").font(.caption2).foregroundStyle(palette.accent)
                    } else if model.queue.first?.id == track.id {
                        Text("随机下一首").font(.caption2).foregroundStyle(palette.accent)
                    }
                }
            }
            Spacer()
            if model.usesRandomRoomPool {
                Button { Task { await model.removeFromQueue(track) } } label: {
                    Image(systemName: "xmark").frame(width: 40, height: 44)
                }
                .buttonStyle(.plain).foregroundStyle(palette.muted)
                .accessibilityLabel("从点歌池移除\(track.title)")
                .accessibilityIdentifier("room.pool.remove." + track.id)
            }
        }
        .padding(.vertical, 5)
    }

    private var roomSourceSharing: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                sectionTitle("会员增益")
                Spacer()
                Button(model.mySharing.isEmpty ? "声明与设置" : "我在共享 · 管理") { showingSharing = true }
                    .font(.subheadline).foregroundStyle(palette.accent)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 95), spacing: 8)], spacing: 8) {
                ForEach([("netease", "网易云"), ("qq", "QQ 音乐"), ("bilibili", "B 站"), ("kugou", "酷狗音乐")], id: \.0) { platform in
                    let active = model.roomSourceSharing?[platform.0]
                    let status = model.mySharing.contains(platform.0) ? "你在共享" : active.map { $0 ? "有人共享" : "暂无共享" } ?? "状态暂不可用"
                    VStack(alignment: .leading, spacing: 5) {
                        Label(platform.1, systemImage: active == true ? "checkmark.circle.fill" : "circle")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(active == true ? palette.accent : palette.ink)
                        Text(status).font(.caption2).foregroundStyle(palette.muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(9)
                    .background(palette.soft, in: RoundedRectangle(cornerRadius: 10))
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("room.sourceSharing.\(platform.0)")
                }
            }
        }
    }

    private func roomTab(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2), action)
        } label: {
            Text(title).font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 38)
                .foregroundStyle(selected ? (palette == .resonance ? palette.onAccent : palette.accent) : palette.muted)
                .background(selected ? (palette == .resonance ? palette.accent : palette.panel) : .clear, in: RoundedRectangle(cornerRadius: palette == .resonance ? 19 : 8))
        }.buttonStyle(.plain)
    }

    private func roomAvatar(for member: [String: Any]?, name: String) -> [String: Any] {
        if let avatar = member?["avatar"] as? [String: Any] { return avatar }
        if member?["avatar"] == nil, (member?["id"] as? String ?? name) == model.username,
           let avatar = model.profileAvatar { return avatar }
        return ["text": member?["initials"] as? String ?? String(name.prefix(1)),
                "color": member?["color"] as? String ?? "#a3ae97"]
    }

    private func relativeTime(_ milliseconds: Double?) -> String {
        guard let milliseconds, milliseconds.isFinite, milliseconds > 0 else { return "" }
        let age = max(0, Date().timeIntervalSince1970 - milliseconds / 1_000)
        if age < 30 { return "现在" }
        let minutes = max(1, Int(age / 60))
        if minutes < 60 { return "\(minutes) 分钟前" }
        if minutes < 1_440 { return "\(minutes / 60) 小时\(minutes % 60) 分前" }
        return Date(timeIntervalSince1970: milliseconds / 1_000).formatted(.dateTime.year().month().day())
    }

    private func time(_ seconds: Double) -> String { String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60) }
}

private struct RoomSharingSettings: View {
    @ObservedObject var model: NativeAppModel
    let roomId: String
    @Environment(\.dismiss) private var dismiss
    @State private var accepted = false
    @State private var pending: String?
    @State private var failure = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("「会员增益」是同频用于学习和测试多人同步播放、音源匹配与音质切换的实验功能。")
                    Text("开启后，如果房间内其他听众只能试听或音质受限，同频可能用你绑定的在线会员账号，为他们获取当前歌曲的整曲音源或更高音质版本。")
                    Text("本声明不授予音乐使用权。请先确认平台和权利人允许这种共享。授权范围不明确时，请勿开启。请勿出租、出售会员权益或擅自下载、录制、转发音频。")
                    Link("版权联系 · xenithoxetine@gmail.com", destination: URL(string: "mailto:xenithoxetine@gmail.com")!)
                }
                Section("我在本房间的共享") {
                    Text("每个平台默认关闭，仅在本次登录的当前房间生效。离房或手动关闭后停止提供新音源，已获取的音频可能继续播放。").font(.footnote)
                    if model.sharingAccounts.isEmpty {
                        Text("请先在「音乐账号」中连接会员账号。")
                    } else if !model.sharingAccounts.isSubset(of: model.mySharing) {
                        Toggle("我已阅读声明，确认获得共享所需的授权。", isOn: $accepted)
                            .disabled(pending != nil)
                    }
                    ForEach([("netease", "网易云"), ("qq", "QQ 音乐"), ("bilibili", "B 站"), ("kugou", "酷狗音乐")], id: \.0) { id, name in
                        if model.sharingAccounts.contains(id) {
                            let mine = model.mySharing.contains(id)
                            Button {
                                pending = id
                                failure = ""
                                Task {
                                    defer { pending = nil }
                                    do {
                                        try await model.setSourceSharing(id, enabled: !mine, in: roomId)
                                        dismiss()
                                    } catch { failure = error.localizedDescription }
                                }
                            } label: {
                                HStack {
                                    Text(name)
                                    Spacer()
                                    if pending == id { ProgressView() }
                                    else { Text(mine ? "关闭共享" : "确认开启") }
                                }
                            }.disabled(pending != nil || (!mine && !accepted))
                        }
                    }
                    if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
                }
            }
            .navigationTitle("会员增益使用声明")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } } }
        }
    }
}

private struct HomeFeedTile: View {
    private struct InkFrames {
        var icon: CGRect = .zero
        var date: CGRect = .zero
        var provider: CGRect = .zero
        var title: CGRect = .zero
    }

    let motif: HomeFeedMotif
    let title: String
    let provider: String
    let date: Date
    let coverURL: URL?
    let palette: NativeTheme
    private var dark: Bool { palette.dark }
    @State private var artwork: HomeFeedArtwork?
    @State private var tileSize: CGSize = .zero
    @State private var inkFrames = InkFrames()

    private nonisolated static let coverSpace = "homeFeedCover"

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "Asia/Shanghai")
        formatter.dateFormat = "MM.dd"
        return formatter
    }()

    var body: some View {
        tile(cover: artwork?.url == coverURL ? artwork : nil)
            .task(id: coverURL) {
                guard let coverURL, artwork?.url != coverURL else { return }
                let loaded = await HomeFeedArtwork.load(from: coverURL)
                if !Task.isCancelled { artwork = loaded }
            }
    }

    private func tile(cover: HomeFeedArtwork?) -> some View {
        let colors = motif.colors(palette: palette)
        let outline = RoundedRectangle(cornerRadius: palette.cardRadius(16))
        let hasCover = cover != nil
        let borderInk = hasCover ? Color.white : colors.accent
        func ink(for frame: CGRect, fallback: Color) -> Color {
            guard let cover else { return fallback }
            return cover.luminance?.ink(for: frame, in: tileSize, dark: dark) ?? .white
        }
        return VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .top, spacing: 4) {
                Image(systemName: motif.symbol)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(ink(for: inkFrames.icon, fallback: colors.accent))
                    .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(Self.coverSpace)) }) { inkFrames.icon = $0 }
                    .frame(width: 30, height: 30)
                    .background(hasCover ? Color.clear : colors.badge, in: RoundedRectangle(cornerRadius: 9))
                Spacer(minLength: 0)
                Text(Self.dateFormatter.string(from: date))
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
                    .foregroundStyle(ink(for: inkFrames.date, fallback: colors.accent))
                    .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(Self.coverSpace)) }) { inkFrames.date = $0 }
                    .padding(.vertical, 3)
                    .padding(.horizontal, hasCover ? 5 : 0)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(provider)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(ink(for: inkFrames.provider, fallback: colors.accent))
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(Self.coverSpace)) }) { inkFrames.provider = $0 }
                Text(title)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(ink(for: inkFrames.title, fallback: colors.ink))
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(Self.coverSpace)) }) { inkFrames.title = $0 }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, minHeight: 101, maxHeight: .infinity, alignment: .topLeading)
        .coordinateSpace(name: Self.coverSpace)
        .onGeometryChange(for: CGSize.self, of: { $0.size }) { tileSize = $0 }
        .background {
            tileBackground(cover, colors: colors).clipShape(outline)
        }
        .overlay { outline.strokeBorder(borderInk.opacity(hasCover || dark ? 0.24 : 0.15)) }
        .contentShape(outline)
    }

    @ViewBuilder private func tileBackground(_ cover: HomeFeedArtwork?, colors: HomeFeedMotif.Colors) -> some View {
        if let cover {
            GeometryReader { proxy in
                let artwork = Image(decorative: cover.image, scale: 1).resizable()
                    .scaledToFill()
                    .frame(width: proxy.size.width, height: proxy.size.height)
                    .clipped()
                artwork
                    .overlay {
                        artwork.blur(radius: 9, opaque: true)
                            .mask {
                                LinearGradient(stops: [
                                    .init(color: .white, location: 0),
                                    .init(color: .white, location: 0.08),
                                    .init(color: .white.opacity(0.92), location: 0.22),
                                    .init(color: .white.opacity(0.55), location: 0.45),
                                    .init(color: .white.opacity(0.19), location: 0.62),
                                    .init(color: .clear, location: 0.74)
                                ], startPoint: .bottom, endPoint: .top)
                            }
                    }
            }
        } else {
            ZStack(alignment: .topTrailing) {
                LinearGradient(colors: [colors.base, colors.tint], startPoint: .bottomLeading, endPoint: .topTrailing)
                motif.art
                    .foregroundStyle(colors.accent.opacity(dark ? 0.2 : 0.17))
                    .frame(width: 88, height: 70, alignment: .topTrailing)
                    .offset(x: 16, y: -13)
                    .frame(height: 52, alignment: .topTrailing)
                    .clipped()
            }
        }
    }
}

private struct HomeFeedArtwork: Sendable {
    let url: URL
    let image: CGImage
    let luminance: HomeFeedLuminance?

    static func load(from url: URL) async -> HomeFeedArtwork? {
        guard let image = await NativeArtwork.load(from: url, maxPixelSize: 640) else { return nil }
        return HomeFeedArtwork(url: url, image: image, luminance: HomeFeedLuminance(image: image))
    }
}

enum NativeArtwork {
    static func url(from value: String?) -> URL? {
        guard let value, let url = URL(string: value), url.host != nil,
              let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme) else { return nil }
        return url
    }

    static func load(from url: URL, maxPixelSize: Int) async -> CGImage? {
        guard let (data, response) = try? await URLSession.shared.data(from: url),
              let response = response as? HTTPURLResponse, (200...299).contains(response.statusCode),
              !Task.isCancelled,
              let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ] as CFDictionary)
    }

    // Small sRGB sample in premultiplied RGBA order.
    static func sample(_ image: CGImage) -> (width: Int, height: Int, pixels: [UInt8])? {
        let scale = min(1, 48 / Double(max(image.width, image.height)))
        let width = max(1, Int((Double(image.width) * scale).rounded()))
        let height = max(1, Int((Double(image.height) * scale).rounded()))
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let space = CGColorSpace(name: CGColorSpace.sRGB),
                  let context = CGContext(data: buffer.baseAddress, width: width, height: height,
                                          bitsPerComponent: 8, bytesPerRow: width * 4, space: space,
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
            else { return false }
            context.interpolationQuality = .medium
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? (width, height, pixels) : nil
    }
}

private struct HomeFeedLuminance: Sendable {
    let imageSize: CGSize
    let width: Int
    let height: Int
    private let sums: [SIMD2<Float>]

    init?(image: CGImage) {
        guard let (width, height, pixels) = NativeArtwork.sample(image) else { return nil }
        imageSize = CGSize(width: image.width, height: image.height)
        self.width = width
        self.height = height

        // Prefix sums let each label sample its rectangle without resampling the image on redraw.
        let columns = width + 1
        var sums = [SIMD2<Float>](repeating: .zero, count: columns * (height + 1))
        for row in 0..<height {
            var running = SIMD2<Float>.zero
            for column in 0..<width {
                let pixel = (row * width + column) * 4
                let alphaByte = Float(pixels[pixel + 3])
                if alphaByte > 0 {
                    let r = Self.linear(Float(pixels[pixel]) / alphaByte)
                    let g = Self.linear(Float(pixels[pixel + 1]) / alphaByte)
                    let b = Self.linear(Float(pixels[pixel + 2]) / alphaByte)
                    let opacity = alphaByte / 255
                    running += SIMD2((0.2126 * r + 0.7152 * g + 0.0722 * b) * opacity, opacity)
                }
                sums[(row + 1) * columns + column + 1] = running + sums[row * columns + column + 1]
            }
        }
        self.sums = sums
    }

    func ink(for frame: CGRect, in tile: CGSize, dark: Bool) -> Color {
        guard tile.width > 0, tile.height > 0, !frame.isEmpty else { return .white }
        let samplingFrame = frame.intersection(CGRect(origin: .zero, size: tile))
        guard !samplingFrame.isEmpty else { return .white }

        let scale = max(tile.width / imageSize.width, tile.height / imageSize.height)
        let renderedWidth = imageSize.width * scale
        let renderedHeight = imageSize.height * scale
        let offsetX = (renderedWidth - tile.width) / 2
        let offsetY = (renderedHeight - tile.height) / 2
        let minX = max(0, Int(floor((samplingFrame.minX + offsetX) / renderedWidth * CGFloat(width))))
        let minY = max(0, Int(floor((samplingFrame.minY + offsetY) / renderedHeight * CGFloat(height))))
        let maxX = min(width, Int(ceil((samplingFrame.maxX + offsetX) / renderedWidth * CGFloat(width))))
        let maxY = min(height, Int(ceil((samplingFrame.maxY + offsetY) / renderedHeight * CGFloat(height))))
        guard minX < maxX, minY < maxY else { return .white }

        let columns = width + 1
        let sum = sums[maxY * columns + maxX] - sums[maxY * columns + minX]
            - sums[minY * columns + maxX] + sums[minY * columns + minX]
        let count = Float((maxX - minX) * (maxY - minY))
        let background: Float = dark ? 0.015 : 1
        let luminance = (sum.x + (count - sum.y) * background) / count
        // This is where pure black and pure white have equal contrast against a solid color.
        return luminance >= 0.179 ? .black : .white
    }

    private static func linear(_ channel: Float) -> Float {
        channel <= 0.04045 ? channel / 12.92 : pow((channel + 0.055) / 1.055, 2.4)
    }
}

private enum HomeFeedMotif {
    case record, waveform, radar, chart

    init(feed: NativeHomeFeed) {
        switch feed {
        case .qqDaily: self = .record
        case .neteaseDaily: self = .waveform
        case .neteaseRadar: self = .radar
        default: self = .chart
        }
    }

    var symbol: String {
        switch self {
        case .record: "opticaldisc"
        case .waveform: "waveform"
        case .radar: "scope"
        case .chart: "chart.bar.xaxis"
        }
    }

    struct Colors {
        let base: Color
        let tint: Color
        let ink: Color
        let accent: Color
        let badge: Color

        init(_ base: UInt, _ tint: UInt, _ ink: UInt, _ accent: UInt, _ badge: UInt) {
            self.base = Color(hex: base)
            self.tint = Color(hex: tint)
            self.ink = Color(hex: ink)
            self.accent = Color(hex: accent)
            self.badge = Color(hex: badge)
        }
    }

    func colors(palette: NativeTheme) -> Colors {
        if palette == .resonance { return Colors(0x121118, 0x19181F, 0xF3F1F6, 0xB5B1C1, 0x23222B) }
        switch (self, palette.dark) {
        case (.record, false): return Colors(0xEAF7F1, 0xC8EDE0, 0x183C33, 0x245E50, 0xD5F0E5)
        case (.record, true): return Colors(0x1D332D, 0x275046, 0xE8FFF6, 0xA3DECD, 0x315B50)
        case (.waveform, false), (.radar, false): return Colors(0xFFEFEA, 0xF7D3CE, 0x532B31, 0x863D4A, 0xF9DDD8)
        case (.waveform, true), (.radar, true): return Colors(0x3E2930, 0x623A42, 0xFFF0F2, 0xF2B8BE, 0x70434B)
        case (.chart, false): return Colors(0xFFF5DF, 0xF8E0AB, 0x4C351B, 0x745023, 0xFAE8C0)
        case (.chart, true): return Colors(0x393021, 0x594622, 0xFFF2D8, 0xF4D49A, 0x66512B)
        }
    }

    @ViewBuilder var art: some View {
        switch self {
        case .record, .radar:
            ZStack {
                ForEach([76.0, 61.0, 46.0, 28.0], id: \.self) { diameter in
                    Circle().strokeBorder(lineWidth: 1.5).frame(width: diameter, height: diameter)
                }
                Circle().frame(width: 6, height: 6)
            }
        case .waveform:
            GeometryReader { proxy in
                let width = proxy.size.width
                ForEach(0..<3) { index in
                    let y = CGFloat(index) * 8 + 28
                    Path { path in
                        path.move(to: CGPoint(x: 0, y: y))
                        path.addCurve(to: CGPoint(x: width * 0.52, y: y),
                                      control1: CGPoint(x: width * 0.21, y: y - 22),
                                      control2: CGPoint(x: width * 0.33, y: y + 22))
                        path.addCurve(to: CGPoint(x: width, y: y),
                                      control1: CGPoint(x: width * 0.7, y: y - 22),
                                      control2: CGPoint(x: width * 0.82, y: y + 20))
                    }
                    .stroke(style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
                }
            }
        case .chart:
            HStack(alignment: .bottom, spacing: 6) {
                ForEach([23.0, 39.0, 56.0], id: \.self) { height in
                    RoundedRectangle(cornerRadius: 4)
                        .frame(width: 13, height: height)
                }
            }
            .frame(height: 63, alignment: .bottom)
            .rotationEffect(.degrees(-10))
        }
    }
}

private struct NativeHomeFeedView: View {
    @ObservedObject var model: NativeAppModel
    let feed: NativeHomeFeed
    let palette: NativeTheme
    @State private var showMusicAccounts = false
    @State private var selectedChart: NativeHomeFeed = .qqChart

    private var activeFeed: NativeHomeFeed { feed.isPersonal ? feed : selectedChart }
    private var result: NativeHomeFeedResult? { model.homeFeeds[activeFeed] }
    private var loading: Bool { model.loadingHomeFeeds.contains(activeFeed) }

    var body: some View {
        VStack(spacing: 0) {
            if !feed.isPersonal {
                Picker("榜单平台", selection: $selectedChart) {
                    Text("QQ 音乐").tag(NativeHomeFeed.qqChart)
                    Text("网易云").tag(NativeHomeFeed.neteaseChart)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("home.charts.platform")
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if let result {
                        switch result.status {
                        case .ready: songs(result)
                        case .authorizationRequired:
                            message("请在「音乐账号」重新授权后查看\(activeFeed.kindTitle)。")
                            musicAccountsButton
                        case .unavailable:
                            message("暂时无法加载\(activeFeed.kindTitle)。")
                            retryButton
                        }
                    } else {
                        ProgressView("正在加载…").frame(maxWidth: .infinity).padding(.vertical, 20)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
            }
            .id(activeFeed)
            .refreshable { await model.loadHomeFeed(activeFeed, refresh: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .navigationTitle(feed.isPersonal ? feed.title : "热歌榜")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: activeFeed) { await model.loadHomeFeed(activeFeed) }
        .sheet(isPresented: $showMusicAccounts, onDismiss: reload) {
            NavigationStack {
                NativeMusicAccountsView(model: model)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("完成") { showMusicAccounts = false } }
                    }
            }
        }
    }

    @ViewBuilder private func songs(_ result: NativeHomeFeedResult) -> some View {
        if result.tracks.isEmpty {
            message("这份歌单暂时没有歌曲。")
            retryButton
        } else {
            HStack {
                Text("\(result.tracks.count) 首歌曲")
                if let updatedAt = result.updatedAt {
                    Spacer()
                    Text("更新于 \(updatedAt.formatted(date: .abbreviated, time: .omitted))")
                }
            }
            .font(.caption)
            .foregroundStyle(palette.muted)
            ForEach(Array(result.tracks.enumerated()), id: \.element.id) { index, track in
                HStack(spacing: 8) {
                    if !feed.isPersonal {
                        Text("\(index + 1)")
                            .font(.caption.monospacedDigit().weight(index < 3 ? .bold : .regular))
                            .foregroundStyle(index < 3 ? palette.accent : palette.muted)
                            .frame(minWidth: 23, alignment: .leading)
                            .accessibilityLabel("第 \(index + 1) 名")
                    }
                    NativeSongRow(model: model, track: track, palette: palette, fromSearch: false)
                }
            }
        }
    }

    private var musicAccountsButton: some View {
        Button("打开音乐账号") { showMusicAccounts = true }
            .buttonStyle(NativeActionStyle(palette: palette, prominent: true))
            .accessibilityIdentifier("home.feed.accounts")
    }

    private var retryButton: some View {
        Button(loading ? "正在加载…" : "重新加载", action: reload)
            .buttonStyle(NativeActionStyle(palette: palette))
            .disabled(loading)
            .accessibilityIdentifier("home.feed.retry")
    }

    private func message(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(palette.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 10)
    }

    private func reload() { Task { await model.loadHomeFeed(activeFeed, refresh: true) } }
}

private struct NativeRoomGate: View {
    @ObservedObject var model: NativeAppModel
    let palette: NativeTheme
    @State private var mode = 0

    var body: some View {
        VStack(spacing: 14) {
            Picker("一起听", selection: $mode) {
                Text("大厅").tag(0)
                Text("口令加入").tag(1)
                Text("创建房间").tag(2)
            }.pickerStyle(.segmented).disabled(model.isLoading)
            Text("房间成员可见彼此的昵称和头像。会员增益默认关闭，开启后房间成员可见你共享的平台和会员标识。")
                .font(.footnote).foregroundStyle(palette.muted).frame(maxWidth: .infinity, alignment: .leading)

            if mode == 0 {
                NativeRoomLobby(model: model, palette: palette)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if mode == 1 {
                            roomField("房间口令或邀请链接", value: $model.joinCode, id: "room.joinCode", axis: .vertical)
                            Button("加入房间") { Task { await model.joinRoom() } }
                                .buttonStyle(NativeActionStyle(palette: palette, prominent: true))
                                .disabled(model.isLoading || model.joinCode.isEmpty)
                                .accessibilityIdentifier("room.join")
                        } else {
                            roomField("房间名称", value: $model.newRoomName, id: "room.name")
                            roomField("房间口令（可选）", value: $model.roomCode, id: "room.createCode")
                            Text("房间名称会显示在大厅。口令留空即可直接加入，也可设置 4–64 个不含空格的字符。")
                                .font(.footnote).foregroundStyle(palette.muted)
                            Button("创建房间") { Task { await model.createRoom() } }
                                .buttonStyle(NativeActionStyle(palette: palette, prominent: true))
                                .disabled(model.isLoading || model.newRoomName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                .accessibilityIdentifier("room.create")
                        }
                    }.modifier(RoomCard(palette: palette))
                }.scrollDismissesKeyboard(.interactively)
            }
        }.padding(.horizontal, 20)
    }

    private func roomField(_ label: String, value: Binding<String>, id: String, axis: Axis = .horizontal) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.caption).foregroundStyle(palette.muted)
            TextField(label, text: value, axis: axis)
                .lineLimit(1...4).textInputAutocapitalization(.never).autocorrectionDisabled().padding(11)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(palette.line) }
                .accessibilityIdentifier(id)
        }
    }
}

private struct NativeRoomLobby: View {
    @ObservedObject var model: NativeAppModel
    let palette: NativeTheme
    @State private var rooms = [NativeLobbyRoom]()
    @State private var loading = false
    @State private var notice: String?
    @State private var lockedRoom: NativeLobbyRoom?
    @State private var code = ""

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("房间列表").font(.headline)
                    Spacer()
                    if loading { ProgressView().controlSize(.small) }
                    Button { Task { await refresh() } } label: {
                        Label("刷新", systemImage: "arrow.clockwise").font(.subheadline).frame(minHeight: 44)
                    }.disabled(loading).accessibilityIdentifier("room.lobby.refresh")
                }
                if let notice {
                    Text(notice).font(.subheadline).foregroundStyle(palette.muted)
                } else if rooms.isEmpty && !loading {
                    Text("大厅里还没有房间，创建一个邀请朋友吧。").foregroundStyle(palette.muted)
                }
                ForEach(rooms) { room in
                    Button {
                        if room.requiresCode {
                            code = ""
                            lockedRoom = room
                        } else {
                            Task { await model.joinRoom(room) }
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: room.requiresCode ? "lock.fill" : "person.2.fill")
                                .foregroundStyle(palette.accent).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(room.name).font(.headline)
                                Text("\(room.onlineCount) 人在线 · \(room.requiresCode ? "需要口令" : "免口令")")
                                    .font(.footnote).foregroundStyle(palette.muted)
                            }
                            Spacer()
                            Text("加入").font(.subheadline.weight(.semibold)).foregroundStyle(palette.accent)
                        }
                        .multilineTextAlignment(.leading).frame(minHeight: 44)
                        .modifier(RoomCard(palette: palette)).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(model.isLoading)
                    .accessibilityIdentifier("room.lobby." + room.id)
                }
            }.padding(.bottom, 20)
        }
        .refreshable { await refresh() }
        .task {
            await refresh()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(20)) } catch { return }
                if UIApplication.shared.applicationState == .active && lockedRoom == nil { await refresh() }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            if lockedRoom == nil { Task { await refresh() } }
        }
        .alert("加入「\(lockedRoom?.name ?? "")」", isPresented: Binding(
            get: { lockedRoom != nil }, set: { if !$0 { lockedRoom = nil } }
        ), presenting: lockedRoom) { room in
            SecureField("房间口令", text: $code).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("加入房间") {
                let input = code
                code = ""
                Task { await model.joinRoom(room, code: input) }
            }.disabled(code.isEmpty)
            Button("取消", role: .cancel) { code = "" }
        }
    }

    private func refresh() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let result = try await model.request("/api/spaces?lobby=1", timeout: 10)
            guard !Task.isCancelled else { return }
            guard let rows = result["rooms"] as? [[String: Any]] else {
                notice = "当前服务器暂不支持大厅，可使用口令加入房间。"
                return
            }
            rooms = rows.compactMap(NativeLobbyRoom.init)
            notice = nil
        } catch {
            if !Task.isCancelled { notice = "暂时无法加载房间，请刷新重试。" }
        }
    }
}

private struct RoomCard: ViewModifier {
    let palette: NativeTheme
    func body(content: Content) -> some View {
        content.padding(15).background(palette.panel, in: RoundedRectangle(cornerRadius: palette.cardRadius(15)))
            .overlay { RoundedRectangle(cornerRadius: palette.cardRadius(15)).strokeBorder(palette.line) }
    }
}

struct NativeActionStyle: ButtonStyle {
    let palette: NativeTheme
    var prominent = false
    func makeBody(configuration: Configuration) -> some View {
        let whiteCapsule = palette == .resonance
        let filled = prominent && (whiteCapsule || !palette.dark)
        return configuration.label.font((whiteCapsule ? Font.callout : .subheadline).weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: whiteCapsule ? 54 : 44)
            .foregroundStyle(filled ? palette.onAccent : palette.ink)
            .background(prominent ? (filled ? palette.accent : palette.tint) : palette.soft,
                        in: RoundedRectangle(cornerRadius: whiteCapsule ? 27 : 10))
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

struct NativeSearchView: View {
    @ObservedObject var model: NativeAppModel
    let palette: NativeTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var input: Bool
    @State private var expandedVersions = Set<String>()
    @State private var showRecognition = false

    private var local: Bool { model.searchPlatform == "local" }
    private var results: [MusicTrack] {
        guard local else { return model.searchResults }
        let term = model.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        let collected = model.favorites + model.history + model.playlists.flatMap(MusicTrack.playlistTracks)
        var seen = Set<String>()
        return collected.filter { seen.insert($0.id).inserted && (term.isEmpty || [$0.title, $0.artist, $0.album].contains { $0.localizedCaseInsensitiveContains(term) }) }
    }
    private var recordingGroups: [NativeRecordingGroup] {
        local ? NativeRecordingGroup.group(results, combine: false) : model.searchGroups
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                Picker("搜索来源", selection: Binding(get: { local ? "local" : model.searchPlatform == "bilibili" ? "bilibili" : "all" }, set: { change($0) })) {
                    Text("全平台").tag("all"); Text("我的音乐").tag("local"); Text("B 站搜索").tag("bilibili")
                }.pickerStyle(.segmented).frame(minHeight: 43)
                HStack(spacing: 12) {
                    Image(systemName: "magnifyingglass").foregroundStyle(palette.muted)
                    TextField(local ? "搜索我的音乐" : "搜索歌名、歌手或专辑", text: $model.searchText)
                        .focused($input).submitLabel(.search).autocorrectionDisabled()
                        .onSubmit(submit).accessibilityIdentifier("search.query")
                    if !local && model.searchPlatform != "bilibili" {
                        Button {
                            input = false
                            showRecognition = true
                        } label: {
                            Image(systemName: "waveform").frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("听歌识曲")
                        .sheet(isPresented: $showRecognition) {
                            NativeSongRecognition(model: model, palette: palette)
                        }
                    }
                    Button("搜索", action: submit).font(.subheadline.bold()).padding(10)
                        .background(palette.soft, in: RoundedRectangle(cornerRadius: 8)).accessibilityIdentifier("search.submit")
                }.padding(9).padding(.leading, 7).background(palette.panel, in: RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line) }
                if !local && model.searchPlatform != "bilibili" {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            filter("综合", "all"); filter("网易云", "netease"); filter("QQ 音乐", "qq")
                            filter("酷狗", "kugou")
                        }
                    }
                }
                if model.searchPlatform == "kugou" {
                    Text("点播时由酷狗确认能否完整播放。标有「原曲页」的歌曲仅支持跳转查看。")
                        .font(.caption).foregroundStyle(palette.muted)
                }
                if model.searchPlatform == "bilibili", !results.isEmpty {
                    Text(model.roomId == nil ? "试听只在本机播放，可单独加入待播或收藏。" : "试听只在本机播放，点歌后才会加入房间。")
                        .font(.caption).foregroundStyle(palette.muted)
                }
                if model.isSearching && !local { ProgressView("正在搜索…").frame(maxWidth: .infinity).padding(.top, 24); Spacer() }
                else if local || model.searchSubmitted {
                    let groups = recordingGroups
                    Text("\(groups.count) 条结果").font(.footnote).foregroundStyle(palette.muted)
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(groups) { group in
                                if group.tracks.count > 1 { groupedVersions(group) }
                                else { NativeSongRow(model: model, track: group.tracks[0], palette: palette, fromSearch: true) }
                            }
                        }
                    }.scrollDismissesKeyboard(.interactively)
                } else {
                    VStack(spacing: 10) {
                        Image(systemName: "magnifyingglass").font(.title2)
                        Text(model.roomId == nil ? "找一首想听的歌" : "找一首歌分享给房间").font(.subheadline)
                    }.foregroundStyle(palette.muted).frame(maxWidth: .infinity).padding(.top, 40)
                    Spacer()
                }
            }.padding(20).background(palette.canvas)
                .navigationTitle(model.roomId == nil ? "搜索歌曲" : "点歌")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
                .alert("搜索提示", isPresented: Binding(get: { model.errorMessage != nil }, set: { if !$0 { model.errorMessage = nil } })) {
                    Button("知道了", role: .cancel) { model.errorMessage = nil }
                } message: { Text(model.errorMessage ?? "") }
        }.onDisappear { model.stopPreview() }
    }

    private func groupedVersions(_ group: NativeRecordingGroup) -> some View {
        let title = group.tracks[0]
        let expanded = expandedVersions.contains(group.id)
        return VStack(spacing: 0) {
            Button {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                    if expanded { expandedVersions.remove(group.id) }
                    else { expandedVersions.insert(group.id) }
                }
            } label: {
                HStack(spacing: 10) {
                    Artwork(url: title.cover, size: 49).clipShape(.rect(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(title.title).font(.subheadline.weight(.semibold))
                        Text("\(title.artist) · \(group.tracks.count) 个版本")
                            .font(.caption).foregroundStyle(palette.muted)
                    }.lineLimit(1)
                    Spacer(minLength: 0)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.footnote).foregroundStyle(palette.muted)
                }.frame(minHeight: 67).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(expanded ? "已展开" : "已折叠")
            .accessibilityIdentifier("search.versions.\(group.id)")
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            if expanded {
                ForEach(group.tracks) { track in
                    NativeSongRow(model: model, track: track, palette: palette, fromSearch: true)
                }
            }
        }
    }

    private func submit() {
        input = false
        expandedVersions.removeAll()
        if !local { Task { await model.search() } }
    }
    private func change(_ platform: String) { model.selectSearchPlatform(platform); if !model.searchText.isEmpty { submit() } }
    private func filter(_ name: String, _ id: String) -> some View {
        Button(name) { change(id) }.buttonStyle(.plain).font(.subheadline.weight(.medium))
            .padding(.horizontal, 10).frame(minHeight: 44)
            .background(model.searchPlatform == id ? palette.tint : palette.canvas, in: Capsule())
            .overlay { Capsule().strokeBorder(palette.line) }
            .accessibilityIdentifier("search.platform." + id)
    }
}

private struct NativeSongRow: View {
    @ObservedObject var model: NativeAppModel
    let track: MusicTrack
    let palette: NativeTheme
    let fromSearch: Bool
    @State private var savingTrack = false
    private var queued: Bool { model.isQueued(track) }
    private var inRoom: Bool { model.roomId != nil }

    var body: some View {
        if let page = track.catalogPage, !model.canRequestInRoom(track), track.catalogOnly || (fromSearch && model.searchPlatform != "local" && !track.catalogPlayable) {
            Link(destination: page) {
                HStack(spacing: 11) {
                    Artwork(url: track.cover, size: 49).clipShape(.rect(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(track.title).font(.subheadline.weight(.semibold)).foregroundStyle(palette.ink)
                        Text("\(track.artist) · \(track.platformLabel)").font(.caption).foregroundStyle(palette.muted)
                        if !track.album.isEmpty, track.album != track.title {
                            Text(track.album).font(.caption2).foregroundStyle(palette.muted)
                        }
                    }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    Label("原曲页", systemImage: "arrow.up.right.square").font(.footnote).fixedSize()
                }.frame(minHeight: 67).contentShape(Rectangle())
            }.foregroundStyle(palette.accent)
                .accessibilityIdentifier("search.source." + track.id)
                .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
        } else { playableRow }
    }

    private var playableRow: some View {
        HStack(spacing: 9) {
            Button { Task { await model.play(track) } } label: {
                HStack(spacing: 11) {
                    Artwork(url: track.cover, size: 49).clipShape(.rect(cornerRadius: 8)).overlay(alignment: .bottomTrailing) {
                        if !fromSearch { Image(systemName: model.current?.id == track.id ? "waveform" : "play.fill").font(.system(size: 8, weight: .bold)).frame(width: 19, height: 19).background(palette.panel, in: Circle()).padding(2) }
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(track.title).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                        HStack(spacing: 6) {
                            Text(track.artist).font(.caption).foregroundStyle(palette.muted).lineLimit(1)
                            Text(fromSearch && track.kugouOnDemand ? "酷狗点播" : track.platformLabel)
                                .font(.system(size: 10, weight: .semibold)).foregroundStyle(Color(hex: track.platformColor)).fixedSize()
                            if track.vip, fromSearch { Text("VIP").font(.system(size: 9, weight: .bold)).padding(.horizontal, 4).padding(.vertical, 2).foregroundStyle(Color(hex: track.platformColor)).background(Color(hex: track.platformColor).opacity(0.13), in: RoundedRectangle(cornerRadius: 4)) }
                        }
                        if !fromSearch, let reason = track.recommendationReason {
                            Text(reason).font(.caption2).foregroundStyle(palette.muted).lineLimit(2)
                        }
                        if fromSearch, model.searchPlatform == "bilibili", let quality = model.searchQualities[track.id] {
                            Text(quality).font(.caption2).foregroundStyle(palette.muted).lineLimit(1)
                        } else if fromSearch, !track.album.isEmpty, track.album != track.title {
                            Text(track.album).font(.caption2).foregroundStyle(palette.muted).lineLimit(1)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)
            .disabled(inRoom && queued)
            .accessibilityIdentifier((fromSearch ? "search.play." : "home.play.") + track.id)
            if fromSearch && track.platform == "bilibili" {
                NativeBilibiliPreviewButton(model: model, track: track)
            }
            Button {
                Task { await model.add(track) }
            } label: {
                Image(systemName: queued ? "checkmark" : "plus").font(.system(size: 16, weight: .medium))
                    .frame(width: 40, height: 44)
            }.buttonStyle(.plain).disabled(queued)
                .foregroundStyle(queued ? palette.muted : palette.accent)
                .accessibilityLabel(inRoom ? (model.usesRandomRoomPool ? (queued ? "已在点歌池" : "加入点歌池") : (queued ? "已在房间" : "点这首")) : (queued ? "已在待播" : "加入待播"))
            if !inRoom || (fromSearch && track.platform == "bilibili") {
                Menu {
                    if !inRoom {
                        Button { Task { await model.playNext(track) } } label: { Label("下一首播放", systemImage: "text.insert") }
                            .disabled(model.current?.id == track.id)
                        Button { savingTrack = true } label: { Label("存入歌单", systemImage: "text.badge.plus") }
                    }
                    Button {
                        Task { do { try await model.requestFavorite(track) } catch { model.errorMessage = error.localizedDescription } }
                    } label: {
                        Label(model.favorites.contains { $0.id == track.id } ? "从我喜欢移除" : "加入我喜欢", systemImage: "heart")
                    }
                } label: { Image(systemName: "ellipsis").frame(width: 34, height: 44) }
                    .accessibilityLabel("更多歌曲操作")
            }
        }.frame(minHeight: 67)
         .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
         .sheet(isPresented: $savingTrack) { NativeSaveTrackView(model: model, track: track) }
    }
}
