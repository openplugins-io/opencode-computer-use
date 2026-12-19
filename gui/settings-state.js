// Pure helpers for Settings -> Computer Use.

const { text: copyText } = require("./copy")

const RESTRICTED_BUNDLE_IDS = Object.freeze([
  "com.apple.systempreferences",
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "com.apple.Passwords",
  "com.apple.keychainaccess",
  "com.apple.installer",
  "com.apple.ScriptEditor2",
  "com.apple.Automator",
])

const RESTRICTED_SET = new Set(RESTRICTED_BUNDLE_IDS)

const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  enabled: true,
  defaultAppPolicy: "ask",
  apps: {},
  allowForeground: false,
  confirmRisky: true,
  confirmAllActions: false,
  showOverlay: true,
  approvalTimeoutSeconds: 180,
  audit: { enabled: true },
})

const SETTING_KEYS = [
  "enabled",
  "allowForeground",
  "confirmRisky",
  "confirmAllActions",
  "showOverlay",
  "approvalTimeoutSeconds",
]

function isRestrictedBundle(bundleId) {
  return typeof bundleId === "string" && RESTRICTED_SET.has(bundleId)
}

function normalizeSettings(raw) {
  const base = {
    ...DEFAULT_SETTINGS,
    apps: {},
    audit: { ...DEFAULT_SETTINGS.audit },
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base
  const apps =
    raw.apps && typeof raw.apps === "object" && !Array.isArray(raw.apps) ? { ...raw.apps } : {}
  const auditEnabled =
    raw.audit &&
    typeof raw.audit === "object" &&
    typeof raw.audit.enabled === "boolean"
      ? raw.audit.enabled
      : base.audit.enabled
  return {
    ...base,
    ...raw,
    apps,
    audit: { enabled: auditEnabled },
  }
}

/** @param {any} restrictedOrBundle */
function policyOptions(restrictedOrBundle) {
  const restricted =
    typeof restrictedOrBundle === "boolean"
      ? restrictedOrBundle
      : isRestrictedBundle(restrictedOrBundle)
  if (restricted) {
    return [
      { value: "ask", label: "Ask" },
      { value: "deny", label: "Deny" },
    ]
  }
  return [
    { value: "ask", label: "Ask" },
    { value: "allow", label: "Allow" },
    { value: "deny", label: "Deny" },
  ]
}

/** @param {any} policy */
function policyLabel(policy) {
  if (policy === "allow") return "Allow"
  if (policy === "deny") return "Deny"
  return "Ask"
}

/** @param {any} bundleId */
function restrictedNote(bundleId) {
  return isRestrictedBundle(bundleId) ? copyText.restrictedNote : ""
}

/**
 * Merge running apps and saved policies into sorted, de-duplicated rows.
 * @param {any} running
 * @param {any} policies
 * @param {any} [restrictedIds]
 */
function appRows(running, policies, restrictedIds) {
  let restrictedSet = RESTRICTED_SET
  if (restrictedIds instanceof Set) restrictedSet = restrictedIds
  else if (Array.isArray(restrictedIds)) restrictedSet = new Set(restrictedIds)

  const savedPolicies =
    policies && typeof policies === "object" && !Array.isArray(policies) ? policies : {}
  const map = new Map()

  for (const app of Array.isArray(running) ? running : []) {
    if (!app || typeof app.bundleId !== "string" || !app.bundleId) continue
    const bundleId = app.bundleId
    const saved = savedPolicies[bundleId]
    const restricted = restrictedSet.has(bundleId)
    const rawPolicy = saved && typeof saved.policy === "string" ? saved.policy : "ask"
    const policy = restricted && rawPolicy === "allow" ? "ask" : rawPolicy
    map.set(bundleId, {
      bundleId,
      name: (saved && saved.name) || app.name || bundleId,
      policy,
      running: true,
      pid: typeof app.pid === "number" ? app.pid : undefined,
      active: app.active === true,
      hidden: app.hidden === true,
      restricted,
      restrictedNote: restricted ? copyText.restrictedNote : "",
      saved: !!saved,
    })
  }

  for (const [bundleId, entry] of Object.entries(savedPolicies)) {
    if (!bundleId || !entry || typeof entry !== "object") continue
    if (map.has(bundleId)) continue
    const restricted = restrictedSet.has(bundleId)
    const rawPolicy = typeof entry.policy === "string" ? entry.policy : "ask"
    const policy = restricted && rawPolicy === "allow" ? "ask" : rawPolicy
    map.set(bundleId, {
      bundleId,
      name: typeof entry.name === "string" && entry.name ? entry.name : bundleId,
      policy,
      running: false,
      restricted,
      restrictedNote: restricted ? copyText.restrictedNote : "",
      saved: true,
    })
  }

  const rows = Array.from(map.values())
  rows.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1
    return String(a.name || a.bundleId).localeCompare(String(b.name || b.bundleId))
  })
  return rows
}

/** @param {any} patch */
function settingsDirty(patch) {
  if (!patch || typeof patch !== "object") return false
  for (const key of SETTING_KEYS) {
    if (patch[key] !== undefined) return true
  }
  return !!(patch.audit && typeof patch.audit === "object" && patch.audit.enabled !== undefined)
}

/**
 * @param {any} helper
 * @returns {Array<{id:string,title:string,status:string,ok:boolean,detail:string,which?:string,actions:Array<any>}>}
 */
function permissionsChecklist(helper) {
  if (!helper || typeof helper !== "object" || helper.ready !== true) {
    const error = helper && typeof helper.error === "string" ? helper.error : ""
    return [
      {
        id: "helper",
        title: "OpenCode Computer Use helper",
        status: error ? "error" : "missing",
        ok: false,
        detail:
          error ||
          "The helper is not built or running yet. It builds and launches on first use; Recheck to try again.",
        actions: [{ id: "refresh", label: "Recheck", rpc: "refresh" }],
      },
    ]
  }
  const permissions =
    helper.permissions && typeof helper.permissions === "object" ? helper.permissions : {}
  function permissionItem(id, title, granted, which) {
    return {
      id,
      title,
      status: granted ? "granted" : "missing",
      ok: granted === true,
      which,
      detail: granted
        ? "Granted"
        : which === "accessibility"
          ? "Allow OpenCode Computer Use in System Settings > Privacy & Security > Accessibility."
          : "Allow OpenCode Computer Use in System Settings > Privacy & Security > Screen & System Audio Recording.",
      actions: granted
        ? []
        : [
            { id: "request", label: "Request", rpc: "requestPermissions" },
            {
              id: "openSettings",
              label: "Open System Settings",
              rpc: "openPermissionSettings",
              which,
            },
          ],
    }
  }
  return [
    permissionItem(
      "accessibility",
      "Accessibility",
      permissions.accessibility === true,
      "accessibility",
    ),
    permissionItem(
      "screenRecording",
      "Screen Recording",
      permissions.screenRecording === true,
      "screenRecording",
    ),
  ]
}

/** @param {any} path */
function validatePickerPath(path) {
  if (typeof path !== "string") throw new Error("Choose an app bundle (.app).")
  const trimmed = path.trim().replace(/\/+$/, "")
  if (!trimmed) throw new Error("Choose an app bundle (.app).")
  if (!/\.app$/i.test(trimmed)) {
    throw new Error("Choose an app bundle ending in .app.")
  }
  return trimmed
}

/** @param {any} bytes */
function formatBytes(bytes) {
  const value = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

module.exports = {
  RESTRICTED_BUNDLE_IDS,
  DEFAULT_SETTINGS,
  isRestrictedBundle,
  normalizeSettings,
  policyOptions,
  policyLabel,
  restrictedNote,
  appRows,
  settingsDirty,
  permissionsChecklist,
  validatePickerPath,
  formatBytes,
}
