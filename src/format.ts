import type { ComputerAction, PointInput } from "./actions"
import type { HelperApp, HelperObservation } from "./helper-protocol"
import type { AppPolicyEntry } from "./settings"

export type SummaryOptions = {
  refLabel?: string
  maskText?: boolean
}

function labelledRef(ref: string, refLabel?: string): string {
  return refLabel ? `${ref} "${refLabel}"` : ref
}

function pointText(point: PointInput, refLabel?: string): string {
  if (point.ref) return labelledRef(point.ref, refLabel)
  return `(${point.x}, ${point.y})`
}

export function summarizeAction(action: ComputerAction, opts: SummaryOptions = {}): string {
  switch (action.type) {
    case "click": {
      const where = action.ref ? labelledRef(action.ref, opts.refLabel) : `(${action.x}, ${action.y})`
      const parts = [`click ${where}`]
      if (action.count !== undefined && action.count > 1) parts.push(`×${action.count}`)
      if (action.button && action.button !== "left") parts.push(action.button)
      return parts.join(" ")
    }
    case "set_value":
      return `set_value ${labelledRef(action.ref, opts.refLabel)}`
    case "type": {
      const prefix = action.ref ? `type into ${labelledRef(action.ref, opts.refLabel)} ` : "type "
      if (opts.maskText) return `${prefix}(${[...action.text].length} characters, hidden)`
      return `${prefix}${JSON.stringify(action.text)}`
    }
    case "keypress": {
      const base = `keypress ${action.keys.join("+")}`
      return action.count !== undefined && action.count > 1 ? `${base} ×${action.count}` : base
    }
    case "scroll": {
      const amount = action.amount ?? 1
      let target = ""
      if (action.ref) target = ` on ${labelledRef(action.ref, opts.refLabel)}`
      else if (action.x !== undefined && action.y !== undefined) target = ` at (${action.x}, ${action.y})`
      return `scroll ${action.direction} ${amount}${target}`
    }
    case "drag": {
      const from = pointText(action.from, opts.refLabel)
      const to = pointText(action.to)
      return `drag ${from} → ${to}`
    }
    case "move": {
      const where = action.ref
        ? labelledRef(action.ref, opts.refLabel)
        : `(${action.x ?? 0}, ${action.y ?? 0})`
      return `move ${where}`
    }
    case "wait":
      return `wait ${action.ms}ms`
  }
}

export function formatObservation(obs: HelperObservation): string {
  const { target, image } = obs
  const title = target.title?.trim() ? target.title : "Untitled"
  const lines: string[] = [`${target.appName} — ${title} (${target.bundleId})`]
  if (image) {
    const same =
      image.imageWidth === target.logicalWidth &&
      image.imageHeight === target.logicalHeight &&
      image.logicalWidth === target.logicalWidth &&
      image.logicalHeight === target.logicalHeight
    if (same) {
      lines.push(
        `Window: ${target.logicalWidth}×${target.logicalHeight} logical points; image ${image.imageWidth}×${image.imageHeight} px (1:1)`,
      )
    } else {
      lines.push(
        `Window: ${target.logicalWidth}×${target.logicalHeight} logical points; image ${image.imageWidth}×${image.imageHeight} px (scaled from ${image.logicalWidth}×${image.logicalHeight} logical points; actions use window-local logical points)`,
      )
    }
  } else {
    lines.push(`Window: ${target.logicalWidth}×${target.logicalHeight} logical points; no screenshot`)
  }

  const flags: string[] = []
  if (obs.secureFieldFocused) flags.push("[secure field focused]")
  if (obs.hasSecureFields) flags.push("[secure fields present]")
  if (obs.systemDialog) flags.push("[system dialog]")
  if (flags.length > 0) lines.push(`Flags: ${flags.join(" ")}`)

  lines.push("")
  const tree = obs.treeText.trim()
  if (tree) {
    lines.push(tree)
    if (obs.truncated && !/omitted\s*$/i.test(tree)) {
      lines.push(
        `(Tree truncated: ${obs.omitted} elements omitted; use tree="full" or a higher maxElements.)`,
      )
    }
  } else {
    lines.push("No accessibility elements were returned.")
    if (obs.truncated) {
      lines.push(
        `(Tree truncated: ${obs.omitted} elements omitted; use tree="full" or a higher maxElements.)`,
      )
    }
  }
  return lines.join("\n")
}

export function formatApps(apps: HelperApp[], policies: Record<string, AppPolicyEntry>): string {
  const seen = new Set<string>()
  const lines: string[] = []

  for (const app of apps) {
    if (seen.has(app.bundleId)) continue
    seen.add(app.bundleId)
    const policy = policies[app.bundleId]?.policy ?? "ask"
    const active = app.active ? ", active" : ""
    lines.push(
      `- ${app.name} (${app.bundleId}) — policy: ${policy} — running (pid ${app.pid}${active})`,
    )
  }

  for (const bundleId of Object.keys(policies).sort()) {
    if (seen.has(bundleId)) continue
    const entry = policies[bundleId]
    lines.push(`- ${entry.name} (${bundleId}) — policy: ${entry.policy} — not running`)
  }

  if (lines.length === 0) return "No running apps and no saved app policies."
  return lines.join("\n")
}
