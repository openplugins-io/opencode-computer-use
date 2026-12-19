import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { AuditLog } from "../src/audit"
import type { ComputerAction } from "../src/actions"
import { EngineError } from "../src/errors"
import { HelperError } from "../src/helper-protocol"
import {
  makeActResult,
  makeObservation,
  makePreflight,
  makeTargetDescriptor,
} from "./helpers/fake-helper"
import {
  cleanupHarnesses,
  makeHarness,
  observationWithImage,
  openApproved,
  SAMPLE_IMAGE,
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

function preflightByCall(h: EngineHarness, labels: string[]): void {
  h.helper.on("preflight", (_params, _helper, callIndex) => {
    const label = labels[Math.min(callIndex, labels.length - 1)] ?? "Save"
    return makePreflight({
      preflightId: `pf-${callIndex + 1}`,
      targets: [makeTargetDescriptor({ label, title: label, identifier: label.toLowerCase() })],
    })
  })
}

describe("ComputerEngine batches", () => {
  it("runs a safe batch with preflight before each mutation and a final auto observe", async () => {
    const h = await makeHarness()
    const snapshotId = await setupTarget(h)
    preflightByCall(h, ["Save", "Save", "Save"])
    h.helper.on("observe", () => observationWithImage())
    const actions: ComputerAction[] = [
      { type: "click", ref: "e1" },
      { type: "type", text: "Hello 🌍", ref: "e1" },
      { type: "keypress", keys: ["cmd", "k"] },
    ]

    const outcome = await h.engine.act("s1", { actions })

    expect(outcome.text).toContain("Completed 3 action(s) in TextEdit.")
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain('✓ type into e1 "Save" "Hello 🌍"')
    expect(outcome.text).toContain("✓ keypress cmd+k")
    expect(outcome.text).toContain("TextEdit — Document (com.apple.TextEdit)")
    expect(outcome.images).toEqual([
      { mime: "image/png", base64: SAMPLE_IMAGE.pngBase64, name: "computer-TextEdit.png" },
    ])
    expect(outcome.observation).toBeDefined()

    const preflights = h.helper.callsFor("preflight")
    expect(preflights).toHaveLength(3)
    preflights.forEach((params, index) => {
      expect(params).toEqual({
        lease: "s1",
        snapshotID: snapshotId,
        action: actions[index],
      })
    })
    const acts = h.helper.callsFor("act")
    expect(acts).toHaveLength(3)
    acts.forEach((params, index) => {
      expect(params).toEqual({
        lease: "s1",
        snapshotID: snapshotId,
        preflightID: `pf-${index + 1}`,
        action: actions[index],
        delivery: "background",
      })
    })
    expect(h.helper.callsFor("observe")).toEqual([
      {
        lease: "s1",
        app: "com.apple.TextEdit",
        tree: "compact",
        screenshot: true,
        window: "501",
      },
    ])
    expect(h.engine.state("s1").phase).toBe("idle")
  })

  it("sleeps for wait actions through the injected sleep with the batch signal and no helper calls", async () => {
    const sleeps: Array<{ ms: number; signal?: AbortSignal }> = []
    const h = await makeHarness({
      sleep: async (ms, signal) => {
        sleeps.push({ ms, signal })
      },
    })
    await setupTarget(h)
    sleeps.length = 0

    const outcome = await h.engine.act("s1", {
      actions: [
        { type: "wait", ms: 250 },
        { type: "wait", ms: 125 },
      ],
      capture: "none",
    })

    expect(sleeps.map((entry) => entry.ms)).toEqual([250, 125])
    expect(sleeps.every((entry) => entry.signal instanceof AbortSignal)).toBe(true)
    expect(sleeps.every((entry) => entry.signal?.aborted === false)).toBe(true)
    expect(h.helper.callsFor("preflight")).toHaveLength(0)
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(outcome.text).toContain("Completed 2 action(s) in TextEdit.")
    expect(outcome.text).toContain("… waited 250ms")
    expect(outcome.text).toContain("… waited 125ms")
  })

  it("asks for approval on risky targets, runs after allow-once, and continues the batch", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    preflightByCall(h, ["Save", "Delete", "Save"])
    h.helper.on("observe", () => observationWithImage())
    const actions: ComputerAction[] = [
      { type: "click", ref: "e1" },
      { type: "click", ref: "e2" },
      { type: "click", ref: "e3" },
    ]

    const promise = h.engine.act("s1", { actions })
    const pending = await waitForPending(h.engine, "s1", "action")

    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(pending).toMatchObject({
      kind: "action",
      app: { bundleId: "com.apple.TextEdit", name: "TextEdit" },
      canAlwaysAllow: false,
      decisions: ["allow-once", "deny"],
      risk: {
        label: "Consequential action (destructive)",
        reason: 'Target "Delete Delete delete" looks consequential (Delete).',
      },
    })
    expect(pending.summary).toBe('Allow click e2 "Delete"?')
    expect(pending.detail).toContain("(TextEdit — Document)")
    expect(h.engine.state("s1").phase).toBe("waiting-approval")

    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise

    expect(outcome.text).toContain("Completed 3 action(s) in TextEdit.")
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain('✓ click e2 "Delete"')
    expect(outcome.text).toContain('✓ click e3 "Save"')
    expect(outcome.observation).toBeDefined()
    expect(h.helper.callsFor("act")).toHaveLength(3)
    expect(h.helper.callsFor("act")[1]).toMatchObject({
      preflightID: "pf-2",
      delivery: "background",
    })
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("stops at a denied approval, reports the executed prefix, and lists later actions as not run", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    preflightByCall(h, ["Save", "Delete", "Save"])
    h.helper.on("observe", () => observationWithImage())
    const actions: ComputerAction[] = [
      { type: "click", ref: "e1" },
      { type: "click", ref: "e2" },
      { type: "click", ref: "e3" },
    ]

    const promise = h.engine.act("s1", { actions })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(h.helper.callsFor("act")).toHaveLength(1)
    await h.engine.approvalReply("s1", pending.id, "deny")
    const outcome = await promise

    expect(outcome.text).toContain("Stopped: The action was denied by the user.")
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain("✋ Approval denied for action 2.")
    expect(outcome.text).toContain("✗ action 2 not run: user denied")
    expect(outcome.text).toContain("✗ action 3 not run: user denied")
    expect(outcome.observation).toBeDefined()
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("observe")).toHaveLength(1)
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.engine.state("s1").phase).toBe("idle")
  })

  it("confirms coordinate actions using the preflight target label", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    h.helper.on("preflight", () =>
      makePreflight({
        preflightId: "pf-send",
        targets: [makeTargetDescriptor({ label: "Send", title: "Send", identifier: "send" })],
      }),
    )
    const action: ComputerAction = { type: "click", x: 100, y: 60 }

    const promise = h.engine.act("s1", { actions: [action], capture: "none" })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(pending.kind).toBe("action")
    expect(pending.summary).toBe("Allow click (100, 60)?")
    expect(pending.risk?.label).toBe("Consequential action (sending or sharing)")
    expect(pending.risk?.reason).toContain("Send")
    expect(h.helper.callsFor("act")).toHaveLength(0)

    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(outcome.text).toContain("✓ click (100, 60)")
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("act")[0].action).toEqual(action)
  })

  it("confirms unresolved coordinate targets unless confirmRisky is disabled", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    h.helper.on("preflight", () =>
      makePreflight({
        preflightId: "pf-unresolved",
        resolved: false,
        targets: [],
        focus: undefined,
      }),
    )

    const promise = h.engine.act("s1", {
      actions: [{ type: "click", x: 5, y: 7 }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(pending.risk?.label).toBe("Unidentified target")
    expect(pending.risk?.reason).toContain("Could not identify the control")
    expect(h.helper.callsFor("act")).toHaveLength(0)
    await h.engine.approvalReply("s1", pending.id, "deny")
    const denied = await promise
    expect(denied.text).toContain("Stopped: The action was denied by the user.")

    const relaxed = await makeHarness({ settings: { confirmRisky: false } })
    await setupTarget(relaxed)
    relaxed.helper.on("preflight", () =>
      makePreflight({
        preflightId: "pf-unresolved-2",
        resolved: false,
        targets: [],
        focus: undefined,
      }),
    )
    const outcome = await relaxed.engine.act("s1", {
      actions: [{ type: "click", x: 5, y: 7 }],
      capture: "none",
    })
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(relaxed.engine.state("s1").pending).toBeUndefined()
    expect(relaxed.helper.callsFor("act")).toHaveLength(1)
  })

  it("re-preflights once on stale_preflight and retries silently when the fresh verdict stays safe", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    preflightByCall(h, ["Save", "Save"])
    h.helper.on("act", (_params, _helper, callIndex) => {
      if (callIndex === 0) throw new HelperError("stale_preflight", "the target moved")
      return makeActResult()
    })

    const outcome = await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })

    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act")).toHaveLength(2)
    expect(h.helper.callsFor("act").map((call) => call.preflightID)).toEqual(["pf-1", "pf-2"])
    expect(h.engine.state("s1").pending).toBeUndefined()
    const records = readFileSync(join(h.dir, "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "click",
        outcome: "retry",
        errorCode: "stale_preflight",
      }),
    )
  })

  it("asks again before retrying when the fresh stale_preflight target is risky", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    preflightByCall(h, ["Save", "Delete"])
    h.helper.on("act", (_params, _helper, callIndex) => {
      if (callIndex === 0) throw new HelperError("stale_preflight", "focus changed")
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(pending.risk?.label).toBe("Consequential action (destructive)")
    expect(pending.summary).toBe('Allow click e1 "Delete"?')
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("preflight")).toHaveLength(2)

    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(h.helper.callsFor("act").map((call) => call.preflightID)).toEqual(["pf-1", "pf-2"])
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("stops after a second stale_preflight and reports the failure", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    preflightByCall(h, ["Save", "Save"])
    h.helper.on("observe", () => observationWithImage())
    h.helper.on("act", () => {
      throw new HelperError("stale_preflight", "the target keeps moving")
    })

    const outcome = await h.engine.act("s1", {
      actions: [
        { type: "click", ref: "e1" },
        { type: "click", ref: "e2" },
      ],
    })

    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act")).toHaveLength(2)
    expect(outcome.text).toContain("could not be completed because the target kept changing")
    expect(outcome.text).toContain('✗ action 1 failed: click e1 "Save"')
    expect(outcome.text).toContain("✗ action 2 not run: previous action failed")
    expect(outcome.observation).toBeDefined()
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("treats target_changed like stale_preflight for one retry", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    preflightByCall(h, ["Save", "Save"])
    h.helper.on("act", (_params, _helper, callIndex) => {
      if (callIndex === 0) throw new HelperError("target_changed", "window bounds changed")
      return makeActResult()
    })

    const outcome = await h.engine.act("s1", {
      actions: [{ type: "click", x: 20, y: 30 }],
      capture: "none",
    })
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act").map((call) => call.preflightID)).toEqual(["pf-1", "pf-2"])
  })

  it("stops background_unsupported when foreground fallback is disabled", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    await setupTarget(h)
    h.helper.on("preflight", () =>
      makePreflight({ preflightId: "pf-1", targets: [makeTargetDescriptor({ label: "Save" })] }),
    )
    h.helper.on("observe", () => observationWithImage())
    h.helper.on("act", () => {
      throw new HelperError("background_unsupported", "Background drag is unsupported", {
        foregroundAvailable: true,
      })
    })

    const outcome = await h.engine.act("s1", {
      actions: [
        { type: "drag", from: { x: 1, y: 1 }, to: { x: 10, y: 10 } },
        { type: "click", ref: "e1" },
      ],
    })

    expect(h.helper.callsFor("preflight")).toHaveLength(1)
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("act")[0].delivery).toBe("background")
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(outcome.text).toContain(
      "Background input is unavailable for this action. Enable foreground fallback in Settings or take over.",
    )
    expect(outcome.text).toContain("✗ action 1 not executed:")
    expect(outcome.text).toContain("✗ action 2 not run: foreground fallback disabled")
    expect(outcome.observation).toBeDefined()
  })

  it("stops foreground fallback when the foreground approval is denied", async () => {
    const h = await makeHarness({
      settings: { allowForeground: true },
      approvalTimeoutMs: 200,
    })
    await setupTarget(h)
    h.helper.on("preflight", () =>
      makePreflight({ preflightId: "pf-1", targets: [makeTargetDescriptor({ label: "Save" })] }),
    )
    h.helper.on("observe", () => observationWithImage())
    h.helper.on("act", () => {
      throw new HelperError("background_unsupported", "Background drag is unsupported")
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 10, y: 10 } }],
    })
    const pending = await waitForPending(h.engine, "s1", "foreground")
    expect(pending).toMatchObject({
      kind: "foreground",
      canAlwaysAllow: false,
      decisions: ["allow-once", "deny"],
    })
    expect(pending.title).toContain("Use foreground input in TextEdit?")
    expect(pending.summary).toContain("real mouse and keyboard")
    expect(h.helper.callsFor("act")).toHaveLength(1)

    await h.engine.approvalReply("s1", pending.id, "deny")
    const outcome = await promise
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(outcome.text).toContain("Foreground input was denied by the user.")
    expect(outcome.text).toContain("✋ Foreground approval denied for action 1.")
    expect(outcome.text).toContain("✗ action 1 not run: foreground input denied")
    expect(outcome.observation).toBeDefined()
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("retries foreground once with the same preflightID and asks again for the next action", async () => {
    const h = await makeHarness({
      settings: { allowForeground: true },
      approvalTimeoutMs: 300,
    })
    await setupTarget(h)
    preflightByCall(h, ["Save", "Save"])
    h.helper.on("observe", () => observationWithImage())
    h.helper.on("act", (params) => {
      if (params.delivery === "background") {
        throw new HelperError("background_unsupported", "Background drag is unsupported")
      }
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [
        { type: "drag", from: { x: 1, y: 1 }, to: { x: 10, y: 10 } },
        { type: "drag", from: { x: 2, y: 2 }, to: { x: 20, y: 20 } },
      ],
    })

    const first = await waitForPending(h.engine, "s1", "foreground")
    await h.engine.approvalReply("s1", first.id, "allow-once")
    const second = await waitForPending(h.engine, "s1", "foreground")
    expect(second.id).not.toBe(first.id)
    expect(h.helper.callsFor("act")).toHaveLength(3)
    await h.engine.approvalReply("s1", second.id, "allow-once")
    const outcome = await promise

    expect(outcome.text).toContain("Completed 2 action(s) in TextEdit.")
    expect(outcome.text.match(/\(foreground\)/g)).toHaveLength(2)
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(
      h.helper.callsFor("act").map((call) => [call.delivery, call.preflightID]),
    ).toEqual([
      ["background", "pf-1"],
      ["foreground", "pf-1"],
      ["background", "pf-2"],
      ["foreground", "pf-2"],
    ])
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("does not request foreground approval for a handoff-required action", async () => {
    const h = await makeHarness({
      settings: { allowForeground: true },
      approvalTimeoutMs: 200,
    })
    await setupTarget(h)
    h.helper.on("preflight", () =>
      makePreflight({
        preflightId: "pf-secure",
        targets: [makeTargetDescriptor({ label: "Password", secure: true })],
      }),
    )
    const promise = h.engine.act("s1", {
      actions: [{ type: "type", text: "not-a-secret" }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "handoff")
    expect(pending.kind).toBe("handoff")
    expect(h.helper.callsFor("act")).toHaveLength(0)
    await h.engine.handoffReply("s1", pending.id, "cancelled")
    const outcome = await promise
    expect(h.helper.callsFor("act")).toHaveLength(0)
    expect(outcome.text).toContain("handoff was cancelled")
  })

  it("stops after an unverified action and still runs the final observe", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    preflightByCall(h, ["Save", "Save"])
    h.helper.on("observe", () => observationWithImage())
    h.helper.on("act", () => makeActResult({ unverified: true }))

    const outcome = await h.engine.act("s1", {
      actions: [
        { type: "click", ref: "e1" },
        { type: "click", ref: "e2" },
      ],
    })

    expect(outcome.text).toContain("The last action could not be confirmed. Observe before retrying.")
    expect(outcome.text).toContain('⚠ click e1 "Save" — unverified; observe before retrying.')
    expect(outcome.text).toContain("✗ action 2 not run: previous action was unverified")
    expect(h.helper.callsFor("preflight")).toHaveLength(1)
    expect(h.helper.callsFor("act")).toHaveLength(1)
    expect(h.helper.callsFor("observe")).toHaveLength(1)
    expect(outcome.observation).toBeDefined()
    expect(outcome.images).toHaveLength(1)
  })

  it("reports executed actions and a note when final capture fails because the window closed", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    preflightByCall(h, ["Save"])
    h.helper.on("act", () => makeActResult())
    h.helper.on("observe", () => {
      throw new HelperError("window_not_found", "The target window no longer exists")
    })

    const outcome = await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
    })

    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(outcome.text).toContain('✓ click e1 "Save"')
    expect(outcome.text).toContain("Note: Could not observe TextEdit: The target window no longer exists")
    expect(outcome.text).toContain("Call observe or open again before continuing.")
    expect(outcome.observation).toBeUndefined()
    expect(outcome.images).toEqual([])
    await expect(
      h.engine.act("s1", {
        actions: [{ type: "click", ref: "e1" }],
        capture: "none",
      }),
    ).rejects.toMatchObject({ code: "no_target" })
  })

  it("supports capture:none, requires a target, and rejects malformed batches", async () => {
    const h = await makeHarness()
    await expect(
      h.engine.act("s1", { actions: [{ type: "click", ref: "e1" }] }),
    ).rejects.toMatchObject({ code: "no_target" })

    await setupTarget(h)
    const outcome = await h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(outcome.observation).toBeUndefined()
    expect(outcome.images).toEqual([])
    expect(h.helper.callsFor("observe")).toHaveLength(0)

    const invalidInputs: unknown[] = [
      null,
      { actions: [] },
      { actions: Array.from({ length: 21 }, () => ({ type: "move", x: 1, y: 1 })) },
      { actions: [{ type: "bogus" }] },
      { actions: [{ type: "click" }] },
      { actions: [{ type: "click", ref: "e1", x: 1, y: 2 }] },
      { actions: [{ type: "click", x: 1 }] },
      { actions: [{ type: "click", ref: "e1", count: 4 }] },
      { actions: [{ type: "click", ref: "e1", modifiers: ["cmd", "cmd"] }] },
      { actions: [{ type: "set_value", ref: "e1", text: "" }] },
      { actions: [{ type: "set_value", ref: "e1", text: "a".repeat(16001) }] },
      { actions: [{ type: "type", text: "" }] },
      { actions: [{ type: "type", text: "a".repeat(16001) }] },
      { actions: [{ type: "keypress", keys: [] }] },
      { actions: [{ type: "keypress", keys: ["notakey"] }] },
      { actions: [{ type: "keypress", keys: ["cmd", "shift"] }] },
      { actions: [{ type: "keypress", keys: ["a", "b"] }] },
      { actions: [{ type: "keypress", keys: ["cmd", "k"], count: 21 }] },
      { actions: [{ type: "scroll", direction: "sideways" }] },
      { actions: [{ type: "scroll", direction: "down", amount: 21 }] },
      { actions: [{ type: "scroll", direction: "down", ref: "e1", x: 1, y: 2 }] },
      {
        actions: [
          {
            type: "drag",
            from: { ref: "e1" },
            to: { ref: "e2" },
            durationMs: 50,
          },
        ],
      },
      { actions: [{ type: "wait", ms: 49 }] },
      { actions: [{ type: "wait", ms: 5001 }] },
      {
        actions: [
          { type: "wait", ms: 5000 },
          { type: "wait", ms: 5000 },
          { type: "wait", ms: 5000 },
        ],
      },
      { actions: [{ type: "move" }] },
      { actions: [{ type: "click", ref: "e1" }], capture: "never" },
      { actions: "nope" },
    ]
    const callsBefore = h.helper.calls.length
    for (const input of invalidInputs) {
      await expect(h.engine.act("s1", input as never)).rejects.toBeInstanceOf(EngineError)
      await expect(h.engine.act("s1", input as never)).rejects.toMatchObject({
        code: "invalid_input",
      })
    }
    expect(h.helper.calls.length).toBe(callsBefore)
  })

  it("re-preflights after a long approval wait and runs with the fresh preflight without asking again", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    const deleteTarget = { label: "Delete", title: "Delete", identifier: "delete" }
    h.helper.on("preflight", (_params, _helper, callIndex) => {
      if (callIndex === 0) {
        return makePreflight({
          preflightId: "pf-old",
          targets: [makeTargetDescriptor(deleteTarget)],
        })
      }
      return makePreflight({
        preflightId: "pf-new",
        targets: [
          makeTargetDescriptor({
            ...deleteTarget,
            frame: { x: 11, y: 10, width: 80, height: 30 },
          }),
        ],
        focus: makeTargetDescriptor({
          ref: undefined,
          role: "AXTextField",
          label: "Name",
          title: "Name",
          identifier: "name",
          valueSummary: "changed while waiting",
        }),
      })
    })
    h.helper.on("act", (params) => {
      if (params.preflightID === "pf-old") {
        throw new HelperError("stale_preflight", "The preflight expired")
      }
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(pending.summary).toBe('Allow click e1 "Delete"?')
    expect(h.helper.callsFor("act")).toHaveLength(0)

    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(outcome.text).toContain('✓ click e1 "Delete"')
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act").map((call) => call.preflightID)).toEqual(["pf-old", "pf-new"])
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("refreshes an expired snapshot after a long approval wait and still runs the approved action once", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    const opened = await openApproved(h.engine, "s1", "TextEdit")
    const oldSnapshot = opened.observation!.snapshotId
    h.helper.clearCalls()
    const deleteTarget = { label: "Delete", title: "Delete", identifier: "delete" }
    h.helper.on("preflight", (params, _helper, callIndex) => {
      if (callIndex === 0) {
        return makePreflight({
          preflightId: "pf-old",
          targets: [makeTargetDescriptor(deleteTarget)],
        })
      }
      if (params.snapshotID === oldSnapshot) {
        throw new HelperError("stale_snapshot", "The snapshot expired")
      }
      return makePreflight({
        preflightId: "pf-new",
        targets: [makeTargetDescriptor(deleteTarget)],
      })
    })
    h.helper.on("observe", () => makeObservation({ snapshotId: "snap-fresh" }))
    h.helper.on("act", (params) => {
      if (params.preflightID === "pf-old") {
        throw new HelperError("stale_snapshot", "The snapshot expired")
      }
      expect(params.snapshotID).toBe("snap-fresh")
      expect(params.preflightID).toBe("pf-new")
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise

    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(h.helper.callsFor("preflight")).toHaveLength(3)
    expect(h.helper.callsFor("observe")).toEqual([
      {
        lease: "s1",
        app: "com.apple.TextEdit",
        tree: "compact",
        screenshot: false,
        window: "501",
      },
    ])
    expect(
      h.helper.callsFor("act").map((call) => [call.preflightID, call.snapshotID]),
    ).toEqual([
      ["pf-old", oldSnapshot],
      ["pf-new", "snap-fresh"],
    ])
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("asks again when the refreshed preflight target changed after approval", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    h.helper.on("preflight", (_params, _helper, callIndex) => {
      if (callIndex === 0) {
        return makePreflight({
          preflightId: "pf-old",
          targets: [makeTargetDescriptor({ label: "Delete", title: "Delete", identifier: "delete" })],
        })
      }
      return makePreflight({
        preflightId: "pf-new",
        targets: [makeTargetDescriptor({ label: "Erase", title: "Erase", identifier: "erase" })],
      })
    })
    h.helper.on("act", (params) => {
      if (params.preflightID === "pf-old") {
        throw new HelperError("stale_preflight", "The preflight expired")
      }
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    const first = await waitForPending(h.engine, "s1", "action")
    expect(first.summary).toBe('Allow click e1 "Delete"?')
    await h.engine.approvalReply("s1", first.id, "allow-once")

    const second = await waitForPending(h.engine, "s1", "action")
    expect(second.id).not.toBe(first.id)
    expect(second.summary).toBe('Allow click e1 "Erase"?')
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act")).toHaveLength(1)

    await h.engine.approvalReply("s1", second.id, "allow-once")
    const outcome = await promise
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(h.helper.callsFor("act").map((call) => call.preflightID)).toEqual(["pf-old", "pf-new"])
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("re-preflights after a long foreground approval wait and retries foreground without asking again", async () => {
    const h = await makeHarness({
      settings: { allowForeground: true },
      approvalTimeoutMs: 500,
    })
    await setupTarget(h)
    h.helper.on("preflight", (_params, _helper, callIndex) =>
      makePreflight({
        preflightId: callIndex === 0 ? "pf-old" : "pf-new",
        targets: [makeTargetDescriptor({ label: "Save", title: "Save", identifier: "save" })],
      }),
    )
    h.helper.on("act", (params) => {
      if (params.delivery === "background") {
        throw new HelperError("background_unsupported", "Background drag is unsupported")
      }
      if (params.preflightID === "pf-old") {
        throw new HelperError("stale_preflight", "The preflight expired")
      }
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 10, y: 10 } }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "foreground")
    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise

    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(outcome.text).toContain("(foreground)")
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act").map((call) => [call.delivery, call.preflightID])).toEqual([
      ["background", "pf-old"],
      ["foreground", "pf-old"],
      ["foreground", "pf-new"],
    ])
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("stops a foreground retry when the refreshed preflight target changed", async () => {
    const h = await makeHarness({
      settings: { allowForeground: true },
      approvalTimeoutMs: 500,
    })
    await setupTarget(h)
    h.helper.on("preflight", (_params, _helper, callIndex) =>
      makePreflight({
        preflightId: callIndex === 0 ? "pf-old" : "pf-new",
        targets:
          callIndex === 0
            ? [makeTargetDescriptor({ label: "Save", title: "Save", identifier: "save" })]
            : [makeTargetDescriptor({ label: "Erase", title: "Erase", identifier: "erase" })],
      }),
    )
    h.helper.on("act", (params) => {
      if (params.delivery === "background") {
        throw new HelperError("background_unsupported", "Background drag is unsupported")
      }
      if (params.preflightID === "pf-old") {
        throw new HelperError("stale_preflight", "The preflight expired")
      }
      return makeActResult()
    })

    const promise = h.engine.act("s1", {
      actions: [{ type: "drag", from: { x: 1, y: 1 }, to: { x: 10, y: 10 } }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "foreground")
    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise

    expect(outcome.text).toContain("Stopped:")
    expect(outcome.text).toContain("The target changed while waiting for approval.")
    expect(outcome.text).toContain("✗ action 1 failed:")
    expect(h.helper.callsFor("preflight")).toHaveLength(2)
    expect(h.helper.callsFor("act").map((call) => [call.delivery, call.preflightID])).toEqual([
      ["background", "pf-old"],
      ["foreground", "pf-old"],
    ])
    expect(h.engine.state("s1").pending).toBeUndefined()
  })

  it("ignores approval decisions that the pending request does not offer", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await setupTarget(h)
    preflightByCall(h, ["Delete"])
    const promise = h.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    const afterSpoof = await h.engine.approvalReply("s1", pending.id, "allow-session")
    expect(afterSpoof.pending?.id).toBe(pending.id)
    expect(h.helper.callsFor("act")).toHaveLength(0)

    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise
    expect(outcome.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(h.helper.callsFor("act").map((call) => call.preflightID)).toEqual(["pf-1"])
  })

  it("keeps the acting phase between actions in a multi-action batch", async () => {
    const h = await makeHarness()
    await setupTarget(h)
    let phaseBeforeSecond = ""
    h.helper.on("preflight", (_params, _helper, callIndex) => {
      if (callIndex === 1) phaseBeforeSecond = h.engine.state("s1").phase
      return makePreflight({ preflightId: `pf-${callIndex + 1}` })
    })
    const outcome = await h.engine.act("s1", {
      actions: [
        { type: "click", ref: "e1" },
        { type: "click", ref: "e2" },
      ],
      capture: "none",
    })
    expect(outcome.text).toContain("Completed 2 action(s) in TextEdit.")
    expect(phaseBeforeSecond).toBe("acting")
  })

  it("masks sensitive typed text in approvals, activity, outcome lines, and audit records", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    h.helper.on("preflight", () =>
      makePreflight({
        preflightId: "pf-password",
        targets: [
          makeTargetDescriptor({
            label: "Password",
            title: "Password",
            identifier: "password",
            secure: false,
          }),
        ],
        focus: makeTargetDescriptor({
          role: "AXTextField",
          label: "Password",
          title: "Password",
          identifier: "password",
          secure: false,
        }),
      }),
    )
    const secret = "correct horse battery staple 🐴"
    const promise = h.engine.act("s1", {
      actions: [{ type: "type", text: secret }],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    expect(pending.risk?.label).toBe("Sensitive field")
    expect(pending.summary).toBe(`Allow type (${[...secret].length} characters, hidden)?`)
    expect(pending.detail).not.toContain("correct horse")
    expect(pending.summary).not.toContain("correct horse")
    const stateWhilePending = h.engine.state("s1")
    expect(JSON.stringify(stateWhilePending.activity)).not.toContain("correct horse")

    await h.engine.approvalReply("s1", pending.id, "allow-once")
    const outcome = await promise
    expect(outcome.text).toContain(`type (${[...secret].length} characters, hidden)`)
    expect(outcome.text).not.toContain("correct horse")

    const auditText = readFileSync(join(h.dir, "audit.jsonl"), "utf8")
    expect(auditText).not.toContain("correct horse")
    const records = auditText
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "type",
        chars: [...secret].length,
        summary: `type (${[...secret].length} characters, hidden)`,
        outcome: "ok",
      }),
    )
  })

  it("audits decisions and redacts typed text, while audit write failures do not break actions", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 200 })
    await setupTarget(h)
    preflightByCall(h, ["Save", "Delete"])
    const text = "hello secret world"
    const promise = h.engine.act("s1", {
      actions: [
        { type: "type", text },
        { type: "click", ref: "e2" },
      ],
      capture: "none",
    })
    const pending = await waitForPending(h.engine, "s1", "action")
    await h.engine.approvalReply("s1", pending.id, "allow-once")
    await promise

    const records = readFileSync(join(h.dir, "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    const typed = [...records].reverse().find((record) => record.type === "type")
    expect(typed).toMatchObject({
      outcome: "ok",
      chars: [...text].length,
      summary: `type (${[...text].length} characters, hidden)`,
    })
    expect(JSON.stringify(typed)).not.toContain("hello secret world")
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "approval",
        summary: 'click e2 "Delete"',
        decision: "allow-once",
        outcome: "allowed",
      }),
    )
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "click",
        summary: 'click e2 "Delete"',
        decision: "allow-once",
        outcome: "ok",
      }),
    )

    const failingAudit = {
      append: async () => {
        throw new Error("disk full")
      },
    } as unknown as AuditLog
    const broken = await makeHarness({ audit: failingAudit })
    await openApproved(broken.engine, "s1", "TextEdit")
    broken.helper.clearCalls()
    broken.helper.on("preflight", () =>
      makePreflight({ preflightId: "pf-broken-audit", targets: [makeTargetDescriptor({ label: "Save" })] }),
    )
    const result = await broken.engine.act("s1", {
      actions: [{ type: "click", ref: "e1" }],
      capture: "none",
    })
    expect(result.text).toContain("Completed 1 action(s) in TextEdit.")
    expect(broken.helper.callsFor("act")).toHaveLength(1)
  })
})
