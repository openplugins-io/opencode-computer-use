import type { AppPolicy } from "./settings"

export const RESTRICTED_BUNDLE_IDS: ReadonlySet<string> = new Set([
  "com.apple.systempreferences",
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "com.apple.Passwords",
  "com.apple.keychainaccess",
  "com.apple.installer",
  "com.apple.ScriptEditor2",
  "com.apple.Automator",
])

export const HANDOFF_BUNDLE_IDS: ReadonlySet<string> = new Set([
  "com.apple.SecurityAgent",
  "com.apple.loginwindow",
  "com.apple.UserNotificationCenter",
  "com.apple.CoreServicesUIAgent",
  "com.apple.authorizationhost",
])

export function isRestrictedApp(bundleId: string): boolean {
  return RESTRICTED_BUNDLE_IDS.has(bundleId)
}

export function coerceAppPolicy(bundleId: string, policy: AppPolicy): AppPolicy {
  return isRestrictedApp(bundleId) && policy === "allow" ? "ask" : policy
}
