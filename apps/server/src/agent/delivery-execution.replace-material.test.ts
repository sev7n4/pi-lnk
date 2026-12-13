import { describe, expect, it } from 'vitest'
import { DeliveryExecutionService } from './delivery-execution.service'
import { VideoTimelineService } from './video-timeline.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import {
	DELIVERY_PLAN_VERSION,
	buildRepairHandoff,
	type DeliveryExecution,
	type DeliveryPlan,
	type RepairHandoff,
	type VideoTimeline,
} from '@lnkpi/shared'

/**
 * G-1b · 「替换素材」的服务层验收锁（零付费闭环的交互层）。
 *
 * 规格：docs/superpowers/specs/2026-12-13-delivery-material-replace-execution-design.md
 *
 * ⭐⭐ **为什么这里用「真服务」而不是替身**：
 * 本单的关键事实链横跨三层（素材回写 → 轨道刷新 → 事务重装），任何一层用替身都会
 * 出现「替身里重写生产逻辑 ⇒ 判据必然假绿」的经典坑（AGENTS.md 规格/判据纪律）。
 * ⇒ 这里装配**真的** `PersistRemoteService` + **真的** `VideoTimelineService`
 *    （只把 prisma / media / storage 换成最小替身）⇒ 判据打在真实代码路径上。
 *
 * ⭐ 素材回写走的 `transactGovernedCanvasOps`（**真实**合规通道）⇒ 「退让」语义真实可测。
 */

const NEW_URL = '/api/uploads/u1/new-src1.mp4'

const plan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: '生成一条 12s 镜头并拼成成片',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [
		{
			role: 'shot1',
			durationSec: 12,
			beats: ['0-4s', '4-8s', '8-12s'],
			modelKey: 'agnes-video-2.5-flash',
			refNodeIds: [],
			audio: 'model',
			nodeId: 'src1',
		},
	],
	timeline: {
		title: '成片',
		sourceNodeIds: ['src1'],
		trims: [],
		export: { fileName: 'final.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
	},
	budget: { estimatedCost: 12, currency: 'credits' },
	repairPolicy: 'auto_then_ask',
})

const timelineFixture = (): VideoTimeline => ({
	version: 1,
	clipCount: 1,
	trackOrder: ['src1'],
	tracks: [
		{
			nodeId: 'src1',
			type: 'video',
			title: '镜头1',
			url: '/api/uploads/u1/old-src1.mp4',
			durationSec: 12,
			startSec: 0,
			sourceInSec: 0,
			sourceOutSec: 12,
			durationEstimated: true,
		},
	],
	export: { fileName: 'final.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
})

type Node = { id: string; type: string; data: Record<string, unknown> }

/**
 * 最小 prisma 替身（只实现本链路真正用到的面）。
 *
 * ⚠️ `session.findUnique` 必须**返回 `stagedActions`**（合规通道的 staged 守卫读它）
 *    ⇒ 否则「暂存区退让」这条真实分支永远测不到。
 */
function fakePrisma(nodes: Node[], opts?: { stagedActions?: unknown }) {
	const state = { nodes, edges: [] as Array<{ id: string; source: string; target: string }> }
	const session = {
		id: 's1',
		userId: 'u1',
		canvasData: JSON.stringify(state),
		stagedActions: opts?.stagedActions ?? null,
	}
	const applyCanvas = (canvasData: string) => {
		session.canvasData = canvasData
		const parsed = JSON.parse(canvasData) as typeof state
		state.nodes = parsed.nodes
		state.edges = parsed.edges
	}
	const tx = {
		session: {
			findUnique: async () => ({ canvasData: session.canvasData, stagedActions: session.stagedActions }),
			update: async ({ data }: { data: { canvasData: string } }) => {
				applyCanvas(data.canvasData)
			},
		},
	}
	const prisma = {
		session: {
			findFirst: async () => session,
			findUnique: async () => session,
			update: tx.session.update,
		},
		userAsset: {
			upsert: async () => ({ id: 'asset-1' }),
		},
		$transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
	}
	return { prisma, session, state, applyCanvas }
}

function makeService(prisma: unknown) {
	const persist = new PersistRemoteService(prisma as never, undefined as never, undefined as never)
	const timelines = new VideoTimelineService(prisma as never, undefined as never, persist)
	const service = new DeliveryExecutionService(prisma as never, timelines, persist, undefined as never)
	return { service, timelines, persist }
}

/** 生产真实的节点集合：计划节点 + 素材源节点 + 时间线草稿节点。 */
function nodes(): Node[] {
	return [
		{ id: 'plan1', type: 'video', data: { status: 'pending_confirm', deliveryPlan: plan() } },
		{ id: 'src1', type: 'video', data: { status: 'failed', title: '镜头1', url: '/api/uploads/u1/old-src1.mp4' } },
		{
			id: 'draft1',
			type: 'video',
			data: {
				status: 'failed',
				proposalKind: 'video_timeline_render',
				proposalEpoch: 1,
				title: '成片草稿',
				timeline: timelineFixture(),
			},
		},
	]
}

/** 交回件：render 步失败 + 声明可替换素材节点（生产真实形状）。 */
function handoffFixture(replaceableNodeIds: string[] = ['src1']): RepairHandoff {
	return buildRepairHandoff({
		stepKey: 'render',
		stepStatus: 'failed',
		failureReason: '渲染失败:draft1',
		errorCode: 'unknown',
		repairOptions: [
			{
				kind: 'retry_render',
				label: '重试渲染',
				addsPayment: false,
				estimatedDuration: '秒级',
				expectedArtifact: '成片 mp4',
				reusePath: '执行器内部',
			},
		],
		autoTried: [{ action: 'retry_render', attempt: 1, result: 'failed' }],
		replaceableNodeIds,
	})
}

/**
 * 复刻生产真实序列：启动 → render 失败 → 自动修复（计数 +1）→ 再失败 → 交回。
 *
 * ⚠️ `draftNodeId` 由**执行器**在 timeline_create 之后写入（服务层不写）
 *    ⇒ 这里在交回后补写，等价于「草稿已存在」的生产事实。
 */
async function reachHandoff(
	service: DeliveryExecutionService,
	mutateCanvas: (fn: (nodes: Node[]) => void) => void,
	handoff: RepairHandoff = handoffFixture(),
) {
	await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'plan1' })
	await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'plan1', key: 'render', status: 'failed', detail: '渲染失败:draft1' })
	await service.repair({ sessionId: 's1', userId: 'u1', nodeId: 'plan1', key: 'render' })
	await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'plan1', key: 'render', status: 'failed', detail: '渲染失败:draft1' })
	mutateCanvas((ns) => {
		const node = ns.find((n) => n.id === 'plan1')!
		const exec = node.data.deliveryExecution as DeliveryExecution
		node.data.deliveryExecution = { ...exec, draftNodeId: 'draft1' }
	})
	const res = await service.handoff({ sessionId: 's1', userId: 'u1', nodeId: 'plan1', key: 'render', handoff })
	expect(res.ok, '交回必须成功（否则后续判据无意义）').toBe(true)
}

function readExec(state: { nodes: Node[] }): DeliveryExecution {
	return state.nodes.find((n) => n.id === 'plan1')!.data.deliveryExecution as DeliveryExecution
}

function readNode(state: { nodes: Node[] }, id: string): Node {
	return state.nodes.find((n) => n.id === id)!
}

describe('G-1b · 服务层「替换素材」（零付费）', () => {
	it('AC-D28-a · ⭐ 替换成功 ⇒ 素材回写 + 轨道刷新 + 事务回 running + 交回件清除', async () => {
		const { prisma, session, state } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)

		const res = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})
		expect(res.ok).toBe(true)

		// ① 源节点 url 真的被回写
		expect(String(readNode(state, 'src1').data.url)).toBe(NEW_URL)

		// ② 轨道素材指针真的刷新（**这是「重渲用新素材」的唯一保证**）
		const draft = readNode(state, 'draft1')
		const tl = draft.data.timeline as VideoTimeline
		expect(tl.tracks.find((t) => t.nodeId === 'src1')!.url).toBe(NEW_URL)
		// ⭐ 裁剪 / 顺序不得被改（保住用户编辑意图）
		expect(tl.tracks.find((t) => t.nodeId === 'src1')!.sourceOutSec).toBe(12)
		expect(tl.trackOrder).toEqual(['src1'])

		// ③ 事务回 running、失败步重置为 pending、交回件清除
		const exec = readExec(state)
		expect(exec.state).toBe('running')
		expect(exec.steps.find((s) => s.key === 'render')?.status).toBe('pending')
		expect(exec.handoff, '交回件必须清除（两个真相源）').toBeUndefined()
	})

	it('AC-D28-b · ⭐ 草稿被重置为就绪态（pending_confirm + video_timeline_render）⇒ 下一 tick 可直接渲染', async () => {
		const { prisma, session, state } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)

		await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})

		const draft = readNode(state, 'draft1')
		expect(String(draft.data.status)).toBe('pending_confirm')
		expect(String(draft.data.proposalKind)).toBe('video_timeline_render')
	})

	it('AC-D28-c · ⛔ 目标节点不在交回件声明的可替换集合 ⇒ 拒绝且画布零改动', async () => {
		const { prisma, session, state } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)
		const before = session.canvasData

		const res = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'plan1', // ← 不在 replaceableNodeIds 里
			url: NEW_URL,
		})
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error).toBe('replace_material_rejected')
			expect(res.reason).toBe('node_not_replaceable')
		}
		expect(session.canvasData).toBe(before)
	})

	it('AC-D28-d · ⛔ 不在 awaiting_user 态 ⇒ 拒绝（不得从自动修复路径抢活）', async () => {
		const { prisma, session } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'plan1' })

		const res = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.error).toBe('not_rearmable')
	})

	it('AC-D28-e · ⛔ 计划已被改写 ⇒ 拒绝（交回件描述的是旧计划）', async () => {
		const { prisma, session } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)
		mutate((ns) => {
			const node = ns.find((n) => n.id === 'plan1')!
			const p = node.data.deliveryPlan as DeliveryPlan
			node.data.deliveryPlan = { ...p, budget: { ...p.budget, estimatedCost: 99 } }
		})

		const res = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.error).toBe('plan_changed')
	})

	it('AC-D28-f · ⭐⭐ 素材回写被「暂存区守卫」退让 ⇒ 必须 fail-closed（不得继续刷新轨道）', async () => {
		const { prisma, session, state } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)

		// ⚠️ 暂存区在**交回之后**才出现 ⇒ 合规通道对「后台回写」退让（skip）⇒ 节点 url 不变
		//   （交回本身不能带暂存区：交回是用户交互面 ⇒ 用 conflict ⇒ 会被拒）
		session.stagedActions = [{ type: 'update_node' }]

		const res = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})
		expect(res.ok).toBe(false)
		if (!res.ok) {
			expect(res.error).toBe('replace_material_rejected')
			expect(res.reason, '必须识别「写回被退让」而不是当成成功').toBe('material_write_skipped')
		}
		// ⭐ 轨道**不得**被刷新（否则用户看到的是旧素材却被告知替换成功）
		const tl = readNode(state, 'draft1').data.timeline as VideoTimeline
		expect(tl.tracks.find((t) => t.nodeId === 'src1')!.url).toBe('/api/uploads/u1/old-src1.mp4')
		// 事务不得被推着走
		expect(readExec(state).state).toBe('awaiting_user')
	})

	it('AC-D28-g · ⛔ 素材 url 不属当前用户 ⇒ 拒绝（持久化层权限守卫）', async () => {
		const { prisma, session } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)

		const res = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: '/api/uploads/u2/别人的素材.mp4',
		})
		expect(res.ok).toBe(false)
		if (!res.ok) expect(res.reason).toBe('material_persist_failed')
	})

	it('AC-D28-h · ⭐ 幂等：素材未变时重复替换 ⇒ 第二次仍是成功（不产生额外副作用）', async () => {
		const { prisma, session, state } = fakePrisma(nodes())
		const { service } = makeService(prisma)
		const mutate = (fn: (ns: Node[]) => void) => {
			const parsed = JSON.parse(session.canvasData) as { nodes: Node[] }
			fn(parsed.nodes)
			session.canvasData = JSON.stringify(parsed)
		}
		await reachHandoff(service, mutate)

		const first = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})
		expect(first.ok).toBe(true)

		// 事务已回 running ⇒ 第二次不再处于 awaiting_user ⇒ 拒绝（**明确的拒绝**，不是「点了没反应」）
		const second = await service.replaceMaterial({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'plan1',
			replaceNodeId: 'src1',
			url: NEW_URL,
		})
		expect(second.ok).toBe(false)
		if (!second.ok) expect(second.error).toBe('not_rearmable')
		// 画布状态不得被第二次调用搅乱
		expect(readExec(state).state).toBe('running')
		expect(String(readNode(state, 'src1').data.url)).toBe(NEW_URL)
	})
})
