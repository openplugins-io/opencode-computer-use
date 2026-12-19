import { stat } from "node:fs/promises"
import type { ApprovalDecision } from "./approval"
import { resolveAppBundle } from "./apps"
import type { AuditLog } from "./audit"
import type { ComputerEngine, HelperStatus } from "./engine"
import type { HelperApp, HelperPermissions } from "./helper-protocol"
import type { AppPolicy, SettingsPatch } from "./settings"
import type { SettingsStore } from "./settings"

type OptionalSessionInput = { sessionID?: string }
type StateInput = { sessionID: string }
type FrameInput = { sessionID: string; maxWidth?: number }
type ResolveAppInput = OptionalSessionInput & { path: string }
type ApprovalReplyInput = {
  sessionID: string
  approvalID: string
  decision: ApprovalDecision
}
type HandoffReplyInput = {
  sessionID: string
  handoffID: string
  outcome: "done" | "cancelled"
}
type SetPausedInput = { sessionID: string; paused: boolean }
type SetSettingsInput = OptionalSessionInput & {
  enabled?: boolean
  allowForeground?: boolean
  confirmRisky?: boolean
  confirmAllActions?: boolean
  showOverlay?: boolean
  approvalTimeoutSeconds?: number
  audit?: { enabled?: boolean }
}
type SetAppPolicyInput = OptionalSessionInput & {
  bundleId: string
  name: string
  policy: AppPolicy
}
type RemoveAppPolicyInput = OptionalSessionInput & { bundleId: string }
type OpenPermissionSettingsInput = OptionalSessionInput & {
  which: "accessibility" | "screenRecording"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validateSettingsPatch(input: unknown): SettingsPatch {
  if (!isRecord(input)) throw new Error("setSettings input must be an object.")
  const allowed = [
    "sessionID",
    "enabled",
    "allowForeground",
    "confirmRisky",
    "confirmAllActions",
    "showOverlay",
    "approvalTimeoutSeconds",
    "audit",
  ]
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new Error(`setSettings input has unknown property "${key}".`)
    }
  }
  const patch: SettingsPatch = {}
  for (const field of [
    "enabled",
    "allowForeground",
    "confirmRisky",
    "confirmAllActions",
    "showOverlay",
  ] as const) {
    if (input[field] === undefined) continue
    if (typeof input[field] !== "boolean") {
      throw new Error(`${field} must be a boolean.`)
    }
    patch[field] = input[field]
  }
  if (input.approvalTimeoutSeconds !== undefined) {
    if (
      typeof input.approvalTimeoutSeconds !== "number" ||
      !Number.isFinite(input.approvalTimeoutSeconds)
    ) {
      throw new Error("approvalTimeoutSeconds must be a finite number.")
    }
    patch.approvalTimeoutSeconds = input.approvalTimeoutSeconds
  }
  if (input.audit !== undefined) {
    if (!isRecord(input.audit)) throw new Error("audit must be an object.")
    for (const key of Object.keys(input.audit)) {
      if (key !== "enabled") {
        throw new Error(`audit has unknown property "${key}".`)
      }
    }
    if (input.audit.enabled !== undefined) {
      if (typeof input.audit.enabled !== "boolean") {
        throw new Error("audit.enabled must be a boolean.")
      }
      patch.audit = { enabled: input.audit.enabled }
    } else {
      patch.audit = {}
    }
  }
  return patch
}

async function auditSize(path: string): Promise<number> {
  try {
    const info = await stat(path)
    return info.isFile() ? info.size : 0
  } catch {
    return 0
  }
}

export function createRpcHandlers(
  engine: ComputerEngine,
  settings: SettingsStore,
  audit: AuditLog,
) {
  const runningApps = async (): Promise<HelperApp[]> => {
    const source = engine as ComputerEngine & { runningApps?: () => Promise<HelperApp[]> }
    if (typeof source.runningApps !== "function") return []
    return source.runningApps()
  }

  return {
    state: async (input: StateInput) => engine.state(input.sessionID),
    frame: async (input: FrameInput) => engine.frame(input.sessionID, input.maxWidth),
    apps: async (_input: OptionalSessionInput) => ({
      running: await runningApps(),
      policies: settings.get().apps,
    }),
    settings: async (_input: OptionalSessionInput) => {
      const current = settings.get()
      return {
        settings: current,
        ...(settings.loadError ? { loadError: settings.loadError } : {}),
        audit: {
          path: audit.file,
          sizeBytes: await auditSize(audit.file),
          enabled: current.audit.enabled,
        },
      }
    },
    resolveApp: async (input: ResolveAppInput) => resolveAppBundle(input.path),
    approvalReply: async (input: ApprovalReplyInput) =>
      engine.approvalReply(input.sessionID, input.approvalID, input.decision),
    handoffReply: async (input: HandoffReplyInput) =>
      engine.handoffReply(input.sessionID, input.handoffID, input.outcome),
    setPaused: async (input: SetPausedInput) =>
      engine.setPaused(input.sessionID, input.paused),
    takeOver: async (input: StateInput) => engine.takeOver(input.sessionID),
    releaseControl: async (input: StateInput) => engine.releaseControl(input.sessionID),
    focusTarget: async (input: StateInput) => engine.focusTarget(input.sessionID),
    setSettings: async (input: SetSettingsInput) => {
      const patch = validateSettingsPatch(input)
      const next = await settings.update(patch)
      await engine.onSettingsChanged()
      return { settings: next }
    },
    setAppPolicy: async (input: SetAppPolicyInput) => {
      if (typeof input.bundleId !== "string" || !input.bundleId.trim()) {
        throw new Error("bundleId must be a non-empty string.")
      }
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("name must be a non-empty string.")
      }
      if (input.policy !== "ask" && input.policy !== "allow" && input.policy !== "deny") {
        throw new Error("policy must be ask, allow, or deny.")
      }
      const next = await settings.setAppPolicy(input.bundleId, input.name, input.policy)
      await engine.onAppPolicyChanged(input.bundleId)
      return { settings: next }
    },
    removeAppPolicy: async (input: RemoveAppPolicyInput) => {
      if (typeof input.bundleId !== "string" || !input.bundleId.trim()) {
        throw new Error("bundleId must be a non-empty string.")
      }
      const next = await settings.removeAppPolicy(input.bundleId)
      await engine.onAppPolicyChanged(input.bundleId)
      return { settings: next }
    },
    permissionsStatus: async (_input: OptionalSessionInput): Promise<HelperPermissions> =>
      engine.permissionsStatus(),
    requestPermissions: async (_input: OptionalSessionInput): Promise<HelperPermissions> =>
      engine.requestPermissions(),
    openPermissionSettings: async (input: OpenPermissionSettingsInput) => {
      if (input.which !== "accessibility" && input.which !== "screenRecording") {
        throw new Error("which must be accessibility or screenRecording.")
      }
      await engine.openPermissionSettings(input.which)
      return { ok: true }
    },
    refresh: async (_input: OptionalSessionInput): Promise<HelperStatus> =>
      engine.refreshHelper(),
  }
}
