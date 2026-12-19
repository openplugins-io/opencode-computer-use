// Pure cursor mapping helpers for the Computer pane overlay.

/** @param {any} n */
function clamp01(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return 0
  if (n <= 0) return 0
  if (n >= 1) return 1
  return n
}

/** @param {any} size */
function logicalDimensions(size) {
  if (!size || typeof size !== "object") return { width: 0, height: 0 }
  const rawWidth = size.width != null ? size.width : size.logicalWidth
  const rawHeight = size.height != null ? size.height : size.logicalHeight
  const width = typeof rawWidth === "number" && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0
  const height =
    typeof rawHeight === "number" && Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0
  return { width, height }
}

/** @param {any} cursor @param {any} logicalSize */
function normalizeCursor(cursor, logicalSize) {
  const dims = logicalDimensions(logicalSize)
  if (!cursor || typeof cursor !== "object" || !dims.width || !dims.height) {
    return { x: 0, y: 0 }
  }
  const x = Number(cursor.x)
  const y = Number(cursor.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 }
  return { x: clamp01(x / dims.width), y: clamp01(y / dims.height) }
}

/** @param {any} cursor @param {any} rect @param {any} logicalSize */
function cursorPoint(cursor, rect, logicalSize) {
  const normalized = normalizeCursor(cursor, logicalSize)
  const left = rect && typeof rect.left === "number" && Number.isFinite(rect.left) ? rect.left : 0
  const top = rect && typeof rect.top === "number" && Number.isFinite(rect.top) ? rect.top : 0
  const width = rect && typeof rect.width === "number" && Number.isFinite(rect.width) ? rect.width : 0
  const height =
    rect && typeof rect.height === "number" && Number.isFinite(rect.height) ? rect.height : 0
  return {
    x: left + normalized.x * width,
    y: top + normalized.y * height,
  }
}

/** @param {any} from @param {any} to @param {any} t */
function interpolatePoint(from, to, t) {
  const k = clamp01(typeof t === "number" ? t : 0)
  const fx = from && typeof from.x === "number" && Number.isFinite(from.x) ? from.x : 0
  const fy = from && typeof from.y === "number" && Number.isFinite(from.y) ? from.y : 0
  const tx = to && typeof to.x === "number" && Number.isFinite(to.x) ? to.x : 0
  const ty = to && typeof to.y === "number" && Number.isFinite(to.y) ? to.y : 0
  return { x: fx + (tx - fx) * k, y: fy + (ty - fy) * k }
}

/** @param {any} panelW @param {any} panelH @param {any} logicalW @param {any} logicalH */
function displayRect(panelW, panelH, logicalW, logicalH) {
  const pw = typeof panelW === "number" && Number.isFinite(panelW) && panelW > 0 ? panelW : 0
  const ph = typeof panelH === "number" && Number.isFinite(panelH) && panelH > 0 ? panelH : 0
  const lw = typeof logicalW === "number" && Number.isFinite(logicalW) && logicalW > 0 ? logicalW : 0
  const lh = typeof logicalH === "number" && Number.isFinite(logicalH) && logicalH > 0 ? logicalH : 0
  if (!pw || !ph || !lw || !lh) return { left: 0, top: 0, width: 0, height: 0 }
  const ratio = lw / lh
  let width
  let height
  if (pw / ph > ratio) {
    height = ph
    width = height * ratio
  } else {
    width = pw
    height = width / ratio
  }
  const left = (pw - width) / 2
  const top = (ph - height) / 2
  return {
    left: left < 0 ? 0 : left,
    top: top < 0 ? 0 : top,
    width,
    height,
  }
}

module.exports = {
  clamp01,
  normalizeCursor,
  cursorPoint,
  interpolatePoint,
  displayRect,
}
