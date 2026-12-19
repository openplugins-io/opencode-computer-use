import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HelperClient } from "../../src/helper-client"
import { ensureHelperBuilt } from "../../src/helper-build"
import {
  HelperError,
  type HelperActResult,
  type HelperElement,
  type HelperFrame,
  type HelperObservation,
  type HelperPreflight,
} from "../../src/helper-protocol"
import { computerUseRuntimeDir } from "../../src/paths"

const live = !!process.env.COMPUTER_USE_LIVE
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const fixtureApp = join(root, "bin", "FixtureApp.app")
const fixtureExecutable = join(fixtureApp, "Contents", "MacOS", "FixtureApp")
const probeExecutable = join(root, "bin", "TestProbe")
const fixtureBundleId = "com.danishhakim.computer-use-fixture"
const lease = "live-actions"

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

describe.skipIf(!live)("helper actions (live)", () => {
  let client: HelperClient
  let buildId: string

  const observe = (extra: Record<string, unknown> = {}) =>
    client.request<HelperObservation>("observe", { lease, tree: "compact", screenshot: false, ...extra })

  const preflight = (obs: HelperObservation, action: Record<string, unknown>) =>
    client.request<HelperPreflight>("preflight", { lease, snapshotID: obs.snapshotId, action })

  const act = (
    obs: HelperObservation,
    pf: HelperPreflight,
    action: Record<string, unknown>,
    delivery: "background" | "foreground" = "background",
  ) =>
    client.request<HelperActResult>("act", {
      lease,
      snapshotID: obs.snapshotId,
      preflightID: pf.preflightId,
      action,
      delivery,
    })

  const expectCode = async (promise: Promise<unknown>, code: string) => {
    const error = await promise.then(
      () => undefined,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(HelperError)
    expect((error as HelperError).code).toBe(code)
  }

  function element(obs: HelperObservation, identifier: string): HelperElement {
    const found = obs.elements.find((item) => item.identifier === identifier)
    expect(found, `expected element with identifier ${identifier}`).toBeTruthy()
    return found!
  }

  function countOf(obs: HelperObservation): number {
    const label = obs.elements.find((item) => item.identifier === "fixture-count")
    const match = /count: (\d+)/.exec(label?.value ?? obs.treeText)
    return match ? Number(match[1]) : -1
  }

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
    const ping = await client.ping()
    if (!ping.permissions.accessibility || !ping.permissions.screenRecording) {
      throw new Error(
        `Helper permissions are missing (accessibility=${ping.permissions.accessibility}, screenRecording=${ping.permissions.screenRecording}). ` +
          "Grant Accessibility (Device Control and Data Access) and Screen Recording (Screen & System Audio Recording) to 'ComputerUseHelper' (OpenCode Computer Use) in System Settings, then re-run live tests.",
      )
    }
    await client.request("app.open", { lease, app: fixtureApp })
  }, 60000)

  afterAll(async () => {
    if (client) {
      await client.request("release", { lease }).catch(() => undefined)
      await client.dispose()
    }
    killFixture()
  })

  it("clicks Increment by ref in the background without moving the cursor or frontmost app", async () => {
    const before = probe()
    const obs = await observe()
    expect(countOf(obs)).toBe(0)
    const increment = element(obs, "fixture-increment")
    expect(increment.frame).toBeTruthy()
    const action = { type: "click", ref: increment.ref }
    const pf = await preflight(obs, action)
    expect(pf.resolved).toBe(true)
    expect(pf.targets[0]).toMatchObject({ role: "AXButton", label: "Increment" })

    const result = await act(obs, pf, action)
    expect(result.ok).toBe(true)
    expect(result.cursor.action).toBe("click")
    const frame = increment.frame!
    expect(result.cursor.x).toBeCloseTo(frame.x + frame.width / 2, 0)
    expect(result.cursor.y).toBeCloseTo(frame.y + frame.height / 2, 0)

    const after = probe()
    expect(after.frontmostBundleId).toBe(before.frontmostBundleId)
    expect(after.frontmostBundleId).not.toBe(fixtureBundleId)
    expect(after.cursor.x).toBeCloseTo(before.cursor.x, 1)
    expect(after.cursor.y).toBeCloseTo(before.cursor.y, 1)

    const observed = await observe()
    expect(countOf(observed)).toBe(1)
  })

  it("resolves a coordinate click to the button and treats the custom zone as unresolved", async () => {
    const obs = await observe()
    const beforeCount = countOf(obs)
    const increment = element(obs, "fixture-increment")
    const frame = increment.frame!
    const center = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }
    const action = { type: "click", x: center.x, y: center.y }
    const pf = await preflight(obs, action)
    expect(pf.resolved).toBe(true)
    expect(pf.targets[0]).toMatchObject({ role: "AXButton", label: "Increment" })
    const result = await act(obs, pf, action)
    expect(result.ok).toBe(true)
    const afterClick = await observe()
    expect(countOf(afterClick)).toBe(beforeCount + 1)

    // Custom-drawn DangerZone sits directly below the DragPad row.
    const dragPad = element(afterClick, "fixture-dragpad")
    const padFrame = dragPad.frame!
    const customPoint = { x: padFrame.x + 90, y: padFrame.y + padFrame.height + 6 + 20 }
    const customAction = { type: "click", x: customPoint.x, y: customPoint.y }
    const customPf = await preflight(afterClick, customAction)
    expect(customPf.resolved).toBe(false)
    expect(customPf.targets).toEqual([])

    const customResult = await act(afterClick, customPf, customAction).catch((caught: unknown) => caught)
    if (customResult instanceof Error) {
      expect(customResult).toBeInstanceOf(HelperError)
      expect(["background_unsupported", "foreground_required"]).toContain((customResult as HelperError).code)
    } else {
      const performed = customResult as HelperActResult
      expect(performed.ok).toBe(true)
      const observed = await observe()
      const state = observed.elements.find((item) => item.identifier === "fixture-custom-state")
      if (performed.unverified === true) {
        expect(state?.value).toBe("custom-clicks: 0")
      } else {
        expect(state?.value).toBe("custom-clicks: 1")
      }
    }
  })

  it("supports type, set_value, append-by-focus, and rejects non-settable set_value", async () => {
    let obs = await observe()
    const typeAction = { type: "type", ref: element(obs, "fixture-text").ref, text: "hello 🌍 世界", clear: true }
    const typePf = await preflight(obs, typeAction)
    expect(typePf.resolved).toBe(true)
    expect((await act(obs, typePf, typeAction)).ok).toBe(true)
    obs = await observe()
    expect(element(obs, "fixture-text").value).toBe("hello 🌍 世界")

    const setAction = { type: "set_value", ref: element(obs, "fixture-text").ref, text: "replaced ✨" }
    const setPf = await preflight(obs, setAction)
    expect(setPf.resolved).toBe(true)
    expect((await act(obs, setPf, setAction)).ok).toBe(true)
    obs = await observe()
    expect(element(obs, "fixture-text").value).toBe("replaced ✨")

    const clickAction = { type: "click", ref: element(obs, "fixture-text").ref }
    const clickPf = await preflight(obs, clickAction)
    expect((await act(obs, clickPf, clickAction)).ok).toBe(true)
    obs = await observe()
    const appendAction = { type: "type", text: " plus" }
    const appendPf = await preflight(obs, appendAction)
    expect(appendPf.resolved).toBe(true)
    expect(appendPf.targets[0]?.role).toBe("AXTextField")
    expect((await act(obs, appendPf, appendAction)).ok).toBe(true)
    obs = await observe()
    expect(element(obs, "fixture-text").value).toBe("replaced ✨ plus")

    const labelAction = { type: "set_value", ref: element(obs, "fixture-count").ref, text: "nope" }
    const labelPf = await preflight(obs, labelAction)
    await expectCode(act(obs, labelPf, labelAction), "invalid_request")

    // Typing with a ref must target a text field, never whatever happens to be focused.
    const buttonTypeAction = {
      type: "type",
      ref: element(obs, "fixture-increment").ref,
      text: "must not type",
    }
    await expectCode(preflight(obs, buttonTypeAction), "invalid_request")
  })

  it("presses the app menu's Cmd+K item in the background and rejects invalid chords", async () => {
    const obs = await observe()
    const action = { type: "keypress", keys: ["cmd", "k"] }
    const pf = await preflight(obs, action)
    expect(pf.resolved).toBe(true)
    const result = await act(obs, pf, action)
    expect(result.ok).toBe(true)
    const after = await observe()
    expect(element(after, "fixture-key-state").value).toBe("key: cmd+k")

    await expectCode(preflight(after, { type: "keypress", keys: ["notakey"] }), "invalid_request")
    await expectCode(preflight(after, { type: "keypress", keys: [] }), "invalid_request")
    await expectCode(preflight(after, { type: "keypress", keys: ["cmd", "shift"] }), "invalid_request")

    const returnAction = { type: "keypress", keys: ["return"] }
    const returnPf = await preflight(after, returnAction)
    const returnResult = await act(after, returnPf, returnAction).catch((caught: unknown) => caught)
    if (returnResult instanceof Error) {
      expect(returnResult).toBeInstanceOf(HelperError)
      expect(["background_unsupported", "foreground_required"]).toContain((returnResult as HelperError).code)
    } else {
      expect((returnResult as HelperActResult).ok).toBe(true)
    }
  })

  it("scrolls the scroll area in the background", async () => {
    const obs = await observe()
    const scrollArea =
      obs.elements.find((item) => item.identifier === "fixture-scroll") ??
      obs.elements.find((item) => item.role === "AXScrollArea")
    expect(scrollArea).toBeTruthy()
    const barBefore = obs.elements.find((item) => item.role === "AXScrollBar")
    expect(Number(barBefore?.value ?? "0")).toBe(0)

    const action = { type: "scroll", ref: scrollArea!.ref, direction: "down", amount: 5 }
    const pf = await preflight(obs, action)
    expect(pf.resolved).toBe(true)
    expect(pf.targets[0]?.role).toBe("AXScrollArea")
    const result = await act(obs, pf, action)
    expect(result.ok).toBe(true)

    const after = await observe()
    const barAfter = after.elements.find((item) => item.role === "AXScrollBar")
    const row40 = after.elements.find((item) => item.identifier === "fixture-row-40")
    const barAdvanced = Number(barAfter?.value ?? "0") > 0
    const rowRevealed = row40?.offscreen === false
    expect(barAdvanced || rowRevealed).toBe(true)
  })

  it("enforces snapshot, window, ref, preflight, focus, and snapshotID freshness", async () => {
    // Window moves invalidate the old snapshot's bounds.
    let obs = await observe()
    const moveAction = { type: "click", ref: element(obs, "fixture-move").ref }
    const movePf = await preflight(obs, moveAction)
    expect((await act(obs, movePf, moveAction)).ok).toBe(true)
    // Using the pre-move snapshot after the window moved reports target_changed.
    const oldIncrement = element(obs, "fixture-increment").frame!
    await expectCode(
      preflight(obs, {
        type: "click",
        x: oldIncrement.x + oldIncrement.width / 2,
        y: oldIncrement.y + oldIncrement.height / 2,
      }),
      "target_changed",
    )
    const moved = await observe()
    expect(moved.target.originX).not.toBe(obs.target.originX)

    // Replacing the increment button invalidates its old snapshot ref.
    obs = moved
    const oldIncrementRef = element(obs, "fixture-increment").ref
    const replaceAction = { type: "click", ref: element(obs, "fixture-replace").ref }
    const replacePf = await preflight(obs, replaceAction)
    expect((await act(obs, replacePf, replaceAction)).ok).toBe(true)
    await expectCode(preflight(obs, { type: "click", ref: oldIncrementRef }), "ref_invalid")

    // A preflight is single-use.
    obs = await observe()
    const beforeCount = countOf(obs)
    const clickAction = { type: "click", ref: element(obs, "fixture-increment").ref }
    const clickPf = await preflight(obs, clickAction)
    expect((await act(obs, clickPf, clickAction)).ok).toBe(true)
    await expectCode(act(obs, clickPf, clickAction), "stale_preflight")
    const afterClick = await observe()
    expect(countOf(afterClick)).toBe(beforeCount + 1)

    // Another helper action between preflight and act invalidates the earlier preflight.
    obs = afterClick
    const firstAction = { type: "click", ref: element(obs, "fixture-increment").ref }
    const firstPf = await preflight(obs, firstAction)
    const textAction = { type: "click", ref: element(obs, "fixture-text").ref }
    const textPf = await preflight(obs, textAction)
    expect((await act(obs, textPf, textAction)).ok).toBe(true)
    await expectCode(act(obs, firstPf, firstAction), "stale_preflight")

    // An external focus change (another lease focusing the secure field) invalidates the earlier preflight.
    obs = await observe()
    const focusTargetAction = { type: "click", ref: element(obs, "fixture-increment").ref }
    const focusTargetPf = await preflight(obs, focusTargetAction)
    const otherLease = "live-actions-other"
    await client.request("app.open", { lease: otherLease, app: fixtureBundleId })
    const focusSecure = async () => {
      const otherObs = await client.request<HelperObservation>("observe", {
        lease: otherLease,
        tree: "compact",
        screenshot: false,
      })
      const secureRef = element(otherObs, "fixture-secure").ref
      const focusAction = { type: "click", ref: secureRef }
      const pf = await client.request<HelperPreflight>("preflight", {
        lease: otherLease,
        snapshotID: otherObs.snapshotId,
        action: focusAction,
      })
      return client
        .request<HelperActResult>("act", {
          lease: otherLease,
          snapshotID: otherObs.snapshotId,
          preflightID: pf.preflightId,
          action: focusAction,
          delivery: "background",
        })
        .catch((caught: unknown) => caught as HelperError)
    }
    const focusResult = await focusSecure()
    expect(focusResult).not.toBeInstanceOf(Error)
    expect((focusResult as HelperActResult).ok).toBe(true)
    const otherObs = await client.request<HelperObservation>("observe", {
      lease: otherLease,
      tree: "compact",
      screenshot: false,
    })
    expect(otherObs.secureFieldFocused).toBe(true)
    await expectCode(act(obs, focusTargetPf, focusTargetAction), "stale_preflight")
    // Restore focus to the ordinary text field and release the helper lease.
    const restoreAction = { type: "click", ref: element(otherObs, "fixture-text").ref }
    const restorePf = await client.request<HelperPreflight>("preflight", {
      lease: otherLease,
      snapshotID: otherObs.snapshotId,
      action: restoreAction,
    })
    await client
      .request("act", {
        lease: otherLease,
        snapshotID: otherObs.snapshotId,
        preflightID: restorePf.preflightId,
        action: restoreAction,
        delivery: "background",
      })
      .catch(() => undefined)
    await client.request("release", { lease: otherLease }).catch(() => undefined)

    // Mismatched snapshotID is rejected as stale_snapshot.
    obs = await observe()
    const mismatchAction = { type: "click", ref: element(obs, "fixture-increment").ref }
    const mismatchPf = await preflight(obs, mismatchAction)
    await expectCode(
      client.request("act", {
        lease,
        snapshotID: "not-the-current-snapshot",
        preflightID: mismatchPf.preflightId,
        action: mismatchAction,
        delivery: "background",
      }),
      "stale_snapshot",
    )
  })

  it("updates the virtual cursor and overlay without foreground side effects", async () => {
    const before = probe()
    const obs = await observe()
    await client.request("overlay.configure", { lease, enabled: true })
    const beforeFrame = await client.request<HelperFrame>("frame", { lease, maxWidth: 480 })
    const action = { type: "click", ref: element(obs, "fixture-increment").ref }
    const pf = await preflight(obs, action)
    const result = await act(obs, pf, action)
    expect(result.cursor.seq).toBeGreaterThan(beforeFrame.cursor?.seq ?? 0)
    const after = probe()
    expect(after.frontmostBundleId).toBe(before.frontmostBundleId)
    expect(after.cursor.x).toBeCloseTo(before.cursor.x, 1)
    expect(after.cursor.y).toBeCloseTo(before.cursor.y, 1)
    await client.request("overlay.configure", { lease, enabled: false })
  })

  it("rejects background drag without consuming the preflight, then drags in the foreground", async () => {
    const before = probe()
    expect(before.frontmostBundleId).not.toBe(fixtureBundleId)
    const obs = await observe()
    const pad = element(obs, "fixture-dragpad")
    const frame = pad.frame!
    const from = { x: frame.x + 24, y: frame.y + frame.height / 2 }
    const to = { x: frame.x + frame.width - 24, y: frame.y + frame.height / 2 }
    const action = { type: "drag", from, to, durationMs: 300 }
    const pf = await preflight(obs, action)
    await expectCode(act(obs, pf, action), "background_unsupported")

    // The same preflight stays available for the foreground retry.
    const result = await act(obs, pf, action, "foreground")
    expect(result.ok).toBe(true)
    expect(result.cursor.x).toBeCloseTo(to.x, 0)
    expect(result.cursor.y).toBeCloseTo(to.y, 0)
    expect(result.cursor.action).toBe("drag")
    expect(probe().frontmostBundleId).toBe(fixtureBundleId)

    const after = await observe()
    const dragState = element(after, "fixture-drag-state").value ?? ""
    expect(dragState).not.toBe("drag: none")
    expect(dragState).toMatch(/^drag: \d+$/)
  })

  it("answers ping within the guard while a longer drag action runs", async () => {
    const obs = await observe()
    const pad = element(obs, "fixture-dragpad")
    const frame = pad.frame!
    const action = {
      type: "drag",
      from: { x: frame.x + 24, y: frame.y + frame.height / 2 },
      to: { x: frame.x + frame.width - 24, y: frame.y + frame.height / 2 },
      durationMs: 600,
    }
    const pf = await preflight(obs, action)
    const pending = act(obs, pf, action, "foreground")
    const pingStart = Date.now()
    await client.ping()
    expect(Date.now() - pingStart).toBeLessThan(1000)
    const result = await pending
    expect(result.ok).toBe(true)
  }, 15000)

  it("activates the fixture and clicks via foreground delivery when requested", async () => {
    const obs = await observe()
    const beforeCount = countOf(obs)
    const action = { type: "click", ref: element(obs, "fixture-increment").ref }
    const pf = await preflight(obs, action)
    const result = await act(obs, pf, action, "foreground")
    expect(result.ok).toBe(true)
    expect(probe().frontmostBundleId).toBe(fixtureBundleId)
    const after = await observe()
    expect(countOf(after)).toBe(beforeCount + 1)
  })

  it("serializes overlapping actions from two leases on the same app", async () => {
    const leaseB = "live-actions-b"
    const baseline = await observe()
    const beforeCount = countOf(baseline)
    await client.request("app.open", { lease: leaseB, app: fixtureBundleId })
    try {
      const obsA = await observe()
      const obsB = await client.request<HelperObservation>("observe", {
        lease: leaseB,
        tree: "compact",
        screenshot: false,
      })
      const actionA = { type: "click", ref: element(obsA, "fixture-increment").ref }
      const actionB = { type: "click", ref: element(obsB, "fixture-increment").ref }
      const pfA = await preflight(obsA, actionA)
      const pfB = await client.request<HelperPreflight>("preflight", {
        lease: leaseB,
        snapshotID: obsB.snapshotId,
        action: actionB,
      })

      const [resultA, resultB] = await Promise.all([
        act(obsA, pfA, actionA),
        client.request<HelperActResult>("act", {
          lease: leaseB,
          snapshotID: obsB.snapshotId,
          preflightID: pfB.preflightId,
          action: actionB,
          delivery: "background",
        }),
      ])
      expect(resultA.ok).toBe(true)
      expect(resultB.ok).toBe(true)
      const after = await observe()
      expect(countOf(after)).toBe(beforeCount + 2)
    } finally {
      await client.request("release", { lease: leaseB }).catch(() => undefined)
    }
  })

  it("fails fast on a closed target and cleans up on release", async () => {
    const obs = await observe()
    const action = { type: "click", ref: element(obs, "fixture-increment").ref }
    const pf = await preflight(obs, action)
    killFixture()
    const start = Date.now()
    const error = await act(obs, pf, action).then(
      () => undefined,
      (caught: unknown) => caught,
    )
    expect(Date.now() - start).toBeLessThan(3000)
    expect(error).toBeInstanceOf(HelperError)
    expect(["window_not_found", "target_changed"]).toContain((error as HelperError).code)

    await client.request("release", { lease })
    await expectCode(client.request("frame", { lease, maxWidth: 480 }), "no_target")
  })
})
