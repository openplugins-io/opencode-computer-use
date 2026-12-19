import type { ComputerAction } from "./actions"
import type {
  HelperPreflight,
  HelperPreflightTarget,
  WindowFlags,
} from "./helper-protocol"
import { HANDOFF_BUNDLE_IDS } from "./restricted"
import type { ComputerSettings } from "./settings"

export type RiskLevel = "safe" | "confirm" | "handoff"

export type RiskVerdict = {
  level: RiskLevel
  label: string
  reason: string
}

export type RiskContext = {
  action: ComputerAction
  preflight: HelperPreflight
  bundleId: string
  appName: string
  windowTitle: string
  settings: Pick<ComputerSettings, "confirmRisky" | "confirmAllActions">
  restricted: boolean
}

type RiskCategory = {
  category: string
  pattern: RegExp
}

const RISK_CATEGORIES: RiskCategory[] = [
  {
    category: "destructive",
    pattern:
      /\b(delete|remove|trash|discard|erase|wipe|reset|clear all|uninstall|move to trash)\b/i,
  },
  {
    category: "sending or sharing",
    pattern:
      /\b(send|post|publish|share|submit|upload|reply all|forward|invite|transfer|donate)\b/i,
  },
  {
    category: "money or commerce",
    pattern:
      /\b(buy|purchase|pay|checkout|order|subscribe|confirm payment|place order|donate)\b/i,
  },
  {
    category: "access, security, or installation",
    pattern:
      /\b(install|run|allow|grant|change password|trust|disable|enable|sign out|log out|revoke|unlock)\b/i,
  },
]

const SENSITIVE_FIELD_PATTERN =
  /(password|passcode|secret|api[ _-]?key|access token|credit card|cvv|cvc|ssn|social security)/i

const HANDOFF_UI_PATTERN =
  /(captcha|i'?m not a robot|verify (that )?you are (a )?human|are you human|phishing|security warning|your connection is not private|unsafe website)/i

function targetFields(target: HelperPreflightTarget | undefined): string[] {
  if (!target) return []
  return [target.label, target.title, target.description, target.identifier].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  )
}

function preflightText(preflight: HelperPreflight): string {
  const fields: string[] = []
  for (const target of preflight.targets) fields.push(...targetFields(target))
  fields.push(...targetFields(preflight.focus))
  return fields.join(" | ")
}

function safe(): RiskVerdict {
  return { level: "safe", label: "Safe action", reason: "" }
}

function handoff(label: string, reason: string): RiskVerdict {
  return { level: "handoff", label, reason }
}

function confirm(label: string, reason: string): RiskVerdict {
  return { level: "confirm", label, reason }
}

function hasRiskyIntent(text: string): { category: string; match: string } | undefined {
  for (const { category, pattern } of RISK_CATEGORIES) {
    const match = text.match(pattern)
    if (match) return { category, match: match[0] }
  }
  return undefined
}

function isSecureTypingAction(action: ComputerAction): boolean {
  return action.type === "type" || action.type === "keypress" || action.type === "set_value"
}

function chordIsQuit(keys: string[]): boolean {
  const normalized = keys.map((key) => key.trim().toLowerCase())
  const modifiers = new Set(["cmd", "command", "shift", "option", "alt", "ctrl", "control", "fn"])
  const nonModifiers = normalized.filter((key) => !modifiers.has(key))
  if (nonModifiers.length !== 1 || nonModifiers[0] !== "q") return false
  return normalized.includes("cmd") || normalized.includes("command")
}

function chordIsConfirmKey(keys: string[]): boolean {
  const normalized = keys.map((key) => key.trim().toLowerCase())
  const modifiers = new Set(["cmd", "command", "shift", "option", "alt", "ctrl", "control", "fn"])
  const nonModifiers = normalized.filter((key) => !modifiers.has(key))
  return nonModifiers.length === 1 && (nonModifiers[0] === "return" || nonModifiers[0] === "enter")
}

function flagsHandoff(
  bundleId: string,
  flags: WindowFlags,
): RiskVerdict | undefined {
  if (HANDOFF_BUNDLE_IDS.has(bundleId) || flags.systemDialog) {
    return handoff(
      "Human handoff required",
      "This is a system authentication or security dialog. It cannot be automated; ask the user to handle it.",
    )
  }
  return undefined
}

export function classifyRisk(ctx: RiskContext): RiskVerdict {
  const { action, preflight, bundleId, settings, restricted } = ctx
  const flags = preflight.windowFlags
  const allText = `${ctx.windowTitle} | ${preflight.windowTitle} | ${preflightText(preflight)}`

  // 1. Handoff rules always win.
  const system = flagsHandoff(bundleId, flags)
  if (system) return system

  if (preflight.targets.some((target) => target.secure)) {
    return handoff(
      "Secure field",
      "The target is a secure field. Ask the user to enter credentials or secrets themselves.",
    )
  }
  if (
    isSecureTypingAction(action) &&
    (flags.secureFieldFocused || preflight.focus?.secure === true)
  ) {
    return handoff(
      "Secure field focused",
      "A secure field is focused. Ask the user to enter credentials or secrets themselves.",
    )
  }
  if (HANDOFF_UI_PATTERN.test(allText)) {
    return handoff(
      "Human verification or security warning",
      "The screen shows a CAPTCHA, verification challenge, or browser security warning. Ask the user to handle it.",
    )
  }

  // 2. Non-mutating pointer/wait actions are always allowed once the app is allowed.
  if (action.type === "move" || action.type === "wait") return safe()

  // 3. Restricted apps and strict mode confirm every mutation.
  if (restricted) {
    return confirm(
      "Restricted app action",
      "This app is on the sensitive-app list, so every change requires confirmation.",
    )
  }
  if (settings.confirmAllActions) {
    return confirm(
      "Confirm every action",
      "Every action requires confirmation while 'Confirm every action' is enabled.",
    )
  }

  // 4. Heuristic risky-action checks (disabled when confirmRisky is off).
  if (settings.confirmRisky) {
    if (action.type === "keypress" && chordIsQuit(action.keys)) {
      return confirm("Quit app", "Cmd+Q may close the app and discard unsaved work.")
    }

    if (action.type === "keypress" && chordIsConfirmKey(action.keys)) {
      const focusText = targetFields(preflight.focus).join(" ")
      const risky = hasRiskyIntent(focusText)
      if (risky) {
        return confirm(
          `Consequential action (${risky.category})`,
          `Pressing Return on the focused control "${focusText}" looks consequential (${risky.match}).`,
        )
      }
    }

    for (const target of preflight.targets) {
      const fields = targetFields(target)
      const joined = fields.join(" ")
      if (!joined) continue
      const risky = hasRiskyIntent(joined)
      if (risky) {
        return confirm(
          `Consequential action (${risky.category})`,
          `Target "${joined}" looks consequential (${risky.match}).`,
        )
      }
    }

    if (action.type === "type" || action.type === "set_value") {
      const fieldText = [...preflight.targets, ...(preflight.focus ? [preflight.focus] : [])]
        .map((target) => targetFields(target).join(" "))
        .join(" | ")
      if (SENSITIVE_FIELD_PATTERN.test(fieldText)) {
        return confirm(
          "Sensitive field",
          "This looks like a sensitive field. Confirm before entering or replacing its value.",
        )
      }
    }

    if (!preflight.resolved) {
      return confirm(
        "Unidentified target",
        "Could not identify the control at this target. Review the coordinates or focused element before continuing.",
      )
    }
  }

  return safe()
}
