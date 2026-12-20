import Foundation

let samplingMilliseconds: UInt64 = 30_000
let maximumGapMilliseconds: UInt64 = 45_000
let recoveryMilliseconds: UInt64 = 60_000
let receiptLimit = 16
let observerSource = "habitat.macos.memory-pressure"

enum SampleSource: String, Codable {
    case startupSnapshot = "startup_snapshot"
    case periodicSnapshot = "periodic_snapshot"
    case dispatch
}

struct VM: Codable {
    let swapouts: UInt64
    let pageouts: UInt64
    let compressorPages: UInt64
    let pageSizeBytes: UInt64
}

struct Footprint: Codable {
    let pid: Int32
    let processStartMachTicks: String
    let physicalFootprintBytes: UInt64
}

struct Sample: Codable {
    let monotonicMs: UInt64
    let occurredAt: String
    let source: SampleSource
    let pressure: Pressure
    let pressureUnavailable: String?
    let dispatchMask: UInt?
    let vm: VM?
    let swapUsedBytes: UInt64?
    let footprints: [Footprint]
    let footprintPidsRequested: Int
    let observerPid: Int32?
}

struct Paging: Codable {
    let windowMs: UInt64
    let swapoutPages: UInt64
    let pageoutPages: UInt64
    let swapoutPagesPerSecond: Double
    let pageoutPagesPerSecond: Double
}

enum Transition: String, Codable {
    case incident, escalated, recovered
}

struct Event: Codable {
    let schemaVersion: Int
    let source: String
    let sourceMode: SourceMode
    let eventId: String
    let hostId: String
    let bootId: String
    let episodeId: String
    let occurredAt: String
    let state: Transition
    let severity: Pressure
    let evidence: Sample
    let paging: Paging?
    let recoveryWindowMs: UInt64?
    let recoveryPaging: Paging?
    let observationLimits: [String]
}

struct Episode: Codable {
    let id: String
    var peak: Pressure
}

enum StateOrigin: String, Codable {
    case missing, resumed
    case bootChanged = "boot_changed"
}

enum SourceMode: String, Codable {
    case native, synthetic
}

struct Checkpoint: Codable {
    var schemaVersion = 1
    let source = observerSource
    var hostId: String
    var bootId: String
    let sourceMode: SourceMode
    var activeEpisode: Episode?
    var startup: Sample?
    var stateOrigin: StateOrigin
    let deliveryStatus = "local_only_no_bus_admission"
    var evictedReceipts: UInt64 = 0
    var receipts: [Event] = []

    enum CodingKeys: String, CodingKey {
        case schemaVersion, source, hostId, bootId, sourceMode, activeEpisode, startup
        case stateOrigin, deliveryStatus, evictedReceipts, receipts
    }
}

enum ObserverError: Error, CustomStringConvertible {
    case invalid(String)
    case io(String, Int32)

    var description: String {
        switch self {
        case .invalid(let reason): return reason
        case .io(let what, let code): return "\(what) (errno \(code))"
        }
    }
}

struct Observer {
    private(set) var checkpoint: Checkpoint
    private var previous: Sample?
    private var recoveryStart: (monotonicMs: UInt64, vm: VM)?

    init(checkpoint: Checkpoint?, host: String, boot: String, mode: SourceMode) throws {
        if var checkpoint {
            guard checkpoint.hostId == host, checkpoint.sourceMode == mode else {
                throw ObserverError.invalid("state belongs to another host identity or mode")
            }
            checkpoint.stateOrigin = checkpoint.bootId == boot ? .resumed : .bootChanged
            if checkpoint.stateOrigin == .bootChanged { checkpoint.activeEpisode = nil }
            checkpoint.bootId = boot
            self.checkpoint = checkpoint
        } else {
            self.checkpoint = Checkpoint(hostId: host, bootId: boot, sourceMode: mode, stateOrigin: .missing)
        }
    }

    private func paging(_ sample: Sample) -> Paging? {
        guard let previous, let old = previous.vm, let now = sample.vm,
              sample.monotonicMs > previous.monotonicMs,
              sample.monotonicMs - previous.monotonicMs <= maximumGapMilliseconds,
              now.pageSizeBytes == old.pageSizeBytes,
              now.swapouts >= old.swapouts, now.pageouts >= old.pageouts else { return nil }
        return paging(from: old, to: now, window: sample.monotonicMs - previous.monotonicMs)
    }

    private func paging(from old: VM, to now: VM, window: UInt64) -> Paging {
        let swapoutPages = now.swapouts - old.swapouts
        let pageoutPages = now.pageouts - old.pageouts
        return Paging(windowMs: window, swapoutPages: swapoutPages, pageoutPages: pageoutPages,
                      swapoutPagesPerSecond: Double(swapoutPages) * 1000 / Double(window),
                      pageoutPagesPerSecond: Double(pageoutPages) * 1000 / Double(window))
    }

    private mutating func append(_ transition: Transition, episode: Episode, sample: Sample,
                                 paging: Paging?, recoveryPaging: Paging? = nil) {
        var limits = ["explicit_pid_sample_not_host_scan", "footprint_does_not_establish_cause",
                      "sampled_evidence_not_continuous_trace"]
        if sample.vm == nil { limits.append("vm_counters_unavailable") }
        if sample.swapUsedBytes == nil { limits.append("swap_occupancy_unavailable") }
        if paging == nil { limits.append("paging_window_unavailable") }
        if sample.footprints.count < sample.footprintPidsRequested { limits.append("partial_footprints") }
        if sample.footprintPidsRequested == 0 { limits.append("footprints_not_requested") }
        if transition == .incident && checkpoint.stateOrigin == .missing && checkpoint.receipts.isEmpty {
            limits.append("prior_episode_identity_unavailable")
        }
        checkpoint.receipts.append(Event(
            schemaVersion: 1, source: observerSource, sourceMode: checkpoint.sourceMode,
            eventId: episode.id + ":" + transition.rawValue,
            hostId: checkpoint.hostId, bootId: checkpoint.bootId, episodeId: episode.id,
            occurredAt: sample.occurredAt, state: transition, severity: sample.pressure,
            evidence: sample, paging: paging, recoveryWindowMs: recoveryPaging?.windowMs,
            recoveryPaging: recoveryPaging, observationLimits: limits
        ))
        if checkpoint.receipts.count > receiptLimit {
            checkpoint.receipts.removeFirst()
            if checkpoint.evictedReceipts < UInt64.max { checkpoint.evictedReceipts += 1 }
        }
    }

    // Returns true only if the durable checkpoint changed; recovery evidence never spans a restart.
    mutating func observe(_ sample: Sample, nextEpisode: () throws -> String) throws -> Bool {
        let startup = sample.source == .startupSnapshot
        if startup {
            checkpoint.startup = sample
            previous = nil
            recoveryStart = nil
        }
        let rate = paging(sample)
        defer { previous = sample }
        switch sample.pressure {
        case .warning, .critical:
            recoveryStart = nil
            if var episode = checkpoint.activeEpisode {
                if sample.pressure == .critical && episode.peak != .critical {
                    episode.peak = .critical
                    checkpoint.activeEpisode = episode
                    append(.escalated, episode: episode, sample: sample, paging: rate)
                    return true
                }
            } else {
                let episode = Episode(id: try nextEpisode(), peak: sample.pressure)
                checkpoint.activeEpisode = episode
                append(.incident, episode: episode, sample: sample, paging: rate)
                return true
            }
        case .unknown:
            recoveryStart = nil
        case .normal:
            if let episode = checkpoint.activeEpisode {
                guard let vm = sample.vm, vm.pageSizeBytes > 0, sample.pressureUnavailable == nil else {
                    recoveryStart = nil
                    return startup
                }
                if let start = recoveryStart, let rate, rate.swapoutPages == 0,
                   previous?.pressure == .normal {
                    let window = sample.monotonicMs - start.monotonicMs
                    if window >= recoveryMilliseconds {
                        let recoveryPaging = paging(from: start.vm, to: vm, window: window)
                        append(.recovered, episode: episode, sample: sample, paging: rate,
                               recoveryPaging: recoveryPaging)
                        checkpoint.activeEpisode = nil
                        recoveryStart = nil
                        return true
                    }
                } else {
                    recoveryStart = (monotonicMs: sample.monotonicMs, vm: vm)
                }
            }
        }
        return startup
    }
}
