import AppKit
import SwiftUI
import WidgetKit

#if !ORBIT_TESTING && !ORBIT_DESKTOP
@main struct OrbitWidgetsApp: App {
    @StateObject private var store = WidgetHostStore()
    var body: some Scene {
        Window("Orbit Widgets", id: "session") { WidgetSettings(store: store) }
            .windowResizability(.contentSize)
    }
}
#endif

struct WidgetSettings: View {
    @ObservedObject var store: WidgetHostStore
    @Environment(\.colorScheme) private var system

    private var instructions: String {
        store.connection == nil
            ? "Save a connection to see your model. Use HTTPS for a remote server or HTTP on localhost."
            : "Right-click your desktop, choose Edit Widgets and search for Orbit to add Orbit Session."
    }

    var body: some View {
        // Keep native controls in the system appearance. Changing the window's
        // preferred scheme can leave stale foreground colors on a return to System.
        let controls = WidgetAppearance(layout: store.appearance.layout, accent: store.appearance.accent)
        let palette = SessionPalette(controls, system: system)
        let preview = store.connection == nil || store.showExample ? SessionEntry.example : store.entry
        VStack(alignment: .leading, spacing: 15) {
            HStack {
                Text("Orbit Session").font(.title2.weight(.semibold))
                Spacer()
                Button { Task { await store.refresh() } } label: {
                    Label("Refresh widget", systemImage: "arrow.clockwise")
                }.disabled(store.refreshing || store.connection == nil)
            }
            SessionCard(entry: preview, appearance: store.appearance) { colors in
                SessionTime(entry: preview, palette: colors)
            }
            HStack {
                if store.connection != nil, let note = store.entry.note {
                    Button(store.showExample ? "Show status" : "Show sample") { store.showExample.toggle() }
                    if store.showExample {
                        Text(note).lineLimit(1).font(.caption).foregroundStyle(.secondary).help(note)
                    }
                } else {
                    Text(store.connection == nil ? "No connection saved" : store.refreshing ? "Updating…" : "Preview refreshes every 10s")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button("Stop server") { store.control("stop") }.disabled(!store.canControl)
                Button("Restart") { store.control("restart") }.disabled(!store.canControl)
            }.controlSize(.small)
            Divider()
            HStack {
                Text("Appearance").font(.headline)
                Spacer()
                Button("Revert") { store.revertAppearance() }.disabled(!store.appearanceChanged)
                Button("Apply") { store.applyAppearance() }.disabled(!store.appearanceChanged)
            }
            AppearanceControls(appearance: $store.appearance)
            Divider()
            HStack {
                Text("Connection").font(.headline)
                Spacer()
                Button("Save connection") { store.saveConnection() }.disabled(store.refreshing)
            }
            Grid(alignment: .leading, verticalSpacing: 8) {
                GridRow {
                    Text("Orbit URL")
                    TextField("https://orbit.example.com", text: $store.endpointInput)
                        .accessibilityLabel("Orbit base URL")
                }
                GridRow {
                    Text("Service ID")
                    TextField("llama-cpp", text: $store.serviceIDInput)
                        .accessibilityLabel("Inference service ID")
                }
            }.textFieldStyle(.roundedBorder)
            Text(store.status.isEmpty ? instructions : store.status)
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 34, alignment: .topLeading)
        }
        .frame(width: 350).padding(24)
        .tint(palette.accent)
        .background(WindowVisibilityReader { store.windowVisible = $0 })
        .task(id: store.pollingID) {
            guard store.windowVisible else { return }
            store.syncAppearance()
            guard store.connection != nil else { return }
            while !Task.isCancelled {
                await store.refresh(reloadWidget: false)
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in store.syncAppearance() }
        .onOpenURL { store.open($0) }
    }
}

// Stop the preview timer when its window is hidden, minimized, or fully covered.
struct WindowVisibilityReader: NSViewRepresentable {
    var onChange: (Bool) -> Void
    func makeNSView(context: Context) -> VisibilityView {
        let view = VisibilityView()
        view.onChange = onChange
        return view
    }
    func updateNSView(_ view: VisibilityView, context: Context) { view.onChange = onChange }
}

final class VisibilityView: NSView {
    var onChange: ((Bool) -> Void)?
    private var observers: [NSObjectProtocol] = []
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        if let window {
            for name in [NSWindow.didChangeOcclusionStateNotification, NSWindow.didMiniaturizeNotification,
                         NSWindow.didDeminiaturizeNotification, NSApplication.didHideNotification,
                         NSApplication.didUnhideNotification] {
                let object: AnyObject = name == NSApplication.didHideNotification || name == NSApplication.didUnhideNotification ? NSApp : window
                observers.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: .main) { [weak self] _ in
                    self?.reportVisibility()
                })
            }
            observers.append(NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self] _ in
                self?.onChange?(false)
            })
        }
        reportVisibility()
    }
    private func reportVisibility() {
        let visible = window.map { $0.isVisible && !$0.isMiniaturized && $0.occlusionState.contains(.visible) && !NSApp.isHidden } ?? false
        DispatchQueue.main.async { [weak self] in self?.onChange?(visible) }
    }
    deinit { observers.forEach(NotificationCenter.default.removeObserver) }
}

@MainActor final class WidgetHostStore: ObservableObject {
    @Published var endpointInput: String
    @Published var serviceIDInput: String
    @Published private(set) var connection: OrbitConnection?
    @Published var appearance: WidgetAppearance
    @Published private var savedAppearance: WidgetAppearance
    var appearanceChanged: Bool { appearance != savedAppearance }
    @Published var windowVisible = false
    @Published var showExample = false
    @Published var entry = SessionEntry.placeholder {
        didSet { if entry.note == nil { showExample = false } }
    }
    @Published var refreshing = false
    @Published var status = ""
    private let preferencesDomain: String
    var pollingID: String { "\(windowVisible):\(connection?.endpoint.absoluteString ?? ""):\(connection?.serviceID ?? "")" }
    var canControl: Bool { connection != nil && !showExample && !refreshing && entry.canControl && entry.serviceRunning &&
        connection == OrbitConnection(endpoint: endpointInput, serviceID: serviceIDInput) }

    init(preferencesDomain: String = WidgetPreferences.domain) {
        self.preferencesDomain = preferencesDomain
        let saved = WidgetPreferences.load(domain: preferencesDomain)
        let theme = WidgetAppearance.load(domain: preferencesDomain)
        appearance = theme
        savedAppearance = theme
        connection = saved
        if saved != nil { entry = .connecting }
        endpointInput = saved?.endpoint.absoluteString ?? OrbitEndpoint.defaultURL
        serviceIDInput = saved?.serviceID ?? OrbitService.defaultID
    }

    func desktopReady(_ url: URL) {
        guard WidgetPreferences.advertise(url, domain: preferencesDomain) else { return }
        let next = WidgetPreferences.load(domain: preferencesDomain)
        if connection != next, let next {
            // Preserve a pairing draft if Orbit was launched through a URL.
            if endpointInput == (connection?.endpoint.absoluteString ?? OrbitEndpoint.defaultURL) &&
                serviceIDInput == (connection?.serviceID ?? OrbitService.defaultID) {
                endpointInput = next.endpoint.absoluteString
                serviceIDInput = next.serviceID
            }
            connection = next
            entry = .connecting
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
    }

    func open(_ link: URL) {
        if let connection = OrbitConnection(link: link) {
            endpointInput = connection.endpoint.absoluteString
            serviceIDInput = connection.serviceID
            status = "Review this address, then choose Save connection to pair."
        } else if link.scheme == "orbit-widget", link.host == "appearance", let theme = WidgetAppearance.from(link: link) {
            revertAppearance()
            appearance = theme
            status = appearanceChanged ? "Choose Apply to use this appearance for your widget and panel." : "Your widget already matches Orbit."
        } else if link.absoluteString == "orbit-widget://refresh" {
            Task { await refresh() }
        } else {
            status = "This Orbit link is invalid. Open Settings in Orbit and try again."
        }
    }

    func syncAppearance() {
        guard !appearanceChanged else { return }
        let current = WidgetAppearance.load(domain: preferencesDomain)
        if current != savedAppearance {
            savedAppearance = current
            appearance = current
        }
    }

    func revertAppearance() {
        savedAppearance = WidgetAppearance.load(domain: preferencesDomain)
        appearance = savedAppearance
        status = ""
    }

    func applyAppearance() {
        guard appearance.save(domain: preferencesDomain) else {
            status = "Could not save appearance. Check access to your macOS preferences."
            return
        }
        savedAppearance = appearance
        status = "Appearance saved. macOS schedules desktop widget updates."
        WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
    }

    func saveConnection() {
        guard !refreshing else { return }
        guard OrbitEndpoint.validate(endpointInput) != nil else {
            status = "Use an HTTPS base URL, or HTTP on localhost, without a path, credentials, query, or fragment."
            return
        }
        guard let next = OrbitConnection(endpoint: endpointInput, serviceID: serviceIDInput) else {
            status = "Use a service ID with 1–64 letters, numbers, dots, underscores, or hyphens, starting with a letter or number."
            return
        }
        let usesDesktop = next == WidgetPreferences.discovered(domain: preferencesDomain)
        if select(next, local: usesDesktop), !windowVisible { Task { await refresh(reloadWidget: false) } }
    }

    // A view change may overtake a read but must never redirect a pending control.
    @Published private(set) var controlling = false
    @discardableResult func select(_ next: OrbitConnection, local: Bool = false, forgetRemote: Bool = false) -> Bool {
        guard !controlling else { return false }
        let saved = local
            ? WidgetPreferences.followDesktop(forgetRemote: forgetRemote, domain: preferencesDomain)
            : WidgetPreferences.save(next, domain: preferencesDomain)
        guard saved else {
            status = "Could not save the connection. Check access to your macOS preferences."
            return false
        }
        showExample = false
        connection = next
        endpointInput = next.endpoint.absoluteString
        serviceIDInput = next.serviceID
        entry = .connecting
        status = "Connection saved"
        WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
        if windowVisible { Task { await refresh(reloadWidget: false) } }
        return true
    }

    func refresh(reloadWidget: Bool = true) async {
        guard !refreshing, let connection else { return }
        refreshing = true
        defer {
            refreshing = false
            if self.connection != connection && windowVisible { Task { await refresh(reloadWidget: false) } }
        }
        let updatedEntry = await WidgetClient.load(connection: connection)
        guard !Task.isCancelled, self.connection == connection else { return }
        entry = updatedEntry
        if reloadWidget {
            WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
            status = "Widget refresh requested. macOS schedules desktop updates."
        }
    }
    func control(_ action: String) {
        guard canControl, let connection, ["stop", "restart"].contains(action) else { return }
        refreshing = true
        controlling = true
        Task {
            defer { controlling = false; refreshing = false }
            do {
                _ = try await WidgetClient.request(connection.servicePath(action), connection: connection, method: "POST")
                status = action == "stop" ? "Stop requested" : "Restart requested"
                entry = await WidgetClient.load(connection: connection)
                WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
            } catch { status = error.localizedDescription }
        }
    }
}
