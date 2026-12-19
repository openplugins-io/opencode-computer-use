import { afterEach, describe, expect, it } from "vitest"
import type { ComputerAction } from "../src/actions"
import { EngineError } from "../src/errors"
import { HelperError } from "../src/helper-protocol"
import {
  makeActResult,
  makeCursor,
  makeFrame,
  makePreflight,
  makeTargetDescriptor,
} from "./helpers/fake-helper"
import {
  cleanupHarnesses,
  deferred,
  makeHarness,
  observationWithImage,
  openApproved,
  waitForPending,
  type EngineHarness,
} from "./helpers/harness"

afterEach(async () => {
  await cleanupHarnesses()
})

async function setupTarget(h: EngineHarness, sessionID = "s1"): Promise<string> {
  const opened = await openApproved(h.engine, sessionID, "TextEdit")
  const snapshotId = opened.observation?.snapshotId
  if (!snapshotId) throw new Error("open did not return an observation")
  h.helper.clearCalls()
  return snapshotId
}

function safePreflight(h: EngineHarness): void {
  h.helper.on("preflight", (_params, _helper, callIndex) =>
    makePreflight({
      preflightId: `pf-${callIndex + 1}`,
      targets: [makeTargetDescriptor({ label: "Save", title: "Save", identifier: "save" })],
    }),
  )
}

function securePreflight(h: EngineHarness): void {
  h.helper.on("preflight", () =>
    makePreflight({
      preflightId: "pf-secure",
      targets: [
        makeTargetDescriptor({
          label: "Password",
          title: "Password",
          identifier: "password",
          secure: true,
        }),
      ],
      focus: makeTargetDescriptor({
        role: "AXTextField",
        label: "Password",
        title: "Password",
        identifier: "password",
        secure: true,
      }),
      windowFlags: { secureFieldFocused: true, hasSecureFields: true, systemDialog: false },
    }),
  )
}

function riskyPreflight(h: EngineHarness): void {
  h.helper.on("preflight", () =>
    makePreflight({
      preflightId: "pf-delete",
      targets: [makeTargetDescriptor({ label: "Delete", title: "Delete", identifier: "delete" })],
    }),
  )
}

describe("ComputerEngine handoff", () => {
  it("hands off secure targets, resumes after done, and still runs the final observe", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 300 })
    await setupTarget(h)
    securePreflight(h)
    h.helper.on("observe", () => observationWithImage())
    const actions: ComputerAction[] = [
      { type: "type", text: "do-not-type-this" },
      { type: "click", ref: "e1" },
    ]

    const promise = h.engine.act("s1", { actions })
    const pending = await waitForPending(h.engine, "s1", "handoff")

    expect(pending.kind).toBe("handoff")
    expect(pending.title).toContain("OpenCode needs you in TextEdit")
    expect(pending.summary).toBe("Secure field")
    expect(pending.detail).toContain("secure field")
    expect(pending.detail).not.toContain("do-not-type-this")
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.engine.state("s1").phase).toBe("handoff")

    const replyState = await h.engine.handoffReply("s1", pending.id, "done")
    expect(replyState.pending).toBeUndefined()
    const outcome = await promise

    expect(h.helper.callsFor("preflight")).toHaveLength(1)
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(1)
    expect(outcome.text).toContain("Paused for handoff in TextEdit.")
    expect(outcome.text).toContain(
      "✋ Handoff completed before action 1; the action was not run automatically.",
    )
    expect(outcome.text).toContain("✗ action 1 not run: handoff completed")
    expect(outcome.text).toContain("✗ action 2 not run: handoff completed")
    expect(outcome.text).toContain("Review the fresh observation before continuing.")
    expect(outcome.text).toContain("TextEdit — Document")
    expect(outcome.observation).toBeDefined()
    expect(outcome.images).toHaveLength(1)
    expect(h.engine.state("s1").phase).toBe("idle")
  })

  it("stops the batch and later actions when the handoff is cancelled", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 300 })
    await setupTarget(h)
    securePreflight(h)
    h.helper.on("observe", () => observationWithImage())

    const promise = h.engine.act("s1", {
      actions: [
        { type: "type", text: "secret" },
        { type: "click", ref: "e1" },
      ],
    })
    const pending = await waitForPending(h.engine, "s1", "handoff")
    await h.engine.handoffReply("s1", pending.id, "cancelled")
    const outcome = await promise

    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(1)
    expect(outcome.text).toContain(
      "Stopped: The handoff was cancelled by the user. Stop and wait for their instruction.",
    )
    expect(outcome.text).toContain("✗ action 1 not run: handoff cancelled by user")
    expect(outcome.text).toContain("✗ action 2 not run: handoff cancelled by user")
    expect(outcome.observation).toBeDefined()
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.engine.state("s1").phase).toBe("idle")
  })

  it("handles handoff timeout and abort without acting or capturing", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 15 })
    await setupTarget(h)
    securePreflight(h)
    const timedOut = await h.engine.act("s1", {
      actions: [{ type: "type", text: "secret" }],
    })
    expect(timedOut.text).toContain(
      "Stopped: No handoff response was received; open OpenCode Desktop to continue.",
    )
    expect(timedOut.text).toContain("✗ action 1 not run: handoff timed out")
    expect(timedOut.observation).toBeUndefined()
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()

    const abortHarness = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(abortHarness)
    securePreflight(abortHarness)
    const controller = new AbortController()
    const promise = abortHarness.engine.act(
      "s1",
      { actions: [{ type: "type", text: "secret" }] },
      controller.signal,
    )
    await waitForPending(abortHarness.engine, "s1", "handoff")
    controller.abort()
    const aborted = await promise
    expect(aborted.text).toContain("Stopped: The request was stopped during the handoff.")
    expect(aborted.text).toContain("✗ action 1 not run: stopped by user")
    expect(aborted.observation).toBeUndefined()
    expect(abortHarness.helper.callsFor("act")).toHaveLength(0)
    expect(abortHarness.helper.callsFor("observe")).toHaveLength(0)
    expect(abortHarness.engine.state("s1").pending).toBeUndefined()
  })
})

describe("ComputerEngine pause", () => {
  it("cancels a pending app-access approval on pause, blocks calls, and resumes", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    const promise = h.engine.open("s1", { app: "TextEdit" })
    await waitForPending(h.engine, "s1", "app-access")

    const paused = await h.engine.setPaused("s1", true)
    expect(paused.paused).toBe(true)
    expect(paused.phase).toBe("paused")
    expect(paused.pending).toBeUndefined()
    const outcome = await promise
    expect(outcome.text).toContain(
      "Computer use was paused while waiting for approval. Wait for it to be resumed, then observe again.",
    )
    expect(h.helper.callsFor("app.open")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)

    await expect(h.engine.open("s1", { app: "TextEdit" })).rejects.toMatchObject({
      code: "paused_by_user",
    })
    await expect(h.engine.observe("s1", {})).rejects.toMatchObject({
      code: "paused_by_user",
    })
    await expect(
      h.engine.act("s1", { actions: [{ type: "wait", ms: 50 }] }),
    ).rejects.toMatchObject({ code: "paused_by_user" })

    const resumed = await h.engine.setPaused("s1", false)
    expect(resumed.paused).toBe(false)
    expect(resumed.phase).toBe("idle")
  })

  it("cancels a pending action approval on pause and requires a fresh observe after resume", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    const snapshotId = await setupTarget(h)
    riskyPreflight(h)
    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
    })
    await waitForPending(h.engine, "s1", "action")

    const paused = await h.engine.setPaused("s1", true)
    expect(paused.phase).toBe("paused")
    const outcome = await promise
    expect(outcome.text).toContain(
      "Computer use was paused while waiting for approval. Wait for it to be resumed, then observe again.",
    )
    expect(outcome.text).toContain("✗ action 1 not run: paused by user")
    expect(outcome.observation).toBeUndefined()
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()

    const resumed = await h.engine.setPaused("s1", false)
    expect(resumed.paused).toBe(false)
    expect(resumed.phase).toBe("idle")
    await expect(
      h.engine.act("s1", { actions: [{ type: "click", ref: "e1" }], capture: "none" }),
    ).rejects.toMatchObject({ code: "no_target" })

    const observed = await h.engine.observe("s1", {})
    expect(observed.text).toContain("TextEdit — Document")
    safePreflight(h)
    h.helper.on("observe", () => observationWithImage())
    const acted = await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    expect(acted.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(snapshotId).toBeTruthy()
  })

  it("stops before the next action when paused mid-batch and requires a fresh observe on resume", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    safePreflight(h)
    let pausedInsideAct = false
    h.helper.on("act", () => {
      if (!pausedInsideAct) {
        pausedInsideAct = true
        void h.engine.setPaused("s1", true)
      }
      return makeActResult()
    })

    const outcome = await h.engine.act("s1", {
      actions: [
        { type: "click", ref: "e1" },
        { type: "click", ref: "e2" },
      ],
    })

    expect(h.helper.callsFor("preflight")).toHaveLength(1)
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain("✗ action 2 not run: paused by user")
    expect(outcome.text).toContain(
      "Stopped: Computer use is paused. Wait for it to be resumed, then observe again.",
    )
    expect(outcome.observation).toBeUndefined()
    expect(h.engine.state("s1").paused).toBe(true)
    expect(h.engine.state("s1").phase).toBe("paused")

    await h.engine.setPaused("s1", false)
    await expect(
      h.engine.act("s1", { actions: [{ type: "click", ref: "e1" }], capture: "none" }),
    ).rejects.toMatchObject({ code: "no_target" })
    const observed = await h.engine.observe("s1", {})
    expect(observed.text).toContain("TextEdit — Document")
  })
})

describe("ComputerEngine takeover and control", () => {
  it("takes over during a pending approval, rejects calls, focuses, and releases for a fresh observe", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    riskyPreflight(h)
    const promise = h.engine.act("s1", {
      actions: [
        { type: "click", ref: "e1" },
        { type: "click", ref: "e2" },
      ],
    })
    await waitForPending(h.engine, "s1", "action")

    const taken = await h.engine.takeOver("s1")
    expect(taken.phase).toBe("human")
    expect(taken.pending).toBeUndefined()
    const outcome = await promise
    expect(outcome.text).toContain(
      "The user has taken over. Stop and wait for their instruction.",
    )
    expect(outcome.text).toContain("✗ action 1 not run: user took over")
    expect(outcome.text).toContain("✗ action 2 not run: user took over")
    expect(outcome.observation).toBeUndefined()
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)

    await expect(h.engine.observe("s1", {})).rejects.toMatchObject({ code: "human_control" })
    await expect(h.engine.open("s1", { app: "TextEdit" })).rejects.toMatchObject({
      code: "human_control",
    })
    await expect(
      h.engine.act("s1", { actions: [{ type: "click", ref: "e1" }] }),
    ).rejects.toMatchObject({ code: "human_control" })

    const focused = await h.engine.focusTarget("s1")
    expect(h.helper.callsFor("app.activate")).toEqual([{ lease: "s1" }])
    expect(focused.phase).toBe("human")
    expect(focused.error).toBeUndefined()

    const released = await h.engine.releaseControl("s1")
    expect(released.phase).toBe("idle")
    await expect(
      h.engine.act("s1", { actions: [{ type: "click", ref: "e1" }], capture: "none" }),
    ).rejects.toMatchObject({ code: "no_target" })

    const observed = await h.engine.observe("s1", {})
    expect(observed.text).toContain("TextEdit — Document")
    safePreflight(h)
    const acted = await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    expect(acted.text).toContain("Completed 1 action(s) in TextEdit.")
  })

  it("takes over during a pending handoff", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    securePreflight(h)
    const promise = h.engine.act("s1", {
      actions: [{ type: "type", text: "secret" }],
    })
    await waitForPending(h.engine, "s1", "handoff")

    const taken = await h.engine.takeOver("s1")
    expect(taken.phase).toBe("human")
    expect(taken.pending).toBeUndefined()
    const outcome = await promise
    expect(outcome.text).toContain(
      "The user has taken over. Stop and wait for their instruction.",
    )
    expect(outcome.text).toContain("✗ action 1 not run: user took over")
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("reports takeover when it happens during the only action in flight", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    safePreflight(h)
    const gate = deferred<ReturnType<typeof makeActResult>>()
    let started = false
    h.helper.on("act", async () => {
      started = true
      return await gate.promise
    })
    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
    })
    while (!started) await new Promise((resolve) => setTimeout(resolve, 1))

    await h.engine.takeOver("s1")
    gate.resolve(makeActResult())
    const outcome = await promise

    expect(outcome.text).toContain(
      "The user has taken over. Stop and wait for their instruction.",
    )
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.observation).toBeUndefined()
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").phase).toBe("human")
  })

  it("takes over mid-batch, lets the in-flight action finish, and stops before the next action", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    safePreflight(h)
    const gate = deferred<ReturnType<typeof makeActResult>>()
    let started = false
    h.helper.on("act", async () => {
      started = true
      return await gate.promise
    })
    const promise = h.engine.act("s1", {
      actions: [
        { type: "click", ref: "e1" },
        { type: "click", ref: "e2" },
      ],
    })
    while (!started) await new Promise((resolve) => setTimeout(resolve, 1))

    await h.engine.takeOver("s1")
    gate.resolve(makeActResult())
    const outcome = await promise

    expect(h.helper.callsFor("preflight")).toHaveLength(1)
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain("✗ action 2 not run: user took over")
    expect(outcome.text).toContain(
      "The user has taken over. Stop and wait for their instruction.",
    )
    expect(outcome.observation).toBeUndefined()
    expect(h.engine.state("s1").phase).toBe("human")
  })
})

describe("ComputerEngine aborts", () => {
  it("resolves and removes a pending approval card when aborted", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    riskyPreflight(h)
    const controller = new AbortController()
    const promise = h.engine.act(
      "s1",
      { actions: [{ type: "click", ref: "e1" }] },
      controller.signal,
    )
    await waitForPending(h.engine, "s1", "action")
    controller.abort()
    const outcome = await promise

    expect(outcome.text).toContain("Stopped: The request was stopped before approval was received.")
    expect(outcome.text).toContain("✗ action 1 not run: stopped by user")
    expect(outcome.observation).toBeUndefined()
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
  })

  it("interrupts a wait sleep through the abort signal and lists prior actions", async () => {
    const sleeps: number[] = []
    const h = await makeHarness({
      sleep: (ms, signal) => {
        sleeps.push(ms)
        if (ms <= 100) return Promise.resolve()
        return new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
        })
      },
    })
    await setupTarget(h)
    const controller = new AbortController()
    const promise = h.engine.act(
      "s1",
      {
        actions: [
          { type: "wait", ms: 100 },
          { type: "wait", ms: 5_000 },
        ],
      },
      controller.signal,
    )
    while (sleeps.length < 2) await new Promise((resolve) => setTimeout(resolve, 1))
    controller.abort()
    const outcome = await promise

    expect(outcome.text).toContain("Stopped: The request was stopped before the action ran.")
    expect(outcome.text).toContain("… waited 100ms")
    expect(outcome.text).toContain("✗ action 2 not run: stopped by user")
    expect(outcome.observation).toBeUndefined()
    expect(h.helper.callsFor("preflight")).toHaveLength(0)
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("does not run any action when the signal is already aborted", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    const controller = new AbortController()
    controller.abort()
    const outcome = await h.engine.act(
      "s1",
      {
        actions: [
          { type: "click", ref: "e1" },
          { type: "click", ref: "e2" },
        ],
      },
      controller.signal,
    )

    expect(outcome.text).toContain("Stopped: The request was stopped before the action ran.")
    expect(outcome.text).toContain("✗ action 1 not run: stopped by user")
    expect(outcome.text).toContain("✗ action 2 not run: stopped by user")
    expect(h.helper.callsFor("preflight")).toHaveLength(0)
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
  })

  it("stops before the next action when aborted after a completed action", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    safePreflight(h)
    const controller = new AbortController()
    h.helper.on("act", () => {
      controller.abort()
      return makeActResult()
    })
    const outcome = await h.engine.act(
      "s1",
      {
        actions: [
          { type: "click", ref: "e1" },
          { type: "click", ref: "e2" },
        ],
      },
      controller.signal,
    )

    expect(outcome.text).toContain("Stopped: The request was stopped before the action ran.")
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain("✗ action 2 not run: stopped by user")
    expect(outcome.observation).toBeUndefined()
    expect(h.helper.callsFor("preflight")).toHaveLength(1)
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
  })
})

describe("ComputerEngine frame, settings, activity, and disposal", () => {
  it("returns an error for frame without a target without calling the helper", async () => {
    const h = await makeHarness()
    const frame = await h.engine.frame("s1")
    expect(frame).toEqual({ error: "No target yet. Ask the agent to open or observe an app." })
    expect(h.helper.callsFor("frame")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("captures frames with cursor/target and never prompts or mutates the snapshot", async () => {
    const h = await makeHarness()
    const snapshotId = await setupTarget(h)
    const cursor = makeCursor({ x: 11, y: 22, seq: 7, action: "click" })
    h.helper.on("frame", () =>
      makeFrame({
        jpegBase64: "/9j/FRAME",
        width: 320,
        height: 240,
        logicalWidth: 800,
        logicalHeight: 600,
        cursor,
      }),
    )

    const frame = await h.engine.frame("s1", 640)
    expect(h.helper.callsFor("frame")).toEqual([{ lease: "s1", maxWidth: 640 }])
    expect(frame).toEqual({
      jpeg: "/9j/FRAME",
      width: 320,
      height: 240,
      logicalWidth: 800,
      logicalHeight: 600,
      cursor,
      target: {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        pid: 100,
        windowId: 501,
        title: "Document",
        logicalWidth: 800,
        logicalHeight: 600,
      },
    })
    expect(h.engine.state("s1").cursor).toEqual(cursor)
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.helper.callsFor("observe")).toHaveLength(0)

    safePreflight(h)
    await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    expect(h.helper.callsFor("preflight")[0].snapshotID).toBe(snapshotId)
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("surfaces frame errors such as permission_missing", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    h.helper.on("frame", () => {
      throw new HelperError("permission_missing", "Screen Recording permission is missing")
    })
    const frame = await h.engine.frame("s1")
    expect(frame.jpeg).toBeUndefined()
    expect(frame.error).toBe("Screen Recording permission is missing")
    expect(frame.target?.bundleId).toBe("com.apple.TextEdit")
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.helper.callsFor("observe")).toHaveLength(0)
  })

  it("stops serving frames when computer use is disabled", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    h.helper.clearCalls()
    await h.settings.update({ enabled: false })
    const frame = await h.engine.frame("s1")
    expect(frame.jpeg).toBeUndefined()
    expect(frame.error).toContain("disabled")
    expect(frame.target?.bundleId).toBe("com.apple.TextEdit")
    expect(h.helper.callsFor("frame")).toHaveLength(0)
  })

  it("stops serving frames after app access is denied or the session grant is revoked", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    await openApproved(h.engine, "s1", "TextEdit")
    h.helper.clearCalls()

    await h.settings.setAppPolicy("com.apple.TextEdit", "TextEdit", "deny")
    await h.engine.onAppPolicyChanged("com.apple.TextEdit")
    const denied = await h.engine.frame("s1")
    expect(denied.jpeg).toBeUndefined()
    expect(denied.error).toContain("not allowed")
    expect(h.helper.callsFor("frame")).toHaveLength(0)

    await h.settings.setAppPolicy("com.apple.TextEdit", "TextEdit", "ask")
    await h.engine.onAppPolicyChanged("com.apple.TextEdit")
    const revoked = await h.engine.frame("s1")
    expect(revoked.jpeg).toBeUndefined()
    expect(revoked.error).toContain("not allowed")
    expect(h.helper.callsFor("frame")).toHaveLength(0)

    await h.settings.setAppPolicy("com.apple.TextEdit", "TextEdit", "allow")
    await h.engine.onAppPolicyChanged("com.apple.TextEdit")
    const allowed = await h.engine.frame("s1")
    expect(allowed.error).toBeUndefined()
    expect(allowed.jpeg).toBeTruthy()
    expect(h.helper.callsFor("frame")).toHaveLength(1)
  })

  it("updates pane settings, reconfigures the overlay on toggle, and emits state and activity", async () => {
    const h = await makeHarness()
    const stateEvents: Array<{
      phase: string
      settings: {
        allowForeground: boolean
        showOverlay: boolean
        confirmRisky: boolean
        confirmAllActions: boolean
      }
    }> = []
    const activityEvents: Array<{ active: boolean; action: string }> = []
    h.engine.onStateChange = (_sessionID, state) => {
      stateEvents.push({ phase: state.phase, settings: state.settings })
    }
    h.engine.onActivity = (_sessionID, active, action) => {
      activityEvents.push({ active, action })
    }

    await openApproved(h.engine, "s1", "TextEdit")
    expect(activityEvents.map((event) => event.action)).toEqual([
      "Waiting for app access approval: TextEdit",
      "Opening TextEdit",
      "Opened TextEdit",
    ])
    expect(activityEvents.every((event) => event.active)).toBe(true)
    expect(stateEvents.some((event) => event.phase === "waiting-approval")).toBe(true)

    h.helper.clearCalls()
    const beforeSettingsEvents = stateEvents.length
    await h.settings.update({
      allowForeground: true,
      confirmRisky: false,
      confirmAllActions: true,
      showOverlay: false,
    })
    await h.engine.onSettingsChanged()
    expect(stateEvents.length).toBeGreaterThan(beforeSettingsEvents)
    expect(h.engine.state("s1").settings).toEqual({
      allowForeground: true,
      showOverlay: false,
      confirmRisky: false,
      confirmAllActions: true,
      approvalTimeoutSeconds: 180,
    })
    expect(h.helper.callsFor("overlay.configure")).toEqual([
      { lease: "s1", enabled: false },
    ])

    const afterFirstToggle = stateEvents.length
    await h.engine.onSettingsChanged()
    expect(h.helper.callsFor("overlay.configure")).toHaveLength(1)
    expect(stateEvents.length).toBeGreaterThan(afterFirstToggle)

    await h.settings.update({ showOverlay: true })
    await h.engine.onSettingsChanged()
    expect(h.helper.callsFor("overlay.configure")).toEqual([
      { lease: "s1", enabled: false },
      { lease: "s1", enabled: true },
    ])

    await h.settings.update({ confirmAllActions: false, confirmRisky: true })
    await h.engine.onSettingsChanged()

    await h.engine.observe("s1", {})
    expect(activityEvents.at(-1)).toEqual({ active: true, action: "Observed TextEdit" })

    safePreflight(h)
    await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    expect(activityEvents.map((event) => event.action)).toContain("Acting in TextEdit")

    riskyPreflight(h)
    const riskyPromise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(activityEvents.map((event) => event.action)).toContain(
      'Waiting for approval: click e1 "Delete"',
    )
    await h.engine.approvalReply("s1", pending.id, "deny")
    const riskyOutcome = await riskyPromise
    expect(riskyOutcome.text).toContain("Stopped: The action was denied by the user.")

    h.helper.on("observe", () => {
      throw new HelperError("window_not_found", "window gone")
    })
    const failed = await h.engine.observe("s1", {})
    expect(failed.text).toContain("Could not observe TextEdit: window gone")
    expect(activityEvents.at(-1)).toEqual({
      active: true,
      action: "Needs attention: TextEdit — Could not observe TextEdit: window gone",
    })
  })

  it("disposes sessions by cancelling prompts and releasing leases without shutting down the helper", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await openApproved(h.engine, "s1", "TextEdit")
    await openApproved(h.engine, "s2", "TextEdit")
    h.helper.clearCalls()
    riskyPreflight(h)
    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
    })
    await waitForPending(h.engine, "s1", "action")

    await h.engine.dispose()
    const outcome = await promise
    expect(outcome.text).toContain("Stopped: The request was stopped before approval was received.")
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.helper.callsFor("release").map((call) => call.lease).sort()).toEqual(["s1", "s2"])
    expect(h.helper.callsFor("shutdown")).toHaveLength(0)
  })
})
