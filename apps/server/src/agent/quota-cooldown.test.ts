import { describe, expect, it } from 'vitest'
import { QuotaCooldownStore } from './quota-cooldown'

describe('QuotaCooldownStore（L3-B：配额墙冷却事实）', () => {
  const now = 1_700_000_000_000

  it('fail_fast + retryAfterAt 登记冷却，到期自动失效', () => {
    const s = new QuotaCooldownStore()
    expect(s.recordFailure('platform::agnes-2.5-flash', {
      quotaScope: 'daily',
      retryAfterAt: now + 300_000,
      strategy: 'fail_fast',
    }, now)).toBe(true)
    expect(s.isCooling('platform::agnes-2.5-flash', now)).toBe(true)
    expect(s.cooldownUntilOf('platform::agnes-2.5-flash', now)).toBe(now + 300_000)
    expect(s.isCooling('platform::agnes-2.5-flash', now + 300_000)).toBe(false)
  })

  it('瞬时限速 / 无时刻 / 已过期不登记冷却', () => {
    const s = new QuotaCooldownStore()
    expect(s.recordFailure('m', { quotaScope: 'unknown', retryAfterAt: now + 1000, strategy: 'retry_after' }, now)).toBe(false)
    expect(s.recordFailure('m', { quotaScope: 'daily', retryAfterAt: null, strategy: 'fail_fast' }, now)).toBe(false)
    expect(s.recordFailure('m', { quotaScope: 'daily', retryAfterAt: now - 1, strategy: 'fail_fast' }, now)).toBe(false)
    expect(s.isCooling('m', now)).toBe(false)
  })

  it('重复失败取 max，不缩短已有冷却；clear 可清空', () => {
    const s = new QuotaCooldownStore()
    s.recordFailure('m', { quotaScope: 'daily', retryAfterAt: now + 600_000, strategy: 'fail_fast' }, now)
    s.recordFailure('m', { quotaScope: 'daily', retryAfterAt: now + 60_000, strategy: 'fail_fast' }, now)
    expect(s.cooldownUntilOf('m', now)).toBe(now + 600_000)
    s.clear('m')
    expect(s.isCooling('m', now)).toBe(false)
  })
})
