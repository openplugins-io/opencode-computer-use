import {
  HANDOFF_BUNDLE_IDS,
  RESTRICTED_BUNDLE_IDS,
  coerceAppPolicy,
  isRestrictedApp,
} from "./restricted"
import type { ComputerSettings } from "./settings"

export { HANDOFF_BUNDLE_IDS, RESTRICTED_BUNDLE_IDS, coerceAppPolicy, isRestrictedApp }

export type SessionGrant = "allow" | "deny"

export type PolicyDecision =
  | { kind: "allow" }
  | { kind: "deny"; reason: "app-policy" | "session-denied" }
  | { kind: "ask"; restricted: boolean; canAlwaysAllow: boolean }

export function resolveAppAccess(input: {
  bundleId: string
  settings: ComputerSettings
  grant?: SessionGrant
}): PolicyDecision {
  const { bundleId, settings, grant } = input
  const restricted = isRestrictedApp(bundleId)
  const saved = settings.apps[bundleId]?.policy ?? "ask"

  if (saved === "deny") return { kind: "deny", reason: "app-policy" }
  if (saved === "allow" && !restricted) return { kind: "allow" }
  if (grant === "allow") return { kind: "allow" }
  if (grant === "deny") return { kind: "deny", reason: "session-denied" }
  return { kind: "ask", restricted, canAlwaysAllow: !restricted }
}

export class SessionGrants {
  private readonly grants = new Map<string, Map<string, SessionGrant>>()

  get(sessionID: string, bundleId: string): SessionGrant | undefined {
    return this.grants.get(sessionID)?.get(bundleId)
  }

  set(sessionID: string, bundleId: string, grant: SessionGrant): void {
    let session = this.grants.get(sessionID)
    if (!session) {
      session = new Map()
      this.grants.set(sessionID, session)
    }
    session.set(bundleId, grant)
  }

  revokeApp(bundleId: string): void {
    for (const [sessionID, session] of this.grants) {
      session.delete(bundleId)
      if (session.size === 0) this.grants.delete(sessionID)
    }
  }

  clearSession(sessionID: string): void {
    this.grants.delete(sessionID)
  }
}
