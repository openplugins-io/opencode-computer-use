import Foundation
import ComputerUseCore

struct LeaseTarget: Codable, Equatable, Sendable {
    var pid: Int32
    var processStartIdentity: String
    var bundleId: String
    var appName: String
    var windowId: UInt32
    var windowTitle: String
    var windowBounds: Rect2D
    var scale: Double
}

final class LeaseState: @unchecked Sendable {
    static let staleTTL: TimeInterval = 600

    private let lock = NSLock()
    private var targets: [String: LeaseTarget] = [:]
    private var cursors: [String: HelperCursor] = [:]
    private var lastActive: [String: Date] = [:]

    func target(for lease: String) -> LeaseTarget? {
        lock.lock()
        defer { lock.unlock() }
        return targets[lease]
    }

    func setTarget(_ target: LeaseTarget, for lease: String, at date: Date = Date()) {
        lock.lock()
        targets[lease] = target
        lastActive[lease] = date
        lock.unlock()
    }

    func removeTarget(for lease: String) {
        lock.lock()
        targets.removeValue(forKey: lease)
        cursors.removeValue(forKey: lease)
        lastActive.removeValue(forKey: lease)
        lock.unlock()
    }

    func removeAll() {
        lock.lock()
        targets.removeAll()
        cursors.removeAll()
        lastActive.removeAll()
        lock.unlock()
    }

    func touch(_ lease: String, at date: Date = Date()) {
        lock.lock()
        lastActive[lease] = date
        lock.unlock()
    }

    func cursor(for lease: String) -> HelperCursor? {
        lock.lock()
        defer { lock.unlock() }
        return cursors[lease]
    }

    func setCursor(_ cursor: HelperCursor, for lease: String, at date: Date = Date()) {
        lock.lock()
        cursors[lease] = cursor
        lastActive[lease] = date
        lock.unlock()
    }

    /// Removes leases that have been inactive for at least `ttl` and returns their names.
    @discardableResult
    func cleanupStale(now: Date = Date(), ttl: TimeInterval = LeaseState.staleTTL) -> [String] {
        lock.lock()
        defer { lock.unlock() }
        var removed: [String] = []
        for (lease, activeAt) in lastActive where now.timeIntervalSince(activeAt) >= ttl {
            removed.append(lease)
        }
        removed.sort()
        for lease in removed {
            targets.removeValue(forKey: lease)
            cursors.removeValue(forKey: lease)
            lastActive.removeValue(forKey: lease)
        }
        return removed
    }
}
