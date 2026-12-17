// Response model echo normalization for JSON and SSE.
//
// The response `model` field is always rewritten to the requested public model
// id: unknown raw ids and real model switches included. This keeps upstream raw
// ids (for example `kimi-k3.1-pro-a`) from leaking to the client. Nothing else
// in the payload (usage, choices, ...) is modified.

import { apiModelIdOf, publicModelIdOf } from "./provider.mjs"
import { transformSseStream } from "./sse.mjs"

export { apiModelIdOf, publicModelIdOf }

function hasChatCompletionMarker(json) {
  const object = typeof json.object === "string" ? json.object.trim().toLowerCase() : ""
  if (object.startsWith("chat.completion")) return true
  if (Array.isArray(json.choices)) return true
  if (typeof json.id === "string" && /^chatcmpl[-_]/iu.test(json.id)) return true
  return false
}

function isErrorPayload(json) {
  if (json.error !== undefined && json.error !== null && json.error !== false && json.error !== 0 && json.error !== "") {
    return true
  }
  if (json.success === false) return true
  const object = typeof json.object === "string" ? json.object.trim().toLowerCase() : ""
  if (object === "error") return true
  const type = typeof json.type === "string" ? json.type.trim().toLowerCase() : ""
  if (type === "error" || type.endsWith("_error") || type.endsWith(".error")) return true
  if (typeof json.status === "string" && json.status.trim().toLowerCase() === "error") return true
  return !hasChatCompletionMarker(json) && json.code !== undefined
}

/** 缺 model 或 model 非字符串时，只有聊天完成类响应才补写；错误对象不硬塞 model */
function looksLikeChatCompletion(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false
  if (isErrorPayload(json)) return false
  if (hasChatCompletionMarker(json)) return true
  const usage = json.usage
  return Boolean(usage && typeof usage === "object" && !Array.isArray(usage))
}

export function rewriteModelField(json, requestedModel) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false
  const echoModel = publicModelIdOf(requestedModel)
  if (!echoModel) return false
  if (typeof json.model === "string") {
    if (json.model === echoModel) return false
    json.model = echoModel
    return true
  }
  if (!looksLikeChatCompletion(json)) return false
  json.model = echoModel
  return true
}

export function rewriteJsonText(text, requestedModel) {
  if (typeof text !== "string" || !text.trim()) return text
  if (!text.trimStart().startsWith("{")) return text
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return text
  }
  if (!rewriteModelField(json, requestedModel)) return text
  return JSON.stringify(json)
}

export function rewriteSsePayload(payloadText, requestedModel) {
  if (typeof payloadText !== "string") return payloadText
  const trimmed = payloadText.trim()
  if (!trimmed || trimmed === "[DONE]" || !trimmed.startsWith("{")) return payloadText
  let json
  try {
    json = JSON.parse(trimmed)
  } catch {
    return payloadText
  }
  if (!rewriteModelField(json, requestedModel)) return payloadText
  return JSON.stringify(json)
}

function rewriteSseEvent(chunk, echoModel) {
  if (!chunk.includes("data:")) return { text: chunk, changed: false }
  const lines = chunk.split(/(\r?\n)/u)
  const dataIndexes = []
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i]
    if (line === "data" || line.startsWith("data:")) dataIndexes.push(i)
  }
  if (dataIndexes.length === 0) return { text: chunk, changed: false }
  const values = dataIndexes.map((i) => (lines[i].startsWith("data:") ? lines[i].slice(5).replace(/^ /u, "") : ""))
  const joined = values.join("\n")
  if (joined.trim() === "[DONE]") return { text: chunk, changed: false }
  const next = rewriteSsePayload(joined, echoModel)
  if (next === joined) return { text: chunk, changed: false }
  // 多行 data 合并成一行：连同被删行前面的换行一起删，避免多出空行
  const drop = new Set()
  for (const index of dataIndexes.slice(1)) {
    drop.add(index)
    if (index > 0 && /^\r?\n$/u.test(lines[index - 1])) drop.add(index - 1)
  }
  const first = dataIndexes[0]
  const text = lines
    .map((line, i) => {
      if (i === first) return `data: ${next}`
      if (drop.has(i)) return null
      return line
    })
    .filter((line) => line !== null)
    .join("")
  return { text, changed: true }
}

/** 文本形态的 SSE 帧（content-type 缺失或异常时兜底）：响应 model 无条件改写，其它帧原样保留 */
export function rewriteSseText(text, requestedModel) {
  if (typeof text !== "string" || !text.includes("data:")) return text
  const echoModel = publicModelIdOf(requestedModel)
  if (!echoModel) return text
  const parts = text.split(/(\r?\n\r?\n)/u)
  let changed = false
  const out = parts.map((part, index) => {
    if (index % 2 === 1) return part
    const result = rewriteSseEvent(part, echoModel)
    if (result.changed) changed = true
    return result.text
  })
  return changed ? out.join("") : text
}

/** 文本响应兜底：先按 JSON 对象改，失败再按 SSE 帧改；都不匹配时原文返回 */
export function rewriteResponseText(text, requestedModel) {
  if (typeof text !== "string" || !text) return text
  const json = rewriteJsonText(text, requestedModel)
  if (json !== text) return json
  return rewriteSseText(text, requestedModel)
}

function replayStream(reader, chunks) {
  let index = 0
  return new ReadableStream({
    async pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index])
        index += 1
        return
      }
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

const SSE_FIELD_NAMES = ["data", "event", "id", "retry"]
const SNIFF_MAX_CHARS = 16_384

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function isJsonSseData(payload) {
  const trimmed = String(payload ?? "").trim()
  if (!trimmed) return false
  if (trimmed === "[DONE]") return true
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false
  try {
    const parsed = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === "object"
  } catch {
    return false
  }
}

function fieldNameOf(line) {
  const colon = line.indexOf(":")
  return colon === -1 ? line : line.slice(0, colon)
}

function dataPayloadOf(line) {
  const colon = line.indexOf(":")
  return colon === -1 ? "" : line.slice(colon + 1).replace(/^ /u, "")
}

function couldBeSseFieldPrefix(line) {
  if (line === "" || line.startsWith(":")) return true
  if (SSE_FIELD_NAMES.includes(fieldNameOf(line))) return true
  return SSE_FIELD_NAMES.some((field) => field.startsWith(line) || `${field}:`.startsWith(line))
}

/**
 * 嗅探分类：json = 以 `{` 开头的 JSON；sse = body 里确实含 JSON data 事件或 data: [DONE]；
 * wait = 还可能是 SSE 字段开头（分块中）；plain = 其余纯文本（id: 42 / : note / event: ping / retry: 3 等）。
 */
function classifySniffProbe(text, { eof = false } = {}) {
  const source = stripBom(String(text ?? "")).trimStart()
  if (!source) return eof ? "plain" : "wait"
  if (source.startsWith("{")) return "json"

  const endsWithBreak = /(?:\r?\n)$/u.test(source)
  const lines = source.split(/\r?\n/u)
  const completeLines = endsWithBreak ? lines : lines.slice(0, -1)
  const partialLine = endsWithBreak ? undefined : lines[lines.length - 1]
  const dataLines = []
  const hasJsonData = () => dataLines.length > 0 && isJsonSseData(dataLines.join("\n"))

  for (const line of completeLines) {
    if (line === "") {
      dataLines.length = 0
      continue
    }
    if (line.startsWith(":")) continue
    const field = fieldNameOf(line)
    if (field === "data") {
      dataLines.push(dataPayloadOf(line))
      if (hasJsonData()) return "sse"
      continue
    }
    if (field === "event" || field === "id" || field === "retry") continue
    return "plain"
  }

  if (partialLine !== undefined) {
    if (partialLine === "" || partialLine.startsWith(":")) return eof ? "plain" : "wait"
    const field = fieldNameOf(partialLine)
    if (field === "data") {
      dataLines.push(dataPayloadOf(partialLine))
      if (hasJsonData()) return "sse"
      return eof ? "plain" : "wait"
    }
    if (field === "event" || field === "id" || field === "retry") return eof ? "plain" : "wait"
    if (!eof && couldBeSseFieldPrefix(partialLine)) return "wait"
    return "plain"
  }

  return eof ? "plain" : "wait"
}

/**
 * 请求声明 stream=true，但响应 content-type 缺失或不是 JSON / SSE：
 * 嗅探首块，以 `{` 开头按 JSON 全文改写；含 JSON data 事件或 data: [DONE] 才按 SSE 流式改写；
 * 其余纯文本原样透传（不追加换行 / [DONE]）。
 */
async function sniffModelResponse(response, echoModel, headers) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const chunks = []
  let probe = ""
  let kind = "wait"
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        probe += decoder.decode()
        kind = classifySniffProbe(probe, { eof: true })
        break
      }
      chunks.push(value)
      probe += decoder.decode(value, { stream: true })
      kind = classifySniffProbe(probe)
      if (kind !== "wait") break
      if (probe.length >= SNIFF_MAX_CHARS) {
        kind = "plain"
        break
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  }

  if (kind === "json") {
    let text = probe
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return new Response(rewriteResponseText(text, echoModel), {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  if (kind === "sse") {
    return new Response(
      transformSseStream(replayStream(reader, chunks), (payload) => rewriteSsePayload(payload, echoModel), { ensureDone: false }),
      { status: response.status, statusText: response.statusText, headers },
    )
  }

  // Plain text (neither JSON nor SSE): pass through unchanged, no appended newlines
  return new Response(replayStream(reader, chunks), {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export async function rewriteModelResponse(response, requestedModel, { wantsStream = false } = {}) {
  if (!response || !response.body) return response
  const echoModel = publicModelIdOf(requestedModel)
  if (!echoModel) return response
  const contentType = String(response.headers.get("content-type") ?? "")
  const isJsonType = /json/i.test(contentType)
  const isSseType = /event-stream/i.test(contentType)
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")

  if (isSseType) {
    return new Response(
      transformSseStream(response.body, (payload) => rewriteSsePayload(payload, echoModel), { ensureDone: false }),
      { status: response.status, statusText: response.statusText, headers },
    )
  }

  // 流式请求但 content-type 缺失 / text/plain：可能是非 SSE 的 JSON，先嗅探再改写
  if (wantsStream && !isJsonType) {
    return sniffModelResponse(response, echoModel, headers)
  }

  // 非流式，或 JSON content-type：读成文本后安全嗅探 JSON 与 SSE 帧
  const text = await response.text()
  const next = rewriteResponseText(text, echoModel)
  return new Response(next, { status: response.status, statusText: response.statusText, headers })
}
