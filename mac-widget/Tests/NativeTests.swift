import Foundation
import SwiftUI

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
            CFPreferencesSetAppValue(WidgetAppearance.key as CFString, nil, domain as CFString)
            CFPreferencesSetAppValue(WidgetPreferences.key as CFString, nil, domain as CFString)
            CFPreferencesSetAppValue("followDesktop" as CFString, nil, domain as CFString)
            CFPreferencesSetAppValue("desktopEndpoint" as CFString, nil, domain as CFString)
            CFPreferencesAppSynchronize(domain as CFString)
        }
        var reset = URLRequest(url: url.appendingPathComponent("reset")); reset.httpMethod = "POST"
        _ = try await URLSession.shared.data(for: reset)
        let store = WidgetHostStore(preferencesDomain: domain)
        precondition(store.connection == nil && !store.canControl)
        precondition(store.appearance == WidgetAppearance())
        let theme = WidgetAppearance(layout: .paper, scheme: .system, accent: .rose, artwork: false)
        let link = URL(string: "orbit-widget://appearance?layout=paper&scheme=system&accent=rose&artwork=hide")!
        store.open(link)
        precondition(store.appearance == theme && store.appearanceChanged)
        precondition(WidgetAppearance.load(domain: domain) == WidgetAppearance(), "A link only previews the theme")
        store.revertAppearance()
        precondition(!store.appearanceChanged && store.appearance == WidgetAppearance())
        store.open(link)
        store.applyAppearance()
        precondition(WidgetAppearance.load(domain: domain) == theme && WidgetPreferences.load(domain: domain) == nil)
        store.open(URL(string: "orbit-widget://appearance?layout=other&accent=amber&scheme=dark&artwork=show")!)
        precondition(store.appearance == theme && !store.appearanceChanged)
        precondition(SessionPalette(theme, system: .light).ink != SessionPalette(theme, system: .dark).ink)
        for layout in WidgetAppearance.Layout.allCases {
            for accent in WidgetAppearance.Accent.allCases {
                let dark = WidgetAppearance(layout: layout, scheme: .dark, accent: accent)
                let light = WidgetAppearance(layout: layout, scheme: .light, accent: accent)
                precondition(SessionPalette(dark, system: .light).accent != SessionPalette(light, system: .dark).accent)
                precondition(SessionPalette(dark, system: .light).background == SessionPalette(dark, system: .dark).background)
                precondition(SessionPalette(light, system: .dark, tinted: true).ink == .primary)
            }
        }
        await store.refresh(reloadWidget: false)
        store.control("restart")
        precondition(!store.refreshing)
        let unconfigured = await WidgetClient.load(connection: nil)
        precondition(unconfigured.note == SessionEntry.placeholder.note)

        let local = WidgetHostStore(preferencesDomain: domain)
        local.desktopReady(URL(string: "https://example.org")!)
        precondition(local.connection == nil)
        local.desktopReady(url)
        precondition(local.connection?.endpoint == url && local.endpointInput == fixture)
        precondition(WidgetHostStore(preferencesDomain: domain).connection?.endpoint == url)
        let linux = OrbitConnection(endpoint: "https://linux.example.org", serviceID: "server")!
        precondition(local.select(linux))
        precondition(local.select(WidgetPreferences.discovered(domain: domain)!, local: true))
        precondition(WidgetPreferences.saved(domain: domain) == linux && WidgetPreferences.load(domain: domain)?.endpoint == url)
        local.desktopReady(URL(string: "http://127.0.0.1:9478")!)
        precondition(local.connection?.endpoint.port == 9478 && WidgetPreferences.saved(domain: domain) == linux)
        precondition(local.select(linux) && WidgetPreferences.load(domain: domain) == linux)
        precondition(local.select(WidgetPreferences.discovered(domain: domain)!, local: true, forgetRemote: true))
        precondition(WidgetPreferences.saved(domain: domain) == nil)
        local.desktopReady(url)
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
        store.showExample = true
        store.saveConnection()
        // Let the Save action's refresh task begin before waiting for completion.
        await Task.yield()
        try await waitForAction(store)
        precondition(store.entry.model == "Fixture model" && store.entry.prompt == 3000)
        precondition(!store.showExample)
        precondition(store.canControl && WidgetPreferences.load(domain: domain) == store.connection)
        let reopened = WidgetHostStore(preferencesDomain: domain)
        precondition(reopened.endpointInput == fixture && reopened.serviceIDInput == "fixture-inference")
        precondition(reopened.appearance == theme)
        reopened.desktopReady(URL(string: "http://127.0.0.1:9479")!)
        precondition(reopened.connection == store.connection, "A new local port must preserve a paired server")
        store.serviceIDInput = "other"
        store.control("stop")
        precondition(!store.canControl && !store.refreshing, "Never control the saved server while editing another connection")
        store.serviceIDInput = "fixture-inference"
        let missing = await WidgetClient.load(connection: OrbitConnection(endpoint: fixture, serviceID: "missing"))
        precondition(missing.note == "Service missing is unavailable" && missing.generation == nil && !missing.canControl)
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
        store.endpointInput = offline.endpoint.absoluteString
        store.saveConnection()
        await Task.yield()
        try await waitForAction(store)
        await store.refresh()
        precondition(store.entry.note == entry.note && !store.status.contains("Updated"))
        print("Native checks passed: unconfigured state, connection validation and persistence, custom service telemetry, guarded controls, and offline state.")
    }
}
