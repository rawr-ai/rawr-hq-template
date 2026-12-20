import Dispatch

private func expect(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    guard condition() else { throw ObserverError.invalid("Observer check failed: \(message)") }
}

private func counters(swapouts: UInt64 = 70, pageouts: UInt64 = 200,
                      pageSizeBytes: UInt64 = 16_384) -> VM {
    VM(swapouts: swapouts, pageouts: pageouts, compressorPages: 1_000, pageSizeBytes: pageSizeBytes)
}

private func frame(_ seconds: UInt64, pressure: Pressure = .normal, vm: VM? = counters(),
                   source: SampleSource = .periodicSnapshot, pressureUnavailable: String? = nil,
                   dispatchMask: UInt? = nil) -> Sample {
    Sample(monotonicMs: seconds * 1_000, occurredAt: "2026-01-01T00:00:00.000Z", source: source,
           pressure: pressure, pressureUnavailable: pressureUnavailable, dispatchMask: dispatchMask, vm: vm,
           swapUsedBytes: 9 * 1_024 * 1_024 * 1_024, footprints: [], footprintPidsRequested: 0,
           observerPid: nil)
}

private let fixtureEpisode = "synthetic-observer"

private func newObserver(_ checkpoint: Checkpoint? = nil) throws -> Observer {
    try Observer(checkpoint: checkpoint, host: "test-host", boot: "test-boot", mode: .synthetic)
}

@discardableResult
private func feed(_ observer: inout Observer, _ sample: Sample, episode: String = fixtureEpisode) throws -> Bool {
    try observer.observe(sample, nextEpisode: { episode })
}

private func expectActive(_ observer: Observer, _ context: String) throws {
    try expect(observer.checkpoint.activeEpisode?.id == fixtureEpisode, "\(context): original episode stays active")
    try expect(observer.checkpoint.receipts.map(\.state) == [.incident], "\(context): no premature transition")
}

private func recoveredEvent(_ observer: Observer, _ context: String, windowMs: UInt64 = 60_000) throws -> Event {
    try expect(observer.checkpoint.activeEpisode == nil, "\(context): episode cleared")
    try expect(observer.checkpoint.receipts.map(\.state) == [.incident, .recovered], "\(context): exactly one recovery")
    guard let event = observer.checkpoint.receipts.last else { throw ObserverError.invalid("missing recovery") }
    try expect(event.episodeId == fixtureEpisode, "\(context): episode identity preserved")
    try expect(event.recoveryWindowMs == windowMs, "\(context): full duration of fresh evidence")
    return event
}

private func expectPaging(_ paging: Paging?, window: UInt64, pageouts: UInt64, _ context: String) throws {
    guard let paging else { throw ObserverError.invalid("\(context): paging evidence missing") }
    try expect(paging.windowMs == window, "\(context): window")
    try expect(paging.swapoutPages == 0 && paging.swapoutPagesPerSecond == 0, "\(context): swapouts and rate")
    try expect(paging.pageoutPages == pageouts, "\(context): pageout delta")
    try expect(paging.pageoutPagesPerSecond == Double(pageouts) * 1_000 / Double(window), "\(context): pageout rate")
}

private func activeObserver() throws -> Observer {
    var observer = try newObserver()
    try feed(&observer, frame(0, pressure: .warning, source: .startupSnapshot))
    try feed(&observer, frame(10))
    try feed(&observer, frame(40))
    try expectActive(observer, "initial normal history")
    return observer
}

func checkObserver() throws {
    let masks: [(DispatchSource.MemoryPressureEvent, Pressure?)] = [
        ([], nil), (.normal, .normal), (.warning, .warning), (.critical, .critical),
        ([.normal, .warning], .warning), ([.warning, .critical], .critical),
        ([.normal, .warning, .critical], .critical)
    ]
    for (mask, expected) in masks {
        try expect(dispatchPressure(mask) == expected, "dispatch priority for mask \(mask.rawValue)")
    }
    let combinations: [(Pressure?, Pressure?, Pressure)] = [
        (nil, nil, .unknown), (nil, .normal, .normal), (.unknown, .normal, .normal),
        (.normal, .warning, .warning), (.normal, .critical, .critical), (.warning, .critical, .critical)
    ]
    for (first, second, expected) in combinations {
        try expect(stronger(first, second) == expected && stronger(second, first) == expected,
                   "pressure priority for \(String(describing: first)), \(String(describing: second))")
    }

    var healthy = try newObserver()
    try feed(&healthy, frame(0, source: .startupSnapshot))
    try feed(&healthy, frame(30))
    try feed(&healthy, frame(60))
    try expect(healthy.checkpoint.activeEpisode == nil && healthy.checkpoint.receipts.isEmpty,
               "9 GiB of historic swap occupancy alone opens no incident")

    let histories: [([UInt64], UInt64)] = [
        ([200, 30_200, 30_200, 30_200], 0),
        ([200, 200, 30_200, 30_200], 30_000)
    ]
    for (pageouts, recoveryPageouts) in histories {
        var observer = try newObserver()
        try feed(&observer, frame(0, pressure: .warning, vm: counters(pageouts: pageouts[0]), source: .startupSnapshot))
        let incident = observer.checkpoint.receipts.first
        try expect(incident?.state == .incident && incident?.recoveryPaging == nil && incident?.recoveryWindowMs == nil,
                   "incident carries no recovery evidence")
        try feed(&observer, frame(10, vm: counters(pageouts: pageouts[1])))
        try feed(&observer, frame(40, vm: counters(pageouts: pageouts[2])))
        try expectActive(observer, "paired history")
        try feed(&observer, frame(70, vm: counters(pageouts: pageouts[3])))
        let recovered = try recoveredEvent(observer, "paired history")
        try expectPaging(recovered.paging, window: 30_000, pageouts: 0, "last interval")
        try expectPaging(recovered.recoveryPaging, window: 60_000, pageouts: recoveryPageouts, "recovery interval")
    }

    // The threshold can fall between samples. Count both intervals, including
    // the last 90 pageouts, and divide by the actual 75-second duration.
    var irregular = try newObserver()
    try feed(&irregular, frame(0, pressure: .warning, source: .startupSnapshot))
    try feed(&irregular, frame(10, vm: counters(pageouts: 300)))
    try feed(&irregular, frame(55, vm: counters(pageouts: 360)))
    try expectActive(irregular, "exactly 45 seconds between samples")
    try feed(&irregular, frame(85, vm: counters(pageouts: 450)))
    let complete = try recoveredEvent(irregular, "irregular intervals", windowMs: 75_000)
    try expectPaging(complete.paging, window: 30_000, pageouts: 90, "nonzero last interval")
    try expectPaging(complete.recoveryPaging, window: 75_000, pageouts: 150, "both intervals")

    // Each break occurs after 30 seconds of normal evidence. Only a valid normal sample can start a new interval.
    let breaks: [(name: String, sample: Sample, anchor: UInt64, resumedVM: VM)] = [
        ("missing counters", frame(70, vm: nil), 100, counters()),
        ("unknown pressure", frame(70, pressure: .unknown), 100, counters()),
        ("normal dispatch with unavailable snapshot",
         frame(70, source: .dispatch, pressureUnavailable: "sysctl_errno_1",
               dispatchMask: DispatchSource.MemoryPressureEvent.normal.rawValue), 100, counters()),
        ("zero page size", frame(70, vm: counters(pageSizeBytes: 0)), 100, counters()),
        ("46-second gap", frame(86), 86, counters()),
        ("pageout counter reset", frame(70, vm: counters(pageouts: 100)), 70, counters(pageouts: 100)),
        ("swapout counter reset", frame(70, vm: counters(swapouts: 69)), 70, counters(swapouts: 69)),
        ("page size changed", frame(70, vm: counters(pageSizeBytes: 4_096)), 70, counters(pageSizeBytes: 4_096)),
        ("new swapout", frame(70, vm: counters(swapouts: 71)), 70, counters(swapouts: 71)),
        ("pressure relapse", frame(70, pressure: .warning), 100, counters())
    ]
    for item in breaks {
        var observer = try activeObserver()
        try feed(&observer, item.sample)
        try expectActive(observer, item.name)
        let firstRecovery = item.anchor + 60
        let nextSample = item.sample.monotonicMs / 1_000 + 30
        for second in stride(from: nextSample, to: firstRecovery, by: 30) {
            try feed(&observer, frame(second, vm: item.resumedVM))
            try expectActive(observer, "\(item.name) at \(second)s")
        }
        try feed(&observer, frame(firstRecovery - 1, vm: item.resumedVM))
        try expectActive(observer, "\(item.name) after 59 seconds")
        try feed(&observer, frame(firstRecovery, vm: item.resumedVM))
        let recovered = try recoveredEvent(observer, item.name)
        try expectPaging(recovered.recoveryPaging, window: 60_000, pageouts: 0, item.name)
    }

    let beforeRestart = try activeObserver()
    var resumed = try newObserver(beforeRestart.checkpoint)
    try feed(&resumed, frame(70, source: .startupSnapshot))
    try expectActive(resumed, "restart")
    try feed(&resumed, frame(100))
    try expectActive(resumed, "30 seconds after restart")
    try feed(&resumed, frame(130))
    let afterRestart = try recoveredEvent(resumed, "restart")
    try expectPaging(afterRestart.recoveryPaging, window: 60_000, pageouts: 0, "restart")

    var bounded = try newObserver()
    var expectedIds: [String] = []
    for index in 0..<9 {
        let episode = "synthetic-\(index)"
        let second = UInt64(index * 100)
        let source: SampleSource = index == 0 ? .startupSnapshot : .periodicSnapshot
        try feed(&bounded, frame(second, pressure: .warning, source: source), episode: episode)
        try feed(&bounded, frame(second + 10))
        try feed(&bounded, frame(second + 40))
        try feed(&bounded, frame(second + 70))
        expectedIds += [episode + ":incident", episode + ":recovered"]
        try expect(bounded.checkpoint.receipts.count <= 16, "receipt bound after episode \(index)")
    }
    try expect(bounded.checkpoint.receipts.map(\.eventId) == Array(expectedIds.suffix(16)), "oldest receipts evicted in order")
    try expect(bounded.checkpoint.evictedReceipts == 2, "two of eighteen receipts evicted")
}
