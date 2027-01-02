import Darwin
import Foundation

enum MenuState: Equatable {
    enum Access { case owned, borrowed }
    case starting, mounted, ready(Access), checking, refreshing, failed(MenuFailure)
    case draining, changing, stopped, quitting
}

enum MenuChange {
    case state(MenuState)
    case withdrawn, released, settled, reopen, terminated
}

@MainActor
final class MenuSession {
    var onChange: ((MenuChange) -> Void)?
    private(set) var state: MenuState = .starting {
        didSet { onChange?(.state(state)) }
    }
    private(set) var generation: UInt64 = 0

    private var launch: MenuChild?
    private var mountedOwner: String?
    private var pendingBorrow: MenuDestination?
    private var target: MenuDestination?
    private var closed = false

    private var probe: MenuChild?
    private var verified = false
    private var use: ((URL) -> Void)?
    private var quitReply: (() -> Void)?
    private var drain: CheckedContinuation<Bool, Never>?
    private var reservationDirectory: String?
    private(set) var applying = false

    var canRetry: Bool {
        guard case .failed = state, probe == nil else { return false }
        return launch == nil || target != nil
    }

    // Only the helper can report failure after acquiring its startup reservation.
    var canRecover: Bool {
        state == .failed(.startup) && launch == nil && probe == nil
    }

    func start() {
        guard generation == 0 || state == .stopped || canRetry && launch == nil else { return }
        generation += 1
        closed = false
        state = .starting
        guard !closed else { return }
        reservationDirectory = Self.ownerDirectory()
        do {
            launch = try MenuChild(.launch, receive: receive)
        } catch {
            invalidate(.unavailable)
        }
    }

    func retry() {
        guard canRetry else { return }
        if let target {
            check(target, use: nil)
        } else {
            start()
        }
    }

    @discardableResult
    func withVerifiedURL(_ use: @escaping (URL) -> Void) -> Bool {
        guard case .ready = state, let target, launch?.running != false else { return false }
        return check(target, use: use)
    }

    @discardableResult
    private func check(_ target: MenuDestination, use: ((URL) -> Void)?) -> Bool {
        guard probe == nil, !closed, launch?.running != false else { return false }
        self.use = use
        verified = false
        state = use == nil ? .refreshing : .checking
        guard !closed else { return false }
        do {
            probe = try MenuChild(.resolve(target), receive: receive)
            return true
        } catch {
            rejectCheck(.unavailable)
            return false
        }
    }

    private func receive(_ child: MenuChild, _ event: MenuChild.Event) {
        if child === launch {
            switch event {
            case .exited(let clean): launchExited(clean)
            case .frame(let frame) where !closed: launchFrame(frame, child)
            case .eof where !closed && pendingBorrow == nil: invalidate(.unavailable)
            case .failed where !closed: invalidate(.unavailable)
            default: break
            }
        } else if child === probe {
            switch event {
            case .exited(let clean): probeExited(clean)
            case .frame(let frame) where checking: probeFrame(frame)
            case .failed where checking: rejectCheck(.unavailable)
            case .eof where checking && !verified: rejectCheck(.unavailable)
            default: break
            }
        }
    }

    private func launchFrame(_ frame: MenuFrame, _ child: MenuChild) {
        guard pendingBorrow == nil else { invalidate(.unavailable); return }
        switch frame {
        case .mount(let owner) where mountedOwner == nil:
            mountedOwner = owner
            state = .mounted
            guard !closed else { return }
            do {
                try child.acknowledge(owner)
            } catch {
                invalidate(.unavailable)
            }
        case .owned(let destination) where mountedOwner == destination.owner && target == nil && child.running:
            child.ready()
            target = destination
            state = .ready(.owned)
        case .borrowed(let destination) where mountedOwner == nil:
            pendingBorrow = destination
        case .withdrawn(let owner) where mountedOwner == owner:
            invalidate(.unavailable, withdrawn: true)
        case .refused(let failure) where target == nil:
            invalidate(failure)
        default:
            invalidate(.unavailable)
        }
    }

    private func launchExited(_ clean: Bool) {
        let mounted = mountedOwner != nil
        launch = nil
        mountedOwner = nil
        if !closed, clean, let borrowed = pendingBorrow {
            pendingBorrow = nil
            target = borrowed
            state = .ready(.borrowed)
        } else if !closed {
            invalidate(.unavailable)
        } else if !clean, state == .failed(.startup) {
            // A failure frame alone cannot authorize repair after an abnormal exit.
            state = .failed(.unavailable)
        }
        if mounted { onChange?(.released) }
        if let drain {
            self.drain = nil
            drain.resume(returning: clean && state == .draining)
        }
        settle()
    }

    private var checking: Bool {
        state == .checking || state == .refreshing
    }

    private func probeFrame(_ frame: MenuFrame) {
        guard !verified else { rejectCheck(.unavailable); return }
        switch frame {
        case .verified(let destination) where destination == target:
            verified = true
        case .refused(let failure) where failure != .startup:
            rejectCheck(failure)
        default:
            rejectCheck(.stale)
        }
    }

    private func rejectCheck(_ failure: MenuFailure) {
        use = nil
        verified = false
        probe?.stop(pending: true)
        generation += 1
        if launch == nil { target = nil }
        state = .failed(failure)
    }

    private func probeExited(_ clean: Bool) {
        probe = nil
        if closed {
            stopChildren()
        } else if checking, let target {
            if clean && verified && launch?.running != false {
                let action = use
                let current = generation
                use = nil
                state = .ready(launch == nil ? .borrowed : .owned)
                if generation == current, case .ready = state, launch?.running != false {
                    action?(target.url)
                }
            } else {
                rejectCheck(.unavailable)
            }
        }
        settle()
    }

    private func invalidate(_ failure: MenuFailure, withdrawn: Bool = false) {
        closed = true
        generation += 1
        target = nil
        pendingBorrow = nil
        use = nil
        launch?.closeReader()
        stopChildren()
        if withdrawn { onChange?(.withdrawn) }
        state = .failed(failure)
    }

    // Drain a local check before acknowledging detachment of its owner.
    private func stopChildren() {
        if let probe {
            probe.stop(pending: true)
        } else {
            launch?.stop(pending: mountedOwner == nil)
        }
    }

    func changeWhileStopped(generation: UInt64,
                            _ change: @MainActor () async throws -> Void) async rethrows -> Bool {
        guard generation == self.generation, probe == nil,
              canRecover || (state == .ready(.owned) && launch?.running == true) else { return false }
        self.generation += 1
        closed = true
        target = nil
        if launch != nil {
            let clean = await withCheckedContinuation { continuation in
                drain = continuation
                state = .draining
                stopChildren()
            }
            guard state == .draining else { return false }
            guard clean else { state = .failed(.unavailable); return false }
        }

        // The previous helper released its reservation. A competing launch
        // can win that gap, in which case the local change must be refused.
        guard let descriptor = reserveForChange() else {
            state = .failed(.busy)
            return false
        }
        applying = true
        state = .changing
        defer {
            Darwin.close(descriptor)
            applying = false
            if state == .quitting { settle() }
            else { state = .stopped }
        }
        guard state == .changing else { return false }
        try await change()
        return true
    }

    private static func ownerDirectory() -> String? {
        guard let id = Bundle.main.bundleIdentifier, !id.isEmpty, !id.contains("/") else { return nil }
        // Hosted inherits the launch environment, including a trial's TMPDIR.
        let root = ["TMPDIR", "TMP", "TEMP"].compactMap { key -> String? in
            guard let value = getenv(key), let path = String(validatingUTF8: value), !path.isEmpty else {
                return nil
            }
            return path
        }.first ?? "/tmp"
        guard root.hasPrefix("/") else { return nil }
        return (root as NSString).appendingPathComponent("habitat-menu." + id)
    }

    private func reserveForChange() -> Int32? {
        guard let path = reservationDirectory else { return nil }
        let directory = Darwin.open(path, O_DIRECTORY | O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard directory >= 0 else { return nil }
        defer { Darwin.close(directory) }
        var info = stat()
        guard fstat(directory, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o077 == 0 else {
            return nil
        }
        let fd = openat(directory, "owner", O_EXLOCK | O_RDWR | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o077 == 0,
              info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG) else {
            Darwin.close(fd)
            return nil
        }
        return fd
    }

    func quit(reply: @escaping () -> Void) -> Bool {
        guard state != .quitting else { return quitReply == nil }
        closed = true
        generation += 1
        target = nil
        use = nil
        state = .quitting
        guard applying || launch != nil || probe != nil else { return true }
        quitReply = reply
        stopChildren()
        return false
    }

    private func settle() {
        onChange?(.settled)
        guard !applying, launch == nil, probe == nil, let reply = quitReply else { return }
        quitReply = nil
        reply()
    }
}
