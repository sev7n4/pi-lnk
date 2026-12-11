import { describe, expect, it } from 'vitest'
import { DELIVERY_PLAN_VERSION, deliveryPlanDigest, type DeliveryPlan } from '@lnkpi/shared'
import { authorizeDeliveryTarget, deliveryPlanScope, type DeliveryAuthorizationInput } from './delivery-authorization'

/**
 * 方案 X「计划锚点授权」· 验收锁（FR-B11 / AC-B14）。
 *
 * ⭐ 三条必须同时成立：
 * 1. **范围有界**：plan.clips[].nodeId ∪ timeline.sourceNodeIds 之外 ⇒ 一律拒绝；
 * 2. **指纹绑定**：事务建的计划指纹与当前不一致 ⇒ 拒绝（计划变了要重新确认）；
 * 3. **批量来源**：范围内节点即使不 pending_confirm ⇒ 放行（一次确认覆盖整批）。
 *
 * ⭐ 词表对齐向量（与 runtime gate 同一组输入）：
 * `pending_confirm` / `video_timeline_render` 这两个字面量在两侧各有一份
 * ⇒ 用同一组 fixture 钉住，漂移即红（规格 §2.5 残余风险）。
 */

const plan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: 'two shots',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [
		{ role: 'shot1', durationSec: 5, modelKey: 'm1', nodeId: 'clip-a' },
		{ role: 'shot2', durationSec: 5, modelKey: 'm2', nodeId: 'clip-b' },
	],
	timeline: {
		title: 'final',
		// asset-x 只在 sourceNodeIds 里（不在 clips.nodeId 里）⇒ 用于锁住「scope 必须并上 sourceNodeIds」
		sourceNodeIds: ['clip-a', 'clip-b', 'asset-x'],
		trims: [],
		export: { fileName: 'f.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
	},
	budget: { estimatedCost: 10, currency: 'credits' },
	repairPolicy: 'auto_then_ask',
})

const base = (over: Partial<DeliveryAuthorizationInput> = {}): DeliveryAuthorizationInput => ({
	nodeId: 'clip-a',
	nodeStatus: 'draft',
	planScope: deliveryPlanScope(plan()),
	planDigest: deliveryPlanDigest(plan()),
	executionPlanDigest: deliveryPlanDigest(plan()),
	...over,
})

describe('deliveryPlanScope · 授权范围有界', () => {
	it('取 clips.nodeId ∪ timeline.sourceNodeIds，去重', () => {
		expect(deliveryPlanScope(plan()).sort()).toEqual(['asset-x', 'clip-a', 'clip-b'])
	})

	it('只在 sourceNodeIds 出现的节点也在授权范围内（并集口径，非交集）', () => {
		const r = authorizeDeliveryTarget(base({ nodeId: 'asset-x' }))
		expect(r.ok).toBe(true)
	})

	it('clip 没有 nodeId 时不造 id（禁造数）', () => {
		const p = plan()
		p.clips.push({ role: 'shot3', durationSec: 5, modelKey: 'm3' })
		expect(deliveryPlanScope(p)).not.toContain('undefined')
		// 仍是 clip-a / clip-b / asset-x 三个（新增的 shot3 没有 nodeId ⇒ 不造）
		expect(deliveryPlanScope(p).sort()).toEqual(['asset-x', 'clip-a', 'clip-b'])
	})
})

describe('authorizeDeliveryTarget · 范围外一律拒绝', () => {
	it('范围外节点即便 pending_confirm 也拒绝（不是靠节点状态放行）', () => {
		const r = authorizeDeliveryTarget(base({ nodeId: 'alien', nodeStatus: 'pending_confirm' }))
		expect(r).toEqual({ ok: false, reason: 'not_in_plan_scope' })
	})

	it('范围外节点先判范围，不先判指纹（短路顺序锁）', () => {
		const r = authorizeDeliveryTarget(base({ nodeId: 'alien', planDigest: 'mismatch' }))
		expect(r).toEqual({ ok: false, reason: 'not_in_plan_scope' })
	})
})

describe('authorizeDeliveryTarget · 指纹绑定', () => {
	it('计划指纹不一致 ⇒ 拒绝（改了计划必须重新确认）', () => {
		const r = authorizeDeliveryTarget(base({ planDigest: 'stale' }))
		expect(r).toEqual({ ok: false, reason: 'plan_digest_mismatch' })
	})
})

describe('authorizeDeliveryTarget · 方案 X 批量授权（一次确认覆盖整批）', () => {
	it('范围内节点 draft（非 pending_confirm）⇒ 放行 plan_scope', () => {
		const r = authorizeDeliveryTarget(base({ nodeStatus: 'draft' }))
		expect(r).toEqual({ ok: true, reason: 'plan_scope' })
	})

	it('范围内节点 generating ⇒ 放行 plan_scope', () => {
		const r = authorizeDeliveryTarget(base({ nodeStatus: 'generating' }))
		expect(r).toEqual({ ok: true, reason: 'plan_scope' })
	})

	it('范围内节点自己 pending_confirm ⇒ 放行 node_pending_confirm（常规路径）', () => {
		const r = authorizeDeliveryTarget(base({ nodeStatus: 'pending_confirm' }))
		expect(r).toEqual({ ok: true, reason: 'node_pending_confirm' })
	})

	it('可变量传导：同一节点从范围内移出 ⇒ 由放行翻为拒绝', () => {
		const p = plan()
		const scope = deliveryPlanScope(p).filter((id) => id !== 'clip-a')
		const input = base({ planScope: scope })
		expect(authorizeDeliveryTarget(input)).toEqual({ ok: false, reason: 'not_in_plan_scope' })
		// 反向：把节点放回去 ⇒ 恢复放行（证明判定确实随 scope 变化，不是常量）
		expect(authorizeDeliveryTarget({ ...input, planScope: [...scope, 'clip-a'] }).ok).toBe(true)
	})
})

describe('authorizeDeliveryTarget · render 步额外 gate（词表对齐）', () => {
	it('render：status + proposalKind 双齐 ⇒ render_proposal', () => {
		const r = authorizeDeliveryTarget(
			base({ nodeStatus: 'pending_confirm', nodeProposalKind: 'video_timeline_render', requireRenderProposal: true }),
		)
		expect(r).toEqual({ ok: true, reason: 'render_proposal' })
	})

	it('render：status 非 pending_confirm ⇒ not_pending_confirm', () => {
		const r = authorizeDeliveryTarget(
			base({ nodeStatus: 'draft', nodeProposalKind: 'video_timeline_render', requireRenderProposal: true }),
		)
		expect(r).toEqual({ ok: false, reason: 'not_pending_confirm' })
	})

	it('render：proposalKind 缺失 ⇒ missing_proposal_kind', () => {
		const r = authorizeDeliveryTarget(base({ nodeStatus: 'pending_confirm', requireRenderProposal: true }))
		expect(r).toEqual({ ok: false, reason: 'missing_proposal_kind' })
	})

	it('render：proposalKind 词表漂移（写成别的值）⇒ 拒绝', () => {
		const r = authorizeDeliveryTarget(
			base({ nodeStatus: 'pending_confirm', nodeProposalKind: 'video_timeline_render_v2', requireRenderProposal: true }),
		)
		expect(r).toEqual({ ok: false, reason: 'missing_proposal_kind' })
	})

	it('render：范围外节点即使 gate 双齐也拒绝（范围判定优先）', () => {
		const r = authorizeDeliveryTarget(
			base({ nodeId: 'alien', nodeStatus: 'pending_confirm', nodeProposalKind: 'video_timeline_render', requireRenderProposal: true }),
		)
		expect(r).toEqual({ ok: false, reason: 'not_in_plan_scope' })
	})
})
