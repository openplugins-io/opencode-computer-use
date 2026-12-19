import XCTest
import Darwin
@testable import ComputerUseCore

final class SocketServerTests: XCTestCase {
    private var directory: URL!
    private var socketPath: String!
    private var server: SocketServer?
    private let token = "test-secret-token"

    override func setUpWithError() throws {
        directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("cu-socket-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        socketPath = directory.appendingPathComponent("h.sock").path
    }

    override func tearDownWithError() throws {
        server?.stop()
        server = nil
        try? FileManager.default.removeItem(at: directory)
    }

    private func defaultHandler() -> SocketServer.Handler {
        { method, params in
            switch method {
            case "ping":
                return .success(.object(["ok": .bool(true)]))
            case "fail":
                return .failure(RPCError(code: "window_not_found", message: "No window"))
            case "echo":
                return .success(params ?? .null)
            case "slow":
                try? await Task.sleep(nanoseconds: 250_000_000)
                return .success(.object(["slow": .bool(true)]))
            default:
                return .failure(RPCError(code: "method_not_found", message: "Unknown method \(method)"))
            }
        }
    }

    private func startServer(maxLineBytes: Int = 16 * 1024 * 1024) throws {
        let instance = SocketServer(
            socketPath: socketPath,
            token: token,
            maxLineBytes: maxLineBytes,
            authTimeout: 5,
            handler: defaultHandler()
        )
        try instance.start()
        server = instance
        // Wait briefly for bind/listen (start is synchronous, but keep a tiny guard).
        let deadline = Date().addingTimeInterval(2)
        while !FileManager.default.fileExists(atPath: socketPath) && Date() < deadline {
            usleep(10_000)
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: socketPath))
    }

    private func responseID(_ object: [String: Any]) -> Int? {
        (object["id"] as? NSNumber)?.intValue
    }

    private func errorCode(_ object: [String: Any]) -> String? {
        ((object["error"] as? [String: Any])?["data"] as? [String: Any])?["code"] as? String
    }

    func testHelloAuthThenMethodsAndErrors() throws {
        try startServer()
        let client = try TestUnixClient(path: socketPath)

        client.send(["jsonrpc": "2.0", "id": 1, "method": "ping"])
        let unauthenticated = try XCTUnwrap(client.readJSON())
        XCTAssertEqual(errorCode(unauthenticated), "auth_failed")
        XCTAssertTrue(client.waitForClose())

        let wrong = try TestUnixClient(path: socketPath)
        wrong.send(["jsonrpc": "2.0", "id": 1, "method": "hello", "params": ["token": "nope"]])
        let badHello = try XCTUnwrap(wrong.readJSON())
        XCTAssertEqual(errorCode(badHello), "auth_failed")
        XCTAssertTrue(wrong.waitForClose())

        let good = try TestUnixClient(path: socketPath)
        good.send(["jsonrpc": "2.0", "id": 10, "method": "hello", "params": ["token": token]])
        let hello = try XCTUnwrap(good.readJSON())
        XCTAssertEqual(responseID(hello), 10)
        XCTAssertNotNil(hello["result"])

        good.send(["jsonrpc": "2.0", "id": 7, "method": "ping"])
        let ping = try XCTUnwrap(good.readJSON())
        XCTAssertEqual(responseID(ping), 7)
        XCTAssertEqual((ping["result"] as? [String: Any])?["ok"] as? Bool, true)

        good.send(["jsonrpc": "2.0", "id": 8, "method": "fail"])
        let failed = try XCTUnwrap(good.readJSON())
        XCTAssertEqual(responseID(failed), 8)
        XCTAssertEqual(errorCode(failed), "window_not_found")

        good.send(["jsonrpc": "2.0", "id": 9, "method": "does_not_exist"])
        let unknown = try XCTUnwrap(good.readJSON())
        XCTAssertEqual(errorCode(unknown), "method_not_found")

        good.close()
    }

    func testOversizedLineReturnsErrorAndCloses() throws {
        try startServer(maxLineBytes: 256)
        let client = try TestUnixClient(path: socketPath)
        client.send(["jsonrpc": "2.0", "id": 1, "method": "hello", "params": ["token": token]])
        _ = try XCTUnwrap(client.readJSON())
        let big = "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"echo\",\"params\":{\"pad\":\"" + String(repeating: "a", count: 600) + "\"}}"
        client.sendRaw(big + "\n")
        let response = try XCTUnwrap(client.readJSON())
        XCTAssertEqual(errorCode(response), "invalid_request")
        XCTAssertTrue(client.waitForClose())
    }

    func testTwoConcurrentConnectionsAreHandledIndependently() throws {
        try startServer()
        let first = try TestUnixClient(path: socketPath)
        first.send(["jsonrpc": "2.0", "id": 1, "method": "hello", "params": ["token": token]])
        _ = try XCTUnwrap(first.readJSON())

        let second = try TestUnixClient(path: socketPath)
        second.send(["jsonrpc": "2.0", "id": 1, "method": "hello", "params": ["token": token]])
        _ = try XCTUnwrap(second.readJSON())

        first.send(["jsonrpc": "2.0", "id": 2, "method": "slow"])
        second.send(["jsonrpc": "2.0", "id": 3, "method": "echo", "params": ["value": 42]])
        let fast = try XCTUnwrap(second.readJSON())
        XCTAssertEqual(responseID(fast), 3)
        XCTAssertEqual((fast["result"] as? [String: Any])?["value"] as? Int, 42)

        let slow = try XCTUnwrap(first.readJSON())
        XCTAssertEqual(responseID(slow), 2)
        XCTAssertEqual((slow["result"] as? [String: Any])?["slow"] as? Bool, true)

        first.close()
        second.close()
    }

    func testMalformedJSONReturnsErrorAndKeepsServerAlive() throws {
        try startServer()
        let client = try TestUnixClient(path: socketPath)
        client.send(["jsonrpc": "2.0", "id": 1, "method": "hello", "params": ["token": token]])
        _ = try XCTUnwrap(client.readJSON())
        client.sendRaw("{not json}\n")
        let error = try XCTUnwrap(client.readJSON())
        XCTAssertNotNil(error["error"])
        XCTAssertTrue(client.waitForClose())

        let next = try TestUnixClient(path: socketPath)
        next.send(["jsonrpc": "2.0", "id": 4, "method": "hello", "params": ["token": token]])
        _ = try XCTUnwrap(next.readJSON())
        next.send(["jsonrpc": "2.0", "id": 5, "method": "ping"])
        XCTAssertEqual(errorCode(try XCTUnwrap(next.readJSON())), nil)
        next.close()
    }

    func testStopRemovesSocketFile() throws {
        try startServer()
        XCTAssertTrue(FileManager.default.fileExists(atPath: socketPath))
        server?.stop()
        server = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: socketPath))
    }
}

private final class TestUnixClient {
    private var fd: Int32

    init(path: String) throws {
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw NSError(domain: "TestUnixClient", code: 1) }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.utf8)
        guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else {
            throw NSError(domain: "TestUnixClient", code: 2)
        }
        withUnsafeMutableBytes(of: &address.sun_path) { buffer in
            buffer.copyBytes(from: pathBytes)
            buffer[pathBytes.count] = 0
        }
        let length = socklen_t(MemoryLayout<sockaddr_un>.size)
        let result = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddrPointer in
                connect(fd, sockaddrPointer, length)
            }
        }
        guard result == 0 else {
            let code = errno
            Darwin.close(fd)
            throw NSError(domain: "TestUnixClient", code: Int(code))
        }
        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    }

    func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
        sendRaw(String(decoding: data, as: UTF8.self) + "\n")
    }

    func sendRaw(_ text: String) {
        let bytes = Array(text.utf8)
        var offset = 0
        while offset < bytes.count {
            let written = bytes[offset...].withUnsafeBytes { buffer in
                Darwin.write(fd, buffer.baseAddress, buffer.count)
            }
            if written <= 0 { break }
            offset += written
        }
    }

    private var buffer = Data()

    func readJSON() -> [String: Any]? {
        guard let line = readLine() else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
    }

    private func readLine() -> String? {
        let deadline = Date().addingTimeInterval(2)
        while Date() < deadline {
            if let newline = buffer.firstIndex(of: 0x0A) {
                let line = buffer.subdata(in: buffer.startIndex..<newline)
                buffer.removeSubrange(buffer.startIndex...newline)
                return String(data: line, encoding: .utf8)
            }
            var byte: UInt8 = 0
            let count = Darwin.recv(fd, &byte, 1, 0)
            if count > 0 {
                buffer.append(byte)
            } else if count == 0 {
                return nil
            } else if errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR {
                return nil
            }
        }
        return nil
    }

    func waitForClose() -> Bool {
        let deadline = Date().addingTimeInterval(2)
        var byte: UInt8 = 0
        while Date() < deadline {
            let count = Darwin.recv(fd, &byte, 1, 0)
            if count == 0 { return true }
            if count < 0 && errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR { return true }
        }
        return false
    }

    func close() {
        if fd >= 0 {
            Darwin.close(fd)
            fd = -1
        }
    }

    deinit { close() }
}
