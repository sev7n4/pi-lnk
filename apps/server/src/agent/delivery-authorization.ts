/**
 * 交付执行器的**服务端授权判定**（方案 X：计划锚点授权）。
 *
 * 规格：2026-12-11-delivery-execution-runner-design.md §1.7 / §2.5 / FR-B11。
 * 计划：2026-12-11-delivery-execution-runner.md §1。
 *
 * ⭐ 为什么它是独立的（不复用 pi-runtime 的 generation-gate）：
 * runtime gate 管的是「**模型**现在能不能发起 run_*」，判据是节点 `pending_confirm`；
 * 服务端执行器**根本不经过 runtime gate**（它直调 AgentCanvasToolsService）
 * ⇒ 执行器需要的是**它自己的**授权来源。
 * ⇒ 本文件把「一次确认 ⇒ 整批 clip 可执行」表达为**有界 + 指纹绑定**的判定：
 *   授权的**来源**是「计划锚点上的一次确认」，而**不是**「每个节点各自的确认」。
 *
 * ⛔ 红线（FR-B11）：授权范围**有界** = 本事务 plan.clips[].nodeId ∪ plan.timeline.sourceNodeIds
 *   范围外的节点**仍然**必须自己 pending_confirm ⇒ 执行器不得发起。
 *   ⇒ 这里**不放宽** pending_confirm 的 SSOT 校验，只是把授权**来源**换掉。
 *
 * ⭐ 禁造数：本文件不生成任何业务数值，只做判定。
 */
import type { DeliveryPlan } from '@lnkpi/shared'

/** 授权结论（机器可读 reason，便于落 steps[].detail）。 */
export type DeliveryAuthorization =
	| { ok: true; reason: 'plan_scope' | 'node_pending_confirm' | 'render_proposal' }
	| {
			ok: false
			reason: 'not_in_plan_scope' | 'plan_digest_mismatch' | 'not_pending_confirm' | 'missing_proposal_kind'
	  }

/**
 * 本事务的授权范围（**有界集合**）。
 *
 * ⭐ 只用计划里的 id：不扫描画布、不兜底、不通配 ⇒ 范围外节点一律不授。
 */
export function deliveryPlanScope(plan: DeliveryPlan): string[] {
	const scope = new Set<string>()
	for (const clip of plan.clips) {
		if (clip.nodeId) scope.add(clip.nodeId)
	}
	for (const nodeId of plan.timeline.sourceNodeIds) {
		scope.add(nodeId)
	}
	return [...scope]
}

export interface DeliveryAuthorizationInput {
	/** 待执行的节点 id。 */
	nodeId: string
	/** 节点当前 data.status（从画布 SSOT 读，不信模型自述）。 */
	nodeStatus: string
	/** 节点当前 data.proposalKind（render 步必需）。 */
	nodeProposalKind?: string
	/** 本事务授权范围（deliveryPlanScope 的产物）。 */
	planScope: readonly string[]
	/** 当前画布上计划的指纹。 */
	planDigest: string
	/** 事务创建时钉住的计划指纹。 */
	executionPlanDigest: string
	/**
	 * render 步额外要求 proposalKind（与 runtime gate / VideoTimelineService.render 同口径）。
	 * generate 步不需要：clip 节点由计划锚点的一次确认授权（方案 X）。
	 */
	requireRenderProposal?: boolean
}

/**
 * 判定「服务端执行器能否为该节点发起这一步」。
 *
 * 判据顺序（**短路必须从最严格的范围开始**，防越权）：
 * 1. `nodeId` 不在 `planScope` ⇒ `not_in_plan_scope`（无论节点自身状态如何！范围外一律拒绝）；
 * 2. `planDigest` ≠ `executionPlanDigest` ⇒ `plan_digest_mismatch`（计划已变 ⇒ 必须重新确认）；
 * 3. `requireRenderProposal` ⇒ 必须 `status==='pending_confirm'` + `proposalKind==='video_timeline_render'`；
 * 4. 否则在范围内即放行：节点自身 pending_confirm ⇒ `node_pending_confirm`（常规路径）；
 *    节点未 pending_confirm 但在范围内 ⇒ `plan_scope`（方案 X 的批量授权）。
 */
export function authorizeDeliveryTarget(input: DeliveryAuthorizationInput): DeliveryAuthorization {
	if (!input.planScope.includes(input.nodeId)) return { ok: false, reason: 'not_in_plan_scope' }
	if (input.planDigest !== input.executionPlanDigest) return { ok: false, reason: 'plan_digest_mismatch' }
	if (input.requireRenderProposal) {
		if (input.nodeStatus !== 'pending_confirm') return { ok: false, reason: 'not_pending_confirm' }
		if (input.nodeProposalKind !== 'video_timeline_render') return { ok: false, reason: 'missing_proposal_kind' }
		return { ok: true, reason: 'render_proposal' }
	}
	return { ok: true, reason: input.nodeStatus === 'pending_confirm' ? 'node_pending_confirm' : 'plan_scope' }
}
