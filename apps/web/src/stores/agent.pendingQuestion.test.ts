import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAgentStore } from '@/stores/agent'
import type { AgentStreamMessage } from '@/stores/agent'

/** 根治规格（2026-10-28）：ask_user 等待态单一真相 = 时间线 question part。
 * 取代组件级 pendingAskUser ref；`pendingQuestion` 只取 `pending_answer` 的 part，
 * `resolveQuestionPart` 按 callId 翻终态。 */
function seedAssistant(agent: ReturnType<typeof useAgentStore>, id = 'm-live') {
  agent.messages.push({
    id,
    role: 'assistant',
    content: '',
    streaming: true,
  } as unknown as AgentStreamMessage)
  agent.isStreaming = true
}

describe('agent — 等待态单一真相：question part 查询侧', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('pendingQuestion 初始为 null；trackAskUser 后出现 pending_answer 的 part', () => {
    const agent = useAgentStore()
    seedAssistant(agent)
    expect(agent.pendingQuestion).toBeNull()

    agent.trackAskUser({
      callId: 'ask-1',
      title: '风格选择',
      questions: [{ id: 'q1', question: '选风格？', options: [{ label: 'A', value: 'a' }] }],
    })

    expect(agent.pendingQuestion?.callId).toBe('ask-1')
    expect(agent.pendingQuestion?.status).toBe('pending_answer')
  })

  it('resolveQuestionPart 按 callId 翻终态后 pendingQuestion 归 null（declined 亦同）', () => {
    const agent = useAgentStore()
    seedAssistant(agent)
    agent.trackAskUser({
      callId: 'ask-1',
      title: '风格选择',
      questions: [{ id: 'q1', question: '选风格？', options: [{ label: 'A', value: 'a' }] }],
    })
    expect(agent.pendingQuestion).not.toBeNull()

    agent.resolveQuestionPart('ask-1', 'declined')

    // 查询侧：终态不再视为 pending
    expect(agent.pendingQuestion).toBeNull()
    // 直接读 part 确认状态已翻 declined
    const part = (agent.messages[0] as unknown as { timeline: { parts: Array<{ kind: string; status: string }> } })
      .timeline.parts.find((p) => p.kind === 'question')
    expect(part?.status).toBe('declined')
  })

  it('pendingQuestion 取最后一条 assistant 的 pending 提问（多轮不串）', () => {
    const agent = useAgentStore()
    agent.messages.push({ id: 'm1', role: 'assistant', content: '', streaming: true } as unknown as AgentStreamMessage)
    agent.trackAskUser({ callId: 'ask-old', title: '旧', questions: [{ id: 'q1', question: '?', options: [] }] })
    agent.messages.push({ id: 'm2', role: 'assistant', content: '', streaming: true } as unknown as AgentStreamMessage)
    agent.isStreaming = true
    agent.trackAskUser({ callId: 'ask-new', title: '新', questions: [{ id: 'q1', question: '?', options: [] }] })

    expect(agent.pendingQuestion?.callId).toBe('ask-new')
  })

  it('与 proposal 互不干扰：两者可同时 pending，各自独立查询', () => {
    const agent = useAgentStore()
    seedAssistant(agent)
    agent.trackAskUser({ callId: 'ask-1', title: '风格', questions: [{ id: 'q1', question: '?', options: [] }] })
    agent.trackWaitingUser({ status: 'waiting', toolName: 'propose_generation', callId: 'call-1', nodeId: 'node-1' })

    expect(agent.pendingQuestion?.callId).toBe('ask-1')
    expect(agent.pendingProposal?.callId).toBe('call-1')
    // 只翻 question，proposal 仍为 pending
    agent.resolveQuestionPart('ask-1', 'answered')
    expect(agent.pendingQuestion).toBeNull()
    expect(agent.pendingProposal?.callId).toBe('call-1')
  })

  it('trackWaitingUser 携带 questions ⇒ 建可交互 question part（#1045：mcp_connector_write 确认卡通道）', () => {
    const agent = useAgentStore()
    seedAssistant(agent)
    // 生产实证（2026-11-30）：SSE waiting_user{toolName:'mcp_connector_write', questions} 到达
    // 组件消费点后必须透传——否则 reducer 收不到题面，确认卡不渲染，120s 超时 denied。
    agent.trackWaitingUser({
      status: 'waiting',
      toolName: 'mcp_connector_write',
      callId: 'call_mcp_1',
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
    })

    expect(agent.pendingQuestion?.callId).toBe('call_mcp_1')
    expect(agent.pendingQuestion?.status).toBe('pending_answer')
    const part = (agent.messages[0] as unknown as { timeline: { parts: Array<{ kind: string; questions?: Array<{ id: string }> }> } })
      .timeline.parts.find((p) => p.kind === 'question')
    expect(part?.questions?.[0]?.id).toBe('approve')
  })
})
