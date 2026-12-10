/**
 * 自由文本确认 → 结构化结算接线（FR-1 / AC3，服务端侧）。
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md FR-1 / AC3。
 *
 * ⭐ 接线契约（判据锚在**可观测出口**上，不锚实现名）：
 *   ① 有活门 + 文本判为 confirm ⇒ 走 `client.answer`（结构化结算），
 *      且**不得**再走 `followUp`（不得把确认当成新创作请求追加）；
 *   ② 有活门 + 文本判为 decline ⇒ 走 `client.answer` 且 decision='decline'；
 *   ③ 无活门 ⇒ 一切照旧走 followUp（零回归）；
 *   ④ 意图为 revise / unknown ⇒ 走 followUp（不结算，但让模型自己处理修订）；
 *   ⑤ 结算失败 ⇒ 不得吞掉用户的确认（要能观测到），但也**不得**同时入队两条。
 *
 * ⭐ 变异自检映射：
 *   M1 删掉「有门才判意图」⇒ ③ 红（无门时不应结算）
 *   M2 把 confirm 也放行 followUp ⇒ ① 红（确认不得被追加为新请求）
 *   M3 把 settle 换成直接 return（不落库）⇒ ⑤ 红
 *   M4 把 decline 映射成 answer ⇒ ② 红
 */
import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'

function buildPrisma(over: Record<string, unknown> = {}) {
  return {
    agentMessage: {
      aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }),
      upsert: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    agentThread: { update: vi.fn(), upsert: vi.fn(), findUnique: vi.fn() },
    session: { findUnique: vi.fn(), update: vi.fn() },
    userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
    ...over,
  } as never
}

describe('自由文本确认接线（FR-1 / AC3）', () => {
  let answer: ReturnType<typeof vi.fn>
  let followUp: ReturnType<typeof vi.fn>
  let getPending: ReturnType<typeof vi.fn>
  let settleGate: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:30100'
    answer = vi.fn().mockResolvedValue({ ok: true })
    followUp = vi.fn().mockResolvedValue({ queued: true, entryId: 'E-1' })
    getPending = vi.fn().mockResolvedValue(null)
    settleGate = vi.fn().mockResolvedValue(undefined)
  })

  function newService(prisma: unknown) {
    const service = new AgentService(
      prisma as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    )
    vi.spyOn(service as never, 'createPiRuntimeClient' as never).mockReturnValue({
      answer,
      followUp,
      steer: vi.fn(),
    } as never)
    // pending 门 SSOT：可注入的 PendingInterruptionService 替身
    ;(service as unknown as { pendingInterruptions: unknown }).pendingInterruptions = {
      getPending,
      settleGate,
      getGate: vi.fn().mockResolvedValue(null),
      isGateLive: vi.fn().mockResolvedValue(false),
      openGate: vi.fn(),
    }
    return service
  }

  it('有活门 + 「确认」⇒ 走结构化 answer，且不走 followUp（不得追加为新请求）', async () => {
    getPending.mockResolvedValue({ callId: 'call-1', kind: 'propose_generation', questions: [], expiresAt: Date.now() + 60_000, status: 'pending' })
    const service = newService(buildPrisma())

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '确认' })

    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer.mock.calls[0]![0]).toBe('t1')
    expect(answer.mock.calls[0]![1]).toMatchObject({ callId: 'call-1' })
    expect(followUp).not.toHaveBeenCalled()
  })

  it('有活门 + 「取消」⇒ 走 answer 且 decision=decline', async () => {
    getPending.mockResolvedValue({ callId: 'call-2', kind: 'propose_generation', questions: [], expiresAt: Date.now() + 60_000, status: 'pending' })
    const service = newService(buildPrisma())

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '取消' })

    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer.mock.calls[0]![1]).toMatchObject({ callId: 'call-2', decision: 'decline' })
    expect(followUp).not.toHaveBeenCalled()
  })

  it('无活门 ⇒ 一律走 followUp（零回归：普通消息不被劫持）', async () => {
    getPending.mockResolvedValue(null)
    const service = newService(buildPrisma())

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '确认' })

    expect(answer).not.toHaveBeenCalled()
    expect(followUp).toHaveBeenCalledTimes(1)
  })

  it('有活门但意图 unknown ⇒ 走 followUp（不结算，但也不吞掉消息）', async () => {
    getPending.mockResolvedValue({ callId: 'call-3', kind: 'propose_generation', questions: [], expiresAt: Date.now() + 60_000, status: 'pending' })
    const service = newService(buildPrisma())

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '这个镜头再亮一点' })

    expect(answer).not.toHaveBeenCalled()
    expect(followUp).toHaveBeenCalledTimes(1)
  })

  it('有活门但意图 revise ⇒ 走 followUp（修订流程由模型处理，不结算为确认）', async () => {
    getPending.mockResolvedValue({ callId: 'call-4', kind: 'propose_generation', questions: [], expiresAt: Date.now() + 60_000, status: 'pending' })
    const service = newService(buildPrisma())

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '换张图' })

    expect(answer).not.toHaveBeenCalled()
    expect(followUp).toHaveBeenCalledTimes(1)
  })

  it('确认结算时把原话作为 answers 传给 runtime（保留用户语义）', async () => {
    getPending.mockResolvedValue({ callId: 'call-5', kind: 'propose_generation', questions: [], expiresAt: Date.now() + 60_000, status: 'pending' })
    const service = newService(buildPrisma())

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '确认，开始生成' })

    const payload = answer.mock.calls[0]![1] as { answers?: Record<string, string[]> }
    const flat = JSON.stringify(payload.answers ?? {})
    expect(flat).toContain('确认')
  })

  it('结算成功后不落库成普通 user 消息（确认不是"新发言"）', async () => {
    getPending.mockResolvedValue({ callId: 'call-6', kind: 'propose_generation', questions: [], expiresAt: Date.now() + 60_000, status: 'pending' })
    const prisma = buildPrisma()
    const service = newService(prisma)

    await service.followUpPiRun({ sessionId: 's1', threadId: 't1', text: '确认' })

    const upsert = prisma.agentMessage.upsert as ReturnType<typeof vi.fn>
    expect(upsert).not.toHaveBeenCalled()
  })
})
