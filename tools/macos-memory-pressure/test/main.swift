import Darwin
import Dispatch
import Foundation

// Exercise the actual reader and writer in separate processes, including
// abrupt exit on each side of atomic checkpoint replacement.
private struct Frame: Encodable {
    let sample: Sample
    let episodeIdIfOpened: String?

    init(_ second: UInt64, _ pressure: Pressure, id: String? = nil, startup: Bool = false,
         swapouts: UInt64 = 70, pageouts: UInt64 = 200,
         signal: DispatchSource.MemoryPressureEvent? = nil) {
        let date = ISO8601DateFormatter()
        date.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        sample = Sample(
            monotonicMs: second * 1_000,
            occurredAt: date.string(from: Date(timeIntervalSince1970: Double(second))),
            source: startup ? .startupSnapshot : (signal == nil ? .periodicSnapshot : .dispatch),
            pressure: pressure, pressureUnavailable: nil, dispatchMask: signal?.rawValue,
            vm: VM(swapouts: swapouts, pageouts: pageouts, compressorPages: 2, pageSizeBytes: 16_384),
            swapUsedBytes: 0, footprints: [], footprintPidsRequested: 0, observerPid: nil
        )
        episodeIdIfOpened = id
    }
}

private enum Outcome {
    case success
    case refused(String)
    case interrupted
}

private let executable = URL(fileURLWithPath: CommandLine.arguments[1])
private let root = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
private let files = FileManager.default

@discardableResult
private func invoke(_ arguments: [String], _ frames: [Frame] = [],
                    expecting outcome: Outcome = .success) throws -> Data {
    let process = Process()
    let output = Pipe(), errors = Pipe()
    let input = root.appendingPathComponent("frames.json")
    try JSONEncoder().encode(frames).write(to: input)
    let handle = try FileHandle(forReadingFrom: input)
    defer { try? handle.close() }
    process.executableURL = executable
    process.arguments = arguments
    process.standardInput = handle
    process.standardOutput = output
    process.standardError = errors
    try process.run()
    let bytes = output.fileHandleForReading.readDataToEndOfFile()
    let message = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    process.waitUntilExit()
    switch outcome {
    case .success:
        precondition(process.terminationStatus == 0 && message.isEmpty, message)
    case .refused(let reason):
        precondition(process.terminationReason == .exit && process.terminationStatus == 1 &&
                     message.contains(reason) && bytes.isEmpty, "Unexpected refusal: \(message)")
    case .interrupted:
        precondition(process.terminationReason == .uncaughtSignal && process.terminationStatus == SIGKILL)
    }
    return bytes
}

private func replay(_ directory: URL, boot: String = "boot-a") -> [String] {
    ["replay", directory.path, "synthetic-host", boot]
}

private func inspect(_ directory: URL) throws -> Checkpoint {
    let bytes = try invoke(["inspect", directory.path])
    let file = directory.appendingPathComponent("observer.json")
    let written = try Data(contentsOf: file)
    precondition(bytes == written + Data([0x0a]) && written.count <= 64 * 1024)
    for (item, mode) in [(directory, 0o700), (file, 0o600)] {
        let attributes = try files.attributesOfItem(atPath: item.path)
        precondition(attributes[.posixPermissions] as? Int == mode)
    }
    let state = try JSONDecoder().decode(Checkpoint.self, from: bytes)
    precondition(state.sourceMode == .synthetic && state.deliveryStatus == "local_only_no_bus_admission")
    return state
}

private func checkPersistence() throws {
    let directory = root.appendingPathComponent("episodes")
    try invoke(replay(directory), [
        Frame(0, .warning, id: "synthetic-one", startup: true),
        Frame(10, .warning),
        Frame(20, .critical, swapouts: 90, pageouts: 220, signal: .warning)
    ])
    try invoke(replay(directory), [
        Frame(30, .normal, startup: true, swapouts: 90, pageouts: 220),
        Frame(60, .normal, swapouts: 90, pageouts: 30_220),
        Frame(90, .normal, swapouts: 90, pageouts: 30_220),
        Frame(110, .warning, id: "synthetic-two", swapouts: 90, pageouts: 30_220)
    ])
    let state = try inspect(directory)
    let events = state.receipts
    precondition(state.stateOrigin == .resumed && state.activeEpisode?.id == "synthetic-two")
    precondition(events.map(\.eventId) == [
        "synthetic-one:incident", "synthetic-one:escalated",
        "synthetic-one:recovered", "synthetic-two:incident"
    ])
    precondition(events.allSatisfy {
        $0.schemaVersion == 1 && $0.source == "habitat.macos.memory-pressure" && $0.sourceMode == .synthetic &&
        $0.hostId == "synthetic-host" && $0.bootId == "boot-a" &&
        $0.eventId == $0.episodeId + ":" + $0.state.rawValue
    })
    precondition(events.map(\.occurredAt) == [
        "1970-01-01T00:00:00.000Z", "1970-01-01T00:00:20.000Z",
        "1970-01-01T00:01:30.000Z", "1970-01-01T00:01:50.000Z"
    ])
    precondition(events.map(\.severity) == [.warning, .critical, .normal, .warning])
    precondition(events.map { $0.paging?.windowMs } == [nil, 10_000, 30_000, 20_000])
    precondition(events.map { $0.paging?.swapoutPages } == [nil, 20, 0, 0])
    precondition(events.map { $0.paging?.pageoutPages } == [nil, 20, 0, 0])
    precondition(events.map { $0.recoveryPaging?.pageoutPages } == [nil, nil, 30_000, nil])

    // A pre-change checkpoint has a duration but no whole-window counters.
    let path = directory.appendingPathComponent("observer.json")
    let bytes = try Data(contentsOf: path)
    var legacy = try JSONSerialization.jsonObject(with: bytes) as! [String: Any]
    var records = legacy["receipts"] as! [[String: Any]]
    records[2].removeValue(forKey: "recoveryPaging")
    legacy["receipts"] = records
    try JSONSerialization.data(withJSONObject: legacy).write(to: path)
    try invoke(replay(directory, boot: "boot-b"), [
        Frame(0, .critical, id: "synthetic-new-boot", startup: true)
    ])
    let reloaded = try inspect(directory)
    precondition(reloaded.stateOrigin == .bootChanged && reloaded.activeEpisode?.id == "synthetic-new-boot")
    precondition(reloaded.receipts[2].recoveryWindowMs == 60_000 && reloaded.receipts[2].recoveryPaging == nil)
    precondition(reloaded.receipts.first?.bootId == "boot-a" && reloaded.receipts.last?.bootId == "boot-b")
}

private func checkReplacement() throws {
    for point in ["before-rename", "after-commit"] {
        let directory = root.appendingPathComponent(point)
        let warning = [Frame(5, .warning, id: "synthetic-retry", startup: true)]
        try invoke(replay(directory), [Frame(0, .normal, startup: true)])
        try invoke(replay(directory) + ["--crash", point], warning, expecting: .interrupted)
        let saved = try inspect(directory)
        precondition(saved.receipts.count == (point == "before-rename" ? 0 : 1))
        try invoke(replay(directory), warning)
        let retried = try inspect(directory)
        precondition(retried.receipts.map(\.eventId) == ["synthetic-retry:incident"])
        let remaining = try files.contentsOfDirectory(atPath: directory.path)
        precondition(remaining == ["observer.json"])
    }
}

private func checkChronology() throws {
    let directory = root.appendingPathComponent("chronology")
    let opening = Frame(0, .warning, id: "synthetic-warning", startup: true)
    try invoke(replay(directory), [
        opening, Frame(10, .normal), Frame(40, .normal),
        Frame(70, .normal, signal: [.normal, .critical])
    ], expecting: .refused("inconsistent replay pressure signal"))
    precondition(!files.fileExists(atPath: directory.path))

    // Check the last transition as well as the startup time on a later retry.
    try invoke(replay(directory), [
        Frame(0, .normal, startup: true), Frame(100, .warning, id: "synthetic-active")
    ])
    let path = directory.appendingPathComponent("observer.json")
    for stale in [10, 110] as [UInt64] {
        let before = try Data(contentsOf: path)
        try invoke(replay(directory), [
            Frame(stale, .normal, startup: true), Frame(stale + 30, .normal), Frame(stale + 60, .normal)
        ], expecting: .refused("predates the same-boot checkpoint"))
        let after = try Data(contentsOf: path)
        precondition(before == after)
        try invoke(replay(directory), [Frame(120, .warning, startup: true)])
    }
    let state = try inspect(directory)
    precondition(state.receipts.map(\.state) == [.incident])
}

private func checkRefusals() throws {
    let directory = root.appendingPathComponent("invalid")
    let frame = [Frame(0, .normal, startup: true)]
    // The parent is absent so even a faulty duration check cannot start a writer.
    try invoke(["native", directory.appendingPathComponent("never").path, "test"],
               expecting: .refused("--duration"))
    precondition(!files.fileExists(atPath: directory.path))
    try invoke(replay(directory), frame)
    let path = directory.appendingPathComponent("observer.json")
    let saved = try Data(contentsOf: path)
    try invoke(["replay", directory.path, "other-host", "boot-a"], frame,
               expecting: .refused("another host identity or mode"))
    do {
        let writer = try StateStore(directory.path, writer: true)
        try invoke(replay(directory), frame, expecting: .refused("state writer lock"))
        var oversized = try inspect(directory)
        // Force a storage-boundary failure without building a large history.
        oversized.hostId = String(repeating: "x", count: 64 * 1024)
        do {
            try writer.save(oversized)
            preconditionFailure("Accepted an oversized checkpoint")
        } catch ObserverError.invalid("checkpoint exceeds byte limit") {}
        let previous = try inspect(directory)
        precondition(previous.hostId == "synthetic-host")
    }
    try files.setAttributes([.posixPermissions: 0o640], ofItemAtPath: path.path)
    try invoke(["inspect", directory.path], expecting: .refused("private bounded regular file"))
    try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
    let retained = try Data(contentsOf: path)
    precondition(saved == retained)
    let corrupt = Data("{".utf8)
    try corrupt.write(to: path)
    try invoke(replay(directory), frame, expecting: .refused("checkpoint corrupt"))
    let untouched = try Data(contentsOf: path)
    precondition(untouched == corrupt)
}

try checkObserver()
try checkPersistence()
try checkReplacement()
try checkChronology()
try checkRefusals()
print("Memory pressure checks passed using synthetic evidence.")
