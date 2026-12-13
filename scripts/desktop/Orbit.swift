import AppKit

final class OrbitDelegate: NSObject, NSApplicationDelegate {
    private let runtime = Process()
    private let pipe = Pipe()
    private var item: NSStatusItem!
    private var stopping = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        menu.addItem(withTitle: "Open Orbit", action: #selector(openDashboard), keyEquivalent: "o").target = self
        menu.addItem(withTitle: "Show Data Folder", action: #selector(showFolder), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Open Session Widget", action: #selector(openWidget), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Open Floating Panel", action: #selector(openPanel), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Orbit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let main = NSMenu()
        let appMenu = NSMenuItem()
        main.addItem(appMenu)
        appMenu.submenu = menu
        NSApp.mainMenu = main
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = NSImage(systemSymbolName: "circle.hexagongrid", accessibilityDescription: "Orbit")
        item.button?.toolTip = "Orbit"
        item.menu = menu.copy() as? NSMenu

        runtime.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("node")
        runtime.arguments = [Bundle.main.resourceURL!.appendingPathComponent("scripts/desktop/launch.mjs").path, "--managed"]
        if CommandLine.arguments.contains("--no-browser") { runtime.arguments?.append("--no-browser") }
        if CommandLine.arguments.contains("--background") { runtime.arguments?.append("--background") }
        runtime.standardInput = pipe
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

    @objc func openWidget() { openCompanion("Orbit Widgets") }
    @objc func openPanel() { openCompanion("Orbit Panel") }

    private func openCompanion(_ name: String) {
        let app = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/\(name).app")
        NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration())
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

let app = NSApplication.shared
let delegate = OrbitDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
