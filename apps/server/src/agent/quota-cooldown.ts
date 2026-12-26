/**
 * L3-B：配额墙冷却表（进程内，零 IO、零持久化）。
 *
 * 由 L2 的 `QuotaFailure` 闭集事实驱动：仅 `strategy==='fail_fast'` 且有明确
 * `retryAfterAt > now` 的配额墙才登记冷却；同模型重复失败取 max（不缩短已有冷却）。
 * 进程重启清零 = 可接受降级（L0 扩池后首次请求已有备选）。
 */
import type { QuotaFailure } from '@lnkpi/shared'

export class QuotaCooldownStore {
  private readonly until = new Map<string, number>()

  recordFailure(modelKey: string, quota: QuotaFailure | undefined, nowMs: number = Date.now()): boolean {
    const key = modelKey?.trim()
    if (!key || !quota || quota.strategy !== 'fail_fast') return false
    const at = quota.retryAfterAt
    if (at === null || !Number.isFinite(at) || at <= nowMs) return false
    const prev = this.until.get(key) ?? 0
    if (at > prev) this.until.set(key, at)
    return true
  }

  cooldownUntilOf(modelKey: string, nowMs: number = Date.now()): number | undefined {
    const key = modelKey?.trim()
    if (!key) return undefined
    const at = this.until.get(key)
    if (at === undefined) return undefined
    if (at <= nowMs) {
      this.until.delete(key)
      return undefined
    }
    return at
  }

  isCooling(modelKey: string, nowMs: number = Date.now()): boolean {
    return this.cooldownUntilOf(modelKey, nowMs) !== undefined
  }

  clear(modelKey: string): void {
    this.until.delete(modelKey?.trim() ?? '')
  }
}
