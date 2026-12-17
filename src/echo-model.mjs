// Response model echo normalization for JSON and SSE.
//
// Only values equivalent to the requested model (public id, display name,
// apiId, provider-prefixed alias) are rewritten to the public id. Unknown or
// genuinely different model values pass through untouched so real swaps stay
// visible.

import { API_MODEL_IDS, DISPLAY_NAMES, apiModelIdOf, publicModelIdOf } from "./provider.mjs"
import { transformSseStream } from "./sse.mjs"

export { apiModelIdOf, publicModelIdOf }

export function equivalentEchoModelSet(requestedModel) {
  const raw = String(requestedModel ?? "").trim()
  const set = new Set()
  if (!raw) return set
  const add = (value) => {
    const text = String(value ?? "").trim().toLowerCase()
    if (text) set.add(text)
  }
  const publicId = publicModelIdOf(raw)
  const apiId = apiModelIdOf(raw)
  add(raw)
  add(publicId)
  add(apiId)
  add(`teleagent/${publicId}`)
  add(`teleagent/${apiId}`)
  for (const [id, name] of Object.entries(DISPLAY_NAMES)) {
    if (id.toLowerCase() !== publicId.toLowerCase()) continue
    add(id)
    add(name)
    add(`teleagent/${id}`)
  }
  for (const [rawId, publicAlias] of Object.entries(API_MODEL_IDS)) {
    if (publicAlias.toLowerCase() === publicId.toLowerCase()) add(rawId)
  }
  return set
}

export function rewriteModelField(json, requestedModel) {
  if (!json || typeof json !== "object" || Array.isArray(json)) return false
  const echoModel = publicModelIdOf(requestedModel)
  if (!echoModel || typeof json.model !== "string") return false
  const value = json.model.trim()
  if (!value || value === echoModel) return false
  if (!equivalentEchoModelSet(echoModel).has(value.toLowerCase())) return false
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

export async function rewriteModelResponse(response, requestedModel, { wantsStream = false } = {}) {
  if (!response || !response.body) return response
  const echoModel = publicModelIdOf(requestedModel)
  if (!echoModel) return response
  const contentType = String(response.headers.get("content-type") ?? "")
  const looksSse = /event-stream/i.test(contentType) || (wantsStream && !/json/i.test(contentType))
  const looksJson = !looksSse && /json/i.test(contentType)
  if (!looksSse && !looksJson) return response

  if (looksSse) {
    const headers = new Headers(response.headers)
    headers.delete("content-length")
    headers.delete("content-encoding")
    return new Response(
      transformSseStream(response.body, (payload) => rewriteSsePayload(payload, echoModel), { ensureDone: false }),
      { status: response.status, statusText: response.statusText, headers },
    )
  }

  const text = await response.text()
  const next = rewriteJsonText(text, echoModel)
  if (next === text) return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers })
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(next, { status: response.status, statusText: response.statusText, headers })
}
