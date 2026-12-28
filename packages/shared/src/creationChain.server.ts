/** 服务端专用：chainPlanDigest 依赖 node:crypto，不得进 barrel（web-safe 契约见
 * ./canvas/lineage.ts 注释）。经 `@lnkpi/shared/creationChain.server` subpath 引入。 */
import { createHash } from 'node:crypto'
import type { ChainPlan } from './creationChain'

/** 计划摘要：归一化必须**显式包含 `length`**（篇幅参数）⇒ 链内改篇幅参数 ⇒ 摘要变化（AC-2a）。
 *  ⚠️ 键顺序固定（字面量顺序）⇒ 同计划恒同摘要。
 *  ⚠️ `length` 在 `ChainPlan` 上**类型已可选**（既有链落库 `planJson` 无 `length` ⇒ 类型面诚实）。
 *  ⇒ `JSON.stringify` 会**省略 undefined 值** ⇒ 既有链的归一化串与旧版（`{format, stages, gates}`）
 *  **逐字节一致** ⇒ 既有链摘要仍自洽，不会因本次改动被判 `plan_digest_mismatch`（spec D2 兼容性）。
 *  ⛔ 归一化**不得**改写成「回落后的 length」：那会改掉既有链摘要 ⇒ 既有链全部变 `needs_repair`
 *  （回落只允许发生在**读取侧** `resolveChainLength`，绝不落进摘要）。 */
export function chainPlanDigest(plan: ChainPlan): string {
	const normalized = JSON.stringify({
		format: plan.format,
		stages: plan.stages,
		gates: plan.gates,
		length: plan.length,
	})
	return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
}
