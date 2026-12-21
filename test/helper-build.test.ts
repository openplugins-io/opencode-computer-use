import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  computeBuildId,
  ensureHelperBuilt,
  nodeExecutableCandidates,
  readHelperMarker,
  resolveNodeExecutable,
} from "../src/helper-build"
import {
  computeSourceBuildId,
  pickSigningIdentity,
  renderInfoPlist,
} from "../scripts/build-helper.mjs"

const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "computer-use-build-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeNativeDir(root: string): string {
  const nativeDir = join(root, "native", "ComputerUseHelper")
  mkdirSync(join(nativeDir, "Sources", "ComputerUseCore"), { recursive: true })
  mkdirSync(join(nativeDir, "Resources"), { recursive: true })
  writeFileSync(join(nativeDir, "Package.swift"), "// swift-tools-version: 6.0\n")
  writeFileSync(join(nativeDir, "Sources", "ComputerUseCore", "A.swift"), "public let a = 1\n")
  writeFileSync(join(nativeDir, "Resources", "Info.plist"), "<plist/>\n")
  return nativeDir
}

describe("computeBuildId", () => {
  it("is stable across calls and changes when a Swift source changes", async () => {
    const root = tempDir()
    const nativeDir = makeNativeDir(root)
    const first = await computeBuildId(nativeDir)
    const second = await computeBuildId(nativeDir)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(second).toBe(first)

    writeFileSync(join(nativeDir, "Sources", "ComputerUseCore", "A.swift"), "public let a = 2\n")
    const changed = await computeBuildId(nativeDir)
    expect(changed).not.toBe(first)
  })

  it("changes when a new source file is added or Info.plist changes", async () => {
    const root = tempDir()
    const nativeDir = makeNativeDir(root)
    const first = await computeBuildId(nativeDir)
    writeFileSync(join(nativeDir, "Sources", "ComputerUseCore", "B.swift"), "public let b = 1\n")
    const added = await computeBuildId(nativeDir)
    expect(added).not.toBe(first)
    writeFileSync(join(nativeDir, "Resources", "Info.plist"), "<plist><dict/></plist>\n")
    const plistChanged = await computeBuildId(nativeDir)
    expect(plistChanged).not.toBe(added)
  })
})

describe("ensureHelperBuilt", () => {
  it("returns the marker without building when it is fresh and the app exists", async () => {
    const root = tempDir()
    const nativeDir = makeNativeDir(root)
    const buildId = await computeBuildId(nativeDir)
    const appPath = join(root, "bin", "ComputerUseHelper.app")
    mkdirSync(appPath, { recursive: true })
    mkdirSync(join(root, "bin"), { recursive: true })
    writeFileSync(join(root, "bin", "helper-build.json"), JSON.stringify({ buildId, appPath }))
    let builds = 0
    const result = await ensureHelperBuilt({ root, nativeDir, runBuild: async () => { builds += 1 } })
    expect(builds).toBe(0)
    expect(result).toEqual({ appPath, buildId })
  })

  it("invokes runBuild once when the marker build ID differs", async () => {
    const root = tempDir()
    const nativeDir = makeNativeDir(root)
    const buildId = await computeBuildId(nativeDir)
    const appPath = join(root, "bin", "ComputerUseHelper.app")
    mkdirSync(appPath, { recursive: true })
    writeFileSync(join(root, "bin", "helper-build.json"), JSON.stringify({ buildId: "stale", appPath }))
    let builds = 0
    const result = await ensureHelperBuilt({
      root,
      nativeDir,
      runBuild: async (input) => {
        builds += 1
        expect(input.root).toBe(root)
        writeFileSync(join(root, "bin", "helper-build.json"), JSON.stringify({ buildId, appPath }))
      },
    })
    expect(builds).toBe(1)
    expect(result).toEqual({ appPath, buildId })
  })

  it("invokes runBuild when the marker is missing", async () => {
    const root = tempDir()
    const nativeDir = makeNativeDir(root)
    const buildId = await computeBuildId(nativeDir)
    const appPath = join(root, "bin", "ComputerUseHelper.app")
    mkdirSync(appPath, { recursive: true })
    let builds = 0
    const result = await ensureHelperBuilt({
      root,
      nativeDir,
      runBuild: async () => {
        builds += 1
        writeFileSync(join(root, "bin", "helper-build.json"), JSON.stringify({ buildId, appPath }))
      },
    })
    expect(builds).toBe(1)
    expect(result.buildId).toBe(buildId)
  })

  it("matches the build script source hash for the same tree", async () => {
    const root = tempDir()
    const nativeDir = makeNativeDir(root)
    expect(await computeBuildId(nativeDir)).toBe(computeSourceBuildId(root))
  })

  it("picks the signing identity from env, then Apple Development, then ad-hoc", () => {
    const security = [
      '  1) ABC "Apple Development: Someone (TEAM123)"',
      '  2) DEF "Developer ID Application: Example"',
    ].join("\n")
    expect(pickSigningIdentity(security, { COMPUTER_USE_SIGN_IDENTITY: "Chosen Identity" })).toBe(
      "Chosen Identity",
    )
    expect(pickSigningIdentity(security, {})).toBe("Apple Development: Someone (TEAM123)")
    expect(pickSigningIdentity('  1) ABC "Developer ID Application: Example"', {})).toBe("-")
    expect(pickSigningIdentity("", {})).toBe("-")
  })

  it("renders the helper Info.plist with required keys and build ID", () => {
    const plist = renderInfoPlist({ buildId: "abc123" })
    expect(plist).toContain("com.danishhakim.opencode-computer-use.helper")
    expect(plist).toContain("OpenCode Computer Use")
    expect(plist).toContain("ComputerUseHelper")
    expect(plist).toContain("<key>LSUIElement</key><true/>")
    expect(plist).toContain("<key>LSMinimumSystemVersion</key><string>14.0</string>")
    expect(plist).toContain("<key>CUHelperBuild</key><string>abc123</string>")
  })

  it("returns undefined from readHelperMarker when missing or invalid", async () => {
    const root = tempDir()
    expect(await readHelperMarker(root)).toBeUndefined()
    mkdirSync(join(root, "bin"), { recursive: true })
    writeFileSync(join(root, "bin", "helper-build.json"), "{broken")
    expect(await readHelperMarker(root)).toBeUndefined()
  })

  it("finds a real Node executable when process.execPath is the OpenCode CLI", () => {
    const cli = "/Applications/OpenCode.app/Contents/MacOS/opencode-cli"
    const candidates = nodeExecutableCandidates(cli, {}, "/home/tester")
    expect(candidates).not.toContain(cli)
    expect(candidates[0]).toBe("/opt/homebrew/bin/node")
    expect(candidates).toContain("/usr/local/bin/node")
    expect(candidates).toContain(join("/home/tester", ".volta", "bin", "node"))
  })

  it("uses process.execPath directly when it is Node itself", () => {
    const candidates = nodeExecutableCandidates("/usr/local/bin/node", {}, "/home/tester")
    expect(candidates[0]).toBe("/usr/local/bin/node")
  })

  it("prefers COMPUTER_USE_NODE_BIN and resolves an executable override", () => {
    const dir = tempDir()
    const fakeNode = join(dir, "node")
    writeFileSync(fakeNode, "#!/bin/sh\n")
    chmodSync(fakeNode, 0o755)
    const env = { COMPUTER_USE_NODE_BIN: fakeNode }
    expect(nodeExecutableCandidates("/app/opencode-cli", env, "/home/tester")[0]).toBe(fakeNode)
    expect(resolveNodeExecutable("/app/opencode-cli", env, "/home/tester")).toBe(fakeNode)
  })
})
