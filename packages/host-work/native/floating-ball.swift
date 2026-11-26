// Desktop floating ball for DSH Work (macOS).
//
// A borderless, always-on-top panel with a quick-action menu: new
// session, the three live agent presets, screenshot-to-prompt, temporary hide
// and hide-until-restart. Actions are posted to the host's loopback control
// server; the web client owns navigation. Compiled on first use.

import AppKit
import Darwin

struct Handshake: Decodable {
    let port: Int
    let token: String
    let pid: Int
    let platform: String?
}

struct Preset: Decodable {
    let key: String
    let id: String
    let name: String
    /// No DSH preset row matched: start a plain default-composition session.
    let isDefault: Bool?
    let broken: String?

    enum CodingKeys: String, CodingKey {
        case key, id, name
        case isDefault = "default"
        case broken
    }
}

struct PresetsResponse: Decodable {
    let presets: [Preset]
}

struct ScreenTextResponse: Decodable {
    let text: String
    let error: String?
}

let floatingDir = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/DSH Work/floating")
let handshakeURL = floatingDir.appendingPathComponent("handshake.json")
let diagnosticLogURL = floatingDir.appendingPathComponent("ball.log")

/// Best-effort trace so a menu click that produces no effect is diagnosable
/// without attaching a debugger. Never contains tokens or screen content.
func trace(_ message: String) {
    let line = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
    guard let data = line.data(using: .utf8) else { return }
    if let handle = FileHandle(forWritingAtPath: diagnosticLogURL.path) {
        handle.seekToEndOfFile()
        handle.write(data)
        handle.closeFile()
    } else {
        try? data.write(to: diagnosticLogURL)
    }
}

func loadHandshake() -> Handshake? {
    guard let data = try? Data(contentsOf: handshakeURL),
          let value = try? JSONDecoder().decode(Handshake.self, from: data)
    else { return nil }
    return value
}

/// The host writes the handshake before spawning; allow for filesystem delay.
func waitForHandshake() -> Handshake? {
    for _ in 0..<40 {
        if let value = loadHandshake() { return value }
        Thread.sleep(forTimeInterval: 0.25)
    }
    return nil
}

/// Original whale mark, drawn with vector primitives on a 512x512 design grid
/// (y grows downward; AppKit calls flip y). Emoji-shaped whale: blunt head
/// left, flat belly, upturned V flukes, fountain spout. Drawn from scratch —
/// no DSH artwork ships with or loads into the plugin, and curves stay smooth
/// at every ball size.
struct WhaleArt {
    static let body = NSColor(red: 0.373, green: 0.659, blue: 0.863, alpha: 1)
    static let belly = NSColor(red: 0.918, green: 0.957, blue: 0.984, alpha: 1)
    static let spout = NSColor(red: 0.749, green: 0.890, blue: 0.961, alpha: 1)
    static let ink = NSColor(red: 0.21, green: 0.20, blue: 0.24, alpha: 1)

    static func draw(in bounds: NSRect) {
        // Leave ~1pt for the anti-aliased window edge: a disc that exactly
        // fills its rect gets its soft edge clipped into hard jaggies.
        let square = bounds.insetBy(dx: 1, dy: 1)
        let side = min(square.width, square.height)

        let disc = NSBezierPath(ovalIn: square)

        // Self-drawn soft shadow. The system window shadow on a tiny
        // borderless panel reads as a dark hard-edged ring on light desktops,
        // so the ball owns its shadow inside the panel margin instead.
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.22)
        shadow.shadowBlurRadius = 3.5
        shadow.shadowOffset = NSSize(width: 0, height: -1)
        shadow.set()
        NSColor.white.setFill()
        disc.fill()
        NSShadow().set()

        let bg = NSGradient(colors: [
            NSColor(calibratedWhite: 0.99, alpha: 1),
            NSColor(red: 0.90, green: 0.91, blue: 0.97, alpha: 1),
        ])
        bg?.draw(in: disc, angle: 90)

        // Breathing room between the whale and the disc edge: art that runs
        // into the rim (and gets flat-cut by it) reads cheap; a small even
        // margin keeps the composition as tidy as an avatar.
        let pad = side * 0.035
        let artRect = square.insetBy(dx: pad, dy: pad)
        let originX = artRect.minX
        let originY = artRect.minY
        let artSide = min(artRect.width, artRect.height)
        func pt(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
            NSPoint(x: originX + x / 512 * artSide, y: originY + (512 - y) / 512 * artSide)
        }
        func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> NSRect {
            NSRect(x: originX + x / 512 * artSide, y: originY + (512 - y - h) / 512 * artSide,
                   width: w / 512 * artSide, height: h / 512 * artSide)
        }
        func r(_ v: CGFloat) -> CGFloat { v / 512 * artSide }

        // Clip every art element to the disc: fluke strokes that cross the
        // circle would otherwise be cut by the window edge with aliased
        // pixels poking past the ball outline.
        NSGraphicsContext.current?.saveGraphicsState()
        disc.addClip()
        defer { NSGraphicsContext.current?.restoreGraphicsState() }

        // Fountain spout: a vertical jet from the blowhole plus droplets
        // fanning around its top.
        spout.setStroke()
        let jet = NSBezierPath()
        jet.move(to: pt(250, 170))
        jet.line(to: pt(240, 102))
        jet.lineWidth = r(16)
        jet.lineCapStyle = .round
        jet.stroke()
        spout.setFill()
        for (x, y, d) in [(198.0, 64.0, 40.0), (246.0, 40.0, 34.0), (290.0, 70.0, 34.0),
                          (168.0, 118.0, 26.0), (316.0, 122.0, 26.0)] {
            NSBezierPath(ovalIn: rect(x, y, d, d)).fill()
        }

        // V flukes: two thick round-capped strokes from a joint buried in the
        // tail stock — the notch forms naturally between them.
        body.setStroke()
        let joint = NSBezierPath()
        joint.move(to: pt(424, 322))
        joint.curve(to: pt(444, 152), controlPoint1: pt(426, 246), controlPoint2: pt(432, 192))
        joint.lineWidth = r(46)
        joint.lineCapStyle = .round
        joint.stroke()
        let lobe = NSBezierPath()
        lobe.move(to: pt(424, 322))
        lobe.curve(to: pt(484, 346), controlPoint1: pt(452, 320), controlPoint2: pt(472, 330))
        lobe.lineWidth = r(46)
        lobe.lineCapStyle = .round
        lobe.stroke()

        // Body: blunt snout left, huge dome, flat belly, tail stock rising
        // right into the fluke joint.
        body.setFill()
        let whale = NSBezierPath()
        whale.move(to: pt(70, 440))
        whale.curve(to: pt(80, 268), controlPoint1: pt(60, 396), controlPoint2: pt(62, 318))
        whale.curve(to: pt(262, 152), controlPoint1: pt(106, 184), controlPoint2: pt(180, 152))
        whale.curve(to: pt(396, 262), controlPoint1: pt(332, 156), controlPoint2: pt(372, 202))
        whale.curve(to: pt(434, 334), controlPoint1: pt(412, 292), controlPoint2: pt(428, 314))
        whale.curve(to: pt(336, 432), controlPoint1: pt(400, 374), controlPoint2: pt(370, 410))
        whale.line(to: pt(70, 440))
        whale.close()
        whale.fill()

        // Light belly strip along the bottom edge.
        belly.setFill()
        let strip = NSBezierPath()
        strip.move(to: pt(70, 440))
        strip.curve(to: pt(150, 408), controlPoint1: pt(100, 428), controlPoint2: pt(124, 414))
        strip.curve(to: pt(326, 414), controlPoint1: pt(210, 396), controlPoint2: pt(274, 400))
        strip.curve(to: pt(336, 432), controlPoint1: pt(332, 420), controlPoint2: pt(336, 426))
        strip.curve(to: pt(70, 440), controlPoint1: pt(244, 448), controlPoint2: pt(140, 452))
        strip.close()
        strip.fill()

        // Dark eye with white highlight.
        ink.setFill()
        NSBezierPath(ovalIn: rect(238, 356, 42, 42)).fill()
        NSColor.white.setFill()
        NSBezierPath(ovalIn: rect(248, 362, 15, 15)).fill()
    }

    /// Pre-rendered mark for menu-bar capsules and other bitmap contexts.
    static func image(size: CGFloat = 18) -> NSImage {
        let image = NSImage(size: NSSize(width: size, height: size))
        image.lockFocus()
        draw(in: NSRect(x: 0, y: 0, width: size, height: size))
        image.unlockFocus()
        return image
    }
}

final class BallView: NSView {
    weak var controller: FloatingBallController?
    private var dragOrigin: NSPoint = .zero
    private var didDrag = false
    private var hover = false

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach { removeTrackingArea($0) }
        addTrackingArea(NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeAlways],
            owner: self,
            userInfo: nil,
        ))
    }

    override func mouseEntered(with event: NSEvent) {
        hover = true
        needsDisplay = true
    }

    override func mouseExited(with event: NSEvent) {
        hover = false
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        dragOrigin = NSEvent.mouseLocation
        didDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let panel = controller?.panel else { return }
        let current = NSEvent.mouseLocation
        var frame = panel.frame
        // Whole-pixel origins keep the anti-aliased disc edge crisp; a
        // fractional origin smears the ball outline across two pixel rows.
        frame.origin.x = (frame.origin.x + current.x - dragOrigin.x).rounded()
        frame.origin.y = (frame.origin.y + current.y - dragOrigin.y).rounded()
        panel.setFrameOrigin(frame.origin)
        dragOrigin = current
        if abs(event.deltaX) + abs(event.deltaY) > 1 { didDrag = true }
    }

    override func mouseUp(with event: NSEvent) {
        if event.buttonNumber == 0 {
            // Left click is the fast path — open the conversation
            // immediately; the full menu lives under right click.
            if !didDrag { controller?.openConversation() }
            else { controller?.snapToEdge() }
        }
    }

    override func rightMouseUp(with event: NSEvent) {
        controller?.showMenu()
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        // The ball occupies the window minus the 6pt shadow margin.
        let ballRect = bounds.insetBy(dx: 6, dy: 6)
        WhaleArt.draw(in: ballRect)
        // Focus ring, hugging the disc rim: solid light gray at
        // rest, solid ink on hover. Solid colors (no alpha) keep the ring the
        // same hue over any desktop.
        let ring = hover
            ? NSColor(red: 0.184, green: 0.184, blue: 0.208, alpha: 1)
            : NSColor(red: 0.635, green: 0.655, blue: 0.690, alpha: 1)
        let ringRect = ballRect.insetBy(dx: hover ? 1.5 : 1.75, dy: hover ? 1.5 : 1.75)
        let circle = NSBezierPath(ovalIn: ringRect)
        ring.setStroke()
        circle.lineWidth = hover ? 2 : 1.5
        circle.stroke()
    }
}

final class FloatingBallController: NSObject {
    private var handshake: Handshake?
    private var presets: [Preset] = []
    private var menu: NSMenu?
    private var hiddenUntilRestart = false
    private var restoreItem: NSStatusItem?
    private(set) var panel: NSPanel?

    func start() {
        NSApp.setActivationPolicy(.accessory)
        guard let config = waitForHandshake() else {
            FileHandle.standardError.write(Data("DSH Work floating ball: no handshake from host\n".utf8))
            exit(1)
        }
        handshake = config
        fetchPresets()

        // If the host dies without a graceful dispose, leave the desktop too.
        let hostPid = config.pid
        Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { _ in
            if kill(pid_t(hostPid), 0) != 0 { NSApp.terminate(nil) }
        }

        // The 56pt window hosts a 44pt ball centered with a 6pt margin that
        // carries the self-drawn shadow; the system shadow stays off.
        let side: CGFloat = 56
        let screen = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let panel = NSPanel(
            contentRect: NSRect(
                origin: NSPoint(x: screen.maxX - side - 50, y: screen.minY + 56),
                size: NSSize(width: side, height: side),
            ),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false,
        )
        panel.level = .floating
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isMovableByWindowBackground = false

        let view = BallView(frame: NSRect(x: 0, y: 0, width: side, height: side))
        view.controller = self
        panel.contentView = view
        panel.orderFrontRegardless()
        self.panel = panel
    }

    /// Dock half the ball off the nearest screen edge so it stops blocking work.
    func snapToEdge() {
        guard let panel else { return }
        let screen = panel.screen?.visibleFrame
            ?? NSScreen.main?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let frame = panel.frame
        let threshold: CGFloat = 60
        let target: CGFloat
        if frame.midX - screen.minX < threshold {
            target = screen.minX - frame.width / 2 + 14
        } else if screen.maxX - frame.midX < threshold {
            target = screen.maxX - frame.width / 2 - 14
        } else {
            return
        }
        panel.setFrameOrigin(NSPoint(x: target, y: frame.origin.y))
    }

    private func request(_ path: String) -> URLRequest? {
        guard let config = handshake,
              let url = URL(string: "http://127.0.0.1:\(config.port)\(path)")
        else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue(config.token, forHTTPHeaderField: "X-DSH-Token")
        return request
    }

    private func fetchPresets() {
        guard let request = self.request("/presets") else { return }
        let task = URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
            guard let data,
                  let decoded = try? JSONDecoder().decode(PresetsResponse.self, from: data)
            else { return }
            self?.presets = decoded.presets
        }
        task.resume()
    }

    func showMenu() {
        trace("menu open")
        if hiddenUntilRestart { return }
        let menu = NSMenu()
        menu.delegate = self
        menu.addItem(item("打开对话（新会话）", #selector(newSession)))
        menu.addItem(item("打开 DSH 主窗口", #selector(focusMainWindow)))
        if !presets.isEmpty {
            menu.addItem(NSMenuItem.separator())
            for preset in presets {
                let entry = NSMenuItem(
                    title: preset.broken == nil
                        ? "新建\(preset.name)对话"
                        : "新建\(preset.name)对话（不可用）",
                    action: preset.broken == nil ? #selector(selectPreset(_:)) : nil,
                    keyEquivalent: "",
                )
                entry.target = self
                if preset.broken == nil {
                    entry.representedObject = preset
                } else {
                    // Disabled items keep the roster honest: the user sees the
                    // mode exists but cannot click into a dead end.
                    let reason = preset.broken ?? ""
                    entry.toolTip = reason.count > 120 ? String(reason.prefix(120)) + "…" : reason
                }
                menu.addItem(entry)
            }
        }
        menu.addItem(NSMenuItem.separator())
        menu.addItem(item("截图提问", #selector(screenshotPrompt)))
        menu.addItem(item("临时隐藏", #selector(hideTemporarily)))
        menu.addItem(item("隐藏直到重启", #selector(hideUntilRestart)))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(item("退出悬浮球", #selector(quit)))
        self.menu = menu

        guard let view = panel?.contentView else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: view.bounds.height + 6), in: view)
    }

    /// Bring DSH to the front. `dsh://open` is handled by the desktop shell's
    /// `focusPrimaryWindow()` (restore + show + focus), and LaunchServices
    /// activating the app covers the cold-start case too.
    private func focusDsh() {
        trace("focus dsh")
        guard let url = URL(string: "dsh://open") else { return }
        NSWorkspace.shared.open(url)
    }

    /// The fast path: open a new conversation and surface DSH in one gesture.
    func openConversation() {
        postCommand(agentPreset: nil, prompt: nil)
        focusDsh()
    }

    private func item(_ title: String, _ action: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        return item
    }

    @objc private func newSession() { openConversation() }

    @objc private func focusMainWindow() { focusDsh() }

    @objc private func selectPreset(_ sender: NSMenuItem) {
        guard let preset = sender.representedObject as? Preset else { return }
        // A `default` preset means DSH owns no such preset row: omit the id so
        // the web client creates a default-composition session instead of
        // failing an unknown agent-preset lookup.
        let presetId = preset.isDefault == true ? nil : preset.id
        postCommand(agentPreset: presetId, prompt: nil, mode: preset.key)
        focusDsh()
    }

    /// Interactive screenshot: the crosshair appears, the user
    /// selects a region (Esc cancels), and the captured image is queued so the
    /// web client stages it as a real attachment in the new session's draft.
    @objc private func screenshotPrompt() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let tmp = FileManager.default.temporaryDirectory
                .appendingPathComponent("dsh-ball-capture-\(UUID().uuidString).png")
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            // -i interactive region/window selection, -x silent.
            proc.arguments = ["-i", "-x", tmp.path]
            do {
                try proc.run()
            } catch {
                trace("screencapture spawn failed: \(error.localizedDescription)")
                return
            }
            proc.waitUntilExit()
            guard proc.terminationStatus == 0, FileManager.default.fileExists(atPath: tmp.path) else {
                trace("screencapture cancelled or empty")
                return
            }
            defer { try? FileManager.default.removeItem(at: tmp) }
            guard let data = try? Data(contentsOf: tmp), data.count > 0 else {
                trace("screencapture read failed")
                return
            }
            trace("screencaptured \(data.count) bytes")
            self.postCommand(
                agentPreset: nil,
                prompt: nil,
                imageName: "screenshot-\(Int(Date().timeIntervalSince1970)).png",
                imageMime: "image/png",
                imageBase64: data.base64EncodedString(),
            )
            self.focusDsh()
        }
    }

    @objc private func hideTemporarily() {
        panel?.orderOut(nil)
        // A small menu-bar capsule is the restore affordance while hidden.
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = WhaleArt.image(size: 18)
        item.button?.toolTip = "恢复 DSH 悬浮球"
        let restoreMenu = NSMenu()
        let restore = NSMenuItem(
            title: "显示悬浮球",
            action: #selector(restoreFromTemporaryHide),
            keyEquivalent: "",
        )
        restore.target = self
        restoreMenu.addItem(restore)
        item.menu = restoreMenu
        restoreItem = item
    }

    @objc private func restoreFromTemporaryHide() {
        if let item = restoreItem {
            NSStatusBar.system.removeStatusItem(item)
            restoreItem = nil
        }
        panel?.orderFrontRegardless()
    }

    @objc private func hideUntilRestart() {
        hiddenUntilRestart = true
        panel?.orderOut(nil)
    }

    @objc private func quit() { NSApp.terminate(nil) }

    private func postCommand(
        agentPreset: String?,
        prompt: String?,
        imageName: String? = nil,
        imageMime: String? = nil,
        imageBase64: String? = nil,
        mode: String? = nil,
    ) {
        trace("command preset=\(agentPreset ?? "default") mode=\(mode ?? "-") prompt=\(prompt == nil ? "no" : "yes") image=\(imageBase64 == nil ? "no" : "yes")")
        guard var request = self.request("/command") else {
            trace("command dropped: no handshake")
            return
        }
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: String] = [:]
        if let mode { body["mode"] = mode }
        if let preset = agentPreset { body["agentPreset"] = preset }
        if let prompt { body["prompt"] = String(prompt.prefix(20_000)) }
        if let imageName { body["imageName"] = imageName }
        if let imageMime { body["imageMime"] = imageMime }
        if let imageBase64 { body["imageBase64"] = imageBase64 }
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        let task = URLSession.shared.dataTask(with: request) { _, response, error in
            if let error {
                trace("command failed: \(error.localizedDescription)")
            } else if let http = response as? HTTPURLResponse {
                trace("command http \(http.statusCode)")
            }
        }
        task.resume()
    }
}

extension FloatingBallController: NSMenuDelegate {
    func menuDidClose(_ menu: NSMenu) { self.menu = nil }
}

// A plain swiftc executable has no NSApp until the shared application is
// created; touching NSApp before this line traps with SIGTRAP.
let app = NSApplication.shared
let controller = FloatingBallController()
controller.start()
app.run()
