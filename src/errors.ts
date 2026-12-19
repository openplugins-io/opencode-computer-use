export type EngineErrorCode =
  | "disabled"
  | "paused_by_user"
  | "human_control"
  | "no_target"
  | "helper_unavailable"
  | "invalid_input"

export class EngineError extends Error {
  readonly code: EngineErrorCode

  constructor(code: EngineErrorCode, message: string) {
    super(message)
    this.name = "EngineError"
    this.code = code
  }
}
