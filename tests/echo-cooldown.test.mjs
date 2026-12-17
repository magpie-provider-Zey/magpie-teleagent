import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { TeleAgentPlugin } from "../index.mjs"
import { deviceIdentity, readDesktopDeviceMeta } from "../src/auth.mjs"
import { createCooldownGate, parseRetryAfterMs } from "../src/cooldown.mjs"
import { publicModelIdOf, rewriteJsonText, rewriteSsePayload } from "../src/echo-model.mjs"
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

test("echo：公开 id / 显示名 / teleagent/ 前缀互相识别，未知模型透传", () => {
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
  assert.equal(rewriteJsonText('{"model":"chat-pro","choices":[]}', "chat-flash"), '{"model":"chat-pro","choices":[]}')
})

test("loader：请求前缀归一并把已知 JSON 回声改成公开 id；真实换模型透传", async () => {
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
  })
  const plugin2 = await TeleAgentPlugin({}, { fetch: swapFetch })
  const loaded2 = await plugin2.auth.loader(async () => AUTH())
  const response2 = await loaded2.fetch(URL_CHAT, {
    method: "POST",
    body: JSON.stringify({ model: "chat-flash", messages: [], stream: false }),
  })
  assert.equal((await response2.json()).model, "chat-pro")
})

test("loader：SSE 帧里的已知回声改写，未知帧与 [DONE] 保留", async () => {
  const sse = [
    'data: {"model":"Chat Flash · 极速","choices":[{"delta":{"content":"hi"}}]}',
    "",
    'data: {"model":"other-model","choices":[{"delta":{"content":"x"}}]}',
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
  assert.ok(text.includes('"model":"other-model"'))
  assert.ok(text.includes("data: [DONE]"))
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
