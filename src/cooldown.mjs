// Per-account 429 cooldown. While cooling down, the loader answers locally
// with 429 + Retry-After instead of hammering the upstream again.

export const DEFAULT_COOLDOWN_MS = 60_000
export const MAX_COOLDOWN_MS = 30 * 60_000

function clampCooldown(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(value, MAX_COOLDOWN_MS)
}

function headerValue(headers, name) {
  if (!headers) return null
  if (typeof headers.get === "function") return headers.get(name)
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value
  }
  return null
}

export function parseRetryAfterMs(headers, { fallbackMs = DEFAULT_COOLDOWN_MS, nowMs = Date.now() } = {}) {
  const millis = headerValue(headers, "retry-after-ms")
  if (millis !== null && millis !== undefined && String(millis).trim()) {
    const parsed = Number(millis)
    if (Number.isFinite(parsed) && parsed >= 0) return clampCooldown(parsed)
  }
  const raw = headerValue(headers, "retry-after")
  if (raw !== null && raw !== undefined && String(raw).trim()) {
    const text = String(raw).trim()
    if (/^\d+(?:\.\d+)?$/.test(text)) return clampCooldown(Number(text) * 1000)
    const date = Date.parse(text)
    if (Number.isFinite(date)) return clampCooldown(date - nowMs)
  }
  return clampCooldown(fallbackMs)
}

export function createCooldownGate({ now = Date.now, defaultMs = DEFAULT_COOLDOWN_MS } = {}) {
  const entries = new Map()

  const remaining = (key) => {
    const until = entries.get(key) ?? 0
    const left = until - now()
    if (left <= 0) {
      if (entries.has(key)) entries.delete(key)
      return 0
    }
    return left
  }

  return {
    remaining,
    remainingSeconds(key) {
      return Math.ceil(remaining(key) / 1000)
    },
    observe(key, response) {
      if (!key || !response) return 0
      const status = Number(response.status) || 0
      if (status === 429) {
        const ms = Math.max(parseRetryAfterMs(response.headers, { fallbackMs: defaultMs, nowMs: now() }), 1000)
        entries.set(key, now() + ms)
        return ms
      }
      if (status >= 200 && status < 400) entries.delete(key)
      return 0
    },
    set(key, ms) {
      if (!key) return 0
      const value = clampCooldown(ms)
      if (value > 0) entries.set(key, now() + value)
      else entries.delete(key)
      return value
    },
    clear(key) {
      entries.delete(key)
    },
    get size() {
      return entries.size
    },
  }
}

// Per-account burst limit + circuit breaker for consecutive real auth failures.
// Defaults are deliberately explicit; callers can override any threshold.
export const DEFAULT_RATE_LIMIT = Object.freeze({
  maxConcurrent: 2,
  maxPerMinute: 20,
  windowMs: 60_000,
  authFailureThreshold: 3,
  authFailureBreakMs: 10 * 60_000,
})

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** 流式响应：把响应体包一层，读完、出错或被取消时调用一次 release */
export function holdConcurrencyUntilDone(response, release) {
  const body = response?.body
  if (!body) {
    release()
    return response
  }
  let released = false
  const done = () => {
    if (released) return
    released = true
    release()
  }
  const reader = body.getReader()
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done: finished, value } = await reader.read()
        if (finished) {
          controller.close()
          done()
          return
        }
        controller.enqueue(value)
      } catch (error) {
        done()
        controller.error(error)
      }
    },
    cancel(reason) {
      done()
      return reader.cancel(reason)
    },
  })
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

export function createRateLimiter({
  now = Date.now,
  maxConcurrent = DEFAULT_RATE_LIMIT.maxConcurrent,
  maxPerMinute = DEFAULT_RATE_LIMIT.maxPerMinute,
  windowMs = DEFAULT_RATE_LIMIT.windowMs,
  authFailureThreshold = DEFAULT_RATE_LIMIT.authFailureThreshold,
  authFailureBreakMs = DEFAULT_RATE_LIMIT.authFailureBreakMs,
} = {}) {
  const limits = {
    maxConcurrent: positiveInt(maxConcurrent, DEFAULT_RATE_LIMIT.maxConcurrent),
    maxPerMinute: positiveInt(maxPerMinute, DEFAULT_RATE_LIMIT.maxPerMinute),
    windowMs: positiveInt(windowMs, DEFAULT_RATE_LIMIT.windowMs),
    authFailureThreshold: positiveInt(authFailureThreshold, DEFAULT_RATE_LIMIT.authFailureThreshold),
    authFailureBreakMs: positiveInt(authFailureBreakMs, DEFAULT_RATE_LIMIT.authFailureBreakMs),
  }
  const states = new Map()

  const stateOf = (key) => {
    let state = states.get(key)
    if (!state) {
      state = { inFlight: 0, timestamps: [], authFailures: 0, brokenUntil: 0 }
      states.set(key, state)
    }
    return state
  }

  return {
    limits,
    acquire(key) {
      if (!key) return { ok: true }
      const state = stateOf(key)
      const current = now()
      if (state.brokenUntil > current) {
        return { ok: false, reason: "circuit_open", retryAfterMs: state.brokenUntil - current }
      }
      if (state.brokenUntil) {
        state.brokenUntil = 0
        state.authFailures = 0
      }
      state.timestamps = state.timestamps.filter((ts) => ts > current - limits.windowMs)
      if (state.inFlight >= limits.maxConcurrent) {
        return { ok: false, reason: "concurrency", retryAfterMs: 1000 }
      }
      if (state.timestamps.length >= limits.maxPerMinute) {
        return {
          ok: false,
          reason: "rate",
          retryAfterMs: Math.max(1, state.timestamps[0] + limits.windowMs - current),
        }
      }
      state.inFlight += 1
      state.timestamps.push(current)
      return { ok: true }
    },
    release(key) {
      if (!key) return
      const state = states.get(key)
      if (!state || state.inFlight <= 0) return
      state.inFlight -= 1
    },
    observe(key, response) {
      if (!key || !response) return 0
      const state = stateOf(key)
      const status = Number(response.status) || 0
      if (status <= 0) return 0
      // 签名错误（40301/40104/40101）转成 401 时带 X-Magpie-Sign-In: kept；
      // 403 套餐/额度同样带 kept，二者都不是账号失效，不能计入熔断。
      const kept = String(headerValue(response.headers, "x-magpie-sign-in") ?? "").trim().toLowerCase() === "kept"
      if (status === 401 && !kept) {
        state.authFailures += 1
        if (state.authFailures >= limits.authFailureThreshold) {
          state.authFailures = 0
          state.brokenUntil = now() + limits.authFailureBreakMs
          return limits.authFailureBreakMs
        }
        return 0
      }
      state.authFailures = 0
      return 0
    },
    get size() {
      return states.size
    },
  }
}
