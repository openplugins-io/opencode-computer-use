import { keyChordError, type ComputerAction, type ToolOutcome } from "./actions"
import {
  ApprovalRegistry,
  HandoffRegistry,
  type ApprovalDecision,
  type ApprovalOutcome,
  type ApprovalRequest,
  type HandoffOutcome,
  type HandoffRequest,
  type PendingApprovalView,
  type PendingHandoffView,
} from "./approval"
import type { AuditLog, AuditRecord } from "./audit"
import { EngineError } from "./errors"
import { formatApps, formatObservation, summarizeAction } from "./format"
import {
  HelperError,
  type HelperActResult,
  type HelperApp,
  type HelperCursor,
  type HelperFrame,
  type HelperObservation,
  type HelperPermissions,
  type HelperPing,
  type HelperPort,
  type HelperPreflight,
  type HelperPreflightTarget,
  type HelperTarget,
  type ResolvedApp,
} from "./helper-protocol"
import { SessionGrants, isRestrictedApp, resolveAppAccess } from "./policy"
import { classifyRisk, type RiskVerdict } from "./risk"
import type { ComputerSettings, SettingsStore } from "./settings"

export type TreeMode = "compact" | "full" | "none"

export type SessionPhase =
  | "idle"
  | "observing"
  | "acting"
  | "waiting-approval"
  | "handoff"
  | "paused"
  | "human"
  | "error"

export type SessionTarget = {
  bundleId: string
  name: string
  pid: number
  windowId: number
  title: string
  logicalWidth: number
  logicalHeight: number
}

export type HelperStatus = {
  ready: boolean
  version?: string
  build?: string
  error?: string
  permissions: HelperPermissions
}

export type PendingView = PendingApprovalView | PendingHandoffView

export type ActivityEntry = {
  id: number
  at: string
  kind: string
  summary: string
  appName: string
  status: string
}

export type SessionState = {
  enabled: boolean
  paused: boolean
  helper: HelperStatus
  settings: {
    allowForeground: boolean
    showOverlay: boolean
    confirmRisky: boolean
    confirmAllActions: boolean
    approvalTimeoutSeconds: number
  }
  target?: SessionTarget
  phase: SessionPhase
  pending?: PendingView
  cursor?: HelperCursor
  activity: ActivityEntry[]
  error?: string
}

export type OpenInput = {
  app: string
  window?: string
  tree?: TreeMode
  screenshot?: boolean
  maxElements?: number
}

export type ObserveInput = {
  app?: string
  window?: string
  tree?: TreeMode
  screenshot?: boolean
  maxElements?: number
}

export type ActInput = {
  actions: ComputerAction[]
  capture?: "auto" | "none"
}

export type FrameResult = {
  jpeg?: string
  token?: string
  unchanged?: boolean
  width?: number
  height?: number
  logicalWidth?: number
  logicalHeight?: number
  cursor?: HelperCursor
  target?: SessionTarget
  error?: string
}

export type ToolStatus = ToolOutcome

export type EngineDeps = {
  helper: HelperPort
  settings: SettingsStore
  audit: AuditLog
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  makeId?: () => string
  approvalTimeoutMs?: number
}

type TargetRecord = {
  app: ResolvedApp
  windowSelector?: string
  snapshot?: HelperObservation
  helperTarget?: HelperTarget
  startedAt: number
}

type SessionRecord = {
  id: string
  target?: TargetRecord
  phase: SessionPhase
  paused: boolean
  human: boolean
  cursor?: HelperCursor
  activity: ActivityEntry[]
  nextActivityId: number
  pendingApprovalId?: string
  pendingHandoffId?: string
  error?: string
  batchAbort?: AbortController
  leaseEstablished: boolean
}

type GateResult =
  | { allowed: true }
  | {
      allowed: false
      text: string
      reason:
        | "app-policy"
        | "session-denied"
        | "denied"
        | "paused"
        | "timeout"
        | "aborted"
        | "taken-over"
        | "disabled"
    }

type StopState = {
  kind: string
  reason: string
  text: string
  skipCapture?: boolean
  handoffDone?: boolean
}

const MODIFIER_NAMES = new Set(["cmd", "shift", "alt", "ctrl"])
const ACTION_TYPES = new Set([
  "click",
  "set_value",
  "type",
  "keypress",
  "scroll",
  "drag",
  "move",
  "wait",
])

const SENSITIVE_FIELD_PATTERN =
  /(password|passcode|secret|api[ _-]?key|access token|credit card|cvv|cvc|ssn|social security)/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function validatePointInput(value: unknown, label: string): void {
  if (!isRecord(value)) throw new EngineError("invalid_input", `${label} must be an object.`)
  const hasRef = value.ref !== undefined
  const hasX = value.x !== undefined
  const hasY = value.y !== undefined
  if (hasRef) {
    if (!isNonEmptyString(value.ref)) throw new EngineError("invalid_input", `${label}.ref must be a non-empty string.`)
    if (hasX || hasY) throw new EngineError("invalid_input", `${label} must use either ref or x/y, not both.`)
    return
  }
  if (!hasX || !hasY || !isFiniteNumber(value.x) || !isFiniteNumber(value.y)) {
    throw new EngineError("invalid_input", `${label} requires either ref or finite x and y coordinates.`)
  }
  if (Math.abs(value.x) > 100000 || Math.abs(value.y) > 100000) {
    throw new EngineError("invalid_input", `${label} coordinates are out of range.`)
  }
}

function validatePointPair(action: Record<string, unknown>, label: string): void {
  const hasRef = action.ref !== undefined
  const hasX = action.x !== undefined
  const hasY = action.y !== undefined
  if (hasRef) {
    if (!isNonEmptyString(action.ref)) throw new EngineError("invalid_input", `${label}.ref must be a non-empty string.`)
    if (hasX || hasY) throw new EngineError("invalid_input", `${label} must use either ref or x/y, not both.`)
    return
  }
  if (!hasX || !hasY || !isFiniteNumber(action.x) || !isFiniteNumber(action.y)) {
    throw new EngineError("invalid_input", `${label} requires either ref or finite x and y coordinates.`)
  }
  if (Math.abs(action.x) > 100000 || Math.abs(action.y) > 100000) {
    throw new EngineError("invalid_input", `${label} coordinates are out of range.`)
  }
}

function validateText(value: unknown, label: string, allowEmpty = false): void {
  if (typeof value !== "string") throw new EngineError("invalid_input", `${label} must be a string.`)
  if (!allowEmpty && value.length === 0) throw new EngineError("invalid_input", `${label} must not be empty.`)
  if ([...value].length > 16000) throw new EngineError("invalid_input", `${label} exceeds 16000 characters.`)
}

export function validateEngineActions(raw: unknown): ComputerAction[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new EngineError("invalid_input", "act requires an actions array with 1 to 20 entries.")
  }
  if (raw.length > 20) {
    throw new EngineError("invalid_input", "act accepts at most 20 actions per call.")
  }
  let totalWait = 0
  const result: ComputerAction[] = []
  for (let index = 0; index < raw.length; index++) {
    const item = raw[index]
    const label = `Action ${index + 1}`
    if (!isRecord(item)) throw new EngineError("invalid_input", `${label} must be an object.`)
    if (typeof item.type !== "string" || !ACTION_TYPES.has(item.type)) {
      throw new EngineError("invalid_input", `${label} has an unknown action type.`)
    }
    switch (item.type) {
      case "click": {
        validatePointPair(item, `${label} click`)
        if (item.button !== undefined && !["left", "right", "middle"].includes(item.button as string)) {
          throw new EngineError("invalid_input", `${label} click button must be left, right, or middle.`)
        }
        if (
          item.count !== undefined &&
          (typeof item.count !== "number" || !Number.isInteger(item.count) || item.count < 1 || item.count > 3)
        ) {
          throw new EngineError("invalid_input", `${label} click count must be an integer from 1 to 3.`)
        }
        if (item.modifiers !== undefined) {
          if (!Array.isArray(item.modifiers)) throw new EngineError("invalid_input", `${label} modifiers must be an array.`)
          const seen = new Set<string>()
          for (const modifier of item.modifiers) {
            if (typeof modifier !== "string" || !MODIFIER_NAMES.has(modifier)) {
              throw new EngineError("invalid_input", `${label} has an unknown modifier.`)
            }
            if (seen.has(modifier)) throw new EngineError("invalid_input", `${label} has duplicate modifiers.`)
            seen.add(modifier)
          }
        }
        break
      }
      case "set_value": {
        if (!isNonEmptyString(item.ref)) throw new EngineError("invalid_input", `${label} set_value requires a ref.`)
        validateText(item.text, `${label} set_value text`)
        break
      }
      case "type": {
        validateText(item.text, `${label} type text`)
        if (item.ref !== undefined && !isNonEmptyString(item.ref)) {
          throw new EngineError("invalid_input", `${label} type ref must be a non-empty string.`)
        }
        if (item.clear !== undefined && typeof item.clear !== "boolean") {
          throw new EngineError("invalid_input", `${label} type clear must be a boolean.`)
        }
        break
      }
      case "keypress": {
        if (!Array.isArray(item.keys) || item.keys.length < 1 || item.keys.length > 6) {
          throw new EngineError("invalid_input", `${label} keypress requires 1 to 6 keys.`)
        }
        for (const key of item.keys) {
          if (!isNonEmptyString(key)) throw new EngineError("invalid_input", `${label} keypress keys must be non-empty strings.`)
        }
        const chordError = keyChordError(item.keys as string[])
        if (chordError) throw new EngineError("invalid_input", `${label} ${chordError}`)
        if (
          item.count !== undefined &&
          (typeof item.count !== "number" || !Number.isInteger(item.count) || item.count < 1 || item.count > 20)
        ) {
          throw new EngineError("invalid_input", `${label} keypress count must be an integer from 1 to 20.`)
        }
        break
      }
      case "scroll": {
        if (!["up", "down", "left", "right"].includes(item.direction as string)) {
          throw new EngineError("invalid_input", `${label} scroll direction must be up, down, left, or right.`)
        }
        if (
          item.amount !== undefined &&
          (typeof item.amount !== "number" || !Number.isInteger(item.amount) || item.amount < 1 || item.amount > 20)
        ) {
          throw new EngineError("invalid_input", `${label} scroll amount must be an integer from 1 to 20.`)
        }
        const hasRef = item.ref !== undefined
        const hasX = item.x !== undefined
        const hasY = item.y !== undefined
        if (hasRef) {
          if (!isNonEmptyString(item.ref)) throw new EngineError("invalid_input", `${label} scroll ref must be a non-empty string.`)
          if (hasX || hasY) throw new EngineError("invalid_input", `${label} scroll must use either ref or x/y.`)
        } else if (hasX || hasY) {
          if (!hasX || !hasY || !isFiniteNumber(item.x) || !isFiniteNumber(item.y)) {
            throw new EngineError("invalid_input", `${label} scroll requires finite x and y together.`)
          }
        }
        break
      }
      case "drag": {
        validatePointInput(item.from, `${label} drag.from`)
        validatePointInput(item.to, `${label} drag.to`)
        if (
          item.durationMs !== undefined &&
          (typeof item.durationMs !== "number" ||
            !Number.isInteger(item.durationMs) ||
            item.durationMs < 100 ||
            item.durationMs > 5000)
        ) {
          throw new EngineError("invalid_input", `${label} drag durationMs must be an integer from 100 to 5000.`)
        }
        break
      }
      case "move": {
        if (item.ref === undefined && item.x === undefined && item.y === undefined) {
          throw new EngineError("invalid_input", `${label} move requires a ref or x/y coordinates.`)
        }
        validatePointPair(item, `${label} move`)
        break
      }
      case "wait": {
        if (
          typeof item.ms !== "number" ||
          !Number.isInteger(item.ms) ||
          item.ms < 50 ||
          item.ms > 5000
        ) {
          throw new EngineError("invalid_input", `${label} wait ms must be an integer from 50 to 5000.`)
        }
        totalWait += item.ms
        if (totalWait > 10000) throw new EngineError("invalid_input", "Total wait time must not exceed 10000 ms.")
        break
      }
    }
    result.push(item as unknown as ComputerAction)
  }
  return result
}

export class ComputerEngine {
  onStateChange?: (sessionID: string, state: SessionState) => void
  onActivity?: (sessionID: string, active: boolean, action: string) => void

  readonly approvals: ApprovalRegistry
  readonly handoffs: HandoffRegistry

  private readonly deps: EngineDeps
  private readonly now: () => number
  private readonly grants = new SessionGrants()
  private readonly records = new Map<string, SessionRecord>()
  private helperStatus: HelperStatus = {
    ready: false,
    permissions: { accessibility: false, screenRecording: false },
  }
  private lastShowOverlay: boolean

  constructor(deps: EngineDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    const registryOptions = { now: this.now, makeId: deps.makeId }
    this.approvals = new ApprovalRegistry(registryOptions)
    this.handoffs = new HandoffRegistry(registryOptions)
    this.approvals.setOnChange((sessionID) => this.emitState(sessionID))
    this.handoffs.setOnChange((sessionID) => this.emitState(sessionID))
    this.lastShowOverlay = deps.settings.get().showOverlay
  }

  // MARK: - Records, state, and emissions

  private newRecord(sessionID: string): SessionRecord {
    return {
      id: sessionID,
      phase: "idle",
      paused: false,
      human: false,
      activity: [],
      nextActivityId: 1,
      leaseEstablished: false,
    }
  }

  private ensureRecord(sessionID: string): SessionRecord {
    let record = this.records.get(sessionID)
    if (!record) {
      record = this.newRecord(sessionID)
      this.records.set(sessionID, record)
    }
    return record
  }

  private idlePhase(record: SessionRecord): SessionPhase {
    if (record.human) return "human"
    if (record.paused) return "paused"
    return "idle"
  }

  private invalidateSnapshot(record: SessionRecord): void {
    if (record.target) record.target.snapshot = undefined
  }

  private sessionTarget(record: SessionRecord): SessionTarget | undefined {
    const target = record.target
    const helperTarget = target?.helperTarget
    if (!target || !helperTarget) return undefined
    return {
      bundleId: helperTarget.bundleId || target.app.bundleId,
      name: target.app.name || helperTarget.appName,
      pid: helperTarget.pid,
      windowId: helperTarget.windowId,
      title: helperTarget.title,
      logicalWidth: helperTarget.logicalWidth,
      logicalHeight: helperTarget.logicalHeight,
    }
  }

  state(sessionID: string): SessionState {
    const record = this.records.get(sessionID) ?? this.newRecord(sessionID)
    const settings = this.deps.settings.get()
    const approvalPending = this.approvals.pending(sessionID)
    const handoffPending = this.handoffs.pending(sessionID)
    const pending: PendingView | undefined = approvalPending ?? handoffPending
    let phase = record.phase
    if (handoffPending) phase = "handoff"
    else if (approvalPending && ["idle", "observing", "acting"].includes(phase)) phase = "waiting-approval"
    const target = this.sessionTarget(record)
    const state: SessionState = {
      enabled: settings.enabled,
      paused: record.paused,
      helper: { ...this.helperStatus, permissions: { ...this.helperStatus.permissions } },
      settings: {
        allowForeground: settings.allowForeground,
        showOverlay: settings.showOverlay,
        confirmRisky: settings.confirmRisky,
        confirmAllActions: settings.confirmAllActions,
        approvalTimeoutSeconds: settings.approvalTimeoutSeconds,
      },
      phase,
      activity: record.activity.map((entry) => ({ ...entry })),
      ...(target ? { target } : {}),
      ...(pending ? { pending } : {}),
      ...(record.cursor ? { cursor: { ...record.cursor } } : {}),
      ...(record.error ? { error: record.error } : {}),
    }
    return state
  }

  private emitState(sessionID: string): void {
    this.onStateChange?.(sessionID, this.state(sessionID))
  }

  private emitActivity(sessionID: string, active: boolean, action: string): void {
    this.onActivity?.(sessionID, active, action)
  }

  private addActivity(
    record: SessionRecord,
    entry: { kind: string; summary: string; appName: string; status: string },
  ): void {
    const full: ActivityEntry = {
      id: record.nextActivityId++,
      at: new Date(this.now()).toISOString(),
      ...entry,
    }
    record.activity.unshift(full)
    if (record.activity.length > 12) record.activity.length = 12
  }

  private async safeAudit(record: AuditRecord): Promise<void> {
    try {
      await this.deps.audit.append(record)
    } catch {
      // Audit failure must never block a safe action.
    }
  }

  private auditBase(record: SessionRecord, preflight?: HelperPreflight): Pick<AuditRecord, "sessionID" | "app" | "bundleId" | "windowTitle"> {
    const target = record.target
    return {
      sessionID: record.id,
      ...(target ? { app: target.app.name, bundleId: target.app.bundleId } : {}),
      ...(preflight?.windowTitle || target?.helperTarget?.title
        ? { windowTitle: preflight?.windowTitle || target?.helperTarget?.title }
        : {}),
    }
  }

  private noteHelperError(error: unknown): void {
    if (error instanceof HelperError && error.code === "helper_unavailable") {
      this.helperStatus = {
        ...this.helperStatus,
        ready: false,
        error: error.message,
      }
    }
  }

  private async callHelper<T>(method: string, params: Record<string, unknown>): Promise<T> {
    try {
      const result = await this.deps.helper.request<T>(method, params)
      if (!this.helperStatus.ready && method !== "ping") {
        await this.refreshHelperStatus()
      }
      return result
    } catch (error) {
      this.noteHelperError(error)
      if (error instanceof HelperError && error.code === "helper_unavailable") {
        throw new EngineError("helper_unavailable", error.message)
      }
      throw error
    }
  }

  private approvalTimeout(): number {
    if (this.deps.approvalTimeoutMs !== undefined) return this.deps.approvalTimeoutMs
    return this.deps.settings.get().approvalTimeoutSeconds * 1000
  }

  // MARK: - Readiness and app access

  private ensureReady(record: SessionRecord): void {
    const settings = this.deps.settings.get()
    if (!settings.enabled) {
      throw new EngineError("disabled", "Computer use is disabled in Settings. Ask the user to enable it first.")
    }
    if (record.human) {
      throw new EngineError(
        "human_control",
        "The user has taken over control. Stop and wait for their instruction.",
      )
    }
    if (record.paused) {
      throw new EngineError(
        "paused_by_user",
        "Computer use was paused by the user. Wait for it to be resumed, then observe again.",
      )
    }
  }

  private async resolveAppSpec(appSpec: string): Promise<ResolvedApp> {
    try {
      return await this.callHelper<ResolvedApp>("app.resolve", { app: appSpec })
    } catch (error) {
      if (error instanceof EngineError) throw error
      if (error instanceof HelperError) {
        throw new EngineError("invalid_input", error.message)
      }
      throw error
    }
  }

  private validateObserveOptions(input: { tree?: TreeMode; screenshot?: boolean; maxElements?: number; window?: string }): void {
    if (input.tree !== undefined && !["compact", "full", "none"].includes(input.tree)) {
      throw new EngineError("invalid_input", 'tree must be "compact", "full", or "none".')
    }
    if (input.screenshot !== undefined && typeof input.screenshot !== "boolean") {
      throw new EngineError("invalid_input", "screenshot must be a boolean.")
    }
    if (
      input.maxElements !== undefined &&
      (typeof input.maxElements !== "number" ||
        !Number.isInteger(input.maxElements) ||
        input.maxElements < 1 ||
        input.maxElements > 1000)
    ) {
      throw new EngineError("invalid_input", "maxElements must be an integer from 1 to 1000.")
    }
    if (input.window !== undefined && !isNonEmptyString(input.window)) {
      throw new EngineError("invalid_input", "window must be a non-empty window ID or title substring.")
    }
  }

  private async awaitApproval(
    record: SessionRecord,
    req: ApprovalRequest,
    signal: AbortSignal | undefined,
    activitySummary: string,
  ): Promise<ApprovalOutcome> {
    record.phase = "waiting-approval"
    const wait = this.approvals.request(req, { timeoutMs: this.approvalTimeout(), signal })
    const view = this.approvals.pending(record.id)
    if (view) record.pendingApprovalId = view.id
    this.addActivity(record, {
      kind: "approval",
      summary: activitySummary,
      appName: req.app.name,
      status: "waiting",
    })
    this.emitActivity(record.id, true, activitySummary)
    this.emitState(record.id)
    const outcome = await wait
    record.pendingApprovalId = undefined
    return outcome
  }

  private approvalCancelStop(reason: "paused" | "timeout" | "aborted" | "taken-over" | "disabled"): StopState {
    switch (reason) {
      case "paused":
        return {
          kind: "paused",
          reason: "paused by user",
          text: "Computer use was paused while waiting for approval. Wait for it to be resumed, then observe again.",
          skipCapture: true,
        }
      case "timeout":
        return {
          kind: "timeout",
          reason: "approval timed out",
          text: "No decision was received; open OpenCode Desktop to approve computer use.",
        }
      case "aborted":
        return {
          kind: "aborted",
          reason: "stopped by user",
          text: "The request was stopped before approval was received.",
          skipCapture: true,
        }
      case "taken-over":
        return {
          kind: "taken-over",
          reason: "user took over",
          text: "The user has taken over. Stop and wait for their instruction.",
          skipCapture: true,
        }
      case "disabled":
        return {
          kind: "disabled",
          reason: "computer use disabled",
          text: "Computer use was disabled while waiting for approval.",
          skipCapture: true,
        }
    }
  }

  private async gateAppAccess(
    record: SessionRecord,
    app: ResolvedApp,
    signal?: AbortSignal,
  ): Promise<GateResult> {
    const settings = this.deps.settings.get()
    const grant = this.grants.get(record.id, app.bundleId)
    const decision = resolveAppAccess({ bundleId: app.bundleId, settings, grant })
    if (decision.kind === "allow") return { allowed: true }
    if (decision.kind === "deny") {
      const blockedByPolicy = decision.reason === "app-policy"
      const text = blockedByPolicy
        ? `Access to ${app.name} (${app.bundleId}) is blocked by its saved policy. Do not try to work around it.`
        : `Access to ${app.name} (${app.bundleId}) was denied for this session. Do not try to work around it.`
      await this.safeAudit({
        ...this.auditBase(record),
        type: "app-access",
        summary: `Access to ${app.name}`,
        decision: decision.reason,
        outcome: "blocked",
      })
      return {
        allowed: false,
        text,
        reason: blockedByPolicy ? "app-policy" : "session-denied",
      }
    }

    const restricted = decision.restricted
    const canAlwaysAllow = decision.canAlwaysAllow
    const decisions: ApprovalDecision[] = canAlwaysAllow
      ? ["allow-session", "allow-always", "deny"]
      : ["allow-session", "deny"]
    const req: ApprovalRequest = {
      sessionID: record.id,
      kind: "app-access",
      app: { bundleId: app.bundleId, name: app.name },
      title: `${app.name} wants to let OpenCode see and control it`,
      summary: `Allow OpenCode to observe and control ${app.name}?`,
      detail: `OpenCode can read screen content and act in ${app.name} until this session ends or you revoke access in Settings.`,
      canAlwaysAllow,
      decisions,
    }
    const outcome = await this.awaitApproval(record, req, signal, `Waiting for app access approval: ${app.name}`)
    if (outcome.decision !== "cancelled") {
      if (outcome.decision === "deny") {
        this.grants.set(record.id, app.bundleId, "deny")
        record.phase = this.idlePhase(record)
        this.addActivity(record, {
          kind: "approval",
          summary: `Denied access to ${app.name}`,
          appName: app.name,
          status: "denied",
        })
        await this.safeAudit({
          ...this.auditBase(record),
          type: "app-access",
          summary: `Access to ${app.name}`,
          decision: "deny",
          outcome: "denied",
        })
        this.emitState(record.id)
        return {
          allowed: false,
          text: `Access to ${app.name} (${app.bundleId}) was denied by the user. Do not try to work around it.`,
          reason: "denied",
        }
      }

      this.grants.set(record.id, app.bundleId, "allow")
      let persisted = false
      if (outcome.decision === "allow-always" && canAlwaysAllow && !restricted) {
        try {
          await this.deps.settings.setAppPolicy(app.bundleId, app.name, "allow")
          persisted = true
        } catch {
          persisted = false
        }
      }
      record.phase = this.idlePhase(record)
      this.addActivity(record, {
        kind: "approval",
        summary: `Allowed access to ${app.name}${persisted ? " (always)" : " (this session)"}`,
        appName: app.name,
        status: "ok",
      })
      await this.safeAudit({
        ...this.auditBase(record),
        type: "app-access",
        summary: `Access to ${app.name}`,
        decision: outcome.decision,
        outcome: persisted ? "allowed-persisted" : "allowed-session",
      })
      this.emitState(record.id)
      return { allowed: true }
    }

    const stop = this.approvalCancelStop(outcome.reason)
    record.phase = this.idlePhase(record)
    this.addActivity(record, {
      kind: "approval",
      summary: `App access approval ${outcome.reason}: ${app.name}`,
      appName: app.name,
      status: "cancelled",
    })
    await this.safeAudit({
      ...this.auditBase(record),
      type: "app-access",
      summary: `Access to ${app.name}`,
      decision: `cancelled:${outcome.reason}`,
      outcome: "cancelled",
    })
    this.emitState(record.id)
    return {
      allowed: false,
      text: stop.text,
      reason: outcome.reason,
    }
  }

  // MARK: - Observation

  private imagesFor(obs: HelperObservation, appName: string): ToolOutcome["images"] {
    if (!obs.image) return []
    const slug = appName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "app"
    return [{ mime: "image/png", base64: obs.image.pngBase64, name: `computer-${slug}.png` }]
  }

  private async configureOverlay(record: SessionRecord): Promise<void> {
    const settings = this.deps.settings.get()
    try {
      await this.deps.helper.request("overlay.configure", {
        lease: record.id,
        enabled: settings.showOverlay,
      })
    } catch (error) {
      this.noteHelperError(error)
      if (error instanceof HelperError && error.code === "helper_unavailable") {
        throw new EngineError("helper_unavailable", error.message)
      }
      // Overlay is cosmetic; ignore overlay-only failures.
    }
  }

  private async performObserve(
    record: SessionRecord,
    input: ObserveInput,
    meta: { kind: "open" | "observe" | "capture"; app: ResolvedApp },
  ): Promise<ToolOutcome> {
    const target = record.target
    const app = meta.app
    const tree = input.tree ?? "compact"
    const screenshot = input.screenshot ?? true
    const params: Record<string, unknown> = {
      lease: record.id,
      app: app.bundleId,
      tree,
      screenshot,
    }
    if (input.maxElements !== undefined) params.maxElements = input.maxElements
    // Only the internal final capture stays pinned to the observed window; a fresh user
    // observe without an explicit selector lets the helper choose the app's current window
    // again so a closed/replaced window can recover.
    const selector =
      input.window ??
      (meta.kind === "capture" && target?.helperTarget
        ? String(target.helperTarget.windowId)
        : target?.windowSelector)
    if (selector !== undefined && selector !== "") params.window = selector

    let obs: HelperObservation
    try {
      obs = await this.callHelper<HelperObservation>("observe", params)
    } catch (error) {
      if (error instanceof EngineError) {
        const message = error.message
        record.error = message
        await this.safeAudit({
          ...this.auditBase(record),
          type: meta.kind === "open" ? "open" : "observe",
          summary: `Observe ${app.name}`,
          outcome: "error",
          errorCode: error.code,
        })
        if (meta.kind !== "capture") {
          record.phase = "error"
          this.addActivity(record, {
            kind: meta.kind,
            summary: `Observe failed: ${app.name}`,
            appName: app.name,
            status: "error",
          })
          this.emitState(record.id)
        }
        throw error
      }
      const helperError = error instanceof HelperError ? error : undefined
      const message = `Could not observe ${app.name}: ${helperError?.message ?? (error instanceof Error ? error.message : String(error))}`
      record.error = message
      await this.safeAudit({
        ...this.auditBase(record),
        type: meta.kind === "open" ? "open" : "observe",
        summary: `Observe ${app.name}`,
        outcome: "error",
        ...(helperError ? { errorCode: helperError.code } : {}),
      })
      if (meta.kind !== "capture") {
        if (meta.kind === "open") {
          this.addActivity(record, { kind: "open", summary: `Open failed: ${app.name}`, appName: app.name, status: "error" })
        } else {
          this.addActivity(record, { kind: "observe", summary: `Observe failed: ${app.name}`, appName: app.name, status: "error" })
        }
        this.emitActivity(record.id, true, `Needs attention: ${app.name} — ${message}`)
        this.emitState(record.id)
      }
      return { text: message, images: [] }
    }

    const updatedApp: ResolvedApp = {
      ...app,
      running: true,
      pid: obs.target.pid,
      processStartIdentity: obs.target.processStartIdentity,
      name: obs.target.appName || app.name,
    }
    record.target = {
      app: updatedApp,
      windowSelector: input.window ?? target?.windowSelector,
      snapshot: obs,
      helperTarget: obs.target,
      startedAt: target?.startedAt ?? this.now(),
    }
    record.leaseEstablished = true
    record.error = undefined
    await this.configureOverlay(record)
    const text = formatObservation(obs)
    await this.safeAudit({
      ...this.auditBase(record),
      type: meta.kind === "open" ? "open" : "observe",
      summary: `Observed ${app.name} — ${obs.target.title || "window"}`,
      outcome: "ok",
    })
    if (meta.kind !== "capture") {
      this.addActivity(record, {
        kind: meta.kind,
        summary: `Observed ${app.name} — ${obs.target.title || "window"}`,
        appName: app.name,
        status: "ok",
      })
      this.emitActivity(record.id, true, `${meta.kind === "open" ? "Opened" : "Observed"} ${app.name}`)
    }
    return { text, images: this.imagesFor(obs, app.name), observation: obs }
  }

  // MARK: - Public tool methods

  async status(sessionID: string): Promise<ToolOutcome> {
    const record = this.ensureRecord(sessionID)
    const settings = this.deps.settings.get()
    const status = await this.refreshHelper()
    const lines: string[] = []
    lines.push(settings.enabled ? "Computer use: enabled." : "Computer use: disabled in Settings.")
    lines.push(
      status.ready
        ? `Helper: ready (version ${status.version ?? "unknown"}, build ${status.build ?? "unknown"}).`
        : `Helper: unavailable${status.error ? ` — ${status.error}` : ""}.`,
    )
    lines.push(
      `Permissions: Accessibility ${status.permissions.accessibility ? "granted" : "missing"}; Screen Recording ${status.permissions.screenRecording ? "granted" : "missing"}.`,
    )
    if (record.human) lines.push("Session: the user has taken over control.")
    if (record.paused) lines.push("Session: paused; wait for the user to resume, then observe again.")
    if (record.target) {
      const target = this.sessionTarget(record)
      lines.push(
        `Target: ${record.target.app.name} (${record.target.app.bundleId})${target ? ` — "${target.title}" (${target.logicalWidth}×${target.logicalHeight} logical points)` : ""}${record.target.snapshot ? "" : " — no fresh observation; call observe"}.`,
      )
    } else {
      lines.push("Target: none. Call open with an app name or bundle ID.")
    }
    const pending = this.approvals.pending(sessionID) ?? this.handoffs.pending(sessionID)
    if (pending) lines.push(`Waiting: ${pending.kind} — ${pending.title}`)
    if (record.error) lines.push(`Last error: ${record.error}`)
    return { text: lines.join("\n"), images: [] }
  }

  async runningApps(): Promise<HelperApp[]> {
    try {
      const response = await this.deps.helper.request<{ apps: HelperApp[] }>("apps.list")
      return Array.isArray(response?.apps) ? response.apps : []
    } catch (error) {
      this.noteHelperError(error)
      return []
    }
  }

  async apps(sessionID: string): Promise<ToolOutcome> {
    const settings = this.deps.settings.get()
    const record = this.records.get(sessionID)
    let running: HelperApp[] = []
    let note = ""
    try {
      const response = await this.deps.helper.request<{ apps: HelperApp[] }>("apps.list")
      running = Array.isArray(response?.apps) ? response.apps : []
    } catch (error) {
      this.noteHelperError(error)
      note = `Helper unavailable: ${error instanceof Error ? error.message : String(error)}\n\n`
    }
    let text = `${note}${formatApps(running, settings.apps)}`
    if (record?.target) {
      const target = this.sessionTarget(record)
      text += `\n\nSession target: ${record.target.app.name} (${record.target.app.bundleId})${target ? ` — window ${target.windowId} "${target.title}"` : ""}`
    }
    return { text, images: [] }
  }

  async open(sessionID: string, input: OpenInput, signal?: AbortSignal): Promise<ToolOutcome> {
    const record = this.ensureRecord(sessionID)
    this.ensureReady(record)
    if (!isRecord(input) || !isNonEmptyString(input.app)) {
      throw new EngineError("invalid_input", "open requires a non-empty app name, bundle ID, or pid.")
    }
    this.validateObserveOptions(input)
    const app = await this.resolveAppSpec(input.app.trim())
    const gate = await this.gateAppAccess(record, app, signal)
    if (!gate.allowed) {
      this.emitState(sessionID)
      return { text: gate.text, images: [] }
    }

    record.phase = "observing"
    record.error = undefined
    this.emitState(sessionID)
    this.emitActivity(sessionID, true, `Opening ${app.name}`)
    let opened: {
      pid: number
      processStartIdentity: string
      bundleId: string
      appName: string
      windowId: number
      windowTitle: string
    }
    try {
      // Only pass an app bundle path; non-bundle processes (for example CLI/QEMU
      // binaries) report their executable path as appPath, which must resolve by
      // bundle ID/pid instead.
      const openSpec =
        app.appPath && /\.app\/?$/i.test(app.appPath) ? app.appPath : app.bundleId
      opened = await this.callHelper("app.open", { lease: sessionID, app: openSpec })
    } catch (error) {
      if (error instanceof EngineError) {
        record.phase = "error"
        record.error = error.message
        this.emitState(sessionID)
        throw error
      }
      const message = `Could not open ${app.name}: ${error instanceof Error ? error.message : String(error)}`
      record.phase = "error"
      record.error = message
      this.addActivity(record, { kind: "open", summary: `Open failed: ${app.name}`, appName: app.name, status: "error" })
      await this.safeAudit({
        ...this.auditBase(record),
        type: "open",
        summary: `Open ${app.name}`,
        outcome: "error",
        ...(error instanceof HelperError ? { errorCode: error.code } : {}),
      })
      this.emitState(sessionID)
      return { text: message, images: [] }
    }

    const openedApp: ResolvedApp = {
      ...app,
      running: true,
      pid: opened.pid,
      processStartIdentity: opened.processStartIdentity,
      name: opened.appName || app.name,
      bundleId: opened.bundleId || app.bundleId,
    }
    record.target = {
      app: openedApp,
      windowSelector: input.window,
      startedAt: this.now(),
    }
    record.leaseEstablished = true
    const outcome = await this.performObserve(
      record,
      {
        window: input.window,
        tree: input.tree,
        screenshot: input.screenshot,
        maxElements: input.maxElements,
      },
      { kind: "open", app: openedApp },
    )
    if (outcome.observation) {
      record.phase = this.idlePhase(record)
    } else if (!record.error) {
      record.error = "Could not observe the opened app."
      record.phase = "error"
    }
    this.emitState(sessionID)
    return outcome
  }

  async observe(sessionID: string, input: ObserveInput, signal?: AbortSignal): Promise<ToolOutcome> {
    const record = this.ensureRecord(sessionID)
    this.ensureReady(record)
    const options = input ?? {}
    if (!isRecord(options)) throw new EngineError("invalid_input", "observe input must be an object.")
    this.validateObserveOptions(options)
    if (options.app !== undefined && !isNonEmptyString(options.app)) {
      throw new EngineError("invalid_input", "observe app must be a non-empty string.")
    }

    let app: ResolvedApp
    if (options.app !== undefined) {
      app = await this.resolveAppSpec(options.app.trim())
    } else {
      if (!record.target) {
        throw new EngineError("no_target", "No target yet. Call open or observe with an app first.")
      }
      app = record.target.app
    }
    const gate = await this.gateAppAccess(record, app, signal)
    if (!gate.allowed) {
      this.emitState(sessionID)
      return { text: gate.text, images: [] }
    }

    const sameApp = record.target?.app.bundleId === app.bundleId
    if (!sameApp) {
      record.target = {
        app,
        windowSelector: options.window,
        startedAt: this.now(),
      }
    } else if (record.target) {
      if (options.window !== undefined) record.target.windowSelector = options.window
      record.target.app = { ...record.target.app, ...app }
    }
    record.phase = "observing"
    record.error = undefined
    this.emitState(sessionID)
    const outcome = await this.performObserve(record, options, { kind: "observe", app })
    if (outcome.observation) {
      record.phase = this.idlePhase(record)
    } else if (!record.error) {
      record.error = "Could not observe the target app."
      record.phase = "error"
    }
    this.emitState(sessionID)
    return outcome
  }

  // MARK: - Actions

  private actionSummary(action: ComputerAction, preflight?: HelperPreflight, maskText = false): string {
    const refLabel = preflight?.targets?.[0]?.label ?? preflight?.focus?.label
    return summarizeAction(action, { refLabel, maskText })
  }

  private actionTextChars(action: ComputerAction): number | undefined {
    if (action.type === "type" || action.type === "set_value") return [...action.text].length
    return undefined
  }

  private preflightTextForSensitivity(preflight: HelperPreflight): string {
    const fields: string[] = []
    for (const target of preflight.targets) {
      for (const value of [target.label, target.title, target.description, target.identifier]) {
        if (typeof value === "string" && value.trim()) fields.push(value)
      }
    }
    if (preflight.focus) {
      for (const value of [
        preflight.focus.label,
        preflight.focus.title,
        preflight.focus.description,
        preflight.focus.identifier,
      ]) {
        if (typeof value === "string" && value.trim()) fields.push(value)
      }
    }
    return fields.join(" | ")
  }

  private isSensitiveAction(action: ComputerAction, preflight: HelperPreflight, verdict: RiskVerdict): boolean {
    if (action.type !== "type" && action.type !== "set_value") return false
    if (verdict.label.toLowerCase().includes("sensitive")) return true
    if (preflight.targets.some((target) => target.secure) || preflight.focus?.secure === true) return true
    return SENSITIVE_FIELD_PATTERN.test(this.preflightTextForSensitivity(preflight))
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error("aborted"))
    if (this.deps.sleep) {
      return new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (fn: () => void) => {
          if (settled) return
          settled = true
          signal?.removeEventListener("abort", onAbort)
          fn()
        }
        const onAbort = () => finish(() => reject(new Error("aborted")))
        signal?.addEventListener("abort", onAbort, { once: true })
        Promise.resolve(this.deps.sleep!(ms, signal)).then(
          () => finish(resolve),
          (error) => finish(() => reject(error)),
        )
      })
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer)
        reject(new Error("aborted"))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort)
        resolve()
      }, Math.max(0, ms))
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }

  private mapPreflightOrActFailure(error: unknown): { code: string; message: string } {
    if (error instanceof EngineError) {
      return { code: error.code, message: error.message }
    }
    if (error instanceof HelperError) {
      this.noteHelperError(error)
      return { code: error.code, message: error.message }
    }
    return { code: "error", message: error instanceof Error ? error.message : String(error) }
  }

  private descriptorsMatchForApproval(a: HelperPreflightTarget, b: HelperPreflightTarget): boolean {
    if ((a.role ?? "") !== (b.role ?? "")) return false
    if ((a.label ?? "") !== (b.label ?? "")) return false
    if ((a.title ?? "") !== (b.title ?? "")) return false
    if ((a.description ?? "") !== (b.description ?? "")) return false
    if ((a.identifier ?? "") !== (b.identifier ?? "")) return false
    if (a.secure !== b.secure) return false
    if (a.enabled !== b.enabled) return false
    const af = a.frame
    const bf = b.frame
    if (!af || !bf) return !af && !bf
    const tolerance = 2
    return (
      Math.abs(af.x - bf.x) <= tolerance &&
      Math.abs(af.y - bf.y) <= tolerance &&
      Math.abs(af.width - bf.width) <= tolerance &&
      Math.abs(af.height - bf.height) <= tolerance
    )
  }

  private preflightsMatchForApproval(a: HelperPreflight, b: HelperPreflight): boolean {
    if (a.resolved !== b.resolved) return false
    if (a.windowTitle !== b.windowTitle) return false
    const af = a.windowFlags
    const bf = b.windowFlags
    if (
      af.secureFieldFocused !== bf.secureFieldFocused ||
      af.hasSecureFields !== bf.hasSecureFields ||
      af.systemDialog !== bf.systemDialog
    ) {
      return false
    }
    if (a.targets.length !== b.targets.length) return false
    for (let index = 0; index < a.targets.length; index++) {
      if (!this.descriptorsMatchForApproval(a.targets[index], b.targets[index])) return false
    }
    if (!a.focus !== !b.focus) return false
    if (a.focus && b.focus && !this.descriptorsMatchForApproval(a.focus, b.focus)) return false
    return true
  }

  private async refreshApprovedPreflight(
    record: SessionRecord,
    sessionID: string,
    snapshotID: string,
    action: ComputerAction,
    approved: HelperPreflight,
    app: ResolvedApp,
  ): Promise<
    | { kind: "match"; preflight: HelperPreflight; snapshotID: string }
    | { kind: "mismatch"; preflight?: HelperPreflight; snapshotID?: string; message: string }
    | { kind: "error"; code: string; message: string }
  > {
    let fresh: HelperPreflight
    try {
      fresh = await this.callHelper<HelperPreflight>("preflight", { lease: sessionID, snapshotID, action })
    } catch (error) {
      const failure = this.mapPreflightOrActFailure(error)
      if (failure.code !== "stale_snapshot") return { kind: "error", ...failure }
      const previousTarget = record.target?.helperTarget
      if (!previousTarget) {
        return { kind: "error", code: "no_target", message: "No target is open; observe again." }
      }
      let refreshed: ToolOutcome
      try {
        refreshed = await this.performObserve(
          record,
          { tree: "compact", screenshot: false, window: String(previousTarget.windowId) },
          { kind: "capture", app },
        )
      } catch (observeError) {
        const observedFailure = this.mapPreflightOrActFailure(observeError)
        return { kind: "error", code: observedFailure.code, message: observedFailure.message }
      }
      if (!refreshed.observation) {
        return { kind: "error", code: "stale_snapshot", message: refreshed.text }
      }
      const newTarget = record.target?.helperTarget
      if (
        !newTarget ||
        newTarget.pid !== previousTarget.pid ||
        newTarget.processStartIdentity !== previousTarget.processStartIdentity ||
        newTarget.windowId !== previousTarget.windowId
      ) {
        return {
          kind: "mismatch",
          message: "The target window or app changed while waiting for approval.",
        }
      }
      const newSnapshotID = refreshed.observation.snapshotId
      try {
        fresh = await this.callHelper<HelperPreflight>("preflight", {
          lease: sessionID,
          snapshotID: newSnapshotID,
          action,
        })
      } catch (retryError) {
        const retryFailure = this.mapPreflightOrActFailure(retryError)
        return { kind: "error", code: retryFailure.code, message: retryFailure.message }
      }
      if (!this.preflightsMatchForApproval(approved, fresh)) {
        return {
          kind: "mismatch",
          preflight: fresh,
          snapshotID: newSnapshotID,
          message: "The target changed while waiting for approval.",
        }
      }
      return { kind: "match", preflight: fresh, snapshotID: newSnapshotID }
    }
    if (!this.preflightsMatchForApproval(approved, fresh)) {
      return {
        kind: "mismatch",
        preflight: fresh,
        snapshotID,
        message: "The target changed while waiting for approval.",
      }
    }
    return { kind: "match", preflight: fresh, snapshotID }
  }

  async act(sessionID: string, input: ActInput, signal?: AbortSignal): Promise<ToolOutcome> {
    const record = this.ensureRecord(sessionID)
    this.ensureReady(record)
    if (!isRecord(input)) throw new EngineError("invalid_input", "act input must be an object.")
    const actions = validateEngineActions(input.actions)
    if (input.capture !== undefined && input.capture !== "auto" && input.capture !== "none") {
      throw new EngineError("invalid_input", 'capture must be "auto" or "none".')
    }
    const target = record.target
    if (!target || !target.snapshot || !target.helperTarget) {
      throw new EngineError("no_target", "Call observe/open first before acting.")
    }
    const app = { ...target.app }
    const captureMode = input.capture ?? "auto"
    const batchController = new AbortController()
    record.batchAbort = batchController
    const waitSignal = signal
      ? this.combineSignals(signal, batchController.signal)
      : batchController.signal
    let snapshotID = target.snapshot.snapshotId
    const lines: string[] = []
    const markedNotRun = new Set<number>()
    let stop: StopState | undefined

    const markNotRun = (fromIndex: number, reason: string) => {
      for (let index = fromIndex; index < actions.length; index++) {
        if (markedNotRun.has(index)) continue
        markedNotRun.add(index)
        lines.push(`✗ action ${index + 1} not run: ${reason}`)
      }
    }

    const preActionStop = (): StopState | undefined => {
      const settingsNow = this.deps.settings.get()
      if (!settingsNow.enabled) {
        return {
          kind: "disabled",
          reason: "computer use disabled",
          text: "Computer use was disabled in Settings.",
          skipCapture: true,
        }
      }
      if (record.human) {
        return {
          kind: "taken-over",
          reason: "user took over",
          text: "The user has taken over. Stop and wait for their instruction.",
          skipCapture: true,
        }
      }
      if (record.paused) {
        return {
          kind: "paused",
          reason: "paused by user",
          text: "Computer use is paused. Wait for it to be resumed, then observe again.",
          skipCapture: true,
        }
      }
      if (signal?.aborted || batchController.signal.aborted) {
        return {
          kind: "aborted",
          reason: "stopped by user",
          text: "The request was stopped before the action ran.",
          skipCapture: true,
        }
      }
      return undefined
    }

    record.phase = "acting"
    record.error = undefined
    this.addActivity(record, {
      kind: "act",
      summary: `Starting ${actions.length} action(s) in ${app.name}`,
      appName: app.name,
      status: "running",
    })
    this.emitActivity(sessionID, true, `Acting in ${app.name}`)
    this.emitState(sessionID)

    actionLoop: for (let index = 0; index < actions.length; index++) {
      const action = actions[index]
      const earlyStop = preActionStop()
      if (earlyStop) {
        stop = earlyStop
        markNotRun(index, earlyStop.reason)
        break
      }

      const gate = await this.gateAppAccess(record, app, waitSignal)
      if (!gate.allowed) {
        stop = this.gateFailureStop(gate)
        markNotRun(index, stop.reason)
        break
      }

      if (action.type === "wait") {
        try {
          await this.sleep(action.ms, waitSignal)
        } catch {
          const interrupted = preActionStop()
          stop = interrupted ?? {
            kind: "aborted",
            reason: "stopped by user",
            text: "The request was stopped during a wait.",
            skipCapture: true,
          }
          markNotRun(index, stop.reason)
          break
        }
        lines.push(`… waited ${action.ms}ms`)
        continue
      }

      let staleRetries = 0
      let executed = false
      let prefetched: { preflight: HelperPreflight; snapshotID: string } | undefined
      let confirmGranted: { preflight: HelperPreflight } | undefined
      actionAttempts: while (!executed) {
        const attemptStop = preActionStop()
        if (attemptStop) {
          stop = attemptStop
          markNotRun(index, attemptStop.reason)
          break actionLoop
        }

        let preflight: HelperPreflight
        if (prefetched) {
          preflight = prefetched.preflight
          snapshotID = prefetched.snapshotID
          prefetched = undefined
        } else {
          try {
            preflight = await this.callHelper<HelperPreflight>("preflight", {
              lease: sessionID,
              snapshotID,
              action,
            })
          } catch (error) {
            const failure = this.mapPreflightOrActFailure(error)
            const isUnavailable = failure.code === "helper_unavailable"
            const text = isUnavailable
              ? `Helper is unavailable: ${failure.message}`
              : `Could not preflight action ${index + 1}: ${failure.message}`
            lines.push(`✗ action ${index + 1} failed: ${this.actionSummary(action)} — ${text}`)
            record.error = text
            this.addActivity(record, {
              kind: "act",
              summary: `Action ${index + 1} failed: ${text}`,
              appName: app.name,
              status: "error",
            })
            await this.safeAudit({
              ...this.auditBase(record),
              type: action.type,
              summary: this.actionSummary(action, undefined, true),
              outcome: "error",
              errorCode: failure.code,
              ...(this.actionTextChars(action) !== undefined ? { chars: this.actionTextChars(action) } : {}),
            })
            stop = {
              kind: "error",
              reason: "previous action failed",
              text,
              skipCapture: isUnavailable,
            }
            markNotRun(index + 1, "previous action failed")
            break actionLoop
          }
        }

        const settingsNow = this.deps.settings.get()
        const verdict = classifyRisk({
          action,
          preflight,
          bundleId: app.bundleId,
          appName: app.name,
          windowTitle: preflight.windowTitle || target.helperTarget?.title || "",
          settings: settingsNow,
          restricted: isRestrictedApp(app.bundleId),
        })
        const maskedSummary = this.actionSummary(action, preflight, true)
        const sensitive = this.isSensitiveAction(action, preflight, verdict)
        const visibleSummary = this.actionSummary(action, preflight, sensitive)

        if (verdict.level === "handoff") {
          record.phase = "handoff"
          const req: HandoffRequest = {
            sessionID,
            app: { bundleId: app.bundleId, name: app.name },
            title: `OpenCode needs you in ${app.name}`,
            summary: verdict.label,
            detail: `${verdict.reason} Action: ${visibleSummary}`,
          }
          const wait = this.handoffs.request(req, { timeoutMs: this.approvalTimeout(), signal: waitSignal })
          const pending = this.handoffs.pending(sessionID)
          if (pending) record.pendingHandoffId = pending.id
          this.addActivity(record, {
            kind: "handoff",
            summary: `Handoff needed: ${verdict.label}`,
            appName: app.name,
            status: "waiting",
          })
          this.emitActivity(sessionID, true, `Handoff needed in ${app.name}: ${verdict.reason}`)
          this.emitState(sessionID)
          const outcome: HandoffOutcome = await wait
          record.pendingHandoffId = undefined
          await this.safeAudit({
            ...this.auditBase(record, preflight),
            type: "handoff",
            summary: maskedSummary,
            decision: outcome.outcome,
            outcome: outcome.outcome === "done" ? "completed" : "stopped",
          })
          if (outcome.outcome === "done") {
            record.phase = this.idlePhase(record)
            this.addActivity(record, {
              kind: "handoff",
              summary: `Handoff completed: ${verdict.label}`,
              appName: app.name,
              status: "ok",
            })
            lines.push(`✋ Handoff completed before action ${index + 1}; the action was not run automatically.`)
            stop = {
              kind: "handoff-done",
              reason: "handoff completed",
              text: "Handoff completed. Review the fresh observation before continuing.",
              handoffDone: true,
            }
            markNotRun(index, "handoff completed")
            this.emitState(sessionID)
            break actionLoop
          }
          const handoffStop = this.handoffCancelStop(record, outcome.outcome, settingsNow.enabled)
          stop = handoffStop
          markNotRun(index, handoffStop.reason)
          this.emitState(sessionID)
          break actionLoop
        }

        if (verdict.level === "confirm") {
          const alreadyGranted =
            confirmGranted !== undefined &&
            this.preflightsMatchForApproval(confirmGranted.preflight, preflight)
          if (!alreadyGranted) {
            confirmGranted = undefined
            const req: ApprovalRequest = {
              sessionID,
              kind: "action",
              app: { bundleId: app.bundleId, name: app.name },
              title: verdict.label,
              summary: `Allow ${visibleSummary}?`,
              detail: `${verdict.reason} (${app.name} — ${preflight.windowTitle || "window"})`,
              risk: { label: verdict.label, reason: verdict.reason },
              canAlwaysAllow: false,
              decisions: ["allow-once", "deny"],
            }
            const outcome = await this.awaitApproval(record, req, waitSignal, `Waiting for approval: ${maskedSummary}`)
            if (outcome.decision !== "cancelled") {
              await this.safeAudit({
                ...this.auditBase(record, preflight),
                type: "approval",
                summary: maskedSummary,
                decision: outcome.decision,
                outcome: outcome.decision === "deny" ? "denied" : "allowed",
              })
              if (outcome.decision === "deny") {
                record.phase = this.idlePhase(record)
                this.addActivity(record, {
                  kind: "approval",
                  summary: `Denied: ${maskedSummary}`,
                  appName: app.name,
                  status: "denied",
                })
                lines.push(`✋ Approval denied for action ${index + 1}.`)
                stop = { kind: "denied", reason: "user denied", text: "The action was denied by the user." }
                markNotRun(index, "user denied")
                this.emitState(sessionID)
                break actionLoop
              }
              confirmGranted = { preflight }
              this.addActivity(record, {
                kind: "approval",
                summary: `Approved: ${maskedSummary}`,
                appName: app.name,
                status: "ok",
              })
              record.phase = "acting"
              this.emitState(sessionID)
            } else {
              await this.safeAudit({
                ...this.auditBase(record, preflight),
                type: "approval",
                summary: maskedSummary,
                decision: `cancelled:${outcome.reason}`,
                outcome: "cancelled",
              })
              const cancelStop = this.approvalCancelStop(outcome.reason)
              stop = cancelStop
              markNotRun(index, cancelStop.reason)
              const phase = this.idlePhase(record)
              record.phase = phase
              this.emitState(sessionID)
              break actionLoop
            }
          }
        }

        let actResult: HelperActResult | undefined
        let foregroundUsed = false
        try {
          actResult = await this.deps.helper.request<HelperActResult>("act", {
            lease: sessionID,
            snapshotID,
            preflightID: preflight.preflightId,
            action,
            delivery: "background",
          })
        } catch (error) {
          this.noteHelperError(error)
          const failure = this.mapPreflightOrActFailure(error)
          const isStale =
            failure.code === "stale_preflight" ||
            failure.code === "target_changed" ||
            (failure.code === "stale_snapshot" && confirmGranted !== undefined)
          if (isStale) {
            if (staleRetries >= 1) {
              const text = `Action ${index + 1} could not be completed because the target kept changing: ${failure.message}`
              lines.push(`✗ action ${index + 1} failed: ${maskedSummary} — ${text}`)
              record.error = text
              await this.safeAudit({
                ...this.auditBase(record, preflight),
                type: action.type,
                summary: maskedSummary,
                outcome: "error",
                errorCode: failure.code,
              })
              stop = { kind: "error", reason: "target changed", text }
              markNotRun(index + 1, "previous action failed")
              break actionLoop
            }
            staleRetries += 1
            await this.safeAudit({
              ...this.auditBase(record, preflight),
              type: action.type,
              summary: maskedSummary,
              outcome: "retry",
              errorCode: failure.code,
            })
            if (confirmGranted) {
              const refreshed = await this.refreshApprovedPreflight(
                record,
                sessionID,
                snapshotID,
                action,
                confirmGranted.preflight,
                app,
              )
              if (refreshed.kind === "match") {
                prefetched = { preflight: refreshed.preflight, snapshotID: refreshed.snapshotID }
                continue actionAttempts
              }
              if (refreshed.kind === "mismatch" && refreshed.preflight && refreshed.snapshotID) {
                confirmGranted = undefined
                prefetched = { preflight: refreshed.preflight, snapshotID: refreshed.snapshotID }
                continue actionAttempts
              }
              const text = `Action ${index + 1} could not be completed: ${refreshed.message}`
              lines.push(`✗ action ${index + 1} failed: ${maskedSummary} — ${text}`)
              record.error = text
              await this.safeAudit({
                ...this.auditBase(record, preflight),
                type: action.type,
                summary: maskedSummary,
                outcome: "error",
                errorCode: refreshed.kind === "error" ? refreshed.code : "target_changed",
              })
              stop = { kind: "error", reason: "target changed", text }
              markNotRun(index + 1, "previous action failed")
              break actionLoop
            }
            continue actionAttempts
          }

          if (failure.code === "background_unsupported" || failure.code === "foreground_required") {
            const latestSettings = this.deps.settings.get()
            if (!latestSettings.allowForeground) {
              const text =
                "Background input is unavailable for this action. Enable foreground fallback in Settings or take over."
              lines.push(`✗ action ${index + 1} not executed: ${text}`)
              await this.safeAudit({
                ...this.auditBase(record, preflight),
                type: "foreground",
                summary: maskedSummary,
                decision: "unavailable",
                outcome: "foreground-disabled",
                errorCode: failure.code,
              })
              stop = {
                kind: "foreground-disabled",
                reason: "foreground fallback disabled",
                text,
              }
              markNotRun(index + 1, "foreground fallback disabled")
              break actionLoop
            }

            let fgGranted: HelperPreflight | undefined
            let fgRetries = 0
            foregroundFlow: while (!actResult) {
              if (!fgGranted) {
                const fgReq: ApprovalRequest = {
                  sessionID,
                  kind: "foreground",
                  app: { bundleId: app.bundleId, name: app.name },
                  title: `Use foreground input in ${app.name}?`,
                  summary: `The real mouse and keyboard will be used and ${app.name} will come to the front for this one action.`,
                  detail: `Action: ${visibleSummary}`,
                  canAlwaysAllow: false,
                  decisions: ["allow-once", "deny"],
                }
                const fgOutcome = await this.awaitApproval(
                  record,
                  fgReq,
                  waitSignal,
                  `Waiting for foreground approval: ${maskedSummary}`,
                )
                if (fgOutcome.decision === "cancelled") {
                  await this.safeAudit({
                    ...this.auditBase(record, preflight),
                    type: "foreground",
                    summary: maskedSummary,
                    decision: `cancelled:${fgOutcome.reason}`,
                    outcome: "cancelled",
                  })
                  const cancelStop = this.approvalCancelStop(fgOutcome.reason)
                  stop = cancelStop
                  markNotRun(index, cancelStop.reason)
                  record.phase = this.idlePhase(record)
                  this.emitState(sessionID)
                  break actionLoop
                }
                await this.safeAudit({
                  ...this.auditBase(record, preflight),
                  type: "foreground",
                  summary: maskedSummary,
                  decision: fgOutcome.decision,
                  outcome: fgOutcome.decision === "deny" ? "denied" : "allowed",
                })
                if (fgOutcome.decision === "deny") {
                  record.phase = this.idlePhase(record)
                  lines.push(`✋ Foreground approval denied for action ${index + 1}.`)
                  stop = {
                    kind: "foreground-denied",
                    reason: "foreground input denied",
                    text: "Foreground input was denied by the user.",
                  }
                  markNotRun(index, "foreground input denied")
                  this.emitState(sessionID)
                  break actionLoop
                }
                fgGranted = preflight
              }
              try {
                actResult = await this.deps.helper.request<HelperActResult>("act", {
                  lease: sessionID,
                  snapshotID,
                  preflightID: preflight.preflightId,
                  action,
                  delivery: "foreground",
                })
                foregroundUsed = true
                record.phase = "acting"
              } catch (fgError) {
                this.noteHelperError(fgError)
                const fgFailure = this.mapPreflightOrActFailure(fgError)
                const fgStale =
                  fgFailure.code === "stale_preflight" ||
                  fgFailure.code === "target_changed" ||
                  fgFailure.code === "stale_snapshot"
                if (fgStale && fgRetries < 1) {
                  fgRetries += 1
                  await this.safeAudit({
                    ...this.auditBase(record, preflight),
                    type: "foreground",
                    summary: maskedSummary,
                    outcome: "retry",
                    errorCode: fgFailure.code,
                  })
                  const refreshed = await this.refreshApprovedPreflight(
                    record,
                    sessionID,
                    snapshotID,
                    action,
                    fgGranted ?? preflight,
                    app,
                  )
                  if (refreshed.kind === "match") {
                    preflight = refreshed.preflight
                    snapshotID = refreshed.snapshotID
                    continue foregroundFlow
                  }
                  const text =
                    refreshed.kind === "mismatch"
                      ? `Foreground action ${index + 1} stopped: ${refreshed.message}`
                      : `Foreground action ${index + 1} failed: ${refreshed.message}`
                  lines.push(`✗ action ${index + 1} failed: ${maskedSummary} — ${text}`)
                  record.error = text
                  await this.safeAudit({
                    ...this.auditBase(record, preflight),
                    type: "foreground",
                    summary: maskedSummary,
                    outcome: "error",
                    errorCode: refreshed.kind === "error" ? refreshed.code : "target_changed",
                  })
                  stop = { kind: "error", reason: "foreground action failed", text }
                  markNotRun(index + 1, "previous action failed")
                  break actionLoop
                }
                const text = `Foreground action ${index + 1} failed: ${fgFailure.message}`
                lines.push(`✗ action ${index + 1} failed: ${maskedSummary} — ${text}`)
                record.error = text
                await this.safeAudit({
                  ...this.auditBase(record, preflight),
                  type: "foreground",
                  summary: maskedSummary,
                  outcome: "error",
                  errorCode: fgFailure.code,
                })
                stop = { kind: "error", reason: "foreground action failed", text }
                markNotRun(index + 1, "previous action failed")
                break actionLoop
              }
            }
            if (!actResult) break actionLoop
          } else {
            const isUnavailable = failure.code === "helper_unavailable"
            const text = isUnavailable
              ? `Helper is unavailable: ${failure.message}`
              : `Action ${index + 1} failed: ${failure.message}`
            lines.push(`✗ action ${index + 1} failed: ${maskedSummary} — ${text}`)
            record.error = text
            await this.safeAudit({
              ...this.auditBase(record, preflight),
              type: action.type,
              summary: maskedSummary,
              outcome: "error",
              errorCode: failure.code,
              ...(this.actionTextChars(action) !== undefined ? { chars: this.actionTextChars(action) } : {}),
            })
            this.addActivity(record, {
              kind: "act",
              summary: `Action ${index + 1} failed: ${text}`,
              appName: app.name,
              status: "error",
            })
            stop = {
              kind: "error",
              reason: "previous action failed",
              text,
              skipCapture: isUnavailable,
            }
            markNotRun(index + 1, "previous action failed")
            break actionLoop
          }
        }

        if (actResult) {
          if (actResult.cursor) {
            record.cursor = actResult.cursor
          }
          const unverified = actResult.unverified === true
          const suffix = foregroundUsed ? " (foreground)" : ""
          const line = unverified
            ? `⚠ ${visibleSummary}${suffix} — unverified; observe before retrying.`
            : `✓ ${visibleSummary}${suffix}`
          lines.push(line)
          record.error = undefined
          await this.safeAudit({
            ...this.auditBase(record, preflight),
            type: action.type,
            summary: maskedSummary,
            decision: verdict.level === "confirm" ? "allow-once" : foregroundUsed ? "foreground" : "allowed",
            outcome: unverified ? "unverified" : "ok",
            ...(this.actionTextChars(action) !== undefined ? { chars: this.actionTextChars(action) } : {}),
          })
          this.addActivity(record, {
            kind: "act",
            summary: maskedSummary,
            appName: app.name,
            status: unverified ? "unverified" : "ok",
          })
          executed = true
          record.phase = "acting"
          this.emitState(sessionID)
          if (unverified) {
            stop = {
              kind: "unverified",
              reason: "unverified action",
              text: "The last action could not be confirmed. Observe before retrying.",
            }
            markNotRun(index + 1, "previous action was unverified")
            break actionLoop
          }
        }
      }
    }

    if (!stop && record.human) {
      stop = {
        kind: "taken-over",
        reason: "user took over",
        text: "The user has taken over. Stop and wait for their instruction.",
        skipCapture: true,
      }
    }

    // Final capture and outcome assembly.
    const finalSettings = this.deps.settings.get()
    const captureAllowed =
      captureMode !== "none" &&
      !stop?.skipCapture &&
      !record.human &&
      !record.paused &&
      finalSettings.enabled &&
      !signal?.aborted &&
      !batchController.signal.aborted &&
      record.target?.app.bundleId === app.bundleId

    let captureOutcome: ToolOutcome | undefined
    let captureNote: string | undefined
    if (captureAllowed) {
      record.phase = "observing"
      try {
        const outcome = await this.performObserve(
          record,
          { tree: "compact", screenshot: true },
          { kind: "capture", app },
        )
        if (outcome.observation) {
          captureOutcome = outcome
        } else {
          captureNote = outcome.text
        }
      } catch (error) {
        captureNote =
          error instanceof EngineError
            ? `Helper is unavailable: ${error.message}`
            : error instanceof Error
              ? error.message
              : String(error)
      }
      if (!captureOutcome) {
        this.invalidateSnapshot(record)
        record.error = captureNote
      }
    }

    if (stop && stop.kind !== "handoff-done" && stop.kind !== "completed") {
      record.error = stop.kind === "error" || stop.kind === "foreground-disabled" ? stop.text : record.error
    }
    if (!stop) {
      stop = { kind: "completed", reason: "completed", text: `Completed ${actions.length} action(s).` }
    }

    const header =
      stop.kind === "completed"
        ? `Completed ${actions.length} action(s) in ${app.name}.`
        : stop.kind === "handoff-done"
          ? `Paused for handoff in ${app.name}.`
          : `Stopped: ${stop.text}`
    const parts: string[] = [header]
    if (lines.length > 0) parts.push(lines.join("\n"))
    if (stop.kind === "handoff-done") parts.push("Review the fresh observation before continuing.")
    if (captureOutcome) {
      parts.push(captureOutcome.text)
    } else if (captureNote) {
      parts.push(`Note: ${captureNote} Call observe or open again before continuing.`)
    }
    const text = parts.join("\n\n")

    if (record.batchAbort === batchController) record.batchAbort = undefined
    if (record.human) {
      record.phase = "human"
    } else if (record.paused) {
      record.phase = "paused"
    } else if ((stop.kind === "error" || stop.kind === "foreground-disabled") && !captureOutcome) {
      record.phase = "error"
    } else {
      record.phase = "idle"
    }
    if (stop.kind === "disabled") record.phase = "idle"
    this.emitState(sessionID)

    return {
      text,
      images: captureOutcome?.images ?? [],
      ...(captureOutcome?.observation ? { observation: captureOutcome.observation } : {}),
    }
  }

  private combineSignals(external: AbortSignal, internal: AbortSignal): AbortSignal {
    const combined = new AbortController()
    const abort = () => {
      if (!combined.signal.aborted) combined.abort()
    }
    if (external.aborted || internal.aborted) {
      abort()
      return combined.signal
    }
    external.addEventListener("abort", abort, { once: true })
    internal.addEventListener("abort", abort, { once: true })
    return combined.signal
  }

  private gateFailureStop(gate: Exclude<GateResult, { allowed: true }>): StopState {
    switch (gate.reason) {
      case "paused":
      case "taken-over":
      case "disabled":
      case "aborted":
        return { ...this.approvalCancelStop(gate.reason), skipCapture: true, text: gate.text }
      case "timeout":
        return { ...this.approvalCancelStop("timeout"), skipCapture: true, text: gate.text }
      case "app-policy":
      case "session-denied":
      case "denied":
        return {
          kind: "denied",
          reason: "app access denied",
          text: gate.text,
          skipCapture: true,
        }
    }
  }

  private handoffCancelStop(record: SessionRecord, outcome: string, enabled: boolean): StopState {
    if (!enabled) {
      return {
        kind: "disabled",
        reason: "computer use disabled",
        text: "Computer use was disabled during the handoff.",
        skipCapture: true,
      }
    }
    if (record.human || outcome === "taken-over") {
      return {
        kind: "taken-over",
        reason: "user took over",
        text: "The user has taken over. Stop and wait for their instruction.",
        skipCapture: true,
      }
    }
    if (record.paused || outcome === "paused") {
      return {
        kind: "paused",
        reason: "paused by user",
        text: "Computer use was paused during the handoff. Wait for it to be resumed, then observe again.",
        skipCapture: true,
      }
    }
    switch (outcome) {
      case "cancelled":
        return {
          kind: "handoff-cancelled",
          reason: "handoff cancelled by user",
          text: "The handoff was cancelled by the user. Stop and wait for their instruction.",
        }
      case "timeout":
        return {
          kind: "handoff-timeout",
          reason: "handoff timed out",
          text: "No handoff response was received; open OpenCode Desktop to continue.",
          skipCapture: true,
        }
      default:
        return {
          kind: "handoff-aborted",
          reason: "stopped by user",
          text: "The request was stopped during the handoff.",
          skipCapture: true,
        }
    }
  }

  // MARK: - Frame and permissions

  async frame(sessionID: string, maxWidth?: number): Promise<FrameResult> {
    const record = this.records.get(sessionID)
    if (!record?.target?.helperTarget) {
      return { error: "No target yet. Ask the agent to open or observe an app." }
    }
    const target = this.sessionTarget(record)
    const settings = this.deps.settings.get()
    if (!settings.enabled) {
      return {
        error: "Computer use is disabled in Settings.",
        ...(target ? { target } : {}),
      }
    }
    const decision = resolveAppAccess({
      bundleId: record.target.app.bundleId,
      settings,
      grant: this.grants.get(sessionID, record.target.app.bundleId),
    })
    if (decision.kind !== "allow") {
      return {
        error: `Access to ${record.target.app.name} (${record.target.app.bundleId}) is not allowed.`,
        ...(target ? { target } : {}),
      }
    }
    try {
      const params: Record<string, unknown> = { lease: sessionID }
      if (maxWidth !== undefined) params.maxWidth = maxWidth
      const frame = await this.deps.helper.request<HelperFrame>("frame", params)
      if (frame.cursor) record.cursor = frame.cursor
      return {
        jpeg: frame.jpegBase64,
        width: frame.width,
        height: frame.height,
        logicalWidth: frame.logicalWidth,
        logicalHeight: frame.logicalHeight,
        ...(frame.cursor ? { cursor: { ...frame.cursor } } : record.cursor ? { cursor: { ...record.cursor } } : {}),
        ...(target ? { target } : {}),
      }
    } catch (error) {
      this.noteHelperError(error)
      return {
        error: error instanceof Error ? error.message : String(error),
        ...(target ? { target } : {}),
      }
    }
  }

  private async refreshHelperStatus(): Promise<HelperStatus> {
    try {
      const ping = await this.deps.helper.request<HelperPing>("ping")
      this.helperStatus = {
        ready: true,
        version: ping.version,
        build: ping.build,
        permissions: { ...ping.permissions },
      }
    } catch (error) {
      this.helperStatus = {
        ...this.helperStatus,
        ready: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
    for (const sessionID of this.records.keys()) this.emitState(sessionID)
    return { ...this.helperStatus, permissions: { ...this.helperStatus.permissions } }
  }

  async refreshHelper(): Promise<HelperStatus> {
    return this.refreshHelperStatus()
  }

  private async updatePermissionsFromHelper(method: string, params?: Record<string, unknown>): Promise<HelperPermissions> {
    const permissions = await this.deps.helper.request<HelperPermissions>(method, params)
    this.helperStatus = {
      ...this.helperStatus,
      permissions: { ...permissions },
    }
    for (const sessionID of this.records.keys()) this.emitState(sessionID)
    return { ...permissions }
  }

  async permissionsStatus(): Promise<HelperPermissions> {
    return this.updatePermissionsFromHelper("permissions.status")
  }

  async requestPermissions(): Promise<HelperPermissions> {
    return this.updatePermissionsFromHelper("permissions.request")
  }

  async openPermissionSettings(which: "accessibility" | "screenRecording"): Promise<void> {
    await this.deps.helper.request("permissions.openSettings", { which })
  }

  // MARK: - Replies and controls

  private async flushMicrotasks(): Promise<void> {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  }

  async approvalReply(sessionID: string, approvalID: string, decision: ApprovalDecision): Promise<SessionState> {
    this.ensureRecord(sessionID)
    const pending = this.approvals.pending(sessionID)
    if (!pending || pending.id !== approvalID) return this.state(sessionID)
    let effective = decision
    if (pending.decisions && pending.decisions.length > 0 && !pending.decisions.includes(effective)) {
      // Restricted apps never offer allow-always; downgrade it to a session allow instead of
      // letting an unsupported decision resolve an action/foreground confirmation.
      if (effective === "allow-always" && pending.decisions.includes("allow-session")) {
        effective = "allow-session"
      } else {
        return this.state(sessionID)
      }
    }
    const resolved = this.approvals.resolve(approvalID, effective)
    if (!resolved) return this.state(sessionID)
    await this.flushMicrotasks()
    return this.state(sessionID)
  }

  async handoffReply(sessionID: string, handoffID: string, outcome: "done" | "cancelled"): Promise<SessionState> {
    this.ensureRecord(sessionID)
    const pending = this.handoffs.pending(sessionID)
    if (!pending || pending.id !== handoffID) return this.state(sessionID)
    const resolved = this.handoffs.resolve(handoffID, outcome)
    if (!resolved) return this.state(sessionID)
    await this.flushMicrotasks()
    return this.state(sessionID)
  }

  async setPaused(sessionID: string, paused: boolean): Promise<SessionState> {
    const record = this.ensureRecord(sessionID)
    if (paused) {
      record.paused = true
      this.approvals.cancelSession(sessionID, "paused")
      this.handoffs.cancelSession(sessionID, "paused")
      record.pendingApprovalId = undefined
      record.pendingHandoffId = undefined
      this.invalidateSnapshot(record)
      record.phase = record.human ? "human" : "paused"
      this.addActivity(record, {
        kind: "control",
        summary: "Paused computer use",
        appName: record.target?.app.name ?? "",
        status: "paused",
      })
      this.emitActivity(sessionID, false, "Paused")
    } else {
      record.paused = false
      this.invalidateSnapshot(record)
      record.error = undefined
      record.phase = record.human ? "human" : "idle"
      this.addActivity(record, {
        kind: "control",
        summary: "Resumed computer use",
        appName: record.target?.app.name ?? "",
        status: "info",
      })
      this.emitActivity(sessionID, false, "Resumed")
    }
    this.emitState(sessionID)
    return this.state(sessionID)
  }

  async takeOver(sessionID: string): Promise<SessionState> {
    const record = this.ensureRecord(sessionID)
    record.human = true
    record.phase = "human"
    record.pendingApprovalId = undefined
    record.pendingHandoffId = undefined
    this.approvals.cancelSession(sessionID, "taken-over")
    this.handoffs.cancelSession(sessionID, "taken-over")
    record.batchAbort?.abort()
    this.invalidateSnapshot(record)
    this.addActivity(record, {
      kind: "control",
      summary: "User took over control",
      appName: record.target?.app.name ?? "",
      status: "info",
    })
    this.emitActivity(sessionID, false, "User took over")
    this.emitState(sessionID)
    return this.state(sessionID)
  }

  async releaseControl(sessionID: string): Promise<SessionState> {
    const record = this.ensureRecord(sessionID)
    record.human = false
    this.invalidateSnapshot(record)
    record.phase = record.paused ? "paused" : "idle"
    this.addActivity(record, {
      kind: "control",
      summary: "Returned control to the agent",
      appName: record.target?.app.name ?? "",
      status: "info",
    })
    this.emitActivity(sessionID, false, "Control returned to agent")
    this.emitState(sessionID)
    return this.state(sessionID)
  }

  async focusTarget(sessionID: string): Promise<SessionState> {
    const record = this.ensureRecord(sessionID)
    if (!record.target) {
      throw new EngineError("no_target", "No target app to bring to the front.")
    }
    try {
      await this.deps.helper.request("app.activate", { lease: sessionID })
      record.error = undefined
    } catch (error) {
      this.noteHelperError(error)
      record.error = error instanceof Error ? error.message : String(error)
    }
    this.emitState(sessionID)
    return this.state(sessionID)
  }

  // MARK: - Lifecycle hooks

  async onSessionDeleted(sessionID: string): Promise<void> {
    const record = this.records.get(sessionID)
    this.approvals.cancelSession(sessionID, "aborted")
    this.handoffs.cancelSession(sessionID, "aborted")
    record?.batchAbort?.abort()
    if (record?.leaseEstablished) {
      try {
        await this.deps.helper.request("release", { lease: sessionID })
      } catch (error) {
        this.noteHelperError(error)
      }
    }
    this.grants.clearSession(sessionID)
    this.records.delete(sessionID)
    this.emitState(sessionID)
  }

  async onAppPolicyChanged(bundleId: string): Promise<void> {
    this.grants.revokeApp(bundleId)
    for (const sessionID of [...this.records.keys()]) this.emitState(sessionID)
  }

  async onSettingsChanged(): Promise<void> {
    const settings = this.deps.settings.get()
    if (!settings.enabled) {
      this.approvals.cancelAll("disabled")
      this.handoffs.cancelAll("aborted")
    }
    if (settings.showOverlay !== this.lastShowOverlay) {
      this.lastShowOverlay = settings.showOverlay
      for (const record of [...this.records.values()]) {
        if (!record.target) continue
        try {
          await this.deps.helper.request("overlay.configure", {
            lease: record.id,
            enabled: settings.showOverlay,
          })
        } catch (error) {
          this.noteHelperError(error)
        }
      }
    }
    for (const sessionID of [...this.records.keys()]) this.emitState(sessionID)
  }

  async dispose(): Promise<void> {
    this.approvals.cancelAll("aborted")
    this.handoffs.cancelAll("aborted")
    this.approvals.setOnChange(undefined)
    this.handoffs.setOnChange(undefined)
    for (const record of [...this.records.values()]) {
      record.batchAbort?.abort()
      if (record.leaseEstablished) {
        try {
          await this.deps.helper.request("release", { lease: record.id })
        } catch (error) {
          this.noteHelperError(error)
        }
      }
      this.grants.clearSession(record.id)
    }
    this.records.clear()
  }
}
