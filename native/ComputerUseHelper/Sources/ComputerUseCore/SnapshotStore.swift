import Foundation

public struct StoredSnapshot<ElementRef: AnyObject> {
    public let id: String
    public let lease: String
    public let targetIdentity: String
    public let windowId: UInt32
    public let windowBounds: Rect2D
    public let refs: [String: ElementRef]
    public let createdAt: Date
    public let expiresAt: Date
}

public struct PreflightRecord<ElementRef: AnyObject> {
    public let id: String
    public let lease: String
    public let snapshotId: String
    public let fingerprint: String
    public let resolved: Bool
    public let targets: [PreflightTarget]
    public let focus: PreflightTarget?
    public let windowFlags: WindowFlags
    public let windowTitle: String
    public let windowBounds: Rect2D
    public let resolvedRefs: [ElementRef]
    public let focusRef: ElementRef?
    public let createdAt: Date
    public let expiresAt: Date
}

public enum SnapshotStoreError: Error, Equatable, Sendable {
    case staleSnapshot
    case stalePreflight
}

public final class SnapshotStore<ElementRef: AnyObject>: @unchecked Sendable {
    private let lock = NSLock()
    private let snapshotTTL: TimeInterval
    private let preflightTTL: TimeInterval
    private let now: () -> Date
    private var snapshots: [String: StoredSnapshot<ElementRef>] = [:]
    private var preflights: [String: PreflightRecord<ElementRef>] = [:]

    public init(
        snapshotTTL: TimeInterval = 120,
        preflightTTL: TimeInterval = 30,
        now: @escaping () -> Date = Date.init
    ) {
        self.snapshotTTL = snapshotTTL
        self.preflightTTL = preflightTTL
        self.now = now
    }

    private func withLock<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    private func isLive(_ expiresAt: Date, at date: Date) -> Bool {
        date < expiresAt
    }

    private func invalidatePreflightsLocked(lease: String) {
        preflights = preflights.filter { $0.value.lease != lease }
    }

    public func storeSnapshot(
        id: String = UUID().uuidString,
        lease: String,
        targetIdentity: String,
        windowId: UInt32,
        windowBounds: Rect2D,
        refs: [String: ElementRef]
    ) -> StoredSnapshot<ElementRef> {
        withLock {
            let created = now()
            let snapshot = StoredSnapshot(
                id: id,
                lease: lease,
                targetIdentity: targetIdentity,
                windowId: windowId,
                windowBounds: windowBounds,
                refs: refs,
                createdAt: created,
                expiresAt: created.addingTimeInterval(snapshotTTL)
            )
            snapshots[lease] = snapshot
            invalidatePreflightsLocked(lease: lease)
            return snapshot
        }
    }

    public func currentSnapshot(lease: String) -> StoredSnapshot<ElementRef>? {
        withLock {
            guard let snapshot = snapshots[lease], isLive(snapshot.expiresAt, at: now()) else {
                return nil
            }
            return snapshot
        }
    }

    public func element(lease: String, snapshotId: String, ref: String) -> ElementRef? {
        withLock {
            guard let snapshot = snapshots[lease], snapshot.id == snapshotId, isLive(snapshot.expiresAt, at: now()) else {
                return nil
            }
            return snapshot.refs[ref]
        }
    }

    public func storePreflight(
        lease: String,
        snapshotId: String,
        fingerprint: String,
        resolved: Bool,
        targets: [PreflightTarget],
        focus: PreflightTarget?,
        windowFlags: WindowFlags,
        windowTitle: String,
        windowBounds: Rect2D,
        resolvedRefs: [ElementRef] = [],
        focusRef: ElementRef? = nil
    ) -> String {
        withLock {
            let id = "p_\(UUID().uuidString)"
            let created = now()
            let record = PreflightRecord(
                id: id,
                lease: lease,
                snapshotId: snapshotId,
                fingerprint: fingerprint,
                resolved: resolved,
                targets: targets,
                focus: focus,
                windowFlags: windowFlags,
                windowTitle: windowTitle,
                windowBounds: windowBounds,
                resolvedRefs: resolvedRefs,
                focusRef: focusRef,
                createdAt: created,
                expiresAt: created.addingTimeInterval(preflightTTL)
            )
            invalidatePreflightsLocked(lease: lease)
            preflights[id] = record
            return id
        }
    }

    public func preflight(lease: String, id: String) -> PreflightRecord<ElementRef>? {
        withLock {
            guard let record = preflights[id], record.lease == lease, isLive(record.expiresAt, at: now()) else {
                return nil
            }
            return record
        }
    }

    public func consumePreflight(lease: String, id: String) throws -> PreflightRecord<ElementRef> {
        try withLock {
            guard let record = preflights[id], record.lease == lease, isLive(record.expiresAt, at: now()) else {
                throw SnapshotStoreError.stalePreflight
            }
            preflights.removeValue(forKey: id)
            return record
        }
    }

    public func invalidatePreflights(lease: String) {
        withLock {
            invalidatePreflightsLocked(lease: lease)
        }
    }

    public func release(lease: String) {
        withLock {
            snapshots.removeValue(forKey: lease)
            invalidatePreflightsLocked(lease: lease)
        }
    }
}
