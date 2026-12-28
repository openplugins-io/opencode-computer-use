import { chmod, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { AuditLog } from "./audit"
import { computerTool } from "./computer-tool"
import { ComputerEngine, type SessionState } from "./engine"
import { ensureHelperBuilt } from "./helper-build"
import { HelperClient } from "./helper-client"
import { computerUseConfigPath, computerUseRuntimeDir, computerUseStateDir } from "./paths"
import { ComputerUseRpc } from "./rpc"
import { createRpcHandlers } from "./rpc-handlers"
import { SettingsStore } from "./settings"

const SHARED = Symbol.for("opencode-computer-use.shared")
const SHARED_VERSION = 1

type SharedSink = {
  changed: (sessionID: string, state: SessionState) => void
  activity: (sessionID: string, active: boolean, action: string) => void
  dispose: () => Promise<void>
}

type Shared = {
  version: number
  root: string
  refs: number
  engine: ComputerEngine
  store: SettingsStore
  audit: AuditLog
  helper: HelperClient
  sinks: Set<SharedSink>
}

const globals = globalThis as typeof globalThis & { [SHARED]?: Shared }

export function shouldResetShared(
  shared: { version: number; root: string } | undefined,
  root: string,
): boolean {
  return !shared || shared.version !== SHARED_VERSION || shared.root !== root
}

async function ensureDir700(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  await chmod(path, 0o700).catch(() => undefined)
}

async function disposeSharedResources(shared: Shared): Promise<void> {
  for (const sink of [...shared.sinks]) {
    try {
      await sink.dispose()
    } catch {
      // Best-effort cleanup.
    }
  }
  shared.sinks.clear()
  try {
    await shared.engine.dispose()
  } catch {
    // Best-effort cleanup.
  }
  try {
    await shared.helper.dispose()
  } catch {
    // Best-effort cleanup.
  }
}

async function createShared(root: string): Promise<Shared> {
  const runtimeDir = computerUseRuntimeDir()
  const stateDir = computerUseStateDir()
  const configPath = computerUseConfigPath()
  await ensureDir700(runtimeDir)
  await ensureDir700(stateDir)
  await ensureDir700(dirname(configPath))

  const store = new SettingsStore(configPath)
  await store.load()
  const audit = new AuditLog(join(stateDir, "audit.jsonl"), {
    enabled: () => store.get().audit.enabled,
  })
  const helper = new HelperClient({
    runtimeDir,
    ensureBuilt: () =>
      ensureHelperBuilt({
        root,
        nativeDir: join(root, "native", "ComputerUseHelper"),
      }),
  })
  const engine = new ComputerEngine({ helper, settings: store, audit })
  const shared: Shared = {
    version: SHARED_VERSION,
    root,
    refs: 0,
    engine,
    store,
    audit,
    helper,
    sinks: new Set(),
  }
  engine.onStateChange = (sessionID, state) => {
    for (const sink of [...shared.sinks]) {
      try {
        sink.changed(sessionID, state)
      } catch {
        // A listener from a reloading plugin context must not break the engine.
      }
    }
  }
  engine.onActivity = (sessionID, active, action) => {
    for (const sink of [...shared.sinks]) {
      try {
        sink.activity(sessionID, active, action)
      } catch {
        // A listener from a reloading plugin context must not break the engine.
      }
    }
  }
  return shared
}

type SubscriptionContext = {
  event: {
    subscribe: (options?: {
      types?: readonly string[]
      signal?: AbortSignal
    }) => AsyncIterable<unknown>
  }
}

export function extractDeletedSessionID(event: unknown): string | undefined {
  if (typeof event !== "object" || event === null) return undefined
  const value = event as Record<string, any>
  if (value.type !== "session.deleted") return undefined
  const data = typeof value.data === "object" && value.data !== null ? value.data : undefined
  const candidates = [
    data?.sessionID,
    data?.sessionId,
    value.sessionID,
    value.sessionId,
    data?.info?.id,
    value.properties?.sessionID,
    value.properties?.info?.id,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate
  }
  return undefined
}

async function watchSessionDeletions(
  ctx: SubscriptionContext,
  engine: ComputerEngine,
  signal: AbortSignal,
): Promise<void> {
  try {
    const events = ctx.event.subscribe({ types: ["session.deleted"], signal })
    for await (const event of events) {
      if (signal.aborted) break
      try {
        const sessionID = extractDeletedSessionID(event)
        if (sessionID) await engine.onSessionDeleted(sessionID)
      } catch {
        // Ignore malformed events or per-session cleanup failures.
      }
    }
  } catch {
    // Subscription ended or is unavailable; cleanup aborts it.
  }
}

export default Plugin.define({
  id: "computer-use",
  async setup(ctx) {
    const root = fileURLToPath(new URL("..", import.meta.url))
    let shared = globals[SHARED]
    if (shared && shouldResetShared(shared, root)) {
      // A plugin update can move the loaded package to a new cache directory while
      // this process keeps the old global singleton; rebuild it against the new root.
      await disposeSharedResources(shared)
      if (globals[SHARED] === shared) delete globals[SHARED]
      shared = undefined
    }
    if (!shared) {
      shared = await createShared(root)
      globals[SHARED] = shared
    }
    shared.refs += 1
    const current = shared

    const registration = await ctx.rpc
      .register(ComputerUseRpc, createRpcHandlers(current.engine, current.store, current.audit))
      .catch(async (error) => {
        current.refs -= 1
        if (current.refs <= 0) {
          if (globals[SHARED] === current) delete globals[SHARED]
          await current.engine.dispose().catch(() => undefined)
          await current.helper.dispose().catch(() => undefined)
        }
        throw error
      })

    const sink: SharedSink = {
      changed: (sessionID, state) => {
        void registration.events.emit("changed", { sessionID, state }).catch(() => undefined)
      },
      activity: (sessionID, active, action) => {
        void registration.events
          .emit("activity", { sessionID, active, action })
          .catch(() => undefined)
      },
      dispose: () => registration.dispose(),
    }
    current.sinks.add(sink)

    const toolRegistration = await ctx.tool.transform((editor) => {
      editor.add(computerTool(current.engine))
    })

    const deleteAbort = new AbortController()
    void watchSessionDeletions(
      ctx as unknown as SubscriptionContext,
      current.engine,
      deleteAbort.signal,
    )

    let stopped = false
    return async () => {
      if (stopped) return
      stopped = true
      deleteAbort.abort()
      current.sinks.delete(sink)
      try {
        await registration.dispose()
      } catch {
        // Best-effort cleanup.
      }
      const maybeTool = toolRegistration as { dispose?: () => Promise<void> } | undefined
      if (maybeTool && typeof maybeTool.dispose === "function") {
        try {
          await maybeTool.dispose()
        } catch {
          // Best-effort cleanup.
        }
      }
      current.refs -= 1
      if (current.refs > 0) return
      if (globals[SHARED] === current) delete globals[SHARED]
      try {
        await current.engine.dispose()
      } catch {
        // Best-effort cleanup.
      }
      try {
        await current.helper.dispose()
      } catch {
        // Best-effort cleanup.
      }
    }
  },
})
