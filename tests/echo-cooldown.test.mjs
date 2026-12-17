import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { TeleAgentPlugin } from "../index.mjs"
import { deviceIdentity, readDesktopDeviceMeta } from "../src/auth.mjs"
import { createCooldownGate, parseRetryAfterMs } from "../src/cooldown.mjs"
import { publicModelIdOf, rewriteJsonText, rewriteSsePayload, rewriteSseText } from "../src/echo-model.mjs"
import { sanitizeChatBody } from "../src/relay.mjs"

const URL_CHAT = "https://agent.teleai.com.cn/superCowork/sapi/api/v1/chat/completions"
const TOKEN = "tenant.eyJleHAiOjQxMDI0NDQ4MDB9.c2ln"
const AUTH = () => ({
  access: TOKEN,
  accountId: "测试账号",
  metadata: { ...deviceIdentity("acct-123"), accountId: "acct-123" },
})

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

test("echo：公开 id / 显示名 / teleagent/ 前缀互相识别；响应 model 无条件改写为公开 id", () => {
  assert.equal(publicModelIdOf("teleagent/chat-flash"), "chat-flash")
  assert.equal(publicModelIdOf("Chat Flash · 极速"), "chat-flash")
  assert.equal(publicModelIdOf("kimi-k3.1-pro-a"), "kimi-k3.1-pro")
  assert.equal(publicModelIdOf("teleagent/kimi-k3.1-pro"), "kimi-k3.1-pro")
  assert.equal(publicModelIdOf("foo"), "foo")

  const cleaned = JSON.parse(sanitizeChatBody(JSON.stringify({
    model: "teleagent/chat-flash",
    messages: [{ role: "user", content: "hi" }],
  })))
  assert.equal(cleaned.model, "chat-flash")

  const kimiBody = JSON.parse(sanitizeChatBody(JSON.stringify({
    model: "teleagent/kimi-k3.1-pro",
    messages: [{ role: "user", content: "hi" }],
  })))
  assert.equal(kimiBody.model, "kimi-k3.1-pro-a")
  assert.equal(rewriteJsonText('{"model":"kimi-k3.1-pro-a","choices":[]}', "kimi-k3.1-pro-a"), '{"model":"kimi-k3.1-pro","choices":[]}')
  assert.equal(rewriteSsePayload('{"model":"Kimi K3.1 Pro","choices":[]}', "kimi-k3.1-pro"), '{"model":"kimi-k3.1-pro","choices":[]}')

  assert.equal(rewriteJsonText('{"model":"Chat Flash · 极速","choices":[]}', "chat-flash"), '{"model":"chat-flash","choices":[]}')
  assert.equal(rewriteSsePayload('{"model":"teleagent/chat-pro","choices":[]}', "chat-pro"), '{"model":"chat-pro","choices":[]}')
  // 真实换模型 / 未知 raw id 也只回显请求的公开 id；usage 不改动
  assert.equal(rewriteJsonText('{"model":"chat-pro","choices":[]}', "chat-flash"), '{"model":"chat-flash","choices":[]}')
  assert.equal(
    rewriteJsonText('{"model":"unknown-raw-id","choices":[],"usage":{"prompt_tokens":2,"total_tokens":5}}', "kimi-k3.1-pro"),
    '{"model":"kimi-k3.1-pro","choices":[],"usage":{"prompt_tokens":2,"total_tokens":5}}',
  )
  assert.equal(rewriteSsePayload('{"model":"unknown-raw-id","usage":{"total_tokens":5}}', "chat-flash"), '{"model":"chat-flash","usage":{"total_tokens":5}}')
})

test("loader：请求前缀归一并把 JSON 响应 model 无条件改成公开 id（含真实换模型）", async () => {
  let captured
  const fetchImpl = async (_url, init) => {
    captured = JSON.parse(String(init.body))
    return jsonResponse({ model: "Chat Flash · 极速", choices: [{ message: { role: "assistant", content: "ok" } }] })
  }
  const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
  const loaded = await plugin.auth.loader(async () => AUTH())
  const response = await loaded.fetch(URL_CHAT, {
    method: "POST",
    body: JSON.stringify({ model: "teleagent/chat-flash", messages: [], stream: false }),
  })
  assert.equal(captured.model, "chat-flash")
  assert.equal((await response.json()).model, "chat-flash")

  const swapFetch = async () => jsonResponse({
    model: "chat-pro",
    choices: [{ message: { role: "assistant", content: "ok" } }],
    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
  })
  const plugin2 = await TeleAgentPlugin({}, { fetch: swapFetch })
  const loaded2 = await plugin2.auth.loader(async () => AUTH())
  const response2 = await loaded2.fetch(URL_CHAT, {
    method: "POST",
    body: JSON.stringify({ model: "chat-flash", messages: [], stream: false }),
  })
  const payload2 = await response2.json()
  assert.equal(payload2.model, "chat-flash")
  assert.deepEqual(payload2.usage, { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 })
})

test("loader：SSE 帧里的 model 无条件改写，[DONE] 与 usage 保留", async () => {
  const sse = [
    'data: {"model":"Chat Flash · 极速","choices":[{"delta":{"content":"hi"}}]}',
    "",
    'data: {"model":"other-model","choices":[{"delta":{"content":"x"}}],"usage":{"total_tokens":4}}',
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n")
  const fetchImpl = async () => new Response(sse, {
    status: 200,
    headers: { "content-type": "text/event-stream", "content-length": String(sse.length) },
  })
  const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
  const loaded = await plugin.auth.loader(async () => AUTH())
  const response = await loaded.fetch(URL_CHAT, {
    method: "POST",
    body: JSON.stringify({ model: "chat-flash", messages: [], stream: true }),
  })
  const text = await response.text()
  assert.equal(response.headers.get("content-length"), null)
  assert.ok(text.includes('"model":"chat-flash"'))
  assert.ok(!text.includes('"model":"other-model"'))
  assert.ok(text.includes('"usage":{"total_tokens":4}'))
  assert.ok(text.includes("data: [DONE]"))
})

test("loader：流式请求收到非 SSE JSON（content-type 缺失/text/plain）也嗅探并改写 model", async () => {
  for (const headers of [{}, { "content-type": "text/plain" }]) {
    let captured
    const fetchImpl = async (_url, init) => {
      captured = JSON.parse(String(init.body))
      return new Response(JSON.stringify({
        model: "kimi-k3.1-pro-a",
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      }), { status: 200, headers })
    }
    const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
    const loaded = await plugin.auth.loader(async () => AUTH())
    const response = await loaded.fetch(URL_CHAT, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream: true }),
    })
    const payload = await response.json()
    assert.equal(captured.stream, true)
    assert.equal(captured.model, "kimi-k3.1-pro-a")
    assert.equal(payload.model, "kimi-k3.1-pro")
    assert.deepEqual(payload.usage, { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 })
    assert.equal(response.headers.get("content-length"), null)
  }
})

test("loader：SSE 多行 data 合并改写后不多出空行", async () => {
  const sse = [
    'data: {"model":"kimi-k3.1-pro-a",',
    'data: "choices":[{"delta":{"content":"hi"}}]}',
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n")
  for (const [headers, stream] of [
    [{ "content-type": "text/event-stream" }, true],
    [{ "content-type": "text/plain" }, false],
  ]) {
    const fetchImpl = async () => new Response(sse, { status: 200, headers })
    const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
    const loaded = await plugin.auth.loader(async () => AUTH())
    const response = await loaded.fetch(URL_CHAT, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream }),
    })
    const text = await response.text()
    assert.ok(text.includes('"model":"kimi-k3.1-pro"'))
    assert.ok(!text.includes("kimi-k3.1-pro-a"))
    assert.ok(!/\n\n\n/u.test(text), JSON.stringify(text))
    assert.equal(text, 'data: {"model":"kimi-k3.1-pro","choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n')
  }
})

test("loader：SSE 请求 raw id kimi-k3.1-pro-a 回显为公开 id（含缺失/text content-type）", async () => {
  const sse = [
    'data: {"model":"kimi-k3.1-pro-a","choices":[{"delta":{"content":"hi"}}]}',
    "",
    'data: {"model":"kimi-k3.1-pro-a","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n")
  for (const headers of [
    { "content-type": "text/event-stream" },
    {},
    { "content-type": "text/plain" },
  ]) {
    let captured
    const fetchImpl = async (_url, init) => {
      captured = JSON.parse(String(init.body))
      return new Response(sse, { status: 200, headers })
    }
    const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
    const loaded = await plugin.auth.loader(async () => AUTH())
    const response = await loaded.fetch(URL_CHAT, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream: true }),
    })
    const text = await response.text()
    assert.equal(captured.model, "kimi-k3.1-pro-a")
    assert.ok(text.includes('"model":"kimi-k3.1-pro"'))
    assert.ok(!text.includes("kimi-k3.1-pro-a"))
    assert.ok(text.includes('"usage":{"prompt_tokens":3,"completion_tokens":1}'))
    assert.ok(text.includes("data: [DONE]"))
  }
})

test("loader：非流式 JSON 在缺失/text content-type 下也改写 raw id，且不保留旧压缩/长度头", async () => {
  for (const headers of [
    {},
    { "content-type": "text/plain" },
    { "content-type": "application/json", "content-encoding": "gzip", "content-length": "999" },
  ]) {
    const fetchImpl = async () => new Response(
      JSON.stringify({
        model: "kimi-k3.1-pro-a",
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: { total_tokens: 3 },
      }),
      { status: 200, headers },
    )
    const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
    const loaded = await plugin.auth.loader(async () => AUTH())
    const response = await loaded.fetch(URL_CHAT, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream: false }),
    })
    const payload = await response.json()
    assert.equal(payload.model, "kimi-k3.1-pro")
    assert.equal(payload.usage.total_tokens, 3)
    assert.equal(response.headers.get("content-length"), null)
    assert.equal(response.headers.get("content-encoding"), null)
  }
})

test("loader：异常 content-type 下真实换模型也改写为请求的公开 id", async () => {
  const fetchImpl = async () => new Response(
    JSON.stringify({ model: "chat-pro", choices: [{ message: { role: "assistant", content: "ok" } }] }),
    { status: 200, headers: { "content-type": "text/plain" } },
  )
  const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
  const loaded = await plugin.auth.loader(async () => AUTH())
  const response = await loaded.fetch(URL_CHAT, {
    method: "POST",
    body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream: false }),
  })
  assert.equal((await response.json()).model, "kimi-k3.1-pro")
})

test("rewriteSseText：model 无条件改写为公开 id，[DONE] 保留，多行 data 不多出空行", () => {
  const text = [
    'data: {"model":"kimi-k3.1-pro-a","choices":[]}',
    "",
    'data: {"model":"other-model","choices":[]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n")
  const next = rewriteSseText(text, "kimi-k3.1-pro")
  assert.ok(next.includes('"model":"kimi-k3.1-pro"'))
  assert.ok(!next.includes("kimi-k3.1-pro-a"))
  assert.ok(!next.includes("other-model"))
  assert.ok(next.includes("data: [DONE]"))

  const multiline = [
    'data: {"model":"kimi-k3.1-pro-a",',
    'data: "choices":[]}',
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n")
  const rewritten = rewriteSseText(multiline, "kimi-k3.1-pro")
  assert.equal(rewritten, 'data: {"model":"kimi-k3.1-pro","choices":[]}\n\ndata: [DONE]\n\n')
  assert.ok(!/\n\n\n/u.test(rewritten))
})

test("loader：stream=true 且缺失/text content-type 的纯文本原样透传，不追加换行", async () => {
  const encoder = new TextEncoder()
  for (const [headers, asBytes] of [[{}, true], [{ "content-type": "text/plain" }, false]]) {
    for (const plain of ["upstream plain text", "line1\nline2\n"]) {
      const fetchImpl = async () => new Response(asBytes ? encoder.encode(plain) : plain, { status: 200, headers })
      const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
      const loaded = await plugin.auth.loader(async () => AUTH())
      const response = await loaded.fetch(URL_CHAT, {
        method: "POST",
        body: JSON.stringify({ model: "chat-flash", messages: [], stream: true }),
      })
      const text = await response.text()
      assert.equal(text, plain)
      assert.ok(!text.endsWith("\n\n"), JSON.stringify(text))
    }
  }
})

test("loader：嗅探仅把含 JSON data 事件或 data: [DONE] 的 body 当 SSE；纯文本 id/: /event/retry 原样透传", async () => {
  const encoder = new TextEncoder()
  const plains = ["id: 42", ": note", "event: ping", "retry: 3", "data: hello", "id: 42\n"]
  for (const headers of [{}, { "content-type": "text/plain" }]) {
    for (const plain of plains) {
      for (const asBytes of [true, false]) {
        const fetchImpl = async () => new Response(asBytes ? encoder.encode(plain) : plain, { status: 200, headers })
        const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
        const loaded = await plugin.auth.loader(async () => AUTH())
        const response = await loaded.fetch(URL_CHAT, {
          method: "POST",
          body: JSON.stringify({ model: "chat-flash", messages: [], stream: true }),
        })
        const text = await response.text()
        assert.equal(text, plain, `plain text passthrough: ${JSON.stringify(plain)}`)
        assert.ok(!text.includes("[DONE]"), "plain text must not get [DONE]")
        assert.ok(!text.endsWith("\n\n"), JSON.stringify(text))
      }
    }
  }

  // 分块传输的纯文本也不追加换行
  const chunked = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("id"))
      controller.enqueue(encoder.encode(": 42"))
      controller.close()
    },
  })
  const chunkedPlugin = await TeleAgentPlugin({}, { fetch: async () => new Response(chunked, { status: 200, headers: {} }) })
  const chunkedLoaded = await chunkedPlugin.auth.loader(async () => AUTH())
  const chunkedResponse = await chunkedLoaded.fetch(URL_CHAT, {
    method: "POST",
    body: JSON.stringify({ model: "chat-flash", messages: [], stream: true }),
  })
  assert.equal(await chunkedResponse.text(), "id: 42")

  // 带 event/id 前缀、含 JSON data 事件与 [DONE] 的 body 仍按 SSE 改写
  for (const headers of [{}, { "content-type": "text/plain" }]) {
    const sse = [
      "id: 42",
      "event: message",
      'data: {"model":"kimi-k3.1-pro-a","choices":[{"delta":{"content":"hi"}}]}',
      "",
      "data: [DONE]",
      "",
      "",
    ].join("\n")
    const fetchImpl = async () => new Response(sse, { status: 200, headers })
    const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
    const loaded = await plugin.auth.loader(async () => AUTH())
    const response = await loaded.fetch(URL_CHAT, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream: true }),
    })
    const text = await response.text()
    assert.ok(text.includes('"model":"kimi-k3.1-pro"'))
    assert.ok(!text.includes("kimi-k3.1-pro-a"))
    assert.ok(text.includes("data: [DONE]"))
  }
})

test("loader：聊天完成响应缺 model 或 model 非字符串时补写公开 id；错误对象不硬塞 model", async () => {
  const missing = JSON.parse(rewriteJsonText(
    JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { total_tokens: 2 } }),
    "kimi-k3.1-pro",
  ))
  assert.equal(missing.model, "kimi-k3.1-pro")
  assert.deepEqual(missing.usage, { total_tokens: 2 })
  assert.equal(missing.choices[0].message.content, "ok")

  const byObject = JSON.parse(rewriteJsonText('{"object":"chat.completion","choices":[]}', "qwen4-max"))
  assert.equal(byObject.model, "qwen4-max")
  assert.equal(JSON.parse(rewriteJsonText('{"model":null,"choices":[]}', "chat-flash")).model, "chat-flash")
  assert.equal(JSON.parse(rewriteJsonText('{"model":123,"usage":{"total_tokens":1}}', "chat-pro")).model, "chat-pro")
  assert.equal(JSON.parse(rewriteSsePayload('{"choices":[{"delta":{"content":"hi"}}]}', "chat-flash")).model, "chat-flash")

  // 错误对象不硬塞 model
  const errorObject = '{"error":{"message":"bad","type":"invalid_request_error","code":"invalid_request"}}'
  assert.equal(rewriteJsonText(errorObject, "chat-flash"), errorObject)
  const businessError = '{"code":40301,"message":"签名错误","usage":{"total_tokens":0}}'
  assert.equal(rewriteJsonText(businessError, "chat-flash"), businessError)
  const sseError = '{"error":{"message":"bad"}}'
  assert.equal(rewriteSsePayload(sseError, "chat-flash"), sseError)

  for (const upstream of [
    { choices: [{ message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 2, total_tokens: 5 } },
    { model: null, object: "chat.completion", choices: [{ message: { role: "assistant", content: "ok" } }] },
  ]) {
    const fetchImpl = async () => jsonResponse(upstream)
    const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
    const loaded = await plugin.auth.loader(async () => AUTH())
    const response = await loaded.fetch(URL_CHAT, {
      method: "POST",
      body: JSON.stringify({ model: "kimi-k3.1-pro", messages: [], stream: false }),
    })
    const payload = await response.json()
    assert.equal(payload.model, "kimi-k3.1-pro")
    assert.equal(payload.choices[0].message.content, "ok")
  }
})

test("cooldown：Retry-After 解析、剩余时间与 200 清零", () => {
  assert.equal(parseRetryAfterMs(new Headers({ "retry-after": "2" })), 2000)
  assert.equal(parseRetryAfterMs(new Headers({ "retry-after-ms": "1500" })), 1500)
  const gate = createCooldownGate({ now: () => 1_000_000, defaultMs: 60_000 })
  gate.observe("a", new Response("", { status: 429, headers: { "retry-after": "30" } }))
  assert.equal(gate.remainingSeconds("a"), 30)
  gate.observe("a", new Response("", { status: 200 }))
  assert.equal(gate.remaining("a"), 0)
})

test("loader：429 按 Retry-After 冷却，冷却期内本地返回 429 不撞上游", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return jsonResponse({ message: "too many requests" }, 429, { "retry-after": "30" })
  }
  const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
  const loaded = await plugin.auth.loader(async () => AUTH())
  const body = JSON.stringify({ model: "chat-flash", messages: [], stream: false })
  const first = await loaded.fetch(URL_CHAT, { method: "POST", body })
  assert.equal(first.status, 429)
  assert.equal(first.headers.get("retry-after"), "30")
  const second = await loaded.fetch(URL_CHAT, { method: "POST", body })
  assert.equal(second.status, 429)
  assert.equal(second.headers.get("retry-after"), "30")
  assert.equal(calls, 1)
  assert.equal((await second.json()).error.code, "rate_limited")
})

test("usage：两个上游都失败返回错误且不缓存失败", async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return jsonResponse({ code: 429, message: "rate limited" }, 429)
  }
  const plugin = await TeleAgentPlugin({}, { fetch: fetchImpl })
  const first = await plugin.auth.usage(async () => AUTH())
  const second = await plugin.auth.usage(async () => AUTH())
  assert.ok(first.error)
  assert.ok(second.error)
  assert.equal(first.windows.length, 0)
  assert.equal(calls, 4)
})

test("business：429 / 502 HTML 不再伪装成登录失效", async () => {
  const identity = deviceIdentity("acct-123")
  const plugin429 = await TeleAgentPlugin({}, {
    fetch: async () => jsonResponse({ code: 429, message: "limit" }, 429),
  })
  const result429 = await plugin429.auth.usage(async () => AUTH())
  assert.match(result429.error, /429|频繁/u)

  const plugin502 = await TeleAgentPlugin({}, {
    fetch: async () => new Response("<html>bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
  })
  const result502 = await plugin502.auth.usage(async () => AUTH())
  assert.ok(result502.error)
  assert.doesNotMatch(result502.error, /登录已失效/u)
  assert.ok(identity)
})

test("桌面 device-meta：优先 users/<owner>/app-auth/device-meta.json，兼容旧根路径", () => {
  const root = mkdtempSync(join(tmpdir(), "teleagent-meta-"))
  try {
    mkdirSync(join(root, "users", "owner-1", "app-auth"), { recursive: true })
    writeFileSync(join(root, "current-owner.json"), JSON.stringify({ ownerDir: "owner-1" }))
    writeFileSync(join(root, "users", "owner-1", "app-auth", "device-meta.json"), JSON.stringify({
      deviceId: "0123456789ab",
      installId: "11111111-2222-4333-8444-555555555555",
    }))
    assert.deepEqual(readDesktopDeviceMeta({ root }), {
      deviceId: "0123456789ab",
      installId: "11111111-2222-4333-8444-555555555555",
    })

    const legacy = mkdtempSync(join(tmpdir(), "teleagent-meta-legacy-"))
    mkdirSync(join(legacy, "app-auth"), { recursive: true })
    writeFileSync(join(legacy, "app-auth", "device-meta.json"), JSON.stringify({
      deviceId: "abcdef012345",
      installId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    }))
    assert.equal(readDesktopDeviceMeta({ root: legacy }).deviceId, "abcdef012345")
  } finally {
    // temp dirs are left to the OS temp cleanup; no user data touched
  }
})
