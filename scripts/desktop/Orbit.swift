import AppKit
import SwiftUI
import Combine

@MainActor final class OrbitDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private let runtime = Process()
    private let pipe = Pipe()
    private var item: NSStatusItem!
    private var stopping = false
    private let widget = WidgetHostStore()
    private let floating = OrbitApp()
    private var connectionUpdates: AnyCancellable?
    private var settings: NSWindow?
    private var localURL: URL?
    private var pendingView: DashboardView?
    private var checkingLinux = false
    private var openOnReady = !CommandLine.arguments.contains("--background") && !CommandLine.arguments.contains("--no-browser")
    private var selected: DashboardView {
        get { DashboardView(rawValue: UserDefaults.standard.string(forKey: "dashboardView") ?? "") ?? .mac }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "dashboardView") }
    }
    private var linked: OrbitConnection? {
        guard let saved = WidgetPreferences.saved(), saved.endpoint.scheme == "https" else { return nil }
        return saved
    }
    private var canSwitch: Bool { !widget.controlling && !floating.store.busy && !checkingLinux }

    func applicationDidFinishLaunching(_ notification: Notification) {
        floating.createPanel()
        connectionUpdates = widget.$connection.compactMap { $0 }.removeDuplicates().sink { [weak self] connection in
            guard let floating = self?.floating else { return }
            floating.store.follow(connection)
            if floating.panel.isVisible { floating.store.start() }
        }

        let menu = NSMenu()
        menu.addItem(withTitle: "Open Orbit", action: #selector(openDashboard), keyEquivalent: "o").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "This Mac", action: #selector(showMac), keyEquivalent: "1").target = self
        menu.addItem(withTitle: "Linux", action: #selector(showLinux), keyEquivalent: "2").target = self
        menu.addItem(withTitle: "Link Linux Server…", action: #selector(linkLinux), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Widget Settings…", action: #selector(openWidget), keyEquivalent: ",").target = self
        floating.addPanelItems(to: menu)
        menu.addItem(.separator())
        menu.addItem(withTitle: "Mac App Updates…", action: #selector(openUpdates), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Show Data Folder", action: #selector(showFolder), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Orbit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let main = NSMenu()
        let appMenu = NSMenuItem()
        main.addItem(appMenu)
        appMenu.submenu = menu
        let edit = NSMenu(title: "Edit")
        for (title, action, key) in [("Cut", #selector(NSText.cut(_:)), "x"),
                                     ("Copy", #selector(NSText.copy(_:)), "c"),
                                     ("Paste", #selector(NSText.paste(_:)), "v"),
                                     ("Select All", #selector(NSText.selectAll(_:)), "a")] {
            edit.addItem(withTitle: title, action: action, keyEquivalent: key)
        }
        main.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        NSApp.mainMenu = main
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = NSImage(systemSymbolName: "circle.hexagongrid", accessibilityDescription: "Orbit")
        item.button?.toolTip = "Orbit"
        item.menu = menu.copy() as? NSMenu

        runtime.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("node")
        runtime.arguments = [Bundle.main.resourceURL!.appendingPathComponent("scripts/desktop/launch.mjs").path, "--managed"]
        if CommandLine.arguments.contains("--no-browser") { runtime.arguments?.append("--no-browser") }
        // The native controller chooses which dashboard to open after startup.
        runtime.arguments?.append("--background")
        runtime.standardInput = pipe
        let output = Pipe()
        runtime.standardOutput = output
        Task {
            // The runtime reports the actual port after binding and after each update.
            do {
                for try await line in output.fileHandleForReading.bytes.lines {
                    let prefix = "Orbit desktop ready at "
                    if line.hasPrefix(prefix), !CommandLine.arguments.contains("--no-browser"),
                       let address = URL(string: String(line.dropFirst(prefix.count))) {
                        localURL = address
                        widget.desktopReady(address)
                        if let pendingView {
                            self.pendingView = nil
                            switchView(pendingView)
                        } else if openOnReady {
                            openDashboard()
                        }
                        openOnReady = false
                    }
                    print(line)
                }
            } catch {
                NSLog("Orbit runtime output closed: %@", error.localizedDescription)
            }
        }
        runtime.terminationHandler = { process in
            DispatchQueue.main.async {
                if self.stopping {
                    NSApp.reply(toApplicationShouldTerminate: true)
                    return
                }
                if process.terminationStatus != 0 { self.failure() }
                NSApp.terminate(nil)
            }
        }
        do {
            try runtime.run()
        } catch {
            failure()
            NSApp.terminate(nil)
        }
    }

    private func failure() {
        let alert = NSAlert()
        alert.messageText = "Orbit couldn't start"
        alert.informativeText = "Check desktop-error.log in ~/Library/Application Support/Orbit for details."
        alert.runModal()
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(showMac):
            item.state = selected == .mac || linked == nil ? .on : .off
            return localURL != nil && canSwitch
        case #selector(showLinux):
            item.state = selected == .linux && linked != nil ? .on : .off
            item.title = checkingLinux ? "Checking Linux…" : linked?.endpoint.host.map { "Linux · " + $0 } ?? "Linux…"
            return canSwitch
        case #selector(linkLinux):
            item.title = linked == nil ? "Link Linux Server…" : "Manage Linux Link…"
            return canSwitch
        case #selector(openUpdates): return localURL != nil
        default: return true
        }
    }

    @objc func openDashboard() {
        if selected == .linux, linked != nil { showLinux() }
        else if let localURL { NSWorkspace.shared.open(localURL) }
        else { openOnReady = true }
    }

    @objc func openUpdates() {
        if let localURL, let url = URL(string: "#settings/desktop", relativeTo: localURL) {
            NSWorkspace.shared.open(url.absoluteURL)
        }
    }

    @objc func showMac() { switchView(.mac) }
    @objc func showLinux() { switchView(.linux) }
    @objc func linkLinux() { reviewLinux(linked?.endpoint.absoluteString ?? "") }

    private func switchView(_ view: DashboardView) {
        guard canSwitch else { return }
        switch view {
        case .mac:
            guard let localURL else { pendingView = .mac; return }
            guard let connection = WidgetPreferences.discovered(), connection.endpoint == localURL,
                  widget.select(connection, local: true) else { openWidget(); return }
            selected = .mac
            NSWorkspace.shared.open(localURL)
        case .linux:
            guard let linked else { linkLinux(); return }
            connectLinux(linked.endpoint.absoluteString)
        }
    }

    private func reviewLinux(_ address: String, error: String? = nil) {
        guard canSwitch else { return }
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = error == nil ? "Link Orbit on Linux" : "Couldn’t open Linux"
        alert.informativeText = error ?? "Paste the HTTPS link from Settings → Remote access on Linux. Orbit will check the address and switch the dashboard, widget and panel together."
        let field = NSTextField(string: address)
        field.frame.size = NSSize(width: 380, height: 24)
        field.placeholderString = "https://server.example.com"
        field.setAccessibilityLabel("Linux Orbit HTTPS address")
        alert.accessoryView = field
        alert.window.initialFirstResponder = field
        alert.addButton(withTitle: "Link and Open")
        alert.addButton(withTitle: "Cancel")
        if linked != nil && localURL != nil { alert.addButton(withTitle: "Unlink") }
        switch alert.runModal() {
        case .alertFirstButtonReturn:
            connectLinux(field.stringValue)
        case .alertThirdButtonReturn:
            if let localURL, let local = WidgetPreferences.discovered(), local.endpoint == localURL,
               widget.select(local, local: true, forgetRemote: true) {
                selected = .mac
                NSWorkspace.shared.open(localURL)
            }
        default: break
        }
    }

    private func connectLinux(_ address: String) {
        guard canSwitch else { return }
        checkingLinux = true
        Task {
            do {
                let server = try await LinuxServer.verify(address)
                checkingLinux = false
                guard canSwitch, widget.select(server) else {
                    widget.status = "Wait for the current operation to finish, then switch again."
                    openWidget()
                    return
                }
                selected = .linux
                NSWorkspace.shared.open(server.endpoint)
            } catch {
                checkingLinux = false
                reviewLinux(address, error: error.localizedDescription + " Check the address and your Tailscale connection.")
            }
        }
    }

    @objc func openWidget() {
        if settings == nil {
            // Pin the hosting view to a content rectangle. On macOS 27, letting
            // both AppKit and SwiftUI resize the window as status text changes
            // can trigger a recursive constraint update.
            let size = NSSize(width: 398, height: 630)
            let content = NSHostingView(rootView: WidgetSettings(store: widget)
                .frame(width: size.width, height: size.height, alignment: .top))
            content.sizingOptions = []
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                                  styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
            window.contentView = content
            window.title = "Orbit Widget Settings"
            window.isReleasedWhenClosed = false
            window.center()
            window.setFrameAutosaveName("OrbitWidgetSettings")
            settings = window
        }
        NSApp.activate()
        settings?.makeKeyAndOrderFront(nil)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard var link = urls.last, ["orbit-widget", "orbit-desktop"].contains(link.scheme) else { return }
        openOnReady = false
        if let view = DashboardView(link: link) {
            switchView(view)
            return
        }
        if link.absoluteString == "orbit-desktop://link" {
            linkLinux()
            return
        }
        if link.scheme == "orbit-desktop", link.host == "connect",
           let address = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "url" })?.value,
           (try? LinuxServer.endpoint(address)) != nil {
            reviewLinux(address)
            return
        }
        // The extension uses a distinct scheme so older standalone installs cannot intercept a tap.
        if link.scheme == "orbit-desktop" {
            guard var components = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return }
            components.scheme = "orbit-widget"
            guard let normalized = components.url else { return }
            link = normalized
        }
        openWidget()
        widget.open(link)
    }

    @objc func showFolder() {
        let folder = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Orbit")
        NSWorkspace.shared.open(folder)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openDashboard()
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard runtime.isRunning else { return .terminateNow }
        stopping = true
        runtime.terminate()
        return .terminateLater
    }
}

@main struct OrbitDesktop {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = OrbitDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }
}
