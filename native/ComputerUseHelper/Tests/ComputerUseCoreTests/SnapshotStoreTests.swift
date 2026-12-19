import XCTest
@testable import ComputerUseCore

final class SnapshotStoreTests: XCTestCase {
    private final class Clock {
        var now = Date(timeIntervalSince1970: 1_000)
        func advance(_ seconds: TimeInterval) { now.addTimeInterval(seconds) }
    }

    private let window = Rect2D(x: 0, y: 0, width: 800, height: 600)
    private let flags = WindowFlags(secureFieldFocused: false, hasSecureFields: false, systemDialog: false)

    private func makeStore() -> (SnapshotStore<NSObject>, Clock) {
        let clock = Clock()
        let store = SnapshotStore<NSObject>(
            snapshotTTL: 120,
            preflightTTL: 30,
            now: { clock.now }
        )
        return (store, clock)
    }

    private func storePreflight(
        _ store: SnapshotStore<NSObject>,
        lease: String,
        snapshotId: String,
        fingerprint: String = "fp",
        targets: [PreflightTarget] = []
    ) -> String {
        store.storePreflight(
            lease: lease,
            snapshotId: snapshotId,
            fingerprint: fingerprint,
            resolved: true,
            targets: targets,
            focus: nil,
            windowFlags: flags,
            windowTitle: "Demo",
            windowBounds: window,
            resolvedRefs: [],
            focusRef: nil
        )
    }

    func testNewSnapshotSupersedesPriorAndInvalidatesPreflights() {
        let (store, _) = makeStore()
        let token = NSObject()
        let first = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: ["e1": token]
        )
        let preflightID = storePreflight(store, lease: "s1", snapshotId: first.id)
        XCTAssertNotNil(store.preflight(lease: "s1", id: preflightID))

        let second = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: ["e1": NSObject()]
        )
        XCTAssertEqual(store.currentSnapshot(lease: "s1")?.id, second.id)
        XCTAssertNotEqual(first.id, second.id)
        XCTAssertNil(store.preflight(lease: "s1", id: preflightID))
        XCTAssertNil(store.element(lease: "s1", snapshotId: first.id, ref: "e1"))
        XCTAssertNotNil(store.element(lease: "s1", snapshotId: second.id, ref: "e1"))
    }

    func testSnapshotExpiresAfterTTL() {
        let (store, clock) = makeStore()
        let snapshot = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: ["e1": NSObject()]
        )
        clock.advance(119)
        XCTAssertNotNil(store.currentSnapshot(lease: "s1"))
        XCTAssertNotNil(store.element(lease: "s1", snapshotId: snapshot.id, ref: "e1"))
        clock.advance(2)
        XCTAssertNil(store.currentSnapshot(lease: "s1"))
        XCTAssertNil(store.element(lease: "s1", snapshotId: snapshot.id, ref: "e1"))
    }

    func testElementRequiresMatchingLeaseSnapshotAndRef() {
        let (store, _) = makeStore()
        let snapshot = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: ["e1": NSObject()]
        )
        XCTAssertNil(store.element(lease: "s2", snapshotId: snapshot.id, ref: "e1"))
        XCTAssertNil(store.element(lease: "s1", snapshotId: "wrong", ref: "e1"))
        XCTAssertNil(store.element(lease: "s1", snapshotId: snapshot.id, ref: "e9"))
        XCTAssertNotNil(store.element(lease: "s1", snapshotId: snapshot.id, ref: "e1"))
    }

    func testPreflightSingleUseAndExpiry() throws {
        let (store, clock) = makeStore()
        let snapshot = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: [:]
        )
        let id = storePreflight(store, lease: "s1", snapshotId: snapshot.id, fingerprint: "abc")
        XCTAssertEqual(store.preflight(lease: "s1", id: id)?.fingerprint, "abc")

        let consumed = try store.consumePreflight(lease: "s1", id: id)
        XCTAssertEqual(consumed.fingerprint, "abc")
        XCTAssertThrowsError(try store.consumePreflight(lease: "s1", id: id)) { error in
            XCTAssertEqual(error as? SnapshotStoreError, .stalePreflight)
        }

        let expiring = storePreflight(store, lease: "s1", snapshotId: snapshot.id)
        clock.advance(29)
        XCTAssertNotNil(store.preflight(lease: "s1", id: expiring))
        clock.advance(2)
        XCTAssertNil(store.preflight(lease: "s1", id: expiring))
        XCTAssertThrowsError(try store.consumePreflight(lease: "s1", id: expiring)) { error in
            XCTAssertEqual(error as? SnapshotStoreError, .stalePreflight)
        }
    }

    func testNewerPreflightInvalidatesEarlierAndOtherLeasesAreUnaffected() throws {
        let (store, _) = makeStore()
        let s1 = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: [:]
        )
        let s2 = store.storeSnapshot(
            lease: "s2",
            targetIdentity: "pid:2",
            windowId: 2,
            windowBounds: window,
            refs: [:]
        )
        let p1 = storePreflight(store, lease: "s1", snapshotId: s1.id)
        let p2 = storePreflight(store, lease: "s2", snapshotId: s2.id)
        let p3 = storePreflight(store, lease: "s1", snapshotId: s1.id)

        XCTAssertNil(store.preflight(lease: "s1", id: p1))
        XCTAssertNotNil(store.preflight(lease: "s1", id: p3))
        XCTAssertThrowsError(try store.consumePreflight(lease: "s1", id: p1))
        XCTAssertThrowsError(try store.consumePreflight(lease: "s2", id: p3)) { error in
            XCTAssertEqual(error as? SnapshotStoreError, .stalePreflight)
        }
        XCTAssertNoThrow(try store.consumePreflight(lease: "s2", id: p2))
        XCTAssertNoThrow(try store.consumePreflight(lease: "s1", id: p3))
    }

    func testInvalidatePreflightsKeepsSnapshot() {
        let (store, _) = makeStore()
        let snapshot = store.storeSnapshot(
            lease: "s1",
            targetIdentity: "pid:1",
            windowId: 1,
            windowBounds: window,
            refs: [:]
        )
        let id = storePreflight(store, lease: "s1", snapshotId: snapshot.id)
        store.invalidatePreflights(lease: "s1")
        XCTAssertNil(store.preflight(lease: "s1", id: id))
        XCTAssertNotNil(store.currentSnapshot(lease: "s1"))
    }

    func testReleaseClearsLeaseOnly() {
        let (store, _) = makeStore()
        let s1 = store.storeSnapshot(lease: "s1", targetIdentity: "p1", windowId: 1, windowBounds: window, refs: [:])
        let s2 = store.storeSnapshot(lease: "s2", targetIdentity: "p2", windowId: 2, windowBounds: window, refs: [:])
        let p1 = storePreflight(store, lease: "s1", snapshotId: s1.id)
        let p2 = storePreflight(store, lease: "s2", snapshotId: s2.id)
        store.release(lease: "s1")
        XCTAssertNil(store.currentSnapshot(lease: "s1"))
        XCTAssertNil(store.preflight(lease: "s1", id: p1))
        XCTAssertNotNil(store.currentSnapshot(lease: "s2")?.id == s2.id ? s2 : nil)
        XCTAssertNotNil(store.preflight(lease: "s2", id: p2))
    }
}
