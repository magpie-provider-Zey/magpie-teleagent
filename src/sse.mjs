// Line-preserving SSE stream transform.
// Buffers split lines across chunks, keeps LF/CRLF and blank lines, joins
// multi-line `data:` payloads per the SSE spec, and leaves [DONE] handling
// opt-in for callers that want a safety net.

const encoder = new TextEncoder()

export function transformSseStream(body, transformPayload, { ensureDone = false } = {}) {
  const decoder = new TextDecoder()
  let buffer = ""
  let pending = []
  let newline = "\n"
  let sawData = false
  let sawDone = false
  let stopped = false

  const emit = (controller, text, ending) => controller.enqueue(encoder.encode(text + ending))

  function flushEvent(controller) {
    if (pending.length === 0) return
    const lines = pending
    pending = []
    const dataLines = lines.filter((line) => line.text === "data" || line.text.startsWith("data:"))
    if (dataLines.length === 0) {
      for (const line of lines) emit(controller, line.text, line.ending || newline)
      return
    }
    const values = dataLines.map((line) => (line.text.startsWith("data:") ? line.text.slice(5).replace(/^ /, "") : ""))
    const joined = values.join("\n")
    const trimmed = joined.trim()
    if (trimmed === "[DONE]") {
      sawDone = true
      stopped = true
      for (const line of lines) emit(controller, line.text, line.ending || newline)
      return
    }
    sawData = true
    let next = joined
    try {
      const transformed = transformPayload(joined)
      if (typeof transformed === "string") next = transformed
    } catch {
      next = joined
    }
    if (next === joined) {
      for (const line of lines) emit(controller, line.text, line.ending || newline)
      return
    }
    for (const line of lines) {
      if (!(line.text === "data" || line.text.startsWith("data:"))) emit(controller, line.text, line.ending || newline)
    }
    emit(controller, `data: ${next}`, newline)
  }

  function handleLine(controller, text, ending) {
    if (stopped) return
    if (text === "") {
      if (pending.length > 0) flushEvent(controller)
      emit(controller, "", ending || newline)
      return
    }
    pending.push({ text, ending })
  }

  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
        let cut = buffer.indexOf("\n")
        while (cut >= 0) {
          const raw = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 1)
          const ending = raw.endsWith("\r") ? "\r\n" : "\n"
          const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw
          if (ending === "\r\n" || ending === "\n") newline = ending
          handleLine(controller, text, ending)
          cut = buffer.indexOf("\n")
        }
      },
      flush(controller) {
        buffer += decoder.decode()
        if (buffer.length > 0) {
          const raw = buffer
          buffer = ""
          const ending = raw.endsWith("\r") ? "\r\n" : ""
          const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw
          if (ending === "\r\n") newline = ending
          if (text === "") {
            if (pending.length > 0) flushEvent(controller)
            emit(controller, "", newline)
          } else if (!stopped) {
            pending.push({ text, ending })
          }
        }
        if (pending.length > 0) {
          flushEvent(controller)
          emit(controller, "", newline)
        }
        if (stopped) return
        if (ensureDone && sawData && !sawDone) {
          emit(controller, "data: [DONE]", newline)
          emit(controller, "", newline)
        }
      },
    }),
  )
}
