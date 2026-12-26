import { describe, expect, it } from 'vitest'
import { parseQuotaFailure } from './quotaFailure'

const PROD_QUOTA_WALL =
  'HTTP 429: {"error":{"message":"You have used up today\'s text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03Z"}}'

describe('parseQuotaFailure（L2-A：配额墙语义闭集，零错误原文回传）', () => {
  const now = Date.parse('2026-12-26T04:22:05.960Z')

  it('生产日配额墙原文 → daily + fail_fast + UTC 恢复时刻', () => {
    const got = parseQuotaFailure(PROD_QUOTA_WALL, now)
    expect(got).toEqual({
      quotaScope: 'daily',
      retryAfterAt: Date.parse('2026-12-26T04:27:03Z'),
      strategy: 'fail_fast',
    })
    expect(JSON.stringify(got)).not.toContain('You have used up')
    expect(JSON.stringify(got)).not.toContain('request id')
  })

  it('跨 UTC 日界的 Try again after 时刻顺延到次日', () => {
    const beforeMidnight = Date.parse('2026-12-26T23:58:00Z')
    const got = parseQuotaFailure('429 You have used up today\'s text quota. Try again after 00:05:00Z', beforeMidnight)
    expect(got?.retryAfterAt).toBe(Date.parse('2026-12-27T00:05:00Z'))
  })

  it('显式秒级 retry-after 的瞬时限速 → retry_after，不判日配额', () => {
    const got = parseQuotaFailure('HTTP 429 Too Many Requests, retry-after: 12', now)
    expect(got).toEqual({
      quotaScope: 'unknown',
      retryAfterAt: now + 12_000,
      strategy: 'retry_after',
    })
  })

  it('无配额语义的裸 429 → null（交回上游既有重试策略）', () => {
    expect(parseQuotaFailure('HTTP 429 Too Many Requests', now)).toBeNull()
    expect(parseQuotaFailure('', now)).toBeNull()
  })

  it('日配额无恢复时刻 → daily + fail_fast + null 时刻', () => {
    const got = parseQuotaFailure('HTTP 429: used up today\'s text quota', now)
    expect(got).toEqual({ quotaScope: 'daily', retryAfterAt: null, strategy: 'fail_fast' })
  })
})
