// scripts/workbuddy-canvas-mcp/turn.mjs
import { ToolError } from './errors.mjs'

/**
 * runtime 会话键 = threadId?.trim() || sessionId。
 * 漏带 threadId 会查错键（/answers 更会静默返回 {ok:true,deduped:true} 假成功），
 * 故桥在本地 fail-closed，绝不发包。
 */
export function requireThreadId(args, toolName) {
  const raw = args?.threadId
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ToolError(
      `${toolName} 必须携带非空 threadId（runtime 会话键 = threadId?.trim() || sessionId，漏带会静默假成功）`,
      { tool: toolName },
    )
  }
  return raw.trim()
}

export function summarizeThreadState(data) {
  const d = data ?? {}
  return {
    status: d.status ?? null,
    lastGSeq: d.lastGSeq ?? null,
    hasPendingInterruption: d.pendingInterruption != null,
    pendingInterruption: d.pendingInterruption ?? null,
    subagentTaskCount: Array.isArray(d.subagentTasks) ? d.subagentTasks.length : 0,
    subagentTasks: Array.isArray(d.subagentTasks) ? d.subagentTasks : [],
    interruption: d.interruption ?? null,
  }
}

export function summarizeTurnEvents(data, since) {
  const d = data ?? {}
  const events = Array.isArray(d.events) ? d.events : []
  const nextCursor = typeof d.nextCursor === 'number' ? d.nextCursor : since
  return {
    events,
    nextCursor,
    // 服务端 `.catch(() => [])` 会在 DB 异常时静默返回空数组 ⇒ 空且游标未推进必须报 stalled，
    // 不能当作「回合无新事件」。
    stalled: events.length === 0 && nextCursor === since,
  }
}

export function summarizeLiveness(hasLivePending) {
  return {
    hasLivePending: hasLivePending === true,
    // 服务端 getPendingLiveness 的 catch → return true：runtime 不可达时恒 true。
    // 因此 true 只能读作「不确定」，不能读作「确有阻塞等待」。
    certainty: hasLivePending === true ? 'uncertain' : 'confirmed',
  }
}

export function summarizeReconcile(data) {
  const d = data ?? {}
  return { outcome: d.outcome ?? null, lastSeq: d.lastSeq ?? d.sinceSeq ?? null, raw: d }
}

// ── 提交意图（规格 §5.5 / §6.3）───────────────────────────────────────

/** 低于宿主默认工具超时（Codex 60s / pi-mcp 30s），保证桥先于宿主收口。 */
export const SUBMIT_LOCAL_TIMEOUT_MS = 55_000

const TERMINAL_TYPES = new Set(['done', 'error'])

export async function parseSubmitResponse(res, { threadId, timeoutMs = SUBMIT_LOCAL_TIMEOUT_MS, ackData } = {}) {
  const ct = (res.headers?.get?.('content-type') ?? '').toLowerCase()

  if (ct.includes('application/json')) {
    // 统一出网口已消费一次 JSON body；不得再次 res.json()（真实 Response 单次消费）。
    const data = ackData !== undefined ? ackData : (await res.json())?.data
    return {
      mode: 'ack',
      threadId: data?.threadId ?? threadId ?? null,
      ack: data ?? null,
      submitted: true,
      notices: [],
    }
  }

  if (!ct.includes('text/event-stream')) {
    throw new ToolError(`提交响应 content-type 无法识别：${ct || '(空)'}`, { contentType: ct })
  }

  // flag-off 兼容路径：客户端断连与服务端 generator 生命周期的解耦**只在 flag-on 成立**，
  // 因此这里不主动断流，读到终态或本地超时为止。
  const frameCounts = {}
  const notices = []
  let terminal = false
  let error = null
  let buffer = ''
  const deadline = Date.now() + timeoutMs
  const reader = res.body.getReader()
  const decoder = new TextDecoder()

  try {
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      let timer
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), remaining)
      })
      let raced
      try {
        raced = await Promise.race([reader.read(), timeout])
      } finally {
        clearTimeout(timer)
      }
      const { done, value } = raced
      if (done === undefined || done?.timedOut) break
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let sep
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, sep)
        buffer = buffer.slice(sep + 2)
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue // 注释帧（: heartbeat）不进 data 通道
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') {
            terminal = true
            continue
          }
          let evt
          try {
            evt = JSON.parse(payload)
          } catch {
            continue
          }
          if (typeof evt?.type === 'string') {
            frameCounts[evt.type] = (frameCounts[evt.type] ?? 0) + 1
            if (TERMINAL_TYPES.has(evt.type)) terminal = true
            if (evt.type === 'error') error = evt?.data?.message ?? 'unknown error'
            // 幂等命中回「上一轮仍在处理中」文本帧；意图去重回 turn_not_submitted。
            // 二者均无结构化标记，必须显式抽出，避免模型误以为已发起新回合。
            if (evt.type === 'text_delta' && typeof evt?.data?.text === 'string') {
              notices.push({ type: 'text', text: evt.data.text })
            }
            if (evt.type === 'turn_not_submitted') {
              notices.push({
                type: 'turn_not_submitted',
                reason: evt?.data?.reason ?? null,
                detail: evt?.data?.detail ?? null,
              })
            }
          }
        }
      }
    }
  } finally {
    reader.cancel?.().catch?.(() => {})
  }

  const timedOut = !terminal
  return {
    mode: 'sse',
    threadId: threadId ?? null,
    terminal,
    timedOut,
    frameCounts,
    error,
    submitted: !notices.some((n) => n.type === 'turn_not_submitted'),
    notices,
  }
}
