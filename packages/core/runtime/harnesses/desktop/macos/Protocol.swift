import AppKit
import Darwin

enum MenuFailure: String, Decodable {
    case unavailable, incompatible, busy, stale, startup
}

struct MenuDestination: Equatable {
    let owner: String
    let url: URL

    init(owner: String, origin: String) throws {
        let prefix = "http://127.0.0.1:"
        guard origin.hasPrefix(prefix), let port = UInt16(origin.dropFirst(prefix.count)),
              port >= 1024, origin == prefix + String(port), let url = URL(string: origin) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        self.owner = owner
        self.url = url
    }
}

enum MenuFrame: Decodable {
    case mount(String)
    case owned(MenuDestination)
    case withdrawn(String)
    case borrowed(MenuDestination)
    case verified(MenuDestination)
    case refused(MenuFailure)

    // A dynamic key keeps unknown fields visible to allKeys.
    private struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init?(intValue: Int) { return nil }
        init(stringValue: String) { self.stringValue = stringValue }
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Key.self)
        let names = Set(fields.allKeys.map(\.stringValue))
        let invalid = CocoaError(.fileReadCorruptFile)
        guard try fields.decode(Int.self, forKey: Key(stringValue: "v")) == 1 else { throw invalid }
        let kind = try fields.decode(String.self, forKey: Key(stringValue: "kind"))
        if kind == "refused" {
            guard names == ["v", "kind", "code"] else { throw invalid }
            self = .refused(try fields.decode(MenuFailure.self, forKey: Key(stringValue: "code")))
            return
        }

        let owner = try fields.decode(String.self, forKey: Key(stringValue: "owner"))
        guard let id = UUID(uuidString: owner), id.uuidString.lowercased() == owner,
              id.uuid.6 >> 4 == 4, id.uuid.8 >> 6 == 2 else { throw invalid }
        if kind == "mount" || kind == "withdrawn" {
            guard names == ["v", "kind", "owner"] else { throw invalid }
            self = kind == "mount" ? .mount(owner) : .withdrawn(owner)
            return
        }

        guard names == ["v", "kind", "owner", "origin"] else { throw invalid }
        let origin = try fields.decode(String.self, forKey: Key(stringValue: "origin"))
        let destination = try MenuDestination(owner: owner, origin: origin)
        switch kind {
        case "owned": self = .owned(destination)
        case "borrowed": self = .borrowed(destination)
        case "verified": self = .verified(destination)
        default: throw invalid
        }
    }
}

@MainActor
final class MenuChild {
    enum Command {
        case launch
        case resolve(MenuDestination)
    }

    enum Event {
        case frame(MenuFrame)
        case eof
        case failed
        case exited(Bool)
    }

    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let receive: (MenuChild, Event) -> Void
    private var reader: DispatchSourceRead?
    private var timer: Timer?
    private var line: [UInt8] = []
    private var stopping = false
    private var eof = false

    var running: Bool { process.isRunning }

    init(_ command: Command, receive: @escaping (MenuChild, Event) -> Void) throws {
        self.receive = receive
        let fd = output.fileHandleForReading.fileDescriptor
        let writer = input.fileHandleForWriting.fileDescriptor
        guard fcntl(fd, F_SETFL, O_NONBLOCK) != -1,
              fcntl(writer, F_SETFL, O_NONBLOCK) != -1,
              fcntl(writer, F_SETNOSIGPIPE, 1) != -1 else { throw CocoaError(.fileReadUnknown) }

        process.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/Hosted")
        let timeout: TimeInterval
        switch command {
        case .launch:
            process.arguments = ["launch"]
            timeout = 15
        case .resolve(let target):
            process.arguments = ["resolve", target.owner, target.url.absoluteString]
            timeout = 6
        }
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] _ in
            // AppKit runs a nested modal loop while waiting for deferred Quit.
            // Completion must work even when Quit came from a menu timer.
            let loop = CFRunLoopGetMain()!
            let modes = [RunLoop.Mode.common.rawValue, RunLoop.Mode.modalPanel.rawValue]
            CFRunLoopPerformBlock(loop, modes as CFArray) {
                MainActor.assumeIsolated { self?.finish() }
            }
            CFRunLoopWakeUp(loop)
        }
        try process.run()
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        source.setEventHandler { [weak self] in self?.readFrames() }
        source.setCancelHandler { [output] in try? output.fileHandleForReading.close() }
        reader = source
        source.resume()
        schedule(after: timeout) { $0.fail() }
    }

    func acknowledge(_ owner: String) throws {
        try input.fileHandleForWriting.write(contentsOf: Data("mounted \(owner)\n".utf8))
    }

    func ready() {
        timer?.invalidate()
        timer = nil
    }

    func stop(pending: Bool) {
        guard !stopping else { return }
        stopping = true
        ready()
        closeReader()
        try? input.fileHandleForWriting.close()
        if pending && running {
            schedule(after: 2) { child in
                if child.running { child.process.terminate() }
            }
        }
    }

    private func schedule(after interval: TimeInterval, _ action: @escaping @MainActor (MenuChild) -> Void) {
        let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                if let self { action(self) }
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        RunLoop.main.add(timer, forMode: .modalPanel)
        self.timer = timer
    }

    private func readFrames() {
        var chunk = [UInt8](repeating: 0, count: 1025)
        while reader != nil {
            let count = chunk.withUnsafeMutableBytes {
                Darwin.read(output.fileHandleForReading.fileDescriptor, $0.baseAddress, $0.count)
            }
            if count == 0 {
                closeReader()
                eof = line.isEmpty
                receive(self, eof ? .eof : .failed)
                return
            }
            if count < 0 {
                if errno == EINTR { continue }
                if errno != EAGAIN { fail() }
                return
            }
            for (index, byte) in chunk.prefix(count).enumerated() {
                if byte != 10 {
                    guard line.count < 1024 else { fail(); return }
                    line.append(byte)
                    continue
                }
                guard !line.contains(0), String(bytes: line, encoding: .utf8) != nil,
                      let frame = try? JSONDecoder().decode(MenuFrame.self, from: Data(line)) else {
                    fail()
                    return
                }
                // The helper must wait for the mount acknowledgment before
                // sending more data. A second frame already here cannot qualify.
                if case .mount = frame, index + 1 != count {
                    fail()
                    return
                }
                line.removeAll(keepingCapacity: true)
                receive(self, .frame(frame))
                if reader == nil { return }
            }
        }
    }

    func closeReader() {
        reader?.cancel()
        reader = nil
    }

    private func fail() {
        closeReader()
        receive(self, .failed)
    }

    private func finish() {
        // An exit may reach the run loop before the pipe's read event.
        readFrames()
        closeReader()
        ready()
        try? input.fileHandleForWriting.close()
        // A requested stop has already closed the reader. Normal replies still
        // require a complete stream as well as a successful process exit.
        let clean = (stopping || eof) && process.terminationReason == .exit && process.terminationStatus == 0
        receive(self, .exited(clean))
    }
}
