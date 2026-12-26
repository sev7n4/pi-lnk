/**
 * L1-A（2026-12-26）：失败轮结构化 error 事件必须落 AgentEvent 账本。
 * 起因：生产会话 cmy3wx3ok03qxrm01rpz4azbc 429 失败后，AgentEvent 近 24h 0 条 error，
 * 刷新/重连后失败现场归零，只剩「✓ 用时 9s · 预计消耗 ≈3 积分」的伪完成态。
 *
 * 判据 A-1/A-2/A-3 对应 spec
 * docs/superpowers/specs/2026-12-26-turn-error-fidelity-and-retry-visibility-design.md §4.2。
 * 契约：pushTraceEvent('error', errorData) 与 yield {type:'error', data:errorData} 复用同对象单源，
 * 带 gSeq 走账本、不进 executionEvents 保留集，靠读时 enrichment 投影复原。
 */
import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'
import { stubPiClient } from './agent.test-utils'
import type { PiRuntimeEvent } from './pi-runtime/pi-events'

const agentMessageCreate = vi.fn()
const agentMessageFindMany = vi.fn()
const agentThreadFindUnique = vi.fn()
const agentThreadUpsert = vi.fn()
const agentThreadUpdate = vi.fn()
const sessionFindUnique = vi.fn()
const sessionUpdate = vi.fn()
const idempotencyRecordCreate = vi.fn()
const idempotencyRecordFindUnique = vi.fn()
const idempotencyRecordUpdateMany = vi.fn()
const idempotencyRecordDeleteMany = vi.fn()
const idempotencyRecordFindMany = vi.fn()
const agentEventUpsert = vi.fn()
const agentEventFindMany = vi.fn()
const agentEventAggregate = vi.fn()
const providerChannelFindUnique = vi.fn()
const queryRawUnsafe = vi.fn()
const userAiPreferencesFindUnique = vi.fn()
const providerResolverResolve = vi.fn()

function buildService(): AgentService {
  return new AgentService(
    {
      agentMessage: {
        create: agentMessageCreate,
        findMany: agentMessageFindMany,
        aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }),
      },
      agentThread: {
        findUnique: agentThreadFindUnique,
        upsert: agentThreadUpsert,
        update: agentThreadUpdate,
      },
      session: { findUnique: sessionFindUnique, update: sessionUpdate },
      idempotencyRecord: {
        create: idempotencyRecordCreate,
        findUnique: idempotencyRecordFindUnique,
        updateMany: idempotencyRecordUpdateMany,
        deleteMany: idempotencyRecordDeleteMany,
        findMany: idempotencyRecordFindMany,
      },
      agentEvent: {
        upsert: agentEventUpsert,
        findMany: agentEventFindMany,
        aggregate: agentEventAggregate,
      },
      userAiPreferences: { findUnique: userAiPreferencesFindUnique },
      providerChannel: { findUnique: providerChannelFindUnique },
      $queryRawUnsafe: queryRawUnsafe,
    } as never,
    { createFromAgent: vi.fn() } as never,
    { resolveForGeneration: providerResolverResolve } as never,
  )
}

async function drain(stream: AsyncGenerator<unknown>): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = []
  for await (const e of stream) out.push(e as Record<string, unknown>)
  return out
}

// 生产原文形态（含 HTTP 429 前缀，命中 shared/providerError.ts rate_limit 正则）
const RATE_LIMIT_RAW =
  'HTTP 429: {"error":{"message":"You have used up today\'s text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03"}}'

describe('L1-A 失败轮 error 落库（真路径：classifyPiRunError → pushTraceEvent → AgentEvent）', () => {
  let service: AgentService

  beforeEach(() => {
    vi.restoreAllMocks()
    process.env.PI_RUNTIME_MODE = 'active'
    process.env.PI_RUNTIME_URL = 'http://127.0.0.1:8100'
    delete process.env.PI_LLM_PLATFORM_PASSTHROUGH
    agentMessageCreate.mockResolvedValue({})
    agentMessageFindMany.mockResolvedValue([])
    agentThreadFindUnique.mockResolvedValue(null)
    agentThreadUpsert.mockResolvedValue({})
    agentThreadUpdate.mockResolvedValue({})
    sessionFindUnique.mockResolvedValue({ id: 's1', canvasData: null })
    sessionUpdate.mockResolvedValue({})
    idempotencyRecordCreate.mockResolvedValue({})
    idempotencyRecordFindUnique.mockResolvedValue(null)
    idempotencyRecordUpdateMany.mockResolvedValue({ count: 1 })
    idempotencyRecordDeleteMany.mockResolvedValue({ count: 0 })
    idempotencyRecordFindMany.mockResolvedValue([])
    agentEventUpsert.mockResolvedValue({})
    agentEventFindMany.mockResolvedValue([])
    agentEventAggregate.mockResolvedValue({ _max: { gSeq: null } })
    providerChannelFindUnique.mockResolvedValue(null)
    queryRawUnsafe.mockResolvedValue([])
    userAiPreferencesFindUnique.mockResolvedValue(null)
    providerResolverResolve.mockRejectedValue(new Error('channel not found'))
    service = buildService()
  })

  it('A-1: 429 失败轮 ⇒ 账本恰 1 条 type=error，data 与 SSE error 帧逐字段相等', async () => {
    const pi = stubPiClient([
      {
        type: 'agent_end',
        seq: 41,
        runId: 'run-err',
        ts: 1_700_000_000_000,
        data: { status: 'failed', error: RATE_LIMIT_RAW },
      } as PiRuntimeEvent,
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const events = await drain(service.streamConversation('s1', '帮我创作短剧', 'u1'))

    const sseError = events.find((e) => e.type === 'error')
    expect(sseError, '失败轮必须下发结构化 error 帧').toBeDefined()
    const errorRows = agentEventUpsert.mock.calls
      .map((c) => (c[0] as { create: { type: string; data: string; gSeq: number; sSeq: number; runId: string } }).create)
      .filter((c) => c.type === 'error')
    expect(errorRows, '账本必须恰有 1 条 error 行').toHaveLength(1)
    expect(JSON.parse(errorRows[0]!.data)).toEqual(sseError!.data)
    expect((sseError!.data as { error_type?: string }).error_type).toBe('rate_limit')
    expect(errorRows[0]!.gSeq).toBe(41)
    expect(errorRows[0]!.runId).toBe('run-err')
    // 合成事件 gSeq 必须仍带 pi 事件全局序号（不因读 currentPiEvent 时机丢 gSeq）
    expect(typeof errorRows[0]!.sSeq).toBe('number')
  })

  it('A-2: 成功轮不产生 error 账本行，done 帧照常产出', async () => {
    const pi = stubPiClient([
      {
        type: 'agent_end',
        seq: 51,
        runId: 'run-ok',
        ts: 1_700_000_000_000,
        data: { status: 'completed' },
      } as PiRuntimeEvent,
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const events = await drain(service.streamConversation('s1', '你好', 'u1'))

    expect(events.some((e) => e.type === 'done')).toBe(true)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    const types = agentEventUpsert.mock.calls.map(
      (c) => (c[0] as { create: { type: string } }).create.type,
    )
    expect(types).not.toContain('error')
  })

  it('A-3: 失败轮账本行经 eventsShrunk 读时投影 ⇒ executionEvents 含 error 且 turn_settled 仍在', async () => {
    const pi = stubPiClient([
      {
        type: 'agent_end',
        seq: 61,
        runId: 'run-err-2',
        ts: 1_700_000_000_000,
        data: { status: 'failed', error: RATE_LIMIT_RAW },
      } as PiRuntimeEvent,
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    await drain(service.streamConversation('s1', '再试一次', 'u1'))

    // 用 A-1 真实写出的账本行驱动读侧（不手写替身账本，避免重算生产逻辑）
    const ledgerRows = agentEventUpsert.mock.calls.map((c) => {
      const create = (c[0] as { create: Record<string, unknown> }).create
      return {
        runId: create.runId,
        gSeq: create.gSeq,
        sSeq: create.sSeq,
        type: create.type,
        data: create.data,
        ts: create.ts,
        messageIndex: 0,
      }
    })
    expect(ledgerRows.some((r) => r.type === 'error')).toBe(true)
    agentEventFindMany.mockResolvedValue(ledgerRows)
    agentMessageFindMany.mockResolvedValue([
      {
        id: 'm-err',
        role: 'assistant',
        runId: 'run-err-2',
        metadata: JSON.stringify({
          eventsShrunk: true,
          executionEvents: [{ type: 'turn_settled', data: { released: true }, seq: 9, gSeq: 62, ts: 1 }],
        }),
        createdAt: new Date(2),
      },
    ])

    const r = await service.getMessages('s1', 't1')
    const assistant = r.page.find((m) => m.role === 'assistant')!
    const meta = JSON.parse(assistant.metadata as string) as {
      executionEvents: Array<{ type: string; data: Record<string, unknown> }>
    }
    const err = meta.executionEvents.find((e) => e.type === 'error')
    expect(err, '投影后 executionEvents 必须含 error 帧').toBeDefined()
    expect(err!.data.error_type).toBe('rate_limit')
    expect(meta.executionEvents.some((e) => e.type === 'turn_settled')).toBe(true)
  })

  it('L2-C: 配额墙 error 帧与账本同对象带 quota_scope/retry_after_at/strategy 与 alternatives', async () => {
    process.env.PI_LLM_PLATFORM_PASSTHROUGH = 'on'
    userAiPreferencesFindUnique.mockResolvedValue({ defaultTextModel: 'platform::agnes-2.5-flash' })
    providerResolverResolve.mockResolvedValue({
      modelName: 'agnes-2.5-flash',
      credentials: { apiKey: 'k', baseUrl: 'https://api.example/v1' },
      source: 'platform',
    })
    providerChannelFindUnique.mockResolvedValue({
      models: JSON.stringify([
        { name: 'agnes-2.5-flash', capability: 'text' },
        { name: 'agnes-3.0-flash', capability: 'text' },
      ]),
    })
    const pi = stubPiClient([
      {
        type: 'agent_end',
        seq: 71,
        runId: 'run-quota',
        ts: 1_700_000_000_000,
        data: { status: 'failed', error: RATE_LIMIT_RAW },
      } as PiRuntimeEvent,
    ])
    vi.spyOn(service, 'createPiRuntimeClient').mockReturnValue(pi)
    const events = await drain(service.streamConversation('s1', '配额墙', 'u1'))
    const data = events.find((e) => e.type === 'error')!.data as Record<string, unknown>
    expect(data.quota_scope).toBe('daily')
    expect(data.strategy).toBe('fail_fast')
    expect(typeof data.retry_after_at).toBe('number')
    expect(data.alternatives).toEqual([
      { modelKey: 'platform::agnes-3.0-flash', displayName: 'agnes-3.0-flash', reason: expect.any(String) },
    ])
    const errorRows = agentEventUpsert.mock.calls
      .map((c) => (c[0] as { create: { type: string; data: string } }).create)
      .filter((c) => c.type === 'error')
    expect(errorRows).toHaveLength(1)
    expect(JSON.parse(errorRows[0]!.data)).toEqual(data)
  })
})
