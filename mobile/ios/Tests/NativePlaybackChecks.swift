// From mobile/ios, run the production rules on macOS without loading UIKit or any media.
// { sed -n '/^enum NativePlaybackChecks {$/,/^}$/p' Tongpin/NativeAppView.swift; cat Tests/NativePlaybackChecks.swift; } | xcrun swift -
import Foundation

let recording = "kugou:" + String(repeating: "A", count: 32)
let path = ".kugou.com/209912312359/" + String(repeating: "a", count: 32)
    + "/v3/" + String(repeating: "b", count: 32) + "/yp/full/audio."
func grant(_ host: String, _ format: String = "mp3", account: Bool = true) -> [String: Any] {
    var result: [String: Any] = [
        "source": "kugou", "trackId": recording, "kind": "full", "url": "https://" + host + path + format,
        "quality": ["format": format, "lossless": format == "flac"] as [String: Any],
    ]
    if account { result["accountSource"] = true }
    return result
}
func accepted(_ result: [String: Any]) -> Bool {
    let data = try! JSONSerialization.data(withJSONObject: result)
    let parsed = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    return NativePlaybackChecks.kugouURL(parsed, trackId: recording) != nil
}
for host in ["sharefs", "sharefs.tx", "fsandroid", "fsmobile.tx"] {
    precondition(accepted(grant(host, account: false)) == host.hasPrefix("sharefs"))
    precondition(accepted(grant(host)))
    precondition(accepted(grant(host, "flac")))
    precondition(!accepted(grant(host, "flac", account: false)))
}
let mobile = grant("fsandroid", "flac")
let link = mobile["url"] as! String
let invalid: [[String: Any]] = [
    ["trackId": "kugou:" + String(repeating: "B", count: 32)], ["source": "catalog-media"],
    ["kind": "preview"], ["preview": true], ["mediaPath": NSNull()], ["secureUrl": link],
    ["accountSource": 1], ["accountSource": "true"], ["accountSource": false],
    ["quality": ["format": "mp3", "lossless": true]], ["quality": ["format": "flac", "lossless": 1]],
    ["url": link + "?x=1"], ["url": link + "#fragment"],
    ["url": link.replacingOccurrences(of: "/full/", with: "/preview/")],
    ["url": link.replacingOccurrences(of: "https:", with: "http:")],
    ["url": link.replacingOccurrences(of: ".com/", with: ".com:443/")],
]
for fields in invalid {
    precondition(!accepted(mobile.merging(fields) { _, new in new }))
}
for host in ["evil", "fsandroid.evil", "user@fsandroid", "fsmobile"] {
    precondition(!accepted(grant(host)))
}
var shared = grant("fsmobile.tx")
shared["shared"] = true
precondition(accepted(shared))
var unboundShared = grant("fsmobile.tx", account: false)
unboundShared["shared"] = true
precondition(!accepted(unboundShared))
var roomDirect = grant("sharefs", account: false)
roomDirect["roomDirect"] = true
roomDirect["playbackVersion"] = 7
precondition(accepted(roomDirect))
var invalidShared = mobile
invalidShared["shared"] = 1
precondition(!accepted(invalidShared))
var invalidDirect = mobile
invalidDirect["roomDirect"] = "true"
precondition(!accepted(invalidDirect))
var invalidVersion = mobile
invalidVersion["playbackVersion"] = true
precondition(!accepted(invalidVersion))

for seconds in [177.0, 180, 183] {
    precondition(NativePlaybackChecks.matchesDuration(seconds, expected: 180))
}
for seconds in [0.0, -1, .nan, .infinity, 30, 176.9, 183.1] {
    precondition(!NativePlaybackChecks.matchesDuration(seconds, expected: 180))
}
var readings = [Double.nan, 0.0, 180]
let settled = try await NativePlaybackChecks.waitForDuration(expected: 180, deadline: nil) { readings.removeFirst() }
precondition(settled && readings.isEmpty)
let timeout = try await NativePlaybackChecks.waitForDuration(expected: 180, deadline: .now) { 0 }
precondition(!timeout)
let wrong = try await NativePlaybackChecks.waitForDuration(expected: 180, deadline: nil) { 30 }
precondition(!wrong)
var current = true
let replaced = try await NativePlaybackChecks.waitForDuration(expected: 180, deadline: nil) {
    defer { current = false }
    return current ? 0 : nil
}
precondition(!replaced)
let cancelled = Task { @MainActor in
    try await NativePlaybackChecks.waitForDuration(expected: 180, deadline: nil) { 0 }
}
cancelled.cancel()
do { _ = try await cancelled.value; preconditionFailure("cancelled load survived") }
catch is CancellationError {}
print("Kugou identity, host and format rules, duration tolerance, delayed metadata, timeout and cancellation passed.")
