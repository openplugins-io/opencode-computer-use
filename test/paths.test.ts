import { describe, expect, it } from "vitest"
import {
  computerUseConfigPath,
  computerUseRuntimeDir,
  computerUseStateDir,
  helperRuntimePaths,
  opencodeConfigDir,
} from "../src/paths"

describe("paths", () => {
  it("uses XDG_CONFIG_HOME for config", () => {
    expect(opencodeConfigDir({ XDG_CONFIG_HOME: "/x", HOME: "/home/u" })).toBe("/x/opencode")
    expect(computerUseConfigPath({ XDG_CONFIG_HOME: "/x", HOME: "/home/u" })).toBe(
      "/x/opencode/computer-use.json",
    )
  })

  it("falls back to ~/.config for config", () => {
    expect(computerUseConfigPath({ HOME: "/home/u" })).toBe(
      "/home/u/.config/opencode/computer-use.json",
    )
  })

  it("uses XDG_STATE_HOME or ~/.local/state for state", () => {
    expect(computerUseStateDir({ XDG_STATE_HOME: "/state", HOME: "/home/u" })).toBe(
      "/state/opencode/computer-use",
    )
    expect(computerUseStateDir({ HOME: "/home/u" })).toBe(
      "/home/u/.local/state/opencode/computer-use",
    )
  })

  it("uses a short uid-scoped runtime directory", () => {
    expect(computerUseRuntimeDir(501)).toBe("/tmp/opencode-computer-use-501")
  })

  it("resolves helper socket and token paths", () => {
    expect(helperRuntimePaths("/tmp/opencode-computer-use-501")).toEqual({
      dir: "/tmp/opencode-computer-use-501",
      socketPath: "/tmp/opencode-computer-use-501/h.sock",
      tokenPath: "/tmp/opencode-computer-use-501/t",
    })
    expect(helperRuntimePaths()).toEqual({
      dir: computerUseRuntimeDir(),
      socketPath: `${computerUseRuntimeDir()}/h.sock`,
      tokenPath: `${computerUseRuntimeDir()}/t`,
    })
  })
})
