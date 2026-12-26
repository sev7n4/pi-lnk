/**
 * L2 配额墙语义解析（纯函数、零 IO、零错误原文回传）。
 *
 * 与 providerError.ts 的分工：providerError 只给闭集错误类型（rate_limit 等），
 * 本模块只回答「这是不是配额墙、什么时候恢复、该不该继续退避重试」。
 * 生产原文形态（2026-12-26 实证）：
 *   "You have used up today's text quota and are now limited to 1 request every 5 minutes.
 *    Try again after 04:27:03Z"
 * 上游 `isRetryableAssistantError` 的 NON_RETRYABLE 闭集未收录该措辞 ⇒ 3 次无效退避；
 * 解析结果驱动 fail-fast 文案、冷却表（L3）与换模型推荐（L2）。
 */
export type QuotaScope = 'daily' | 'minute' | 'unknown'
export type QuotaStrategy = 'fail_fast' | 'retry_after'

export interface QuotaFailure {
  quotaScope: QuotaScope
  /** epoch ms；仅解析出明确恢复时刻时给出，否则 null。 */
  retryAfterAt: number | null
  strategy: QuotaStrategy
}

const QUOTA_WALL_HINT = /\b429\b|rate.?limit|too many requests|text quota|daily quota|quota/i
const DAILY_QUOTA = /used up today'?s .*quota|daily text quota|today'?s .*quota|daily quota/i
const MINUTE_THROTTLE = /1 request every\s+\d+\s*(second|minute|hour)s?/i
const TRY_AGAIN_UTC = /try again after\s+(\d{1,2}):(\d{2}):(\d{2})\s*Z?/i
const RETRY_AFTER_DELTA = /retry[- ]after:?\s*(\d+)\s*(ms|s|sec|seconds?|m|min|minutes?)?/i

function parseUtcTimeOfDay(nowMs: number, hh: number, mm: number, ss: number): number {
  const d = new Date(nowMs)
  const candidate = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm, ss)
  // 跨 UTC 日界（例如 23:58 提示 00:05 恢复）顺延一天
  return candidate <= nowMs ? candidate + 86_400_000 : candidate
}

function parseRetryAfterAt(text: string, nowMs: number): number | null {
  const utc = TRY_AGAIN_UTC.exec(text)
  if (utc) {
    const hh = Number(utc[1])
    const mm = Number(utc[2])
    const ss = Number(utc[3])
    if (hh <= 23 && mm <= 59 && ss <= 59) return parseUtcTimeOfDay(nowMs, hh, mm, ss)
  }
  const delta = RETRY_AFTER_DELTA.exec(text)
  if (delta) {
    const n = Number(delta[1])
    if (!Number.isFinite(n) || n <= 0) return null
    const unit = (delta[2] ?? 's').toLowerCase()
    const factor = unit === 'ms' ? 1 : unit === 'm' || unit.startsWith('min') ? 60_000 : 1_000
    return nowMs + n * factor
  }
  return null
}

/** 非配额限流/无结构化恢复时刻 ⇒ null（交回上游既有重试策略，不制造假语义）。 */
export function parseQuotaFailure(text: string, nowMs: number = Date.now()): QuotaFailure | null {
  if (!text || !QUOTA_WALL_HINT.test(text)) return null
  const retryAfterAt = parseRetryAfterAt(text, nowMs)
  if (DAILY_QUOTA.test(text)) {
    return { quotaScope: 'daily', retryAfterAt, strategy: 'fail_fast' }
  }
  if (MINUTE_THROTTLE.test(text)) {
    return { quotaScope: 'minute', retryAfterAt, strategy: 'fail_fast' }
  }
  if (retryAfterAt !== null) {
    return { quotaScope: 'unknown', retryAfterAt, strategy: 'retry_after' }
  }
  return null
}
