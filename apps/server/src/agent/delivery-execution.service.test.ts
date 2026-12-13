import { describe, expect, it } from 'vitest'
import { DeliveryExecutionService } from './delivery-execution.service'
import { DELIVERY_PLAN_VERSION, deliveryPlanDigest, deliveryRepairCount, type DeliveryExecution, type DeliveryPlan } from '@lnkpi/shared'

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
	const service = new DeliveryExecutionService(prisma as never, undefined as never, undefined as never, eventBus as never)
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

/**
 * ⭐⭐⭐ **P0 回归锁：自愈计数标记在「服务真实组合路径」上存活**（2026-12-12 生产取证）。
 *
 * 生产实证（`scripts/prod-delivery-repair-probe.mjs` 真机取证）：
 *   事务在 `running ↔ needs_repair` 之间**无限震荡**（3 分钟内 22 轮），
 *   `repair#` 恒为 1、`repairAt=` 每次被刷新 ⇒ 三重上界全部失效 ⇒ 交回永不发生。
 *
 * ⚠️⚠️ **本判据为什么必须落在服务层**（而不是 shared 纯函数层）：
 *   缺陷在**调用方的两段组合**（`advance(failed)` = advance + fail）里，
 *   纯函数各自单测都是绿的 ⇒ 只测纯函数 = 假绿（与 S-12「import≠调用」同型）。
 *   ⇒ 这里**直接调服务的 advance/repair**，复刻生产真实序列。
 */
describe('P0 · 自愈计数标记在服务真实路径上存活（advance(failed) → repair）', () => {
	it('三轮失败后仍读得出 repair#3 与 repairAt=（否则次数/时长上界失效 ⇒ 无限重试）', async () => {
		const { service, state } = fakeDeps([withPlan()])
		const started = await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		expect(started.ok).toBe(true)

		for (let round = 1; round <= 3; round++) {
			const failed = await service.advance({
				sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:X',
			})
			expect(failed.ok).toBe(true)
			const repaired = await service.repair({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline' })
			expect(repaired.ok, `第 ${round} 轮修复必须成功`).toBe(true)
		}

		// 第四次失败：此刻 detail 必须仍带着前 3 轮的计数与起点
		await service.advance({
			sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:X',
		})
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as DeliveryExecution
		const detail = exec.steps.find((s) => s.key === 'timeline')?.detail ?? ''
		expect(detail, 'repair#N 必须逐轮累积到 3').toContain('repair#3')
		expect(detail, '自动修复起点必须保留').toContain('repairAt=')
		expect(detail, '失败原因必须保留').toContain('unknown_node:X')
		expect(deliveryRepairCount(exec), '事务级计数必须为 3').toBe(3)
	})

	it('repairAt= 起点只写一次（起点被刷新 ⇒ 总时长上界永不触发）', async () => {		const { service, state } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
		await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:X' })
		await service.repair({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline' })
		const first = (state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as DeliveryExecution)
			.steps.find((s) => s.key === 'timeline')?.detail ?? ''

		await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:X' })
		await service.repair({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline' })
		const second = (state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as DeliveryExecution)
			.steps.find((s) => s.key === 'timeline')?.detail ?? ''

		const stampOf = (d: string) => /repairAt=(\S+)/.exec(d)?.[1] ?? null
		expect(stampOf(first)).not.toBeNull()
		expect(stampOf(second), '起点不得被刷新').toBe(stampOf(first))
	})
})

/**
 * ⭐ **跨步计数判据**（M1 专用变异自检锚点，2026-12-12 生产取证）。
 *
 * 规格 §5.4：「自动重试次数是**事务级**的（所有步的 `repair#N` 之和）」——
 * ⭐ 规格原文示例：「render 修过 2 次后失败转 timeline 步，timeline 的第 1 次自愈应当是**第 3 次**」。
 *
 * ⚠️⚠️ **为什么这条必须存在**：若「单调推进」把**已完成步**上的 `repair#N` 一起抹掉，
 *   事务级计数就会**跨步丢失** ⇒ 后续步的修复次数被少算 ⇒ **上界被突破**
 *   （规格要的第 3 次，实际放行了第 5 次）⇒ 仍然是无界重试。
 *   ⇒ 判据必须跨步（先在 render 步积累计数并完成，再在 timeline 步失败并读事务级计数）。
 */
describe('P0 · 跨步计数：已完成步上的 repair#N 必须留存（否则事务级上界被突破）', () => {
	it('render 步修 2 次后完成，timeline 步再失败时事务级计数仍为 2', async () => {
		const { service, state } = fakeDeps([withPlan()])
		await service.start({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })

		for (let round = 1; round <= 2; round++) {
			await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'render', status: 'failed', detail: '渲染失败' })
			const repaired = await service.repair({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'render' })
			expect(repaired.ok).toBe(true)
		}
		// render 步修复成功 ⇒ 事务推进到完成该步
		const done = await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'render', status: 'done' })
		expect(done.ok).toBe(true)

		// timeline 步失败：事务级计数必须**包含** render 步那 2 次
		await service.advance({ sessionId: 's1', userId: 'u1', nodeId: 'v1', key: 'timeline', status: 'failed', detail: 'unknown_node:X' })
		const exec = state.nodes.find((n) => n.id === 'v1')?.data.deliveryExecution as DeliveryExecution
		expect(deliveryRepairCount(exec), '已完成步上的计数必须留存').toBe(2)
	})
})
