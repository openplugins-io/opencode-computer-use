// Pure derived state helpers for the Computer Use GUI pane and settings page.

const { labels } = require("./copy")

const SENSITIVE_HINT = /(password|passcode|secret|api[ _-]?key|access token|credit card|cvv|cvc|ssn|social security)/i
const APPROVAL_DECISIONS = new Set(["allow-session", "allow-always", "allow-once", "deny"])
const FAST_PHASES = new Set(["observing", "acting", "waiting-approval", "handoff"])

/** @param {string} sessionId */
function createPanelState(sessionId) {
  return {
    sessionId: String(sessionId || ""),
    directory: "",
    active: false,
    closed: false,
    started: false,
    state: undefined,
    stateKey: "",
    fetchingState: false,
    frameJpeg: undefined,
    frameImage: undefined,
    frameWidth: undefined,
    frameHeight: undefined,
    logicalWidth: undefined,
    logicalHeight: undefined,
    frameToken: undefined,
    cursor: undefined,
    cursorShown: false,
    cursorAnim: undefined,
    frameError: undefined,
    frameFetching: false,
    frameRequestSeq: 0,
    pollTask: null,
    frameTimer: null,
    pendingFrameImage: undefined,
    pendingFrameTimer: null,
    cursorTimer: null,
    frameRetryAt: 0,
    error: undefined,
    rpcPending: false,
  }
}

function setupMissing(state) {
  if (!state || typeof state !== "object") return true
  if (state.enabled === false) return true
  const helper = state.helper
  if (helper && typeof helper === "object") {
    if (helper.ready === false) return true
    const permissions = helper.permissions
    if (permissions && typeof permissions === "object") {
      if (permissions.accessibility === false || permissions.screenRecording === false) {
        return true
      }
    }
  }
  return false
}

/** @param {any} state */
function needsAttention(state) {
  if (!state || typeof state !== "object") return false
  if (state.pending && typeof state.pending === "object") return true
  if (state.phase === "waiting-approval" || state.phase === "handoff" || state.phase === "error") {
    return true
  }
  return typeof state.error === "string" && state.error.trim().length > 0
}

/** @param {any} state */
function attentionKey(state) {
  if (!needsAttention(state)) return ""
  const phase = typeof state.phase === "string" ? state.phase : ""
  const pending =
    state.pending && typeof state.pending === "object"
      ? `${state.pending.kind || ""}:${state.pending.id || ""}`
      : ""
  const error = typeof state.error === "string" ? state.error.trim() : ""
  return `${phase}|${pending}|${error}`
}

/** @param {any} state */
function phaseLabel(state) {
  if (!state || typeof state !== "object") return "Needs setup"
  const targetName =
    state.target && typeof state.target.name === "string" && state.target.name.trim()
      ? state.target.name.trim()
      : ""
  switch (state.phase) {
    case "waiting-approval":
    case "handoff":
      return "Waiting for you"
    case "paused":
      return "Paused"
    case "human":
      return "You have control"
    case "error":
      return "Error"
    case "observing":
    case "acting":
      return targetName ? `Agent is using ${targetName}` : "Idle"
    case "idle":
    default:
      return setupMissing(state) ? "Needs setup" : "Idle"
  }
}

/** @param {any} state */
function phaseTone(state) {
  if (!state || typeof state !== "object") return "warning"
  switch (state.phase) {
    case "error":
      return "danger"
    case "waiting-approval":
    case "handoff":
      return "warning"
    case "observing":
    case "acting":
    case "human":
      return "accent"
    case "paused":
      return "neutral"
    case "idle":
    default:
      return setupMissing(state) ? "warning" : "neutral"
  }
}

/** @param {any} active @param {any} phase */
function frameIntervalMs(active, phase) {
  if (!active) return 0
  return FAST_PHASES.has(phase) ? 200 : 1000
}

/** @param {any} pending */
function pendingButtons(pending) {
  if (!pending || typeof pending !== "object") return []
  switch (pending.kind) {
    case "app-access": {
      /** @type {Array<{id: string, label: string, variant: string}>} */
      const buttons = [
        { id: "allow-session", label: labels.allowSession, variant: "primary" },
      ]
      if (pending.canAlwaysAllow === true) {
        buttons.push({ id: "allow-always", label: labels.allowAlways, variant: "neutral" })
      }
      buttons.push({ id: "deny", label: labels.deny, variant: "danger" })
      return buttons
    }
    case "action":
    case "foreground":
      return [
        { id: "allow-once", label: labels.allowOnce, variant: "primary" },
        { id: "deny", label: labels.deny, variant: "danger" },
      ]
    case "handoff":
      return [
        { id: "done", label: labels.doneResume, variant: "primary" },
        { id: "cancelled", label: labels.cancel, variant: "neutral" },
      ]
    default:
      return []
  }
}

/** @param {any} buttonId */
function approvalDecision(buttonId) {
  return APPROVAL_DECISIONS.has(buttonId) ? buttonId : undefined
}

/** @param {string} text @param {boolean} sensitive */
function maskSensitiveText(text, sensitive) {
  let result = String(text == null ? "" : text)
  if (!sensitive && !SENSITIVE_HINT.test(result)) return result
  // Mask the typed/set text argument while keeping element ref labels legible.
  result = result.replace(
    /(\b(?:type|set_value)\b(?:\s+into\s+\S+)?(?:\s+"(?:[^"\\]|\\.)*")?)\s+"(?:[^"\\]|\\.)*"/g,
    "$1 (hidden)",
  )
  return result
}

/** @param {any} pending */
function pendingDetail(pending) {
  if (!pending || typeof pending !== "object") return ""
  const risk = pending.risk && typeof pending.risk === "object" ? pending.risk : undefined
  const riskText = risk
    ? `${risk.label || ""}${risk.reason ? `${risk.label ? ": " : ""}${risk.reason}` : ""}`
    : ""
  const combined = [pending.title, pending.summary, pending.detail, riskText]
    .filter((part) => typeof part === "string" && part)
    .join(" ")
  const sensitive =
    (risk && /sensitive/i.test(String(risk.label || ""))) || SENSITIVE_HINT.test(combined)
  const lines = []
  if (typeof pending.summary === "string" && pending.summary) {
    lines.push(maskSensitiveText(pending.summary, sensitive))
  }
  if (riskText) lines.push(maskSensitiveText(riskText, sensitive))
  if (typeof pending.detail === "string" && pending.detail) {
    lines.push(maskSensitiveText(pending.detail, sensitive))
  }
  return lines.join("\n")
}

/** @param {any} state */
function activityItems(state) {
  if (!state || !Array.isArray(state.activity)) return []
  const list = state.activity
    .filter((item) => item && typeof item === "object")
    .slice()
  if (list.length > 1 && list.every((item) => typeof item.id === "number" && Number.isFinite(item.id))) {
    list.sort((a, b) => b.id - a.id)
  }
  return list.slice(0, 12)
}

const ERROR_KEYS = ["message", "detail", "defect", "error", "cause"]

/** @param {unknown} value @param {number} [depth] */
function errorText(value, depth = 0) {
  if (value instanceof Error) return value.message
  if (typeof value === "string") return value
  if (value && typeof value === "object" && depth < 4) {
    const record = /** @type {Record<string, unknown>} */ (value)
    for (const key of ERROR_KEYS) {
      const candidate = record[key]
      if (typeof candidate === "string" && candidate.trim()) return candidate
      if (candidate instanceof Error) return candidate.message
      if (candidate && typeof candidate === "object") {
        const nested = errorText(candidate, depth + 1)
        if (nested && nested !== "[object Object]") return nested
      }
    }
    try {
      const json = JSON.stringify(value)
      if (json && json !== "{}") return json
    } catch {
      // Circular or otherwise unserializable.
    }
  }
  if (value === undefined || value === null || value === "") return "Something went wrong."
  return String(value)
}

/** @param {any} payload */
function unwrapEventPayload(payload) {
  let current = payload
  for (
    let depth = 0;
    depth < 3 &&
    current !== null &&
    typeof current === "object" &&
    current.sessionID == null &&
    current.data !== null &&
    typeof current.data === "object";
    depth += 1
  ) {
    current = current.data
  }
  return current
}

/** @param {any} state */
function stateKey(state) {
  if (!state || typeof state !== "object") return ""
  try {
    return JSON.stringify(state)
  } catch {
    return ""
  }
}

/** @param {any} Sessions @param {string} sessionId */
function lookupSession(Sessions, sessionId) {
  if (!Sessions || typeof sessionId !== "string" || sessionId === "") return null
  try {
    const direct = Sessions.Get(sessionId)
    if (direct) return direct
  } catch {
    // Fall through to the list search.
  }
  try {
    const list = typeof Sessions.List === "function" ? Sessions.List({ server: "*" }) : []
    if (Array.isArray(list)) {
      const found = list.find((session) => session && session.id === sessionId)
      if (found) return found
    }
  } catch {
    // No session list available.
  }
  return null
}

/** @param {any} env @param {any} view @param {string} [extra] */
function memoVersion(env, view, extra) {
  const locale =
    env && env.I18n && typeof env.I18n.Locale === "function" ? env.I18n.Locale().id : ""
  return `${env.changed.Version()}|${view && view.dark ? "d" : "l"}|${locale}${
    extra ? `|${extra}` : ""
  }`
}

module.exports = {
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
  stateKey,
  lookupSession,
  memoVersion,
  maskSensitiveText,
}
