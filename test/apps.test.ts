import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { resolveAppBundle } from "../src/apps"

const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-apps-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function plist(entries: Record<string, string>): string {
  const body = Object.entries(entries)
    .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
    .join("")
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${body}</dict></plist>`
}

function makeApp(root: string, name: string, entries: Record<string, string> | null) {
  const app = join(root, name)
  mkdirSync(join(app, "Contents"), { recursive: true })
  if (entries) writeFileSync(join(app, "Contents", "Info.plist"), plist(entries))
  return app
}

describe("resolveAppBundle", () => {
  it("reads bundle ID and display name from an app bundle", async () => {
    const dir = tempDir()
    const app = makeApp(dir, "Demo.app", {
      CFBundleIdentifier: "com.example.Demo",
      CFBundleName: "Demo",
      CFBundleDisplayName: "Demo App",
    })
    expect(await resolveAppBundle(app)).toEqual({
      bundleId: "com.example.Demo",
      name: "Demo App",
    })
  })

  it("falls back to CFBundleName and then the bundle basename", async () => {
    const dir = tempDir()
    const named = makeApp(dir, "Named.app", {
      CFBundleIdentifier: "com.example.Named",
      CFBundleName: "Named Bundle",
    })
    expect(await resolveAppBundle(named)).toEqual({
      bundleId: "com.example.Named",
      name: "Named Bundle",
    })
    const bare = makeApp(dir, "Bare.app", { CFBundleIdentifier: "com.example.Bare" })
    expect((await resolveAppBundle(bare)).name).toBe("Bare")
  })

  it("rejects missing paths and non-.app paths with readable errors", async () => {
    const dir = tempDir()
    await expect(resolveAppBundle(join(dir, "Missing.app"))).rejects.toThrow(/not found|could not/i)
    const plain = join(dir, "Folder.app.txt")
    mkdirSync(plain)
    await expect(resolveAppBundle(plain)).rejects.toThrow(/\.app/i)
  })

  it("rejects an app whose Info.plist is missing or has no bundle ID", async () => {
    const dir = tempDir()
    const noPlist = makeApp(dir, "NoPlist.app", null)
    await expect(resolveAppBundle(noPlist)).rejects.toThrow(/Info\.plist/i)
    const noId = makeApp(dir, "NoId.app", { CFBundleName: "No Id" })
    await expect(resolveAppBundle(noId)).rejects.toThrow(/CFBundleIdentifier|bundle ID/i)
  })
})
