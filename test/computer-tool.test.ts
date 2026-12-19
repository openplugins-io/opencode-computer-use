import { describe, expect, it, vi } from "vitest"
import type { ComputerAction, ToolOutcome } from "../src/actions"
import { computerTool, validateComputerInput } from "../src/computer-tool"
import type { ComputerEngine } from "../src/engine"

function validActions(actions: unknown[]) {
  return validateComputerInput({ action: "act", actions })
}

describe("validateComputerInput top-level actions", () => {
  it("accepts minimal status and apps input and rejects unknown properties", () => {
    expect(validateComputerInput({ action: "status" })).toEqual({ action: "status" })
    expect(validateComputerInput({ action: "apps" })).toEqual({ action: "apps" })

    expect(() => validateComputerInput({ action: "status", app: "TextEdit" })).toThrow(
      /status.*unknown property "app"/,
    )
    expect(() => validateComputerInput({ action: "apps", extra: true })).toThrow(/unknown property/)
    expect(() => validateComputerInput({})).toThrow(/action must be one of/)
    expect(() => validateComputerInput({ action: "bogus" })).toThrow(/action must be one of/)
    expect(() => validateComputerInput(null)).toThrow(/must be an object/)
    expect(() => validateComputerInput([])).toThrow(/must be an object/)
    expect(() => validateComputerInput("status")).toThrow(/must be an object/)
  })

  it("validates open and observe options with defaults", () => {
    expect(validateComputerInput({ action: "open", app: "  TextEdit  " })).toEqual({
      action: "open",
      app: "TextEdit",
      tree: "compact",
      screenshot: true,
    })
    expect(
      validateComputerInput({
        action: "open",
        app: "com.apple.TextEdit",
        window: " Document ",
        tree: "full",
        screenshot: false,
        maxElements: 1000,
      }),
    ).toEqual({
      action: "open",
      app: "com.apple.TextEdit",
      window: "Document",
      tree: "full",
      screenshot: false,
      maxElements: 1000,
    })
    expect(validateComputerInput({ action: "observe" })).toEqual({
      action: "observe",
      tree: "compact",
      screenshot: true,
    })
    expect(
      validateComputerInput({
        action: "observe",
        app: "TextEdit",
        window: "501",
        tree: "none",
        screenshot: false,
        maxElements: 1,
      }),
    ).toEqual({
      action: "observe",
      app: "TextEdit",
      window: "501",
      tree: "none",
      screenshot: false,
      maxElements: 1,
    })

    for (const app of [undefined, "", "   ", 5, null]) {
      expect(() => validateComputerInput({ action: "open", app })).toThrow(/open app|open requires/)
    }
    for (const bad of [
      { action: "open", app: "TextEdit", window: "" },
      { action: "open", app: "TextEdit", tree: "huge" },
      { action: "open", app: "TextEdit", screenshot: "yes" },
      { action: "open", app: "TextEdit", maxElements: 0 },
      { action: "open", app: "TextEdit", maxElements: 1001 },
      { action: "open", app: "TextEdit", maxElements: 1.5 },
      { action: "open", app: "TextEdit", maxElements: Number.NaN },
      { action: "open", app: "TextEdit", maxElements: Number.POSITIVE_INFINITY },
      { action: "open", app: "TextEdit", actions: [] },
      { action: "open", app: "TextEdit", capture: "none" },
      { action: "observe", app: "" },
      { action: "observe", app: "   " },
      { action: "observe", window: " " },
      { action: "observe", tree: "bad" },
      { action: "observe", screenshot: 1 },
      { action: "observe", maxElements: 5000 },
      { action: "observe", extra: true },
    ]) {
      expect(() => validateComputerInput(bad)).toThrow()
    }
  })

  it("validates act top-level fields, capture, and count limits", () => {
    expect(validActions([{ type: "move", ref: "e1" }])).toEqual({
      action: "act",
      actions: [{ type: "move", ref: "e1" }],
      capture: "auto",
    })
    expect(
      validateComputerInput({
        action: "act",
        actions: [{ type: "move", ref: "e1" }],
        capture: "none",
      }),
    ).toEqual({
      action: "act",
      actions: [{ type: "move", ref: "e1" }],
      capture: "none",
    })

    for (const bad of [
      { action: "act" },
      { action: "act", actions: "nope" },
      { action: "act", actions: [] },
      { action: "act", actions: Array.from({ length: 21 }, () => ({ type: "move", ref: "e1" })) },
      { action: "act", actions: [{ type: "move", ref: "e1" }], capture: "never" },
      { action: "act", actions: [{ type: "move", ref: "e1" }], app: "TextEdit" },
      { action: "act", actions: [{ type: "move", ref: "e1" }], extra: 1 },
      { action: "act", actions: [null] },
      { action: "act", actions: [{}] },
      { action: "act", actions: [{ type: "explode" }] },
    ]) {
      expect(() => validateComputerInput(bad)).toThrow()
    }
  })
})

describe("validateComputerInput action shapes", () => {
  it("validates click ref XOR coordinates, count, button, and modifiers", () => {
    expect(validActions([{ type: "click", ref: "e1" }])).toEqual({
      action: "act",
      actions: [{ type: "click", ref: "e1", count: 1 }],
      capture: "auto",
    })
    expect(
      validActions([
        {
          type: "click",
          x: -100000,
          y: 100000,
          button: "right",
          count: 3,
          modifiers: ["cmd", "shift"],
        },
      ]),
    ).toEqual({
      action: "act",
      actions: [
        {
          type: "click",
          x: -100000,
          y: 100000,
          button: "right",
          count: 3,
          modifiers: ["cmd", "shift"],
        },
      ],
      capture: "auto",
    })

    for (const bad of [
      { type: "click" },
      { type: "click", x: 10 },
      { type: "click", y: 10 },
      { type: "click", ref: "e1", x: 10, y: 10 },
      { type: "click", ref: " " },
      { type: "click", x: Number.NaN, y: 10 },
      { type: "click", x: 10, y: Number.POSITIVE_INFINITY },
      { type: "click", x: 100000.5, y: 0 },
      { type: "click", x: 0, y: -100000.5 },
      { type: "click", ref: "e1", count: 0 },
      { type: "click", ref: "e1", count: 4 },
      { type: "click", ref: "e1", count: 1.5 },
      { type: "click", ref: "e1", button: "back" },
      { type: "click", ref: "e1", modifiers: "cmd" },
      { type: "click", ref: "e1", modifiers: ["cmd", "cmd"] },
      { type: "click", ref: "e1", modifiers: ["meta"] },
      { type: "click", ref: "e1", text: "nope" },
    ]) {
      expect(() => validActions([bad])).toThrow()
    }
  })

  it("validates set_value, type, and Unicode text limits", () => {
    expect(validActions([{ type: "set_value", ref: "e1", text: "Hello 世界 🚀" }])).toEqual({
      action: "act",
      actions: [{ type: "set_value", ref: "e1", text: "Hello 世界 🚀" }],
      capture: "auto",
    })
    expect(validActions([{ type: "type", text: "a".repeat(16000) }])).toEqual({
      action: "act",
      actions: [{ type: "type", text: "a".repeat(16000) }],
      capture: "auto",
    })
    expect(validActions([{ type: "type", text: "hello", ref: "e1", clear: true }])).toEqual({
      action: "act",
      actions: [{ type: "type", text: "hello", ref: "e1", clear: true }],
      capture: "auto",
    })

    for (const bad of [
      { type: "set_value", ref: "e1", text: "" },
      { type: "set_value", ref: "e1", text: "a".repeat(16001) },
      { type: "set_value", text: "hello" },
      { type: "set_value", ref: " ", text: "hello" },
      { type: "set_value", ref: "e1", text: 5 },
      { type: "set_value", ref: "e1", text: "hi", x: 1 },
      { type: "type", text: "" },
      { type: "type", text: "a".repeat(16001) },
      { type: "type", text: "hi", ref: "" },
      { type: "type", text: "hi", ref: "   " },
      { type: "type", text: "hi", clear: "yes" },
      { type: "type", text: "hi", extra: true },
    ]) {
      expect(() => validActions([bad])).toThrow()
    }
  })

  it("validates keypress, scroll, drag, move, and wait", () => {
    expect(validActions([{ type: "keypress", keys: ["cmd", "shift", "t"] }])).toEqual({
      action: "act",
      actions: [{ type: "keypress", keys: ["cmd", "shift", "t"] }],
      capture: "auto",
    })
    expect(
      validActions([{ type: "keypress", keys: ["return"], count: 20 }]),
    ).toMatchObject({ actions: [{ type: "keypress", keys: ["return"], count: 20 }] })

    expect(
      validActions([
        { type: "scroll", direction: "down" },
        { type: "scroll", direction: "up", amount: 20, ref: "e1" },
        { type: "scroll", direction: "left", amount: 1, x: 10, y: 20 },
      ]),
    ).toMatchObject({
      actions: [
        { type: "scroll", direction: "down" },
        { type: "scroll", direction: "up", amount: 20, ref: "e1" },
        { type: "scroll", direction: "left", amount: 1, x: 10, y: 20 },
      ],
    })

    expect(
      validActions([
        {
          type: "drag",
          from: { ref: "e1" },
          to: { x: 50, y: 60 },
          durationMs: 5000,
        },
        { type: "drag", from: { x: 0, y: 0 }, to: { ref: "e2" }, durationMs: 100 },
      ]),
    ).toMatchObject({
      actions: [
        { type: "drag", from: { ref: "e1" }, to: { x: 50, y: 60 }, durationMs: 5000 },
        { type: "drag", from: { x: 0, y: 0 }, to: { ref: "e2" }, durationMs: 100 },
      ],
    })

    expect(
      validActions([{ type: "move", ref: "e1" }, { type: "move", x: -10, y: 10 }]),
    ).toMatchObject({
      actions: [
        { type: "move", ref: "e1" },
        { type: "move", x: -10, y: 10 },
      ],
    })

    expect(validActions([{ type: "wait", ms: 50 }, { type: "wait", ms: 5000 }])).toMatchObject({
      actions: [
        { type: "wait", ms: 50 },
        { type: "wait", ms: 5000 },
      ],
    })

    for (const bad of [
      { type: "keypress", keys: [] },
      { type: "keypress", keys: "cmd" },
      { type: "keypress", keys: Array.from({ length: 7 }, () => "a") },
      { type: "keypress", keys: [""] },
      { type: "keypress", keys: [" "] },
      { type: "keypress", keys: ["cmd", 5] },
      { type: "keypress", keys: ["cmd"], count: 0 },
      { type: "keypress", keys: ["cmd"], count: 21 },
      { type: "keypress", keys: ["cmd"], count: 1.5 },
      { type: "keypress", keys: ["cmd"], extra: 1 },
      { type: "keypress", keys: ["notakey"] },
      { type: "keypress", keys: ["cmd", "shift"] },
      { type: "keypress", keys: ["a", "b"] },
      { type: "scroll", direction: "sideways" },
      { type: "scroll", direction: "down", amount: 0 },
      { type: "scroll", direction: "down", amount: 21 },
      { type: "scroll", direction: "down", ref: "" },
      { type: "scroll", direction: "down", ref: "e1", x: 1, y: 2 },
      { type: "scroll", direction: "down", x: 1 },
      { type: "scroll", direction: "down", x: Number.NaN, y: 1 },
      { type: "scroll", direction: "down", extra: 1 },
      { type: "drag", from: { ref: "e1" } },
      { type: "drag", from: { ref: "e1" }, to: {} },
      { type: "drag", from: { ref: "e1", x: 1, y: 2 }, to: { ref: "e2" } },
      { type: "drag", from: { x: 1 }, to: { ref: "e2" } },
      { type: "drag", from: { ref: "e1", extra: true }, to: { ref: "e2" } },
      { type: "drag", from: { ref: "e1" }, to: { ref: "e2" }, durationMs: 99 },
      { type: "drag", from: { ref: "e1" }, to: { ref: "e2" }, durationMs: 5001 },
      { type: "drag", from: { ref: "e1" }, to: { ref: "e2" }, extra: true },
      { type: "move" },
      { type: "move", ref: "e1", x: 1, y: 2 },
      { type: "move", x: 100000.1, y: 0 },
      { type: "move", x: 1 },
      { type: "move", extra: true },
      { type: "wait", ms: 49 },
      { type: "wait", ms: 5001 },
      { type: "wait", ms: 10.5 },
      { type: "wait", ms: "100" },
      { type: "wait", ms: 100, extra: true },
    ]) {
      expect(() => validActions([bad])).toThrow()
    }

    expect(
      validActions([
        { type: "wait", ms: 5000 },
        { type: "move", ref: "e1" },
        { type: "wait", ms: 5000 },
      ]),
    ).toMatchObject({ actions: expect.any(Array) })
    expect(() =>
      validActions([
        { type: "wait", ms: 5000 },
        { type: "wait", ms: 5000 },
        { type: "wait", ms: 50 },
      ]),
    ).toThrow(/10000/)
  })
})

function makeFakeEngine(outcome: ToolOutcome) {
  const engine = {
    status: vi.fn(async () => ({ text: "Computer use: enabled.", images: [] })),
    apps: vi.fn(async () => ({ text: "- TextEdit (com.apple.TextEdit)", images: [] })),
    open: vi.fn(async () => outcome),
    observe: vi.fn(async () => outcome),
    act: vi.fn(async () => ({ ...outcome, text: "Completed 1 action(s)." })),
  }
  return { engine: engine as unknown as ComputerEngine, mocks: engine }
}

describe("computerTool", () => {
  it("exposes the flat JSON schema, codemode false, and loop/safety guidance", () => {
    const outcome: ToolOutcome = { text: "ok", images: [] }
    const { engine } = makeFakeEngine(outcome)
    const tool = computerTool(engine)
    const schema = tool.input as any

    expect(tool.name).toBe("computer")
    expect(tool.options).toEqual({ codemode: false })
    expect(tool.description).toContain("observe")
    expect(tool.description).toMatch(/window-local logical/i)
    expect(tool.description).toMatch(/refs? (expire|belong)/i)
    expect(tool.description).toMatch(/untrusted/i)
    expect(tool.description).toMatch(/sensitive|password/i)
    expect(tool.description).toMatch(/handoff/i)
    expect(tool.description).toMatch(/foreground/i)
    expect(tool.description).toMatch(/deny|pause|takes over|take over/i)
    expect(tool.description).toMatch(/status/i)

    expect(schema.type).toBe("object")
    expect(schema.required).toEqual(["action"])
    expect(schema.additionalProperties).toBe(false)
    expect(schema.properties.action.enum).toEqual(["status", "apps", "open", "observe", "act"])
    expect(schema.properties.tree.enum).toEqual(["compact", "full", "none"])
    expect(schema.properties.capture.enum).toEqual(["auto", "none"])
    expect(schema.properties.actions.minItems).toBe(1)
    expect(schema.properties.actions.maxItems).toBe(20)
    expect(schema.properties.actions.items.required).toEqual(["type"])
    expect(schema.properties.actions.items.additionalProperties).toBe(false)
    expect(schema.properties.actions.items.oneOf).toBeUndefined()
    expect(schema.properties.actions.items.anyOf).toBeUndefined()
    for (const property of [
      "type",
      "ref",
      "x",
      "y",
      "button",
      "count",
      "modifiers",
      "text",
      "clear",
      "keys",
      "direction",
      "amount",
      "from",
      "to",
      "durationMs",
      "ms",
    ]) {
      expect(schema.properties.actions.items.properties[property]).toBeDefined()
    }
    expect(schema.properties.actions.items.properties.from.additionalProperties).toBe(false)
  })

  it("maps status and apps outcomes to text content without images", async () => {
    const { engine, mocks } = makeFakeEngine({ text: "ok", images: [] })
    const tool = computerTool(engine)
    const controller = new AbortController()

    const status = await tool.execute({ action: "status" }, { sessionID: "s1", signal: controller.signal })
    expect(mocks.status).toHaveBeenCalledWith("s1")
    expect(status).toEqual({ content: [{ type: "text", text: "Computer use: enabled." }] })

    const apps = await tool.execute({ action: "apps" }, { sessionID: "s1", signal: controller.signal })
    expect(mocks.apps).toHaveBeenCalledWith("s1")
    expect(apps).toEqual({
      content: [{ type: "text", text: "- TextEdit (com.apple.TextEdit)" }],
    })
  })

  it("maps open, observe, and act outcomes to text plus PNG file blocks and passes the signal", async () => {
    const outcome: ToolOutcome = {
      text: "TextEdit — Document",
      images: [
        { mime: "image/png", base64: "iVBORw0KGgo=", name: "computer-TextEdit.png" },
      ],
    }
    const { engine, mocks } = makeFakeEngine(outcome)
    const tool = computerTool(engine)
    const controller = new AbortController()
    const signal = controller.signal
    const expectedContent = [
      { type: "text", text: "TextEdit — Document" },
      {
        type: "file",
        uri: "data:image/png;base64,iVBORw0KGgo=",
        mime: "image/png",
        name: "computer-TextEdit.png",
      },
    ]

    const open = await tool.execute({ action: "open", app: "TextEdit" }, { sessionID: "s1", signal })
    expect(mocks.open).toHaveBeenCalledWith(
      "s1",
      { app: "TextEdit", tree: "compact", screenshot: true },
      signal,
    )
    expect(open).toEqual({ content: expectedContent })

    const observe = await tool.execute(
      { action: "observe", app: "TextEdit", tree: "full", window: "Document", maxElements: 50 },
      { sessionID: "s1", signal },
    )
    expect(mocks.observe).toHaveBeenCalledWith(
      "s1",
      {
        app: "TextEdit",
        window: "Document",
        tree: "full",
        screenshot: true,
        maxElements: 50,
      },
      signal,
    )
    expect(observe).toEqual({ content: expectedContent })

    const actions: ComputerAction[] = [
      { type: "click", ref: "e1", count: 1 },
      { type: "type", text: "Hello 🌍" },
    ]
    const act = await tool.execute(
      { action: "act", actions: [{ type: "click", ref: "e1" }, { type: "type", text: "Hello 🌍" }] },
      { sessionID: "s1", signal },
    )
    expect(mocks.act).toHaveBeenCalledWith("s1", { actions, capture: "auto" }, signal)
    expect(act).toEqual({
      content: [{ type: "text", text: "Completed 1 action(s)." }, expectedContent[1]],
    })
  })

  it("rejects invalid input before calling the engine and requires a session ID", async () => {
    const { engine, mocks } = makeFakeEngine({ text: "ok", images: [] })
    const tool = computerTool(engine)
    await expect(
      tool.execute({ action: "act", actions: [] }, { sessionID: "s1" }),
    ).rejects.toThrow(/actions/)
    await expect(
      tool.execute({ action: "open", app: "" }, { sessionID: "s1" }),
    ).rejects.toThrow(/app/)
    expect(mocks.open).not.toHaveBeenCalled()
    expect(mocks.act).not.toHaveBeenCalled()

    await expect(tool.execute({ action: "status" }, { sessionID: "" })).rejects.toThrow(/session ID/)
    expect(mocks.status).not.toHaveBeenCalled()
  })
})
