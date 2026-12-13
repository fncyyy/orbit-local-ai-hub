import AppKit
import SwiftUI
import Combine

@MainActor final class OrbitDelegate: NSObject, NSApplicationDelegate {
    private let runtime = Process()
    private let pipe = Pipe()
    private var item: NSStatusItem!
    private var stopping = false
    private let widget = WidgetHostStore()
    private let floating = OrbitApp()
    private var connectionUpdates: AnyCancellable?
    private var settings: NSWindow?
    private var openedByWidget = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        floating.createPanel()
        connectionUpdates = widget.$connection.compactMap { $0 }.removeDuplicates().sink { [weak self] connection in
            guard let floating = self?.floating else { return }
            floating.store.follow(connection)
            if floating.panel.isVisible { floating.store.start() }
        }

        let menu = NSMenu()
        menu.addItem(withTitle: "Open Orbit", action: #selector(openDashboard), keyEquivalent: "o").target = self
        menu.addItem(withTitle: "Show Data Folder", action: #selector(showFolder), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Widget Settings…", action: #selector(openWidget), keyEquivalent: ",").target = self
        floating.addPanelItems(to: menu)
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
        if openedByWidget || CommandLine.arguments.contains("--background") { runtime.arguments?.append("--background") }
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
                        widget.desktopReady(address)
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

    @objc func openDashboard() {
        if runtime.isRunning { try? pipe.fileHandleForWriting.write(contentsOf: Data("open\n".utf8)) }
    }

    @objc func openWidget() {
        if settings == nil {
            let controller = NSHostingController(rootView: WidgetSettings(store: widget))
            controller.sizingOptions = [.preferredContentSize, .minSize, .maxSize]
            let window = NSWindow(contentViewController: controller)
            window.title = "Orbit Widget Settings"
            window.styleMask = [.titled, .closable, .miniaturizable]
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
        // The extension uses a distinct scheme so older standalone installs cannot intercept a tap.
        if link.scheme == "orbit-desktop" {
            guard var components = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return }
            components.scheme = "orbit-widget"
            guard let normalized = components.url else { return }
            link = normalized
        }
        openedByWidget = true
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
