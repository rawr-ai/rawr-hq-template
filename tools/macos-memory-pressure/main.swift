import Darwin
import Dispatch
import Foundation

private func output<T: Encodable>(_ value: T) throws {
    var bytes = try jsonEncoder().encode(value)
    bytes.append(0x0a)
    try FileHandle.standardOutput.write(contentsOf: bytes)
}

private func fail(_ error: Error) -> Never {
    FileHandle.standardError.write(Data("macos-memory-pressure: \(error)\n".utf8))
    exit(1)
}

private func identity(_ text: String) throws -> String {
    guard (1...96).contains(text.utf8.count),
          text.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) ||
              (97...122).contains($0) || [45, 46, 95].contains($0) }) else {
        throw ObserverError.invalid("identity must be 1-96 ASCII letters, digits, dots, underscores or hyphens")
    }
    return text
}

private struct NativeReport: Encodable {
    let schemaVersion = 1
    let source = observerSource
    let sourceMode = SourceMode.native
    let hostId: String
    let bootIdentityAvailable: Bool
    let dispatchRegistered: Bool
    let dispatchCallbacks: Int
    let periodicSamples: Int
    let localCheckpointWrites: Int
    let localCheckpointBytesWritten: Int
    let maxCheckpointMicroseconds: UInt64
    let localCheckpointStatus: String
    let maxSampleMicroseconds: UInt64
    let elapsedMilliseconds: UInt64
    let resourceUsage: ObserverUsage?
    let startup: Sample
    let latest: Sample
}

private func native(directory: String, host: String, arguments: [String]) throws {
    var duration: Int?
    var pids = [getpid()]
    var index = 0
    while index < arguments.count {
        guard index + 1 < arguments.count else { throw ObserverError.invalid("missing native option value") }
        switch arguments[index] {
        case "--duration":
            guard duration == nil, let value = Int(arguments[index + 1]), (1...3600).contains(value) else {
                throw ObserverError.invalid("--duration must be once, in 1...3600 seconds")
            }
            duration = value
        case "--pid":
            guard pids.count < 4, let pid = Int32(arguments[index + 1]), pid > 0, !pids.contains(pid) else {
                throw ObserverError.invalid("up to three distinct additional positive PIDs are allowed")
            }
            pids.append(pid)
        default: throw ObserverError.invalid("unknown native option")
        }
        index += 2
    }
    guard let duration else {
        throw ObserverError.invalid("native mode requires --duration in 1...3600 seconds")
    }
    let started = monotonicMilliseconds()
    let boot = bootIdentity()
    let store = try boot.map { _ in try StateStore(directory, writer: true) }
    var observer = try boot.map { try Observer(checkpoint: store?.load(), host: host, boot: $0, mode: .native) }
    let queue = DispatchQueue.main
    let pressure = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: queue)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    let deadline = DispatchSource.makeTimerSource(queue: queue)
    let date = ISO8601DateFormatter()
    date.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    var sampleCost: UInt64 = 0
    var commits = 0
    var bytesWritten = 0
    var commitCost: UInt64 = 0
    var periodic = 0
    var callbacks = 0
    var registered = false
    func sample(_ origin: SampleSource, mask: DispatchSource.MemoryPressureEvent? = nil) -> Sample {
        let start = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)
        let result = nativeSample(origin, date: date, pids: pids, mask: mask)
        sampleCost = max(sampleCost, (clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) - start) / 1_000)
        return result
    }
    func consume(_ sample: Sample) throws {
        if let store, try observer?.observe(sample, nextEpisode: { UUID().uuidString.lowercased() }) == true,
           let state = observer?.checkpoint {
            let start = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)
            bytesWritten += try store.save(state)
            commitCost = max(commitCost, (clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) - start) / 1_000)
            commits += 1
        }
    }
    var latest: Sample?
    pressure.setEventHandler {
        callbacks += 1
        let mask = pressure.data
        guard let signaled = dispatchPressure(mask) else { return }
        if signaled == latest?.pressure && (mask == .normal || mask == .warning || mask == .critical) { return }
        let current = sample(.dispatch, mask: mask)
        latest = current
        do { try consume(current) } catch { fail(error) }
    }
    // Activate before the startup read; handlers cannot run until the main queue starts draining.
    pressure.setRegistrationHandler { registered = true }
    pressure.activate()
    let startup = sample(.startupSnapshot)
    try consume(startup)
    latest = startup
    timer.setEventHandler {
        periodic += 1
        let current = sample(.periodicSnapshot)
        latest = current
        do { try consume(current) } catch { fail(error) }
    }
    timer.schedule(deadline: .now() + .milliseconds(Int(samplingMilliseconds)),
                   repeating: .milliseconds(Int(samplingMilliseconds)), leeway: .seconds(1))
    timer.activate()
    deadline.setEventHandler {
        let report = NativeReport(hostId: host, bootIdentityAvailable: boot != nil,
            dispatchRegistered: registered, dispatchCallbacks: callbacks, periodicSamples: periodic,
            localCheckpointWrites: commits, localCheckpointBytesWritten: bytesWritten,
            maxCheckpointMicroseconds: commitCost,
            localCheckpointStatus: store == nil ? "unavailable_boot_identity" : "persisted",
            maxSampleMicroseconds: sampleCost, elapsedMilliseconds: monotonicMilliseconds() - started,
            resourceUsage: observerUsage(), startup: startup, latest: latest ?? startup)
        do { try output(report) } catch { fail(error) }
        exit(0)
    }
    deadline.schedule(deadline: .now() + .seconds(duration))
    deadline.activate()
    withExtendedLifetime((pressure, timer, deadline, store)) { dispatchMain() }
}

private struct ReplayFrame: Decodable {
    let sample: Sample
    let episodeIdIfOpened: String?

    // The serialized pressure already includes the snapshot. A snapshot may
    // raise the severity of a Dispatch event, but it cannot lower it.
    var consistentSignal: Bool {
        guard sample.source == .dispatch else {
            return sample.dispatchMask == nil &&
                (sample.pressureUnavailable == nil || sample.pressure == .unknown)
        }
        guard let raw = sample.dispatchMask else { return false }
        let mask = DispatchSource.MemoryPressureEvent(rawValue: raw)
        let known: DispatchSource.MemoryPressureEvent = [.normal, .warning, .critical]
        guard mask.isSubset(of: known), let signal = dispatchPressure(mask) else { return false }
        let snapshot = sample.pressureUnavailable == nil ? sample.pressure : nil
        return stronger(snapshot, signal) == sample.pressure
    }
}

private func replay(directory: String, host: String, boot: String, arguments: [String]) throws {
    let crash: CrashPoint?
    if arguments.isEmpty {
        crash = nil
    } else if arguments.count == 2, arguments[0] == "--crash", let point = CrashPoint(rawValue: arguments[1]) {
        crash = point
    } else {
        throw ObserverError.invalid("invalid replay crash point")
    }
    let byteLimit = 128 * 1024
    var data = Data()
    while data.count <= byteLimit, let chunk = try FileHandle.standardInput.read(upToCount: 8192), !chunk.isEmpty {
        data.append(chunk)
    }
    guard data.count <= byteLimit else { throw ObserverError.invalid("fixture exceeds byte limit") }
    let frames = try JSONDecoder().decode([ReplayFrame].self, from: data)
    guard (1...128).contains(frames.count), frames.first?.sample.source == .startupSnapshot else {
        throw ObserverError.invalid("replay needs 1-128 frames beginning with a startup snapshot")
    }
    let date = ISO8601DateFormatter()
    date.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    for (index, frame) in frames.enumerated() {
        let sample = frame.sample
        guard frame.consistentSignal else {
            throw ObserverError.invalid("inconsistent replay pressure signal")
        }
        guard date.date(from: sample.occurredAt) != nil, sample.occurredAt.utf8.count <= 32,
              (0...4).contains(sample.footprintPidsRequested),
              sample.footprints.count <= sample.footprintPidsRequested,
              sample.footprints.allSatisfy({ $0.pid > 0 && UInt64($0.processStartMachTicks) != nil }),
              (sample.pressureUnavailable?.utf8.count ?? 0) <= 64,
              index == 0 || (sample.source != .startupSnapshot &&
                  sample.monotonicMs >= frames[index - 1].sample.monotonicMs) else {
            throw ObserverError.invalid("invalid replay sample or chronology")
        }
        if let id = frame.episodeIdIfOpened { _ = try identity(id) }
    }
    let store = try StateStore(directory, writer: true)
    var observer = try Observer(checkpoint: store.load(), host: host, boot: boot, mode: .synthetic)
    if observer.checkpoint.stateOrigin == .resumed {
        let state = observer.checkpoint
        let latestEvent = state.receipts.last { $0.bootId == boot }
        let committed = max(state.startup?.monotonicMs ?? 0, latestEvent?.evidence.monotonicMs ?? 0)
        guard frames[0].sample.monotonicMs >= committed else {
            throw ObserverError.invalid("replay predates the same-boot checkpoint")
        }
    }
    for (index, frame) in frames.enumerated() {
        let retainedIds = Set(observer.checkpoint.receipts.map(\.episodeId))
        if try observer.observe(frame.sample, nextEpisode: {
            guard let id = frame.episodeIdIfOpened, id.hasPrefix("synthetic-"),
                  !retainedIds.contains(id) else {
                throw ObserverError.invalid("opening a replay episode needs an unused synthetic-* episodeIdIfOpened")
            }
            return id
        }) {
            try store.save(observer.checkpoint, crash: index == frames.count - 1 ? crash : nil)
        }
    }
    if crash != nil { throw ObserverError.invalid("requested crash point did not run: final frame had no commit") }
    try output(observer.checkpoint)
}

private let usage = """
usage:
  macos-memory-pressure native STATE_DIR HOST --duration SECONDS [--pid PID]...
  macos-memory-pressure replay STATE_DIR HOST SYNTHETIC_BOOT [--crash before-rename|after-commit] < fixture.json
  macos-memory-pressure inspect STATE_DIR
"""

umask(0o077)
let arguments = Array(CommandLine.arguments.dropFirst())
do {
    switch arguments.first {
    case "native" where arguments.count >= 3:
        try native(directory: arguments[1], host: identity(arguments[2]), arguments: Array(arguments.dropFirst(3)))
    case "replay" where arguments.count >= 4:
        try replay(directory: arguments[1], host: identity(arguments[2]), boot: identity(arguments[3]),
                   arguments: Array(arguments.dropFirst(4)))
    case "inspect" where arguments.count == 2:
        let store = try StateStore(arguments[1], writer: false)
        guard let checkpoint = try store.load() else { throw ObserverError.invalid("checkpoint missing") }
        try output(checkpoint)
    case "--help": print(usage)
    default: throw ObserverError.invalid(usage)
    }
} catch { fail(error) }
