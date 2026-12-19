import { createRequire } from "node:module"
import { describe, expect, it, vi } from "vitest"

const requireGui = createRequire(import.meta.url)
const settingsState = requireGui("../gui/settings-state.js") as any
const settingsPage = requireGui("../gui/settings-page.js") as any

const BASE_SETTINGS = {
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

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

function helperStatus(overrides: Record<string, any> = {}) {
  return {
    ready: true,
    version: "0.1.0",
    permissions: { accessibility: true, screenRecording: false },
    ...overrides,
  }
}

function sessionState(overrides: Record<string, any> = {}) {
  return {
    enabled: true,
    paused: false,
    helper: helperStatus(),
    settings: {
      allowForeground: false,
      showOverlay: true,
      confirmRisky: true,
      confirmAllActions: false,
      approvalTimeoutSeconds: 180,
    },
    phase: "idle",
    activity: [],
    ...overrides,
  }
}

function makeHandlers() {
  const server: any = {
    settings: clone(BASE_SETTINGS),
    running: [
      {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        pid: 321,
        processStartIdentity: "start-1",
        active: true,
        hidden: false,
        windowIds: [1],
      },
    ],
    helper: helperStatus(),
  }
  const handlers: Record<string, any> = {
    settings: vi.fn(async () => ({
      settings: clone(server.settings),
      audit: { path: "/tmp/audit.jsonl", sizeBytes: 2048, enabled: true },
    })),
    apps: vi.fn(async () => ({
      running: clone(server.running),
      policies: clone(server.settings.apps),
    })),
    state: vi.fn(async () => sessionState({ helper: clone(server.helper) })),
    setSettings: vi.fn(async (input: any) => {
      server.settings = {
        ...server.settings,
        ...input,
        audit: { ...server.settings.audit, ...(input.audit || {}) },
      }
      return { settings: clone(server.settings) }
    }),
    setAppPolicy: vi.fn(async (input: any) => {
      server.settings = {
        ...server.settings,
        apps: {
          ...server.settings.apps,
          [input.bundleId]: {
            name: input.name,
            policy: input.policy,
            updatedAt: "2026-12-19T00:00:00.000Z",
          },
        },
      }
      return { settings: clone(server.settings) }
    }),
    removeAppPolicy: vi.fn(async (input: any) => {
      const apps = { ...server.settings.apps }
      delete apps[input.bundleId]
      server.settings = { ...server.settings, apps }
      return { settings: clone(server.settings) }
    }),
    resolveApp: vi.fn(async () => ({ bundleId: "com.apple.Safari", name: "Safari" })),
    requestPermissions: vi.fn(async () => ({ accessibility: true, screenRecording: false })),
    openPermissionSettings: vi.fn(async () => ({ ok: true })),
    refresh: vi.fn(async () => clone(server.helper)),
  }
  return { handlers, server }
}

function makeEnv(
  options: {
    handlers?: Record<string, any>
    Workspace?: any
    ctx?: any
  } = {},
) {
  const calls: any[] = []
  const handlers = options.handlers || {}
  const env: any = {
    disposed: false,
    redraws: 0,
    redraw() {
      env.redraws += 1
    },
    changed: { Version: () => env.redraws },
    I18n: { Locale: () => ({ id: "en" }) },
    rpc: async (method: string, input: any) => {
      calls.push([method, input === undefined ? undefined : clone(input)])
      const handler = handlers[method]
      if (typeof handler === "function") return await handler(input, calls)
      throw new Error(`unexpected RPC: ${method}`)
    },
    Workspace: options.Workspace,
    ctx: options.ctx,
  }
  return { env, calls, handlers }
}

describe("gui settings pure helpers", () => {
  it("builds policy options and labels with restricted apps asking or denying only", () => {
    const restrictedOptions = [
      { value: "ask", label: "Ask" },
      { value: "deny", label: "Deny" },
    ]
    expect(settingsState.policyOptions("com.apple.systempreferences")).toEqual(restrictedOptions)
    expect(settingsState.policyOptions(true)).toEqual(restrictedOptions)
    expect(settingsState.policyOptions("com.apple.TextEdit")).toEqual([
      { value: "ask", label: "Ask" },
      { value: "allow", label: "Allow" },
      { value: "deny", label: "Deny" },
    ])
    expect(settingsState.policyOptions(false).map((option: any) => option.value)).toEqual([
      "ask",
      "allow",
      "deny",
    ])
    expect(settingsState.policyLabel("allow")).toBe("Allow")
    expect(settingsState.policyLabel("deny")).toBe("Deny")
    expect(settingsState.policyLabel("ask")).toBe("Ask")
    expect(settingsState.policyLabel(undefined)).toBe("Ask")
    expect(settingsState.restrictedNote("com.apple.systempreferences")).toBe(
      "Always asks per action",
    )
    expect(settingsState.restrictedNote("com.apple.Terminal")).toBe("Always asks per action")
    expect(settingsState.restrictedNote("com.apple.TextEdit")).toBe("")
  })

  it("merges running apps and saved policies into restricted, sorted, deduped rows", () => {
    const running = [
      {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        pid: 123,
        active: true,
        hidden: false,
      },
      {
        bundleId: "com.apple.systempreferences",
        name: "System Settings",
        pid: 456,
        active: false,
        hidden: false,
      },
    ]
    const policies = {
      "com.apple.TextEdit": {
        name: "TextEdit",
        policy: "allow",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      "com.apple.systempreferences": {
        name: "System Settings",
        policy: "allow",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      "com.example.Saved": {
        name: "Saved App",
        policy: "deny",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      "com.example.Alpha": {
        name: "Alpha App",
        policy: "ask",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
    }
    const rows = settingsState.appRows(running, policies)
    expect(rows.map((row: any) => row.bundleId)).toEqual([
      "com.apple.systempreferences",
      "com.apple.TextEdit",
      "com.example.Alpha",
      "com.example.Saved",
    ])
    expect(rows).toHaveLength(4)
    const textEdit = rows.find((row: any) => row.bundleId === "com.apple.TextEdit")
    expect(textEdit).toMatchObject({
      name: "TextEdit",
      policy: "allow",
      running: true,
      pid: 123,
      active: true,
      hidden: false,
      restricted: false,
      restrictedNote: "",
      saved: true,
    })
    const settings = rows.find(
      (row: any) => row.bundleId === "com.apple.systempreferences",
    )
    expect(settings).toMatchObject({
      policy: "ask",
      running: true,
      pid: 456,
      active: false,
      restricted: true,
      restrictedNote: "Always asks per action",
      saved: true,
    })
    const saved = rows.find((row: any) => row.bundleId === "com.example.Saved")
    expect(saved).toMatchObject({
      name: "Saved App",
      policy: "deny",
      running: false,
      restricted: false,
      saved: true,
    })
    expect(saved.pid).toBeUndefined()

    const custom = settingsState.appRows(
      [{ bundleId: "com.example.Custom", name: "Custom", pid: 1 }],
      {
        "com.example.Custom": {
          name: "Custom",
          policy: "allow",
          updatedAt: "2026-12-19T00:00:00.000Z",
        },
      },
      ["com.example.Custom"],
    )
    expect(custom).toHaveLength(1)
    expect(custom[0]).toMatchObject({
      policy: "ask",
      restricted: true,
      restrictedNote: "Always asks per action",
    })

    expect(settingsState.appRows(undefined, undefined)).toEqual([])
    expect(settingsState.appRows(null, "bad")).toEqual([])
  })

  it("builds a permissions checklist with actions for missing grants and a missing helper", () => {
    const ready = settingsState.permissionsChecklist({
      ready: true,
      permissions: { accessibility: true, screenRecording: false },
    })
    expect(ready).toHaveLength(2)
    expect(ready[0]).toMatchObject({
      id: "accessibility",
      title: "Accessibility",
      status: "granted",
      ok: true,
      actions: [],
    })
    expect(ready[0].detail).toBe("Granted")
    expect(ready[1]).toMatchObject({
      id: "screenRecording",
      title: "Screen Recording",
      status: "missing",
      ok: false,
      which: "screenRecording",
    })
    expect(ready[1].detail).toContain("Screen & System Audio Recording")
    expect(
      ready[1].actions.map((action: any) => [action.id, action.label, action.rpc]),
    ).toEqual([
      ["request", "Request", "requestPermissions"],
      ["openSettings", "Open System Settings", "openPermissionSettings"],
    ])
    expect(ready[1].actions[1].which).toBe("screenRecording")

    const missing = settingsState.permissionsChecklist({
      ready: false,
      error: "helper build failed",
      permissions: { accessibility: false, screenRecording: false },
    })
    expect(missing).toHaveLength(1)
    expect(missing[0]).toMatchObject({
      id: "helper",
      status: "error",
      ok: false,
      detail: "helper build failed",
    })
    expect(missing[0].actions).toEqual([
      { id: "refresh", label: "Recheck", rpc: "refresh" },
    ])

    const absent = settingsState.permissionsChecklist(undefined)
    expect(absent).toHaveLength(1)
    expect(absent[0]).toMatchObject({ id: "helper", status: "missing", ok: false })
    expect(absent[0].detail).toContain("not built")
  })

  it("validates app picker paths and detects dirty settings patches", () => {
    expect(settingsState.validatePickerPath("/Applications/Safari.app")).toBe(
      "/Applications/Safari.app",
    )
    expect(settingsState.validatePickerPath("  /Applications/Safari.app/  ")).toBe(
      "/Applications/Safari.app",
    )
    expect(settingsState.validatePickerPath("/Applications/Safari.APP")).toBe(
      "/Applications/Safari.APP",
    )
    expect(() => settingsState.validatePickerPath("")).toThrow(/app bundle/)
    expect(() => settingsState.validatePickerPath("   ")).toThrow()
    expect(() => settingsState.validatePickerPath("/Applications/Safari")).toThrow(/\.app/)
    expect(() => settingsState.validatePickerPath(undefined)).toThrow()

    expect(settingsState.settingsDirty(null)).toBe(false)
    expect(settingsState.settingsDirty({})).toBe(false)
    expect(settingsState.settingsDirty({ audit: {} })).toBe(false)
    expect(settingsState.settingsDirty({ unknown: 1 })).toBe(false)
    expect(settingsState.settingsDirty({ allowForeground: false })).toBe(true)
    expect(settingsState.settingsDirty({ enabled: false })).toBe(true)
    expect(settingsState.settingsDirty({ audit: { enabled: false } })).toBe(true)
  })
})

describe("gui settings page controller", () => {
  it("refresh loads settings, apps, audit, and helper state in parallel RPC calls", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)

    const result = await page.refresh()

    expect(result).toBe(page.state)
    expect(calls).toEqual([
      ["settings", {}],
      ["apps", {}],
      ["state", { sessionID: "settings" }],
    ])
    expect(page.state.loaded).toBe(true)
    expect(page.state.started).toBe(true)
    expect(page.state.loading).toBe(false)
    expect(page.state.settings).toMatchObject({
      enabled: true,
      allowForeground: false,
      confirmRisky: true,
      confirmAllActions: false,
      showOverlay: true,
      approvalTimeoutSeconds: 180,
      audit: { enabled: true },
    })
    expect(page.state.running).toEqual([
      {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        pid: 321,
        processStartIdentity: "start-1",
        active: true,
        hidden: false,
        windowIds: [1],
      },
    ])
    expect(page.state.policies).toEqual({})
    expect(page.state.audit).toEqual({
      path: "/tmp/audit.jsonl",
      sizeBytes: 2048,
      enabled: true,
    })
    expect(page.state.helper).toMatchObject({
      ready: true,
      version: "0.1.0",
      permissions: { accessibility: true, screenRecording: false },
    })
    expect(page.state.error).toBeUndefined()
    expect(page.state.loadError).toBeUndefined()
  })

  it("refresh records load errors and reports RPC failures without marking loaded", async () => {
    const { handlers } = makeHandlers()
    handlers.settings = vi.fn(async () => ({
      settings: { ...clone(BASE_SETTINGS), enabled: false },
      loadError: "config file is not valid JSON",
      audit: { path: "/tmp/audit.jsonl", sizeBytes: 0, enabled: true },
    }))
    const { env } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    expect(page.state.loadError).toBe("config file is not valid JSON")
    expect(page.state.settings.enabled).toBe(false)

    const failing = makeHandlers()
    failing.handlers.settings = vi.fn(async () => {
      throw new Error("settings unavailable")
    })
    const failedEnv = makeEnv({ handlers: failing.handlers })
    const failedPage = settingsPage.create(failedEnv.env)
    await failedPage.refresh()
    expect(failedPage.state.error).toBe("settings unavailable")
    expect(failedPage.state.loaded).toBe(false)
    expect(failedPage.state.loading).toBe(false)
    expect(failedPage.state.started).toBe(false)
  })

  it("sends only the changed setting patch and applies the returned settings", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    calls.length = 0

    const changes: Array<[string, boolean]> = [
      ["allowForeground", true],
      ["confirmRisky", false],
      ["confirmAllActions", true],
      ["showOverlay", false],
      ["enabled", false],
    ]
    for (const [field, value] of changes) {
      const result = await page.applyPatch({ [field]: value })
      expect(result).toBe(page.state)
      const last = calls[calls.length - 1]
      expect(last).toEqual(["setSettings", { [field]: value }])
      expect(Object.keys(last[1])).toEqual([field])
      expect(page.state.settings[field]).toBe(value)
      expect(page.state.saving).toBe(false)
      expect(page.state.error).toBeUndefined()
    }
    expect(calls.filter(([method]) => method === "setSettings")).toHaveLength(changes.length)

    const before = calls.length
    await page.applyPatch({})
    await page.applyPatch({ unknown: true })
    expect(calls).toHaveLength(before)

    await page.setSetting("allowForeground", false)
    expect(calls[calls.length - 1]).toEqual(["setSettings", { allowForeground: false }])
    expect(page.state.settings.allowForeground).toBe(false)
  })

  it("loads before the first mutation when the page has not refreshed yet", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.setSetting("confirmRisky", false)
    expect(calls.map(([method]) => method)).toEqual([
      "settings",
      "apps",
      "state",
      "setSettings",
    ])
    expect(page.state.settings.confirmRisky).toBe(false)
    expect(page.state.error).toBeUndefined()
  })

  it("rolls back optimistic setting changes and reports RPC errors", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    calls.length = 0

    handlers.setSettings = vi.fn(async () => {
      expect(page.state.settings.confirmRisky).toBe(false)
      expect(page.state.saving).toBe(true)
      throw new Error("settings write failed")
    })
    await page.setSetting("confirmRisky", false)
    expect(page.state.settings.confirmRisky).toBe(true)
    expect(page.state.saving).toBe(false)
    expect(page.state.error).toBe("settings write failed")
    expect(calls[calls.length - 1]).toEqual(["setSettings", { confirmRisky: false }])

    handlers.setSettings = vi.fn(async (input: any) => ({
      settings: { ...clone(BASE_SETTINGS), ...input },
    }))
    await page.setSetting("confirmRisky", false)
    expect(page.state.settings.confirmRisky).toBe(false)
    expect(page.state.error).toBeUndefined()
  })

  it("updates app policy via RPC, updates from the settings response, and rolls back errors", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    calls.length = 0

    await page.setAppPolicy("com.apple.TextEdit", "TextEdit", "allow")
    expect(calls[calls.length - 1]).toEqual([
      "setAppPolicy",
      { bundleId: "com.apple.TextEdit", name: "TextEdit", policy: "allow" },
    ])
    expect(page.state.policies["com.apple.TextEdit"]).toMatchObject({
      name: "TextEdit",
      policy: "allow",
    })
    expect(page.state.settings.apps["com.apple.TextEdit"]).toMatchObject({ policy: "allow" })
    expect(page.state.saving).toBe(false)
    expect(page.state.error).toBeUndefined()

    const previousSettings = page.state.settings
    const previousPolicies = page.state.policies
    handlers.setAppPolicy = vi.fn(async () => {
      expect(page.state.policies["com.apple.TextEdit"].policy).toBe("deny")
      throw new Error("policy failed")
    })
    await page.setAppPolicy("com.apple.TextEdit", "TextEdit", "deny")
    expect(page.state.error).toBe("policy failed")
    expect(page.state.settings).toBe(previousSettings)
    expect(page.state.policies).toBe(previousPolicies)
    expect(page.state.policies["com.apple.TextEdit"].policy).toBe("allow")
    expect(page.state.saving).toBe(false)

    const beforeRemove = calls.length
    await page.removeAppPolicy("com.apple.TextEdit")
    expect(calls.slice(beforeRemove)).toEqual([
      ["removeAppPolicy", { bundleId: "com.apple.TextEdit" }],
    ])
    expect(page.state.policies["com.apple.TextEdit"]).toBeUndefined()
    expect(page.state.settings.apps["com.apple.TextEdit"]).toBeUndefined()
    expect(page.state.error).toBeUndefined()
  })

  it("rolls back removed app policies on error", async () => {
    const { handlers, server } = makeHandlers()
    server.settings.apps["com.example.Saved"] = {
      name: "Saved App",
      policy: "deny",
      updatedAt: "2026-12-19T00:00:00.000Z",
    }
    const { env } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    expect(page.state.policies["com.example.Saved"]).toBeDefined()
    const previousPolicies = page.state.policies
    handlers.removeAppPolicy = vi.fn(async () => {
      throw new Error("remove failed")
    })
    await page.removeAppPolicy("com.example.Saved")
    expect(page.state.error).toBe("remove failed")
    expect(page.state.policies).toBe(previousPolicies)
    expect(page.state.policies["com.example.Saved"].policy).toBe("deny")
    expect(page.state.saving).toBe(false)
  })

  it("requests permissions, shows a System Settings note, reloads, and opens permission panes", async () => {
    const { handlers, server } = makeHandlers()
    server.helper = {
      ready: true,
      version: "0.1.0",
      permissions: { accessibility: false, screenRecording: false },
    }
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    expect(page.state.helper.permissions).toEqual({
      accessibility: false,
      screenRecording: false,
    })
    calls.length = 0

    handlers.requestPermissions = vi.fn(async () => {
      server.helper = {
        ready: true,
        version: "0.1.0",
        permissions: { accessibility: true, screenRecording: false },
      }
      return { accessibility: true, screenRecording: false }
    })
    await page.requestPermissions()
    expect(calls.map(([method]) => method)).toEqual([
      "requestPermissions",
      "settings",
      "apps",
      "state",
    ])
    expect(calls[0][1]).toEqual({})
    expect(page.state.helper.permissions).toEqual({
      accessibility: true,
      screenRecording: false,
    })
    expect(page.state.note).toContain("System Settings")
    expect(page.state.saving).toBe(false)
    expect(page.state.error).toBeUndefined()

    calls.length = 0
    await page.openPermissionSettings("screenRecording")
    expect(calls).toEqual([["openPermissionSettings", { which: "screenRecording" }]])
    await page.openPermissionSettings("bogus")
    expect(calls).toHaveLength(1)

    handlers.requestPermissions = vi.fn(async () => {
      throw new Error("permission prompt failed")
    })
    await page.requestPermissions()
    expect(page.state.error).toBe("permission prompt failed")
    expect(page.state.saving).toBe(false)

    handlers.openPermissionSettings = vi.fn(async () => {
      throw new Error("no settings")
    })
    await page.openPermissionSettings("accessibility")
    expect(page.state.error).toBe("no settings")
  })

  it("rechecks the helper through refresh RPC and reloads settings state", async () => {
    const { handlers, server } = makeHandlers()
    server.helper = {
      ready: false,
      error: "helper not built",
      permissions: { accessibility: false, screenRecording: false },
    }
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    expect(page.state.helper.ready).toBe(false)
    calls.length = 0

    handlers.refresh = vi.fn(async () => {
      server.helper = helperStatus()
      return clone(server.helper)
    })
    await page.recheck()
    expect(calls).toEqual([
      ["refresh", {}],
      ["settings", {}],
      ["apps", {}],
      ["state", { sessionID: "settings" }],
    ])
    expect(page.state.helper.ready).toBe(true)
    expect(page.state.helper.permissions).toEqual({
      accessibility: true,
      screenRecording: false,
    })
    expect(page.state.loading).toBe(false)
    expect(page.state.error).toBeUndefined()

    handlers.refresh = vi.fn(async () => {
      throw new Error("build failed")
    })
    await page.recheck()
    expect(page.state.error).toBe("build failed")
    expect(page.state.loading).toBe(false)
  })

  it("adds an app from a picked path by resolving it and saving an ask policy", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)
    await page.refresh()
    calls.length = 0

    await page.pickApp("  /Applications/Safari.app/ ")
    expect(calls).toEqual([
      ["resolveApp", { path: "/Applications/Safari.app" }],
      ["setAppPolicy", { bundleId: "com.apple.Safari", name: "Safari", policy: "ask" }],
    ])
    expect(page.state.policies["com.apple.Safari"]).toMatchObject({
      name: "Safari",
      policy: "ask",
    })
    expect(page.state.settings.apps["com.apple.Safari"]).toMatchObject({
      name: "Safari",
      policy: "ask",
    })
    expect(page.state.addOpen).toBe(false)
    expect(page.state.adding).toBe(false)
    expect(page.state.error).toBeUndefined()

    const before = calls.length
    await page.pickApp("/Applications/Safari")
    expect(calls).toHaveLength(before)
    expect(page.state.error).toContain(".app")
    expect(page.state.adding).toBe(false)

    handlers.resolveApp = vi.fn(async () => {
      throw new Error("not an app bundle")
    })
    await page.pickApp("/Applications/Nope.app")
    expect(calls[calls.length - 1]).toEqual([
      "resolveApp",
      { path: "/Applications/Nope.app" },
    ])
    expect(page.state.error).toBe("not an app bundle")
    expect(page.state.adding).toBe(false)
  })

  it("uses Workspace.PickFileAsync when available and handles cancel and errors", async () => {
    const { handlers } = makeHandlers()
    const pickFile = vi.fn(async () => ["/Applications/Safari.app"])
    const { env, calls } = makeEnv({
      handlers,
      Workspace: { PickFileAsync: pickFile },
    })
    const page = settingsPage.create(env)
    await page.refresh()
    calls.length = 0

    await page.addAppFromPicker()
    expect(pickFile).toHaveBeenCalledWith({ title: "Choose an app", multiple: false })
    expect(calls).toEqual([
      ["resolveApp", { path: "/Applications/Safari.app" }],
      ["setAppPolicy", { bundleId: "com.apple.Safari", name: "Safari", policy: "ask" }],
    ])
    expect(page.state.policies["com.apple.Safari"].policy).toBe("ask")
    expect(page.state.adding).toBe(false)

    calls.length = 0
    pickFile.mockResolvedValueOnce([])
    await page.addAppFromPicker()
    expect(calls).toEqual([])
    expect(page.state.addOpen).toBe(false)
    expect(page.state.adding).toBe(false)
    expect(page.state.error).toBeUndefined()

    pickFile.mockRejectedValueOnce(new Error("picker unavailable"))
    await page.addAppFromPicker()
    expect(page.state.error).toBe("picker unavailable")
    expect(page.state.adding).toBe(false)
  })

  it("falls back to an inline editor when no workspace picker is available", async () => {
    const { handlers } = makeHandlers()
    const editor = {
      text: "",
      focused: false,
      version: 0,
      Text() {
        return this.text
      },
      SetText(value: string) {
        this.text = value
        this.version += 1
      },
      Version() {
        return this.version
      },
      Focus() {
        this.focused = true
      },
    }
    const { env, calls } = makeEnv({
      handlers,
      ctx: { CreateEditor: () => editor },
    })
    const page = settingsPage.create(env)
    await page.refresh()
    calls.length = 0

    await page.addAppFromPicker()
    expect(page.state.addOpen).toBe(true)
    expect(editor.focused).toBe(true)
    expect(calls).toEqual([])

    editor.SetText("/Applications/Safari.app")
    await page.submitTypedApp()
    expect(calls).toEqual([
      ["resolveApp", { path: "/Applications/Safari.app" }],
      ["setAppPolicy", { bundleId: "com.apple.Safari", name: "Safari", policy: "ask" }],
    ])
    expect(page.state.addOpen).toBe(false)
    expect(page.state.error).toBeUndefined()

    page.openAddApp()
    expect(page.state.addOpen).toBe(true)
    page.closeAddApp()
    expect(page.state.addOpen).toBe(false)
  })

  it("refetches on changed events only after loading and stops after dispose", async () => {
    const { handlers } = makeHandlers()
    const { env, calls } = makeEnv({ handlers })
    const page = settingsPage.create(env)

    await page.onChanged()
    expect(calls).toEqual([])

    await page.refresh()
    calls.length = 0
    await page.onChanged()
    expect(calls).toEqual([
      ["settings", {}],
      ["apps", {}],
      ["state", { sessionID: "settings" }],
    ])

    page.dispose()
    page.dispose()
    calls.length = 0
    await page.onChanged()
    expect(calls).toEqual([])
  })
})
