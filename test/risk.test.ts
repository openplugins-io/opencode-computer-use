import { describe, expect, it } from "vitest"
import type { ComputerAction } from "../src/actions"
import type { HelperPreflight, HelperPreflightTarget } from "../src/helper-protocol"
import { classifyRisk, type RiskContext } from "../src/risk"

function target(overrides: Partial<HelperPreflightTarget> = {}): HelperPreflightTarget {
  return { role: "AXButton", secure: false, ...overrides }
}

function preflight(overrides: Partial<HelperPreflight> = {}): HelperPreflight {
  return {
    preflightId: "p1",
    resolved: true,
    targets: [target({ label: "Save" })],
    focus: undefined,
    windowFlags: { secureFieldFocused: false, hasSecureFields: false, systemDialog: false },
    windowTitle: "Demo",
    ...overrides,
  }
}

function context(action: ComputerAction, overrides: Partial<RiskContext> = {}): RiskContext {
  return {
    action,
    preflight: preflight(),
    bundleId: "com.example.Demo",
    appName: "Demo",
    windowTitle: "Demo",
    settings: { confirmRisky: true, confirmAllActions: false },
    restricted: false,
    ...overrides,
  }
}

const click: ComputerAction = { type: "click", ref: "e1" }
const clickCoords: ComputerAction = { type: "click", x: 40, y: 80 }

describe("classifyRisk handoff rules", () => {
  it("hands off secure targets even when risky confirmations are disabled", () => {
    for (const action of [
      click,
      clickCoords,
      { type: "set_value", ref: "e1", text: "x" } satisfies ComputerAction,
    ]) {
      const verdict = classifyRisk(
        context(action, {
          preflight: preflight({ targets: [target({ ref: "e1", secure: true, label: "Delete" })] }),
          settings: { confirmRisky: false, confirmAllActions: false },
        }),
      )
      expect(verdict.level).toBe("handoff")
    }
  })

  it("hands off system auth bundle IDs and system dialogs", () => {
    expect(
      classifyRisk(
        context(click, { bundleId: "com.apple.SecurityAgent", appName: "SecurityAgent" }),
      ).level,
    ).toBe("handoff")
    expect(
      classifyRisk(
        context(click, {
          preflight: preflight({
            windowFlags: { secureFieldFocused: false, hasSecureFields: false, systemDialog: true },
          }),
        }),
      ).level,
    ).toBe("handoff")
  })

  it("hands off typing and keypresses when a secure field is focused, but not ordinary clicks", () => {
    const secureFlags = {
      secureFieldFocused: true,
      hasSecureFields: true,
      systemDialog: false,
    }
    const securePreflight = preflight({
      windowFlags: secureFlags,
      targets: [target({ label: "Icon Button" })],
      resolved: true,
    })
    expect(
      classifyRisk(
        context({ type: "type", text: "password" }, { preflight: securePreflight }),
      ).level,
    ).toBe("handoff")
    expect(
      classifyRisk(
        context({ type: "keypress", keys: ["return"] }, { preflight: securePreflight }),
      ).level,
    ).toBe("handoff")
    expect(classifyRisk(context(click, { preflight: securePreflight })).level).toBe("safe")
  })

  it("hands off CAPTCHA and browser security warning UI", () => {
    expect(classifyRisk(context(click, { windowTitle: "Verify you are human" })).level).toBe(
      "handoff",
    )
    expect(
      classifyRisk(
        context(click, {
          preflight: preflight({ targets: [target({ label: "I'm not a robot" })] }),
        }),
      ).level,
    ).toBe("handoff")
    expect(
      classifyRisk(
        context(click, { windowTitle: "Your connection is not private" }),
      ).level,
    ).toBe("handoff")
  })
})

describe("classifyRisk coordinate and unresolved targets", () => {
  it("classifies coordinate clicks from the preflight-resolved target, not just refs", () => {
    const verdict = classifyRisk(
      context(clickCoords, {
        preflight: preflight({ targets: [target({ label: "Delete", role: "AXButton" })] }),
      }),
    )
    expect(verdict.level).toBe("confirm")
    expect(verdict.reason).toContain("Delete")
  })

  it("confirms unresolved mutating targets when risky confirmations are on", () => {
    const verdict = classifyRisk(
      context(clickCoords, {
        preflight: preflight({ resolved: false, targets: [] }),
      }),
    )
    expect(verdict.level).toBe("confirm")
    expect(verdict.reason).toMatch(/unidentified|could not identify|unresolved/i)
  })

  it("allows unresolved targets when confirmRisky is off and no other rule applies", () => {
    const verdict = classifyRisk(
      context(clickCoords, {
        preflight: preflight({ resolved: false, targets: [] }),
        settings: { confirmRisky: false, confirmAllActions: false },
      }),
    )
    expect(verdict.level).toBe("safe")
  })
})

describe("classifyRisk risky labels", () => {
  it.each([
    "Delete",
    "Delete Account",
    "Send",
    "Publish",
    "Pay",
    "Buy now",
    "Install",
    "Allow",
    "Reset",
    "Remove from Library",
    "Submit payment",
  ])("confirms %s", (label) => {
    const verdict = classifyRisk(
      context(click, {
        preflight: preflight({ targets: [target({ label })] }),
      }),
    )
    expect(verdict.level).toBe("confirm")
  })

  it.each(["Save", "Open", "Search", "Close", "Cancel", "Back", "Continue"])(
    "leaves %s safe",
    (label) => {
      const verdict = classifyRisk(
        context(click, {
          preflight: preflight({ targets: [target({ label })] }),
        }),
      )
      expect(verdict.level).toBe("safe")
    },
  )

  it("checks title and identifier fields as well as the label", () => {
    expect(
      classifyRisk(
        context(click, {
          preflight: preflight({
            targets: [target({ label: "OK", title: "Delete Item", identifier: "delete-button" })],
          }),
        }),
      ).level,
    ).toBe("confirm")
  })
})

describe("classifyRisk keypress, typing, restrictions, and strict mode", () => {
  it("confirms Return on a risky focused element and Cmd+Q", () => {
    expect(
      classifyRisk(
        context(
          { type: "keypress", keys: ["return"] },
          {
            preflight: preflight({
              targets: [target({ role: "AXButton", label: "Search" })],
              focus: target({ role: "AXButton", label: "Delete" }),
            }),
          },
        ),
      ).level,
    ).toBe("confirm")
    expect(
      classifyRisk(
        context(
          { type: "keypress", keys: ["return"] },
          {
            preflight: preflight({
              targets: [target({ role: "AXTextField", label: "Search" })],
              focus: target({ role: "AXTextField", label: "Search" }),
            }),
          },
        ),
      ).level,
    ).toBe("safe")
    expect(
      classifyRisk(
        context(
          { type: "keypress", keys: ["cmd", "q"] },
          { preflight: preflight({ targets: [], resolved: true }) },
        ),
      ).level,
    ).toBe("confirm")
    expect(
      classifyRisk(
        context(
          { type: "keypress", keys: ["cmd", "k"] },
          { preflight: preflight({ targets: [], resolved: true }) },
        ),
      ).level,
    ).toBe("safe")
  })

  it("confirms typing into sensitive non-secure fields and allows ordinary fields", () => {
    const apiKey = classifyRisk(
      context(
        { type: "type", text: "abc", ref: "e1" },
        {
          preflight: preflight({
            targets: [target({ role: "AXTextField", label: "API key", secure: false })],
            focus: target({ role: "AXTextField", label: "API key", secure: false }),
          }),
        },
      ),
    )
    expect(apiKey.level).toBe("confirm")
    expect(`${apiKey.label} ${apiKey.reason}`).toMatch(/sensitive/i)

    const email = classifyRisk(
      context(
        { type: "type", text: "a@b.com", ref: "e1" },
        {
          preflight: preflight({
            targets: [target({ role: "AXTextField", label: "Email", secure: false })],
            focus: target({ role: "AXTextField", label: "Email", secure: false }),
          }),
        },
      ),
    )
    expect(email.level).toBe("safe")
  })

  it("confirms every mutation in restricted apps and with confirmAllActions, but never move/wait", () => {
    for (const overrides of [
      { restricted: true },
      { settings: { confirmRisky: true, confirmAllActions: true } },
    ] as Partial<RiskContext>[]) {
      expect(classifyRisk(context(click, overrides)).level).toBe("confirm")
      expect(
        classifyRisk(
          context(
            { type: "scroll", direction: "down", amount: 1, ref: "e1" },
            {
              preflight: preflight({ targets: [target({ label: "Save" })] }),
              ...overrides,
            },
          ),
        ).level,
      ).toBe("confirm")
      expect(
        classifyRisk(
          context(
            { type: "move", x: 1, y: 2 },
            {
              preflight: preflight({ targets: [target({ label: "Delete" })] }),
              ...overrides,
            },
          ),
        ).level,
      ).toBe("safe")
      expect(
        classifyRisk(
          context(
            { type: "wait", ms: 100 },
            {
              preflight: preflight({ targets: [target({ label: "Delete" })] }),
              ...overrides,
            },
          ),
        ).level,
      ).toBe("safe")
    }
  })

  it("handoff wins over confirm for secure targets in restricted apps", () => {
    const verdict = classifyRisk(
      context(click, {
        restricted: true,
        preflight: preflight({
          targets: [target({ label: "Delete", secure: true })],
        }),
      }),
    )
    expect(verdict.level).toBe("handoff")
  })
})
