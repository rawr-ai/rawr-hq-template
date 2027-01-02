import AppKit
import Darwin

@MainActor
private final class Trial {
    private let action: URL
    private let holdChange: URL
    private let events: FileHandle
    private var sequence: UInt64 = 0
    private var previous: MenuState?
    private var armed: UInt64?
    private var consumeReopen = false

    init() throws {
        let args = CommandLine.arguments
        let slot: String
        if let index = args.firstIndex(of: "--trial-slot") {
            guard index + 1 < args.count, ["A", "B"].contains(args[index + 1]) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            slot = args[index + 1]
        } else {
            slot = "A"
        }
        let directory = Bundle.main.bundleURL.resolvingSymlinksInPath()
            .deletingLastPathComponent().appendingPathComponent("trial")
        // Keep the private child lock and all trial state inside this moved installation.
        guard try directory.resourceValues(forKeys: [.volumeIsInternalKey]).volumeIsInternal == true,
              setenv("TMPDIR", directory.path, 1) == 0 else { throw CocoaError(.fileWriteUnknown) }
        action = directory.appendingPathComponent(slot + ".action")
        holdChange = directory.appendingPathComponent("hold-change")
        let path = directory.appendingPathComponent(slot + ".events").path
        let fd = Darwin.open(path, O_CREAT | O_WRONLY | O_APPEND | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        events = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    func record(_ marker: String) {
        try? events.write(contentsOf: Data((marker + "\n").utf8))
    }

    func observe(_ change: MenuChange, host: HabitatMenuBar) {
        switch change {
        case .reopen: record("reopen")
        case .withdrawn: record("withdrawn")
        case .released: record("released")
        case .terminated: record("terminated")
        case .settled:
            if host.canRecover { record("recoverable") }
            if host.state == .failed(.stale), host.menu.item(withTitle: "Retry")?.isEnabled == true {
                record("retry-ready")
            }
        case .state(let state):
            switch state {
            case .starting: record("starting")
            case .mounted: record("mount")
            case .ready(let access):
                if previous == .refreshing { record("refreshed") }
                else if previous != .checking { record(access == .owned ? "owned" : "borrowed") }
            case .checking: record("checking")
            case .refreshing: record("refreshing")
            case .draining: record("draining")
            case .changing: break
            case .stopped: record("stopped")
            case .failed(let failure):
                record("reason-" + failure.rawValue)
                record("refused")
            case .quitting: record("quitting")
            }
            previous = state
        }
    }

    func reopen() -> Bool {
        guard consumeReopen else { return false }
        consumeReopen = false
        record("consumed")
        return true
    }

    private func change(_ host: HabitatMenuBar, generation: UInt64) {
        Task { @MainActor in
            let applied = await host.changeWhileStopped(generation: generation) {
                record("changing")
                let deadline = ProcessInfo.processInfo.systemUptime + 5
                while FileManager.default.fileExists(atPath: holdChange.path),
                      ProcessInfo.processInfo.systemUptime < deadline {
                    try? await Task.sleep(for: .milliseconds(50))
                }
                record("applied")
            }
            if applied { host.start() }
            else { record("refused-change") }
        }
    }

    func dispatch(_ host: HabitatMenuBar) {
        guard let handle = try? FileHandle(forReadingFrom: action) else { return }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: 64), data.count < 64,
              var line = String(data: data, encoding: .utf8) else { return }
        if line.last == "\n" { line.removeLast() }
        let fields = line.split(separator: " ", omittingEmptySubsequences: false)
        let commands = ["open": "Open", "retry": "Retry", "quit": "Quit"]
        guard fields.count == 2, fields[0].utf8.allSatisfy({ (48...57).contains($0) }),
              let next = UInt64(fields[0]), next > sequence else { return }
        sequence = next
        switch fields[1] {
        case "arm":
            armed = host.generation
            record("armed")
            return
        case "confirm":
            guard let generation = armed else { record("refused-change"); return }
            armed = nil
            change(host, generation: generation)
            return
        case "change":
            change(host, generation: host.generation)
            return
        case "consume":
            consumeReopen = true
            record("consume-ready")
            return
        default: break
        }
        guard let title = commands[String(fields[1])] else { return }
        let menu = host.menu
        guard let item = menu.item(withTitle: title), item.isEnabled else {
            record("disabled")
            return
        }
        menu.performActionForItem(at: menu.index(of: item))
    }
}

@main
struct HabitatMenuTrial {
    @MainActor static func main() throws {
        let trial = try Trial()
        _ = NSApplication.shared
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.isVisible = false
        let host = HabitatMenuBar(productName: "Habitat Menu Trial", statusItem: item) { url in
            trial.record("opened " + url.absoluteString)
            return true
        }
        host.onChange = { [weak host] change in
            if let host { trial.observe(change, host: host) }
        }
        host.onReopen = { trial.reopen() }
        trial.record("shell")
        let timer = Timer(timeInterval: 0.05, repeats: true) { [weak host] _ in
            MainActor.assumeIsolated {
                if let host { trial.dispatch(host) }
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        host.run()
    }
}
