import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { HelperClient } from "../src/helper-client"
import { HelperError } from "../src/helper-protocol"
import { FakeHelperServer, rpcError } from "./helpers/fake-helper-server"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) {
    await fn()
  }
})

async function setup(options: { handler?: ConstructorParameters<typeof FakeHelperServer>[0]["handler"]; build?: string; token?: string; helloOkOnly?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-client-"))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const socketPath = join(dir, "h.sock")
  const tokenPath = join(dir, "t")
  const server = new FakeHelperServer({
    socketPath,
    token: options.token,
    build: options.build ?? "build-1",
    helloOkOnly: options.helloOkOnly,
    handler: options.handler,
  })
  cleanup.push(() => server.stop())
  return { dir, socketPath, tokenPath, server }
}

function makeClient(
  dir: string,
  overrides: Partial<ConstructorParameters<typeof HelperClient>[0]> = {},
) {
  const launches: Array<{ appPath: string; socketPath: string; tokenPath: string }> = []
  const client = new HelperClient({
    runtimeDir: dir,
    appPath: "/fake/ComputerUseHelper.app",
    buildId: "build-1",
    launcher: async (input) => {
      launches.push(input)
    },
    requestTimeoutMs: 200,
    connectTimeoutMs: 1500,
    retryDelayMs: 20,
    ...overrides,
  })
  cleanup.push(() => client.dispose())
  return { client, launches }
}

describe("HelperClient", () => {
  it("creates a 0600 token, authenticates with hello, and resolves requests", async () => {
    const { dir, tokenPath, server } = await setup()
    await server.start()
    const { client, launches } = makeClient(dir)
    const result = await client.request<{ version: string }>("ping")
    expect(result.version).toBe("0.1.0")
    expect(launches).toHaveLength(0)
    expect(server.requests[0].method).toBe("hello")
    expect(server.requests[0].params.client).toBe("opencode-computer-use")
    expect(server.requests[1].method).toBe("ping")
    const token = readFileSync(tokenPath, "utf8")
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600)
    expect(server.requests[0].params.token).toBe(token)
  })

  it("maps helper error data codes to HelperError", async () => {
    const { dir, server } = await setup({
      handler: (method) => {
        if (method === "fail") return rpcError("window_not_found", "No window")
        return { ok: true }
      },
    })
    await server.start()
    const { client } = makeClient(dir)
    const error = (await client.request("fail").catch((caught: unknown) => caught)) as HelperError
    expect(error).toBeInstanceOf(HelperError)
    expect(error.code).toBe("window_not_found")
    expect(error.message).toBe("No window")
  })

  it("times out a slow request without killing the connection", async () => {
    const { dir, server } = await setup({
      handler: (method) => {
        if (method === "slow") return new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 350))
        return { ok: true }
      },
    })
    await server.start()
    const { client } = makeClient(dir, { requestTimeoutMs: 80 })
    const error = (await client.request("slow").catch((caught: unknown) => caught)) as HelperError
    expect(error).toBeInstanceOf(HelperError)
    expect(error.code).toBe("timeout")
    await expect(client.request("fast")).resolves.toEqual({ ok: true })
  })

  it("rejects pending requests when the server closes and reconnects on the next request", async () => {
    const { dir, server } = await setup({
      handler: (method) => {
        if (method === "hang") return new Promise(() => undefined)
        return { ok: true }
      },
    })
    await server.start()
    const { client, launches } = makeClient(dir, { requestTimeoutMs: 5000 })
    await expect(client.request("ping")).resolves.toEqual({ ok: true })
    const pending = client.request("hang").catch((caught: unknown) => caught as HelperError)
    for (let i = 0; i < 50 && !server.requests.some((request) => request.method === "hang"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    server.closeAllClients()
    const error = (await pending) as HelperError
    expect(error).toBeInstanceOf(HelperError)
    expect(error.code).toBe("helper_unavailable")
    expect(client.connected).toBe(false)
    await expect(client.request("ping")).resolves.toEqual({ ok: true })
    expect(launches).toHaveLength(1)
    expect(launches[0]).toEqual({
      appPath: "/fake/ComputerUseHelper.app",
      socketPath: join(dir, "h.sock"),
      tokenPath: join(dir, "t"),
    })
  })

  it("launches the helper via the launcher when the socket is absent and reuses an existing token", async () => {
    const existingToken = "a".repeat(64)
    const { dir, tokenPath, server } = await setup({ token: existingToken })
    writeFileSync(tokenPath, existingToken, { mode: 0o600 })
    const { client, launches } = makeClient(dir, {
      launcher: async (input) => {
        launches.push(input)
        await server.start()
      },
    })
    await expect(client.request("ping")).resolves.toMatchObject({ version: "0.1.0" })
    expect(launches).toEqual([
      { appPath: "/fake/ComputerUseHelper.app", socketPath: join(dir, "h.sock"), tokenPath },
    ])
    expect(readFileSync(tokenPath, "utf8")).toBe(existingToken)
    expect(server.requests[0].params.token).toBe(existingToken)
  })

  it("shuts down and relaunches once when the running helper build differs, then succeeds", async () => {
    const { dir, socketPath, server } = await setup({ build: "old-build" })
    await server.start()
    let launches = 0
    const second = new FakeHelperServer({ socketPath, build: "build-1" })
    cleanup.push(() => second.stop())
    const { client } = makeClient(dir, {
      launcher: async () => {
        launches += 1
        await server.stop()
        await second.start()
      },
    })
    await expect(client.request("ping")).resolves.toMatchObject({ build: "build-1" })
    expect(server.shutdowns).toBe(1)
    expect(launches).toBe(1)
    expect(second.hellos).toBe(1)
  })

  it("falls back to ping for build checks when hello returns only {ok:true}", async () => {
    const { dir, socketPath, server } = await setup({ build: "old-build", helloOkOnly: true })
    await server.start()
    const second = new FakeHelperServer({ socketPath, build: "build-1", helloOkOnly: true })
    cleanup.push(() => second.stop())
    let launches = 0
    const { client } = makeClient(dir, {
      launcher: async () => {
        launches += 1
        await server.stop()
        await second.start()
      },
    })
    await expect(client.request("ping")).resolves.toMatchObject({ build: "build-1" })
    expect(server.shutdowns).toBe(1)
    expect(server.requests.filter((request) => request.method === "ping")).toHaveLength(1)
    expect(launches).toBe(1)
    expect(second.hellos).toBe(1)
    expect(second.requests.filter((request) => request.method === "ping")).toHaveLength(2)
  })

  it("throws helper_version_mismatch after one relaunch when the build still differs", async () => {
    const { dir, server } = await setup({ build: "old-build" })
    await server.start()
    const { client, launches } = makeClient(dir)
    const error = (await client.request("ping").catch((caught: unknown) => caught)) as HelperError
    expect(error).toBeInstanceOf(HelperError)
    expect(error.code).toBe("helper_version_mismatch")
    expect(server.shutdowns).toBe(1)
    expect(server.hellos).toBe(2)
    expect(launches).toHaveLength(1)
  })
})
