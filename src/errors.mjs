// 错误语义：每个出口都带 status + code + 可读的 message。
// 401 表示账号要重新登录；403 是套餐/额度或账号封禁，不能因此停用账号。

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  invalidRequest: "invalid_request",
  modelNotFound: "model_not_found",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  upstreamError: "upstream_error",
  accountInactive: "account_inactive",
  signingError: "signing_error",
  internalError: "internal_error",
  notImplemented: "not_implemented",
})

export class ApiError extends Error {
  constructor(message, { status = 0, code = "", internal = false, banned = false, said = "" } = {}) {
    super(String(message ?? ""))
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.internal = internal
    this.banned = banned
    this.said = String(said ?? "")
  }
}

/** 上游 40109 / “current user is banned” 是账号被上游封禁，不是登录失效 */
export function isBannedError(json, text = "") {
  const code = String(json?.code ?? json?.responseCode ?? "")
  if (code === "40109") return true
  const message = `${json?.message ?? json?.msg ?? json?.error?.message ?? ""}\n${text ?? ""}`
  return /current user is banned|user is banned/iu.test(message)
}

export const BANNED_SUFFIX = "TeleAgent 账号被上游封禁，重新登录无效"

/** 上游原话 + 封禁说明；保留原话方便排查 */
export function bannedMessage(said = "") {
  const words = String(said ?? "").trim().replace(/\s+/gu, " ").slice(0, 160) || "current user is banned"
  return `${words}（${BANNED_SUFFIX}）`
}

/** usage 卡片一行提示：长文案会被宿主截短，控制在 220 字以内 */
export function bannedCardMessage(said = "") {
  const words = String(said ?? "").trim().replace(/\s+/gu, " ").slice(0, 100) || "current user is banned"
  return `TeleAgent 账号已被上游封禁（${words}），重新登录无效`
}

export function errorResponse(status, code, message, headers = {}, model = "") {
  const error = { message: String(message ?? ""), type: "upstream_error", code, status, ...(model ? { model } : {}) }
  return new Response(
    JSON.stringify({ ...(model ? { model } : {}), error }),
    { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } },
  )
}

export function asApiError(error) {
  if (error instanceof ApiError) return error
  const message = error?.message ?? String(error ?? "插件内部错误")
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return new ApiError(`上游等待超时：${message}`, { status: 504, code: CODES.upstreamTimeout })
  }
  return new ApiError(message, { status: 502, code: CODES.internalError, internal: true })
}
