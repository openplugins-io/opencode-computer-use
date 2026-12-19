import Foundation

/// Serializes helper work per target app pid (or named fallback key) in FIFO order.
/// Different keys acquire independently so observations and captures for other apps/leases
/// can run concurrently.
public actor PidSerializer {
    public enum Key: Hashable, Sendable {
        case pid(Int32)
        case named(String)
    }

    private var busy: Set<Key> = []
    private var waiters: [Key: [CheckedContinuation<Void, Never>]] = [:]

    public init() {}

    public func acquire(_ key: Key) async {
        if !busy.contains(key) {
            busy.insert(key)
            return
        }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            waiters[key, default: []].append(continuation)
        }
    }

    public func release(_ key: Key) {
        guard var queue = waiters[key], !queue.isEmpty else {
            busy.remove(key)
            waiters.removeValue(forKey: key)
            return
        }
        let next = queue.removeFirst()
        if queue.isEmpty {
            waiters.removeValue(forKey: key)
        } else {
            waiters[key] = queue
        }
        // Keep the key busy for the resumed waiter; new callers keep queuing behind it.
        next.resume()
    }

    func queuedCount(for key: Key) -> Int {
        waiters[key]?.count ?? 0
    }

    func isBusy(_ key: Key) -> Bool {
        busy.contains(key)
    }
}
