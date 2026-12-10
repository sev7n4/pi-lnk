import { describe, expect, it } from 'vitest'
import { DeliveryExecutionService } from './delivery-execution.service'
import { DELIVERY_PLAN_VERSION, deliveryPlanDigest, type DeliveryPlan } from '@lnkpi/shared'

/**
 * 交付执行事务（Nest 侧）· 验收锁
 *
 * 规格：2026-12-11-delivery-execution-transaction-design.md §2.2 / AC-B3 / AC-B4 / AC-B8。
 *
 * ⭐ 本层要锁住的三条：
 * - **fail-closed**：计划缺失/非法 ⇒ 不建事务、不执行（AC-B4）；
 * - **指纹比对**：计划被改写 ⇒ 不得继续推进（AC-B3）；
 * - **幂等**：重复启动 ⇒ 复用同一事务，不产生第二个（AC-B8）。
 */

const plan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: '生成两条 12s 多 beat 长镜头并拼成 24s 成片',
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

function fakeDeps(
	nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>,
	eventBus?: { emitDeliveryExecution: (ev: unknown) => void },
) {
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
	const service = new DeliveryExecutionService(prisma as never, eventBus as never)
	/**
	 * ⚠️ 必须改**序列化后的 canvasData**，不能只改 `state.nodes`——
	 * `state.nodes` 只是 `JSON.parse(session.canvasData)` 的快照副本（写回时才同步）。
	 * 此前直接改 `state.nodes[0].data.deliveryPlan` ⇒ 服务端从 prisma 读到的
	 * 仍是旧计划 ⇒ 「计划被改写 ⇒ 不得继续推进」这条判据**假绿**（变异自检会抓到）。
	 */
	const mutateCanvas = (fn: (s: typeof state) => void) => {
		const parsed = JSON.parse(session.canvasData) as typeof state
		fn(parsed)
		session.canvasData = JSON.stringify(parsed)
		state.nodes = parsed.nodes
		state.edges = parsed.edges
	}
	return { service, state, mutateCanvas }
}

const withPlan = (p: DeliveryPlan = plan()) => ({
	id: 'v1',
	type: 'video',
	data: { status: 'pending_confirm', deliveryPlan: p },
})

describe('DeliveryExecutionService · 启动事务（AC-B4 fail-closed）', () => {
	it('节点上有合法计划 ⇒ 建事务，状态 running，步骤由计划推导', async () => {
		const { service, state } = fakeDeps([withPlan()])
		const res = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(res.ok).toBe(true)
		if (!res.ok) return
		expect(res.data.execution.state).toBe('running')
		expect(res.data.execution.steps.map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
		expect(res.data.deduped).toBe(false)
		// 事务已落 node.data.deliveryExecution
		const node = state.nodes.find((n) => n.id === 'v1')
		expect((node?.data.deliveryExecution as { state: string }).state).toBe('running')
	})

	it('节点上没有计划 ⇒ fail-closed：不建事务、不写画布、返回明确 reason', async () => {
		const { service, state } = fakeDeps([{ id: 'v1', type: 'video', data: { status: 'pending_confirm' } }])
		const res = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(res.ok).toBe(false)
		if (res.ok) return
		expect(res.reason).toBe('missing_delivery_plan')
		const node = state.nodes.find((n) => n.id === 'v1')
		expect(node?.data.deliveryExecution).toBeUndefined()
	})

	it('节点上的计划非法 ⇒ fail-closed（不按模型自由意图执行）', async () => {
		const { service, state } = fakeDeps([
			{ id: 'v1', type: 'video', data: { status: 'pending_confirm', deliveryPlan: { version: 99 } } },
		])
		const res = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(res.ok).toBe(false)
		if (res.ok) return
		expect(res.reason).toBe('missing_delivery_plan')
		expect(state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution).toBeUndefined()
	})

	it('节点不存在 ⇒ 抛 NotFound（不是静默建事务）', async () => {
		const { service } = fakeDeps([])
		await expect(service.start({ sessionId: 's1', userId: 'u1', nodeId: 'nope' })).rejects.toThrow()
	})
})

describe('DeliveryExecutionService · 幂等（AC-B8）', () => {
	it('重复启动同一节点 ⇒ 复用既有事务（deduped=true），不产生第二个', async () => {
		const { service, state } = fakeDeps([withPlan()])
		const first = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		const second = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(first.ok && second.ok).toBe(true)
		if (!first.ok || !second.ok) return
		expect(second.data.deduped).toBe(true)
		expect(second.data.execution.id).toBe(first.data.execution.id)
		const node = state.nodes.find((n) => n.id === 'v1')
		const exec = node?.data.deliveryExecution as { id: string }
		expect(exec.id).toBe(first.data.execution.id)
	})

	it('计划变更后重新启动 ⇒ 新事务（新指纹 ⇒ 新 id），不静默沿用旧事务', async () => {
		const { service } = fakeDeps([withPlan()])
		const first = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		const changed = { ...plan(), clips: [{ ...plan().clips[0], durationSec: 8 }] }
		const svc2 = fakeDeps([withPlan(changed)]).service
		const second = await svc2.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(first.ok && second.ok).toBe(true)
		if (!first.ok || !second.ok) return
		expect(second.data.deduped).toBe(false)
		expect(second.data.execution.id).not.toBe(first.data.execution.id)
	})
})

describe('DeliveryExecutionService · 推进（AC-B3 指纹比对）', () => {
	it('计划未变 ⇒ 允许推进并落盘', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		const res = await service.advance({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'v1',
			key: 'generate',
			status: 'running',
		})
		expect(res.ok).toBe(true)
		const node = state.nodes.find((n) => n.id === 'v1')
		const exec = node?.data.deliveryExecution as { steps: Array<{ key: string; status: string }> }
		expect(exec.steps.find((s) => s.key === 'generate')?.status).toBe('running')
	})

	it('计划被改写 ⇒ 不得继续推进，转 needs_repair 并标「计划已变更」', async () => {
		const { service, state, mutateCanvas } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		// 直接改画布上的计划（模拟模型/其它路径改写了计划）
		mutateCanvas((s) => {
			const node = s.nodes.find((n) => n.id === 'v1')!
			node.data.deliveryPlan = { ...plan(), clips: [{ ...plan().clips[0], durationSec: 8 }] }
		})
		const res = await service.advance({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'v1',
			key: 'generate',
			status: 'running',
		})
		expect(res.ok).toBe(false)
		expect(res.error).toBe('plan_changed')
		expect(res.execution?.state).toBe('needs_repair')
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as {
			state: string
			steps: Array<{ key: string; detail?: string }>
		}
		expect(exec.state).toBe('needs_repair')
		expect(exec.steps.find((s) => s.key === 'generate')?.detail).toContain('计划已变更')
	})

	it('无事务时推进 ⇒ 报错（不凭空造事务）', async () => {
		const { service } = fakeDeps([withPlan()])
		const res = await service.advance({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'v1',
			key: 'generate',
			status: 'running',
		})
		expect(res.ok).toBe(false)
		expect(res.error).toBe('no_execution')
	})

	it('某步失败 ⇒ 事务转 needs_repair（不重试）', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		const res = await service.advance({
			sessionId: 's1',
			userId: 'u1',
			nodeId: 'v1',
			key: 'generate',
			status: 'failed',
			detail: '上游欠费',
		})
		expect(res.ok).toBe(true)
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as {
			state: string
			steps: Array<{ key: string; status: string; detail?: string }>
		}
		expect(exec.state).toBe('needs_repair')
		expect(exec.steps.find((s) => s.key === 'generate')?.status).toBe('failed')
		expect(exec.steps.find((s) => s.key === 'generate')?.detail).toBe('上游欠费')
	})

	it('全部步骤 done ⇒ 事务 completed', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		for (const key of ['generate', 'timeline', 'render'] as const) {
			await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key, status: 'done' })
		}
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as { state: string }
		expect(exec.state).toBe('completed')
	})
})

describe('DeliveryExecutionService · 查询', () => {
	it('get 读回已落盘的事务', async () => {
		const { service } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		const exec = await service.get({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(exec?.state).toBe('running')
		expect(exec?.planDigest).toBe(deliveryPlanDigest(plan()))
	})

	it('没有事务时 get 返回 null', async () => {
		const { service } = fakeDeps([withPlan()])
		expect(await service.get({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })).toBeNull()
	})
})

describe('DeliveryExecutionService · 进度投影（AC-B7）', () => {
	it('启动成功后向总线投一次进度事件（带路由键 + 步骤明细）', async () => {
		const emitted: Array<Record<string, unknown>> = []
		const { service } = fakeDeps([withPlan()], { emitDeliveryExecution: (ev) => emitted.push(ev as never) })
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(emitted).toHaveLength(1)
		expect(emitted[0]).toMatchObject({ sessionId: 's1', nodeId: 'v1', state: 'running' })
		const steps = emitted[0]!.steps as Array<{ key: string; status: string }>
		expect(steps.map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
	})

	it('幂等复用（deduped）时不重复投进度（避免重复卡片刷新）', async () => {
		const emitted: unknown[] = []
		const { service } = fakeDeps([withPlan()], { emitDeliveryExecution: (ev) => emitted.push(ev) })
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(emitted).toHaveLength(1)
	})

	it('推进时投进度事件，且步骤状态随之更新', async () => {
		const emitted: Array<Record<string, unknown>> = []
		const { service } = fakeDeps([withPlan()], { emitDeliveryExecution: (ev) => emitted.push(ev as never) })
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'generate', status: 'running' })
		expect(emitted).toHaveLength(2)
		const steps = emitted[1]!.steps as Array<{ key: string; status: string }>
		expect(steps.find((s) => s.key === 'generate')?.status).toBe('running')
	})

	it('计划被改写 ⇒ 转 needs_repair 并投出 needs_user 语义的进度', async () => {
		const emitted: Array<Record<string, unknown>> = []
		const { service, mutateCanvas } = fakeDeps([withPlan()], { emitDeliveryExecution: (ev) => emitted.push(ev as never) })
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		mutateCanvas((s) => {
			const node = s.nodes.find((n) => n.id === 'v1')!
			node.data.deliveryPlan = { ...plan(), clips: [{ ...plan().clips[0], durationSec: 8 }] }
		})
		await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'generate', status: 'running' })
		expect(emitted).toHaveLength(2)
		expect(emitted[1]!.state).toBe('needs_repair')
	})

	it('无总线 ⇒ 降级为「只落盘不投影」，事务本身照常成功（投影是增强不是正确性）', async () => {
		const { service, state } = fakeDeps([withPlan()])
		const res = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(res.ok).toBe(true)
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as { state: string }
		expect(exec.state).toBe('running')
	})

	it('总线投递抛错 ⇒ 不炸事务（投影失败不影响落盘）', async () => {
		const { service, state } = fakeDeps([withPlan()], {
			emitDeliveryExecution: () => {
				throw new Error('bus down')
			},
		})
		const res = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(res.ok).toBe(true)
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as { state: string }
		expect(exec.state).toBe('running')
	})
})
