import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { EngineError } from "../src/errors"
import { HelperError } from "../src/helper-protocol"
import { makePing, makeObservation, makeTarget, TEXTEDIT } from "./helpers/fake-helper"
import {
  cleanupHarnesses,
  makeHarness,
  observationWithImage,
  openApproved,
  SAMPLE_IMAGE,
  waitForPending,
} from "./helpers/harness"

afterEach(async () => {
  await cleanupHarnesses()
})

describe("ComputerEngine app access and status", () => {
  it("rejects open/observe/act when disabled while status and apps still work", async () => {
    const h = await makeHarness({ settings: { enabled: false } })
    await h.settings.setAppPolicy("com.apple.TextEdit", "TextEdit", "allow")
    await h.settings.setAppPolicy("com.example.Slack", "Slack", "deny")
    h.engine.state("s1")

    await expect(h.engine.open("s1", { app: "TextEdit" })).rejects.toMatchObject({
      code: "disabled",
    })
    await expect(h.engine.open("s1", { app: "TextEdit" })).rejects.toBeInstanceOf(EngineError)
    await expect(h.engine.observe("s1", {})).rejects.toMatchObject({ code: "disabled" })
    await expect(
      h.engine.act("s1", { actions: [{ type: "click", ref: "e1" }] }),
    ).rejects.toMatchObject({ code: "disabled" })

    const status = await h.engine.status("s1")
    expect(status.text).toContain("Computer use: disabled in Settings.")
    expect(status.text).toContain("Helper: ready")
    expect(status.text).toContain("Permissions: Accessibility granted; Screen Recording granted.")
    expect(h.helper.callsFor("ping")).toHaveLength(1)

    const apps = await h.engine.apps("s1")
    expect(apps.text).toContain(
      "- TextEdit (com.apple.TextEdit) — policy: allow — running (pid 100, active)",
    )
    expect(apps.text).toContain(
      "- System Settings (com.apple.systempreferences) — policy: ask — running (pid 200)",
    )
    expect(apps.text).toContain("- Slack (com.example.Slack) — policy: deny — not running")
    expect(h.helper.callsFor("apps.list")).toHaveLength(1)
  })

  it("resolves first, waits for app-access approval, and does not read or open before approval", async () => {
    const h = await makeHarness()
    h.helper.on("observe", () => observationWithImage())
    const states: string[] = []
    const activities: string[] = []
    h.engine.onStateChange = (_sessionID, state) => states.push(state.phase)
    h.engine.onActivity = (_sessionID, _active, action) => activities.push(action)

    const promise = h.engine.open("s1", { app: "TextEdit" })
    const pending = await waitForPending(h.engine, "s1", "app-access")

    expect(h.helper.callsFor("app.resolve")).toEqual([{ app: "TextEdit" }])
    expect(h.helper.calls.map((call) => call.method)).toEqual(["app.resolve", "ping"])
    expect(h.helper.callsFor("app.open")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").phase).toBe("waiting-approval")
    expect(h.engine.state("s1").pending).toMatchObject({
      id: pending.id,
      kind: "app-access",
      app: { bundleId: TEXTEDIT.bundleId, name: TEXTEDIT.name },
      canAlwaysAllow: true,
      decisions: ["allow-session", "allow-always", "deny"],
    })
    expect(pending.title).toContain("TextEdit")
    expect(pending.summary).toContain("TextEdit")
    expect(states).toContain("waiting-approval")
    expect(activities).toEqual(["Waiting for app access approval: TextEdit"])

    const replyState = await h.engine.approvalReply("s1", pending.id, "allow-session")
    expect(replyState.pending).toBeUndefined()

    const outcome = await promise
    expect(outcome.text).toContain("TextEdit — Document (com.apple.TextEdit)")
    expect(outcome.text).toContain('button  "Save"')
    expect(outcome.images).toEqual([
      { mime: "image/png", base64: SAMPLE_IMAGE.pngBase64, name: "computer-TextEdit.png" },
    ])
    expect(outcome.observation?.target.windowId).toBe(501)
    expect(h.helper.callsFor("app.open")).toEqual([
      { lease: "s1", app: TEXTEDIT.appPath },
    ])
    expect(h.helper.callsFor("observe")).toHaveLength(1)
    expect(h.helper.callsFor("observe")[0]).toMatchObject({
      lease: "s1",
      app: "com.apple.TextEdit",
      tree: "compact",
      screenshot: true,
    })
    expect(h.helper.callsFor("overlay.configure")).toContainEqual({
      lease: "s1",
      enabled: true,
    })
    expect(h.engine.state("s1").target).toMatchObject({
      bundleId: "com.apple.TextEdit",
      name: "TextEdit",
      windowId: 501,
      title: "Document",
    })
    expect(h.engine.state("s1").phase).toBe("idle")
    expect(activities).toEqual([
      "Waiting for app access approval: TextEdit",
      "Opening TextEdit",
      "Opened TextEdit",
    ])
  })

  it("persists allow-always for normal apps but never persists restricted apps", async () => {
    const h = await makeHarness()
    const first = await openApproved(h.engine, "s1", "TextEdit", "allow-always")
    expect(first.text).toContain("TextEdit — Document")
    expect(h.settings.get().apps["com.apple.TextEdit"]?.policy).toBe("allow")
    const auditLines = readFileSync(join(h.dir, "audit.jsonl"), "utf8").trim().split("\n")
    const appAccess = auditLines.map((line) => JSON.parse(line)).find((r) => r.type === "app-access")
    expect(appAccess).toMatchObject({
      decision: "allow-always",
      outcome: "allowed-persisted",
    })

    const promise = h.engine.open("s2", { app: "System Settings" })
    const pending = await waitForPending(h.engine, "s2", "app-access")
    expect(pending).toMatchObject({
      kind: "app-access",
      app: { bundleId: "com.apple.systempreferences", name: "System Settings" },
      canAlwaysAllow: false,
      decisions: ["allow-session", "deny"],
    })
    await h.engine.approvalReply("s2", pending.id, "allow-always")
    const restrictedOutcome = await promise
    expect(restrictedOutcome.text).toContain("System Settings — Document")
    expect(h.settings.get().apps["com.apple.systempreferences"]).toBeUndefined()
    expect(h.engine.state("s2").target?.bundleId).toBe("com.apple.systempreferences")
  })

  it("denies access without reading or opening and remembers the session denial", async () => {
    const h = await makeHarness()
    const promise = h.engine.open("s1", { app: "TextEdit" })
    const pending = await waitForPending(h.engine, "s1", "app-access")
    await h.engine.approvalReply("s1", pending.id, "deny")
    const denied = await promise

    expect(denied.text).toContain(
      "Access to TextEdit (com.apple.TextEdit) was denied by the user.",
    )
    expect(denied.images).toEqual([])
    expect(h.helper.callsFor("app.open")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.engine.state("s1").phase).toBe("idle")

    const again = await h.engine.open("s1", { app: "TextEdit" })
    expect(again.text).toContain("was denied for this session")
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.helper.callsFor("app.resolve")).toHaveLength(2)
    expect(h.helper.callsFor("app.open")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
  })

  it("times out an unanswered approval without reading the app", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 15 })
    const outcome = await h.engine.open("s1", { app: "TextEdit" })
    expect(outcome.text).toContain(
      "No decision was received; open OpenCode Desktop to approve computer use.",
    )
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.engine.state("s1").phase).toBe("idle")
    expect(h.helper.callsFor("app.resolve")).toHaveLength(1)
    expect(h.helper.callsFor("app.open")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toHaveLength(0)
    expect(h.engine.state("s1").activity[0]).toMatchObject({
      kind: "approval",
      status: "cancelled",
      summary: "App access approval timeout: TextEdit",
    })
    const records = readFileSync(join(h.dir, "audit.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(records).toContainEqual(
      expect.objectContaining({
        type: "app-access",
        decision: "cancelled:timeout",
        outcome: "cancelled",
      }),
    )
  })

  it("keeps a session grant across helper lease loss and clears it on session deletion", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    await openApproved(h.engine, "s1", "TextEdit")
    h.helper.forgetLeases()

    const observation = makeObservation()
    h.helper.on("observe", () => observation)
    const observed = await h.engine.observe("s1", {})
    expect(observed.text).toContain("TextEdit — Document")
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.engine.state("s1").target).toMatchObject({
      bundleId: "com.apple.TextEdit",
      windowId: 501,
    })
    expect(h.helper.callsFor("observe").at(-1)).toMatchObject({
      lease: "s1",
      app: "com.apple.TextEdit",
    })

    const observeCountBeforeDelete = h.helper.callsFor("observe").length
    await h.engine.onSessionDeleted("s1")
    expect(h.helper.callsFor("release")).toContainEqual({ lease: "s1" })
    expect(h.engine.state("s1")).toMatchObject({ phase: "idle", activity: [] })
    expect(h.engine.state("s1").target).toBeUndefined()

    const reopened = h.engine.open("s1", { app: "TextEdit" })
    const pending = await waitForPending(h.engine, "s1", "app-access")
    expect(pending.kind).toBe("app-access")
    await h.engine.approvalReply("s1", pending.id, "allow-session")
    const outcome = await reopened
    expect(outcome.text).toContain("TextEdit — Document")
    expect(h.helper.callsFor("observe").length).toBeGreaterThan(observeCountBeforeDelete)
  })

  it("revokes the session grant on app policy changes and blocks denied policies without prompting", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 500 })
    await openApproved(h.engine, "s1", "TextEdit")
    const observeCount = h.helper.callsFor("observe").length

    await h.settings.setAppPolicy("com.apple.TextEdit", "TextEdit", "deny")
    await h.engine.onAppPolicyChanged("com.apple.TextEdit")
    const blocked = await h.engine.observe("s1", {})
    expect(blocked.text).toContain("blocked by its saved policy")
    expect(h.engine.state("s1").pending).toBeUndefined()
    expect(h.helper.callsFor("observe")).toHaveLength(observeCount)

    await h.settings.setAppPolicy("com.apple.TextEdit", "TextEdit", "ask")
    await h.engine.onAppPolicyChanged("com.apple.TextEdit")
    const reprompt = h.engine.observe("s1", {})
    const pending = await waitForPending(h.engine, "s1", "app-access")
    expect(pending.kind).toBe("app-access")
    expect(h.helper.callsFor("observe")).toHaveLength(observeCount)
    await h.engine.approvalReply("s1", pending.id, "deny")
    const denied = await reprompt
    expect(denied.text).toContain("was denied by the user")
    expect(h.helper.callsFor("observe")).toHaveLength(observeCount)
  })

  it("reuses the target for observe without an app and prompts for a different app", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    await openApproved(h.engine, "s1", "TextEdit")
    h.helper.clearCalls()

    const same = await h.engine.observe("s1", {
      tree: "full",
      screenshot: false,
      maxElements: 10,
    })
    expect(same.text).toContain("TextEdit — Document")
    expect(same.images).toEqual([])
    expect(h.helper.callsFor("app.resolve")).toHaveLength(0)
    expect(h.helper.callsFor("observe")).toEqual([
      {
        lease: "s1",
        app: "com.apple.TextEdit",
        tree: "full",
        screenshot: false,
        maxElements: 10,
      },
    ])

    const differentPromise = h.engine.observe("s1", { app: "System Settings" })
    const pending = await waitForPending(h.engine, "s1", "app-access")
    expect(pending.app).toEqual({
      bundleId: "com.apple.systempreferences",
      name: "System Settings",
    })
    expect(pending.canAlwaysAllow).toBe(false)
    expect(pending.decisions).toEqual(["allow-session", "deny"])
    expect(h.engine.state("s1").target?.bundleId).toBe("com.apple.TextEdit")
    expect(h.helper.callsFor("observe")).toHaveLength(1)

    await h.engine.approvalReply("s1", pending.id, "allow-session")
    const different = await differentPromise
    expect(different.text).toContain("System Settings — Document")
    expect(h.engine.state("s1").target?.bundleId).toBe("com.apple.systempreferences")
    expect(h.helper.callsFor("observe").at(-1)).toMatchObject({
      lease: "s1",
      app: "com.apple.systempreferences",
      tree: "compact",
      screenshot: true,
    })
  })

  it("marks the helper ready after a successful tool call without an explicit status refresh", async () => {
    const h = await makeHarness()
    expect(h.engine.state("s1").helper.ready).toBe(false)
    await openApproved(h.engine, "s1", "TextEdit")
    expect(h.engine.state("s1").helper).toMatchObject({
      ready: true,
      version: "0.1.0",
      permissions: { accessibility: true, screenRecording: true },
    })
    expect(h.helper.callsFor("ping")).toHaveLength(1)
  })

  it("recovers when the observed window is replaced by observing again without a pinned window", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    await openApproved(h.engine, "s1", "TextEdit")
    expect(h.engine.state("s1").target?.windowId).toBe(501)
    h.helper.clearCalls()
    h.helper.on("observe", (params) => {
      if (params.window === "501") {
        throw new HelperError("window_not_found", "No on-screen window 501 for TextEdit")
      }
      return makeObservation({
        target: makeTarget({ windowId: 502, title: "Replacement" }),
      })
    })

    const observed = await h.engine.observe("s1", {})
    expect(observed.text).toContain("TextEdit — Replacement")
    expect(h.helper.callsFor("observe").at(-1)).not.toHaveProperty("window")
    expect(h.engine.state("s1").target?.windowId).toBe(502)

    const again = await h.engine.observe("s1", {})
    expect(again.text).toContain("TextEdit — Replacement")
    expect(h.helper.callsFor("observe")).toHaveLength(2)
    expect(h.engine.state("s1").target?.windowId).toBe(502)
  })

  it("opens apps by resolved bundle path so unindexed .app bundles still resolve", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    h.helper.on("app.resolve", () => ({
      bundleId: "com.example.Unindexed",
      name: "Unindexed",
      running: false,
      appPath: "/tmp/Unindexed.app",
    }))
    h.helper.on("app.open", (params, helper) => {
      const target = {
        pid: 700,
        processStartIdentity: "700:1",
        bundleId: "com.example.Unindexed",
        appName: "Unindexed",
        windowId: 777,
        windowTitle: "Doc",
        windowBounds: { x: 0, y: 0, width: 800, height: 600 },
        scale: 2,
      }
      helper.leases.set(params.lease, target)
      return target
    })
    h.helper.on("observe", () =>
      makeObservation({
        target: makeTarget({
          bundleId: "com.example.Unindexed",
          appName: "Unindexed",
          pid: 700,
          processStartIdentity: "700:1",
          windowId: 777,
          title: "Doc",
        }),
      }),
    )

    const promise = h.engine.open("s1", { app: "/tmp/Unindexed.app" })
    const pending = await waitForPending(h.engine, "s1", "app-access")
    expect(h.helper.callsFor("app.open")).toHaveLength(0)
    await h.engine.approvalReply("s1", pending.id, "allow-session")
    const outcome = await promise
    expect(h.helper.callsFor("app.open")).toEqual([
      { lease: "s1", app: "/tmp/Unindexed.app" },
    ])
    expect(outcome.text).toContain("Unindexed — Doc")
  })

  it("opens non-bundle running processes by bundle ID/pid instead of an executable path", async () => {
    const h = await makeHarness({ approvalTimeoutMs: 100 })
    h.helper.on("app.resolve", () => ({
      bundleId: "pid:91192",
      name: "qemu-system-aarch64",
      running: true,
      pid: 91192,
      processStartIdentity: "91192:1",
      appPath: "/private/tmp/gpu-build/prefix/bin/qemu-system-aarch64",
    }))
    h.helper.on("app.open", (params, helper) => {
      const target = {
        pid: 91192,
        processStartIdentity: "91192:1",
        bundleId: "pid:91192",
        appName: "qemu-system-aarch64",
        windowId: 9001,
        windowTitle: "QEMU hybrid2",
        windowBounds: { x: 0, y: 0, width: 640, height: 432 },
        scale: 2,
      }
      helper.leases.set(params.lease, target)
      return target
    })
    h.helper.on("observe", () =>
      makeObservation({
        target: makeTarget({
          bundleId: "pid:91192",
          appName: "qemu-system-aarch64",
          pid: 91192,
          processStartIdentity: "91192:1",
          windowId: 9001,
          title: "QEMU hybrid2",
          logicalWidth: 640,
          logicalHeight: 432,
        }),
      }),
    )

    const promise = h.engine.open("s1", { app: "qemu-system-aarch64" })
    const pending = await waitForPending(h.engine, "s1", "app-access")
    await h.engine.approvalReply("s1", pending.id, "allow-session")
    const outcome = await promise

    expect(h.helper.callsFor("app.open")).toEqual([{ lease: "s1", app: "pid:91192" }])
    expect(outcome.text).toContain("qemu-system-aarch64 — QEMU hybrid2")
  })

  it("does not resurrect a deleted session record when state or refreshHelper runs", async () => {
    const h = await makeHarness()
    await openApproved(h.engine, "s1", "TextEdit")
    await h.engine.onSessionDeleted("s1")
    const events: string[] = []
    h.engine.onStateChange = (sessionID, state) => events.push(`${sessionID}:${state.phase}`)

    const state = h.engine.state("s1")
    expect(state).toMatchObject({ phase: "idle", activity: [] })
    expect(state.target).toBeUndefined()
    await h.engine.refreshHelper()
    expect(events).toEqual([])
  })

  it("refreshes helper status and delegates permission methods", async () => {
    const h = await makeHarness()
    await h.engine.approvalReply("s1", "missing", "deny")
    const changes: string[] = []
    h.engine.onStateChange = (_sessionID, state) => changes.push(`${state.phase}:${state.helper.ready}`)

    h.helper.on("ping", () =>
      makePing({
        version: "2.0.0",
        build: "build-9",
        permissions: { accessibility: true, screenRecording: false },
      }),
    )
    const status = await h.engine.refreshHelper()
    expect(status).toEqual({
      ready: true,
      version: "2.0.0",
      build: "build-9",
      permissions: { accessibility: true, screenRecording: false },
    })
    expect(h.engine.state("s1").helper).toEqual(status)
    expect(h.helper.callsFor("ping")).toHaveLength(1)
    expect(changes.at(-1)).toBe("idle:true")

    h.helper.on("ping", () => {
      throw new HelperError("helper_unavailable", "helper socket closed")
    })
    const down = await h.engine.refreshHelper()
    expect(down.ready).toBe(false)
    expect(down.error).toBe("helper socket closed")
    expect(h.engine.state("s1").helper.ready).toBe(false)
    expect(h.engine.state("s1").helper.error).toBe("helper socket closed")

    h.helper.on("permissions.status", () => ({
      accessibility: true,
      screenRecording: true,
    }))
    const permissionStatus = await h.engine.permissionsStatus()
    expect(permissionStatus).toEqual({ accessibility: true, screenRecording: true })
    expect(h.engine.state("s1").helper.permissions).toEqual({
      accessibility: true,
      screenRecording: true,
    })

    h.helper.on("permissions.request", () => ({
      accessibility: true,
      screenRecording: false,
    }))
    const requested = await h.engine.requestPermissions()
    expect(requested).toEqual({ accessibility: true, screenRecording: false })
    expect(h.engine.state("s1").helper.permissions.screenRecording).toBe(false)

    await h.engine.openPermissionSettings("accessibility")
    await h.engine.openPermissionSettings("screenRecording")
    expect(h.helper.callsFor("permissions.openSettings")).toEqual([
      { which: "accessibility" },
      { which: "screenRecording" },
    ])
    expect(changes.length).toBeGreaterThan(1)
  })
})
