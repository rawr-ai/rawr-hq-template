import Darwin
import Foundation

let checkpointName = "observer.json"
private let temporaryName = ".observer.next"
let checkpointByteLimit = 64 * 1024

enum CrashPoint: String {
    case beforeRename = "before-rename"
    case afterCommit = "after-commit"
}

func jsonEncoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return encoder
}

final class StateStore {
    private let directory: Int32
    private let writer: Bool

    // The caller supplies a trusted parent. All access to the private leaf is relative to its fd.
    init(_ path: String, writer: Bool) throws {
        if writer && mkdir(path, 0o700) != 0 && errno != EEXIST {
            throw ObserverError.io("creating state directory", errno)
        }
        let fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw ObserverError.io("opening state directory", errno) }
        do {
            var info = stat()
            guard fstat(fd, &info) == 0 else { throw ObserverError.io("checking state directory", errno) }
            guard info.st_uid == geteuid(), info.st_mode & 0o777 == 0o700 else {
                throw ObserverError.invalid("state directory must be owned by this user with mode 0700")
            }
            if writer {
                guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
                    throw ObserverError.io("acquiring the state writer lock", errno)
                }
                if unlinkat(fd, temporaryName, 0) != 0 && errno != ENOENT {
                    throw ObserverError.io("removing interrupted temporary checkpoint", errno)
                }
            }
        } catch {
            close(fd)
            throw error
        }
        self.directory = fd
        self.writer = writer
    }

    deinit { close(directory) }

    func load() throws -> Checkpoint? {
        let fd = openat(directory, checkpointName, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        if fd < 0 && errno == ENOENT { return nil }
        guard fd >= 0 else { throw ObserverError.io("opening checkpoint", errno) }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0 else { throw ObserverError.io("checking checkpoint", errno) }
        guard info.st_mode & S_IFMT == S_IFREG, info.st_mode & 0o777 == 0o600,
              info.st_uid == geteuid(), info.st_nlink == 1,
              info.st_size > 0, info.st_size <= checkpointByteLimit else {
            throw ObserverError.invalid("checkpoint must be a private bounded regular file")
        }
        var bytes = Data(count: Int(info.st_size))
        var offset = 0
        while offset < bytes.count {
            let count = bytes.withUnsafeMutableBytes {
                read(fd, $0.baseAddress!.advanced(by: offset), $0.count - offset)
            }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { throw ObserverError.invalid("checkpoint read incomplete") }
            offset += count
        }
        do {
            struct Header: Decodable { let schemaVersion: Int; let source: String; let deliveryStatus: String }
            let decoder = JSONDecoder()
            let header = try decoder.decode(Header.self, from: bytes)
            guard header.schemaVersion == 1, header.source == observerSource,
                  header.deliveryStatus == "local_only_no_bus_admission" else {
                throw ObserverError.invalid("incompatible checkpoint header")
            }
            let state = try decoder.decode(Checkpoint.self, from: bytes)
            guard state.receipts.count <= receiptLimit else {
                throw ObserverError.invalid("checkpoint exceeds receipt limit")
            }
            return state
        } catch let error as ObserverError {
            throw error
        } catch {
            throw ObserverError.invalid("checkpoint corrupt; left untouched")
        }
    }

    @discardableResult
    func save(_ checkpoint: Checkpoint, crash: CrashPoint? = nil) throws -> Int {
        guard writer else { throw ObserverError.invalid("checkpoint is read only") }
        let bytes = try jsonEncoder().encode(checkpoint)
        guard bytes.count <= checkpointByteLimit else {
            throw ObserverError.invalid("checkpoint exceeds byte limit")
        }
        let fd = openat(directory, temporaryName, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw ObserverError.io("creating temporary checkpoint", errno) }
        defer { close(fd) }
        var renamed = false
        defer { if !renamed { _ = unlinkat(directory, temporaryName, 0) } }
        var offset = 0
        while offset < bytes.count {
            let count = bytes.withUnsafeBytes {
                write(fd, $0.baseAddress!.advanced(by: offset), $0.count - offset)
            }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { throw ObserverError.io("writing checkpoint", count == 0 ? EIO : errno) }
            offset += count
        }
        if fcntl(fd, F_FULLFSYNC, 0) != 0 {
            let code = errno
            guard code == EINVAL || code == ENOTSUP else {
                throw ObserverError.io("fully syncing checkpoint", code)
            }
            guard fsync(fd) == 0 else { throw ObserverError.io("syncing checkpoint", errno) }
        }
        if crash == .beforeRename { kill(getpid(), SIGKILL) }
        guard renameat(directory, temporaryName, directory, checkpointName) == 0 else {
            throw ObserverError.io("replacing checkpoint", errno)
        }
        renamed = true
        guard fsync(directory) == 0 else {
            throw ObserverError.io("syncing state directory; commit outcome uncertain", errno)
        }
        if crash == .afterCommit { kill(getpid(), SIGKILL) }
        return bytes.count
    }
}
