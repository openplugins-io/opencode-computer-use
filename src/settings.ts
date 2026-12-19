import { randomBytes } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { coerceAppPolicy } from "./restricted"

export type AppPolicy = "ask" | "allow" | "deny"

export type AppPolicyEntry = {
  name: string
  policy: AppPolicy
  updatedAt: string
}

export type ComputerSettings = {
  version: 1
  enabled: boolean
  defaultAppPolicy: "ask"
  apps: Record<string, AppPolicyEntry>
  allowForeground: boolean
  confirmRisky: boolean
  confirmAllActions: boolean
  showOverlay: boolean
  approvalTimeoutSeconds: number
  audit: { enabled: boolean }
}

export type SettingsPatch = Partial<
  Pick<
    ComputerSettings,
    | "enabled"
    | "allowForeground"
    | "confirmRisky"
    | "confirmAllActions"
    | "showOverlay"
    | "approvalTimeoutSeconds"
  >
> & {
  audit?: { enabled?: boolean }
}

export const DEFAULT_SETTINGS: ComputerSettings = {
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
}

function cloneSettings(settings: ComputerSettings): ComputerSettings {
  const apps: Record<string, AppPolicyEntry> = {}
  for (const [bundleId, entry] of Object.entries(settings.apps)) {
    apps[bundleId] = { ...entry }
  }
  return { ...settings, apps, audit: { ...settings.audit } }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function clampTimeout(value: number): number {
  return Math.min(900, Math.max(30, Math.trunc(value)))
}

function isPolicy(value: unknown): value is AppPolicy {
  return value === "ask" || value === "allow" || value === "deny"
}

export function parseSettings(raw: unknown): { settings: ComputerSettings; error?: string } {
  if (!isPlainObject(raw)) {
    return { settings: cloneSettings(DEFAULT_SETTINGS), error: "Settings must be a JSON object." }
  }

  const settings = cloneSettings(DEFAULT_SETTINGS)
  const errors: string[] = []

  if (raw.version !== undefined && raw.version !== 1) {
    errors.push(`Unsupported settings version: ${String(raw.version)}`)
  }

  const boolFields = [
    "enabled",
    "allowForeground",
    "confirmRisky",
    "confirmAllActions",
    "showOverlay",
  ] as const
  for (const field of boolFields) {
    if (raw[field] === undefined) continue
    if (typeof raw[field] === "boolean") settings[field] = raw[field] as boolean
    else errors.push(`${field} must be a boolean`)
  }

  if (raw.defaultAppPolicy !== undefined && raw.defaultAppPolicy !== "ask") {
    errors.push("defaultAppPolicy must be ask")
  }

  if (raw.approvalTimeoutSeconds !== undefined) {
    if (typeof raw.approvalTimeoutSeconds === "number" && Number.isFinite(raw.approvalTimeoutSeconds)) {
      settings.approvalTimeoutSeconds = clampTimeout(raw.approvalTimeoutSeconds)
    } else {
      errors.push("approvalTimeoutSeconds must be a number")
    }
  }

  if (raw.audit !== undefined) {
    if (isPlainObject(raw.audit)) {
      if (raw.audit.enabled === undefined) {
        // keep default
      } else if (typeof raw.audit.enabled === "boolean") {
        settings.audit.enabled = raw.audit.enabled
      } else {
        errors.push("audit.enabled must be a boolean")
      }
    } else {
      errors.push("audit must be an object")
    }
  }

  if (raw.apps !== undefined) {
    if (!isPlainObject(raw.apps)) {
      errors.push("apps must be an object")
    } else {
      for (const [bundleId, rawEntry] of Object.entries(raw.apps)) {
        if (!bundleId.trim()) {
          errors.push("apps contains an empty bundle ID")
          continue
        }
        if (!isPlainObject(rawEntry)) {
          errors.push(`apps.${bundleId} must be an object`)
          continue
        }
        let name = bundleId
        if (typeof rawEntry.name === "string" && rawEntry.name.trim()) {
          name = rawEntry.name.trim()
        } else {
          errors.push(`apps.${bundleId}.name must be a non-empty string`)
        }
        let policy: AppPolicy = "ask"
        if (isPolicy(rawEntry.policy)) policy = rawEntry.policy
        else errors.push(`apps.${bundleId}.policy must be ask, allow, or deny`)
        policy = coerceAppPolicy(bundleId, policy)
        const updatedAt = typeof rawEntry.updatedAt === "string" ? rawEntry.updatedAt : ""
        if (rawEntry.updatedAt !== undefined && typeof rawEntry.updatedAt !== "string") {
          errors.push(`apps.${bundleId}.updatedAt must be a string`)
        }
        settings.apps[bundleId] = { name, policy, updatedAt }
      }
    }
  }

  return errors.length > 0 ? { settings, error: errors.join("; ") } : { settings }
}

export function mergeSettingsPatch(
  base: ComputerSettings,
  patch: SettingsPatch,
): ComputerSettings {
  const next = cloneSettings(base)
  for (const field of [
    "enabled",
    "allowForeground",
    "confirmRisky",
    "confirmAllActions",
    "showOverlay",
  ] as const) {
    const value = patch[field]
    if (typeof value === "boolean") next[field] = value
  }
  if (typeof patch.approvalTimeoutSeconds === "number" && Number.isFinite(patch.approvalTimeoutSeconds)) {
    next.approvalTimeoutSeconds = clampTimeout(patch.approvalTimeoutSeconds)
  }
  if (patch.audit && typeof patch.audit.enabled === "boolean") {
    next.audit.enabled = patch.audit.enabled
  }
  return next
}

export class SettingsStore {
  loadError?: string
  private current: ComputerSettings = cloneSettings(DEFAULT_SETTINGS)
  private mutations: Promise<void> = Promise.resolve()

  constructor(
    readonly file: string,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutations.then(work, work)
    this.mutations = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async load(): Promise<ComputerSettings> {
    return this.enqueue(async () => {
      let text: string
      try {
        text = await readFile(this.file, "utf8")
      } catch (error) {
        this.loadError = undefined
        this.current = cloneSettings(DEFAULT_SETTINGS)
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (code !== "ENOENT") {
          this.loadError = `Could not read settings: ${error instanceof Error ? error.message : String(error)}`
        }
        return this.get()
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        this.current = cloneSettings(DEFAULT_SETTINGS)
        this.loadError = `Invalid settings JSON: ${error instanceof Error ? error.message : String(error)}`
        return this.get()
      }

      const result = parseSettings(parsed)
      this.current = result.settings
      this.loadError = result.error
      return this.get()
    })
  }

  get(): ComputerSettings {
    return cloneSettings(this.current)
  }

  async update(patch: SettingsPatch): Promise<ComputerSettings> {
    return this.enqueue(async () => {
      const next = mergeSettingsPatch(this.current, patch)
      await this.write(next)
      this.current = next
      return this.get()
    })
  }

  async setAppPolicy(bundleId: string, name: string, policy: AppPolicy): Promise<ComputerSettings> {
    const id = bundleId.trim()
    if (!id) throw new Error("setAppPolicy needs a bundle ID.")
    return this.enqueue(async () => {
      const next = cloneSettings(this.current)
      const coerced = coerceAppPolicy(id, isPolicy(policy) ? policy : "ask")
      next.apps[id] = {
        name: name.trim() || id,
        policy: coerced,
        updatedAt: this.now(),
      }
      await this.write(next)
      this.current = next
      return this.get()
    })
  }

  async removeAppPolicy(bundleId: string): Promise<ComputerSettings> {
    return this.enqueue(async () => {
      const next = cloneSettings(this.current)
      if (bundleId in next.apps) {
        delete next.apps[bundleId]
        await this.write(next)
        this.current = next
      }
      return this.get()
    })
  }

  private async write(settings: ComputerSettings): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const temp = `${this.file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
    await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
    await rename(temp, this.file)
  }
}
