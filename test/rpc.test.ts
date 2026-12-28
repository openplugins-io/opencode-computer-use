import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AuditLog } from "../src/audit"
import type { ComputerEngine } from "../src/engine"
import plugin, { extractDeletedSessionID, shouldResetShared } from "../src/index"
import type { HelperApp } from "../src/helper-protocol"
import {
  ActivityEventSchema,
  ComputerUseRpc,
  FrameSchema,
  StateSchema,
  type ApprovalDecision,
} from "../src/rpc"
import { createRpcHandlers } from "../src/rpc-handlers"
import { DEFAULT_SETTINGS, SettingsStore } from "../src/settings"

const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-rpc-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function validateStandard(schema: any, value: unknown): Promise<any> {
  if (schema && typeof schema === "object" && schema["~standard"]) {
    const result = await schema["~standard"].validate(value)
    if (result.issues) {
      throw new Error(result.issues.map((issue: any) => issue.message).join("; "))
    }
    return result.value
  }
  return Schema.decodeUnknownSync(schema)(value)
}

const minimalState = {
  enabled: true,
  paused: false,
  helper: {
    ready: true,
    version: "0.1.0",
    build: "build-1",
    permissions: { accessibility: true, screenRecording: true },
  },
  settings: {
    allowForeground: false,
    showOverlay: true,
    confirmRisky: true,
    confirmAllActions: false,
    approvalTimeoutSeconds: 180,
  },
  phase: "idle",
  activity: [],
}

const helperApp: HelperApp = {
  bundleId: "com.apple.TextEdit",
  name: "TextEdit",
  pid: 100,
  processStartIdentity: "100:1",
  active: true,
  hidden: false,
  windowIds: [501],
}

const expectedMethods = [
  "state",
  "frame",
  "apps",
  "settings",
  "resolveApp",
  "approvalReply",
  "handoffReply",
  "setPaused",
  "takeOver",
  "releaseControl",
  "focusTarget",
  "setSettings",
  "setAppPolicy",
  "removeAppPolicy",
  "permissionsStatus",
  "requestPermissions",
  "openPermissionSettings",
  "refresh",
]

function makeFakeEngine() {
  const stateResult = { ...minimalState, phase: "idle" }
  const helperStatus = {
    ready: true,
    version: "0.1.0",
    build: "build-1",
    permissions: { accessibility: true, screenRecording: true },
  }
  const mocks = {
    state: vi.fn((_sessionID: string) => ({ ...stateResult })),
    frame: vi.fn(async (_sessionID: string, _maxWidth?: number) => ({
      jpeg: "AAAA",
      width: 100,
      height: 80,
      logicalWidth: 200,
      logicalHeight: 160,
    })),
    runningApps: vi.fn(async () => [helperApp]),
    approvalReply: vi.fn(async (_sessionID: string, _approvalID: string, _decision: ApprovalDecision) => ({
      ...stateResult,
    })),
    handoffReply: vi.fn(async (_sessionID: string, _handoffID: string, _outcome: "done" | "cancelled") => ({
      ...stateResult,
    })),
    setPaused: vi.fn(async (_sessionID: string, _paused: boolean) => ({ ...stateResult })),
    takeOver: vi.fn(async (_sessionID: string) => ({ ...stateResult })),
    releaseControl: vi.fn(async (_sessionID: string) => ({ ...stateResult })),
    focusTarget: vi.fn(async (_sessionID: string) => ({ ...stateResult })),
    onSettingsChanged: vi.fn(async () => undefined),
    onAppPolicyChanged: vi.fn(async (_bundleId: string) => undefined),
    refreshHelper: vi.fn(async () => helperStatus),
    permissionsStatus: vi.fn(async () => ({ accessibility: true, screenRecording: false })),
    requestPermissions: vi.fn(async () => ({ accessibility: true, screenRecording: true })),
    openPermissionSettings: vi.fn(async (_which: "accessibility" | "screenRecording") => undefined),
  }
  return { engine: mocks as unknown as ComputerEngine, mocks, stateResult, helperStatus }
}

describe("plugin entry", () => {
  it("exports the computer-use plugin definition and extracts session.deleted ids defensively", () => {
    expect(plugin.id).toBe("computer-use")
    expect(typeof plugin.setup).toBe("function")
    expect(extractDeletedSessionID({ type: "session.deleted", data: { sessionID: "s1" } })).toBe("s1")
    expect(extractDeletedSessionID({ type: "session.deleted", sessionID: "s2" })).toBe("s2")
    expect(extractDeletedSessionID({ type: "session.deleted", data: { sessionId: "s3" } })).toBe("s3")
    expect(extractDeletedSessionID({ type: "session.created", data: { sessionID: "s4" } })).toBeUndefined()
    expect(extractDeletedSessionID(null)).toBeUndefined()
    expect(extractDeletedSessionID("bad")).toBeUndefined()
    expect(shouldResetShared(undefined, "/a")).toBe(true)
    expect(shouldResetShared({ version: 1, root: "/a" }, "/a")).toBe(false)
    expect(shouldResetShared({ version: 1, root: "/a" }, "/b")).toBe(true)
    expect(shouldResetShared({ version: 0, root: "/a" }, "/a")).toBe(true)
  })
})

describe("ComputerUseRpc contract", () => {
  it("exposes the expected methods and changed/activity events", () => {
    expect(ComputerUseRpc.id).toBe("computer-use")
    expect(Object.keys(ComputerUseRpc.methods).sort()).toEqual([...expectedMethods].sort())
    expect(Object.keys(ComputerUseRpc.events).sort()).toEqual(["activity", "changed"])
    for (const name of expectedMethods) {
      const method = (ComputerUseRpc.methods as any)[name]
      expect(method.input["~standard"]).toBeDefined()
      expect(method.output["~standard"]).toBeDefined()
    }
    expect((ComputerUseRpc.events as any).changed.schema["~standard"]).toBeDefined()
    expect((ComputerUseRpc.events as any).activity.schema["~standard"]).toBeDefined()
  })

  it("parses state and frame examples, including permissive optional fields", async () => {
    expect(await validateStandard(ComputerUseRpc.methods.state.input, { sessionID: "s1" })).toEqual({
      sessionID: "s1",
    })
    await expect(validateStandard(ComputerUseRpc.methods.state.input, {})).rejects.toThrow()

    const fullState = {
      ...minimalState,
      target: {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        pid: 100,
        windowId: 501,
        title: "Document",
        logicalWidth: 800,
        logicalHeight: 600,
      },
      phase: "waiting-approval",
      pending: {
        id: "approval-1",
        sessionID: "s1",
        kind: "action",
        app: { bundleId: "com.apple.TextEdit", name: "TextEdit" },
        title: "Consequential action (destructive)",
        summary: 'Allow click e1 "Delete"?',
        detail: "Target looks consequential",
        risk: { label: "Consequential action", reason: "Delete" },
        canAlwaysAllow: false,
        decisions: ["allow-once", "deny"],
        requestedAt: "2026-12-19T00:00:00.000Z",
        expiresAt: "2026-12-19T00:03:00.000Z",
      },
      cursor: { x: 20, y: 30, seq: 4, action: "click" },
      activity: [
        {
          id: 1,
          at: "2026-12-19T00:00:00.000Z",
          kind: "approval",
          summary: "Waiting for approval",
          appName: "TextEdit",
          status: "waiting",
        },
      ],
    }
    expect(
      await validateStandard(ComputerUseRpc.methods.state.output, fullState),
    ).toMatchObject(fullState)
    expect(await validateStandard(StateSchema, minimalState)).toMatchObject(minimalState)

    const handoffState = {
      ...minimalState,
      phase: "handoff",
      pending: {
        id: "handoff-1",
        sessionID: "s1",
        kind: "handoff",
        app: { bundleId: "com.apple.TextEdit", name: "TextEdit" },
        title: "OpenCode needs you in TextEdit",
        summary: "Secure field",
        requestedAt: "2026-12-19T00:00:00.000Z",
        expiresAt: "2026-12-19T00:03:00.000Z",
      },
    }
    expect(await validateStandard(StateSchema, handoffState)).toMatchObject(handoffState)
    await expect(
      validateStandard(StateSchema, { ...minimalState, phase: "unknown" }),
    ).rejects.toThrow()
    await expect(
      validateStandard(StateSchema, { ...minimalState, enabled: "yes" }),
    ).rejects.toThrow()

    expect(
      await validateStandard(ComputerUseRpc.methods.frame.input, {
        sessionID: "s1",
        maxWidth: 960,
      }),
    ).toEqual({ sessionID: "s1", maxWidth: 960 })
    await expect(
      validateStandard(ComputerUseRpc.methods.frame.input, { sessionID: "s1", maxWidth: "wide" }),
    ).rejects.toThrow()

    const frame = {
      jpeg: "AAAA",
      width: 320,
      height: 240,
      logicalWidth: 800,
      logicalHeight: 600,
      cursor: { x: 1, y: 2, seq: 3, action: "click" },
      target: fullState.target,
    }
    expect(await validateStandard(ComputerUseRpc.methods.frame.output, frame)).toMatchObject(frame)
    expect(
      await validateStandard(ComputerUseRpc.methods.frame.output, {
        error: "No target yet. Ask the agent to open or observe an app.",
      }),
    ).toEqual({ error: "No target yet. Ask the agent to open or observe an app." })
    expect(await validateStandard(FrameSchema, {})).toEqual({})
  })

  it("parses settings, apps, resolveApp, decision enums, and event payloads", async () => {
    const settingsResponse = {
      settings: DEFAULT_SETTINGS,
      loadError: "Invalid settings JSON",
      audit: { path: "/tmp/audit.jsonl", sizeBytes: 42, enabled: true },
    }
    expect(
      await validateStandard(ComputerUseRpc.methods.settings.output, settingsResponse),
    ).toMatchObject(settingsResponse)

    const appsResponse = {
      running: [helperApp],
      policies: {
        "com.apple.TextEdit": {
          name: "TextEdit",
          policy: "allow",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
    }
    expect(
      await validateStandard(ComputerUseRpc.methods.apps.output, appsResponse),
    ).toMatchObject(appsResponse)

    expect(
      await validateStandard(ComputerUseRpc.methods.resolveApp.input, {
        path: "/Applications/TextEdit.app",
      }),
    ).toEqual({ path: "/Applications/TextEdit.app" })
    expect(
      await validateStandard(ComputerUseRpc.methods.resolveApp.output, {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
      }),
    ).toEqual({ bundleId: "com.apple.TextEdit", name: "TextEdit" })

    for (const decision of ["allow-session", "allow-always", "allow-once", "deny"]) {
      expect(
        await validateStandard(ComputerUseRpc.methods.approvalReply.input, {
          sessionID: "s1",
          approvalID: "a1",
          decision,
        }),
      ).toEqual({ sessionID: "s1", approvalID: "a1", decision })
    }
    await expect(
      validateStandard(ComputerUseRpc.methods.approvalReply.input, {
        sessionID: "s1",
        approvalID: "a1",
        decision: "allow-forever",
      }),
    ).rejects.toThrow()
    await expect(
      validateStandard(ComputerUseRpc.methods.handoffReply.input, {
        sessionID: "s1",
        handoffID: "h1",
        outcome: "maybe",
      }),
    ).rejects.toThrow()
    expect(
      await validateStandard(ComputerUseRpc.methods.handoffReply.input, {
        sessionID: "s1",
        handoffID: "h1",
        outcome: "done",
      }),
    ).toEqual({ sessionID: "s1", handoffID: "h1", outcome: "done" })
    await expect(
      validateStandard(ComputerUseRpc.methods.setPaused.input, { sessionID: "s1" }),
    ).rejects.toThrow()
    expect(
      await validateStandard(ComputerUseRpc.methods.setPaused.input, {
        sessionID: "s1",
        paused: true,
      }),
    ).toEqual({ sessionID: "s1", paused: true })
    await expect(
      validateStandard(ComputerUseRpc.methods.takeOver.input, {}),
    ).rejects.toThrow()

    expect(
      await validateStandard(ComputerUseRpc.methods.setAppPolicy.input, {
        bundleId: "com.apple.systempreferences",
        name: "System Settings",
        policy: "allow",
      }),
    ).toMatchObject({
      bundleId: "com.apple.systempreferences",
      name: "System Settings",
      policy: "allow",
    })
    await expect(
      validateStandard(ComputerUseRpc.methods.setAppPolicy.input, {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        policy: "always",
      }),
    ).rejects.toThrow()
    expect(
      await validateStandard(ComputerUseRpc.methods.setSettings.input, {
        sessionID: "s1",
        allowForeground: true,
        audit: { enabled: false },
      }),
    ).toMatchObject({ sessionID: "s1", allowForeground: true, audit: { enabled: false } })
    await expect(
      validateStandard(ComputerUseRpc.methods.setSettings.input, { enabled: "yes" }),
    ).rejects.toThrow()
    await expect(
      validateStandard(ComputerUseRpc.methods.openPermissionSettings.input, {
        which: "camera",
      }),
    ).rejects.toThrow()

    expect(
      await validateStandard((ComputerUseRpc.events as any).changed.schema, {
        sessionID: "s1",
        state: minimalState,
      }),
    ).toMatchObject({ sessionID: "s1" })
    expect(
      await validateStandard((ComputerUseRpc.events as any).activity.schema, {
        sessionID: "s1",
        active: true,
        action: "Opening TextEdit",
      }),
    ).toEqual({ sessionID: "s1", active: true, action: "Opening TextEdit" })
    expect(await validateStandard(ActivityEventSchema, {
      sessionID: "s1",
      active: false,
      action: "Paused",
    })).toEqual({ sessionID: "s1", active: false, action: "Paused" })
  })
})

describe("createRpcHandlers", () => {
  it("wires state, frame, apps, settings, resolveApp, refresh, and permissions", async () => {
    const dir = tempDir()
    const settings = new SettingsStore(join(dir, "computer-use.json"))
    await settings.load()
    const audit = new AuditLog(join(dir, "audit.jsonl"))
    const { engine, mocks, stateResult, helperStatus } = makeFakeEngine()
    const handlers = createRpcHandlers(engine, settings, audit)

    expect(Object.keys(handlers).sort()).toEqual([...expectedMethods].sort())

    expect(await handlers.state({ sessionID: "s1" })).toEqual(stateResult)
    expect(mocks.state).toHaveBeenCalledWith("s1")

    expect(await handlers.frame({ sessionID: "s1", maxWidth: 640 })).toEqual({
      jpeg: "AAAA",
      width: 100,
      height: 80,
      logicalWidth: 200,
      logicalHeight: 160,
    })
    expect(mocks.frame).toHaveBeenCalledWith("s1", 640)

    expect(await handlers.apps({})).toEqual({
      running: [helperApp],
      policies: {},
    })
    expect(mocks.runningApps).toHaveBeenCalled()

    const initialSettings = await handlers.settings({ sessionID: "s1" })
    expect(initialSettings).toEqual({
      settings: settings.get(),
      audit: { path: audit.file, sizeBytes: 0, enabled: true },
    })
    await audit.append({ type: "observe", summary: "x", outcome: "ok" })
    settings.loadError = "Invalid settings JSON"
    const sized = await handlers.settings({})
    expect(sized.loadError).toBe("Invalid settings JSON")
    expect(sized.audit.sizeBytes).toBe(statSync(audit.file).size)
    expect(sized.audit.path).toBe(audit.file)
    settings.loadError = undefined

    const appPath = join(dir, "Demo.app")
    mkdirSync(join(appPath, "Contents"), { recursive: true })
    writeFileSync(
      join(appPath, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.example.Demo</string>
<key>CFBundleDisplayName</key><string>Demo App</string>
</dict></plist>`,
    )
    expect(await handlers.resolveApp({ path: appPath })).toEqual({
      bundleId: "com.example.Demo",
      name: "Demo App",
    })

    expect(await handlers.refresh({ sessionID: "s1" })).toEqual(helperStatus)
    expect(mocks.refreshHelper).toHaveBeenCalledTimes(1)

    expect(await handlers.permissionsStatus({ sessionID: "s1" })).toEqual({
      accessibility: true,
      screenRecording: false,
    })
    expect(mocks.permissionsStatus).toHaveBeenCalledTimes(1)
    expect(await handlers.requestPermissions({})).toEqual({
      accessibility: true,
      screenRecording: true,
    })
    expect(mocks.requestPermissions).toHaveBeenCalledTimes(1)
    expect(await handlers.openPermissionSettings({ sessionID: "s1", which: "screenRecording" })).toEqual({
      ok: true,
    })
    expect(mocks.openPermissionSettings).toHaveBeenCalledWith("screenRecording")
  })

  it("passes through approval and control replies", async () => {
    const dir = tempDir()
    const settings = new SettingsStore(join(dir, "computer-use.json"))
    await settings.load()
    const audit = new AuditLog(join(dir, "audit.jsonl"))
    const { engine, mocks, stateResult } = makeFakeEngine()
    const handlers = createRpcHandlers(engine, settings, audit)

    expect(
      await handlers.approvalReply({
        sessionID: "s1",
        approvalID: "approval-1",
        decision: "allow-always",
      }),
    ).toEqual(stateResult)
    expect(mocks.approvalReply).toHaveBeenCalledWith("s1", "approval-1", "allow-always")

    expect(
      await handlers.handoffReply({ sessionID: "s1", handoffID: "handoff-1", outcome: "cancelled" }),
    ).toEqual(stateResult)
    expect(mocks.handoffReply).toHaveBeenCalledWith("s1", "handoff-1", "cancelled")

    expect(await handlers.setPaused({ sessionID: "s1", paused: true })).toEqual(stateResult)
    expect(mocks.setPaused).toHaveBeenCalledWith("s1", true)
    expect(await handlers.takeOver({ sessionID: "s1" })).toEqual(stateResult)
    expect(mocks.takeOver).toHaveBeenCalledWith("s1")
    expect(await handlers.releaseControl({ sessionID: "s1" })).toEqual(stateResult)
    expect(mocks.releaseControl).toHaveBeenCalledWith("s1")
    expect(await handlers.focusTarget({ sessionID: "s1" })).toEqual(stateResult)
    expect(mocks.focusTarget).toHaveBeenCalledWith("s1")
  })

  it("updates settings, coerces restricted app policies, removes policies, and calls engine hooks", async () => {
    const dir = tempDir()
    const settings = new SettingsStore(join(dir, "computer-use.json"))
    await settings.load()
    const audit = new AuditLog(join(dir, "audit.jsonl"))
    const { engine, mocks } = makeFakeEngine()
    const handlers = createRpcHandlers(engine, settings, audit)

    const updated = await handlers.setSettings({
      sessionID: "s1",
      allowForeground: true,
      approvalTimeoutSeconds: 5000,
      audit: { enabled: false },
    })
    expect(updated.settings.allowForeground).toBe(true)
    expect(updated.settings.approvalTimeoutSeconds).toBe(900)
    expect(updated.settings.audit.enabled).toBe(false)
    expect(settings.get()).toEqual(updated.settings)
    expect(mocks.onSettingsChanged).toHaveBeenCalledTimes(1)
    expect(await handlers.settings({})).toMatchObject({
      audit: { enabled: false },
      settings: { allowForeground: true, approvalTimeoutSeconds: 900 },
    })

    await expect(
      handlers.setSettings({ sessionID: "s1", allowForeground: "yes" as any }),
    ).rejects.toThrow(/boolean/)
    await expect(
      handlers.setSettings({ sessionID: "s1", unknown: true } as any),
    ).rejects.toThrow(/unknown property/)
    expect(mocks.onSettingsChanged).toHaveBeenCalledTimes(1)

    const restricted = await handlers.setAppPolicy({
      sessionID: "s1",
      bundleId: "com.apple.systempreferences",
      name: "System Settings",
      policy: "allow",
    })
    expect(restricted.settings.apps["com.apple.systempreferences"]?.policy).toBe("ask")
    expect(mocks.onAppPolicyChanged).toHaveBeenCalledWith("com.apple.systempreferences")

    const allowed = await handlers.setAppPolicy({
      bundleId: "com.apple.TextEdit",
      name: "TextEdit",
      policy: "allow",
    })
    expect(allowed.settings.apps["com.apple.TextEdit"]?.policy).toBe("allow")
    expect(mocks.onAppPolicyChanged).toHaveBeenLastCalledWith("com.apple.TextEdit")
    expect(await handlers.apps({})).toMatchObject({
      policies: {
        "com.apple.TextEdit": { name: "TextEdit", policy: "allow" },
      },
    })

    const removed = await handlers.removeAppPolicy({
      sessionID: "s1",
      bundleId: "com.apple.TextEdit",
    })
    expect(removed.settings.apps["com.apple.TextEdit"]).toBeUndefined()
    expect(mocks.onAppPolicyChanged).toHaveBeenLastCalledWith("com.apple.TextEdit")

    await expect(
      handlers.setAppPolicy({
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        policy: "sometimes" as any,
      }),
    ).rejects.toThrow(/policy/)
  })
})
