import AVFoundation
import SwiftUI

// The tap owns only eight seconds of mono samples. Never create an audio file.
private final class RecognitionInput: @unchecked Sendable {
    private let lock = NSLock()
    private let buffer: AVAudioPCMBuffer

    init?(rate: Double) {
        guard rate >= 8000, rate <= 192000,
              let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(rate * 8))
        else { return nil }
        self.buffer = buffer
    }

    func append(_ frames: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard let destination = buffer.floatChannelData?[0], let source = frames.floatChannelData?[0] else { return }
        let length = min(buffer.frameCapacity - buffer.frameLength, frames.frameLength)
        destination.advanced(by: Int(buffer.frameLength)).update(from: source, count: Int(length))
        buffer.frameLength += length
    }

    func wave(seconds: Int) throws -> Data {
        let targetFrames = seconds * 16000
        let byteCount = targetFrames * 2
        lock.lock()
        defer { lock.unlock() }
        guard buffer.frameLength >= AVAudioFrameCount(buffer.format.sampleRate * (Double(seconds) - 0.5)),
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: buffer.format, to: format),
              let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(targetFrames))
        else { throw URLError(.cannotDecodeContentData) }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { [buffer] _, state in
            if supplied { state.pointee = .endOfStream; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        guard status != .error, let samples = output.int16ChannelData?[0], output.frameLength > 0 else {
            throw URLError(.cannotDecodeContentData)
        }
        var wave = Data("RIFF".utf8)
        func write(_ value: UInt32) {
            var number = value.littleEndian
            withUnsafeBytes(of: &number) { wave.append(contentsOf: $0) }
        }
        write(UInt32(byteCount + 36))
        wave.append(contentsOf: "WAVEfmt ".utf8)
        write(16)
        write(1 | (1 << 16))
        write(16000)
        write(32000)
        write(2 | (16 << 16))
        wave.append(contentsOf: "data".utf8)
        write(UInt32(byteCount))
        let pcm = Data(bytes: samples, count: Int(output.frameLength) * 2)
        wave.append(pcm)
        wave.append(Data(count: byteCount - pcm.count))
        return wave
    }
}

@MainActor
private final class RecognitionSession: ObservableObject {
    enum Phase { case checking, ready, permission, recording, sending, retry, disabled, matched }
    @Published var phase: Phase = .checking
    @Published var title = "正在检查识曲服务…"
    @Published var detail = ""
    private var consent = ""
    private var engine: AVAudioEngine?
    private var task: Task<Void, Never>?
    private var generation = 0
    private var account: String?

    func cancel() {
        generation += 1
        task?.cancel()
        task = nil
        releaseMicrophone()
    }

    private func releaseMicrophone() {
        guard let engine else { return }
        self.engine = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try? AVAudioSession.sharedInstance().setCategory(.playback)
    }

    private func show(_ next: Phase, _ message: String, _ note: String = "") {
        phase = next
        title = message
        detail = note
    }

    func prepare(_ model: NativeAppModel) {
        cancel()
        account = model.username
        let version = generation
        show(.checking, "正在检查识曲服务…")
        task = Task {
            do {
                let config = try await model.request("/api/song-recognition", timeout: 6)
                guard version == generation else { return }
                guard config["enabled"] as? Bool == true, let binding = config["consent"] as? String else {
                    show(.disabled, "本站尚未配置听歌识曲", "请返回搜索，用歌名或歌手查找。")
                    return
                }
                consent = binding
                show(.ready, "识别成功后自动停止", "开始后，麦克风会采集最多 8 秒环境声音，可能包含人声。同频会自动将前 4 秒发送给 AudD 识曲，未命中时再用完整 8 秒试一次。同频不保存录音。请避开私人对话。")
            } catch {
                if version == generation { show(.retry, "无法检查识曲服务", "请检查网络和登录状态。") }
            }
        }
    }

    func record(_ model: NativeAppModel) {
        guard phase == .ready else { return }
        let version = generation
        show(.permission, "正在申请麦克风权限…")
        task = Task {
            let granted = await AVAudioApplication.requestRecordPermission()
            guard version == generation else { return }
            guard granted else {
                show(.retry, "麦克风权限被拒绝", "请在系统设置中允许同频使用麦克风。")
                return
            }
            guard UIApplication.shared.applicationState == .active else {
                show(.retry, "录音已取消")
                return
            }
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.playAndRecord, options: [.defaultToSpeaker, .mixWithOthers])
                try session.setActive(true)
                let recorder = AVAudioEngine()
                let node = recorder.inputNode
                let format = node.outputFormat(forBus: 0)
                guard format.channelCount > 0, format.commonFormat == .pcmFormatFloat32,
                      !format.isInterleaved, let input = RecognitionInput(rate: format.sampleRate)
                else { throw URLError(.cannotDecodeContentData) }
                node.installTap(onBus: 0, bufferSize: 2048, format: format) { block, _ in input.append(block) }
                engine = recorder
                try recorder.start()
                show(.recording, "正在听…", "靠近音源，识别成功就会停下。")
                let deadline = ContinuousClock.now + .seconds(8)
                let cutoff = Task {
                    try await Task.sleep(until: deadline, clock: .continuous)
                    if version == generation { releaseMicrophone() }
                }
                defer { cutoff.cancel() }
                try await Task.sleep(for: .seconds(4))
                guard version == generation, account == model.username else { return }
                show(.recording, "正在识别…", "正在听后续片段，匹配成功即停止。")
                let first = try input.wave(seconds: 4)
                if try await identify(first, model, version) { return }
                if ContinuousClock.now < deadline {
                    try await Task.sleep(until: deadline, clock: .continuous)
                }
                guard version == generation, account == model.username else { return }
                releaseMicrophone()
                show(.sending, "正在识别…", "麦克风已关闭，正在核对完整片段。")
                let complete = try input.wave(seconds: 8)
                if try await !identify(complete, model, version) {
                    show(.retry, "没有匹配到歌曲", "靠近音源，再试一次。")
                }
            } catch {
                guard version == generation else { return }
                releaseMicrophone()
                try? session.setCategory(.playback)
                show(.retry, "识别失败", error.localizedDescription)
            }
        }
    }

    // True ends the session, including when a stale request returns after cancellation.
    private func identify(_ data: Data, _ model: NativeAppModel, _ version: Int) async throws -> Bool {
        guard version == generation, account == model.username else { return true }
        let response = try await model.request("/api/song-recognition", method: "POST", timeout: 18,
                                               recognition: (clip: data, consent: consent))
        guard version == generation, account == model.username else { return true }
        guard let result = response["match"] as? [String: Any], let name = result["title"] as? String else { return false }
        releaseMicrophone()
        show(.matched, name, result["artist"] as? String ?? "")
        return true
    }
}

struct NativeSongRecognition: View {
    @ObservedObject var model: NativeAppModel
    let palette: NativeTheme
    @StateObject private var session = RecognitionSession()
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    Image(systemName: "waveform.circle.fill").font(.system(size: 74)).foregroundStyle(palette.accent)
                    Text(session.title).font(.title2.bold())
                    if [.checking, .permission, .recording, .sending].contains(session.phase) { ProgressView() }
                    Text(session.detail).multilineTextAlignment(.center).foregroundStyle(palette.muted)
                    switch session.phase {
                    case .ready: Button("同意并开始识别") { session.record(model) }
                    case .retry: Button("重试") { session.prepare(model) }
                    case .matched:
                        Button("搜索版本") {
                            let term = [session.title, session.detail].joined(separator: " ").prefix(80)
                            model.selectSearchPlatform("all")
                            model.searchText = String(term)
                            dismiss()
                            Task { await model.search() }
                        }
                    default: EmptyView()
                    }
                }
                .buttonStyle(.borderedProminent).controlSize(.large).tint(palette.accent)
                .frame(maxWidth: .infinity).padding(24)
            }
            .background(palette.canvas).foregroundStyle(palette.ink)
            .navigationTitle("听歌识曲").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { session.cancel(); dismiss() } }
            }
        }
        .onAppear { session.prepare(model) }
        .onDisappear { session.cancel() }
        .onChange(of: phase) { _, value in
            if value == .background || (value == .inactive && session.phase == .recording) {
                session.cancel()
                dismiss()
            }
        }
        .onChange(of: model.username) { _, _ in session.cancel(); dismiss() }
        .presentationDetents([.medium, .large])
    }
}
