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
    private let lock = NSLock()
    private var targets: [String: LeaseTarget] = [:]

    func target(for lease: String) -> LeaseTarget? {
        lock.lock()
        defer { lock.unlock() }
        return targets[lease]
    }

    func setTarget(_ target: LeaseTarget, for lease: String) {
        lock.lock()
        targets[lease] = target
        lock.unlock()
    }

    func removeTarget(for lease: String) {
        lock.lock()
        targets.removeValue(forKey: lease)
        lock.unlock()
    }

    func removeAll() {
        lock.lock()
        targets.removeAll()
        lock.unlock()
    }
}
