import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { PendingApprovalView, PendingHandoffView } from "../../src/approval"
import { AuditLog } from "../../src/audit"
import { ComputerEngine, type EngineDeps, type PendingView } from "../../src/engine"
import { SettingsStore, type SettingsPatch } from "../../src/settings"
import { FakeHelper, makeObservation } from "./fake-helper"

export type EngineHarness = {
  dir: string
  helper: FakeHelper
  settings: SettingsStore
  audit: AuditLog
  engine: ComputerEngine
}

type HarnessOptions = {
  settings?: SettingsPatch
  approvalTimeoutMs?: number
  sleep?: EngineDeps["sleep"]
  audit?: AuditLog
  helper?: FakeHelper
  now?: () => number
  makeId?: () => string
}

const active: EngineHarness[] = []

export async function makeHarness(options: HarnessOptions = {}): Promise<EngineHarness> {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-engine-"))
  const settings = new SettingsStore(join(dir, "settings.json"))
  if (options.settings) await settings.update(options.settings)
  const audit = options.audit ?? new AuditLog(join(dir, "audit.jsonl"))
  const helper = options.helper ?? new FakeHelper()
  const engine = new ComputerEngine({
    helper,
    settings,
    audit,
    ...(options.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: options.approvalTimeoutMs } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.makeId ? { makeId: options.makeId } : {}),
  })
  const harness: EngineHarness = { dir, helper, settings, audit, engine }
  active.push(harness)
  return harness
}

export async function cleanupHarnesses(): Promise<void> {
  for (const harness of active.splice(0)) {
    try {
      await harness.engine.dispose()
    } catch {
      // Cleanup is best-effort.
    }
    rmSync(harness.dir, { recursive: true, force: true })
  }
}

export function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind: "app-access" | "action" | "foreground",
  timeoutMs?: number,
): Promise<PendingApprovalView>
export function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind: "handoff",
  timeoutMs?: number,
): Promise<PendingHandoffView>
export function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind?: PendingView["kind"],
  timeoutMs?: number,
): Promise<PendingView>
export async function waitForPending(
  engine: ComputerEngine,
  sessionID: string,
  kind?: PendingView["kind"],
  timeoutMs = 1_000,
): Promise<PendingView> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const pending = engine.state(sessionID).pending
    if (pending && (kind === undefined || pending.kind === kind)) return pending
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  throw new Error(`Timed out waiting for ${kind ?? "any"} pending prompt`)
}

export async function openApproved(
  engine: ComputerEngine,
  sessionID = "s1",
  app = "TextEdit",
  decision: "allow-session" | "allow-always" | "allow-once" = "allow-session",
) {
  const promise = engine.open(sessionID, { app })
  const pending = await waitForPending(engine, sessionID, "app-access")
  await engine.approvalReply(sessionID, pending.id, decision)
  return promise
}

export const SAMPLE_IMAGE = {
  pngBase64: "iVBORw0KGgo=",
  imageWidth: 800,
  imageHeight: 600,
  logicalWidth: 800,
  logicalHeight: 600,
}

export function observationWithImage() {
  return makeObservation({ image: { ...SAMPLE_IMAGE } })
}

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export async function flushAsync(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}
