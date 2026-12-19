#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const bin = join(root, "bin")
const app = join(bin, "FixtureApp.app")
const executable = join(app, "Contents", "MacOS", "FixtureApp")
const probe = join(bin, "TestProbe")
const fixtureSource = join(root, "native", "FixtureApp", "main.swift")
const probeSource = join(root, "native", "TestProbe", "main.swift")

export function buildFixture() {
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
  rmSync(executable, { force: true })
  execFileSync(
    "xcrun",
    ["swiftc", "-O", fixtureSource, "-o", executable, "-framework", "AppKit", "-framework", "CoreGraphics"],
    { stdio: "inherit" },
  )
  chmodSync(executable, 0o755)
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.danishhakim.computer-use-fixture</string>
  <key>CFBundleName</key><string>FixtureApp</string>
  <key>CFBundleDisplayName</key><string>Computer Use Fixture</string>
  <key>CFBundleExecutable</key><string>FixtureApp</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`
  writeFileSync(join(app, "Contents", "Info.plist"), plist)
  execFileSync("codesign", ["--force", "--sign", "-", "--identifier", "com.danishhakim.computer-use-fixture", app], {
    stdio: "inherit",
  })

  if (!existsSync(probeSource)) throw new Error(`Missing probe source: ${probeSource}`)
  execFileSync(
    "xcrun",
    ["swiftc", "-O", probeSource, "-o", probe, "-framework", "AppKit", "-framework", "CoreGraphics"],
    { stdio: "inherit" },
  )
  chmodSync(probe, 0o755)
  execFileSync("codesign", ["--force", "--sign", "-", probe], { stdio: "inherit" })
  console.log(`Built ${app} and ${probe}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    buildFixture()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
