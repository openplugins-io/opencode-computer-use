#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const HELPER_BUNDLE_ID = "com.danishhakim.opencode-computer-use.helper"

export function pickSigningIdentity(securityOutput, env = {}) {
  const override = env.COMPUTER_USE_SIGN_IDENTITY
  if (typeof override === "string" && override.trim()) return override.trim()
  for (const line of String(securityOutput ?? "").split("\n")) {
    if (!line.includes("Apple Development:")) continue
    const match = line.match(/"([^"]+)"/)
    if (match) return match[1]
  }
  return "-"
}

export function renderInfoPlist({ buildId }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${HELPER_BUNDLE_ID}</string>
  <key>CFBundleName</key><string>ComputerUseHelper</string>
  <key>CFBundleDisplayName</key><string>OpenCode Computer Use</string>
  <key>CFBundleExecutable</key><string>ComputerUseHelper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.1</string>
  <key>CFBundleVersion</key><string>0.1.1</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>CUHelperBuild</key><string>${buildId}</string>
</dict>
</plist>
`
}

function collectSwiftFiles(dir, base, out) {
  if (!existsSync(dir)) return
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectSwiftFiles(full, base, out)
    else if (entry.isFile() && entry.name.endsWith(".swift")) {
      out.push(relative(base, full).replaceAll("\\", "/"))
    }
  }
}

export function computeSourceBuildId(root) {
  const base = resolve(root)
  const nativeDir = join(base, "native", "ComputerUseHelper")
  const files = []
  const pushIfFile = (rel) => {
    if (existsSync(join(base, rel))) files.push(rel)
  }
  pushIfFile("native/ComputerUseHelper/Package.swift")
  const swift = []
  collectSwiftFiles(join(nativeDir, "Sources"), nativeDir, swift)
  for (const rel of swift) files.push(`native/ComputerUseHelper/${rel}`)
  pushIfFile("native/ComputerUseHelper/Resources/Info.plist")
  pushIfFile("scripts/build-helper.mjs")

  const hash = createHash("sha256")
  for (const rel of files.sort()) {
    const nativeRelative = rel.startsWith("native/ComputerUseHelper/")
      ? rel.slice("native/ComputerUseHelper/".length)
      : rel
    const hashKey =
      rel === "scripts/build-helper.mjs"
        ? "scripts/build-helper.mjs"
        : nativeRelative
    const full = rel === "scripts/build-helper.mjs" ? join(base, rel) : join(nativeDir, nativeRelative)
    hash.update(hashKey)
    hash.update("\0")
    hash.update(readFileSync(full))
    hash.update("\0")
  }
  return hash.digest("hex")
}

export function buildHelper({
  root = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  env = process.env,
  log = console.log,
} = {}) {
  const projectRoot = resolve(root)
  const nativeDir = join(projectRoot, "native", "ComputerUseHelper")
  const buildId = computeSourceBuildId(projectRoot)
  log(`Building ComputerUseHelper ${buildId.slice(0, 12)}…`)

  execFileSync(
    "swift",
    ["build", "-c", "release", "--package-path", nativeDir, "--product", "ComputerUseHelper"],
    { stdio: "inherit", env },
  )
  const binPath = execFileSync(
    "swift",
    ["build", "-c", "release", "--package-path", nativeDir, "--show-bin-path"],
    { encoding: "utf8", env },
  ).trim()
  const binary = join(binPath, "ComputerUseHelper")
  if (!existsSync(binary)) throw new Error(`Built helper binary is missing: ${binary}`)

  const appPath = join(projectRoot, "bin", "ComputerUseHelper.app")
  rmSync(appPath, { recursive: true, force: true })
  mkdirSync(join(appPath, "Contents", "MacOS"), { recursive: true })
  mkdirSync(join(appPath, "Contents", "Resources"), { recursive: true })
  const target = join(appPath, "Contents", "MacOS", "ComputerUseHelper")
  copyFileSync(binary, target)
  chmodSync(target, 0o755)
  writeFileSync(join(appPath, "Contents", "Info.plist"), renderInfoPlist({ buildId }))

  let securityOutput = ""
  try {
    securityOutput = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
      env,
    })
  } catch {
    securityOutput = ""
  }
  const identity = pickSigningIdentity(securityOutput, env)
  execFileSync(
    "codesign",
    ["--force", "--sign", identity, "--identifier", HELPER_BUNDLE_ID, appPath],
    { stdio: "inherit", env },
  )
  execFileSync("codesign", ["--verify", "--strict", "--verbose=2", appPath], {
    stdio: "inherit",
    env,
  })

  if (identity === "-") {
    log(
      "Warning: helper is ad-hoc signed; macOS TCC grants may reset when the binary changes. " +
        "Set COMPUTER_USE_SIGN_IDENTITY or use an Apple Development identity.",
    )
  }
  const marker = {
    buildId,
    appPath,
    identity,
    builtAt: new Date().toISOString(),
  }
  writeFileSync(join(projectRoot, "bin", "helper-build.json"), `${JSON.stringify(marker, null, 2)}\n`)
  log(`Built ${appPath} (identity: ${identity})`)
  return { buildId, appPath, identity }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (invokedDirectly) {
  try {
    buildHelper()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
