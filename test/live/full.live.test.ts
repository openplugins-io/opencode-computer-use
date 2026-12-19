import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AuditLog } from "../../src/audit"
import type { PendingApprovalView, PendingHandoffView } from "../../src/approval"
import type { ToolOutcome } from "../../src/actions"
import { ComputerEngine } from "../../src/engine"
import { ensureHelperBuilt } from "../../src/helper-build"
import { HelperClient } from "../../src/helper-client"
import type { HelperObservation } from "../../src/helper-protocol"
import { computerUseRuntimeDir } from "../../src/paths"
import { SettingsStore } from "../../src/settings"

const live = !!process.env.COMPUTER_USE_LIVE
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const fixtureApp = join(root, "bin", "FixtureApp.app")
const fixtureExecutable = join(fixtureApp, "Contents", "MacOS", "FixtureApp")
const probeExecutable = join(root, "bin", "TestProbe")
const fixtureBundleId = "com.danishhakim.computer-use-fixture"

type Probe = { frontmostBundleId: string; cursor: { x: number; y: number } }

function probe(): Probe {
  const output = execFileSync(probeExecutable, { encoding: "utf8" }).trim()
  return JSON.parse(output) as Probe
}

function killFixture() {
  try {
    execFileSync("/usr/bin/pkill", ["-f", fixtureExecutable], { stdio: "ignore" })
  } catch {
    // Not running.
  }
}

function fixtureRunning(): boolean {
  try {
    execFileSync("/usr/bin/pgrep", ["-f", fixtureExecutable], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

function expectFrontmostUnchanged(before: Probe) {
  const after = probe()
  expect(after.frontmostBundleId).toBe(before.frontmostBundleId)
  expect(after.frontmostBundleId).not.toBe(fixtureBundleId)
  return after
}

function cursorMoved(a: Probe, b: Probe): boolean {
  return Math.abs(a.cursor.x - b.cursor.x) > 2 || Math.abs(a.cursor.y - b.cursor.y) > 2
}

// Wraps the real helper client and samples TestProbe tightly around every
// background operation. A real mouse being moved by the person at the machine
// can move the pointer between samples; if the pointer keeps moving, the change
// is external. A helper-caused move lands and stays at a new location.
function guardBackgroundHelper(client: HelperClient) {
  let checks = 0
  let backgroundCalls = 0
  const guarded = {
    async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      const tracked =
        method === "app.open" ||
        method === "observe" ||
        method === "act" ||
        method === "overlay.configure"
      if (!tracked) return client.request<T>(method, params)
      const before = probe()
      const result = await client.request<T>(method, params)
      const after = probe()
      backgroundCalls += 1
      if (after.frontmostBundleId !== before.frontmostBundleId) {
        throw new Error(
          `Background ${method} changed the frontmost app from ${before.frontmostBundleId} to ${after.frontmostBundleId}`,
        )
      }
      if (after.frontmostBundleId === fixtureBundleId) {
        throw new Error(`Background ${method} brought FixtureApp to the front`)
      }
      if (cursorMoved(before, after)) {
        await delay(40)
        const confirm = probe()
        if (!cursorMoved(after, confirm) && cursorMoved(before, confirm)) {
          throw new Error(
            `Background ${method} moved the real cursor from (${before.cursor.x}, ${before.cursor.y}) to (${confirm.cursor.x}, ${confirm.cursor.y})`,
          )
        }
      }
      checks += 1
      return result
    },
  }
  return {
    helper: guarded,
    stats: () => ({ checks, backgroundCalls }),
  }
}

function element(obs: HelperObservation, identifier: string) {
  const found = obs.elements.find((item) => item.identifier === identifier)
  expect(found, `expected element with identifier ${identifier}`).toBeTruthy()
  return found!
}

function countOf(obs: HelperObservation): number {
  const label = obs.elements.find((item) => item.identifier === "fixture-count")
  const match = /count: (\d+)/.exec(label?.value ?? obs.treeText)
  return match ? Number(match[1]) : -1
}

function labelText(obs: HelperObservation, identifier: string): string {
  const item = obs.elements.find((entry) => entry.identifier === identifier)
  return item?.value ?? ""
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind: "app-access" | "action" | "foreground",
  timeoutMs?: number,
): Promise<PendingApprovalView>
function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind: "handoff",
  timeoutMs?: number,
): Promise<PendingHandoffView>
async function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind: "app-access" | "action" | "foreground" | "handoff",
  timeoutMs = 5_000,
): Promise<PendingApprovalView | PendingHandoffView> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const pending = engine.state(sessionID).pending
    if (pending && pending.kind === kind) return pending
    await delay(5)
  }
  throw new Error(`Timed out waiting for ${kind} pending prompt`)
}

function observationOf(outcome: ToolOutcome): HelperObservation {
  expect(outcome.observation, "expected fresh observation").toBeTruthy()
  return outcome.observation!
}

describe.skipIf(!live)("ComputerEngine full flow against FixtureApp (live)", () => {
  let tempDir: string
  let auditPath: string
  let settings: SettingsStore
  let audit: AuditLog
  let helper: HelperClient
  let guard: ReturnType<typeof guardBackgroundHelper>
  let engine: ComputerEngine
  let openedObservation: HelperObservation
  const sessionID = "live-full"

  beforeAll(async () => {
    if (!existsSync(fixtureApp) || !existsSync(probeExecutable)) {
      throw new Error("Fixture apps are missing. Run `node scripts/build-fixture.mjs` before live tests.")
    }
    killFixture()
    tempDir = mkdtempSync(join(tmpdir(), "computer-use-full-live-"))
    settings = new SettingsStore(join(tempDir, "config.json"))
    await settings.load()
    auditPath = join(tempDir, "audit.jsonl")
    audit = new AuditLog(auditPath)
    const built = await ensureHelperBuilt({ root })
    helper = new HelperClient({
      runtimeDir: computerUseRuntimeDir(),
      appPath: built.appPath,
      buildId: built.buildId,
    })
    const ping = await helper.ping()
    if (!ping.permissions.accessibility || !ping.permissions.screenRecording) {
      throw new Error(
        `Helper permissions are missing (accessibility=${ping.permissions.accessibility}, screenRecording=${ping.permissions.screenRecording}). ` +
          "Grant Accessibility (Device Control and Data Access) and Screen Recording (Screen & System Audio Recording) to 'ComputerUseHelper' (OpenCode Computer Use) in System Settings, then re-run live tests.",
      )
    }
    guard = guardBackgroundHelper(helper)
    engine = new ComputerEngine({
      helper: guard.helper,
      settings,
      audit,
      approvalTimeoutMs: 5_000,
    })
  }, 60000)

  afterAll(async () => {
    if (engine) {
      await engine.dispose().catch(() => undefined)
    }
    if (helper) {
      await helper.request("release", { lease: sessionID }).catch(() => undefined)
      await helper.dispose()
    }
    killFixture()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it("opens FixtureApp only after app-access approval and observes it in the background", async () => {
    const status = await engine.refreshHelper()
    expect(status.ready).toBe(true)
    expect(status.permissions).toEqual({ accessibility: true, screenRecording: true })

    const before = probe()
    expect(fixtureRunning()).toBe(false)

    const openPromise = engine.open(sessionID, { app: fixtureApp })
    const pending = await waitForPending(engine, sessionID, "app-access")

    expect(pending.kind).toBe("app-access")
    expect(pending.app).toEqual({ bundleId: fixtureBundleId, name: "Computer Use Fixture" })
    expect(pending.decisions).toEqual(["allow-session", "allow-always", "deny"])
    expect(pending.canAlwaysAllow).toBe(true)
    const waitingState = engine.state(sessionID)
    expect(waitingState.phase).toBe("waiting-approval")
    expect(waitingState.target).toBeUndefined()
    expect(fixtureRunning()).toBe(false)

    const replyState = await engine.approvalReply(sessionID, pending.id, "allow-session")
    expect(replyState.pending).toBeUndefined()
    const opened = await openPromise

    openedObservation = observationOf(opened)
    expect(opened.text).toContain("Computer Use Fixture")
    expect(opened.text).toContain("Increment")
    expect(opened.images).toHaveLength(1)
    expect(openedObservation.target.bundleId).toBe(fixtureBundleId)
    expect(openedObservation.target.title).toBe("Computer Use Fixture")
    expect(fixtureRunning()).toBe(true)
    expect(countOf(openedObservation)).toBe(0)
    expect(engine.state(sessionID).phase).toBe("idle")
    expect(engine.state(sessionID).target).toMatchObject({
      bundleId: fixtureBundleId,
      name: "Computer Use Fixture",
      pid: openedObservation.target.pid,
      windowId: openedObservation.target.windowId,
    })
    expectFrontmostUnchanged(before)
  })

  it("clicks Increment by ref without moving the real cursor or changing the frontmost app", async () => {
    const observed = await engine.observe(sessionID, { screenshot: false })
    const obs = observationOf(observed)
    expect(countOf(obs)).toBe(0)
    const increment = element(obs, "fixture-increment")
    expect(increment.frame).toBeTruthy()

    const before = probe()
    const outcome = await engine.act(sessionID, {
      actions: [{ type: "click", ref: increment.ref }],
    })

    expect(outcome.text).toContain("Completed 1 action(s) in Computer Use Fixture.")
    expect(outcome.text).toContain("✓ click")
    const afterObs = observationOf(outcome)
    expect(countOf(afterObs)).toBe(1)
    const state = engine.state(sessionID)
    expect(state.phase).toBe("idle")
    expect(state.cursor?.action).toBe("click")
    if (increment.frame) {
      expect(state.cursor?.x).toBeCloseTo(increment.frame.x + increment.frame.width / 2, 0)
      expect(state.cursor?.y).toBeCloseTo(increment.frame.y + increment.frame.height / 2, 0)
    }
    expectFrontmostUnchanged(before)
  })

  it("types Unicode text into the fixture text field in the background", async () => {
    const observed = await engine.observe(sessionID, { screenshot: false })
    const obs = observationOf(observed)
    const textElement = element(obs, "fixture-text")
    const unicode = "Unicode ✓ 世界 🌍 مرحبا"

    const before = probe()
    const outcome = await engine.act(sessionID, {
      actions: [{ type: "type", ref: textElement.ref, text: unicode, clear: true }],
    })

    expect(outcome.text).toContain("Completed 1 action(s)")
    expect(outcome.text).toContain("✓ type into")
    const afterObs = observationOf(outcome)
    expect(element(afterObs, "fixture-text").value).toBe(unicode)
    expect(element(afterObs, "fixture-text-state").value).toBe(`text: ${unicode}`)
    expectFrontmostUnchanged(before)
  })

  it("waits for Delete confirmation, leaves state unchanged on deny, and deletes on allow-once", async () => {
    const observed = await engine.observe(sessionID, { screenshot: false })
    const obs = observationOf(observed)
    expect(labelText(obs, "fixture-deleted") || obs.treeText).toContain("deleted: no")
    const deleteButton = element(obs, "fixture-delete")

    let deniedSettled = false
    const deniedPromise = engine.act(sessionID, {
      actions: [{ type: "click", ref: deleteButton.ref }],
      capture: "none",
    })
    void deniedPromise.then(
      () => {
        deniedSettled = true
      },
      () => {
        deniedSettled = true
      },
    )
    const actionPrompt = await waitForPending(engine, sessionID, "action")
    expect(actionPrompt.kind).toBe("action")
    expect(actionPrompt.title).toContain("Consequential action")
    expect(actionPrompt.risk?.label).toContain("Consequential action")
    expect(actionPrompt.summary.toLowerCase()).toContain("delete")
    expect(actionPrompt.decisions).toEqual(["allow-once", "deny"])
    expect(engine.state(sessionID).phase).toBe("waiting-approval")
    await delay(75)
    expect(deniedSettled).toBe(false)

    await engine.approvalReply(sessionID, actionPrompt.id, "deny")
    const denied = await deniedPromise
    expect(denied.text).toContain("Approval denied")
    expect(denied.text).toContain("The action was denied by the user.")
    expect(denied.text).toContain("not run: user denied")

    const afterDenyObs = observationOf(
      await engine.observe(sessionID, { screenshot: false }),
    )
    expect(labelText(afterDenyObs, "fixture-deleted") || afterDenyObs.treeText).toContain(
      "deleted: no",
    )

    const freshObs = observationOf(await engine.observe(sessionID, { screenshot: false }))
    const deleteAgain = element(freshObs, "fixture-delete")
    const before = probe()
    let allowedSettled = false
    const allowedPromise = engine.act(sessionID, {
      actions: [{ type: "click", ref: deleteAgain.ref }],
    })
    void allowedPromise.then(
      () => {
        allowedSettled = true
      },
      () => {
        allowedSettled = true
      },
    )
    const allowPrompt = await waitForPending(engine, sessionID, "action")
    await delay(75)
    expect(allowedSettled).toBe(false)
    await engine.approvalReply(sessionID, allowPrompt.id, "allow-once")
    const allowed = await allowedPromise

    expect(allowed.text).toContain("Completed 1 action(s)")
    expect(allowed.text).toContain("✓ click")
    const afterAllowObs = observationOf(allowed)
    expect(labelText(afterAllowObs, "fixture-deleted") || afterAllowObs.treeText).toContain(
      "deleted: yes",
    )
    expectFrontmostUnchanged(before)
  })

  it("hands off a secure field, never types the secret, and captures a fresh observation after Done", async () => {
    const observed = await engine.observe(sessionID, { screenshot: false })
    const obs = observationOf(observed)
    const secure = element(obs, "fixture-secure")
    expect(secure.secure).toBe(true)
    const secret = "super-secret-value"

    const handoffPromise = engine.act(sessionID, {
      actions: [{ type: "type", ref: secure.ref, text: secret }],
    })
    const pending = await waitForPending(engine, sessionID, "handoff")

    expect(pending.kind).toBe("handoff")
    expect(pending.title).toContain("OpenCode needs you in Computer Use Fixture")
    expect(pending.summary).toBe("Secure field")
    expect(pending.detail ?? "").toContain("secure field")
    expect(pending.detail ?? "").not.toContain(secret)
    expect(engine.state(sessionID).phase).toBe("handoff")

    const replyState = await engine.handoffReply(sessionID, pending.id, "done")
    expect(replyState.pending).toBeUndefined()
    const outcome = await handoffPromise

    expect(outcome.text).toContain("Paused for handoff in Computer Use Fixture.")
    expect(outcome.text).toContain(
      "✋ Handoff completed before action 1; the action was not run automatically.",
    )
    expect(outcome.text).toContain("✗ action 1 not run: handoff completed")
    expect(outcome.text).toContain("Review the fresh observation before continuing.")
    const fresh = observationOf(outcome)
    expect(fresh.snapshotId).not.toBe(obs.snapshotId)
    expect(fresh.treeText).toContain("Increment")
    expect(fresh.treeText).not.toContain(secret)
    expect(labelText(fresh, "fixture-secure-state") || fresh.treeText).toContain("secure: empty")
    expect(engine.state(sessionID).phase).toBe("idle")
  })

  it("blocks agent calls after Take over stops a pending batch until control is released", async () => {
    const observed = await engine.observe(sessionID, { screenshot: false })
    const obs = observationOf(observed)
    const deleteButton = element(obs, "fixture-delete")

    let settled = false
    const promise = engine.act(sessionID, {
      actions: [{ type: "click", ref: deleteButton.ref }],
      capture: "none",
    })
    void promise.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    const pending = await waitForPending(engine, sessionID, "action")
    expect(settled).toBe(false)

    const taken = await engine.takeOver(sessionID)
    expect(taken.phase).toBe("human")
    expect(taken.pending).toBeUndefined()
    const outcome = await promise
    expect(outcome.text).toContain("Stopped: The user has taken over.")
    expect(outcome.text).toContain("✗ action 1 not run: user took over")
    expect(engine.state(sessionID).phase).toBe("human")

    await expect(engine.observe(sessionID, {})).rejects.toMatchObject({ code: "human_control" })
    await expect(
      engine.act(sessionID, { actions: [{ type: "click", ref: deleteButton.ref }] }),
    ).rejects.toMatchObject({ code: "human_control" })

    const released = await engine.releaseControl(sessionID)
    expect(released.phase).toBe("idle")
    const after = observationOf(await engine.observe(sessionID, { screenshot: false }))
    expect(after.treeText).toContain("Increment")
    expect(deletedState(after)).toBe("deleted: yes")
  })

  it("writes audit entries for approvals, handoff, and actions without typed text", () => {
    const raw = readFileSync(auditPath, "utf8")
    const records = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(records.length).toBeGreaterThan(5)
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "app-access",
        decision: "allow-session",
        outcome: "allowed-session",
      }),
    )
    expect(records).toContainEqual(
      expect.objectContaining({ type: "approval", decision: "deny", outcome: "denied" }),
    )
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "approval",
        decision: "allow-once",
        outcome: "allowed",
      }),
    )
    expect(records).toContainEqual(
      expect.objectContaining({ type: "handoff", outcome: "completed" }),
    )
    expect(records.some((record) => record.type === "type" && record.outcome === "ok")).toBe(true)
    const typeRecord = records.find((record) => record.type === "type" && record.outcome === "ok")
    expect(typeRecord?.summary).toContain("hidden")
    expect(typeRecord?.summary).not.toContain("Unicode")
    expect(typeRecord?.chars).toBe([..."Unicode ✓ 世界 🌍 مرحبا"].length)
    expect(raw).not.toContain("Unicode")
    expect(raw).not.toContain("super-secret-value")
    expect(raw).not.toContain("hello")
    expect(statSync(auditPath).mode & 0o777).toBe(0o600)
    expect(guard.stats().backgroundCalls).toBeGreaterThanOrEqual(6)
    expect(guard.stats().checks).toBeGreaterThanOrEqual(6)
  })
})

function deletedState(obs: HelperObservation): string {
  const label = obs.elements.find((item) => item.identifier === "fixture-deleted")
  if (label?.value) return label.value
  const match = /deleted: (yes|no)/.exec(obs.treeText)
  return match ? `deleted: ${match[1]}` : ""
}
