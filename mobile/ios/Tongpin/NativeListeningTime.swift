import Foundation

@MainActor
final class NativeListeningTime {
    typealias Request = (_ method: String, _ body: [String: Any]?) async throws -> [String: Any]
    private let request: Request
    private let defaults: UserDefaults
    private let clock: () -> Double
    private let onChange: () -> Void
    private var username: String?
    private var legacySeconds = 0.0
    private var serverSeconds: Double?
    private var imported = false
    private var intervals: [[Double]] = []
    private var generation = 0
    private var syncTask: Task<Void, Never>?
    private var nextSync = 0.0
    private var savedAt = 0.0
    private var timeOffset = 0.0

    init(defaults: UserDefaults = .standard, clock: @escaping () -> Double = { Date().timeIntervalSince1970 * 1000 },
         request: @escaping Request, onChange: @escaping () -> Void) {
        self.defaults = defaults; self.clock = clock; self.request = request; self.onChange = onChange
    }

    var totalSeconds: Double {
        guard username != nil else { return 0 }
        return (serverSeconds ?? legacySeconds) + intervals.reduce(0) { $0 + ($1[1] - $1[0]) / 1000 }
    }

    private func key(_ username: String) -> String { "tongpin.accountListening.v2.\(username)" }
    private func merged(_ rows: [[Double]]) -> [[Double]] {
        var result: [[Double]] = []
        for row in rows.sorted(by: { $0[0] < $1[0] }) {
            if let last = result.last, row[0] <= last[1] {
                result[result.count - 1][1] = max(last[1], row[1])
            } else { result.append(row) }
        }
        return result
    }

    func setUser(_ name: String?, legacy: Double = 0) {
        if name == username { return }
        persist()
        generation += 1
        syncTask?.cancel(); syncTask = nil
        username = name
        intervals = []; imported = false; serverSeconds = nil
        legacySeconds = legacy.isFinite ? max(0, legacy) : 0
        nextSync = 0
        guard let name else { return }
        if let data = defaults.data(forKey: key(name)),
           let cached = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let baseline = cached["legacySeconds"] as? Double, baseline.isFinite, baseline >= 0 {
            legacySeconds = baseline
            if let value = cached["serverSeconds"] as? Double, value.isFinite, value >= 0 { serverSeconds = value }
            imported = cached["imported"] as? Bool == true
            intervals = merged((cached["intervals"] as? [[Double]] ?? []).filter {
                $0.count == 2 && $0.allSatisfy(\.isFinite) && $0[1] > $0[0]
            })
        }
        persist()
    }

    func updateClock(_ serverTime: Double) {
        if serverTime.isFinite { timeOffset = serverTime - clock() }
    }

    func record(_ seconds: Double) {
        guard username != nil, seconds.isFinite, seconds > 0, seconds <= 2 else { return }
        let end = (clock() + timeOffset).rounded()
        intervals = merged(intervals + [[end - (seconds * 1000).rounded(), end]])
        if clock() - savedAt >= 5000 { persist() }
        tick()
    }

    func persist() {
        guard let username else { return }
        var value: [String: Any] = ["legacySeconds": legacySeconds, "imported": imported, "intervals": intervals]
        if let serverSeconds { value["serverSeconds"] = serverSeconds }
        if let data = try? JSONSerialization.data(withJSONObject: value) { defaults.set(data, forKey: key(username)) }
        savedAt = clock()
    }

    func tick(force: Bool = false) {
        guard let username, syncTask == nil, force || clock() >= nextSync else { return }
        let current = generation
        nextSync = clock() + 15_000
        persist()
        var selected: [[Double]] = [], remaining = 300_000.0
        let cutoff = clock() + timeOffset - 30 * 86_400_000
        intervals = intervals.filter { $0[1] > cutoff }.map { [max($0[0], cutoff.rounded()), $0[1]] }
        for row in intervals {
            guard selected.count < 64, remaining > 0 else { break }
            let end = min(row[1], row[0] + remaining)
            selected.append([row[0], end]); remaining -= end - row[0]
        }
        let write = !selected.isEmpty || !imported
        let body: [String: Any]? = write ? ["username": username, "legacySeconds": legacySeconds, "intervals": selected] : nil
        let sent = selected
        syncTask = Task { [weak self] in
            guard let self else { return }
            defer { if self.generation == current { self.syncTask = nil } }
            do {
                let result = try await self.request(write ? "POST" : "GET", body)
                guard self.generation == current, self.username == username, !Task.isCancelled,
                      result["username"] as? String == username,
                      let value = result["totalSeconds"] as? Double, value.isFinite, value >= 0 else { return }
                for acknowledged in sent {
                    self.intervals = self.intervals.flatMap { row -> [[Double]] in
                        if row[1] <= acknowledged[0] || row[0] >= acknowledged[1] { return [row] }
                        var parts: [[Double]] = []
                        if row[0] < acknowledged[0] { parts.append([row[0], acknowledged[0]]) }
                        if row[1] > acknowledged[1] { parts.append([acknowledged[1], row[1]]) }
                        return parts
                    }
                }
                self.serverSeconds = value; self.imported = true
                if let time = result["serverTime"] as? Double { self.updateClock(time) }
                self.persist()
                if !self.intervals.isEmpty { self.nextSync = self.clock() + 500 }
                self.onChange()
            } catch {
                if self.generation == current { self.nextSync = self.clock() + 30_000 }
            }
        }
    }

    func rename(_ name: String) {
        guard let previous = username, name != previous else { return }
        persist()
        let data = defaults.data(forKey: key(previous))
        if let data { defaults.set(data, forKey: key(name)) }
        setUser(name)
        defaults.removeObject(forKey: key(previous))
    }

    func waitForSync() async { await syncTask?.value }
}
