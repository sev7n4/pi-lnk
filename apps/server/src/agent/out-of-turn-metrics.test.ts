/**
 * 缺口 B B-1：回合外投影（arm → notify → project）失败可观测性 —— 埋点测试。
 *
 * 规格：docs/superpowers/specs/2026-12-08-gap-b-outofturn-observability-design.md
 *
 * 本文件覆盖三层：
 * 1. `OutOfTurnMetrics` 类本身（照抄 `NotifyMetrics` 范式：class + 私有 Map + 单例 + reset）；
 * 2. ⭐ **丢弃口径**（T9/T14/T15）：「因未见 `agent_start` 而整轮被丢弃」必须
 *    **按轮计**（不是按事件计），且在真实可达路径上命中——
 *    ⚠️ 规格 §2.5 勘误 ①：`agent.service.ts:323` 的 `!bucket.sawStart` 是**不可达死代码**
 *    （`buckets.set` 全仓仅一处且 `sawStart` 恒为 `true`）⇒ 尺子若挂在那儿将恒为 0
 *    ⇒ 生产取证会得出「窗口从未发生 ⇒ B-2 无需立项」的**假阴性**。
 *    本测试用「半路接入的 run 收到多个事件」证明计数落在**真实路径**上。
 * 3. ⭐ **接线测试**（T16）：真实走 `AgentService` 的 arm/project 路径，
 *    证明埋点真的接在各条分支上（防「类建好了但没接线」——缺口 A 的失败模式）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { AgentService, createOutOfTurnRunAcceptor } from './agent.service'
import { outOfTurnMetrics } from './out-of-turn-metrics'
import { piEvent, type PiClientStub } from './agent.test-utils'
import type { PiRuntimeEvent } from './pi-runtime/pi-events'

/** 带回合身份的事件（runtime 给所有 run 内事件兜底打 runId 戳）。 */
function runEvent(type: PiRuntimeEvent['type'], data: unknown, runId: string): PiRuntimeEvent {
  return { ...piEvent(type, data), runId } as PiRuntimeEvent
}

describe('OutOfTurnMetrics（指标类本身）', () => {
  beforeEach(() => {
    outOfTurnMetrics.reset()
  })

  it('T11：snapshot() 返回三类计数且 reset() 可清零（与 NotifyMetrics 同款行为）', () => {
    outOfTurnMetrics.incrArm('armed')
    outOfTurnMetrics.incrProject('fallback_subscribe')
    outOfTurnMetrics.incrAccept('snapshot')

    const snap = outOfTurnMetrics.snapshot()
    expect(snap.arm['armed']).toBe(1)
    expect(snap.project['fallback_subscribe']).toBe(1)
    expect(snap.accept['snapshot']).toBe(1)
    // 三类计数齐备
    expect(Object.keys(snap)).toEqual(expect.arrayContaining(['arm', 'project', 'accept']))

    outOfTurnMetrics.reset()
    const after = outOfTurnMetrics.snapshot()
    expect(after.arm['armed']).toBeUndefined()
    expect(after.project['fallback_subscribe']).toBeUndefined()
    expect(after.accept['snapshot']).toBeUndefined()
  })

  it('T11b：同一 outcome 多次 incr 累加（不是覆盖）', () => {
    outOfTurnMetrics.incrArm('timeout_session_unavailable')
    outOfTurnMetrics.incrArm('timeout_session_unavailable')
    expect(outOfTurnMetrics.snapshot().arm['timeout_session_unavailable']).toBe(2)
  })

  // ── 缺口② B-3：arm.timeout 必须按根因分桶（单一 timeout 桶不可用于判定）──
  //
  // 生产实证（2026-12-08）：`arm.timeout` 由 2 涨到 8，其中 2 次是探针残留、
  // 6 次是真实用户 video 记录（会话已被逐出 ⇒ 404）。两种根因混在一个桶里
  // ⇒ 既不能证明「发生过窗口①」，也不能证明「没发生过」。

  it('B-3：两个 timeout 子桶各自独立计数（互不混淆）', () => {
    outOfTurnMetrics.incrArm('timeout_session_unavailable')
    outOfTurnMetrics.incrArm('timeout_subscribe_not_open')
    outOfTurnMetrics.incrArm('timeout_subscribe_not_open')
    const snap = outOfTurnMetrics.snapshot()
    expect(snap.arm['timeout_session_unavailable']).toBe(1)
    expect(snap.arm['timeout_subscribe_not_open']).toBe(2)
    // 旧的单一 timeout 桶必须**不再存在**（避免消费方误读旧口径）
    expect(snap.arm['timeout']).toBeUndefined()
  })

  it('B-3：armTimeoutTotal = 两子桶之和（旧口径等价物，精确值）', () => {
    expect(outOfTurnMetrics.snapshot().armTimeoutTotal).toBe(0)
    outOfTurnMetrics.incrArm('timeout_session_unavailable')
    outOfTurnMetrics.incrArm('timeout_subscribe_not_open')
    outOfTurnMetrics.incrArm('timeout_subscribe_not_open')
    const snap = outOfTurnMetrics.snapshot()
    expect(snap.armTimeoutTotal).toBe(3)
    expect(snap.armTimeoutTotal).toBe(
      (snap.arm['timeout_session_unavailable'] ?? 0) + (snap.arm['timeout_subscribe_not_open'] ?? 0),
    )
  })
})

describe('acceptor 因果围栏丢弃（⭐ 核心口径：按轮计 + 真实可达路径）', () => {
  beforeEach(() => {
    outOfTurnMetrics.reset()
  })

  it('T9 ⭐：半路接入的 run（未见 agent_start）收束时计 1 次 dropped_no_agent_start', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    // 半路接入：只有正文 delta + 收束事件，没有 agent_start
    acceptor.feed(runEvent('message_update', { event: { type: 'text_delta', delta: '前缀' } }, 'run-mid'))
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-mid'))

    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBe(1)
    // 正常路径不产生丢弃计数
    expect(outOfTurnMetrics.snapshot().accept['snapshot']).toBeUndefined()
  })

  it('T14 ⭐：丢弃按「轮」计，不按事件计（一个丢掉的 run 收到 N 个事件仍只计 1 次）', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    acceptor.feed(runEvent('message_update', { event: { type: 'text_delta', delta: 'a' } }, 'run-mid'))
    acceptor.feed(runEvent('message_update', { event: { type: 'text_delta', delta: 'b' } }, 'run-mid'))
    acceptor.feed(runEvent('tool_execution_start', { toolCallId: 't1', toolName: 'x', args: {} }, 'run-mid'))
    acceptor.feed(runEvent('tool_execution_end', { toolCallId: 't1', result: {}, isError: false }, 'run-mid'))
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-mid'))

    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBe(1)
  })

  it('T14b ⭐：两个不同 run 各丢一轮 ⇒ 计 2 次（不串账）', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-a'))
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-b'))
    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBe(2)
  })

  it('T14c ⭐：完整 run（见过 agent_start）⇒ 产出快照且不计丢弃', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    acceptor.feed(runEvent('agent_start', {}, 'run-ok'))
    acceptor.feed(runEvent('message_update', { event: { type: 'text_delta', delta: '正文' } }, 'run-ok'))
    const snap = acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-ok'))

    expect(snap?.assistantText).toBe('正文')
    expect(outOfTurnMetrics.snapshot().accept['snapshot']).toBe(1)
    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBeUndefined()
  })

  it('T14d：error 也是收束 ⇒ 失败轮同样计入丢弃口径（error 轮无 agent_start 时）', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    acceptor.feed(runEvent('error', { message: 'upstream timeout' }, 'run-err'))
    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBe(1)
  })

  it('T15 ⭐：口径自洽——snapshot + dropped = 收束 run 总数', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    // run-ok：完整轮 → snapshot
    acceptor.feed(runEvent('agent_start', {}, 'run-ok'))
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-ok'))
    // run-mid：半路接入 → dropped
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-mid'))
    // run-mid2：半路接入 → dropped
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-mid2'))

    const accept = outOfTurnMetrics.snapshot().accept
    const settled = (accept['snapshot'] ?? 0) + (accept['dropped_no_agent_start'] ?? 0)
    expect(settled).toBe(3)
    expect(accept['snapshot']).toBe(1)
    expect(accept['dropped_no_agent_start']).toBe(2)
  })

  it('T14e：无 runId 的事件不参与任何计数（旧 runtime 兼容面）', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    acceptor.feed(piEvent('agent_end', { status: 'completed' }))
    const accept = outOfTurnMetrics.snapshot().accept
    expect(accept['dropped_no_agent_start']).toBeUndefined()
    expect(accept['snapshot']).toBeUndefined()
  })

  it('T17 ⭐：客户端重连重放 agent_end ⇒ 同一轮只计一次（去重）', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    // 已落库的 run：收束后 bucket 被删 ⇒ 再次收到 agent_end（重连续传重放）
    acceptor.feed(runEvent('agent_start', {}, 'run-replay'))
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-replay'))
    expect(outOfTurnMetrics.snapshot().accept['snapshot']).toBe(1)

    // 重放：同一 runId 的 agent_end 再来一次 ⇒ 不得被误计为「丢弃」
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-replay'))
    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBeUndefined()
    expect(outOfTurnMetrics.snapshot().accept['snapshot']).toBe(1)
  })

  it('T17b ⭐：已判定丢弃的 run 重放 ⇒ 不得重复计丢弃', () => {
    const acceptor = createOutOfTurnRunAcceptor()
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-dup'))
    acceptor.feed(runEvent('agent_end', { status: 'completed' }, 'run-dup'))
    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBe(1)
  })
})

describe('AgentService 接线（⭐ 证明埋点真接在各条分支上）', () => {
  const agentMessageCreate = vi.fn()
  const agentThreadFindFirst = vi.fn()
  const sessionFindUnique = vi.fn()
  let service: AgentService
  let pi: PiClientStub
  let streamCalls: Array<{
    onEvent: (e: PiRuntimeEvent) => void
    onOpen?: () => void
    onConnectError?: (e: { status?: number; message: string }) => void
  }>

  beforeEach(() => {
    vi.restoreAllMocks()
    outOfTurnMetrics.reset()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'

    agentMessageCreate.mockReset().mockResolvedValue({})
    agentThreadFindFirst.mockReset().mockResolvedValue({ id: 's1:t1', sessionId: 's1' })
    sessionFindUnique.mockReset().mockResolvedValue({ userId: 'u1' })

    service = new AgentService(
      {
        agentMessage: {
          create: agentMessageCreate,
          findFirst: vi.fn(),
          findMany: vi.fn(),
          aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }),
        },
        agentThread: { findFirst: agentThreadFindFirst, findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
        session: { findUnique: sessionFindUnique, update: vi.fn() },
        idempotencyRecord: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
        marginPolicy: { findFirst: vi.fn().mockResolvedValue(null) },
      } as never,
      { createFromAgent: vi.fn() } as never,
      { resolveForGeneration: vi.fn() } as never,
    )
    streamCalls = []
    pi = {
      ...({} as object),
      streamEvents: vi.fn(
        (
          _key: string,
          onEvent: (e: PiRuntimeEvent) => void,
          _onError?: unknown,
          opts?: {
            onOpen?: () => void
            onConnectError?: (e: { status?: number; message: string }) => void
          },
        ) => {
          streamCalls.push({
            onEvent,
            onOpen: opts?.onOpen,
            onConnectError: opts?.onConnectError,
          })
          return () => {}
        },
      ),
    } as unknown as PiClientStub
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
  })

  async function waitSubscribed(min = 1) {
    await vi.waitFor(() => expect(streamCalls.length).toBeGreaterThanOrEqual(min))
  }

  it('T16a ⭐：arm 成功 ⇒ arm.armed = 1（接线真实路径）', async () => {
    const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 2_000, armTtlMs: 60_000 })
    await waitSubscribed()
    streamCalls.at(-1)?.onOpen?.()
    await armed
    expect(outOfTurnMetrics.snapshot().arm['armed']).toBe(1)
  })

  it('T2 ⭐：arm 超时（未 open、无 404 证据）⇒ arm.timeout_subscribe_not_open = 1', async () => {
    await service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 60, armTtlMs: 60_000 })
    expect(outOfTurnMetrics.snapshot().arm['timeout_subscribe_not_open']).toBe(1)
    expect(outOfTurnMetrics.snapshot().arm['timeout_session_unavailable']).toBeUndefined()
    expect(outOfTurnMetrics.snapshot().arm['armed']).toBeUndefined()
  })

  it('B-3 ⭐：SSE 被 404 拒绝 ⇒ 归 timeout_session_unavailable（会话不可达=环境性）', async () => {
    // 生产根因：BYOK 会话离内存 ⇒ runtime ensureLoaded 身份预检 false ⇒ 恒 404。
    // 这类超时**与回合外简报丢失窗口无因果关系** ⇒ 必须与真异常分开计数。
    const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 60, armTtlMs: 60_000 })
    await waitSubscribed()
    streamCalls.at(-1)?.onConnectError?.({ status: 404, message: 'streamEvents: session not found' })
    await armed
    const snap = outOfTurnMetrics.snapshot()
    expect(snap.arm['timeout_session_unavailable']).toBe(1)
    expect(snap.arm['timeout_subscribe_not_open']).toBeUndefined()
    expect(snap.armTimeoutTotal).toBe(1)
  })

  it('B-3 ⭐：连接失败但无 404（非决定性证据）⇒ 归 timeout_subscribe_not_open（真异常）', async () => {
    const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 60, armTtlMs: 60_000 })
    await waitSubscribed()
    streamCalls.at(-1)?.onConnectError?.({ message: 'fetch failed' })
    await armed
    const snap = outOfTurnMetrics.snapshot()
    expect(snap.arm['timeout_subscribe_not_open']).toBe(1)
    expect(snap.arm['timeout_session_unavailable']).toBeUndefined()
  })

  it('B-3 ⭐：曾见 404 即判会话不可达（决定性证据优先于最后一次错误）', async () => {
    const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 60, armTtlMs: 60_000 })
    await waitSubscribed()
    streamCalls.at(-1)?.onConnectError?.({ status: 404, message: 'session not found' })
    streamCalls.at(-1)?.onConnectError?.({ message: 'fetch failed' })
    await armed
    const snap = outOfTurnMetrics.snapshot()
    expect(snap.arm['timeout_session_unavailable']).toBe(1)
    expect(snap.arm['timeout_subscribe_not_open']).toBeUndefined()
  })

  it('T5 ⭐：arm 跳过（thread 不存在）⇒ arm.skipped_no_thread = 1', async () => {
    agentThreadFindFirst.mockResolvedValue(null)
    await service.armOutOfTurnProjection('gone:t9', { openTimeoutMs: 60, armTtlMs: 60_000 })
    expect(outOfTurnMetrics.snapshot().arm['skipped_no_thread']).toBe(1)
  })

  it('T3 ⭐：arm 过期（TTL 回收）⇒ arm.expired = 1', async () => {
    vi.useFakeTimers()
    try {
      const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 60_000, armTtlMs: 100 })
      for (let i = 0; i < 50 && streamCalls.length === 0; i++) await vi.advanceTimersByTimeAsync(1)
      streamCalls.at(-1)?.onOpen?.()
      await vi.advanceTimersByTimeAsync(50)
      await armed
      expect(outOfTurnMetrics.snapshot().arm['armed']).toBe(1)

      await vi.advanceTimersByTimeAsync(150)
      expect(outOfTurnMetrics.snapshot().arm['expired']).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('T12 ⭐：arm 守卫早退（已武装）⇒ arm.skipped_already_armed = 1', async () => {
    const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 2_000, armTtlMs: 60_000 })
    await waitSubscribed()
    streamCalls.at(-1)?.onOpen?.()
    await armed
    await service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 2_000, armTtlMs: 60_000 })
    expect(outOfTurnMetrics.snapshot().arm['skipped_already_armed']).toBe(1)
    expect(outOfTurnMetrics.snapshot().arm['armed']).toBe(1)
  })

  it('T7 ⭐：project 未 armed 走兜底分支 ⇒ project.fallback_subscribe = 1', async () => {
    const p = service.projectOutOfTurnRuns('s1:t1', { tickMs: 5, quietMs: 20, capMs: 300 })
    await waitSubscribed()
    await p
    expect(outOfTurnMetrics.snapshot().project['fallback_subscribe']).toBe(1)
    expect(outOfTurnMetrics.snapshot().project['armed_consumed']).toBeUndefined()
  })

  it('T6 ⭐：project 消费 armed 上下文 ⇒ project.armed_consumed = 1', async () => {
    const armed = service.armOutOfTurnProjection('s1:t1', { openTimeoutMs: 2_000, armTtlMs: 60_000 })
    await waitSubscribed()
    streamCalls.at(-1)?.onOpen?.()
    await armed

    const projecting = service.projectOutOfTurnRuns('s1:t1', { tickMs: 5, quietMs: 20, capMs: 300 })
    await projecting
    expect(outOfTurnMetrics.snapshot().project['armed_consumed']).toBe(1)
    expect(outOfTurnMetrics.snapshot().project['fallback_subscribe']).toBeUndefined()
  })

  it('T8a ⭐：project 跳过（thread 不存在）⇒ project.skipped_no_thread = 1', async () => {
    agentThreadFindFirst.mockResolvedValue(null)
    await service.projectOutOfTurnRuns('gone:t9', { tickMs: 5, quietMs: 20, capMs: 300 })
    expect(outOfTurnMetrics.snapshot().project['skipped_no_thread']).toBe(1)
  })

  it('T13 ⭐：project 在飞早退 ⇒ project.skipped_in_flight = 1', async () => {
    const first = service.projectOutOfTurnRuns('s1:t1', { tickMs: 5, quietMs: 20, capMs: 300 })
    const second = service.projectOutOfTurnRuns('s1:t1', { tickMs: 5, quietMs: 20, capMs: 300 })
    await Promise.all([first, second])
    expect(outOfTurnMetrics.snapshot().project['skipped_in_flight']).toBe(1)
  })

  it('T16b ⭐⭐：project 兜底路径收到「无 agent_start 的简报轮」⇒ accept.dropped_no_agent_start = 1（端到端接线）', async () => {
    const p = service.projectOutOfTurnRuns('s1:t1', { tickMs: 5, quietMs: 20, capMs: 300 })
    await waitSubscribed()
    // 模拟「arm 失败 → 兜底挂订阅太晚 → 错过 agent_start」的简报轮
    const call = streamCalls.at(-1)
    call?.onEvent(runEvent('message_update', { event: { type: 'text_delta', delta: '简报正文' } }, 'run-late'))
    call?.onEvent(runEvent('agent_end', { status: 'completed' }, 'run-late'))
    await p

    expect(outOfTurnMetrics.snapshot().accept['dropped_no_agent_start']).toBe(1)
    // 该轮未落库（因果围栏：没见到 agent_start 不冒充全量）
    expect(
      agentMessageCreate.mock.calls.some(
        (c) => (c[0] as { data?: { runId?: string } })?.data?.runId === 'run-late',
      ),
    ).toBe(false)
  })
})
