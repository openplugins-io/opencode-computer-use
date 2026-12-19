import XCTest
@testable import ComputerUseCore

private actor TestLatch {
    private var opened = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if opened { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            waiters.append(continuation)
        }
    }

    func signal() {
        opened = true
        for waiter in waiters {
            waiter.resume()
        }
        waiters.removeAll()
    }
}

private actor OrderLog {
    private var items: [String] = []
    func append(_ item: String) { items.append(item) }
    func entries() -> [String] { items }
}

private func waitUntil(
    _ predicate: @escaping () async -> Bool,
    file: StaticString = #filePath,
    line: UInt = #line
) async {
    for _ in 0..<500 {
        if await predicate() { return }
        try? await Task.sleep(nanoseconds: 1_000_000)
    }
    XCTFail("Condition was not met in time", file: file, line: line)
}

final class PidSerializerTests: XCTestCase {
    func testSameKeySerializesInFIFOOrder() async {
        let serializer = PidSerializer()
        let key = PidSerializer.Key.pid(42)
        let log = OrderLog()
        let firstStarted = TestLatch()
        let releaseFirst = TestLatch()

        let first = Task {
            await serializer.acquire(key)
            await log.append("start0")
            await firstStarted.signal()
            await releaseFirst.wait()
            await log.append("end0")
            await serializer.release(key)
        }
        await firstStarted.wait()

        let second = Task {
            await serializer.acquire(key)
            await log.append("start1")
            await log.append("end1")
            await serializer.release(key)
        }
        await waitUntil { await serializer.queuedCount(for: key) == 1 }

        let third = Task {
            await serializer.acquire(key)
            await log.append("start2")
            await log.append("end2")
            await serializer.release(key)
        }
        await waitUntil { await serializer.queuedCount(for: key) == 2 }

        await log.append("release0")
        await releaseFirst.signal()
        await first.value
        await second.value
        await third.value

        let entries = await log.entries()
        XCTAssertEqual(entries, ["start0", "release0", "end0", "start1", "end1", "start2", "end2"])
        let busy = await serializer.isBusy(key)
        XCTAssertFalse(busy)
    }

    func testDifferentKeysRunConcurrently() async {
        let serializer = PidSerializer()
        let keyOne = PidSerializer.Key.pid(1)
        let keyTwo = PidSerializer.Key.pid(2)
        let held = TestLatch()
        let release = TestLatch()

        let holder = Task {
            await serializer.acquire(keyOne)
            await held.signal()
            await release.wait()
            await serializer.release(keyOne)
        }
        await held.wait()

        let other = Task {
            await serializer.acquire(keyTwo)
            let busyOne = await serializer.isBusy(keyOne)
            let busyTwo = await serializer.isBusy(keyTwo)
            await serializer.release(keyTwo)
            return (busyOne, busyTwo)
        }
        let (busyOne, busyTwo) = await other.value
        XCTAssertTrue(busyOne)
        XCTAssertTrue(busyTwo)

        await release.signal()
        await holder.value
        let busyAfter = await serializer.isBusy(keyOne)
        XCTAssertFalse(busyAfter)
    }

    func testNamedKeysAreIndependentFromPids() async {
        let serializer = PidSerializer()
        let pidKey = PidSerializer.Key.pid(7)
        let namedKey = PidSerializer.Key.named("fallback")
        await serializer.acquire(pidKey)

        let other = Task {
            await serializer.acquire(namedKey)
            let busyPid = await serializer.isBusy(pidKey)
            await serializer.release(namedKey)
            return busyPid
        }
        let busyPid = await other.value
        XCTAssertTrue(busyPid)
        await serializer.release(pidKey)
        let busyAfter = await serializer.isBusy(pidKey)
        XCTAssertFalse(busyAfter)
    }
}
