// Display-name regression: UI text only; model IDs / api.id / api.url stay unchanged.
import assert from "node:assert/strict"
import test from "node:test"

import { API, DISPLAY_NAMES, fallbackModels } from "../src/provider.mjs"
import { normalizeModel } from "../src/catalog.mjs"

const IDS = [
  "chat-pro",
  "chat-flagship",
  "chat-flash",
  "xing4.1-preview",
  "qwen4-max",
  "kimi-k3.1-pro",
]

const API_IDS = {
  "kimi-k3.1-pro": "kimi-k3.1-pro-a",
}

const alnum = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "")

test("6 个公开模型 ID / api.id / api.url", () => {
  const models = fallbackModels()
  for (const id of IDS) {
    const entry = models[id]
    assert.ok(entry, `缺少模型 ${id}`)
    assert.equal(entry.id, id)
    assert.equal(entry.api.id, API_IDS[id] ?? id)
    assert.equal(entry.api.url, API)
  }
  assert.equal(models["kimi-k3.1-pro"].api.id, "kimi-k3.1-pro-a")
  assert.equal(models["chat-flagship"].api.url, "https://agent.teleai.com.cn/superCowork/sapi/api/v1")
})

test("DISPLAY_NAMES 覆盖 6 个模型且不含未证实版本", () => {
  assert.deepEqual(Object.keys(DISPLAY_NAMES).sort(), [...IDS].sort())
  assert.equal(DISPLAY_NAMES["chat-pro"], "Chat Pro · 智能")
  assert.equal(DISPLAY_NAMES["chat-flagship"], "Chat Flagship · 旗舰")
  assert.equal(DISPLAY_NAMES["chat-flash"], "Chat Flash · 极速")
  assert.equal(DISPLAY_NAMES["xing4.1-preview"], "Xing 4.1 Preview")
  assert.equal(DISPLAY_NAMES["qwen4-max"], "Qwen4 Max")
  assert.equal(DISPLAY_NAMES["kimi-k3.1-pro"], "Kimi K3.1 Pro")
  for (const name of Object.values(DISPLAY_NAMES)) {
    assert.doesNotMatch(name, /GLM-4\.6|GLM（版本未确认）/u)
  }
})

test("前端 raw id 规则：显示名字母数字包含模型 id 字母数字", () => {
  for (const id of IDS) {
    assert.ok(alnum(DISPLAY_NAMES[id]).includes(alnum(id)), `${id} 显示名应包含 id 字母数字`)
  }
})

test("fallbackModels 使用本地显示名", () => {
  const models = fallbackModels()
  for (const id of IDS) assert.equal(models[id].name, DISPLAY_NAMES[id])
  assert.equal(models["chat-flagship"].name, "Chat Flagship · 旗舰")
})

test("normalizeModel 对已知别名优先用本地显示名", () => {
  const entry = normalizeModel({ model: "chat-flagship", display_name: "旗舰" })
  assert.equal(entry.id, "chat-flagship")
  assert.equal(entry.name, "Chat Flagship · 旗舰")
  assert.equal(entry.api.id, "chat-flagship")
  assert.equal(entry.api.url, API)
})

test("normalizeModel 不误改未知模型", () => {
  assert.equal(normalizeModel({ model: "foo", display_name: "Foo" }).name, "Foo")
  assert.equal(normalizeModel({ model: "foo" }).name, "foo")
  assert.equal(normalizeModel({ model: "xing4.1-preview", display_name: "旧名" }).name, "Xing 4.1 Preview")
})

test("rate / limit / vision 未被显示名改动影响", () => {
  const models = fallbackModels()
  assert.equal(models["chat-pro"].rate, "x0.6")
  assert.equal(models["chat-flagship"].rate, "x1.0")
  assert.equal(models["chat-flash"].rate, "x0.2")
  assert.equal(models["qwen4-max"].rate, "x2.1")
  assert.equal(models["kimi-k3.1-pro"].rate, "x4.3")
  assert.equal(models["chat-pro"].limit.output, 65_536)
  assert.equal(models["chat-pro"].capabilities.input.image, true)
  assert.equal(models["chat-flagship"].capabilities.input.image, false)
  assert.equal(models["chat-flash"].capabilities.input.image, true)
})
