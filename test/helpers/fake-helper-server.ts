import { unlink } from "node:fs/promises"
import { createServer, type Server, type Socket } from "node:net"

export type FakeRpcError = { __fakeRpcError: true; code: string; message: string }

export function rpcError(code: string, message: string): FakeRpcError {
  return { __fakeRpcError: true, code, message }
}

export type FakeMethodResult = unknown | FakeRpcError | Promise<unknown | FakeRpcError>

export type FakeHelperOptions = {
  socketPath: string
  token?: string
  build?: string
  helloOkOnly?: boolean
  handler?: (method: string, params: any, server: FakeHelperServer) => FakeMethodResult
}

export class FakeHelperServer {
  readonly socketPath: string
  readonly token?: string
  readonly build: string
  readonly helloOkOnly: boolean
  readonly handler?: FakeHelperOptions["handler"]
  readonly requests: Array<{ id: number | null; method: string; params: any }> = []
  readonly sockets = new Set<Socket>()
  shutdowns = 0
  hellos = 0
  private server: Server | undefined

  constructor(options: FakeHelperOptions) {
    this.socketPath = options.socketPath
    this.token = options.token
    this.build = options.build ?? "build-1"
    this.helloOkOnly = options.helloOkOnly ?? false
    this.handler = options.handler
  }

  async start(): Promise<void> {
    await unlink(this.socketPath).catch(() => undefined)
    const server = createServer((socket) => this.handleConnection(socket))
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(this.socketPath, () => resolve())
    })
  }

  async stop(): Promise<void> {
    this.closeAllClients()
    const server = this.server
    this.server = undefined
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    await unlink(this.socketPath).catch(() => undefined)
  }

  closeAllClients(): void {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
  }

  private write(socket: Socket, value: unknown): void {
    if (socket.destroyed) return
    socket.write(`${JSON.stringify(value)}\n`)
  }

  private handleConnection(socket: Socket): void {
    this.sockets.add(socket)
    let buffer = ""
    let authenticated = false
    socket.on("close", () => this.sockets.delete(socket))
    socket.on("error", () => this.sockets.delete(socket))
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      for (;;) {
        const newline = buffer.indexOf("\n")
        if (newline < 0) break
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.trim()) void this.handleLine(socket, line, () => authenticated, (value) => (authenticated = value))
      }
    })
  }

  private async handleLine(
    socket: Socket,
    line: string,
    isAuthenticated: () => boolean,
    setAuthenticated: (value: boolean) => void,
  ): Promise<void> {
    let request: any
    try {
      request = JSON.parse(line)
    } catch {
      this.write(socket, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error", data: { code: "invalid_request" } } })
      return
    }
    const id = typeof request.id === "number" ? request.id : null
    const method = String(request.method ?? "")
    const params = request.params ?? {}
    this.requests.push({ id, method, params })

    if (method === "hello") {
      if (this.token && params.token !== this.token) {
        this.write(socket, { jsonrpc: "2.0", id, error: { code: -32000, message: "Invalid helper token", data: { code: "auth_failed" } } })
        socket.end()
        return
      }
      this.hellos += 1
      setAuthenticated(true)
      const helloResult = this.helloOkOnly
        ? { ok: true }
        : { ok: true, version: "0.1.0", build: this.build, pid: process.pid, uptimeSeconds: 1, permissions: { accessibility: true, screenRecording: true } }
      this.write(socket, { jsonrpc: "2.0", id, result: helloResult })
      return
    }

    if (!isAuthenticated()) {
      this.write(socket, { jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required", data: { code: "auth_failed" } } })
      socket.end()
      return
    }

    if (method === "shutdown") {
      this.shutdowns += 1
      this.write(socket, { jsonrpc: "2.0", id, result: { ok: true } })
      socket.end()
      return
    }

    if (method === "ping" && !this.handler) {
      this.write(socket, { jsonrpc: "2.0", id, result: { version: "0.1.0", build: this.build, pid: process.pid, uptimeSeconds: 1, permissions: { accessibility: true, screenRecording: true } } })
      return
    }

    try {
      const result = this.handler ? await this.handler(method, params, this) : { ok: true, method, params }
      if (result && typeof result === "object" && "__fakeRpcError" in result) {
        const error = result as FakeRpcError
        this.write(socket, { jsonrpc: "2.0", id, error: { code: -32000, message: error.message, data: { code: error.code } } })
        return
      }
      this.write(socket, { jsonrpc: "2.0", id, result })
    } catch (error) {
      this.write(socket, {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error), data: { code: "helper_error" } },
      })
    }
  }
}
