import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_SETTINGS,
  SettingsStore,
  mergeSettingsPatch,
  parseSettings,
} from "../src/settings"

const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-settings-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("parseSettings", () => {
  it("returns defaults for an empty object", () => {
    const result = parseSettings({})
    expect(result.settings).toEqual(DEFAULT_SETTINGS)
    expect(result.error).toBeUndefined()
  })

  it("clamps approvalTimeoutSeconds to 30..900", () => {
    expect(parseSettings({ approvalTimeoutSeconds: 5 }).settings.approvalTimeoutSeconds).toBe(30)
    expect(parseSettings({ approvalTimeoutSeconds: 2000 }).settings.approvalTimeoutSeconds).toBe(900)
    expect(parseSettings({ approvalTimeoutSeconds: 180.7 }).settings.approvalTimeoutSeconds).toBe(
      180,
    )
  })

  it("falls back to defaults and reports invalid field types", () => {
    const result = parseSettings({
      enabled: "yes",
      allowForeground: 1,
      confirmRisky: "no",
      audit: { enabled: "x" },
    })
    expect(result.settings.enabled).toBe(true)
    expect(result.settings.allowForeground).toBe(false)
    expect(result.settings.confirmRisky).toBe(true)
    expect(result.settings.audit.enabled).toBe(true)
    expect(result.error).toBeTruthy()
  })

  it("coerces restricted app allow to ask", () => {
    const result = parseSettings({
      apps: {
        "com.apple.systempreferences": { name: "System Settings", policy: "allow" },
        "com.apple.TextEdit": { name: "TextEdit", policy: "allow" },
      },
    })
    expect(result.settings.apps["com.apple.systempreferences"].policy).toBe("ask")
    expect(result.settings.apps["com.apple.TextEdit"].policy).toBe("allow")
  })

  it("normalizes invalid app entries to deny-safe ask and ignores unknown keys", () => {
    const result = parseSettings({
      apps: {
        "com.example.Bad": { name: "Bad", policy: "always" },
        "com.example.Legacy": { policy: 3 },
        "": { name: "Empty", policy: "allow" },
      },
      futureField: true,
    })
    expect(result.settings.apps["com.example.Bad"].policy).toBe("ask")
    expect(result.settings.apps["com.example.Legacy"].policy).toBe("ask")
    expect(result.settings.apps[""]).toBeUndefined()
    expect("futureField" in result.settings).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it("rejects non-object roots", () => {
    for (const raw of [null, [], "text", 42]) {
      const result = parseSettings(raw)
      expect(result.settings).toEqual(DEFAULT_SETTINGS)
      expect(result.error).toBeTruthy()
    }
  })
})

describe("mergeSettingsPatch", () => {
  it("merges only provided fields without mutating the base", () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, {
      allowForeground: true,
      audit: { enabled: false },
    })
    expect(next.allowForeground).toBe(true)
    expect(next.audit.enabled).toBe(false)
    expect(next.confirmRisky).toBe(true)
    expect(DEFAULT_SETTINGS.allowForeground).toBe(false)
    expect(DEFAULT_SETTINGS.audit.enabled).toBe(true)
  })
})

describe("SettingsStore", () => {
  it("returns defaults when the config file is missing", async () => {
    const store = new SettingsStore(join(tempDir(), "missing.json"))
    await store.load()
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(store.loadError).toBeUndefined()
  })

  it("returns defaults and loadError when the config is invalid JSON", async () => {
    const dir = tempDir()
    const file = join(dir, "computer-use.json")
    writeFileSync(file, "{not json")
    const store = new SettingsStore(file)
    await store.load()
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(store.loadError).toBeTruthy()
  })

  it("updates atomically with mode 0600 and reloads", async () => {
    const file = join(tempDir(), "computer-use.json")
    const store = new SettingsStore(file)
    await store.load()
    await store.update({ allowForeground: true })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, "utf8")).allowForeground).toBe(true)
    const reloaded = new SettingsStore(file)
    await reloaded.load()
    expect(reloaded.get().allowForeground).toBe(true)
    expect(reloaded.get().confirmRisky).toBe(true)
  })

  it("persists restricted app allow as ask", async () => {
    const file = join(tempDir(), "computer-use.json")
    const store = new SettingsStore(file, () => "2026-12-19T00:00:00.000Z")
    await store.load()
    await store.setAppPolicy("com.apple.systempreferences", "System Settings", "allow")
    expect(store.get().apps["com.apple.systempreferences"].policy).toBe("ask")
    expect(store.get().apps["com.apple.systempreferences"].updatedAt).toBe(
      "2026-12-19T00:00:00.000Z",
    )
    expect(JSON.parse(readFileSync(file, "utf8")).apps["com.apple.systempreferences"].policy).toBe(
      "ask",
    )
  })

  it("removes one policy without mutating another", async () => {
    const file = join(tempDir(), "computer-use.json")
    const store = new SettingsStore(file)
    await store.load()
    await store.setAppPolicy("com.apple.TextEdit", "TextEdit", "allow")
    await store.setAppPolicy("com.apple.Notes", "Notes", "deny")
    const before = JSON.parse(readFileSync(file, "utf8"))
    expect(before.apps["com.apple.TextEdit"].policy).toBe("allow")
    await store.removeAppPolicy("com.apple.Notes")
    expect(store.get().apps["com.apple.Notes"]).toBeUndefined()
    expect(store.get().apps["com.apple.TextEdit"]).toEqual(before.apps["com.apple.TextEdit"])
  })

  it("serializes concurrent updates and app policy mutations without losing changes", async () => {
    const file = join(tempDir(), "computer-use.json")
    const store = new SettingsStore(file)
    await store.load()
    await Promise.all([
      store.update({ allowForeground: true, approvalTimeoutSeconds: 90 }),
      store.setAppPolicy("com.apple.TextEdit", "TextEdit", "allow"),
      store.update({ confirmRisky: false }),
      store.setAppPolicy("com.example.Other", "Other", "deny"),
    ])
    const settings = store.get()
    expect(settings.allowForeground).toBe(true)
    expect(settings.approvalTimeoutSeconds).toBe(90)
    expect(settings.confirmRisky).toBe(false)
    expect(settings.apps["com.apple.TextEdit"]?.policy).toBe("allow")
    expect(settings.apps["com.example.Other"]?.policy).toBe("deny")

    const reloaded = new SettingsStore(file)
    await reloaded.load()
    expect(reloaded.get()).toEqual(settings)
  })
})
