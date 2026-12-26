/**
 * L3-B（2026-12-26）：配额冷却事实必须在真实 resolvePiSessionLlm 路径上生效。
 *
 * 判据：请求模型在冷却期内且有同渠道非冷却候选 ⇒ 切备选并留痕；
 * 无备选 / 未冷却 ⇒ 保持原模型。直接调用 AgentService.prototype 上的生产方法，
 * ⛔ 不在测试里重写路由逻辑（防「替身里重写生产逻辑 ⇒ 判据假绿」）。
 */
import 'reflect-metadata'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'
import { QuotaCooldownStore } from './quota-cooldown'
import { parseQuotaFailure } from '@lnkpi/shared'

const PROD_QUOTA_WALL =
  'HTTP 429: {"error":{"message":"You have used up today\'s text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03Z"}}'

const platformModels = [
  { name: 'agnes-2.5-flash', capability: 'text' },
  { name: 'agnes-3.0-flash', capability: 'text' },
]

function makeHarness(models = platformModels): {
  svc: AgentService
  resolveForGeneration: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
  cooldown: QuotaCooldownStore
} {
  const cooldown = new QuotaCooldownStore()
  const warn = vi.fn()
  const resolveForGeneration = vi.fn(async (_userId: string, providerRef: string) => ({
    modelName: providerRef.split('::')[1] ?? providerRef,
    credentials: { apiKey: 'k', baseUrl: 'http://localhost' },
    source: 'platform',
    channelModelsJson: '[]',
  }))
  const svc = Object.create(AgentService.prototype) as AgentService
  Object.assign(svc, {
    quotaCooldown: cooldown,
    piLogger: { warn },
    providerResolver: { resolveForGeneration },
    prisma: {
      providerChannel: {
        findUnique: vi.fn(async () => ({ models: JSON.stringify(models) })),
      },
      $queryRawUnsafe: vi.fn(async () => []),
      userAiPreferences: { findUnique: vi.fn(async () => ({ defaultTextModel: null })) },
    },
  })
  return { svc, resolveForGeneration, warn, cooldown }
}

function recordCurrentQuota(cooldown: QuotaCooldownStore, modelKey: string): number {
  const now = Date.now()
  const quota = parseQuotaFailure(PROD_QUOTA_WALL, now)
  expect(quota).not.toBeNull()
  expect(cooldown.recordFailure(modelKey, quota!, now)).toBe(true)
  return quota!.retryAfterAt!
}

describe('L3-B 配额冷却软路由接线（resolvePiSessionLlm）', () => {
  beforeEach(() => {
    process.env.PI_LLM_PASSTHROUGH = 'on'
    process.env.PI_LLM_PLATFORM_PASSTHROUGH = 'on'
  })

  it('⭐ error 事实登记冷却后，请求前软路由切到同渠道非冷却备选并留痕', async () => {
    const { svc, resolveForGeneration, warn, cooldown } = makeHarness()
    recordCurrentQuota(cooldown, 'platform::agnes-2.5-flash')

    const got = await svc.resolvePiSessionLlm('u1', 'platform::agnes-2.5-flash')
    expect(got?.providerRef).toBe('platform::agnes-3.0-flash')
    expect(resolveForGeneration.mock.calls[0]?.[1]).toBe('platform::agnes-3.0-flash')
    expect(warn.mock.calls.some((c) => String(c[0]).includes('pi quota soft route'))).toBe(true)
  })

  it('⭐ 冷却命中但无同渠道备选 ⇒ 保持原模型（不臆造候选）', async () => {
    const { svc, resolveForGeneration, cooldown } = makeHarness([
      { name: 'agnes-2.5-flash', capability: 'text' },
    ])
    recordCurrentQuota(cooldown, 'platform::agnes-2.5-flash')

    const got = await svc.resolvePiSessionLlm('u1', 'platform::agnes-2.5-flash')
    expect(got?.providerRef).toBe('platform::agnes-2.5-flash')
    expect(resolveForGeneration.mock.calls[0]?.[1]).toBe('platform::agnes-2.5-flash')
  })

  it('⭐ 冷却已到期 ⇒ 请求模型原样（零路由偏差）', async () => {
    const { svc, resolveForGeneration, cooldown } = makeHarness()
    const until = recordCurrentQuota(cooldown, 'platform::agnes-2.5-flash')
    vi.spyOn(Date, 'now').mockReturnValue(until + 1)
    try {
      const got = await svc.resolvePiSessionLlm('u1', 'platform::agnes-2.5-flash')
      expect(got?.providerRef).toBe('platform::agnes-2.5-flash')
      expect(resolveForGeneration.mock.calls[0]?.[1]).toBe('platform::agnes-2.5-flash')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('⭐ 备选也在冷却中 ⇒ 不切给它（连冷却都遵守同一份事实）', async () => {
    const { svc, resolveForGeneration, cooldown } = makeHarness()
    recordCurrentQuota(cooldown, 'platform::agnes-2.5-flash')
    recordCurrentQuota(cooldown, 'platform::agnes-3.0-flash')

    const got = await svc.resolvePiSessionLlm('u1', 'platform::agnes-2.5-flash')
    expect(got?.providerRef).toBe('platform::agnes-2.5-flash')
    expect(resolveForGeneration.mock.calls[0]?.[1]).toBe('platform::agnes-2.5-flash')
  })

  it('⭐ L3-C 接线：本轮 error 事实驱动定时续跑，用户先手消息撤销定时', () => {
    const src = readFileSync(resolve(__dirname, 'agent.service.ts'), 'utf-8')
    expect(src).toContain('quota: quotaRetryFromExecutionEvents(turnFactEvents) ?? undefined')
    expect(src).toContain('this.turnAutoResume?.cancelScheduled(sessionKey)')
  })
})
