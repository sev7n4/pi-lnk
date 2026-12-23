/**
 * D2：承诺变更对账收据的服务端桥接判据（spec §4.1）。
 *
 * ⭐ 判据打在真实行为出口：
 *   ① 无承诺会话 ⇒ finalizeTurn 零对账事件（零噪音，变异 M1 必红）；
 *   ② 有承诺会话 ⇒ finalizeTurn 按实际落库动作 emit plan_reconciliation；
 *   ③ runEventStream 双键订阅 ⇒ 无 agent 回合也能把收据推成 SSE 帧（G-4 同纪律）。
 */
import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'
import { SessionEventBus } from '../points/session-event-bus.service'

function buildPrisma() {
  return {
    agentMessage: {
      aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }),
      upsert: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    agentThread: { update: vi.fn(), upsert: vi.fn(), findUnique: vi.fn() },
    session: { findUnique: vi.fn(), update: vi.fn() },
    userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
  } as never
}

function busArgs(bus: SessionEventBus | undefined) {
  return [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, bus] as const
}

function buildService(bus: SessionEventBus) {
  const service = new AgentService(
    buildPrisma(),
    { createFromAgent: vi.fn() } as never,
    { resolveForGeneration: vi.fn() } as never,
    ...busArgs(bus),
  )
  vi.spyOn(service as never, 'createPiRuntimeClient' as never).mockReturnValue({
    streamEvents: vi.fn(() => () => {}),
  } as never)
  return service
}

describe('D2 · plan_reconciliation 服务端桥接', () => {
  let bus: SessionEventBus
  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:30100'
    bus = new SessionEventBus()
  })

  it('无承诺会话 finalizeTurn ⇒ 零对账事件（零噪音判据）', async () => {
    const service = buildService(bus)
    const emit = vi.spyOn(bus, 'emitPlanReconciliation')
    await (service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }).finalizeTurn(
      'canvas-1', 't1', undefined, '', [], { rewriteCanvasData: false, sawTerminalEvent: true },
    )
    expect(emit).not.toHaveBeenCalled()
  })

  it('有承诺 + 实际落库动作一致 ⇒ emit matched 收据', async () => {
    const service = buildService(bus)
    const emit = vi.spyOn(bus, 'emitPlanReconciliation')
    ;(service as unknown as { planCommitments: { accept: (x: unknown) => unknown } }).planCommitments.accept({
      sessionId: 't1',
      callId: 'call-1',
      rawChanges: [{ type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } }],
      existingNodeIds: new Set(['n1']),
      existingEdgeIds: new Set(),
    })
    await (service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }).finalizeTurn(
      'canvas-1', 't1', undefined, '',
      [{ type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } }],
      { rewriteCanvasData: false, sawTerminalEvent: true },
    )
    expect(emit).toHaveBeenCalledTimes(1)
    const ev = emit.mock.calls[0]![0] as { sessionId?: string; result: { status: string; matched: number } }
    expect(ev.sessionId).toBe('t1')
    expect(ev.result.status).toBe('matched')
    expect(ev.result.matched).toBe(1)
  })

  it('有承诺 + 实际零落库 ⇒ emit promised_only 偏差（不漏报「承诺了没做」）', async () => {
    const service = buildService(bus)
    const emit = vi.spyOn(bus, 'emitPlanReconciliation')
    ;(service as unknown as { planCommitments: { accept: (x: unknown) => unknown } }).planCommitments.accept({
      sessionId: 't1',
      callId: 'call-1',
      rawChanges: [{ type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } }],
      existingNodeIds: new Set(['n1']),
      existingEdgeIds: new Set(),
    })
    await (service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }).finalizeTurn(
      'canvas-1', 't1', undefined, '', [], { rewriteCanvasData: false, sawTerminalEvent: true },
    )
    expect(emit).toHaveBeenCalledTimes(1)
    const ev = emit.mock.calls[0]![0] as { result: { status: string; deviations: Array<{ kind: string }> } }
    expect(ev.result.status).toBe('deviated')
    expect(ev.result.deviations[0]!.kind).toBe('promised_only')
  })

  it('runEventStream 双键订阅：无 agent 回合也能把收据推成 SSE 帧', async () => {
    const service = buildService(bus)
    const iter = service.runEventStream('t1')
    const pending = iter.next()
    await new Promise((r) => setTimeout(r, 10))
    bus.emitPlanReconciliation({
      sessionId: 't1',
      digest: 'abc123',
      result: { status: 'matched', promised: 1, landed: 1, matched: 1, deviations: [] },
    })
    const frame = await Promise.race([
      pending,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no frame in 1s')), 1000)),
    ])
    expect(frame.done).toBe(false)
    const ev = frame.value as { type: string; data: { digest: string; result: { status: string } } }
    expect(ev.type).toBe('plan_reconciliation')
    expect(ev.data.digest).toBe('abc123')
    expect(ev.data.result.status).toBe('matched')
    await iter.return?.(undefined)
  })
})
