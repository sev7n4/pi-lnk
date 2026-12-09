/**
 * 回合外投影（arm → notify → project）计数器（缺口 B B-1，规格
 * `docs/superpowers/specs/2026-12-08-gap-b-outofturn-observability-design.md`）。
 *
 * 为什么需要它：回合外简报轮（`armOutOfTurnProjection` 预挂订阅 →
 * `projectOutOfTurnRuns` 记账）的既有降级点**全部只有日志、零指标**，且
 * 「因果围栏丢弃整轮」**完全静默** ⇒ 线上无法回答「回合外简报到底丢没丢、
 * 丢了多少、丢在哪一步」。本模块补上这条信号（纯观测，零行为变更）。
 *
 * 范式：**照抄** `apps/server/src/studio/notify-metrics.ts`（class + 私有 Map +
 * 模块级单例 + `snapshot()` / `reset()`），不新建指标体系、不引入 prometheus
 * （既有决策见 `apps/server/src/pricing/pricing-metrics.ts`）。
 *
 * ⭐ 口径纪律（§2.5 勘误 ①）：
 * 「因未见 `agent_start` 而整轮被丢弃」的计数**必须挂在真实可达路径上**——
 * `agent.service.ts` 里 `!bucket.sawStart` 那处检查是**不可达死代码**
 * （`buckets.set` 全仓仅一处且 `sawStart` 恒为 `true`）⇒ 挂在那儿恒为 0
 * ⇒ 会得出「窗口从未发生」的**假阴性**。真实丢弃路径是「run 收束时未见过
 * `agent_start`」，本模块按**轮**计数（不是按事件数）。
 */

/** arm（阶段一：预挂订阅）结局。 */
export type OutOfTurnArmOutcome =
  /** 预挂成功（订阅已挂且 SSE 已 open）。 */
  | 'armed'
  /** 归属查询查不到 thread（或 thread 无 sessionId）。 */
  | 'skipped_no_thread'
  /**
   * ⭐ 等 SSE open 超时（默认 3s）且 runtime 以 **404** 拒绝订阅 ⇒ **会话不可达**
   * （真没了 / BYOK 身份预检 false——`ensureLoaded` 用平台默认身份预检，磁盘 133 个
   * 会话里 132 个是 BYOK ⇒ 离内存后必然 404）。
   *
   * 口径：**环境性**，与「回合外简报丢失窗口」无因果关系 ⇒ 不得用它判窗口①。
   */
  | 'timeout_session_unavailable'
  /**
   * ⭐ 等 SSE open 超时，但**没有** 404 证据（网络/负载/其他错误/流提前结束）
   * ⇒ **真异常信号**，是需要人看的。
   */
  | 'timeout_subscribe_not_open'
  /** armed 上下文被 TTL 回收（默认 10s，notify 一直没来）。 */
  | 'expired'
  /** 抛异常。 */
  | 'failed'
  /** 守卫早退：同 thread 已有投影在飞。 */
  | 'skipped_in_flight'
  /** 守卫早退：同 thread 已武装（同轮多条记录接连 notify）。 */
  | 'skipped_already_armed'

/** project（阶段二：记账）结局。 */
export type OutOfTurnProjectOutcome =
  /** 消费了 arm 预挂的 armed 上下文（agent_start 已在窗口内）。 */
  | 'armed_consumed'
  /** 未 armed ⇒ 现场挂订阅兜底（**风险路径**：live 语义可能错过 agent_start）。 */
  | 'fallback_subscribe'
  /** 归属查询查不到 thread。 */
  | 'skipped_no_thread'
  /** 抛异常。 */
  | 'failed'
  /** 守卫早退：同 thread 已有投影在飞。 */
  | 'skipped_in_flight'

/** acceptor（因果围栏）结局。 */
export type OutOfTurnAcceptOutcome =
  /** 产出快照（run 见过 agent_start ⇒ 可落库）。 */
  | 'snapshot'
  /** ⭐ 整轮被丢弃：run 收束但从未见过 agent_start（**核心可观测量**）。 */
  | 'dropped_no_agent_start'

export class OutOfTurnMetrics {
  private readonly arm = new Map<OutOfTurnArmOutcome, number>()
  private readonly project = new Map<OutOfTurnProjectOutcome, number>()
  private readonly accept = new Map<OutOfTurnAcceptOutcome, number>()

  incrArm(outcome: OutOfTurnArmOutcome, n = 1): void {
    if (n <= 0) return
    this.arm.set(outcome, (this.arm.get(outcome) ?? 0) + n)
  }

  incrProject(outcome: OutOfTurnProjectOutcome, n = 1): void {
    if (n <= 0) return
    this.project.set(outcome, (this.project.get(outcome) ?? 0) + n)
  }

  incrAccept(outcome: OutOfTurnAcceptOutcome, n = 1): void {
    if (n <= 0) return
    this.accept.set(outcome, (this.accept.get(outcome) ?? 0) + n)
  }

  snapshot(): {
    arm: Record<string, number>
    project: Record<string, number>
    accept: Record<string, number>
    /**
     * ⭐ 两个 timeout 子桶之和（**精确值**，不是上界）。
     *
     * 存在的理由：分桶前只有一个 `timeout` 桶，混合了「会话不可达（环境性）」与
     * 「订阅建不起来（真异常）」两种根因 ⇒ 既不能证明「发生过」，也不能证明
     * 「没发生过」（见缺口 B 规格 §2.5 勘误与 §19.6-2）。
     * 分桶后各自精确；本字段给出旧口径的**等价物**，便于跨期对比。
     */
    armTimeoutTotal: number
  } {
    const arm = Object.fromEntries(this.arm)
    return {
      arm,
      project: Object.fromEntries(this.project),
      accept: Object.fromEntries(this.accept),
      armTimeoutTotal:
        (this.arm.get('timeout_session_unavailable') ?? 0) +
        (this.arm.get('timeout_subscribe_not_open') ?? 0),
    }
  }

  reset(): void {
    this.arm.clear()
    this.project.clear()
    this.accept.clear()
  }
}

export const outOfTurnMetrics = new OutOfTurnMetrics()
