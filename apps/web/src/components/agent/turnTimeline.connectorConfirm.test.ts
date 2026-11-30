/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { applyTimelineEvent, createTurnTimeline, replayTimelineEvents } from './turnTimeline'

// 2026-11-30 生产实证回归（MCP 连接器）：waiting_user 携带 questions（如
// mcp_connector_write 确认卡）必须建可交互 question part——此前只有 ask_user
// 才建卡，连接器确认落到非交互 notice ⇒ 用户无批准入口 ⇒ 120s 超时 denied
// （connector_audits decision=denied 实证）。

const connectorWaiting = {
  type: 'waiting_user',
  data: {
    status: 'waiting',
    toolName: 'mcp_connector_write',
    callId: 'conn-1',
    timeoutMs: 120000,
    questions: [
      {
        id: 'approve',
        question: '确认执行 mcp__filesystem-demo__list_directory？',
        options: [
          { label: '确认执行（推荐）', value: 'yes' },
          { label: '取消', value: 'no' },
        ],
      },
    ],
  },
} as never

describe('waiting_user 泛化题面：连接器确认卡（生产实证回归）', () => {
  it('live：waiting_user{questions} 建 pending_answer question part', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, connectorWaiting)
    const q = tl.parts.find((p) => p.kind === 'question') as { status: string; callId?: string; questions: unknown[] } | undefined
    expect(q, '连接器确认卡必须出现（可交互）').not.toBeUndefined()
    expect(q?.status).toBe('pending_answer')
    expect(q?.callId).toBe('conn-1')
    expect(q?.questions).toHaveLength(1)
  })

  it('replay：账本 waiting_user 重放同样建卡（重连后仍可批准）', () => {
    const tl = replayTimelineEvents([connectorWaiting], '探针回合')
    const q = tl.parts.find((p) => p.kind === 'question') as { status: string } | undefined
    expect(q, '重放必须重建连接器确认卡').not.toBeUndefined()
    expect(q?.status).toBe('pending_answer')
  })

  it('resolved 后翻 answered（用户批准 → 工具继续执行）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, connectorWaiting)
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'resolved', toolName: 'mcp_connector_write', callId: 'conn-1', reason: 'answered' } } as never)
    const q = tl.parts.find((p) => p.kind === 'question') as { status: string } | undefined
    expect(q?.status).toBe('answered')
  })

  it('无 questions 的其他等待仍走 notice 兜底（不误建空卡）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_plan', callId: 'p1' } } as never)
    expect(tl.parts.some((p) => p.kind === 'question')).toBe(false)
    expect(tl.parts.some((p) => p.kind === 'notice')).toBe(true)
  })
})
