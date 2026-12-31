import { createRequire } from "node:module"
import { describe, expect, it } from "vitest"

const requireGui = createRequire(import.meta.url)
const {
  createPanelState,
  frameIntervalMs,
  needsAttention,
  attentionKey,
  phaseLabel,
  phaseTone,
  pendingButtons,
  pendingDetail,
  approvalDecision,
  activityItems,
  errorText,
  unwrapEventPayload,
} = requireGui("../gui/state.js") as any

function readyState(overrides: Record<string, any> = {}) {
  return {
    enabled: true,
    paused: false,
    helper: {
      ready: true,
      version: "0.1.0",
      permissions: { accessibility: true, screenRecording: true },
    },
    settings: {
      allowForeground: false,
      showOverlay: true,
      confirmRisky: true,
      confirmAllActions: false,
      approvalTimeoutSeconds: 180,
    },
    phase: "idle",
    activity: [],
    ...overrides,
  }
}

describe("gui state helpers", () => {
  it("creates panel state with the fields the pane polls and renders", () => {
    const entry = createPanelState("s1")
    expect(entry).toMatchObject({
      sessionId: "s1",
      directory: "",
      active: false,
      closed: false,
      state: undefined,
      stateKey: "",
      fetchingState: false,
      frameJpeg: undefined,
      frameImage: undefined,
      frameWidth: undefined,
      frameHeight: undefined,
      logicalWidth: undefined,
      logicalHeight: undefined,
      cursor: undefined,
      cursorShown: false,
      cursorAnim: undefined,
      frameError: undefined,
      frameFetching: false,
      pollTask: null,
      frameTimer: null,
      started: false,
    })
    expect(createPanelState(null).sessionId).toBe("")
  })

  it("unwraps event payloads at the top level or nested under data", () => {
    const payload = { sessionID: "s1", state: readyState() }
    expect(unwrapEventPayload(payload)).toBe(payload)
    const nested = { data: payload }
    expect(unwrapEventPayload(nested)).toBe(payload)
    expect(unwrapEventPayload({ data: { data: payload } })).toBe(payload)
    expect(unwrapEventPayload(null)).toBeNull()
  })

  it("computes frame intervals for active slow/fast phases and hidden panes", () => {
    expect(frameIntervalMs(true, "acting")).toBe(200)
    expect(frameIntervalMs(true, "observing")).toBe(200)
    expect(frameIntervalMs(true, "waiting-approval")).toBe(200)
    expect(frameIntervalMs(true, "handoff")).toBe(200)
    expect(frameIntervalMs(true, "idle")).toBe(1000)
    expect(frameIntervalMs(true, "paused")).toBe(1000)
    expect(frameIntervalMs(true, "human")).toBe(1000)
    expect(frameIntervalMs(true, "error")).toBe(1000)
    expect(frameIntervalMs(false, "acting")).toBe(0)
    expect(frameIntervalMs(null, "acting")).toBe(0)
    expect(frameIntervalMs(undefined, "idle")).toBe(0)
  })

  it("labels phases and setup problems for the status pill", () => {
    expect(phaseLabel(readyState({ phase: "idle" }))).toBe("Idle")
    expect(
      phaseLabel(readyState({ phase: "observing", target: { name: "TextEdit" } })),
    ).toBe("Agent is using TextEdit")
    expect(
      phaseLabel(readyState({ phase: "acting", target: { name: "System Settings" } })),
    ).toBe("Agent is using System Settings")
    expect(phaseLabel(readyState({ phase: "acting" }))).toBe("Idle")
    expect(phaseLabel(readyState({ phase: "waiting-approval" }))).toBe("Waiting for you")
    expect(phaseLabel(readyState({ phase: "handoff" }))).toBe("Waiting for you")
    expect(phaseLabel(readyState({ phase: "paused" }))).toBe("Paused")
    expect(phaseLabel(readyState({ phase: "human" }))).toBe("You have control")
    expect(phaseLabel(readyState({ phase: "error" }))).toBe("Error")
    expect(phaseLabel(readyState({ enabled: false }))).toBe("Needs setup")
    expect(
      phaseLabel(
        readyState({
          helper: {
            ready: false,
            error: "helper unavailable",
            permissions: { accessibility: false, screenRecording: false },
          },
        }),
      ),
    ).toBe("Needs setup")
    expect(
      phaseLabel(
        readyState({
          helper: {
            ready: true,
            permissions: { accessibility: true, screenRecording: false },
          },
        }),
      ),
    ).toBe("Needs setup")
    expect(phaseLabel(undefined)).toBe("Needs setup")

    const unknownHelper = {
      ready: false,
      error: "not checked yet",
      permissions: { accessibility: false, screenRecording: false },
    }
    expect(
      phaseLabel(readyState({ phase: "waiting-approval", helper: unknownHelper })),
    ).toBe("Waiting for you")
    expect(phaseLabel(readyState({ phase: "handoff", helper: unknownHelper }))).toBe(
      "Waiting for you",
    )
    expect(
      phaseLabel(
        readyState({
          phase: "observing",
          target: { name: "TextEdit" },
          helper: unknownHelper,
        }),
      ),
    ).toBe("Agent is using TextEdit")
    expect(phaseLabel(readyState({ phase: "paused", enabled: false }))).toBe("Paused")
    expect(phaseLabel(readyState({ phase: "human", helper: unknownHelper }))).toBe(
      "You have control",
    )
  })

  it("detects when a session needs the user's attention and dedupes repeat notices", () => {
    expect(needsAttention(undefined)).toBe(false)
    expect(needsAttention(readyState({ phase: "idle" }))).toBe(false)
    expect(needsAttention(readyState({ phase: "acting" }))).toBe(false)
    expect(needsAttention(readyState({ phase: "observing" }))).toBe(false)
    expect(needsAttention(readyState({ phase: "waiting-approval" }))).toBe(true)
    expect(needsAttention(readyState({ phase: "handoff" }))).toBe(true)
    expect(needsAttention(readyState({ phase: "error" }))).toBe(true)
    expect(needsAttention(readyState({ phase: "idle", error: "window gone" }))).toBe(true)
    expect(
      needsAttention(
        readyState({ phase: "idle", pending: { id: "a1", kind: "action" } }),
      ),
    ).toBe(true)

    expect(attentionKey(readyState({ phase: "idle" }))).toBe("")
    const actionOne = readyState({
      phase: "waiting-approval",
      pending: { id: "a1", kind: "action" },
    })
    const actionOneAgain = readyState({
      phase: "waiting-approval",
      pending: { id: "a1", kind: "action" },
    })
    const actionTwo = readyState({
      phase: "waiting-approval",
      pending: { id: "a2", kind: "action" },
    })
    expect(attentionKey(actionOne)).toBe(attentionKey(actionOneAgain))
    expect(attentionKey(actionOne)).not.toBe(attentionKey(actionTwo))
    expect(attentionKey(readyState({ phase: "idle", error: "one" }))).not.toBe(
      attentionKey(readyState({ phase: "idle", error: "two" })),
    )
  })

  it("maps phases to semantic tones", () => {
    expect(phaseTone(readyState({ phase: "idle" }))).toBe("neutral")
    expect(phaseTone(readyState({ phase: "acting" }))).toBe("accent")
    expect(phaseTone(readyState({ phase: "human" }))).toBe("accent")
    expect(phaseTone(readyState({ phase: "waiting-approval" }))).toBe("warning")
    expect(phaseTone(readyState({ phase: "handoff" }))).toBe("warning")
    expect(phaseTone(readyState({ phase: "paused" }))).toBe("neutral")
    expect(phaseTone(readyState({ phase: "error" }))).toBe("danger")
    expect(phaseTone(readyState({ enabled: false }))).toBe("warning")
    expect(phaseTone(undefined)).toBe("warning")

    const unknownHelper = {
      ready: false,
      error: "not checked yet",
      permissions: { accessibility: false, screenRecording: false },
    }
    expect(phaseTone(readyState({ phase: "waiting-approval", helper: unknownHelper }))).toBe(
      "warning",
    )
    expect(phaseTone(readyState({ phase: "human", helper: unknownHelper }))).toBe("accent")
    expect(phaseTone(readyState({ phase: "paused", enabled: false }))).toBe("neutral")
    expect(phaseTone(readyState({ phase: "error", enabled: false }))).toBe("danger")
  })

  it("builds pending card buttons for each prompt kind", () => {
    const appAccess = {
      kind: "app-access",
      id: "a1",
      canAlwaysAllow: true,
      summary: "Allow OpenCode to observe and control TextEdit?",
      decisions: ["allow-session", "allow-always", "deny"],
    }
    expect(pendingButtons(appAccess).map((button: any) => button.label)).toEqual([
      "Allow this session",
      "Always allow",
      "Deny",
    ])
    expect(pendingButtons(appAccess).map((button: any) => button.id)).toEqual([
      "allow-session",
      "allow-always",
      "deny",
    ])
    expect(
      pendingButtons({ ...appAccess, kind: "app-access", canAlwaysAllow: false }).map(
        (button: any) => button.label,
      ),
    ).toEqual(["Allow this session", "Deny"])

    for (const kind of ["action", "foreground"]) {
      expect(pendingButtons({ kind, id: "p1" }).map((button: any) => button.label)).toEqual([
        "Allow once",
        "Deny",
      ])
      expect(pendingButtons({ kind, id: "p1" }).map((button: any) => button.id)).toEqual([
        "allow-once",
        "deny",
      ])
    }

    expect(pendingButtons({ kind: "handoff", id: "h1" }).map((button: any) => button.label)).toEqual([
      "Done — resume",
      "Cancel",
    ])
    expect(pendingButtons({ kind: "handoff", id: "h1" }).map((button: any) => button.id)).toEqual([
      "done",
      "cancelled",
    ])
    expect(pendingButtons(undefined)).toEqual([])
  })

  it("maps button ids to approval decisions", () => {
    expect(approvalDecision("allow-session")).toBe("allow-session")
    expect(approvalDecision("allow-always")).toBe("allow-always")
    expect(approvalDecision("allow-once")).toBe("allow-once")
    expect(approvalDecision("deny")).toBe("deny")
    expect(approvalDecision("done")).toBeUndefined()
    expect(approvalDecision("bogus")).toBeUndefined()
  })

  it("formats pending details with risk label/reason and masks sensitive typed text", () => {
    const pending = {
      kind: "action",
      title: "Sensitive field",
      summary: 'Allow type into e1 "Password" "hunter2"?',
      detail: 'Action: type into e1 "Password" "hunter2" (TextEdit — Document)',
      risk: { label: "Sensitive field", reason: "This looks like a sensitive field." },
    }
    const detail = pendingDetail(pending)
    expect(detail).toContain("Sensitive field")
    expect(detail).toContain("This looks like a sensitive field.")
    expect(detail).not.toContain("hunter2")
    expect(detail).toContain("(hidden)")
    expect(pendingDetail({ summary: "Plain prompt", detail: "Some detail" })).toContain(
      "Plain prompt",
    )
    expect(pendingDetail(undefined)).toBe("")
  })

  it("caps activity at 12 newest-first items without mutating input", () => {
    const activity = Array.from({ length: 15 }, (_, index) => ({
      id: index + 1,
      at: `2026-12-19T00:00:${String(index).padStart(2, "0")}.000Z`,
      kind: "act",
      summary: `Action ${index + 1}`,
      appName: "TextEdit",
      status: "ok",
    }))
    const state = readyState({ activity })
    const items = activityItems(state)
    expect(items).toHaveLength(12)
    expect(items[0].id).toBe(15)
    expect(items[11].id).toBe(4)
    expect(activity[0].id).toBe(1)
    expect(activityItems(readyState({ activity: undefined }))).toEqual([])
    expect(activityItems(undefined)).toEqual([])
  })

  it("renders readable error text from primitives, errors, and nested RPC payloads", () => {
    expect(errorText("boom")).toBe("boom")
    expect(errorText(new Error("bad"))).toBe("bad")
    expect(errorText({ message: "nested" })).toBe("nested")
    expect(errorText({ error: { message: "deep" } })).toBe("deep")
    expect(errorText({ nope: true })).toBeTruthy()
  })
})
