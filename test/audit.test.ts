import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { AuditLog, redactText } from "../src/audit"

const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-audit-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("redactText", () => {
  it("reports only the character count", () => {
    expect(redactText("secret")).toEqual({ redacted: true, chars: 6 })
  })
})

describe("AuditLog", () => {
  it("creates a mode 0600 JSONL file and appends records", async () => {
    const file = join(tempDir(), "nested", "audit.jsonl")
    const log = new AuditLog(file, { now: () => "2026-12-19T00:00:00.000Z" })
    await log.append({ type: "observe", summary: "observed TextEdit", outcome: "ok", chars: 12 })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const lines = readFileSync(file, "utf8").trim().split("\n")
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0])
    expect(record.at).toBe("2026-12-19T00:00:00.000Z")
    expect(record.type).toBe("observe")
    expect(record.summary).toBe("observed TextEdit")
    expect(record.outcome).toBe("ok")
    expect(record.chars).toBe(12)
  })

  it("rotates files and keeps at most three rotated copies", async () => {
    const dir = tempDir()
    const file = join(dir, "audit.jsonl")
    const log = new AuditLog(file, { maxBytes: 80 })
    for (let i = 0; i < 5; i++) {
      await log.append({ type: "act", summary: `summary-${i}-${"x".repeat(60)}`, outcome: "ok" })
    }
    const history = [file, `${file}.1`, `${file}.2`, `${file}.3`]
    expect(history.every((path) => existsSync(path))).toBe(true)
    expect(existsSync(`${file}.4`)).toBe(false)
    const summaries = history.map((path) => JSON.parse(readFileSync(path, "utf8").trim()).summary)
    expect(summaries[0]).toContain("summary-4")
    expect(summaries[1]).toContain("summary-3")
    expect(summaries[2]).toContain("summary-2")
    expect(summaries[3]).toContain("summary-1")
  })

  it("serializes concurrent appends", async () => {
    const file = join(tempDir(), "audit.jsonl")
    const log = new AuditLog(file)
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        log.append({ type: "act", summary: `entry-${i}`, outcome: "ok" }),
      ),
    )
    const lines = readFileSync(file, "utf8").trim().split("\n")
    expect(lines).toHaveLength(20)
    expect(new Set(lines.map((line) => JSON.parse(line).summary)).size).toBe(20)
  })

  it("does not write when disabled", async () => {
    const file = join(tempDir(), "audit.jsonl")
    let enabled = false
    const log = new AuditLog(file, { enabled: () => enabled })
    await log.append({ type: "act", summary: "hidden", outcome: "ok" })
    expect(existsSync(file)).toBe(false)
    enabled = true
    await log.append({ type: "act", summary: "visible", outcome: "ok" })
    expect(existsSync(file)).toBe(true)
  })

  it("clears the log and rotated copies", async () => {
    const dir = tempDir()
    const file = join(dir, "audit.jsonl")
    const log = new AuditLog(file, { maxBytes: 80 })
    for (let i = 0; i < 3; i++) {
      await log.append({ type: "act", summary: `summary-${i}-${"x".repeat(60)}`, outcome: "ok" })
    }
    await log.clear()
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.1`)).toBe(false)
    expect(await log.size()).toBe(0)
  })
})
