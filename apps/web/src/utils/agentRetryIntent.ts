/**
 * 对话「重试生成」按钮的**行为判据**（缺陷单 2026-12-12 · D2）。
 *
 * ## 缺陷背景（生产真机复现）
 *
 * 对话时间线的「重试生成」按钮只在**失败态**出现（`AgentTurnTimeline.vue` 的
 * `v-if="part.status === 'failed'"`），但它的事件链终点
 * `CanvasPage.handleAgentGenerateNode` 只处理 `pending_confirm` 一个分支：
 *
 * ```ts
 * if (data.status === NODE_PENDING_CONFIRM_STATUS) { ...; return }
 * // ❗ 失败态 status='failed'/'error' ⇒ 两个分支都不命中 ⇒ 函数到此结束，什么都没做
 * ```
 *
 * ⇒ 按钮在它**唯一该出现的场景**里必然落进无分支的静默返回 ⇒ 100% 无效，
 * 且无任何提示（生产取证：连点 3 次，无 agent 回合、无新 GenerationRecord、无上游尝试）。
 *
 * ## 为什么抽成纯函数
 *
 * `CanvasPage.vue` 有 6900 行，无法对其内联逻辑写行为级测试；
 * 既有 `CanvasPage.decisionSurface.test.ts` 只断言**源码字符串存在性**
 * （「页面里必须含 `handleAgentGenerateNode`」）⇒ 从不断言它对失败节点有行为
 * ⇒ 典型假绿（对照既有教训「import≠调用」）。
 *
 * ⇒ 判据抽到这里（纯函数，可完整单测 + 变异自检），页面只做**接线**。
 */

/** 失败终态判据（复用既有实现，不重复造轮子）。 */
import { isFailureTerminalStatus } from '@/utils/incompleteNode'

/** 节点 data 的最小形状（只读 status 与 prompt）。 */
export interface RetryIntentNodeData {
  status?: unknown
  prompt?: unknown
}

/**
 * 「重试生成」点击后应当采取的动作。
 *
 * - `retry`：**走既有重试通路**（`CanvasPage.retryNodeGeneration`）——
 *   与瓦片重试 / 检查器重试 / 历史面板重试**同一条**，⛔ 不新建重试通路；
 * - `none`：不采取动作（已生成态 / 非失败态 / 缺 prompt）。
 */
export type RetryIntent = 'retry' | 'none'

/**
 * 失败态节点点「重试生成」是否应当**真的发起一次重试**。
 *
 * ⭐ 判据只有一条：**节点处于失败终态**（`failed` / `error` / `fallback_pending`，
 * 口径复用 `isFailureTerminalStatus`）。
 *
 * ⚠️ 为什么**不**在这里判 prompt：
 * `retryNodeGeneration` 自带该守卫（无 prompt ⇒ 就地提示「请先填写提示词」并终止），
 * 那是**既有通路**的既有行为，本判据不重复它、也不放宽它。
 */
export function resolveRetryIntent(nodeData: RetryIntentNodeData | null | undefined): RetryIntent {
  if (!nodeData) return 'none'
  if (!isFailureTerminalStatus(nodeData.status)) return 'none'
  return 'retry'
}

/**
 * 对话时间线「重试生成」按钮**是否应展示**。
 *
 * ⭐ 口径与按钮渲染处（`AgentTurnTimeline.vue`）一致：仅失败态出现。
 * 抽出来是为了让「渲染条件」与「点击后行为」共用同一判据，
 * 避免出现「按钮出现了但点了没反应」这类**只有一半**的实现。
 */
export function shouldShowRetryButton(partStatus: unknown): boolean {
  return String(partStatus ?? '') === 'failed'
}
