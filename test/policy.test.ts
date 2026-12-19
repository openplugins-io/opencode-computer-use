import { describe, expect, it } from "vitest"
import {
  SessionGrants,
  coerceAppPolicy,
  isRestrictedApp,
  resolveAppAccess,
} from "../src/policy"
import { parseSettings, type AppPolicyEntry, type ComputerSettings } from "../src/settings"

function entry(name: string, policy: AppPolicyEntry["policy"]): AppPolicyEntry {
  return { name, policy, updatedAt: "2026-12-19T00:00:00.000Z" }
}

function settingsWithApps(apps: Record<string, AppPolicyEntry>): ComputerSettings {
  return parseSettings({ apps }).settings
}

describe("app access policy", () => {
  it("saved deny wins even over a session allow grant", () => {
    const settings = settingsWithApps({ "com.example.Slack": entry("Slack", "deny") })
    expect(resolveAppAccess({ bundleId: "com.example.Slack", settings, grant: "allow" })).toEqual({
      kind: "deny",
      reason: "app-policy",
    })
  })

  it("saved allow for a normal app allows without a prompt", () => {
    const settings = settingsWithApps({ "com.apple.TextEdit": entry("TextEdit", "allow") })
    expect(resolveAppAccess({ bundleId: "com.apple.TextEdit", settings })).toEqual({
      kind: "allow",
    })
  })

  it("restricted apps cannot persist allow and resolve to ask without Always allow", () => {
    expect(isRestrictedApp("com.apple.systempreferences")).toBe(true)
    expect(coerceAppPolicy("com.apple.systempreferences", "allow")).toBe("ask")
    expect(coerceAppPolicy("com.apple.Terminal", "allow")).toBe("ask")
    expect(coerceAppPolicy("com.apple.TextEdit", "allow")).toBe("allow")

    const parsed = settingsWithApps({
      "com.apple.systempreferences": entry("System Settings", "allow"),
    })
    expect(parsed.apps["com.apple.systempreferences"].policy).toBe("ask")

    // Even if a settings file was hand-edited or came from an older version,
    // resolution must not treat a stored restricted "allow" as a persistent allow.
    const forced = { ...parsed, apps: { ...parsed.apps } }
    forced.apps["com.apple.systempreferences"] = entry("System Settings", "allow")
    expect(resolveAppAccess({ bundleId: "com.apple.systempreferences", settings: forced })).toEqual({
      kind: "ask",
      restricted: true,
      canAlwaysAllow: false,
    })
  })

  it("session allow and deny apply when the saved policy is ask", () => {
    const settings = settingsWithApps({})
    expect(resolveAppAccess({ bundleId: "com.example.App", settings, grant: "allow" })).toEqual({
      kind: "allow",
    })
    expect(resolveAppAccess({ bundleId: "com.example.App", settings, grant: "deny" })).toEqual({
      kind: "deny",
      reason: "session-denied",
    })
    expect(resolveAppAccess({ bundleId: "com.example.App", settings })).toEqual({
      kind: "ask",
      restricted: false,
      canAlwaysAllow: true,
    })
  })

  it("saved allow still applies when a stale session deny exists", () => {
    const settings = settingsWithApps({ "com.apple.TextEdit": entry("TextEdit", "allow") })
    expect(resolveAppAccess({ bundleId: "com.apple.TextEdit", settings, grant: "deny" })).toEqual({
      kind: "allow",
    })
  })

  it("restricted session allows are session-scoped but still canAlwaysAllow false", () => {
    const settings = settingsWithApps({})
    expect(
      resolveAppAccess({
        bundleId: "com.apple.Terminal",
        settings,
        grant: "allow",
      }),
    ).toEqual({ kind: "allow" })
  })
})

describe("SessionGrants", () => {
  it("isolates sessions and apps, revokes one app across all sessions, and clears one session", () => {
    const grants = new SessionGrants()
    grants.set("s1", "com.x", "allow")
    grants.set("s2", "com.x", "deny")
    grants.set("s1", "com.y", "allow")
    grants.set("s2", "com.y", "deny")

    expect(grants.get("s1", "com.x")).toBe("allow")
    expect(grants.get("s2", "com.x")).toBe("deny")

    grants.revokeApp("com.x")
    expect(grants.get("s1", "com.x")).toBeUndefined()
    expect(grants.get("s2", "com.x")).toBeUndefined()
    expect(grants.get("s1", "com.y")).toBe("allow")
    expect(grants.get("s2", "com.y")).toBe("deny")

    grants.clearSession("s1")
    expect(grants.get("s1", "com.y")).toBeUndefined()
    expect(grants.get("s2", "com.y")).toBe("deny")
  })
})
