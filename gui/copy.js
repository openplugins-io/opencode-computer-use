// Shared labels and copy for the Computer pane and settings page.

const labels = Object.freeze({
  allowSession: "Allow this session",
  allowAlways: "Always allow",
  allowOnce: "Allow once",
  deny: "Deny",
  doneResume: "Done — resume",
  cancel: "Cancel",
  takeOver: "Take over",
  pause: "Pause",
  resume: "Resume",
  returnControl: "Return control to agent",
  openSettings: "Settings",
  openSettingsPage: "Open settings",
  openSystemSettings: "Open System Settings",
  requestAccess: "Request Access",
  recheck: "Recheck",
  addApp: "Add app…",
  remove: "Remove",
  refresh: "Refresh",
})

function bringToFront(appName) {
  return `Bring ${appName || "App"} to front`
}

const text = Object.freeze({
  permissionsBelongTo: "Permissions belong to OpenCode Computer Use.",
  permissionsHelperNote:
    "Permissions belong to OpenCode Computer Use (the helper app). After granting them in System Settings, restart the helper if needed and press Recheck.",
  permissionRequestNote:
    "If macOS did not show a prompt, open System Settings, grant access to OpenCode Computer Use, then Recheck.",
  appPolicyDefault:
    "Every new app asks before use. Session grants are not saved here and clear when the session ends or its policy changes.",
  auditRedaction: "Typed text and secure values are redacted; screenshots are never logged.",
  restrictedNote: "Always asks per action",
})

module.exports = { labels, bringToFront, text }
