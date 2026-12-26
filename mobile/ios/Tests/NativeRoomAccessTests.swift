// From mobile/ios, run swiftc Tongpin/NativeRoomAccess.swift Tests/NativeRoomAccessTests.swift -o /tmp/room-access && /tmp/room-access
import Foundation

@main
struct NativeRoomAccessTests {
    static func main() {
        let id = "ad0c1111-2222-3333-4444-555555555555"
        let root = "https://music.otisuki.xyz/join.html"
        let name = "听://歌 & 晚风 + #1"
        let row: [String: Any] = ["id": id, "name": name, "requiresCode": false, "onlineCount": 0]
        let open = NativeLobbyRoom(row)
        precondition(open?.requiresCode == false && open?.onlineCount == 0)
        precondition(NativeLobbyRoom(row.filter { $0.key != "requiresCode" }) == nil)
        precondition(NativeLobbyRoom(row.merging(["id": "bad"]) { _, new in new }) == nil)

        for code in ["", "同频#&+，约听", "%23literal%2B", "晚://风"] {
            let text = nativeRoomInviteText(roomId: id, name: name, code: code)
            let link = String(text.split(separator: "\n")[1])
            precondition(link.hasPrefix(root + "#"))
            precondition(link.contains("code=") != code.isEmpty)
            precondition(text.contains("房间口令") != code.isEmpty)
            for value in [text, link] {
                let result = NativeRoomJoin.parse(value)
                precondition(result?.body["expectedRoomId"] as? String == id)
                precondition(result?.body["code"] as? String == code)
            }
        }

        let legacy = NativeRoomJoin.parse("https://otisuki.xyz/music/join.html?code=Ab%2BC&room=" + id)
        precondition(legacy?.expectedRoomId == id && legacy?.code == "Ab+C")
        precondition(NativeRoomJoin.parse("  晚风123 ")?.code == "晚风123")
        precondition(NativeRoomJoin.parse("晚://风")?.code == "晚://风")
        precondition(NativeRoomJoin.parse("晚风123")?.body["expectedRoomId"] == nil)
        precondition(NativeRoomJoin.parse(root + "#code=abcd")?.code == "abcd")
        for text in ["", "abc", "two words", String(repeating: "字", count: 65),
                     root, root + "#code=", root + "#room=bad", root + "#room=" + id + "&code=",
                     root + "#code=abcd\n" + root + "#code=efgh",
                     root + "#code=abcd&room=bad", root + "#code=abcd&code=efgh", root + "#code=with+space",
                     "https://music.otisuki.xyz.invalid/join.html#code=abcd", "https://otisuki.xyz/join.html#code=abcd",
                     "https://music.otisuki.xyz@invalid.com/join.html#code=abcd", "http://music.otisuki.xyz/join.html#code=abcd"] {
            precondition(NativeRoomJoin.parse(text) == nil, "Accepted invalid input: " + text)
        }
        print("Native lobby rows, open and protected invites, manual codes and malformed inputs passed.")
    }
}
