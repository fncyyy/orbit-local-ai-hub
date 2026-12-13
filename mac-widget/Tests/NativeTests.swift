import Foundation

@main struct NativeTests {
    @MainActor static func waitForAction(_ store: WidgetHostStore) async throws {
        for _ in 0..<100 {
            if !store.refreshing { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        fatalError("Native request did not finish")
    }

    @MainActor static func main() async throws {
        guard let fixture = ProcessInfo.processInfo.environment["ORBIT_WIDGET_TEST_URL"], let url = OrbitEndpoint.validate(fixture) else { fatalError("Run mac-widget/test.sh") }
        let domain = "local.orbit.widget-tests.\(UUID().uuidString)"
        defer {
            CFPreferencesSetAppValue(WidgetPreferences.key as CFString, nil, domain as CFString)
            CFPreferencesSetAppValue("desktopEndpoint" as CFString, nil, domain as CFString)
            CFPreferencesAppSynchronize(domain as CFString)
        }
        var reset = URLRequest(url: url.appendingPathComponent("reset")); reset.httpMethod = "POST"
        _ = try await URLSession.shared.data(for: reset)
        let store = WidgetHostStore(preferencesDomain: domain)
        precondition(store.connection == nil && !store.canControl)
        await store.refresh(reloadWidget: false)
        store.control("restart")
        precondition(!store.refreshing)
        let unconfigured = await WidgetClient.load(connection: nil)
        precondition(unconfigured.note == SessionEntry.placeholder.note)

        CFPreferencesSetAppValue("desktopEndpoint" as CFString, fixture as CFString, domain as CFString)
        CFPreferencesAppSynchronize(domain as CFString)
        precondition(WidgetHostStore(preferencesDomain: domain).connection?.endpoint == url)
        precondition(OrbitConnection(link: URL(string: "orbit-widget://connect?url=https%3A%2F%2Fexample.org&service=fixture")!)?.serviceID == "fixture")
        precondition(OrbitConnection(link: URL(string: "orbit-widget://connect?url=http%3A%2F%2Fexample.org&service=fixture")!) == nil)
        store.endpointInput = "https://user:secret@example.com"
        store.saveConnection()
        precondition(store.connection == nil && store.status.contains("HTTPS"))
        store.endpointInput = fixture
        store.serviceIDInput = "../model"
        store.saveConnection()
        precondition(store.connection == nil && store.status.contains("service ID"))
        store.serviceIDInput = "fixture-inference"
        store.saveConnection()
        // Let the Save action's refresh task begin before waiting for completion.
        await Task.yield()
        try await waitForAction(store)
        precondition(store.entry.model == "Fixture model" && store.entry.prompt == 3000)
        precondition(store.canControl && WidgetPreferences.load(domain: domain) == store.connection)
        let reopened = WidgetHostStore(preferencesDomain: domain)
        precondition(reopened.endpointInput == fixture && reopened.serviceIDInput == "fixture-inference")
        store.control("invalid")
        precondition(!store.refreshing)
        store.control("restart")
        store.control("stop")
        try await waitForAction(store)
        precondition(store.status == "Wait for active inference work to finish")
        store.control("restart")
        try await waitForAction(store)
        precondition(store.status == "Restart requested")
        store.control("stop")
        try await waitForAction(store)
        precondition(!store.canControl && store.entry.note == "Server stopped")
        let (data, _) = try await URLSession.shared.data(from: url.appendingPathComponent("actions"))
        let actions = try JSONDecoder().decode([String].self, from: data)
        precondition(actions == ["restart", "restart", "stop"])
        let offline = OrbitConnection(endpoint: "http://127.0.0.1:1", serviceID: "fixture-inference")!
        let entry = await WidgetClient.load(connection: offline)
        precondition(!entry.canControl && entry.note == "Offline · check Orbit connection")
        print("Native checks passed: unconfigured state, connection validation and persistence, custom service telemetry, guarded controls, and offline state.")
    }
}
