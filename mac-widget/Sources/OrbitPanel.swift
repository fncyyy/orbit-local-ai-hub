import WidgetKit
import AppKit
import SwiftUI

@MainActor final class OrbitStore: ObservableObject {
    @Published var dashboard: Dashboard?
    @Published var prompt: PromptMeasurement?
    @Published var connected = false
    @Published var busy = false
    @Published var message: String?
    @Published var appearance = WidgetAppearance()
    var entry: SessionEntry {
        var entry = dashboard.map { SessionEntry.reading($0, serviceID: serviceID, prompt: prompt) } ?? .connecting
        if let message { entry.note = message }
        return entry
    }
    var endpoint: URL
    var serviceID: String
    private let preferences: UserDefaults
    private var polling: Task<Void, Never>?
    private var sessionID: String?
    private var lastLogFetch = Date.distantPast
    private var messageUntil = Date.distantPast
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        return URLSession(configuration: config)
    }()
    init(preferences: UserDefaults = .standard) {
        self.preferences = preferences
        if preferences === UserDefaults.standard { appearance = .load() }
        endpoint = OrbitEndpoint.validate(preferences.string(forKey: "endpoint") ?? "") ?? (preferences === UserDefaults.standard ? WidgetPreferences.discovered()?.endpoint : nil) ?? OrbitEndpoint.validate(OrbitEndpoint.defaultURL)!
        serviceID = OrbitService.validate(preferences.string(forKey: "serviceID") ?? "") ?? OrbitService.defaultID
    }
    var runtime: Dashboard.Runtime? { connected && dashboard?.runtime?.healthy == true ? dashboard?.runtime : nil }
    var service: Dashboard.Service? { dashboard?.service(id: serviceID) }
    var canControl: Bool { connected && service?.managed == true && service?.activeInference != false && processRunning && !busy }
    var processRunning: Bool { service?.state == "running" }

    func start() {
        polling?.cancel()
        polling = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
    func pause() {
        polling?.cancel()
        polling = nil
    }

    func request(_ path: String, method: String = "GET") async throws -> Data {
        var request = URLRequest(url: endpoint.appendingPathComponent(path))
        request.httpMethod = method
        if method == "POST" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data("{}".utf8)
        }
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200..<300).contains(http.statusCode) else {
            let error = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw NSError(domain: "Orbit", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: error ?? "Orbit returned HTTP \(http.statusCode)"])
        }
        return data
    }
    func refresh() async {
        if preferences === UserDefaults.standard {
            let latest = WidgetAppearance.load()
            if appearance != latest { appearance = latest }
        }
        do {
            let next = try JSONDecoder().decode(Dashboard.self, from: await request("api/dashboard"))
            try Task.checkCancellation()
            let nextService = next.service(id: serviceID)
            if sessionID != next.runtime?.sessionId || service?.promptPID != nextService?.promptPID ||
                dashboard?.runtime?.model.alias != next.runtime?.model.alias || next.runtime?.sleeping == true || next.runtime?.healthy != true {
                prompt = nil; lastLogFetch = .distantPast; sessionID = next.runtime?.sessionId
            }
            dashboard = next; connected = true
            if Date() > messageUntil || message == SessionEntry.offline.note { message = nil }
            if let pid = nextService?.promptPID, next.runtime?.healthy == true && next.runtime?.sleeping != true && Date().timeIntervalSince(lastLogFetch) >= 10 {
                lastLogFetch = Date()
                do {
                    let logs = try JSONDecoder().decode(LogEnvelope.self, from: await request("api/services/\(serviceID)/logs"))
                    try Task.checkCancellation()
                    if let measured = PromptMeasurement.latest(in: logs.logs, pid: pid, processStart: nextService?.processStart) { prompt = measured }
                } catch { /* Generation and context stay live if the optional journal is unavailable. */ }
            }
        } catch is CancellationError { return }
        catch {
            guard !Task.isCancelled else { return }
            connected = false
            dashboard = nil
            prompt = nil
            lastLogFetch = .distantPast
            message = SessionEntry.offline.note
        }
    }
    func control(_ action: String) {
        guard canControl, ["stop", "restart"].contains(action) else { return }
        polling?.cancel()
        busy = true
        message = action == "stop" ? "Stopping server…" : "Restarting server…"
        messageUntil = .distantFuture
        let target = endpoint
        let id = serviceID
        Task {
            defer { busy = false }
            guard endpoint == target, serviceID == id else { return }
            do {
                _ = try await request("api/services/\(id)/\(action)", method: "POST")
                guard endpoint == target, serviceID == id else { return }
                message = action == "stop" ? "Stop requested" : "Restart requested"
            } catch {
                guard endpoint == target, serviceID == id else { return }
                message = error.localizedDescription
            }
            messageUntil = Date().addingTimeInterval(12)
            if polling != nil { start() } else { await refresh() }
        }
    }
    func follow(_ connection: OrbitConnection) {
        guard connection.endpoint != endpoint || connection.serviceID != serviceID else { return }
        pause()
        serviceID = connection.serviceID
        endpoint = connection.endpoint
        dashboard = nil; prompt = nil; connected = false
        sessionID = nil; lastLogFetch = .distantPast; message = nil
        messageUntil = .distantPast
    }

    func changeEndpoint(_ url: URL, serviceID: String? = nil) {
        guard !busy, let next = OrbitConnection(endpoint: url.absoluteString, serviceID: serviceID ?? self.serviceID) else { return }
        follow(next)
        preferences.set(url.absoluteString, forKey: "endpoint")
        preferences.set(self.serviceID, forKey: "serviceID")
        start()
    }
}

struct OrbitWidgetView: View {
    @ObservedObject var store: OrbitStore
    var body: some View {
        SessionCard(entry: store.entry, appearance: store.appearance) { palette in
            HStack(spacing: 6) {
                control("stop.fill", "Stop server", palette) { store.control("stop") }
                control("arrow.clockwise", "Restart server", palette) { store.control("restart") }
            }
        }
    }

    private func control(_ icon: String, _ label: String, _ palette: SessionPalette, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 11, weight: .semibold)).frame(width: 26, height: 26)
                .background(palette.accent.opacity(0.1), in: Circle())
        }
        .buttonStyle(.plain).foregroundStyle(palette.accent).disabled(!store.canControl)
        .opacity(store.canControl ? 1 : 0.45).accessibilityLabel(label).help(label)
    }
}

private final class PanelDraft: ObservableObject {
    @Published var appearance = WidgetAppearance.load()
}

private struct PanelAppearance: View {
    @ObservedObject var draft: PanelDraft
    let storeEntry: SessionEntry

    var body: some View {
        VStack(spacing: 16) {
            SessionCard(entry: storeEntry, appearance: draft.appearance) { _ in EmptyView() }
            AppearanceControls(appearance: $draft.appearance)
        }.frame(width: 350)
    }
}

final class WidgetPanel: NSPanel {
    private var dragAnchor: NSPoint?
    private var dragOrigin: NSPoint?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, event.locationInWindow.y >= frame.height - 48,
           event.locationInWindow.x < frame.width - 82 {
            dragAnchor = convertPoint(toScreen: event.locationInWindow)
            dragOrigin = frame.origin
            return
        }
        if event.type == .leftMouseDragged, let anchor = dragAnchor, let origin = dragOrigin {
            let cursor = convertPoint(toScreen: event.locationInWindow)
            setFrameOrigin(NSPoint(x: origin.x + cursor.x - anchor.x, y: origin.y + cursor.y - anchor.y))
            return
        }
        if event.type == .leftMouseUp, dragAnchor != nil {
            dragAnchor = nil; dragOrigin = nil
            saveFrame(usingName: "OrbitPanelPosition")
            return
        }
        super.sendEvent(event)
    }
}

@MainActor final class OrbitApp: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuItemValidation {
    let store = OrbitStore()
    var panel: WidgetPanel!
    var statusItem: NSStatusItem!
    func applicationDidFinishLaunching(_ notification: Notification) {
        // A second launch just reopens the existing panel.
        let other = NSRunningApplication.runningApplications(withBundleIdentifier: "local.orbit.desktop-panel").filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        if let existing = other.first { existing.activate(); NSApp.terminate(nil); return }
        NSApp.setActivationPolicy(.accessory)
        createPanel()
        installStandaloneMenu()
        showPanel()
        if let path = ProcessInfo.processInfo.environment["ORBIT_PANEL_CAPTURE"] {
            Task { try? await Task.sleep(for: .seconds(5)); capture(path) }
        }
    }

    func createPanel() {
        panel = WidgetPanel(contentRect: NSRect(x: 0, y: 0, width: 350, height: 170), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "Orbit desktop panel"
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = true
        panel.isMovable = true; panel.isMovableByWindowBackground = true; panel.hidesOnDeactivate = false
        panel.isFloatingPanel = false; panel.delegate = self
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.contentView = NSHostingView(rootView: OrbitWidgetView(store: store))
        if !panel.setFrameUsingName("OrbitPanelPosition") {
            let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            panel.setFrameOrigin(NSPoint(x: screen.maxX - 370, y: screen.maxY - 195))
        }
        keepOnScreen()
        panel.setFrameAutosaveName("OrbitPanelPosition")
        panel.level = UserDefaults.standard.bool(forKey: "pinned") ? .floating : .normal
    }

    private func installStandaloneMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "cpu", accessibilityDescription: "Orbit")
        let menu = NSMenu()
        addPanelItems(to: menu)
        menu.addItem(.separator())
        add("Open Orbit dashboard", action: #selector(openDashboard), to: menu)
        add("Appearance…", action: #selector(editAppearance), to: menu)
        add("Connection…", action: #selector(connection), to: menu)
        menu.addItem(.separator())
        add("Quit Orbit panel", action: #selector(quit), to: menu)
        statusItem.menu = menu
    }

    func addPanelItems(to menu: NSMenu) {
        add("Show Floating Panel", action: #selector(togglePanel), to: menu)
        add("Keep Panel Above Windows", action: #selector(togglePin), to: menu)
        add("Save Panel Image…", action: #selector(saveImage), to: menu)
    }

    func showPanel() {
        keepOnScreen()
        panel.orderFrontRegardless()
        store.start()
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(togglePanel):
            item.title = panel.isVisible ? "Hide Floating Panel" : "Show Floating Panel"
        case #selector(togglePin):
            item.state = panel.level == .floating ? .on : .off
        case #selector(saveImage):
            return panel.isVisible
        default: break
        }
        return true
    }
    @discardableResult func add(_ title: String, action: Selector, to menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: ""); item.target = self; menu.addItem(item); return item
    }
    func keepOnScreen() {
        guard !NSScreen.screens.contains(where: { $0.visibleFrame.contains(panel.frame) }), let screen = NSScreen.main else { return }
        panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.maxX - 370, y: screen.visibleFrame.maxY - 195))
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { showPanel(); return false }
    func windowDidMove(_ notification: Notification) { panel?.saveFrame(usingName: "OrbitPanelPosition") }
    @objc func togglePanel() {
        if panel.isVisible {
            panel.orderOut(nil)
            store.pause()
        } else {
            showPanel()
        }
    }
    @objc func togglePin() {
        let pin = panel.level != .floating; panel.level = pin ? .floating : .normal
        UserDefaults.standard.set(pin, forKey: "pinned")
    }
    @objc func openDashboard() { NSWorkspace.shared.open(store.endpoint) }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func editAppearance() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Widget appearance"
        alert.informativeText = "Use this appearance for Orbit Panel and the desktop widget."
        let draft = PanelDraft()
        let controls = NSHostingView(rootView: PanelAppearance(draft: draft, storeEntry: store.entry))
        controls.frame.size = controls.fittingSize
        alert.accessoryView = controls
        alert.addButton(withTitle: "Apply")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        guard draft.appearance.save() else {
            let error = NSAlert()
            error.messageText = "Could not save appearance."
            error.runModal()
            return
        }
        store.appearance = draft.appearance
        WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
    }
    @objc func connection() {
        guard !store.busy else { return }
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert(); alert.messageText = "Orbit connection"
        alert.informativeText = "Enter your Orbit base URL and inference service ID. Remote servers require HTTPS; localhost also supports HTTP. The ID must match your Orbit configuration."
        let field = NSTextField(string: store.endpoint.absoluteString); field.frame = NSRect(x: 0, y: 0, width: 390, height: 25)
        field.setAccessibilityLabel("Orbit base URL")
        let service = NSTextField(string: store.serviceID); service.placeholderString = "Inference service ID"
        service.setAccessibilityLabel("Inference service ID")
        let fields = NSStackView(views: [field, service]); fields.orientation = .vertical; fields.alignment = .leading; fields.spacing = 8
        fields.frame = NSRect(x: 0, y: 0, width: 390, height: 58)
        field.widthAnchor.constraint(equalToConstant: 390).isActive = true
        service.widthAnchor.constraint(equalTo: field.widthAnchor).isActive = true
        alert.accessoryView = fields; alert.addButton(withTitle: "Connect"); alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn {
            if let connection = OrbitConnection(endpoint: field.stringValue, serviceID: service.stringValue) {
                store.changeEndpoint(connection.endpoint, serviceID: connection.serviceID)
            } else {
                let invalid = NSAlert(); invalid.messageText = "Invalid Orbit connection"
                invalid.informativeText = "Use an HTTPS base URL (or HTTP on localhost), without a path or credentials. Use a service ID of 1–64 letters, numbers, dots, underscores, or hyphens, beginning with a letter or number."
                invalid.runModal()
            }
        }
    }
    @objc func saveImage() {
        NSApp.activate(ignoringOtherApps: true)
        let dialog = NSSavePanel(); dialog.nameFieldStringValue = "Orbit panel.png"
        if dialog.runModal() == .OK, let url = dialog.url { capture(url.path) }
    }
    func capture(_ path: String) {
        guard let view = panel.contentView, let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        if let png = bitmap.representation(using: .png, properties: [:]) { try? png.write(to: URL(fileURLWithPath: path)) }
    }
}

#if !ORBIT_TESTING && !ORBIT_DESKTOP
@main struct OrbitEntry {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = OrbitApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
#endif
