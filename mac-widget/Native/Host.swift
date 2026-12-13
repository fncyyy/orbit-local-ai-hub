import AppKit
import SwiftUI
import WidgetKit

#if !ORBIT_TESTING
@main struct OrbitWidgetsApp: App {
    var body: some Scene {
        WindowGroup("Orbit Widgets") { WidgetSettings() }
            .defaultSize(width: 446, height: 520)
            .windowResizability(.contentSize)
    }
}
#endif

struct WidgetSettings: View {
    @StateObject private var store = WidgetHostStore()
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Orbit Session").font(.title2)
            VStack(alignment: .leading, spacing: 8) {
                TextField("Orbit base URL", text: $store.endpointInput)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityLabel("Orbit base URL")
                HStack {
                    TextField("Inference service ID", text: $store.serviceIDInput)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityLabel("Inference service ID")
                    Button("Save connection") { store.saveConnection() }.disabled(store.refreshing)
                }
                Text("Local Orbit is detected automatically. Use HTTPS for a remote server and enter the service ID from its Orbit settings.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            SessionFace(entry: store.entry).padding(18).frame(width: 350, height: 170)
                .background(SessionFace.background, in: RoundedRectangle(cornerRadius: 24))
            Text("Right-click your desktop → Edit Widgets → Orbit Widgets. Add the wide Orbit Session widget.")
                .font(.callout).fixedSize(horizontal: false, vertical: true)
            HStack {
                Button(store.refreshing ? "Refreshing…" : "Refresh widget") { Task { await store.refresh() } }.disabled(store.refreshing || store.connection == nil)
                Spacer()
                Button("Stop server") { store.control("stop") }.disabled(!store.canControl)
                Button("Restart") { store.control("restart") }.disabled(!store.canControl)
            }
            Text("Preview refreshes every 10 seconds while visible. macOS schedules desktop widget updates.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if !store.status.isEmpty {
                Text(store.status).font(.caption).foregroundStyle(.secondary)
            }
        }.padding(24).frame(width: 398)
            .background(WindowVisibilityReader { store.windowVisible = $0 })
            .task(id: store.pollingID) {
                guard store.windowVisible, store.connection != nil else { return }
                await store.refresh(reloadWidget: false)
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(10)) } catch { return }
                    guard !Task.isCancelled else { return }
                    await store.refresh(reloadWidget: false)
                }
            }
            .onOpenURL { link in
                if let connection = OrbitConnection(link: link) {
                    store.endpointInput = connection.endpoint.absoluteString
                    store.serviceIDInput = connection.serviceID
                    store.status = "Review this address, then choose Save connection to pair."
                } else { Task { await store.refresh() } }
            }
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
    @Published var windowVisible = false
    @Published var entry = SessionEntry.placeholder
    @Published var refreshing = false
    @Published var status = ""
    private let preferencesDomain: String
    var pollingID: String { "\(windowVisible):\(connection?.endpoint.absoluteString ?? ""):\(connection?.serviceID ?? "")" }
    var canControl: Bool { connection != nil && !refreshing && entry.canControl && entry.serviceRunning }

    init(preferencesDomain: String = WidgetPreferences.domain) {
        self.preferencesDomain = preferencesDomain
        let saved = WidgetPreferences.load(domain: preferencesDomain)
        connection = saved
        endpointInput = saved?.endpoint.absoluteString ?? OrbitEndpoint.defaultURL
        serviceIDInput = saved?.serviceID ?? OrbitService.defaultID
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
        guard WidgetPreferences.save(next, domain: preferencesDomain) else {
            status = "Could not save the connection. Check access to your macOS preferences."
            return
        }
        connection = next
        endpointInput = next.endpoint.absoluteString
        serviceIDInput = next.serviceID
        entry = .placeholder
        status = "Connection saved"
        WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
        Task { await refresh(reloadWidget: false) }
    }

    func refresh(reloadWidget: Bool = true) async {
        guard !refreshing, let connection else { return }
        refreshing = true
        defer { refreshing = false }
        let updatedEntry = await WidgetClient.load(connection: connection)
        guard !Task.isCancelled else { return }
        entry = updatedEntry
        if reloadWidget { WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession") }
        status = "Updated \(Date().formatted(date: .omitted, time: .standard))"
    }
    func control(_ action: String) {
        guard canControl, let connection, ["stop", "restart"].contains(action) else { return }
        refreshing = true
        Task {
            do {
                _ = try await WidgetClient.request(connection.servicePath(action), connection: connection, method: "POST")
                status = action == "stop" ? "Stop requested" : "Restart requested"
                entry = await WidgetClient.load(connection: connection)
                WidgetCenter.shared.reloadTimelines(ofKind: "OrbitSession")
            } catch { status = error.localizedDescription }
            refreshing = false
        }
    }
}
