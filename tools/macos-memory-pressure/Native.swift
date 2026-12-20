import Darwin
import Dispatch
import Foundation

enum Pressure: String, Codable {
    case normal, warning, critical, unknown
}

struct Readout<T> {
    let value: T?
    let unavailable: String?
}

func readInteger(_ name: String) -> Readout<Int32> {
    var value: Int32 = 0
    var size = MemoryLayout.size(ofValue: value)
    if sysctlbyname(name, &value, &size, nil, 0) != 0 {
        return Readout(value: nil, unavailable: "sysctl_errno_\(errno)")
    }
    guard size == MemoryLayout.size(ofValue: value) else {
        return Readout(value: nil, unavailable: "unexpected_sysctl_size")
    }
    return Readout(value: value, unavailable: nil)
}

func pressureSnapshot() -> Readout<Pressure> {
    let raw = readInteger("kern.memorystatus_vm_pressure_level")
    switch raw.value {
    case 1: return Readout(value: .normal, unavailable: nil)
    case 2: return Readout(value: .warning, unavailable: nil)
    case 4: return Readout(value: .critical, unavailable: nil)
    case nil: return Readout(value: nil, unavailable: raw.unavailable)
    default: return Readout(value: nil, unavailable: "unrecognized_pressure_level")
    }
}

func bootIdentity() -> String? {
    var bytes = [CChar](repeating: 0, count: 64)
    var size = bytes.count
    if sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0) == 0,
       size > 0, size <= bytes.count, bytes[size - 1] == 0,
       let uuid = UUID(uuidString: String(cString: bytes)) {
        return "uuid:" + uuid.uuidString.lowercased()
    }
    // kern.boottime moves when the wall clock is stepped; it is not a stable episode namespace.
    return nil
}

func monotonicMilliseconds() -> UInt64 {
    clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) / 1_000_000
}

struct ObserverUsage: Encodable {
    let cpuUserSeconds: Double
    let cpuSystemSeconds: Double
    let maxResidentBytes: Int
}

func observerUsage() -> ObserverUsage? {
    var usage = rusage()
    guard getrusage(RUSAGE_SELF, &usage) == 0 else { return nil }
    func seconds(_ time: timeval) -> Double {
        Double(time.tv_sec) + Double(time.tv_usec) / 1_000_000
    }
    return ObserverUsage(cpuUserSeconds: seconds(usage.ru_utime), cpuSystemSeconds: seconds(usage.ru_stime),
                         maxResidentBytes: usage.ru_maxrss)
}

func vmCounters() -> (swapouts: UInt64, pageouts: UInt64, compressorPages: UInt64)? {
    var info = vm_statistics64_data_t()
    let expected = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.stride)
    var count = expected
    let host = mach_host_self()
    defer { mach_port_deallocate(mach_task_self_, host) }
    let result = withUnsafeMutablePointer(to: &info) { pointer in
        pointer.withMemoryRebound(to: integer_t.self, capacity: Int(expected)) {
            host_statistics64(host, HOST_VM_INFO64, $0, &count)
        }
    }
    guard result == KERN_SUCCESS, count == expected else { return nil }
    return (info.swapouts, info.pageouts, UInt64(info.compressor_page_count))
}

func swapOccupancyBytes() -> UInt64? {
    var value = xsw_usage()
    var size = MemoryLayout.size(ofValue: value)
    guard sysctlbyname("vm.swapusage", &value, &size, nil, 0) == 0,
          size == MemoryLayout.size(ofValue: value) else { return nil }
    return value.xsu_used
}

func footprint(_ pid: Int32) -> Footprint? {
    var info = rusage_info_v2()
    let result = withUnsafeMutablePointer(to: &info) { pointer in
        pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
            proc_pid_rusage(pid, RUSAGE_INFO_V2, $0)
        }
    }
    guard result == 0, info.ri_proc_start_abstime > 0 else { return nil }
    return Footprint(pid: pid, processStartMachTicks: String(info.ri_proc_start_abstime),
                     physicalFootprintBytes: info.ri_phys_footprint)
}

func dispatchPressure(_ mask: DispatchSource.MemoryPressureEvent) -> Pressure? {
    if mask.contains(.critical) { return .critical }
    if mask.contains(.warning) { return .warning }
    if mask.contains(.normal) { return .normal }
    return nil
}

func stronger(_ first: Pressure?, _ second: Pressure?) -> Pressure {
    let candidates = [first, second]
    return [Pressure.critical, .warning, .normal].first { candidates.contains($0) } ?? .unknown
}

func nativeSample(_ source: SampleSource, date: ISO8601DateFormatter, pids: [Int32],
                  mask: DispatchSource.MemoryPressureEvent? = nil) -> Sample {
    let timestamp = monotonicMilliseconds()
    let wallTime = date.string(from: Date())
    let snapshot = pressureSnapshot()
    let vm = vmCounters().map {
        VM(swapouts: $0.swapouts, pageouts: $0.pageouts, compressorPages: $0.compressorPages,
           pageSizeBytes: UInt64(vm_kernel_page_size))
    }
    return Sample(monotonicMs: timestamp, occurredAt: wallTime, source: source,
                  pressure: stronger(snapshot.value, mask.flatMap(dispatchPressure)),
                  pressureUnavailable: snapshot.unavailable, dispatchMask: mask?.rawValue, vm: vm,
                  swapUsedBytes: swapOccupancyBytes(), footprints: pids.compactMap(footprint),
                  footprintPidsRequested: pids.count, observerPid: getpid())
}
