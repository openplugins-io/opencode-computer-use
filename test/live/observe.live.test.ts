import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HelperClient } from "../../src/helper-client"
import { ensureHelperBuilt } from "../../src/helper-build"
import type { HelperApp, HelperFrame, HelperObservation } from "../../src/helper-protocol"
import { computerUseRuntimeDir } from "../../src/paths"

const live = !!process.env.COMPUTER_USE_LIVE
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const fixtureApp = join(root, "bin", "FixtureApp.app")
const fixtureExecutable = join(fixtureApp, "Contents", "MacOS", "FixtureApp")
const probeExecutable = join(root, "bin", "TestProbe")
const fixtureBundleId = "com.danishhakim.computer-use-fixture"
const lease = "live-observe"

type Probe = { frontmostBundleId: string; cursor: { x: number; y: number } }

function probe(): Probe {
  const output = execFileSync(probeExecutable, { encoding: "utf8" }).trim()
  return JSON.parse(output) as Probe
}

function pngSize(base64: string): { width: number; height: number; validSignature: boolean } {
  const bytes = Buffer.from(base64, "base64")
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  const validSignature = signature.every((value, index) => bytes[index] === value)
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    validSignature,
  }
}

function killFixture() {
  try {
    execFileSync("/usr/bin/pkill", ["-f", fixtureExecutable], { stdio: "ignore" })
  } catch {
    // Not running.
  }
}

describe.skipIf(!live)("helper observe (live)", () => {
  let client: HelperClient
  let buildId: string
  let observation: HelperObservation

  beforeAll(async () => {
    if (!existsSync(fixtureApp) || !existsSync(probeExecutable)) {
      throw new Error("Fixture apps are missing. Run `node scripts/build-fixture.mjs` before live tests.")
    }
    killFixture()
    const built = await ensureHelperBuilt({ root })
    buildId = built.buildId
    client = new HelperClient({
      runtimeDir: computerUseRuntimeDir(),
      appPath: built.appPath,
      buildId,
    })
  })

  afterAll(async () => {
    if (client) {
      await client.request("release", { lease }).catch(() => undefined)
      await client.dispose()
    }
    killFixture()
  })

  it("reports helper permissions and build", async () => {
    const ping = await client.ping()
    expect(ping.build).toBe(buildId)
    if (!ping.permissions.accessibility || !ping.permissions.screenRecording) {
      await client.request("permissions.request").catch(() => undefined)
      throw new Error(
        `Helper permissions are missing (accessibility=${ping.permissions.accessibility}, screenRecording=${ping.permissions.screenRecording}). ` +
          "Grant Accessibility (Device Control and Data Access) and Screen Recording (Screen & System Audio Recording) to 'ComputerUseHelper' (OpenCode Computer Use) in System Settings, then re-run live tests.",
      )
    }
    expect(ping.permissions).toEqual({ accessibility: true, screenRecording: true })
  })

  it("opens FixtureApp in the background without moving the cursor or frontmost app", async () => {
    const before = probe()
    await client.request("app.open", { lease, app: fixtureApp })
    const after = probe()
    expect(after.frontmostBundleId).toBe(before.frontmostBundleId)
    expect(after.frontmostBundleId).not.toBe(fixtureBundleId)
    expect(after.cursor.x).toBeCloseTo(before.cursor.x, 1)
    expect(after.cursor.y).toBeCloseTo(before.cursor.y, 1)
    const apps = await client.request<{ apps: HelperApp[] }>("apps.list")
    const fixture = apps.apps.find((app) => app.bundleId === fixtureBundleId)
    expect(fixture).toBeTruthy()
    expect(fixture?.active).toBe(false)
    expect(fixture?.windowIds.length).toBeGreaterThanOrEqual(1)
  })

  it("observes the main window with AX tree, redaction, and a logical-size PNG", async () => {
    observation = await client.request<HelperObservation>("observe", {
      lease,
      tree: "compact",
      screenshot: true,
    })
    expect(observation.snapshotId).toBeTruthy()
    expect(observation.target.bundleId).toBe(fixtureBundleId)
    expect(observation.target.title).toBe("Computer Use Fixture")
    expect(observation.treeText).toContain("fixture-text")
    expect(observation.treeText).toContain("hello")
    expect(observation.treeText).toContain("Increment")
    expect(observation.treeText).toContain("count: 0")
    expect(observation.treeText).toContain("fixture-secure")
    expect(observation.treeText).toContain("Row 1")
    expect(observation.treeText).toMatch(/Row 40|omitted/)
    expect(observation.treeText).not.toContain("second-window")
    expect(observation.elements.length).toBeGreaterThan(5)
    const secure = observation.elements.find((element) => element.secure)
    expect(secure?.value ?? "••••").toBe("••••")

    expect(observation.image).toBeTruthy()
    const image = observation.image!
    const png = pngSize(image.pngBase64)
    expect(png.validSignature).toBe(true)
    expect(png.width).toBe(image.imageWidth)
    expect(png.height).toBe(image.imageHeight)
    if (observation.target.logicalWidth <= 1600 && observation.target.logicalHeight <= 1600) {
      expect(image.imageWidth).toBe(image.logicalWidth)
      expect(image.imageHeight).toBe(image.logicalHeight)
    }
    expect(image.logicalWidth).toBe(observation.target.logicalWidth)
    expect(image.logicalHeight).toBe(observation.target.logicalHeight)
  })

  it("returns live JPEG frames without changing the target geometry", async () => {
    const first = await client.request<HelperFrame>("frame", { lease, maxWidth: 960 })
    expect(first.jpegBase64.startsWith("/9j/")).toBe(true)
    expect(first.width).toBeLessThanOrEqual(960)
    expect(first.logicalWidth).toBe(observation.target.logicalWidth)
    expect(first.logicalHeight).toBe(observation.target.logicalHeight)
    const second = await client.request<HelperFrame>("frame", { lease, maxWidth: 960 })
    expect(second.width).toBe(first.width)
    expect(second.height).toBe(first.height)
    expect(second.logicalWidth).toBe(first.logicalWidth)
    expect(second.jpegBase64.length).toBeGreaterThan(100)
  })

  it("handles tree none, duplicate-title second window, and typed window errors", async () => {
    const noTree = await client.request<HelperObservation>("observe", {
      lease,
      tree: "none",
      screenshot: false,
    })
    expect(noTree.treeText).toBe("")
    expect(noTree.elements).toEqual([])
    expect(noTree.image).toBeUndefined()

    const apps = await client.request<{ apps: HelperApp[] }>("apps.list")
    const fixture = apps.apps.find((app) => app.bundleId === fixtureBundleId)!
    const otherWindowId = fixture.windowIds.find((id) => id !== observation.target.windowId)
    expect(otherWindowId).toBeTruthy()
    const second = await client.request<HelperObservation>("observe", {
      lease,
      window: String(otherWindowId),
      tree: "compact",
      screenshot: false,
    })
    expect(second.target.title).toBe("Computer Use Fixture")
    expect(second.target.windowId).toBe(otherWindowId)
    expect(second.treeText).toContain("second-window")
    expect(second.treeText).not.toContain("Increment")

    const error = await client
      .request("observe", { lease, window: "99999999", tree: "compact", screenshot: false })
      .catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: "window_not_found" })

    // Restore the main target for the remaining tests.
    observation = await client.request<HelperObservation>("observe", {
      lease,
      app: fixtureApp,
      tree: "compact",
      screenshot: false,
    })
    expect(observation.treeText).toContain("Increment")
    expect(observation.treeText).not.toContain("second-window")
  })

  it("answers ping while an observation is running and finishes within the guard", async () => {
    const start = Date.now()
    const pending = client.request<HelperObservation>("observe", {
      lease,
      tree: "full",
      screenshot: true,
    })
    const pingStart = Date.now()
    await client.ping()
    expect(Date.now() - pingStart).toBeLessThan(1000)
    const full = await pending
    expect(Date.now() - start).toBeLessThan(8000)
    expect(full.treeText).toContain("Increment")
    expect(full.snapshotId).toBeTruthy()
    observation = full
  })

  it("supports compact and full trees with bounded output", async () => {
    const compact = await client.request<HelperObservation>("observe", {
      lease,
      tree: "compact",
      screenshot: false,
    })
    const full = await client.request<HelperObservation>("observe", {
      lease,
      tree: "full",
      screenshot: false,
    })
    expect(compact.treeText).toContain("Increment")
    expect(full.treeText).toContain("Increment")
    expect(compact.treeText.length).toBeLessThanOrEqual(24_000 + 200)
    expect(full.treeText.length).toBeLessThanOrEqual(72_000 + 200)
    expect(typeof compact.truncated).toBe("boolean")
  })
})
