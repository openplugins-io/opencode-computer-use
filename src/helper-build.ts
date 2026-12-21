import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { accessSync, constants as fsConstants, existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, relative, resolve } from "node:path"

export type HelperMarker = {
  buildId: string
  appPath: string
  identity?: string
  builtAt?: string
}

export type EnsureHelperBuiltInput = {
  root: string
  nativeDir?: string
  force?: boolean
  runBuild?: (input: { root: string; nativeDir: string }) => Promise<void>
}

async function collectSwiftFiles(dir: string, base: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await collectSwiftFiles(full, base, out)
    else if (entry.isFile() && entry.name.endsWith(".swift")) {
      out.push(relative(base, full).replaceAll("\\", "/"))
    }
  }
}

export async function computeBuildId(nativeDir: string): Promise<string> {
  const base = resolve(nativeDir)
  const files: string[] = []
  const pushIfFile = async (rel: string) => {
    if (existsSync(join(base, rel))) files.push(rel.replaceAll("\\", "/"))
  }
  await pushIfFile("Package.swift")
  await collectSwiftFiles(join(base, "Sources"), base, files)
  await pushIfFile("Resources/Info.plist")
  const buildScript = resolve(base, "..", "..", "scripts", "build-helper.mjs")
  if (existsSync(buildScript)) {
    files.push("scripts/build-helper.mjs")
  }

  const hash = createHash("sha256")
  for (const rel of files.sort()) {
    const full = rel === "scripts/build-helper.mjs" ? buildScript : join(base, rel)
    hash.update(rel)
    hash.update("\0")
    hash.update(await readFile(full))
    hash.update("\0")
  }
  return hash.digest("hex")
}

export async function readHelperMarker(root: string): Promise<HelperMarker | undefined> {
  try {
    const raw = await readFile(join(root, "bin", "helper-build.json"), "utf8")
    const parsed = JSON.parse(raw)
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.buildId === "string" &&
      typeof parsed.appPath === "string"
    ) {
      return {
        buildId: parsed.buildId,
        appPath: parsed.appPath,
        identity: typeof parsed.identity === "string" ? parsed.identity : undefined,
        builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : undefined,
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

export function nodeExecutableCandidates(
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  const candidates: string[] = []
  const override = env.COMPUTER_USE_NODE_BIN?.trim()
  if (override) candidates.push(override)
  else if (/^node(\.exe)?$/i.test(execPath.split(/[\\/]/).pop() ?? "")) candidates.push(execPath)
  candidates.push(
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
    join(home, ".volta", "bin", "node"),
  )
  return candidates
}

/**
 * Resolves a real Node.js executable for the helper build script. OpenCode Desktop 2.6.6
 * runs server plugins inside its own CLI binary, so `process.execPath` is not Node there.
 */
export function resolveNodeExecutable(
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  for (const candidate of nodeExecutableCandidates(execPath, env, home)) {
    try {
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      // Try the next candidate.
    }
  }
  return "node"
}

function defaultRunBuild(input: { root: string; nativeDir: string }): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      resolveNodeExecutable(),
      [join(input.root, "scripts", "build-helper.mjs")],
      { cwd: input.root, env: { ...process.env, COMPUTER_USE_ROOT: input.root }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const tail = `${stderr || stdout || error.message}`.trim().split("\n").slice(-12).join("\n")
          reject(new Error(`Helper build failed:\n${tail}`))
          return
        }
        resolvePromise()
      },
    )
  })
}

export async function ensureHelperBuilt(
  input: EnsureHelperBuiltInput,
): Promise<{ appPath: string; buildId: string }> {
  const root = resolve(input.root)
  const nativeDir = resolve(input.nativeDir ?? join(root, "native", "ComputerUseHelper"))
  const buildId = await computeBuildId(nativeDir)
  const marker = await readHelperMarker(root)
  if (!input.force && marker && marker.buildId === buildId && existsSync(marker.appPath)) {
    return { appPath: marker.appPath, buildId }
  }

  await (input.runBuild ?? defaultRunBuild)({ root, nativeDir })
  const fresh = await readHelperMarker(root)
  if (!fresh) {
    throw new Error("Helper build finished but bin/helper-build.json is missing.")
  }
  if (fresh.buildId !== buildId) {
    throw new Error("Helper build finished but its marker does not match the current sources.")
  }
  if (!existsSync(fresh.appPath)) {
    throw new Error(`Helper build finished but the app bundle is missing: ${fresh.appPath}`)
  }
  return { appPath: fresh.appPath, buildId }
}
