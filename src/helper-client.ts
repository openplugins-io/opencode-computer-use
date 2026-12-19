import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import { connect, type Socket } from "node:net"
import { HelperError, type HelperPing, type HelperPort } from "./helper-protocol"
import { helperRuntimePaths } from "./paths"

export type HelperLaunchInput = {
  appPath: string
  socketPath: string
  tokenPath: string
}

export function helperOpenArgs(input: HelperLaunchInput): string[] {
  return [
    "-g",
    "-n",
    "-a",
    input.appPath,
    "--args",
    "--socket",
    input.socketPath,
    "--token-file",
    input.tokenPath,
  ]
}

export function openAppLauncher(input: HelperLaunchInput): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/open", helperOpenArgs(input), (error) => {
      if (error) reject(new HelperError("helper_unavailable", `Could not launch helper: ${error.message}`))
      else resolve()
    })
  })
}

export type HelperClientOptions = {
  runtimeDir: string
  appPath?: string
  buildId?: string
  ensureBuilt?: () => Promise<{ appPath: string; buildId: string }>
  launcher?: (input: HelperLaunchInput) => Promise<void>
  requestTimeoutMs?: number
  connectTimeoutMs?: number
  retryDelayMs?: number
}

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function asHelperError(error: unknown): HelperError {
  if (error instanceof HelperError) return error
  return new HelperError("helper_unavailable", error instanceof Error ? error.message : String(error))
}

export class HelperClient implements HelperPort {
  private readonly runtimeDir: string
  private readonly ensureBuilt?: () => Promise<{ appPath: string; buildId: string }>
  private readonly launcher: (input: HelperLaunchInput) => Promise<void>
  private readonly requestTimeoutMs: number
  private readonly connectTimeoutMs: number
  private readonly retryDelayMs: number
  private appPath?: string
  private buildId?: string
  private socket?: Socket
  private connecting?: Promise<void>
  private buffer = ""
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private needsLaunch = false
  private disposed = false
  private lastHello?: HelperPing

  constructor(options: HelperClientOptions) {
    this.runtimeDir = options.runtimeDir
    this.appPath = options.appPath
    this.buildId = options.buildId
    this.ensureBuilt = options.ensureBuilt
    this.launcher = options.launcher ?? openAppLauncher
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000
    this.retryDelayMs = options.retryDelayMs ?? 100
  }

  get connected(): boolean {
    return !!this.socket && !this.socket.destroyed
  }

  private paths() {
    return helperRuntimePaths(this.runtimeDir)
  }

  private async ensureRuntime(): Promise<void> {
    const paths = this.paths()
    await mkdir(paths.dir, { recursive: true, mode: 0o700 })
    await chmod(paths.dir, 0o700).catch(() => undefined)
    let existing = ""
    try {
      existing = (await readFile(paths.tokenPath, "utf8")).trim()
    } catch {
      // create below
    }
    if (!existing) {
      existing = randomBytes(32).toString("hex")
      await writeFile(paths.tokenPath, existing, { mode: 0o600 })
    }
    await chmod(paths.tokenPath, 0o600).catch(() => undefined)
  }

  private async readToken(): Promise<string> {
    const token = (await readFile(this.paths().tokenPath, "utf8")).trim()
    if (!token) throw new HelperError("auth_failed", "Helper token file is empty")
    return token
  }

  private rejectAll(error: HelperError): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
      this.pending.delete(id)
    }
  }

  private attach(socket: Socket): void {
    this.socket = socket
    this.buffer = ""
    socket.on("data", (chunk: Buffer) => this.onData(chunk))
    socket.on("close", () => this.onSocketClosed(socket))
    socket.on("error", () => {
      // The close event performs cleanup.
    })
  }

  private detach(socket: Socket, rejectPending: boolean): void {
    if (this.socket === socket) {
      this.socket = undefined
      socket.removeAllListeners()
      socket.destroy()
      this.buffer = ""
      if (rejectPending) {
        this.rejectAll(new HelperError("helper_unavailable", "Helper connection closed"))
      }
    } else {
      socket.removeAllListeners()
      socket.destroy()
    }
  }

  private onSocketClosed(socket: Socket): void {
    if (this.socket !== socket) return
    this.socket = undefined
    this.buffer = ""
    this.needsLaunch = true
    this.rejectAll(new HelperError("helper_unavailable", "Helper connection closed unexpectedly"))
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8")
    for (;;) {
      const newline = this.buffer.indexOf("\n")
      if (newline < 0) break
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      let message: any
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (typeof message?.id !== "number") continue
      const entry = this.pending.get(message.id)
      if (!entry) continue
      this.pending.delete(message.id)
      clearTimeout(entry.timer)
      if (message.error) {
        const data = message.error.data ?? {}
        const code = typeof data.code === "string" ? data.code : "helper_error"
        const details =
          data && typeof data === "object"
            ? Object.fromEntries(Object.entries(data).filter(([key]) => key !== "code"))
            : undefined
        entry.reject(
          new HelperError(
            code,
            typeof message.error.message === "string" ? message.error.message : "Helper error",
            details,
          ),
        )
      } else {
        entry.resolve(message.result)
      }
    }
  }

  private sendRaw(socket: Socket, value: unknown): void {
    socket.write(`${JSON.stringify(value)}\n`)
  }

  private sendRequest<T>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    const socket = this.socket
    if (!socket || socket.destroyed) {
      return Promise.reject(new HelperError("helper_unavailable", "Helper is not connected"))
    }
    const id = this.nextId++
    const timeout = timeoutMs ?? this.requestTimeoutMs
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new HelperError("timeout", `Helper request "${method}" timed out after ${timeout}ms`))
      }, timeout)
      timer.unref?.()
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      try {
        this.sendRaw(socket, { jsonrpc: "2.0", id, method, params: params ?? {} })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(asHelperError(error))
      }
    })
  }

  private connectSocket(): Promise<Socket> {
    const paths = this.paths()
    return new Promise<Socket>((resolve, reject) => {
      const socket = connect(paths.socketPath)
      const onError = (error: Error) => {
        socket.removeListener("connect", onConnect)
        socket.destroy()
        reject(new HelperError("helper_unavailable", `Could not connect to helper: ${error.message}`))
      }
      const onConnect = () => {
        socket.removeListener("error", onError)
        resolve(socket)
      }
      socket.once("error", onError)
      socket.once("connect", onConnect)
    })
  }

  private async establish(allowShutdownOnMismatch: boolean): Promise<void> {
    const socket = await this.connectSocket()
    this.attach(socket)
    try {
      const token = await this.readToken()
      const helloResult = await this.sendRequest<Partial<HelperPing> & { ok?: boolean }>(
        "hello",
        { token, client: "opencode-computer-use", version: "0.1.0" },
        Math.max(this.requestTimeoutMs, 5_000),
      )
      // The real helper's hello returns {ok:true}; fetch ping details in that case so build
      // mismatch detection works against both the real helper and test servers.
      const hello: HelperPing & { ok?: boolean } =
        typeof helloResult?.build === "string"
          ? (helloResult as HelperPing & { ok?: boolean })
          : {
              ...(await this.sendRequest<HelperPing>(
                "ping",
                {},
                Math.max(this.requestTimeoutMs, 5_000),
              )),
              ok: helloResult?.ok,
            }
      if (this.buildId && hello?.build && hello.build !== this.buildId) {
        if (allowShutdownOnMismatch) {
          try {
            await this.sendRequest("shutdown", {}, 2_000)
            // Wait for the old helper to drop the connection and remove its socket before
            // relaunching, otherwise the relaunch can reconnect to the old process first.
            await this.waitForSocketClose(socket, 1_500)
          } catch {
            // Continue with relaunch even if the old helper did not acknowledge.
          }
        }
        this.detach(socket, false)
        throw new HelperError(
          "helper_version_mismatch",
          `Running helper build ${hello.build} does not match required build ${this.buildId}`,
        )
      }
      this.lastHello = hello
    } catch (error) {
      if (this.socket === socket) this.detach(socket, false)
      throw asHelperError(error)
    }
  }

  private waitForSocketClose(socket: Socket, timeoutMs: number): Promise<void> {
    if (socket.destroyed) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.removeListener("close", finish)
        socket.removeListener("error", finish)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      timer.unref?.()
      socket.once("close", finish)
      socket.once("error", finish)
    })
  }

  private async launch(): Promise<void> {
    if (this.ensureBuilt) {
      const built = await this.ensureBuilt()
      this.appPath = built.appPath
      this.buildId = built.buildId
    }
    if (!this.appPath) {
      throw new HelperError("helper_unavailable", "No helper app path configured")
    }
    await this.ensureRuntime()
    const paths = this.paths()
    await this.launcher({ appPath: this.appPath, socketPath: paths.socketPath, tokenPath: paths.tokenPath })
  }

  private async connectWithRetries(): Promise<void> {
    if (this.disposed) throw new HelperError("helper_unavailable", "Helper client is disposed")
    await this.ensureRuntime()

    let relaunchedForMismatch = false
    if (!this.needsLaunch) {
      try {
        await this.establish(true)
        return
      } catch (error) {
        const helperError = asHelperError(error)
        if (helperError.code === "auth_failed") throw helperError
        if (helperError.code === "helper_version_mismatch") relaunchedForMismatch = true
        // Otherwise no healthy helper is listening; launch one below.
      }
    }
    this.needsLaunch = false

    await this.launch()
    let deadline = Date.now() + this.connectTimeoutMs
    let lastError: HelperError | undefined

    for (;;) {
      try {
        await this.establish(!relaunchedForMismatch)
        return
      } catch (error) {
        const helperError = asHelperError(error)
        if (helperError.code === "auth_failed") throw helperError
        if (helperError.code === "helper_version_mismatch") {
          if (relaunchedForMismatch) throw helperError
          relaunchedForMismatch = true
          await this.launch()
          deadline = Date.now() + this.connectTimeoutMs
          continue
        }
        lastError = helperError
        if (Date.now() >= deadline) {
          throw new HelperError(
            "helper_unavailable",
            `Helper did not become ready within ${this.connectTimeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`,
          )
        }
        await delay(this.retryDelayMs)
      }
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.connected) return
    if (this.connecting) return this.connecting
    this.connecting = this.connectWithRetries().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.disposed) throw new HelperError("helper_unavailable", "Helper client is disposed")
    await this.ensureConnected()
    return this.sendRequest<T>(method, params)
  }

  async ping(): Promise<HelperPing> {
    return this.request<HelperPing>("ping")
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const socket = this.socket
    this.socket = undefined
    this.rejectAll(new HelperError("helper_unavailable", "Helper client disposed"))
    if (socket) {
      socket.removeAllListeners()
      socket.destroy()
    }
    if (this.connecting) {
      await this.connecting.catch(() => undefined)
    }
  }
}
