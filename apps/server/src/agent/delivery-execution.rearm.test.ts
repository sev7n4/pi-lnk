import { describe, expect, it } from 'vitest'
import { DeliveryExecutionService } from './delivery-execution.service'
import {
	DELIVERY_PLAN_VERSION,
	buildRepairHandoff,
	deliveryRepairCount,
	type DeliveryExecution,
	type DeliveryPlan,
	type RepairHandoff,
} from '@lnkpi/shared'

/**
 * A2-3 · 交付事务「重新武装」的服务层验收锁。
 *
 * ⭐⭐ **为什么判据必须落在服务层（而不是只测 shared 纯函数）**：
 * P0 实证教训（2026-12-12 生产取证）—— 缺陷在**调用方的组合顺序**里，
 * 纯函数层各自单测全绿 ⇒ **假绿**。
 * ⇒ 这里直接调 `service.rearm()`，复刻生产真实序列
 * （start → advance(failed) → repair → handoff → rearm）。
 */

const plan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: '生成一条 12s 镜头并拼成成片',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [
		{ role: 'shot1', durationSec: 12, beats: ['0-4s', '4-8s', '8-12s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: [], audio: 'model' },
	],
	timeline: {
		title: '成片',
		sourceNodeIds: ['v1'],
		trims: [],
		export: { fileName: 'final.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
	},
	budget: { estimatedCost: 12, currency: 'credits' },
	repairPolicy: 'auto_then_ask',
})

function fakeDeps(nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>) {
	const state = { nodes, edges: [] as Array<{ id: string; source: string; target: string }> }
	const session = { canvasData: JSON.stringify(state), stagedActions: null as unknown }
	const tx = {
		session: {
			findUnique: async () => session,
			update: async ({ data }: { data: { canvasData: string } }) => {
				session.canvasData = data.canvasData
				const parsed = JSON.parse(data.canvasData) as typeof state
				state.nodes = parsed.nodes
				state.edges = parsed.edges
			},
		},
	}
	const prisma = {
		session: { findFirst: async () => session },
		$transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
	}
	const service = new DeliveryExecutionService(prisma as never, undefined as never, undefined as never)
	const mutateCanvas = (fn: (s: typeof state) => void) => {
		const parsed = JSON.parse(session.canvasData) as typeof state
		fn(parsed)
		session.canvasData = JSON.stringify(parsed)
		state.nodes = parsed.nodes
		state.edges = parsed.edges
	}
	return { service, state, mutateCanvas }
}

const withPlan = () => ({
	id: 'v1',
	type: 'video',
	data: { status: 'pending_confirm', deliveryPlan: plan() },
})

/** 交回件：带「零付费重试」与「付费重试生成」两个候选（对齐真实交回件形状）。 */
function handoffFixture(): RepairHandoff {
	return buildRepairHandoff({
		stepKey: 'timeline',
		stepStatus: 'failed',
		failureReason: 'unknown_node:missing_src',
		errorCode: 'unknown',
		repairOptions: [
			{
				kind: 'retry_timeline_create',
				label: '重试创建时间线草稿',
				addsPayment: false,
				estimatedDuration: '秒级',
				expectedArtifact: '时间线草稿节点',
				reusePath: '执行器内部',
			},
			{
				kind: 'resubmit_generate',
				label: '重试生成',
				addsPayment: true,
				estimatedDuration: '分钟级',
				expectedArtifact: '新的素材节点',
				reusePath: '既有 retryNodeGeneration',
			},
		],
		autoTried: [{ action: 'retry_timeline_create', attempt: 1, result: 'failed' }],
	})
}

function readExec(state: { nodes: Array<{ id: string; type: string; data: Record<string, unknown> }> }): DeliveryExecution {
	return state.nodes.find((n) => n.id === 'v1')!.data.deliveryExecution as DeliveryExecution
}

/** 复刻生产真实序列：启动 → 失败 → 自动修复（计数 +1）→ 交回。 */
async function reachHandoff(service: DeliveryExecutionService) {
	await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
	await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:missing_src' })
	await service.repair({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline' })
	await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:missing_src' })
	const handoff = await service.handoff({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', handoff: handoffFixture() })
	expect(handoff.ok).toBe(true)
}

describe('A2-3 · 服务层重新武装', () => {
	it('交回后用户点选零付费重试 ⇒ 事务回 running、失败步重置为 pending、交回件清除', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await reachHandoff(service)
		expect(readExec(state).state).toBe('awaiting_user')

		const res = await service.rearm({ sessionId: 's1', userId: 'u1', nodeId: 'v1', choiceKind: 'retry_timeline_create' })
		expect(res.ok).toBe(true)

		// ⭐ 必须**落盘**（前端单一读取点是画布 SSOT ⇒ 不落盘 ⇒ 刷新后卡片还在 ⇒ 点了没反应）
		const exec = readExec(state)
		expect(exec.state).toBe('running')
		expect(exec.steps.find((s) => s.key === 'timeline')?.status).toBe('pending')
		expect(exec.handoff, '交回件必须清除（两个真相源）').toBeUndefined()
	})

	it('⭐ 自愈计数窗口被重置（否则 repair#N 已达上界 ⇒ 用户点了立刻又交回 ⇒ 点了没反应）', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await reachHandoff(service)
		// 交回前：计数已被两轮自愈推到 2
		expect(deliveryRepairCount(readExec(state))).toBeGreaterThan(0)

		await service.rearm({ sessionId: 's1', userId: 'u1', nodeId: 'v1', choiceKind: 'retry_timeline_create' })
		expect(deliveryRepairCount(readExec(state)), '新一轮自愈授权 ⇒ 计数归零').toBe(0)
	})

	it('⭐ 付费选项 ⇒ 拒绝且**不写盘**（服务端不存在任何扣费路径）', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await reachHandoff(service)
		const before = JSON.stringify(readExec(state))

		const res = await service.rearm({ sessionId: 's1', userId: 'u1', nodeId: 'v1', choiceKind: 'resubmit_generate' })
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error).toBe('rearm_rejected')
			expect(res.reason).toBe('option_not_executable')
		}
		expect(JSON.stringify(readExec(state)), '画布不得被改写').toBe(before)
		expect(readExec(state).state, '事务必须仍在 awaiting_user（不得被推着走）').toBe('awaiting_user')
	})

	it('不在 awaiting_user 态 ⇒ 拒绝（不得从 needs_repair 抢走自动路径的活）', async () => {
		const { service } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		const res = await service.rearm({ sessionId: 's1', userId: 'u1', nodeId: 'v1', choiceKind: 'retry_timeline_create' })
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.error).toBe('not_rearmable')
	})

	it('选项不在交回件内 ⇒ 拒绝（用户不能自造动作）', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await reachHandoff(service)
		const before = JSON.stringify(readExec(state))
		const res = await service.rearm({ sessionId: 's1', userId: 'u1', nodeId: 'v1', choiceKind: 'retry_render' })
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.reason).toBe('option_not_in_handoff')
		expect(JSON.stringify(readExec(state))).toBe(before)
	})

	it('⭐ 计划已被改写 ⇒ 不得重新武装（交回件描述的是旧计划）⇒ 回 needs_repair', async () => {
		const { service, state, mutateCanvas } = fakeDeps([withPlan()])
		await reachHandoff(service)
		// 改写计划的**指纹关键字段**（`DELIVERY_PLAN_KEY_FIELDS` = kind/clips/timeline/budget/confirmKind/repairPolicy
		// ⚠️ `goal` 不在其中 ⇒ 改 goal 不会触发指纹变化 ⇒ 那是既有设计，不是本判据的目标）
		mutateCanvas((s) => {
			const node = s.nodes.find((n) => n.id === 'v1')!
			const p = node.data.deliveryPlan as DeliveryPlan
			node.data.deliveryPlan = { ...p, budget: { ...p.budget, estimatedCost: 99 } }
		})

		const res = await service.rearm({ sessionId: 's1', userId: 'u1', nodeId: 'v1', choiceKind: 'retry_timeline_create' })
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.error).toBe('plan_changed')
		expect(readExec(state).state).toBe('needs_repair')
	})
})
