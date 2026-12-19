// Server plugin RPC helper for the new GUI API. Wraps Server.RpcAsync,
// unwraps the standard `{ output }` (or `{ data: { output } }`) body, and
// throws readable errors.

/**
 * @param {any} json
 * @returns {{ found: boolean, value: any }}
 */
function extractRpcOutput(json) {
  if (json !== null && typeof json === "object" && !Array.isArray(json)) {
    if (Object.prototype.hasOwnProperty.call(json, "output")) {
      return { found: true, value: json.output }
    }
    if (
      json.data !== null &&
      typeof json.data === "object" &&
      Object.prototype.hasOwnProperty.call(json.data, "output")
    ) {
      return { found: true, value: json.data.output }
    }
  }
  return { found: false, value: json }
}

/**
 * Finds a readable error string in nested RPC failure payloads.
 * @param {any} value
 * @param {number} depth
 * @returns {string | undefined}
 */
function nestedRpcMessage(value, depth) {
  if (depth > 4 || value === null || typeof value !== "object") return undefined
  for (const key of ["message", "error", "data", "cause"]) {
    const candidate = value[key]
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate
    const nested = nestedRpcMessage(candidate, depth + 1)
    if (nested) return nested
  }
  return undefined
}

/**
 * @param {any} res
 * @returns {string}
 */
function rpcErrorMessage(res) {
  const json = res && typeof res === "object" ? res.json : undefined
  const candidates = []
  if (json && typeof json === "object") {
    candidates.push(json.message)
    if (json.error && typeof json.error === "object") candidates.push(json.error.message)
    if (typeof json.error === "string") candidates.push(json.error)
    candidates.push(nestedRpcMessage(json, 0))
  }
  if (res && typeof res === "object") {
    candidates.push(res.text)
    candidates.push(res.error)
  }
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate
  }
  return "RPC failed"
}

/**
 * @param {any} res
 * @returns {any}
 */
function unwrapRpc(res) {
  if (!res || res.ok !== true) {
    throw new Error(rpcErrorMessage(res))
  }
  let json = res.json
  if (typeof json === "undefined" && typeof res.text === "string" && res.text.trim() !== "") {
    try {
      json = JSON.parse(res.text)
    } catch {
      // Not JSON; fall back to the raw text below.
    }
  }
  const extracted = extractRpcOutput(json)
  if (!extracted.found && typeof json === "undefined") {
    return res.text
  }
  return extracted.value
}

/**
 * @param {any} Server
 * @returns {(method: string, input: any, options?: any) => Promise<any>}
 */
function makeRpc(Server) {
  return async function rpc(method, input, options) {
    const res = await Server.RpcAsync("computer-use", method, input, options)
    return unwrapRpc(res)
  }
}

/**
 * Binds a session id (and optional request options) to the shared RPC helper:
 * `call(method, input, options)` sends `{ sessionID, ...input }`.
 * @param {(method: string, input: any, options?: any) => Promise<any>} rpc
 * @param {string} sessionID
 * @param {Record<string, any>} [baseOptions]
 */
function sessionRpc(rpc, sessionID, baseOptions) {
  return function call(method, input, options) {
    const mergedOptions =
      baseOptions || options
        ? { ...(baseOptions || {}), ...(options || {}) }
        : undefined
    return rpc(
      method,
      { sessionID, ...(input && typeof input === "object" ? input : {}) },
      mergedOptions,
    )
  }
}

module.exports = {
  extractRpcOutput,
  rpcErrorMessage,
  unwrapRpc,
  makeRpc,
  sessionRpc,
}
