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
