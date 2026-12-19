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
