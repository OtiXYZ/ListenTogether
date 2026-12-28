import AppKit

struct Frame: Decodable {
    let text, translation, color: String
    let size, highlight: Int
    let pinned, locked, pass: Bool

    var accent: NSColor {
        let rgb = Int(color.dropFirst(), radix: 16) ?? 0x99edff
        return NSColor(srgbRed: CGFloat(rgb >> 16 & 255) / 255,
                       green: CGFloat(rgb >> 8 & 255) / 255,
                       blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }

    func caption() -> NSAttributedString {
        let font = CGFloat(max(18, min(52, size)))
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        style.lineBreakMode = .byCharWrapping
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black
        shadow.shadowBlurRadius = 4
        shadow.shadowOffset = NSSize(width: 0, height: -1)
        let line = NSMutableAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: font, weight: .semibold),
            .shadow: shadow, .paragraphStyle: style, .foregroundColor: NSColor.white,
            .strokeColor: NSColor.black.withAlphaComponent(0.8), .strokeWidth: -2
        ])
        // Browser indices and NSRange both use UTF-16.
        line.addAttribute(.foregroundColor, value: accent,
                          range: NSRange(location: 0, length: min(line.length, max(0, highlight))))
        if !translation.isEmpty {
            line.append(NSAttributedString(string: "\n" + translation, attributes: [
                .font: NSFont.systemFont(ofSize: font * 0.68, weight: .medium),
                .shadow: shadow, .paragraphStyle: style, .foregroundColor: NSColor.white,
                .strokeColor: NSColor.black.withAlphaComponent(0.8), .strokeWidth: -2
            ]))
        }
        return line
    }
}

final class CaptionPanel: NSPanel {
    let label = NSTextField(wrappingLabelWithString: "")
    let controls = NSStackView()
    let lock = NSButton()
    var current: Frame?

    init() {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 820, height: 156),
                   styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        label.isSelectable = false
        label.isEditable = false
        label.isBordered = false
        label.drawsBackground = false
        contentView?.addSubview(label)
        controls.orientation = .horizontal
        controls.spacing = 8
        let handle = NSTextField(labelWithString: "同频 · 拖动移动")
        handle.textColor = .white
        controls.addArrangedSubview(handle)
        lock.target = self
        lock.action = #selector(toggleLock)
        controls.addArrangedSubview(lock)
        controls.addArrangedSubview(NSButton(title: "关闭", target: self, action: #selector(shut)))
        controls.wantsLayer = true
        controls.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.65).cgColor
        controls.layer?.cornerRadius = 12
        controls.edgeInsets = NSEdgeInsets(top: 3, left: 12, bottom: 3, right: 6)
        contentView?.addSubview(controls)
        reposition()
        NotificationCenter.default.addObserver(self, selector: #selector(reposition),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    @objc func reposition() {
        guard let screen = NSScreen.main else { return }
        let rect = screen.visibleFrame
        let width = min(900, rect.width - 32)
        let saved = NSPointFromString(UserDefaults.standard.string(forKey: "captionOrigin") ?? "")
        let area = NSScreen.screens.first { $0.visibleFrame.contains(saved) }?.visibleFrame ?? rect
        let x = saved == .zero ? rect.midX - width / 2 : saved.x
        let y = saved == .zero ? rect.minY + 40 : saved.y
        setFrame(NSRect(x: max(area.minX, min(x, area.maxX - width)),
                        y: max(area.minY, min(y, area.maxY - frame.height)),
                        width: width, height: frame.height), display: true)
    }

    func render(_ state: Frame) {
        let changed = current == nil || current?.locked != state.locked || current?.pass != state.pass
        current = state
        level = state.pinned ? .floating : .normal
        ignoresMouseEvents = state.pass
        isMovable = !state.locked
        isMovableByWindowBackground = !state.locked
        controls.isHidden = state.pass
        lock.title = state.locked ? "解锁" : "锁定"
        controls.frame.size = controls.fittingSize
        label.attributedStringValue = state.caption()
        let height = min(380, ceil(label.sizeThatFits(NSSize(width: frame.width - 32, height: 1000)).height) + 8)
        let panelHeight = max(132, height + 50)
        if panelHeight != frame.height {
            var next = frame
            next.size.height = panelHeight
            if let area = screen?.visibleFrame { next.origin.y = max(area.minY, min(next.minY, area.maxY - panelHeight)) }
            setFrame(next, display: true)
        }
        controls.setFrameOrigin(NSPoint(x: (frame.width - controls.frame.width) / 2, y: frame.height - 38))
        label.frame = NSRect(x: 16, y: (frame.height - 40 - height) / 2, width: frame.width - 32, height: height)
        if changed { orderFrontRegardless() }
    }

    @objc func toggleLock() {
        guard let state = current else { return }
        print(state.locked ? "unlock" : "lock")
        fflush(stdout)
    }

    @objc func shut() {
        orderOut(nil)
        NSApp.terminate(nil)
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown && isMovable,
           let view = contentView?.hitTest(event.locationInWindow), !(view is NSButton) {
            performDrag(with: event)
            UserDefaults.standard.set(NSStringFromPoint(frame.origin), forKey: "captionOrigin")
            return
        }
        super.sendEvent(event)
    }
}

// stdin is a private inherited pipe. EOF also covers abrupt server exit.
func receive(_ apply: (Frame) -> Void) {
    while let line = readLine() {
        guard line.utf8.count <= 16384,
              let state = try? JSONDecoder().decode(Frame.self, from: Data(line.utf8)) else { break }
        apply(state)
    }
}

if CommandLine.arguments.contains("--check") {
    receive { frame in
        print(frame.text.utf16.count, frame.highlight, frame.translation.utf16.count, frame.locked, frame.pass)
        fflush(stdout)
    }
} else {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let panel = CaptionPanel()
    DispatchQueue.global().async {
        receive { frame in DispatchQueue.main.async { panel.render(frame) } }
        DispatchQueue.main.async { panel.shut() }
    }
    app.run()
}
