import AppKit

@MainActor
final class HabitatMenuBar: NSObject, NSApplicationDelegate {
    let menu = NSMenu()
    var onChange: ((MenuChange) -> Void)?
    var onReopen: (() -> Bool)?
    var state: MenuState { session.state }
    var generation: UInt64 { session.generation }
    var canRecover: Bool { session.canRecover }

    private let session = MenuSession()
    private let item: NSStatusItem
    private let openURL: (URL) -> Bool
    private let status = NSMenuItem()
    private let openItem = NSMenuItem()
    private let retryItem = NSMenuItem()
    private let quitItem = NSMenuItem()

    init(productName: String? = nil, statusItem: NSStatusItem? = nil,
         open: @escaping (URL) -> Bool = { NSWorkspace.shared.open($0) }) {
        _ = NSApplication.shared
        item = statusItem ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        openURL = open
        super.init()

        let name = productName
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String
            ?? ProcessInfo.processInfo.processName
        item.button?.title = name
        item.button?.setAccessibilityLabel(name)
        menu.autoenablesItems = false
        status.isEnabled = false
        menu.addItem(status)
        for (command, title, action) in [
            (openItem, "Open", #selector(HabitatMenuBar.open)),
            (retryItem, "Retry", #selector(retry)),
            (quitItem, "Quit", #selector(quit))
        ] {
            command.title = title
            command.target = self
            command.action = action
            menu.addItem(command)
        }
        item.menu = menu
        session.onChange = { [weak self] change in
            self?.updateMenu()
            self?.onChange?(change)
        }
        updateMenu()
    }

    func run() {
        let app = NSApplication.shared
        app.delegate = self
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(self) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        session.start()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard state != .quitting else { return false }
        onChange?(.reopen)
        if onReopen?() != true { open() }
        return false
    }

    // The callback is invoked on the main actor only after a fresh read-only
    // verification. Call again after a dialog instead of retaining an address.
    @discardableResult
    func withVerifiedURL(_ use: @escaping (URL) -> Void) -> Bool {
        session.withVerifiedURL(use)
    }

    // Capture the generation before asking for confirmation. The callback
    // holds the app reservation only while it runs. Restart is always explicit.
    func changeWhileStopped(generation: UInt64,
                            _ change: @MainActor () async throws -> Void) async rethrows -> Bool {
        try await session.changeWhileStopped(generation: generation, change)
    }

    @discardableResult
    func start() -> Bool {
        guard state == .stopped else { return false }
        session.start()
        return true
    }

    @objc private func open() {
        withVerifiedURL { [weak self] url in
            guard let self, !openURL(url) else { return }
            status.title = "Could not open the browser. Try Open again."
        }
    }

    @objc private func retry() {
        session.retry()
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if session.applying {
            // A suspended main-actor callback needs the ordinary event loop.
            // Reissue Quit after the callback settles and releases the lock.
            _ = session.quit { sender.terminate(nil) }
            return .terminateCancel
        }
        return session.quit { sender.reply(toApplicationShouldTerminate: true) } ? .terminateNow : .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        NSStatusBar.system.removeStatusItem(item)
        onChange?(.terminated)
    }

    private func updateMenu() {
        openItem.isEnabled = false
        retryItem.isEnabled = session.canRetry
        quitItem.isEnabled = state != .quitting
        switch state {
        case .starting: status.title = "Starting…"
        case .mounted: status.title = "Waiting for the app…"
        case .ready:
            status.title = "Ready"
            openItem.isEnabled = true
        case .checking: status.title = "Checking the address…"
        case .refreshing: status.title = "Checking the connection…"
        case .failed(let failure):
            guard session.canRetry else { status.title = "Waiting for shutdown…"; return }
            switch failure {
            case .unavailable: status.title = "Unavailable. Choose Retry."
            case .incompatible: status.title = "Incompatible version. Choose Retry."
            case .busy: status.title = "Busy. Choose Retry."
            case .stale: status.title = "Connection changed. Choose Retry."
            case .startup: status.title = "Could not start. Choose Retry."
            }
        case .draining, .quitting: status.title = "Stopping…"
        case .changing: status.title = "Applying changes…"
        case .stopped: status.title = "Stopped"
        }
    }
}
