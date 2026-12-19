import Foundation
import Darwin

public final class SocketServer: @unchecked Sendable {
    public typealias Handler = @Sendable (_ method: String, _ params: JSONValue?) async -> Result<JSONValue, RPCError>

    public var onShutdown: (@Sendable () -> Void)?

    private let socketPath: String
    private let token: String
    private let maxLineBytes: Int
    private let authTimeout: TimeInterval
    private let handler: Handler
    private let queue = DispatchQueue(label: "computer-use.socket-server")
    private var listenFD: Int32 = -1
    private var source: DispatchSourceRead?
    private var connections: [Int32: SocketConnection] = [:]
    private var stopped = false

    public init(
        socketPath: String,
        token: String,
        maxLineBytes: Int = 16 * 1024 * 1024,
        authTimeout: TimeInterval = 5,
        handler: @escaping Handler
    ) {
        self.socketPath = socketPath
        self.token = token
        self.maxLineBytes = maxLineBytes
        self.authTimeout = authTimeout
        self.handler = handler
    }

    public func start() throws {
        signal(SIGPIPE, SIG_IGN)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "Could not create AF_UNIX socket"])
        }

        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else {
            Darwin.close(fd)
            throw NSError(domain: "SocketServer", code: 1, userInfo: [NSLocalizedDescriptionKey: "Socket path is too long: \(socketPath)"])
        }
        withUnsafeMutableBytes(of: &address.sun_path) { buffer in
            buffer.copyBytes(from: pathBytes)
            buffer[pathBytes.count] = 0
        }

        unlink(socketPath)
        let bindResult = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddrPointer in
                bind(fd, sockaddrPointer, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            let code = Int(errno)
            Darwin.close(fd)
            throw NSError(domain: NSPOSIXErrorDomain, code: code, userInfo: [NSLocalizedDescriptionKey: "Could not bind socket at \(socketPath)"])
        }
        chmod(socketPath, 0o600)

        guard listen(fd, 16) == 0 else {
            let code = Int(errno)
            Darwin.close(fd)
            unlink(socketPath)
            throw NSError(domain: NSPOSIXErrorDomain, code: code, userInfo: [NSLocalizedDescriptionKey: "Could not listen on socket"])
        }
        let flags = fcntl(fd, F_GETFL, 0)
        _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)

        listenFD = fd
        let readSource = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
        readSource.setEventHandler { [weak self] in self?.acceptConnections() }
        readSource.setCancelHandler { Darwin.close(fd) }
        source = readSource
        readSource.resume()
    }

    public func stop() {
        queue.sync {
            guard !stopped else { return }
            stopped = true
            source?.cancel()
            source = nil
            for connection in connections.values {
                connection.close()
            }
            connections.removeAll()
            if listenFD >= 0 {
                listenFD = -1
            }
            unlink(socketPath)
        }
    }

    private func acceptConnections() {
        guard !stopped, listenFD >= 0 else { return }
        while true {
            let clientFD = accept(listenFD, nil, nil)
            if clientFD < 0 {
                if errno == EAGAIN || errno == EWOULDBLOCK { break }
                if errno == EINTR { continue }
                break
            }
            var uid: uid_t = 0
            var gid: gid_t = 0
            if getpeereid(clientFD, &uid, &gid) != 0 || uid != getuid() {
                Darwin.close(clientFD)
                continue
            }
            var one: Int32 = 1
            setsockopt(clientFD, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
            let flags = fcntl(clientFD, F_GETFL, 0)
            _ = fcntl(clientFD, F_SETFL, flags | O_NONBLOCK)
            let connection = SocketConnection(
                fd: clientFD,
                token: token,
                maxLineBytes: maxLineBytes,
                authTimeout: authTimeout,
                handler: handler,
                onClose: { [weak self] in
                    guard let self else { return }
                    self.queue.async {
                        self.connections.removeValue(forKey: clientFD)
                    }
                }
            )
            connections[clientFD] = connection
            connection.start()
        }
    }
}

private final class SocketConnection: @unchecked Sendable {
    private let fd: Int32
    private let token: String
    private let maxLineBytes: Int
    private let authTimeout: TimeInterval
    private let handler: SocketServer.Handler
    private let onClose: @Sendable () -> Void
    private let queue = DispatchQueue(label: "computer-use.socket-connection")
    private let readSource: DispatchSourceRead
    private let writeLock = NSLock()
    private var buffer = Data()
    private var authenticated = false
    private var authTimer: DispatchWorkItem?
    private var closed = false

    init(
        fd: Int32,
        token: String,
        maxLineBytes: Int,
        authTimeout: TimeInterval,
        handler: @escaping SocketServer.Handler,
        onClose: @escaping @Sendable () -> Void
    ) {
        self.fd = fd
        self.token = token
        self.maxLineBytes = maxLineBytes
        self.authTimeout = authTimeout
        self.handler = handler
        self.onClose = onClose
        self.readSource = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    }

    func start() {
        readSource.setEventHandler { [weak self] in self?.readAvailable() }
        readSource.setCancelHandler { [fd] in Darwin.close(fd) }
        readSource.resume()

        let timer = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.queue.async {
                if !self.closed && !self.authenticated {
                    self.sendAndClose(
                        errorID: nil,
                        code: -32000,
                        message: "Authentication timed out",
                        dataCode: "auth_failed"
                    )
                }
            }
        }
        authTimer = timer
        DispatchQueue.global().asyncAfter(deadline: .now() + authTimeout, execute: timer)
    }

    private func readAvailable() {
        guard !closed else { return }
        var chunk = [UInt8](repeating: 0, count: 65_536)
        while true {
            let count = Darwin.recv(fd, &chunk, chunk.count, 0)
            if count > 0 {
                buffer.append(chunk, count: count)
                if !processBuffer() { return }
            } else if count == 0 {
                close()
                return
            } else {
                if errno == EAGAIN || errno == EWOULDBLOCK { break }
                if errno == EINTR { continue }
                close()
                return
            }
        }
        if buffer.count > maxLineBytes {
            sendAndClose(errorID: nil, code: -32600, message: "Message exceeds maximum size", dataCode: "invalid_request")
        }
    }

    private func processBuffer() -> Bool {
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: buffer.startIndex..<newline)
            buffer.removeSubrange(buffer.startIndex...newline)
            if line.count > maxLineBytes {
                sendAndClose(errorID: nil, code: -32600, message: "Message exceeds maximum size", dataCode: "invalid_request")
                return false
            }
            if line.isEmpty { continue }
            handleLine(line)
            if closed { return false }
        }
        if buffer.count > maxLineBytes {
            sendAndClose(errorID: nil, code: -32600, message: "Message exceeds maximum size", dataCode: "invalid_request")
            return false
        }
        return true
    }

    private func handleLine(_ line: Data) {
        let request: JSONRPCRequest
        do {
            request = try JSONDecoder().decode(JSONRPCRequest.self, from: line)
        } catch {
            sendAndClose(errorID: nil, code: -32700, message: "Malformed JSON-RPC request", dataCode: "invalid_request")
            return
        }

        if request.method == "hello" {
            let supplied = request.params?.objectValue?["token"]?.stringValue
            if supplied == token {
                if !authenticated {
                    authenticated = true
                    authTimer?.cancel()
                    authTimer = nil
                }
                sendSuccess(id: request.id, result: .object(["ok": .bool(true)]))
            } else {
                sendAndClose(errorID: request.id, code: -32000, message: "Invalid helper token", dataCode: "auth_failed")
            }
            return
        }

        guard authenticated else {
            sendAndClose(errorID: request.id, code: -32000, message: "Authentication required", dataCode: "auth_failed")
            return
        }

        let handler = self.handler
        let method = request.method
        let params = request.params
        let id = request.id
        Task { [weak self] in
            let result = await handler(method, params)
            guard let self else { return }
            self.queue.async {
                guard !self.closed else { return }
                switch result {
                case .success(let value):
                    self.sendSuccess(id: id, result: value)
                case .failure(let error):
                    self.sendError(
                        id: id,
                        code: JSONRPC.numericCode(for: error.code),
                        message: error.message,
                        dataCode: error.code,
                        details: error.details
                    )
                }
            }
        }
    }

    private func writeLine(_ data: Data) -> Bool {
        writeLock.lock()
        defer { writeLock.unlock() }
        var payload = data
        payload.append(0x0A)
        return payload.withUnsafeBytes { rawBuffer -> Bool in
            guard let base = rawBuffer.baseAddress else { return true }
            var offset = 0
            while offset < rawBuffer.count {
                let written = Darwin.write(fd, base.advanced(by: offset), rawBuffer.count - offset)
                if written > 0 {
                    offset += written
                    continue
                }
                if written < 0 && errno == EINTR { continue }
                if written < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) {
                    var descriptor = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
                    let pollResult = poll(&descriptor, 1, 1000)
                    if pollResult > 0 { continue }
                }
                return false
            }
            return true
        }
    }

    private func sendSuccess(id: JSONValue?, result: JSONValue) {
        do {
            let data = try JSONRPC.encodeSuccess(id: id, result: result)
            if !writeLine(data) { close() }
        } catch {
            close()
        }
    }

    private func sendError(id: JSONValue?, code: Int, message: String, dataCode: String, details: [String: JSONValue]? = nil) {
        do {
            let data = try JSONRPC.encodeError(id: id, code: code, message: message, dataCode: dataCode, details: details)
            if !writeLine(data) { close() }
        } catch {
            close()
        }
    }

    private func sendAndClose(errorID: JSONValue?, code: Int, message: String, dataCode: String) {
        sendError(id: errorID, code: code, message: message, dataCode: dataCode)
        close()
    }

    func close() {
        guard !closed else { return }
        closed = true
        authTimer?.cancel()
        authTimer = nil
        readSource.cancel()
        onClose()
    }
}
