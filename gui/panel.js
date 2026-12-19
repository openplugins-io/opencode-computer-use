// Computer pane: live frame preview, virtual agent cursor, attention cards,
// activity feed, and session controls.

const ui = require("@opencode/ui")
const { bringToFront, labels } = require("./copy")
const { sessionRpc } = require("./rpc")
const {
  approvalDecision,
  activityItems,
  createPanelState,
  errorText,
  frameIntervalMs,
  memoVersion,
  pendingButtons,
  pendingDetail,
  phaseLabel,
  phaseTone,
  stateKey,
} = require("./state")
const { cursorPoint, displayRect, interpolatePoint } = require("./cursor")

const FRAME_MAX_WIDTH = 960
const FRAME_MAX_SIZE = 1200
const PENDING_FRAME_POLL_SECONDS = 0.03
const CURSOR_ANIM_MS = 180
const POLL_TICK_SECONDS = 0.25
const STATE_POLL_TICKS = 4

const HEADER_TITLE = Object.freeze({
  size: 14,
  weight: "semibold",
  lineHeight: 20,
  color: "text-strong",
  truncate: true,
})
const HEADER_SUB = Object.freeze({
  size: 12,
  lineHeight: 17,
  color: "text-weak",
  truncate: true,
})
const SECTION_TITLE = Object.freeze({
  size: 11,
  weight: "semibold",
  lineHeight: 16,
  color: "text-weaker",
})
const BODY = Object.freeze({
  size: 12,
  lineHeight: 18,
  color: "text-base",
  wrap: true,
})
const MUTED_BODY = Object.freeze({
  size: 12,
  lineHeight: 18,
  color: "text-muted",
  wrap: true,
})
const ERROR_TEXT = Object.freeze({
  size: 12,
  lineHeight: 18,
  color: "status-danger",
  role: "alert",
  wrap: true,
})
const CARD = Object.freeze({
  w: "full",
  pad: 10,
  radius: 8,
  borderWidth: 0.5,
})

function cancelHandle(handle) {
  if (!handle || typeof handle.cancel !== "function") return
  try {
    handle.cancel()
  } catch {
    // The host may already have cancelled the task.
  }
}

function rpcFor(env, entry) {
  return sessionRpc(
    env.rpc,
    entry.sessionId,
    entry.directory ? { directory: entry.directory } : undefined,
  )
}

function releaseImage(Images, image) {
  if (!image) return
  try {
    Images.Release(image)
  } catch {
    // The host may already have evicted the handle.
  }
}

function imageStatus(Images, image) {
  if (!image) return "none"
  try {
    const state = Images.State(image)
    return state && typeof state.status === "string" ? state.status : "none"
  } catch {
    return "failed"
  }
}

function decodeJpeg(Images, jpeg) {
  if (typeof jpeg !== "string" || jpeg.length === 0) return null
  try {
    if (typeof Images.Load !== "function") return null
    const src = jpeg.startsWith("data:") ? jpeg : `data:image/jpeg;base64,${jpeg}`
    return Images.Load(src, { maxSize: FRAME_MAX_SIZE }) || null
  } catch {
    return null
  }
}

function targetKey(state) {
  const target = state && state.target
  if (!target) return ""
  return `${target.bundleId || ""}:${target.pid || ""}:${target.windowId || ""}`
}

function clearCursor(entry) {
  if (entry.cursorTimer) {
    cancelHandle(entry.cursorTimer)
    entry.cursorTimer = null
  }
  entry.cursor = undefined
  entry.cursorShown = false
  entry.cursorAnim = undefined
}

function scheduleCursorTick(env, entry) {
  if (!entry.cursorAnim || entry.closed || env.disposed) return
  if (entry.cursorTimer) cancelHandle(entry.cursorTimer)
  entry.cursorTimer = task.delay(PENDING_FRAME_POLL_SECONDS, () => {
    entry.cursorTimer = null
    if (entry.closed || env.disposed) return
    if (entry.cursorAnim) {
      const elapsed = Date.now() - entry.cursorAnim.startedAt
      if (elapsed >= CURSOR_ANIM_MS) {
        entry.cursorAnim = undefined
      } else {
        scheduleCursorTick(env, entry)
      }
      env.redraw()
    }
  })
}

function applyCursor(env, entry, cursor) {
  if (!cursor || typeof cursor !== "object") return
  const x = Number(cursor.x)
  const y = Number(cursor.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  const previous = entry.cursor
  const changed =
    !previous ||
    previous.x !== x ||
    previous.y !== y ||
    previous.seq !== cursor.seq ||
    previous.action !== cursor.action
  entry.cursor = {
    x,
    y,
    seq: typeof cursor.seq === "number" ? cursor.seq : 0,
    ...(typeof cursor.action === "string" && cursor.action ? { action: cursor.action } : {}),
  }
  entry.cursorShown = true
  if (changed) {
    entry.cursorAnim = {
      from: previous ? { x: previous.x, y: previous.y } : { x, y },
      to: { x, y },
      startedAt: Date.now(),
      action: entry.cursor.action,
    }
    scheduleCursorTick(env, entry)
  }
}

function clearPendingFrame(env, entry) {
  if (entry.pendingFrameTimer) {
    cancelHandle(entry.pendingFrameTimer)
    entry.pendingFrameTimer = null
  }
  if (entry.pendingFrameImage) {
    releaseImage(env.Images, entry.pendingFrameImage)
    entry.pendingFrameImage = undefined
  }
  entry.pendingFrameJpeg = undefined
  entry.pendingFrameWidth = undefined
  entry.pendingFrameHeight = undefined
  entry.pendingFrameLogicalWidth = undefined
  entry.pendingFrameLogicalHeight = undefined
  entry.pendingFrameToken = undefined
}

function clearFrame(env, entry) {
  if (entry.frameTimer) {
    cancelHandle(entry.frameTimer)
    entry.frameTimer = null
  }
  clearPendingFrame(env, entry)
  const previous = entry.frameImage
  entry.frameImage = undefined
  if (previous) releaseImage(env.Images, previous)
  entry.frameJpeg = undefined
  entry.frameWidth = undefined
  entry.frameHeight = undefined
  entry.logicalWidth = undefined
  entry.logicalHeight = undefined
  entry.frameToken = undefined
  entry.frameError = undefined
  entry.frameRequestSeq = (entry.frameRequestSeq || 0) + 1
  entry.frameFetching = false
  entry.frameRetryAt = 0
  clearCursor(entry)
}

function promotePendingFrame(env, entry) {
  if (!entry || entry.closed || env.disposed || !entry.pendingFrameImage) return
  const status = imageStatus(env.Images, entry.pendingFrameImage)
  if (status === "loading") {
    if (!entry.pendingFrameTimer) {
      entry.pendingFrameTimer = task.delay(PENDING_FRAME_POLL_SECONDS, () => {
        entry.pendingFrameTimer = null
        promotePendingFrame(env, entry)
      })
    }
    return
  }
  if (status === "failed") {
    clearPendingFrame(env, entry)
    entry.frameError = "The latest frame could not be decoded."
    env.redraw()
    return
  }
  const previous = entry.frameImage
  entry.frameImage = entry.pendingFrameImage
  entry.pendingFrameImage = undefined
  entry.frameJpeg = entry.pendingFrameJpeg
  entry.frameWidth = entry.pendingFrameWidth
  entry.frameHeight = entry.pendingFrameHeight
  entry.logicalWidth = entry.pendingFrameLogicalWidth
  entry.logicalHeight = entry.pendingFrameLogicalHeight
  entry.frameToken = entry.pendingFrameToken
  entry.pendingFrameJpeg = undefined
  entry.pendingFrameWidth = undefined
  entry.pendingFrameHeight = undefined
  entry.pendingFrameLogicalWidth = undefined
  entry.pendingFrameLogicalHeight = undefined
  entry.pendingFrameToken = undefined
  if (entry.pendingFrameTimer) {
    cancelHandle(entry.pendingFrameTimer)
    entry.pendingFrameTimer = null
  }
  if (previous && previous !== entry.frameImage) releaseImage(env.Images, previous)
  env.redraw()
}

function acceptFrame(env, entry, result) {
  if (!result || typeof result !== "object") return
  if (typeof result.logicalWidth === "number" && result.logicalWidth > 0) {
    entry.logicalWidth = result.logicalWidth
  } else if (result.target && typeof result.target.logicalWidth === "number") {
    entry.logicalWidth = result.target.logicalWidth
  }
  if (typeof result.logicalHeight === "number" && result.logicalHeight > 0) {
    entry.logicalHeight = result.logicalHeight
  } else if (result.target && typeof result.target.logicalHeight === "number") {
    entry.logicalHeight = result.target.logicalHeight
  }
  if (result.token) entry.frameToken = result.token
  if (result.unchanged === true) return
  if (typeof result.jpeg !== "string" || result.jpeg.length === 0) return
  const pending = decodeJpeg(env.Images, result.jpeg)
  if (!pending) {
    entry.frameError = "The latest frame could not be decoded."
    return
  }
  clearPendingFrame(env, entry)
  entry.pendingFrameImage = pending
  entry.pendingFrameJpeg = result.jpeg
  entry.pendingFrameWidth = result.width
  entry.pendingFrameHeight = result.height
  entry.pendingFrameLogicalWidth =
    typeof result.logicalWidth === "number" ? result.logicalWidth : result.target?.logicalWidth
  entry.pendingFrameLogicalHeight =
    typeof result.logicalHeight === "number" ? result.logicalHeight : result.target?.logicalHeight
  entry.pendingFrameToken = result.token
  entry.frameError = undefined
  promotePendingFrame(env, entry)
}

function canPollFrames(env, entry) {
  return !!(
    !env.disposed &&
    entry &&
    !entry.closed &&
    entry.active &&
    entry.state &&
    entry.state.target
  )
}

function scheduleNextFrame(env, entry, delayMs) {
  if (!canPollFrames(env, entry)) return
  if (entry.frameTimer) cancelHandle(entry.frameTimer)
  const fallback = frameIntervalMs(entry.active, entry.state && entry.state.phase)
  const delay =
    typeof delayMs === "number" && Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : fallback
  entry.frameTimer = task.delay(delay / 1000, () => {
    entry.frameTimer = null
    if (canPollFrames(env, entry)) void pollFrame(env, entry)
  })
}

function syncFramePolling(env, entry) {
  if (!canPollFrames(env, entry)) {
    if (entry.frameTimer) {
      cancelHandle(entry.frameTimer)
      entry.frameTimer = null
    }
    return
  }
  if (!entry.frameTimer && !entry.frameFetching) {
    scheduleNextFrame(env, entry, 0)
  }
}

async function pollFrame(env, entry) {
  if (!canPollFrames(env, entry) || entry.frameFetching) return
  const startTarget = targetKey(entry.state)
  const requestId = (entry.frameRequestSeq || 0) + 1
  entry.frameRequestSeq = requestId
  entry.frameFetching = true
  try {
    const rpc = rpcFor(env, entry)
    const result = await rpc("frame", { maxWidth: FRAME_MAX_WIDTH })
    if (
      entry.frameRequestSeq !== requestId ||
      !canPollFrames(env, entry) ||
      targetKey(entry.state) !== startTarget
    ) {
      return
    }
    if (result && typeof result === "object") {
      if (typeof result.error === "string" && result.error) {
        entry.frameError = result.error
        if (result.target) {
          if (typeof result.target.logicalWidth === "number") {
            entry.logicalWidth = result.target.logicalWidth
          }
          if (typeof result.target.logicalHeight === "number") {
            entry.logicalHeight = result.target.logicalHeight
          }
        }
      } else {
        entry.frameError = undefined
        acceptFrame(env, entry, result)
      }
      if (result.cursor) applyCursor(env, entry, result.cursor)
    }
    env.redraw()
  } catch (error) {
    if (
      entry.frameRequestSeq === requestId &&
      canPollFrames(env, entry) &&
      targetKey(entry.state) === startTarget
    ) {
      entry.frameError = errorText(error)
      env.redraw()
    }
  } finally {
    if (entry.frameRequestSeq === requestId) {
      entry.frameFetching = false
      if (canPollFrames(env, entry)) {
        scheduleNextFrame(
          env,
          entry,
          frameIntervalMs(entry.active, entry.state && entry.state.phase),
        )
      }
    }
  }
}

function applyState(env, entry, next) {
  if (!entry || !next || typeof next !== "object") return false
  const key = stateKey(next)
  if (key === entry.stateKey) return false
  const previous = entry.state
  const previousTarget = targetKey(previous)
  const nextTarget = targetKey(next)
  entry.state = next
  entry.stateKey = key
  if (previousTarget !== nextTarget) {
    clearFrame(env, entry)
    entry.error = undefined
  }
  if (next.cursor) applyCursor(env, entry, next.cursor)
  syncFramePolling(env, entry)
  return true
}

async function refreshState(env, entry) {
  if (!entry || entry.closed || env.disposed || entry.fetchingState) return
  entry.fetchingState = true
  try {
    const rpc = rpcFor(env, entry)
    const state = await rpc("state", {})
    if (entry.closed || env.disposed) return
    if (applyState(env, entry, state)) {
      env.redraw()
    } else if (!entry.frameTimer && canPollFrames(env, entry)) {
      syncFramePolling(env, entry)
    }
  } catch (error) {
    if (!entry.closed && !env.disposed) {
      entry.error = errorText(error)
      env.redraw()
    }
  } finally {
    entry.fetchingState = false
  }
}

function startPanel(env, entry) {
  entry.started = true
  task.spawn(async () => {
    await refreshState(env, entry)
    if (entry.closed || env.disposed) return
    if (entry.active && entry.state && entry.state.target) {
      syncFramePolling(env, entry)
    }
  })
  entry.pollTask = task.spawn(async () => {
    let tick = 0
    while (!env.disposed && !entry.closed) {
      await task.wait(POLL_TICK_SECONDS)
      if (env.disposed || entry.closed) break
      if (!entry.active) continue
      tick += 1
      if (tick >= STATE_POLL_TICKS) {
        tick = 0
        void refreshState(env, entry)
      }
      syncFramePolling(env, entry)
    }
  })
}

function ensurePanel(env, props) {
  const sessionId = props && typeof props.sessionId === "string" ? props.sessionId : ""
  let entry = env.panels.get(sessionId)
  if (!entry || entry.closed) {
    entry = createPanelState(sessionId)
    if (props && typeof props.directory === "string") entry.directory = props.directory
    env.panels.set(sessionId, entry)
    startPanel(env, entry)
  }
  if (props && typeof props.directory === "string") entry.directory = props.directory
  const wasActive = entry.active
  entry.active = !!(props && props.active)
  if (entry.active && !wasActive) {
    void refreshState(env, entry)
    syncFramePolling(env, entry)
  } else if (!entry.active && wasActive) {
    if (entry.frameTimer) {
      cancelHandle(entry.frameTimer)
      entry.frameTimer = null
    }
  }
  return entry
}

function onStateChanged(env, sessionId, state) {
  const entry = env.panels.get(sessionId)
  if (!entry || entry.closed) return
  if (applyState(env, entry, state)) {
    env.redraw()
  }
}

function onClose(env, props) {
  const sessionId = props && typeof props.sessionId === "string" ? props.sessionId : ""
  const entry = env.panels.get(sessionId)
  if (!entry) return
  entry.closed = true
  entry.active = false
  if (entry.pollTask) {
    cancelHandle(entry.pollTask)
    entry.pollTask = null
  }
  clearFrame(env, entry)
  env.panels.delete(sessionId)
}

function disposeAll(env) {
  for (const [sessionId, entry] of Array.from(env.panels.entries())) {
    entry.closed = true
    entry.active = false
    if (entry.pollTask) {
      cancelHandle(entry.pollTask)
      entry.pollTask = null
    }
    clearFrame(env, entry)
    env.panels.delete(sessionId)
  }
}

function isState(value) {
  return !!(
    value &&
    typeof value === "object" &&
    typeof value.phase === "string" &&
    Array.isArray(value.activity)
  )
}

function perform(env, entry, run, options) {
  if (!entry || entry.closed || env.disposed || entry.rpcPending) return
  entry.rpcPending = true
  entry.error = undefined
  env.redraw()
  task.spawn(async () => {
    try {
      const result = await run()
      if (entry.closed || env.disposed) return
      if (isState(result)) {
        applyState(env, entry, result)
      }
      if (options && typeof options.after === "function") options.after(result)
    } catch (error) {
      if (!entry.closed && !env.disposed) {
        const message = errorText(error)
        entry.error = message
        if (options && options.toast === false) {
          // Inline error is enough.
        } else if (env.Toast && typeof env.Toast.Error === "function") {
          env.Toast.Error((options && options.toastTitle) || "Computer Use", message)
        }
      }
    } finally {
      entry.rpcPending = false
      env.redraw()
    }
  })
}

function replyApproval(env, entry, pending, buttonId) {
  const decision = approvalDecision(buttonId)
  if (!decision) return
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("approvalReply", { approvalID: pending.id, decision })
    },
    { toastTitle: "Approval failed" },
  )
}

function replyHandoff(env, entry, pending, buttonId) {
  const outcome = buttonId === "done" ? "done" : buttonId === "cancelled" ? "cancelled" : undefined
  if (!outcome) return
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("handoffReply", { handoffID: pending.id, outcome })
    },
    { toastTitle: "Handoff failed" },
  )
}

function togglePaused(env, entry) {
  const state = entry.state
  if (!state) return
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("setPaused", { paused: !state.paused })
    },
    { toastTitle: "Pause failed" },
  )
}

function takeOver(env, entry) {
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("takeOver", {})
    },
    { toastTitle: "Take over failed" },
  )
}

function focusTarget(env, entry) {
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("focusTarget", {})
    },
    { toastTitle: "Could not bring app to front" },
  )
}

function releaseControl(env, entry) {
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("releaseControl", {})
    },
    { toastTitle: "Could not return control" },
  )
}

function requestAccess(env, entry) {
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      await rpc("requestPermissions", {})
      await rpc("refresh", {})
      return await rpc("state", {})
    },
    { toastTitle: "Permission request failed" },
  )
}

function recheck(env, entry) {
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      await rpc("refresh", {})
      return await rpc("state", {})
    },
    { toastTitle: "Recheck failed" },
  )
}

function openPermissionSettings(env, entry, which) {
  perform(
    env,
    entry,
    async () => {
      const rpc = rpcFor(env, entry)
      return await rpc("openPermissionSettings", { which })
    },
    { toastTitle: "Could not open System Settings" },
  )
}

function openSettings(env) {
  try {
    env.Layout.OpenSettings("computer-use")
  } catch {
    // The host may not expose settings pages.
  }
}

function formatActivityTime(at) {
  if (typeof at !== "string" || !at) return ""
  try {
    const date = new Date(at)
    if (Number.isNaN(date.getTime())) return at
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  } catch {
    return at.slice(11, 16)
  }
}

function buildHeader(env, entry, state) {
  const label = phaseLabel(state)
  const tone = phaseTone(state)
  const target = state && state.target
  const title = target && target.name ? target.name : "Computer"
  const subtitle = target
    ? target.title || target.bundleId || "Window"
    : state
      ? "No target"
      : "Connecting…"
  return ui.row(
    {
      key: "comp-header",
      w: "full",
      px: 12,
      pt: 10,
      pb: 8,
      gap: 10,
      align: "center",
      shrink: false,
    },
    [
      ui.box(
        {
          key: "comp-header-icon",
          w: 28,
          h: 28,
          radius: 7,
          fill: "surface-2",
          center: true,
          shrink: false,
        },
        [ui.icon("monitor", { key: "comp-header-glyph", size: 15, color: "icon-weak" })],
      ),
      ui.col({ key: "comp-header-copy", grow: 1, shrink: true, minW: 0, gap: 1 }, [
        ui.text(title, { ...HEADER_TITLE, key: "comp-title" }),
        ui.text(subtitle, { ...HEADER_SUB, key: "comp-subtitle" }),
      ]),
      ui.badge({ key: "comp-phase", text: label, variant: tone }),
    ],
  )
}

function buildOnboarding(env, entry, state) {
  if (!state) return null
  const disabled = state.enabled === false
  const helper = state.helper && typeof state.helper === "object" ? state.helper : {}
  const permissions = helper.permissions && typeof helper.permissions === "object" ? helper.permissions : {}
  const missingAccessibility = permissions.accessibility === false
  const missingScreenRecording = permissions.screenRecording === false
  const helperMissing = helper.ready === false
  if (!disabled && !helperMissing && !missingAccessibility && !missingScreenRecording) return null

  const title = disabled
    ? "Computer use is disabled"
    : helperMissing
      ? "Helper unavailable"
      : "Permissions needed"
  const body = disabled
    ? "Enable Computer Use in Settings to let the agent observe and control apps."
    : helperMissing
      ? `The Computer Use helper is not ready${helper.error ? `: ${helper.error}` : ". It builds and launches on first use."}`
      : "Accessibility and Screen Recording access are needed to observe and control apps. Permissions belong to OpenCode Computer Use."

  const buttons = []
  if (disabled) {
    buttons.push(
      ui.button({
        key: "comp-onboard-open-settings",
        text: labels.openSettingsPage,
        variant: "neutral",
        size: "small",
        onPress: () => openSettings(env),
      }),
    )
  } else {
    const which = missingAccessibility
      ? "accessibility"
      : missingScreenRecording
        ? "screenRecording"
        : "accessibility"
    buttons.push(
      ui.button({
        key: "comp-onboard-request",
        text: labels.requestAccess,
        variant: "primary",
        size: "small",
        disabled: entry.rpcPending,
        onPress: () => requestAccess(env, entry),
      }),
      ui.button({
        key: "comp-onboard-open-settings",
        text: labels.openSystemSettings,
        variant: "neutral",
        size: "small",
        disabled: entry.rpcPending,
        onPress: () => openPermissionSettings(env, entry, which),
      }),
      ui.button({
        key: "comp-onboard-recheck",
        text: labels.recheck,
        variant: "ghost-muted",
        size: "small",
        disabled: entry.rpcPending,
        onPress: () => recheck(env, entry),
      }),
    )
  }

  return ui.box(
    {
      ...CARD,
      key: "comp-onboarding",
      fill: disabled ? "surface-1" : "status-warning-bg",
      border: disabled ? "border-weak" : "status-warning",
    },
    [
      ui.col({ key: "comp-onboarding-col", w: "full", gap: 6 }, [
        ui.row({ key: "comp-onboarding-head", w: "full", gap: 8, align: "center" }, [
          ui.icon("warning", {
            key: "comp-onboarding-icon",
            size: 15,
            color: disabled ? "icon-weak" : "status-warning",
          }),
          ui.text(title, {
            key: "comp-onboarding-title",
            size: 13,
            weight: "semibold",
            lineHeight: 18,
            color: "text-strong",
          }),
        ]),
        ui.text(body, { ...MUTED_BODY, key: "comp-onboarding-body" }),
        ui.row({ key: "comp-onboarding-buttons", w: "full", gap: 6, wrap: true }, buttons),
      ]),
    ],
  )
}

function buildCursorOverlay(entry, view, stageW, stageH, logicalW, logicalH) {
  if (!entry.cursor || !entry.cursorShown) return []
  let cursor = entry.cursor
  if (entry.cursorAnim) {
    if (view && view.reducedMotion) {
      cursor = { ...cursor, ...entry.cursorAnim.to }
    } else {
      const t = (Date.now() - entry.cursorAnim.startedAt) / CURSOR_ANIM_MS
      cursor = { ...cursor, ...interpolatePoint(entry.cursorAnim.from, entry.cursorAnim.to, t) }
    }
  }
  const point = cursorPoint(
    cursor,
    { left: 0, top: 0, width: stageW, height: stageH },
    { width: logicalW, height: logicalH },
  )
  const dot = 12
  const left = Math.max(0, Math.min(Math.max(0, stageW - dot), point.x - dot / 2))
  const top = Math.max(0, Math.min(Math.max(0, stageH - dot), point.y - dot / 2))
  const nodes = []
  const action = entry.cursorAnim && entry.cursorAnim.action ? entry.cursorAnim.action : ""
  if (action) {
    const ring = 22
    const ringLeft = Math.max(0, Math.min(Math.max(0, stageW - ring), point.x - ring / 2))
    const ringTop = Math.max(0, Math.min(Math.max(0, stageH - ring), point.y - ring / 2))
    nodes.push(
      ui.box({
        key: "comp-cursor-ring",
        pin: { left: ringLeft, top: ringTop },
        w: ring,
        h: ring,
        radius: ring / 2,
        border: "accent",
        borderWidth: 1.5,
        opacity: 0.55,
      }),
    )
  }
  nodes.push(
    ui.box({
      key: "comp-cursor",
      pin: { left, top },
      w: dot,
      h: dot,
      radius: dot / 2,
      fill: "accent",
      border: "text-on-accent",
      borderWidth: 2,
      shadow: "floating",
      label: "Agent cursor",
      role: "img",
    }),
  )
  return nodes
}

function buildLiveView(env, entry, view, props, state) {
  const target = state && state.target
  if (!target) {
    return ui.box(
      {
        key: "comp-live-empty",
        w: "full",
        minH: 220,
        radius: 10,
        fill: "bg-weak",
        border: "border-weak",
        borderWidth: 0.5,
        center: true,
        pad: 16,
      },
      [
        ui.col({ key: "comp-live-empty-col", gap: 6, align: "center" }, [
          ui.icon("monitor", { key: "comp-live-empty-icon", size: 24, color: "icon-weaker" }),
          ui.text("No app yet.", {
            key: "comp-live-empty-title",
            size: 13,
            weight: "semibold",
            color: "text-base",
            textAlign: "center",
          }),
          ui.text("Ask the agent to use an app — it will appear here.", {
            key: "comp-live-empty-body",
            size: 12,
            color: "text-muted",
            textAlign: "center",
            wrap: true,
          }),
        ]),
      ],
    )
  }

  const logicalW =
    typeof entry.logicalWidth === "number" && entry.logicalWidth > 0
      ? entry.logicalWidth
      : typeof target.logicalWidth === "number" && target.logicalWidth > 0
        ? target.logicalWidth
        : 800
  const logicalH =
    typeof entry.logicalHeight === "number" && entry.logicalHeight > 0
      ? entry.logicalHeight
      : typeof target.logicalHeight === "number" && target.logicalHeight > 0
        ? target.logicalHeight
        : 600
  const panelWidth = typeof props.width === "number" && props.width > 0 ? props.width : 520
  const panelHeight = typeof props.height === "number" && props.height > 0 ? props.height : 480
  const availableW = Math.max(140, panelWidth - 48)
  const availableH = Math.max(160, Math.min(420, Math.floor(panelHeight * 0.52)))
  const rect = displayRect(availableW, availableH, logicalW, logicalH)
  const stageW = Math.max(1, rect.width)
  const stageH = Math.max(1, rect.height)
  const frameState = imageStatus(env.Images, entry.frameImage)
  const hasFrame = !!entry.frameImage && frameState !== "failed"

  const stageChildren = []
  if (hasFrame) {
    stageChildren.push(
      ui.image({
        key: "comp-frame",
        image: entry.frameImage,
        w: "full",
        h: "full",
        fit: "contain",
        placeholder: "bg-base",
        label: `${target.name || "App"} window`,
      }),
    )
    stageChildren.push(...buildCursorOverlay(entry, view, stageW, stageH, logicalW, logicalH))
  } else {
    stageChildren.push(
      ui.box(
        { key: "comp-frame-empty", w: "full", h: "full", center: true, pad: 12 },
        [
          ui.col({ key: "comp-frame-empty-col", gap: 6, align: "center" }, [
            ui.icon("monitor", {
              key: "comp-frame-empty-icon",
              size: 22,
              color: "icon-weaker",
            }),
            ui.text(
              entry.frameError ? "Screen preview unavailable" : "Waiting for the first frame…",
              {
                key: "comp-frame-empty-title",
                size: 12,
                color: entry.frameError ? "status-danger" : "text-muted",
                textAlign: "center",
              },
            ),
            ...(entry.frameError
              ? [
                  ui.text(entry.frameError, {
                    key: "comp-frame-empty-error",
                    size: 11,
                    lineHeight: 16,
                    color: "text-weaker",
                    textAlign: "center",
                    wrap: true,
                  }),
                ]
              : []),
          ]),
        ],
      ),
    )
  }

  const nodes = [
    ui.box(
      {
        key: "comp-live",
        w: "full",
        radius: 10,
        fill: "bg-weak",
        border: "border-weak",
        borderWidth: 0.5,
        pad: 8,
        align: "center",
        justify: "center",
      },
      [
        ui.box(
          {
            key: "comp-stage",
            w: stageW,
            h: stageH,
            radius: 8,
            clip: true,
            fill: "bg-base",
            border: "border-weak",
            borderWidth: 0.5,
          },
          stageChildren,
        ),
      ],
    ),
    ui.text(
      `${target.name} — ${target.title || "window"} · ${Math.round(logicalW)}×${Math.round(logicalH)} logical points`,
      {
        key: "comp-target-caption",
        size: 11,
        lineHeight: 15,
        color: "text-weaker",
        truncate: true,
      },
    ),
  ]
  if (entry.frameError && hasFrame) {
    nodes.push(
      ui.box(
        {
          key: "comp-frame-error",
          w: "full",
          px: 8,
          py: 6,
          radius: 6,
          fill: "status-danger-bg",
          border: "status-danger",
          borderWidth: 0.5,
        },
        [ui.text(entry.frameError, { ...ERROR_TEXT, key: "comp-frame-error-text" })],
      ),
    )
  }
  return ui.col({ key: "comp-live-wrap", w: "full", gap: 6 }, nodes)
}

function buildPendingCard(env, entry, pending) {
  const buttons = pendingButtons(pending)
  const kind = pending.kind
  const isHandoff = kind === "handoff"
  const isForeground = kind === "foreground"
  const fill = isHandoff ? "status-info-bg" : "status-warning-bg"
  const border = isHandoff ? "status-info" : "status-warning"
  const iconColor = isHandoff ? "status-info" : "status-warning"
  const icon = isHandoff ? "shield" : "warning"
  const title = pending.title || (isHandoff ? "OpenCode needs you" : "Approval needed")
  const detail = pendingDetail(pending)

  const copy = []
  if (kind === "app-access") {
    copy.push(
      "OpenCode can read screen content and act in this app until the session ends or you revoke access in Settings.",
    )
  } else if (isForeground) {
    copy.push(
      "Foreground input uses the real mouse and keyboard and brings the app to the front for this one action.",
    )
  } else if (isHandoff) {
    const appName = (pending.app && pending.app.name) || "the app"
    copy.push(`Handle the request in ${appName}, then choose ${labels.doneResume}.`)
  }

  const children = [
    ui.row({ key: "comp-pending-head", w: "full", gap: 8, align: "center" }, [
      ui.icon(icon, { key: "comp-pending-icon", size: 15, color: iconColor }),
      ui.text(title, {
        key: "comp-pending-title",
        size: 13,
        weight: "semibold",
        lineHeight: 18,
        color: "text-strong",
        grow: 1,
        shrink: true,
        wrap: true,
      }),
    ]),
  ]
  if (detail) {
    children.push(ui.text(detail, { ...BODY, key: "comp-pending-detail" }))
  }
  copy.forEach((line, index) => {
    children.push(ui.text(line, { ...MUTED_BODY, key: `comp-pending-copy-${index}` }))
  })
  children.push(
    ui.row(
      { key: "comp-pending-buttons", w: "full", gap: 6, wrap: true, align: "center" },
      buttons.map((button) =>
        ui.button({
          key: `comp-pending-button-${button.id}`,
          text: button.label,
          variant: /** @type {any} */ (button.variant || "neutral"),
          size: "small",
          disabled: entry.rpcPending,
          onPress: () => {
            if (isHandoff) replyHandoff(env, entry, pending, button.id)
            else replyApproval(env, entry, pending, button.id)
          },
        }),
      ),
    ),
  )

  return ui.box(
    { ...CARD, key: "comp-pending-card", fill, border },
    [ui.col({ key: "comp-pending-col", w: "full", gap: 6 }, children)],
  )
}

function buildHumanCard(state) {
  const appName = state.target && state.target.name ? state.target.name : "the app"
  return ui.box(
    {
      ...CARD,
      key: "comp-human-card",
      fill: "accent-subtle",
      border: "accent",
    },
    [
      ui.col({ key: "comp-human-col", w: "full", gap: 4 }, [
        ui.text("You have control", {
          key: "comp-human-title",
          size: 13,
          weight: "semibold",
          lineHeight: 18,
          color: "text-strong",
        }),
        ui.text(
          `The agent is waiting while you use ${appName}. Return control when you are ready.`,
          { ...MUTED_BODY, key: "comp-human-body" },
        ),
      ]),
    ],
  )
}

function buildAttentionCard(env, entry, state) {
  if (!state) return null
  if (state.pending) return buildPendingCard(env, entry, state.pending)
  if (state.phase === "human") return buildHumanCard(state)
  return null
}

function activityIcon(status) {
  switch (status) {
    case "ok":
      return { icon: "check", color: "status-success" }
    case "waiting":
    case "running":
      return { icon: "status", color: "status-warning" }
    case "info":
      return { icon: "monitor", color: "icon-weak" }
    default:
      return { icon: "xmark-small", color: "status-danger" }
  }
}

function buildActivity(state) {
  const items = activityItems(state)
  const rows = [ui.text("Activity", { ...SECTION_TITLE, key: "comp-activity-title" })]
  if (items.length === 0) {
    rows.push(ui.text("No activity yet.", { ...MUTED_BODY, key: "comp-activity-empty" }))
  } else {
    for (const item of items) {
      const icon = activityIcon(String(item.status || ""))
      const appName = item.appName ? String(item.appName) : ""
      const time = formatActivityTime(item.at)
      const meta = `${appName}${appName && time ? " · " : ""}${time}`
      rows.push(
        ui.row(
          { key: `comp-activity-${item.id}`, w: "full", gap: 8, align: "start", py: 2 },
          [
            ui.box(
              {
                key: `comp-activity-icon-${item.id}`,
                w: 16,
                h: 16,
                shrink: false,
                center: true,
              },
              [
                ui.icon(icon.icon, {
                  key: `comp-activity-glyph-${item.id}`,
                  size: 12,
                  color: /** @type {any} */ (icon.color),
                }),
              ],
            ),
            ui.col(
              { key: `comp-activity-copy-${item.id}`, grow: 1, shrink: true, minW: 0, gap: 1 },
              [
                ui.text(String(item.summary || ""), {
                  key: `comp-activity-summary-${item.id}`,
                  size: 12,
                  lineHeight: 17,
                  color: "text-base",
                  truncate: true,
                }),
                ui.text(meta, {
                  key: `comp-activity-meta-${item.id}`,
                  size: 11,
                  lineHeight: 15,
                  color: "text-weaker",
                  truncate: true,
                }),
              ],
            ),
          ],
        ),
      )
    }
  }
  return ui.col({ key: "comp-activity", w: "full", gap: 5 }, rows)
}

function buildControls(env, entry, state) {
  const buttons = []
  if (state) {
    if (state.phase === "human") {
      const appName = state.target && state.target.name ? state.target.name : "App"
      buttons.push(
        ui.button({
          key: "comp-focus-target",
          text: bringToFront(appName),
          variant: "primary",
          size: "small",
          disabled: entry.rpcPending,
          onPress: () => focusTarget(env, entry),
        }),
        ui.button({
          key: "comp-release-control",
          text: labels.returnControl,
          variant: "neutral",
          size: "small",
          disabled: entry.rpcPending,
          onPress: () => releaseControl(env, entry),
        }),
      )
    } else {
      buttons.push(
        ui.button({
          key: "comp-pause-resume",
          text: state.paused ? labels.resume : labels.pause,
          variant: "neutral",
          size: "small",
          disabled: entry.rpcPending,
          onPress: () => togglePaused(env, entry),
        }),
        ui.button({
          key: "comp-take-over",
          text: labels.takeOver,
          variant: "neutral",
          size: "small",
          disabled: entry.rpcPending,
          onPress: () => takeOver(env, entry),
        }),
      )
    }
  }
  buttons.push(
    ui.button({
      key: "comp-open-settings",
      text: labels.openSettings,
      icon: "sliders",
      variant: "ghost-muted",
      size: "small",
      onPress: () => openSettings(env),
    }),
  )
  return ui.row(
    {
      key: "comp-controls",
      w: "full",
      px: 12,
      py: 8,
      gap: 6,
      wrap: true,
      align: "center",
      shrink: false,
    },
    buttons,
  )
}

function buildPanel(env, view, props, entry) {
  const state = entry.state
  const content = []
  const banner = buildOnboarding(env, entry, state)
  if (banner) content.push(banner)
  const errorMessage =
    entry.error || (state && typeof state.error === "string" ? state.error : "")
  if (errorMessage) {
    content.push(
      ui.box(
        {
          key: "comp-error",
          w: "full",
          px: 10,
          py: 8,
          radius: 6,
          fill: "status-danger-bg",
          border: "status-danger",
          borderWidth: 0.5,
        },
        [ui.text(errorMessage, { ...ERROR_TEXT, key: "comp-error-text" })],
      ),
    )
  }
  content.push(buildLiveView(env, entry, view, props, state))
  const attention = buildAttentionCard(env, entry, state)
  if (attention) content.push(attention)
  if (state) content.push(buildActivity(state))
  else content.push(ui.text("Loading computer use state…", { ...MUTED_BODY, key: "comp-loading" }))

  const children = [
    buildHeader(env, entry, state),
    ui.box({ key: "comp-divider-top", w: "full", h: 1, fill: "border-weak", shrink: false }),
    ui.col(
      {
        key: "comp-content",
        w: "full",
        grow: 1,
        minH: 0,
        shrink: true,
        scrollY: true,
        pad: 12,
        gap: 10,
      },
      content,
    ),
  ]
  if (state) {
    children.push(ui.box({ key: "comp-divider-bottom", w: "full", h: 1, fill: "border-weak", shrink: false }))
    children.push(buildControls(env, entry, state))
  }
  return ui.col(
    {
      key: `computer-panel-${entry.sessionId}`,
      w: "full",
      h: "full",
      gap: 0,
      fill: "bg-base",
    },
    children,
  )
}

function panelVersion(env, entry, props, view) {
  const frameState = imageStatus(env.Images, entry.frameImage)
  const pendingState = imageStatus(env.Images, entry.pendingFrameImage)
  const w = props && typeof props.width === "number" ? props.width : 0
  const h = props && typeof props.height === "number" ? props.height : 0
  const active = props && props.active ? 1 : 0
  const placement = props && props.placement ? props.placement : ""
  const cursor = entry.cursor
    ? `${entry.cursor.seq}:${entry.cursor.x},${entry.cursor.y}:${entry.cursor.action || ""}:${entry.cursorAnim ? Math.floor((Date.now() - entry.cursorAnim.startedAt) / PENDING_FRAME_POLL_SECONDS) : "s"}`
    : "none"
  return memoVersion(
    env,
    view,
    `${w}x${h}:${active}:${placement}:${view && view.reducedMotion ? "r" : "m"}:${entry.stateKey}:${frameState}:${pendingState}:${entry.frameError || ""}:${entry.error || ""}:${(entry.state && entry.state.error) || ""}:${cursor}:${entry.rpcPending ? 1 : 0}:${entry.frameFetching ? 1 : 0}`,
  )
}

function renderPanel(env, view, props) {
  const entry = ensurePanel(env, props)
  return view.Memo(
    `computer-panel-${props.sessionId}`,
    panelVersion(env, entry, props, view),
    () => buildPanel(env, view, props, entry),
  )
}

module.exports = {
  renderPanel,
  onClose,
  onStateChanged,
  disposeAll,
  clearFrame,
  applyState,
}
