import Foundation

@main struct PreferencesProbe {
    static func main() {
        let args = CommandLine.arguments
        precondition(args.count == 5)
        let mode = args[1], domain = args[2]
        let connection = OrbitConnection(endpoint: args[3], serviceID: args[4])!
        let theme = WidgetAppearance(layout: .paper, scheme: .dark, accent: .teal, artwork: false)
        if mode == "write" {
            precondition(theme.save(domain: domain))
            precondition(theme.save(domain: domain + ".forbidden"))
            precondition(WidgetPreferences.save(connection, domain: domain))
            precondition(WidgetPreferences.save(connection, domain: domain + ".forbidden"))
        } else if mode == "clear" {
            for name in [domain, domain + ".forbidden"] {
                CFPreferencesSetAppValue(WidgetPreferences.key as CFString, nil, name as CFString)
                CFPreferencesSetAppValue(WidgetAppearance.key as CFString, nil, name as CFString)
                CFPreferencesAppSynchronize(name as CFString)
            }
        } else {
            precondition(mode == "read")
            precondition(WidgetAppearance.load(domain: domain) == theme)
            precondition(WidgetAppearance.load(domain: domain + ".forbidden") == WidgetAppearance())
            precondition(WidgetPreferences.load(domain: domain) == connection, "Signed sandbox must read the companion's saved connection")
            precondition(WidgetPreferences.load(domain: domain + ".forbidden") == nil, "Sandbox must deny access to an unrelated preference domain")
            print("Sandbox preferences passed: persisted URL/service ID shared across processes; unrelated domain denied.")
        }
    }
}
