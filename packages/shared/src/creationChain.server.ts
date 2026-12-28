/** 服务端专用：chainPlanDigest 依赖 node:crypto，不得进 barrel（web-safe 契约见
 * ./canvas/lineage.ts 注释）。经 `@lnkpi/shared/creationChain.server` subpath 引入。 */
import { createHash } from 'node:crypto'
import type { ChainPlan } from './creationChain'

export function chainPlanDigest(plan: ChainPlan): string {
	const normalized = JSON.stringify({ format: plan.format, stages: plan.stages, gates: plan.gates })
	return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
}
