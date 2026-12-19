import { homedir } from "node:os"
import { join } from "node:path"

function home(env: NodeJS.ProcessEnv): string {
  return env.HOME || homedir()
}

export function opencodeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || join(home(env), ".config")
  return join(base, "opencode")
}

export function computerUseConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(opencodeConfigDir(env), "computer-use.json")
}

export function computerUseStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_STATE_HOME || join(home(env), ".local", "state")
  return join(base, "opencode", "computer-use")
}

export function computerUseRuntimeDir(uid: number = process.getuid?.() ?? 0): string {
  return `/tmp/opencode-computer-use-${uid}`
}

export function helperRuntimePaths(runtimeDir: string = computerUseRuntimeDir()): {
  dir: string
  socketPath: string
  tokenPath: string
} {
  return {
    dir: runtimeDir,
    socketPath: join(runtimeDir, "h.sock"),
    tokenPath: join(runtimeDir, "t"),
  }
}
