import type { HelperObservation } from "./helper-protocol"

export type Modifier = "cmd" | "shift" | "alt" | "ctrl"

export type PointInput =
  | { ref: string; x?: undefined; y?: undefined }
  | { x: number; y: number; ref?: undefined }

export type ComputerAction =
  | {
      type: "click"
      ref?: string
      x?: number
      y?: number
      button?: "left" | "right" | "middle"
      count?: 1 | 2 | 3
      modifiers?: Modifier[]
    }
  | { type: "set_value"; ref: string; text: string }
  | { type: "type"; text: string; ref?: string; clear?: boolean }
  | { type: "keypress"; keys: string[]; count?: number }
  | {
      type: "scroll"
      direction: "up" | "down" | "left" | "right"
      amount?: number
      ref?: string
      x?: number
      y?: number
    }
  | { type: "drag"; from: PointInput; to: PointInput; durationMs?: number }
  | { type: "move"; ref?: string; x?: number; y?: number }
  | { type: "wait"; ms: number }

const KEY_MODIFIERS = new Set([
  "cmd",
  "command",
  "shift",
  "option",
  "alt",
  "ctrl",
  "control",
  "fn",
])

const KEY_NAMES = new Set([
  "a", "s", "d", "f", "h", "g", "z", "x", "c", "v", "b", "q", "w", "e", "r", "y", "t",
  "1", "2", "3", "4", "6", "5", "=", "equal", "plus", "9", "7", "-", "minus", "8", "0",
  "]", "bracketright", "o", "u", "[", "bracketleft", "i", "p", "return", "enter", "l",
  "j", "'", "quote", "k", ";", "semicolon", "\\", "backslash", ",", "comma", "/", "slash",
  "n", "m", ".", "period", "tab", "space", "`", "grave", "backtick", "delete", "backspace",
  "escape", "esc", "f5", "f6", "f7", "f3", "f8", "f9", "f11", "f10", "f12", "f4", "home",
  "pageup", "forwarddelete", "forward_delete", "end", "f2", "pagedown", "f1", "left",
  "arrowleft", "right", "arrowright", "down", "arrowdown", "up", "arrowup",
])

/** Returns a human-readable error for an invalid key chord, or undefined when valid. */
export function keyChordError(keys: readonly string[]): string | undefined {
  if (keys.length === 0) return "keypress requires at least one key."
  let nonModifier = 0
  for (const raw of keys) {
    const token = raw.trim().toLowerCase()
    if (KEY_MODIFIERS.has(token)) continue
    if (!KEY_NAMES.has(token)) return `Unknown key "${raw.trim()}".`
    nonModifier += 1
    if (nonModifier > 1) return "keypress accepts only one non-modifier key."
  }
  if (nonModifier === 0) return "keypress needs a non-modifier key."
  return undefined
}

export type TreeMode = "compact" | "full" | "none"

export type ToolImage = {
  mime: "image/png"
  base64: string
  name: string
}

export type ToolOutcome = {
  text: string
  images: ToolImage[]
  observation?: HelperObservation
  summary?: string
}
