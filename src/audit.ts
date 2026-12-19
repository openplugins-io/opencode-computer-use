import { appendFile, chmod, mkdir, rename, stat, unlink } from "node:fs/promises"
import { dirname } from "node:path"

export type AuditRecord = {
  at?: string
  sessionID?: string
  app?: string
  bundleId?: string
  windowTitle?: string
  type: string
  summary: string
  decision?: string
  outcome: string
  errorCode?: string
  chars?: number
}

export function redactText(text: string): { redacted: true; chars: number } {
  return { redacted: true, chars: [...text].length }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

async function removeIfPresent(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

export class AuditLog {
  private queue: Promise<void> = Promise.resolve()
  private readonly maxBytes: number
  private readonly now: () => string
  private readonly enabled: boolean | (() => boolean)

  constructor(
    readonly file: string,
    opts: { maxBytes?: number; now?: () => string; enabled?: boolean | (() => boolean) } = {},
  ) {
    this.maxBytes = opts.maxBytes ?? 5_000_000
    this.now = opts.now ?? (() => new Date().toISOString())
    this.enabled = opts.enabled ?? true
  }

  private isEnabled(): boolean {
    return typeof this.enabled === "function" ? this.enabled() : this.enabled
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.queue.then(work)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  append(record: AuditRecord): Promise<void> {
    return this.enqueue(async () => {
      if (!this.isEnabled()) return
      const line = `${JSON.stringify({ ...record, at: record.at ?? this.now() })}\n`
      const bytes = Buffer.byteLength(line, "utf8")
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
      let currentSize = 0
      try {
        currentSize = (await stat(this.file)).size
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      }
      if (currentSize > 0 && currentSize + bytes > this.maxBytes) {
        await this.rotate()
        currentSize = 0
      }
      await appendFile(this.file, line, { mode: 0o600 })
      await chmod(this.file, 0o600)
    })
  }

  private async rotate(): Promise<void> {
    await removeIfPresent(`${this.file}.3`)
    for (const [from, to] of [
      [`${this.file}.2`, `${this.file}.3`],
      [`${this.file}.1`, `${this.file}.2`],
      [this.file, `${this.file}.1`],
    ] as const) {
      if (await exists(from)) await rename(from, to)
    }
  }

  clear(): Promise<void> {
    return this.enqueue(async () => {
      for (const path of [this.file, `${this.file}.1`, `${this.file}.2`, `${this.file}.3`]) {
        await removeIfPresent(path)
      }
    })
  }

  async size(): Promise<number> {
    await this.queue
    try {
      return (await stat(this.file)).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0
      throw error
    }
  }
}
