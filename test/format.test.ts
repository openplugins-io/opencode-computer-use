import { describe, expect, it } from "vitest"
import { formatApps, formatObservation, summarizeAction } from "../src/format"
import type { HelperApp, HelperObservation } from "../src/helper-protocol"

function observation(overrides: Partial<HelperObservation> = {}): HelperObservation {
  return {
    snapshotId: "snap-1",
    target: {
      bundleId: "com.apple.TextEdit",
      appName: "TextEdit",
      pid: 1234,
      processStartIdentity: "start-1",
      windowId: 77,
      title: "Untitled",
      logicalWidth: 800,
      logicalHeight: 600,
      originX: 100,
      originY: 120,
      scale: 2,
    },
    treeText: 'e1  button  "Save"  [enabled, AXPress]\ne2  textfield  "Email"  value="a@b.com"  [focused]',
    elements: [],
    truncated: false,
    omitted: 0,
    secureFieldFocused: false,
    hasSecureFields: false,
    systemDialog: false,
    image: {
      pngBase64: "iVBORw0KGgo=",
      imageWidth: 800,
      imageHeight: 600,
      logicalWidth: 800,
      logicalHeight: 600,
    },
    ...overrides,
  }
}

describe("summarizeAction", () => {
  it("summarizes click actions", () => {
    expect(summarizeAction({ type: "click", ref: "e4" }, { refLabel: "Save" })).toBe(
      'click e4 "Save"',
    )
    expect(
      summarizeAction({
        type: "click",
        x: 20,
        y: 30,
        count: 2,
        button: "right",
      }),
    ).toBe("click (20, 30) ×2 right")
    expect(summarizeAction({ type: "click", ref: "e4" })).toBe("click e4")
  })

  it("summarizes set_value without printing the value", () => {
    expect(
      summarizeAction({ type: "set_value", ref: "e7", text: "private" }, { refLabel: "Name" }),
    ).toBe('set_value e7 "Name"')
  })

  it("summarizes type with and without masking", () => {
    expect(summarizeAction({ type: "type", text: "hello" })).toBe('type "hello"')
    expect(summarizeAction({ type: "type", text: "a@b.com", ref: "e7" }, { refLabel: "Email" })).toBe(
      'type into e7 "Email" "a@b.com"',
    )
    expect(
      summarizeAction(
        { type: "type", text: "secret", ref: "e7" },
        { refLabel: "Password", maskText: true },
      ),
    ).toBe('type into e7 "Password" (6 characters, hidden)')
    expect(summarizeAction({ type: "type", text: "secret" }, { maskText: true })).toBe(
      "type (6 characters, hidden)",
    )
  })

  it("summarizes keypress, scroll, drag, move, and wait", () => {
    expect(summarizeAction({ type: "keypress", keys: ["cmd", "shift", "t"] })).toBe(
      "keypress cmd+shift+t",
    )
    expect(summarizeAction({ type: "keypress", keys: ["return"], count: 3 })).toBe(
      "keypress return ×3",
    )
    expect(
      summarizeAction(
        { type: "scroll", direction: "down", amount: 3, ref: "e9" },
        { refLabel: "Inbox" },
      ),
    ).toBe('scroll down 3 on e9 "Inbox"')
    expect(summarizeAction({ type: "scroll", direction: "up", x: 10, y: 20 })).toBe(
      "scroll up 1 at (10, 20)",
    )
    expect(
      summarizeAction({
        type: "drag",
        from: { x: 10, y: 10 },
        to: { x: 50, y: 50 },
      }),
    ).toBe("drag (10, 10) → (50, 50)")
    expect(
      summarizeAction(
        { type: "drag", from: { ref: "e1" }, to: { ref: "e2" } },
        { refLabel: "Source" },
      ),
    ).toBe('drag e1 "Source" → e2')
    expect(summarizeAction({ type: "move", x: 10, y: 10 })).toBe("move (10, 10)")
    expect(summarizeAction({ type: "move", ref: "e3" }, { refLabel: "OK" })).toBe('move e3 "OK"')
    expect(summarizeAction({ type: "wait", ms: 300 })).toBe("wait 300ms")
  })
})

describe("formatObservation", () => {
  it("includes app, window geometry, and tree text", () => {
    const text = formatObservation(observation())
    expect(text).toContain("TextEdit — Untitled (com.apple.TextEdit)")
    expect(text).toContain("Window: 800×600 logical points; image 800×600 px (1:1)")
    expect(text).toContain('e1  button  "Save"  [enabled, AXPress]')
    expect(text).not.toContain("Tree truncated")
  })

  it("warns when the image is scaled from logical points", () => {
    const text = formatObservation(
      observation({
        target: {
          ...observation().target,
          logicalWidth: 2000,
          logicalHeight: 1000,
        },
        image: {
          pngBase64: "x",
          imageWidth: 1600,
          imageHeight: 800,
          logicalWidth: 2000,
          logicalHeight: 1000,
        },
      }),
    )
    expect(text).toContain(
      "image 1600×800 px (scaled from 2000×1000 logical points; actions use window-local logical points)",
    )
  })

  it("marks secure focus and system dialogs", () => {
    const text = formatObservation(
      observation({ secureFieldFocused: true, systemDialog: true }),
    )
    expect(text).toContain("[secure field focused]")
    expect(text).toContain("[system dialog]")
  })

  it("handles empty trees and appends a truncation note when missing", () => {
    const empty = formatObservation(observation({ treeText: "" }))
    expect(empty).toContain("No accessibility elements were returned.")

    const truncated = formatObservation(
      observation({ treeText: "e1  button  \"Save\"", truncated: true, omitted: 12 }),
    )
    expect(truncated).toContain(
      '(Tree truncated: 12 elements omitted; use tree="full" or a higher maxElements.)',
    )

    const alreadyNoted = formatObservation(
      observation({
        treeText: "e1  button  \"Save\"\n… 12 more element(s) omitted",
        truncated: true,
        omitted: 12,
      }),
    )
    expect(alreadyNoted.match(/omitted/g)?.length).toBe(1)
  })
})

describe("formatApps", () => {
  it("lists running apps and policies", () => {
    const apps: HelperApp[] = [
      {
        bundleId: "com.apple.TextEdit",
        name: "TextEdit",
        pid: 100,
        processStartIdentity: "p1",
        active: true,
        hidden: false,
        windowIds: [1],
      },
      {
        bundleId: "com.apple.Notes",
        name: "Notes",
        pid: 200,
        processStartIdentity: "p2",
        active: false,
        hidden: false,
        windowIds: [],
      },
    ]
    const text = formatApps(apps, {
      "com.apple.TextEdit": {
        name: "TextEdit",
        policy: "allow",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      "com.apple.Notes": {
        name: "Notes",
        policy: "ask",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
      "com.tinyspeck.slackmacgap": {
        name: "Slack",
        policy: "deny",
        updatedAt: "2026-12-19T00:00:00.000Z",
      },
    })
    expect(text).toMatch(/TextEdit \(com\.apple\.TextEdit\) — policy: allow — running/)
    expect(text).toMatch(/TextEdit \(com\.apple\.TextEdit\).*active/)
    expect(text).toMatch(/Notes \(com\.apple\.Notes\) — policy: ask — running/)
    expect(text).toMatch(/Slack \(com\.tinyspeck\.slackmacgap\) — policy: deny/)
    expect(text).not.toMatch(/TextEdit.*\(not running\)/)
  })

  it("reports when nothing is running or saved", () => {
    expect(formatApps([], {})).toBe("No running apps and no saved app policies.")
  })
})
