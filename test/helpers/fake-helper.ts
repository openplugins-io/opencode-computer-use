import {
  HelperError,
  type HelperActResult,
  type HelperApp,
  type HelperCursor,
  type HelperElement,
  type HelperFrame,
  type HelperObservation,
  type HelperPing,
  type HelperPort,
  type HelperPreflight,
  type HelperPreflightTarget,
  type HelperTarget,
  type ResolvedApp,
} from "../../src/helper-protocol"

export type FakeHandler = (params: any, helper: FakeHelper, callIndex: number) => unknown | Promise<unknown>

let observationSequence = 0
let preflightSequence = 0
let cursorSequence = 0

export const TEXTEDIT: ResolvedApp = {
  bundleId: "com.apple.TextEdit",
  name: "TextEdit",
  running: true,
  pid: 100,
  processStartIdentity: "100:1",
  appPath: "/System/Applications/TextEdit.app",
}

export const SYSTEM_SETTINGS: ResolvedApp = {
  bundleId: "com.apple.systempreferences",
  name: "System Settings",
  running: true,
  pid: 200,
  processStartIdentity: "200:1",
  appPath: "/System/Applications/System Settings.app",
}

export function makeElement(overrides: Partial<HelperElement> = {}): HelperElement {
  return {
    ref: "e1",
    role: "AXButton",
    label: "Save",
    identifier: "save",
    secure: false,
    enabled: true,
    focused: false,
    selected: false,
    offscreen: false,
    actions: ["AXPress"],
    frame: { x: 10, y: 10, width: 80, height: 30 },
    depth: 0,
    ...overrides,
  }
}

export function makeTarget(overrides: Partial<HelperTarget> = {}): HelperTarget {
  return {
    bundleId: "com.apple.TextEdit",
    appName: "TextEdit",
    pid: 100,
    processStartIdentity: "100:1",
    windowId: 501,
    title: "Document",
    logicalWidth: 800,
    logicalHeight: 600,
    originX: 10,
    originY: 20,
    scale: 2,
    ...overrides,
  }
}

export function makeObservation(overrides: Partial<HelperObservation> = {}): HelperObservation {
  observationSequence += 1
  const element = makeElement()
  return {
    snapshotId: `snap-${observationSequence}`,
    target: makeTarget(),
    treeText: 'e1  button  "Save"  [enabled, AXPress]',
    elements: [element],
    truncated: false,
    omitted: 0,
    secureFieldFocused: false,
    hasSecureFields: false,
    systemDialog: false,
    ...overrides,
  }
}

export function makeTargetDescriptor(overrides: Partial<HelperPreflightTarget> = {}): HelperPreflightTarget {
  return {
    ref: "e1",
    role: "AXButton",
    label: "Save",
    title: "Save",
    identifier: "save",
    secure: false,
    enabled: true,
    frame: { x: 10, y: 10, width: 80, height: 30 },
    ...overrides,
  }
}

export function makePreflight(overrides: Partial<HelperPreflight> = {}): HelperPreflight {
  preflightSequence += 1
  return {
    preflightId: `pf-${preflightSequence}`,
    resolved: true,
    targets: [makeTargetDescriptor()],
    focus: makeTargetDescriptor({
      ref: undefined,
      role: "AXTextField",
      label: "Name",
      title: "Name",
      identifier: "name",
      valueSummary: "draft",
    }),
    windowFlags: { secureFieldFocused: false, hasSecureFields: false, systemDialog: false },
    windowTitle: "Document",
    ...overrides,
  }
}

export function makeActResult(overrides: Partial<HelperActResult> = {}): HelperActResult {
  cursorSequence += 1
  return {
    ok: true,
    cursor: { x: 50, y: 25, seq: cursorSequence, action: "click" },
    ...overrides,
  }
}

export function makeCursor(overrides: Partial<HelperCursor> = {}): HelperCursor {
  cursorSequence += 1
  return { x: 50, y: 25, seq: cursorSequence, action: "click", ...overrides }
}

export function makeFrame(overrides: Partial<HelperFrame> = {}): HelperFrame {
  return {
    jpegBase64: "/9j/FAKE",
    width: 480,
    height: 360,
    logicalWidth: 800,
    logicalHeight: 600,
    cursor: makeCursor(),
    ...overrides,
  }
}

export function makePing(overrides: Partial<HelperPing> = {}): HelperPing {
  return {
    version: "0.1.0",
    build: "build-1",
    pid: 4242,
    uptimeSeconds: 12,
    permissions: { accessibility: true, screenRecording: true },
    ...overrides,
  }
}

export function makeApp(overrides: Partial<HelperApp> = {}): HelperApp {
  return {
    bundleId: "com.apple.TextEdit",
    name: "TextEdit",
    pid: 100,
    processStartIdentity: "100:1",
    active: true,
    hidden: false,
    windowIds: [501],
    ...overrides,
  }
}

export class FakeHelper implements HelperPort {
  readonly calls: Array<{ method: string; params: any }> = []
  readonly leases = new Map<string, any>()
  private readonly handlers = new Map<string, FakeHandler>()

  on(method: string, handler: FakeHandler): void {
    this.handlers.set(method, handler)
  }

  off(method: string): void {
    this.handlers.delete(method)
  }

  callsFor(method: string): any[] {
    return this.calls.filter((call) => call.method === method).map((call) => call.params)
  }

  clearCalls(): void {
    this.calls.length = 0
  }

  forgetLeases(): void {
    this.leases.clear()
  }

  resolveAppSync(spec: string): ResolvedApp {
    const value = String(spec ?? "").trim()
    if (!value || value === "Missing") {
      throw new HelperError("app_not_found", `Could not resolve app: ${spec}`)
    }
    if (
      value === "TextEdit" ||
      value === "com.apple.TextEdit" ||
      value === TEXTEDIT.appPath ||
      value.endsWith("/TextEdit.app")
    ) {
      return { ...TEXTEDIT }
    }
    if (
      value === "System Settings" ||
      value === "com.apple.systempreferences" ||
      value === SYSTEM_SETTINGS.appPath ||
      value.endsWith("/System Settings.app")
    ) {
      return { ...SYSTEM_SETTINGS }
    }
    if (
      value === "Terminal" ||
      value === "com.apple.Terminal" ||
      value.endsWith("/Terminal.app")
    ) {
      return {
        bundleId: "com.apple.Terminal",
        name: "Terminal",
        running: true,
        pid: 300,
        processStartIdentity: "300:1",
        appPath: "/System/Applications/Utilities/Terminal.app",
      }
    }
    if (value.startsWith("/") || value.startsWith("~") || value.toLowerCase().endsWith(".app")) {
      const base = value.split("/").filter(Boolean).pop()?.replace(/\.app$/i, "") || "App"
      const cleaned = base.replace(/[-_]+/g, " ")
      const name = cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
      return {
        bundleId: `com.example.${base.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        name,
        running: true,
        pid: 100,
        processStartIdentity: "100:1",
        appPath: value,
      }
    }
    const bundleId = value.includes(".") ? value : `com.example.${value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
    const name = value.includes(".") ? value.split(".").pop() || value : value
    return {
      bundleId,
      name: name.charAt(0).toUpperCase() + name.slice(1),
      running: true,
      pid: 400,
      processStartIdentity: "400:1",
      appPath: `/Applications/${name}.app`,
    }
  }

  private defaultResult(method: string, params: any): unknown {
    switch (method) {
      case "ping":
        return makePing()
      case "permissions.status":
      case "permissions.request":
        return { accessibility: true, screenRecording: true }
      case "permissions.openSettings":
        return { ok: true }
      case "apps.list":
        return {
          apps: [
            makeApp(),
            makeApp({
              bundleId: "com.apple.systempreferences",
              name: "System Settings",
              pid: 200,
              processStartIdentity: "200:1",
              windowIds: [601],
              active: false,
            }),
          ],
        }
      case "app.resolve":
        return this.resolveAppSync(params.app)
      case "app.open": {
        const resolved = this.resolveAppSync(params.app)
        const target = {
          pid: resolved.pid ?? 100,
          processStartIdentity: resolved.processStartIdentity ?? "100:1",
          bundleId: resolved.bundleId,
          appName: resolved.name,
          windowId: 501,
          windowTitle: "Document",
          windowBounds: { x: 10, y: 20, width: 800, height: 600 },
          scale: 2,
        }
        this.leases.set(params.lease, target)
        return target
      }
      case "app.activate":
        return { ok: true }
      case "observe": {
        let app: ResolvedApp | undefined
        if (params.app) {
          try {
            app = this.resolveAppSync(params.app)
          } catch {
            app = undefined
          }
        }
        const lease = this.leases.get(params.lease)
        const bundleId = app?.bundleId ?? lease?.bundleId ?? TEXTEDIT.bundleId
        const appName = app?.name ?? lease?.appName ?? TEXTEDIT.name
        const windowId = typeof params.window === "string" && /^\d+$/.test(params.window) ? Number(params.window) : 501
        const target = makeTarget({
          bundleId,
          appName,
          pid: app?.pid ?? lease?.pid ?? 100,
          processStartIdentity: app?.processStartIdentity ?? lease?.processStartIdentity ?? "100:1",
          windowId,
          title: "Document",
        })
        this.leases.set(params.lease, {
          pid: target.pid,
          processStartIdentity: target.processStartIdentity,
          bundleId: target.bundleId,
          appName: target.appName,
          windowId: target.windowId,
          windowTitle: target.title,
          windowBounds: { x: target.originX, y: target.originY, width: target.logicalWidth, height: target.logicalHeight },
          scale: target.scale,
        })
        return makeObservation({ target })
      }
      case "preflight":
        return makePreflight()
      case "act":
        return makeActResult()
      case "frame":
        return makeFrame()
      case "overlay.configure":
      case "release":
      case "shutdown":
        return { ok: true }
      default:
        throw new HelperError("method_not_found", `Unknown helper method: ${method}`)
    }
  }

  async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const normalized = params ?? {}
    this.calls.push({ method, params: normalized })
    const handler = this.handlers.get(method)
    if (handler) {
      const callIndex = this.calls.filter((call) => call.method === method).length - 1
      return (await handler(normalized, this, callIndex)) as T
    }
    return this.defaultResult(method, normalized) as T
  }
}
