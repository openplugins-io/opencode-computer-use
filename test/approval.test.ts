import { describe, expect, it, vi } from "vitest"
import { ApprovalRegistry, HandoffRegistry, type ApprovalRequest, type HandoffRequest } from "../src/approval"

const approvalReq = (sessionID = "s1", extra: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  sessionID,
  kind: "action",
  app: { bundleId: "com.apple.TextEdit", name: "TextEdit" },
  title: "Confirm action",
  summary: "click Delete",
  detail: "This deletes the note",
  risk: { label: "Destructive action", reason: "Delete looks risky" },
  canAlwaysAllow: false,
  decisions: ["allow-once", "deny"],
  ...extra,
})

const handoffReq = (sessionID = "s1", extra: Partial<HandoffRequest> = {}): HandoffRequest => ({
  sessionID,
  app: { bundleId: "com.apple.TextEdit", name: "TextEdit" },
  title: "OpenCode needs you in TextEdit",
  summary: "Complete sign-in",
  detail: "A secure field is focused",
  ...extra,
})

describe("ApprovalRegistry", () => {
  it("waits for a decision, exposes a pending view with expiry, and resolves once", async () => {
    let now = 1_000
    const changes: string[] = []
    const registry = new ApprovalRegistry({ now: () => now, makeId: () => "appr-1", onChange: (session) => changes.push(session) })
    const promise = registry.request(approvalReq(), { timeoutMs: 5_000 })
    const pending = registry.pending("s1")
    expect(pending).toMatchObject({
      id: "appr-1",
      sessionID: "s1",
      kind: "action",
      title: "Confirm action",
      canAlwaysAllow: false,
      decisions: ["allow-once", "deny"],
      requestedAt: new Date(1_000).toISOString(),
      expiresAt: new Date(6_000).toISOString(),
    })
    expect(registry.pending("other")).toBeUndefined()
    expect(changes).toEqual(["s1"])

    expect(registry.resolve("appr-1", "allow-once")).toBe(true)
    await expect(promise).resolves.toEqual({ decision: "allow-once" })
    expect(registry.pending("s1")).toBeUndefined()
    expect(registry.resolve("appr-1", "deny")).toBe(false)
    expect(registry.resolve("missing", "deny")).toBe(false)
    expect(changes).toEqual(["s1", "s1"])
  })

  it("times out with a cancelled/timeout outcome", async () => {
    const registry = new ApprovalRegistry({ now: () => 1_000, makeId: () => "appr-timeout" })
    const promise = registry.request(approvalReq(), { timeoutMs: 15 })
    await expect(promise).resolves.toEqual({ decision: "cancelled", reason: "timeout" })
    expect(registry.pending("s1")).toBeUndefined()
    expect(registry.resolve("appr-timeout", "allow-once")).toBe(false)
  })

  it("cleans up abort listeners and resolves aborted immediately when pre-aborted", async () => {
    const registry = new ApprovalRegistry({ makeId: (() => {
      let n = 0
      return () => `appr-abort-${++n}`
    })() })
    const pre = new AbortController()
    pre.abort()
    await expect(registry.request(approvalReq(), { timeoutMs: 5_000, signal: pre.signal })).resolves.toEqual({
      decision: "cancelled",
      reason: "aborted",
    })
    expect(registry.pending("s1")).toBeUndefined()

    const controller = new AbortController()
    const promise = registry.request(approvalReq(), { timeoutMs: 5_000, signal: controller.signal })
    expect(registry.pending("s1")?.id).toBe("appr-abort-1")
    controller.abort()
    await expect(promise).resolves.toEqual({ decision: "cancelled", reason: "aborted" })
    expect(registry.pending("s1")).toBeUndefined()
  })

  it("clears timers and removes abort listeners when an approval settles", async () => {
    vi.useFakeTimers()
    try {
      const registry = new ApprovalRegistry()
      const controller = new AbortController()
      const removeSpy = vi.spyOn(controller.signal, "removeEventListener")
      const promise = registry.request(approvalReq(), {
        timeoutMs: 5_000,
        signal: controller.signal,
      })
      expect(vi.getTimerCount()).toBe(1)
      const pending = registry.pending("s1")!
      expect(registry.resolve(pending.id, "allow-once")).toBe(true)
      await expect(promise).resolves.toEqual({ decision: "allow-once" })
      expect(vi.getTimerCount()).toBe(0)
      expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function))

      const aborted = registry.request(approvalReq("s2"), {
        timeoutMs: 5_000,
        signal: controller.signal,
      })
      expect(vi.getTimerCount()).toBe(1)
      controller.abort()
      await expect(aborted).resolves.toEqual({ decision: "cancelled", reason: "aborted" })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("cancels only the matching session and cancels all on demand", async () => {
    const registry = new ApprovalRegistry()
    const first = registry.request(approvalReq("s1"), { timeoutMs: 5_000 })
    const second = registry.request(approvalReq("s2"), { timeoutMs: 5_000 })
    const third = registry.request(approvalReq("s1", { kind: "foreground" }), { timeoutMs: 5_000 })
    registry.cancelSession("s1", "paused")
    await expect(first).resolves.toEqual({ decision: "cancelled", reason: "paused" })
    await expect(third).resolves.toEqual({ decision: "cancelled", reason: "paused" })
    expect(registry.pending("s1")).toBeUndefined()
    expect(registry.pending("s2")).toBeDefined()

    registry.cancelAll("taken-over")
    await expect(second).resolves.toEqual({ decision: "cancelled", reason: "taken-over" })
    expect(registry.pending("s2")).toBeUndefined()
  })
})

describe("HandoffRegistry", () => {
  it("resolves done/cancelled once and exposes a pending view with expiry", async () => {
    let now = 2_000
    const changes: string[] = []
    const registry = new HandoffRegistry({ now: () => now, makeId: () => "hand-1", onChange: (session) => changes.push(session) })
    const promise = registry.request(handoffReq(), { timeoutMs: 3_000 })
    expect(registry.pending("s1")).toMatchObject({
      id: "hand-1",
      kind: "handoff",
      sessionID: "s1",
      app: { bundleId: "com.apple.TextEdit", name: "TextEdit" },
      title: "OpenCode needs you in TextEdit",
      requestedAt: new Date(2_000).toISOString(),
      expiresAt: new Date(5_000).toISOString(),
    })
    expect(registry.resolve("missing", "done")).toBe(false)
    expect(registry.resolve("hand-1", "done")).toBe(true)
    await expect(promise).resolves.toEqual({ outcome: "done" })
    expect(registry.resolve("hand-1", "cancelled")).toBe(false)
    expect(registry.pending("s1")).toBeUndefined()
    expect(changes).toEqual(["s1", "s1"])

    const cancelled = registry.request(handoffReq(), { timeoutMs: 5_000 })
    const pending = registry.pending("s1")
    expect(pending).toBeDefined()
    expect(registry.resolve(pending!.id, "cancelled")).toBe(true)
    await expect(cancelled).resolves.toEqual({ outcome: "cancelled" })
  })

  it("supports timeout, abort, and taken-over/paused cancellation outcomes", async () => {
    let n = 0
    const registry = new HandoffRegistry({ makeId: () => `hand-${++n}` })
    await expect(registry.request(handoffReq(), { timeoutMs: 10 })).resolves.toEqual({ outcome: "timeout" })

    const pre = new AbortController()
    pre.abort()
    await expect(registry.request(handoffReq(), { timeoutMs: 1_000, signal: pre.signal })).resolves.toEqual({
      outcome: "aborted",
    })

    const controller = new AbortController()
    const aborted = registry.request(handoffReq(), { timeoutMs: 1_000, signal: controller.signal })
    controller.abort()
    await expect(aborted).resolves.toEqual({ outcome: "aborted" })

    const first = registry.request(handoffReq("s1"), { timeoutMs: 1_000 })
    const second = registry.request(handoffReq("s2"), { timeoutMs: 1_000 })
    registry.cancelSession("s1", "taken-over")
    await expect(first).resolves.toEqual({ outcome: "taken-over" })
    expect(registry.pending("s1")).toBeUndefined()
    expect(registry.pending("s2")).toBeDefined()
    registry.cancelAll("paused")
    await expect(second).resolves.toEqual({ outcome: "paused" })
  })
})
