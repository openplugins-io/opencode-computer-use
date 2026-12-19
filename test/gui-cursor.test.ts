import { createRequire } from "node:module"
import { describe, expect, it } from "vitest"

const requireGui = createRequire(import.meta.url)
const {
  clamp01,
  normalizeCursor,
  cursorPoint,
  interpolatePoint,
  displayRect,
} = requireGui("../gui/cursor.js") as any

describe("gui cursor helpers", () => {
  it("clamps values into 0..1", () => {
    expect(clamp01(0.4)).toBe(0.4)
    expect(clamp01(-2)).toBe(0)
    expect(clamp01(4)).toBe(1)
    expect(clamp01(Number.NaN)).toBe(0)
    expect(clamp01(undefined)).toBe(0)
  })

  it("normalizes window-local cursors and handles missing or zero sizes", () => {
    expect(normalizeCursor({ x: 200, y: 120 }, { width: 800, height: 600 })).toEqual({
      x: 0.25,
      y: 0.2,
    })
    expect(normalizeCursor({ x: 200, y: 120 }, { logicalWidth: 800, logicalHeight: 600 })).toEqual({
      x: 0.25,
      y: 0.2,
    })
    expect(normalizeCursor({ x: 900, y: -20 }, { width: 800, height: 600 })).toEqual({
      x: 1,
      y: 0,
    })
    expect(normalizeCursor({ x: 200, y: 120 }, { width: 0, height: 600 })).toEqual({ x: 0, y: 0 })
    expect(normalizeCursor({ x: 200, y: 120 }, { width: 800, height: 0 })).toEqual({ x: 0, y: 0 })
    expect(normalizeCursor({ x: 200, y: 120 }, undefined)).toEqual({ x: 0, y: 0 })
    expect(normalizeCursor(undefined, { width: 800, height: 600 })).toEqual({ x: 0, y: 0 })
  })

  it("maps a window-local cursor into a display rect", () => {
    const rect = { left: 24, top: 30, width: 416, height: 312 }
    const point = cursorPoint({ x: 200, y: 120 }, rect, { width: 800, height: 600 })
    expect(point.x).toBeCloseTo(128)
    expect(point.y).toBeCloseTo(30 + (120 / 600) * 312)
    expect(
      cursorPoint({ x: 200, y: 120 }, rect, { logicalWidth: 800, logicalHeight: 600 }),
    ).toEqual(point)
    const edge = cursorPoint({ x: 9999, y: 9999 }, rect, { width: 800, height: 600 })
    expect(edge.x).toBeCloseTo(24 + 416)
    expect(edge.y).toBeCloseTo(30 + 312)
  })

  it("preserves aspect ratio and centers the display rect", () => {
    const wide = displayRect(520, 312, 800, 600)
    expect(wide).toEqual({ left: 52, top: 0, width: 416, height: 312 })
    expect(wide.width / wide.height).toBeCloseTo(800 / 600)
    expect(wide.left + wide.width).toBeLessThanOrEqual(520)

    const tall = displayRect(520, 480, 800, 600)
    expect(tall).toEqual({ left: 0, top: 45, width: 520, height: 390 })
    expect(tall.top + tall.height).toBeLessThanOrEqual(480)

    expect(displayRect(0, 300, 800, 600)).toEqual({ left: 0, top: 0, width: 0, height: 0 })
    expect(displayRect(300, 300, 0, 600)).toEqual({ left: 0, top: 0, width: 0, height: 0 })
    expect(displayRect(300, 300, 800, 0)).toEqual({ left: 0, top: 0, width: 0, height: 0 })
  })

  it("interpolates points and clamps the interpolation fraction", () => {
    expect(interpolatePoint({ x: 10, y: 20 }, { x: 30, y: 60 }, 0.5)).toEqual({ x: 20, y: 40 })
    expect(interpolatePoint({ x: 10, y: 20 }, { x: 30, y: 60 }, 0)).toEqual({ x: 10, y: 20 })
    expect(interpolatePoint({ x: 10, y: 20 }, { x: 30, y: 60 }, 1)).toEqual({ x: 30, y: 60 })
    expect(interpolatePoint({ x: 10, y: 20 }, { x: 30, y: 60 }, 5)).toEqual({ x: 30, y: 60 })
    expect(interpolatePoint({ x: 10, y: 20 }, { x: 30, y: 60 }, -1)).toEqual({ x: 10, y: 20 })
  })
})
