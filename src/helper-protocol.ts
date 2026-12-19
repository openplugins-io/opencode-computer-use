export type HelperErrorCode =
  | "permission_missing"
  | "app_not_found"
  | "app_not_running"
  | "app_launch_failed"
  | "window_not_found"
  | "snapshot_expired"
  | "stale_snapshot"
  | "ref_invalid"
  | "target_changed"
  | "stale_preflight"
  | "background_unsupported"
  | "foreground_required"
  | "needs_handoff"
  | "invalid_request"
  | "timeout"
  | "cancelled"
  | "capture_failed"
  | "no_target"
  | "helper_unavailable"
  | "helper_version_mismatch"
  | "auth_failed"
  | "helper_error"
  | "method_not_found"

export class HelperError extends Error {
  readonly code: HelperErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: HelperErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = "HelperError"
    this.code = code
    this.details = details
  }
}

export type HelperPermissions = {
  accessibility: boolean
  screenRecording: boolean
}

export type HelperApp = {
  bundleId: string
  name: string
  pid: number
  processStartIdentity: string
  active: boolean
  hidden: boolean
  windowIds: number[]
}

export type ResolvedApp = {
  bundleId: string
  name: string
  running: boolean
  pid?: number
  processStartIdentity?: string
  appPath?: string
}

export type Rect = {
  x: number
  y: number
  width: number
  height: number
}

export type HelperTarget = {
  bundleId: string
  appName: string
  pid: number
  processStartIdentity: string
  windowId: number
  title: string
  logicalWidth: number
  logicalHeight: number
  originX: number
  originY: number
  scale: number
}

export type HelperElement = {
  ref: string
  role: string
  subrole?: string
  label?: string
  value?: string
  identifier?: string
  secure: boolean
  enabled: boolean
  focused: boolean
  selected: boolean
  offscreen: boolean
  actions: string[]
  frame?: Rect
  depth: number
}

export type HelperImage = {
  pngBase64: string
  imageWidth: number
  imageHeight: number
  logicalWidth: number
  logicalHeight: number
}

export type HelperObservation = {
  snapshotId: string
  target: HelperTarget
  treeText: string
  elements: HelperElement[]
  truncated: boolean
  omitted: number
  secureFieldFocused: boolean
  hasSecureFields: boolean
  systemDialog: boolean
  image?: HelperImage
}

export type HelperCursor = {
  x: number
  y: number
  seq: number
  action?: string
}

export type HelperFrame = {
  jpegBase64: string
  width: number
  height: number
  logicalWidth: number
  logicalHeight: number
  cursor?: HelperCursor
}

export type HelperPreflightTarget = {
  ref?: string
  role?: string
  label?: string
  title?: string
  description?: string
  identifier?: string
  valueSummary?: string
  secure: boolean
  enabled?: boolean
  frame?: Rect
}

export type WindowFlags = {
  secureFieldFocused: boolean
  hasSecureFields: boolean
  systemDialog: boolean
}

export type HelperPreflight = {
  preflightId: string
  resolved: boolean
  targets: HelperPreflightTarget[]
  focus?: HelperPreflightTarget
  windowFlags: WindowFlags
  windowTitle: string
}

export type HelperActResult = {
  ok: boolean
  unverified?: boolean
  cursor: HelperCursor
}

export type HelperPing = {
  version: string
  build: string
  pid: number
  uptimeSeconds: number
  permissions: HelperPermissions
}

export interface HelperPort {
  request<T>(method: string, params?: Record<string, unknown>): Promise<T>
}
