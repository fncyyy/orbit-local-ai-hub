import AppKit
import SwiftUI

@MainActor final class OrbitStore: ObservableObject {
    @Published var dashboard: Dashboard?
    @Published var prompt: PromptMeasurement?
    @Published var connected = false
    @Published var busy = false
    @Published var message: String?
    @Published var modelName = "Orbit"
    var endpoint: URL
    var serviceID: String
    private let preferences: UserDefaults
    private var polling: Task<Void, Never>?
    private var sessionID: String?
    private var lastLogFetch = Date.distantPast
    private var lastSuccess = Date.distantPast
    private var messageUntil = Date.distantPast
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        return URLSession(configuration: config)
    }()
    init(preferences: UserDefaults = .standard) {
        self.preferences = preferences
        endpoint = OrbitEndpoint.validate(preferences.string(forKey: "endpoint") ?? "") ?? (preferences === UserDefaults.standard ? WidgetPreferences.discovered()?.endpoint : nil) ?? OrbitEndpoint.validate(OrbitEndpoint.defaultURL)!
        serviceID = OrbitService.validate(preferences.string(forKey: "serviceID") ?? "") ?? OrbitService.defaultID
    }
    var runtime: Dashboard.Runtime? { connected && dashboard?.runtime?.healthy == true ? dashboard?.runtime : nil }
    var service: Dashboard.Service? { dashboard?.service(id: serviceID) }
    var canControl: Bool { connected && service?.managed == true && !busy }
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
        do {
            let next = try JSONDecoder().decode(Dashboard.self, from: await request("api/dashboard"))
            try Task.checkCancellation()
            let nextService = next.service(id: serviceID)
            if sessionID != next.runtime?.sessionId || service?.pid != nextService?.pid {
                prompt = nil; lastLogFetch = .distantPast; sessionID = next.runtime?.sessionId
            }
            dashboard = next; connected = true; lastSuccess = Date()
            if let alias = next.runtime?.model.alias, alias != "Unknown model" { modelName = alias }
            if Date() > messageUntil { message = nil }
            if next.runtime?.healthy == true && next.runtime?.sleeping != true && Date().timeIntervalSince(lastLogFetch) >= 10 {
                lastLogFetch = Date()
                do {
                    let logs = try JSONDecoder().decode(LogEnvelope.self, from: await request("api/services/\(serviceID)/logs"))
                    try Task.checkCancellation()
                    if let measured = PromptMeasurement.latest(in: logs.logs, pid: nextService?.pid) { prompt = measured }
                } catch { /* Generation and context stay live if the optional journal is unavailable. */ }
            }
        } catch is CancellationError { return }
        catch {
            guard !Task.isCancelled else { return }
            connected = false
            message = "Offline · check Orbit connection"
        }
    }
    func control(_ action: String) {
        guard canControl, ["stop", "restart"].contains(action) else { return }
        busy = true
        message = action == "stop" ? "Stopping server…" : "Restarting server…"
        messageUntil = .distantFuture
        Task {
            do {
                _ = try await request("api/services/\(serviceID)/\(action)", method: "POST")
                message = action == "stop" ? "Stop requested" : "Restart requested"
            } catch { message = error.localizedDescription }
            messageUntil = Date().addingTimeInterval(12)
            busy = false
            await refresh()
        }
    }
    func changeEndpoint(_ url: URL, serviceID: String? = nil) {
        if let serviceID { self.serviceID = serviceID }
        endpoint = url; dashboard = nil; prompt = nil; connected = false; modelName = "Orbit"
        sessionID = nil; lastLogFetch = .distantPast; message = nil
        preferences.set(url.absoluteString, forKey: "endpoint")
        preferences.set(self.serviceID, forKey: "serviceID")
        start()
    }
}

private let ink = Color(red: 0.89, green: 0.91, blue: 0.88)
private let quiet = Color(red: 0.65, green: 0.70, blue: 0.64)

struct OrbitWidgetView: View {
    @ObservedObject var store: OrbitStore
    private var context: Dashboard.Runtime.Context? { store.runtime?.context.valid == true ? store.runtime?.context : nil }
    private func number(_ value: Int?) -> String { value?.formatted(.number.grouping(.automatic)) ?? "—" }
    private func rate(_ value: Double?) -> String { value.map { $0.formatted(.number.precision(.fractionLength($0 < 100 ? 1 : 0))) } ?? "—" }
    private func timing(_ date: String?) -> String {
        guard let date else { return "No measurement yet" }
        return "Last measured: \(date)"
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(store.modelName).font(.system(size: 23, weight: .regular, design: .serif))
                    .lineLimit(1).minimumScaleFactor(0.65).help(store.modelName)
                Spacer(minLength: 2)
                control("stop.fill", label: "Stop server", enabled: store.canControl && store.processRunning) { store.control("stop") }
                control("arrow.clockwise", label: "Restart server", enabled: store.canControl && store.processRunning) { store.control("restart") }
            }.frame(height: 29)
            HStack(alignment: .top, spacing: 24) {
                metric(label: "Generation", value: rate(store.runtime?.throughput.tokensPerSecond), unit: "tokens/s")
                    .help(timing(store.runtime?.throughput.observedAt))
                metric(label: "Prompt processing", value: rate(store.runtime?.sleeping == true ? nil : store.runtime == nil ? nil : store.prompt?.rate), unit: "pp/s")
                    .help(timing(store.prompt?.at))
                Spacer(minLength: 0)
            }.padding(.top, 8)
            Spacer(minLength: 6)
            if let message = store.message {
                Text(message).font(.system(size: 11)).foregroundStyle(quiet).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading).help(message)
            } else if !store.connected {
                Text("Connecting to Orbit…").font(.system(size: 11)).foregroundStyle(quiet)
            } else if store.runtime == nil || store.runtime?.sleeping == true {
                Text(store.processRunning ? (store.runtime?.sleeping == true ? "Model sleeping" : "Waiting for model telemetry…") : "Server stopped")
                    .font(.system(size: 11)).foregroundStyle(quiet)
            } else {
                HStack(alignment: .top, spacing: 22) {
                    contextMetric(number(context?.usedTokens), label: "Tokens in use")
                    contextMetric(number(context?.available), label: "Available")
                    Spacer(minLength: 0)
                    contextMetric(context.map { String(format: "%.1f%%", $0.percent) } ?? "—", label: "Context used")
                }
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 15)
        .frame(width: 350, height: 170)
        .foregroundStyle(ink)
        .background(Color(red: 0.145, green: 0.173, blue: 0.157))
        .clipShape(RoundedRectangle(cornerRadius: 25, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 25, style: .continuous).strokeBorder(.white.opacity(0.12), lineWidth: 0.7))
        .preferredColorScheme(.dark)
    }
    private func control(_ icon: String, label: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: icon).font(.system(size: 11, weight: .medium)).frame(width: 26, height: 26)
                .background(quiet.opacity(0.10), in: Circle()) }
            .buttonStyle(.plain).foregroundStyle(quiet).disabled(!enabled).opacity(enabled ? 1 : 0.35)
            .accessibilityLabel(label).help(label)
    }
    private func metric(label: String, value: String, unit: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.system(size: 10)).foregroundStyle(quiet)
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(value).font(.system(size: 31, weight: .light)).monospacedDigit().contentTransition(.identity)
                Text(unit).font(.system(size: 10)).foregroundStyle(quiet)
            }
        }
    }
    private func contextMetric(_ value: String, label: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(value).font(.system(size: 15, weight: .regular)).monospacedDigit()
            Text(label).font(.system(size: 9)).foregroundStyle(quiet)
        }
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

@MainActor final class OrbitApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let store = OrbitStore()
    var panel: WidgetPanel!
    var statusItem: NSStatusItem!
    var pinItem: NSMenuItem!
    func applicationDidFinishLaunching(_ notification: Notification) {
        // A second launch just reopens the existing panel.
        let other = NSRunningApplication.runningApplications(withBundleIdentifier: "local.orbit.desktop-panel").filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        if let existing = other.first { existing.activate(); NSApp.terminate(nil); return }
        NSApp.setActivationPolicy(.accessory)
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
        panel.orderFrontRegardless()
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "cpu", accessibilityDescription: "Orbit")
        let menu = NSMenu()
        add("Show / hide panel", action: #selector(togglePanel), to: menu)
        pinItem = add("Keep above windows", action: #selector(togglePin), to: menu)
        pinItem.state = panel.level == .floating ? .on : .off
        menu.addItem(.separator())
        add("Open Orbit dashboard", action: #selector(openDashboard), to: menu)
        add("Connection…", action: #selector(connection), to: menu)
        add("Save panel image…", action: #selector(saveImage), to: menu)
        menu.addItem(.separator())
        add("Quit Orbit panel", action: #selector(quit), to: menu)
        statusItem.menu = menu
        store.start()
        if let path = ProcessInfo.processInfo.environment["ORBIT_PANEL_CAPTURE"] {
            Task { try? await Task.sleep(for: .seconds(5)); capture(path) }
        }
    }
    @discardableResult func add(_ title: String, action: Selector, to menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: ""); item.target = self; menu.addItem(item); return item
    }
    func keepOnScreen() {
        guard !NSScreen.screens.contains(where: { $0.visibleFrame.contains(panel.frame) }), let screen = NSScreen.main else { return }
        panel.setFrameOrigin(NSPoint(x: screen.visibleFrame.maxX - 370, y: screen.visibleFrame.maxY - 195))
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { panel?.orderFrontRegardless(); return false }
    func windowDidMove(_ notification: Notification) { panel?.saveFrame(usingName: "OrbitPanelPosition") }
    @objc func togglePanel() { if panel.isVisible { panel.orderOut(nil) } else { keepOnScreen(); panel.orderFrontRegardless() } }
    @objc func togglePin() {
        let pin = panel.level != .floating; panel.level = pin ? .floating : .normal
        pinItem.state = pin ? .on : .off; UserDefaults.standard.set(pin, forKey: "pinned")
    }
    @objc func openDashboard() { NSWorkspace.shared.open(store.endpoint) }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func connection() {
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

#if !ORBIT_TESTING
@main struct OrbitEntry {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = OrbitApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
#endif
