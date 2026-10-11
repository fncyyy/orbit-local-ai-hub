import Foundation

@main struct StoreTests {
    @MainActor static func waitForAction(_ store: OrbitStore) async throws {
        for _ in 0..<100 {
            if !store.busy { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        fatalError("Control request did not finish")
    }
    @MainActor static func main() async throws {
        guard let fixture = ProcessInfo.processInfo.environment["ORBIT_WIDGET_TEST_URL"], let url = OrbitEndpoint.validate(fixture) else { fatalError("Run mac-widget/test.sh to start an isolated loopback fixture") }
        let domain = "local.orbit.panel-tests.\(UUID().uuidString)"
        let preferences = UserDefaults(suiteName: domain)!
        defer { preferences.removePersistentDomain(forName: domain) }
        let fresh = OrbitStore(preferences: preferences)
        precondition(fresh.endpoint.absoluteString == OrbitEndpoint.defaultURL && fresh.serviceID == OrbitService.defaultID)
        preferences.set(fixture, forKey: "endpoint")
        preferences.set("fixture-inference", forKey: "serviceID")
        let store = OrbitStore(preferences: preferences)
        precondition(store.endpoint == url && store.serviceID == "fixture-inference", "Preserve an existing panel's configured connection")
        await store.refresh()
        precondition(store.connected && store.canControl && store.processRunning)
        precondition(store.modelName == "Fixture model")
        precondition(store.runtime?.context.available == 54213 && store.prompt?.rate == 3000)
        store.control("restart")
        precondition(store.busy)
        store.control("stop") // A second click during a pending operation must be ignored.
        try await waitForAction(store)
        precondition(store.message == "Wait for active inference work to finish")
        precondition(store.connected && store.processRunning)
        store.control("restart")
        try await waitForAction(store)
        precondition(store.message == "Restart requested")
        store.control("stop")
        try await waitForAction(store)
        precondition(!store.processRunning && store.runtime == nil)
        let (data, _) = try await URLSession.shared.data(from: url.appendingPathComponent("actions"))
        let actions = try JSONDecoder().decode([String].self, from: data)
        precondition(actions == ["restart", "restart", "stop"], "Requests must use the correct actions without duplicate clicks")
        store.endpoint = url.appendingPathComponent("offline")
        await store.refresh()
        precondition(!store.connected && !store.canControl && store.runtime == nil)
        store.control("restart")
        precondition(!store.busy)
        print("Panel checks passed: custom service ID, HTTP telemetry, prompt speed, busy protection, 409 errors, 202 acceptance, stop, and offline state.")
    }
}
