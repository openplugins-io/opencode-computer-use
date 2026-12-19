export type ApprovalDecision = "allow-session" | "allow-always" | "allow-once" | "deny"

export type ApprovalKind = "app-access" | "action" | "foreground"

export type ApprovalCancelReason = "paused" | "timeout" | "aborted" | "taken-over" | "disabled"

export type ApprovalRequest = {
  sessionID: string
  kind: ApprovalKind
  app: { bundleId: string; name: string }
  title: string
  summary: string
  detail?: string
  risk?: { label: string; reason: string }
  canAlwaysAllow: boolean
  decisions?: ApprovalDecision[]
}

export type ApprovalOutcome =
  | { decision: ApprovalDecision }
  | { decision: "cancelled"; reason: ApprovalCancelReason }

export type PendingApprovalView = {
  id: string
  sessionID: string
  kind: ApprovalKind
  app: { bundleId: string; name: string }
  title: string
  summary: string
  detail?: string
  risk?: { label: string; reason: string }
  canAlwaysAllow: boolean
  decisions?: ApprovalDecision[]
  requestedAt: string
  expiresAt: string
}

export type RegistryChangeCallback = (sessionID: string) => void

type ApprovalEntry = {
  resolve: (outcome: ApprovalOutcome) => void
  view: PendingApprovalView
  timer?: ReturnType<typeof setTimeout>
  abortSignal?: AbortSignal
  abortListener?: () => void
}

export type ApprovalRegistryOptions = {
  now?: () => number
  makeId?: () => string
  onChange?: RegistryChangeCallback
}

export class ApprovalRegistry {
  private readonly entries = new Map<string, ApprovalEntry>()
  private readonly now: () => number
  private readonly makeId?: () => string
  private onChange?: RegistryChangeCallback
  private sequence = 0

  constructor(options: ApprovalRegistryOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.makeId = options.makeId
    this.onChange = options.onChange
  }

  setOnChange(callback: RegistryChangeCallback | undefined): void {
    this.onChange = callback
  }

  private nextId(): string {
    if (this.makeId) return this.makeId()
    this.sequence += 1
    return `approval-${this.sequence}`
  }

  request(req: ApprovalRequest, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<ApprovalOutcome> {
    if (opts.signal?.aborted) {
      return Promise.resolve({ decision: "cancelled", reason: "aborted" })
    }
    const id = this.nextId()
    const requestedAtMs = this.now()
    const timeoutMs = Math.max(0, opts.timeoutMs)
    const view: PendingApprovalView = {
      id,
      sessionID: req.sessionID,
      kind: req.kind,
      app: { ...req.app },
      title: req.title,
      summary: req.summary,
      ...(req.detail !== undefined ? { detail: req.detail } : {}),
      ...(req.risk ? { risk: { ...req.risk } } : {}),
      canAlwaysAllow: req.canAlwaysAllow,
      ...(req.decisions ? { decisions: [...req.decisions] } : {}),
      requestedAt: new Date(requestedAtMs).toISOString(),
      expiresAt: new Date(requestedAtMs + timeoutMs).toISOString(),
    }

    return new Promise<ApprovalOutcome>((resolve) => {
      const entry: ApprovalEntry = { resolve, view }
      entry.timer = setTimeout(() => {
        this.settle(id, { decision: "cancelled", reason: "timeout" })
      }, timeoutMs)
      if (opts.signal) {
        const onAbort = () => {
          this.settle(id, { decision: "cancelled", reason: "aborted" })
        }
        entry.abortSignal = opts.signal
        entry.abortListener = onAbort
        opts.signal.addEventListener("abort", onAbort, { once: true })
      }
      this.entries.set(id, entry)
      this.onChange?.(view.sessionID)
    })
  }

  private settle(id: string, outcome: ApprovalOutcome): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    this.entries.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.abortSignal && entry.abortListener) {
      entry.abortSignal.removeEventListener("abort", entry.abortListener)
    }
    entry.resolve(outcome)
    this.onChange?.(entry.view.sessionID)
    return true
  }

  resolve(id: string, decision: ApprovalDecision): boolean {
    return this.settle(id, { decision })
  }

  cancelSession(sessionID: string, reason: ApprovalCancelReason): void {
    for (const [id, entry] of [...this.entries]) {
      if (entry.view.sessionID === sessionID) {
        this.settle(id, { decision: "cancelled", reason })
      }
    }
  }

  cancelAll(reason: ApprovalCancelReason): void {
    for (const id of [...this.entries.keys()]) {
      this.settle(id, { decision: "cancelled", reason })
    }
  }

  pending(sessionID: string): PendingApprovalView | undefined {
    for (const entry of this.entries.values()) {
      if (entry.view.sessionID === sessionID) {
        return {
          ...entry.view,
          app: { ...entry.view.app },
          ...(entry.view.risk ? { risk: { ...entry.view.risk } } : {}),
          ...(entry.view.decisions ? { decisions: [...entry.view.decisions] } : {}),
        }
      }
    }
    return undefined
  }
}

export type HandoffOutcome =
  | { outcome: "done" | "cancelled" }
  | { outcome: "taken-over" | "paused" | "timeout" | "aborted" }

export type HandoffCancelReason = "paused" | "taken-over" | "timeout" | "aborted"

export type HandoffRequest = {
  sessionID: string
  app: { bundleId: string; name: string }
  title: string
  summary: string
  detail?: string
}

export type PendingHandoffView = {
  id: string
  sessionID: string
  kind: "handoff"
  app: { bundleId: string; name: string }
  title: string
  summary: string
  detail?: string
  requestedAt: string
  expiresAt: string
}

type HandoffEntry = {
  resolve: (outcome: HandoffOutcome) => void
  view: PendingHandoffView
  timer?: ReturnType<typeof setTimeout>
  abortSignal?: AbortSignal
  abortListener?: () => void
}

export type HandoffRegistryOptions = {
  now?: () => number
  makeId?: () => string
  onChange?: RegistryChangeCallback
}

export class HandoffRegistry {
  private readonly entries = new Map<string, HandoffEntry>()
  private readonly now: () => number
  private readonly makeId?: () => string
  private onChange?: RegistryChangeCallback
  private sequence = 0

  constructor(options: HandoffRegistryOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.makeId = options.makeId
    this.onChange = options.onChange
  }

  setOnChange(callback: RegistryChangeCallback | undefined): void {
    this.onChange = callback
  }

  private nextId(): string {
    if (this.makeId) return this.makeId()
    this.sequence += 1
    return `handoff-${this.sequence}`
  }

  request(req: HandoffRequest, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<HandoffOutcome> {
    if (opts.signal?.aborted) {
      return Promise.resolve({ outcome: "aborted" })
    }
    const id = this.nextId()
    const requestedAtMs = this.now()
    const timeoutMs = Math.max(0, opts.timeoutMs)
    const view: PendingHandoffView = {
      id,
      sessionID: req.sessionID,
      kind: "handoff",
      app: { ...req.app },
      title: req.title,
      summary: req.summary,
      ...(req.detail !== undefined ? { detail: req.detail } : {}),
      requestedAt: new Date(requestedAtMs).toISOString(),
      expiresAt: new Date(requestedAtMs + timeoutMs).toISOString(),
    }

    return new Promise<HandoffOutcome>((resolve) => {
      const entry: HandoffEntry = { resolve, view }
      entry.timer = setTimeout(() => {
        this.settle(id, { outcome: "timeout" })
      }, timeoutMs)
      if (opts.signal) {
        const onAbort = () => {
          this.settle(id, { outcome: "aborted" })
        }
        entry.abortSignal = opts.signal
        entry.abortListener = onAbort
        opts.signal.addEventListener("abort", onAbort, { once: true })
      }
      this.entries.set(id, entry)
      this.onChange?.(view.sessionID)
    })
  }

  private settle(id: string, outcome: HandoffOutcome): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    this.entries.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.abortSignal && entry.abortListener) {
      entry.abortSignal.removeEventListener("abort", entry.abortListener)
    }
    entry.resolve(outcome)
    this.onChange?.(entry.view.sessionID)
    return true
  }

  resolve(id: string, outcome: "done" | "cancelled"): boolean {
    return this.settle(id, { outcome })
  }

  cancelSession(sessionID: string, reason: HandoffCancelReason): void {
    for (const [id, entry] of [...this.entries]) {
      if (entry.view.sessionID === sessionID) {
        this.settle(id, { outcome: reason })
      }
    }
  }

  cancelAll(reason: HandoffCancelReason): void {
    for (const id of [...this.entries.keys()]) {
      this.settle(id, { outcome: reason })
    }
  }

  pending(sessionID: string): PendingHandoffView | undefined {
    for (const entry of this.entries.values()) {
      if (entry.view.sessionID === sessionID) {
        return {
          ...entry.view,
          app: { ...entry.view.app },
        }
      }
    }
    return undefined
  }
}
