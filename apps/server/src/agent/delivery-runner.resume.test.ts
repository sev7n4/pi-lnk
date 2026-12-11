import { describe, expect, it } from 'vitest'
import { DELIVERY_PLAN_VERSION, deliveryPlanDigest, type DeliveryExecution, type DeliveryPlan } from '@lnkpi/shared'
import { DELIVERY_EXECUTION_KEY } from './delivery-execution.service'
import { DeliveryRunnerService } from './delivery-runner.service'

/**
 * 缺陷单 2026-12-12 T2：服务端恢复接线（needs_repair ⇒ running）。
 *
 * ⭐ 锁的是**服务端 IO 层的桥接**（不是重测 shared 纯函数）：
 * - `needs_repair` 事务被 tick 访问时，先尝试恢复判定，再决定是否推进；
 * - 恢复成立 ⇒ 事务回 running 且 generate 步直接判 done（**不派发生成**）；
 * - 恢复不成立（clip 未全齐 / 计划已变）⇒ 保持 needs_repair，**不派发生成**；
 * - 恢复 ⇒ 继续推进 timeline（续跑真的发生）。
 *
 * ⭐ 最关键的安全判据（AC-2）：**恢复路径不得发起任何新的付费生成**
 * ⇒ `startVideoGeneration` 不得被调用。
 */

const plan = (over: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: 'g',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [
		{ role: 's1', durationSec: 5, modelKey: 'm1', nodeId: 'v1' },
		{ role: 's2', durationSec: 5, modelKey: 'm2', nodeId: 'v2' },
	],
	timeline: {
		title: 't',
		sourceNodeIds: ['v1', 'v2'],
		trims: [],
		export: { fileName: 'f.mp4', resolution: '720p', format: 'mp4', volume: 0.8, muted: true, keepFullAudioTail: false },
	},
	budget: {},
	repairPolicy: 'auto_then_ask',
	...over,
})

const repairedExec = (over: Partial<DeliveryExecution> = {}): DeliveryExecution => ({
	id: 'dexec:s1:abc',
	planDigest: deliveryPlanDigest(plan()),
	state: 'needs_repair',
	steps: [
		{ key: 'generate', status: 'failed', detail: '镜头节点生成失败:v1' },
		{ key: 'timeline', status: 'pending' },
		{ key: 'render', status: 'pending' },
	],
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	...over,
})

type Node = { id: string; type: string; data: Record<string, unknown> }

function fakeDeps(nodes: Node[]) {
	const canvas = { nodes, edges: [] as Array<{ id: string; source: string; target: string }> }
	const session = { canvasData: JSON.stringify(canvas) }
	const prisma = {
		session: {
			findFirst: async () => session,
			findUnique: async () => session,
			update: async ({ data }: { data: { canvasData: string } }) => {
				session.canvasData = data.canvasData
			},
		},
		generationRecord: { count: async () => 0 },
		$transaction: async (fn: (t: unknown) => Promise<unknown>) => fn({ session: prisma.session }),
	}
	const starts: string[] = []
	const tools = {
		startVideoGeneration: async ({ nodeId }: { nodeId: string }) => {
			starts.push(nodeId)
			return { generationRecordId: 'gen_1', status: 'generating', actions: [] }
		},
	}
	const createCalls: Array<{ title: string; sourceNodeIds: string[] }> = []
	const timelines = {
		create: async (i: { title: string; sourceNodeIds: string[] }) => {
			createCalls.push(i)
			return { ok: true, data: { nodeId: 'vt_1' } }
		},
		edit: async () => ({ ok: true }),
		render: async () => ({ ok: true, data: { generationRecordId: 'gen_render' } }),
	}
	const advances: Array<{ key: string; status: string; detail?: string }> = []
	const resumes: Array<{ key: string }> = []
	/**
	 * ⭐ 替身必须**忠实落盘**（真实 `resume`/`advance` 都写回 `node.data.deliveryExecution`）
	 * ⇒ 否则第二 tick 读到的仍是旧事务 ⇒ 测的是替身缺陷，不是产品行为。
	 */
	const writeExec = (next: DeliveryExecution) => {
		const parsed = JSON.parse(session.canvasData) as typeof canvas
		const node = parsed.nodes.find((n) => n.id === 'anchor')
		if (node) node.data[DELIVERY_EXECUTION_KEY] = next
		session.canvasData = JSON.stringify(parsed)
	}
	const execution = {
		advance: async (i: { key: string; status: string; detail?: string }) => {
			advances.push(i)
			const current = JSON.parse(session.canvasData) as typeof canvas
			const node = current.nodes.find((n) => n.id === 'anchor')
			const execValue = node?.data[DELIVERY_EXECUTION_KEY] as DeliveryExecution | undefined
			if (execValue) {
				const steps = execValue.steps.map((s) => (s.key === i.key ? { key: s.key, status: i.status as never } : s))
				writeExec({ ...execValue, steps, state: i.status === 'failed' ? 'needs_repair' : execValue.state })
			}
			return { ok: true, execution: execValue ?? repairedExec() }
		},
		resume: async (i: { key: string }) => {
			resumes.push(i)
			const current = JSON.parse(session.canvasData) as typeof canvas
			const node = current.nodes.find((n) => n.id === 'anchor')
			const execValue = node?.data[DELIVERY_EXECUTION_KEY] as DeliveryExecution | undefined
			const next: DeliveryExecution = {
				...(execValue ?? repairedExec()),
				state: 'running',
				steps: (execValue ?? repairedExec()).steps.map((s) =>
					s.key === i.key ? { key: s.key, status: 'pending' as const, detail: s.detail } : s,
				),
			}
			writeExec(next)
			return { ok: true, execution: next }
		},
	}
	const runner = new DeliveryRunnerService(prisma as never, tools as never, timelines as never, execution as never)
	const tick = () => runner.tick({ sessionId: 's1', userId: 'u1', nodeId: 'anchor' })
	return { runner, tick, starts, createCalls, advances, resumes }
}

const anchorNode = (execValue: DeliveryExecution, p = plan()): Node => ({
	id: 'anchor',
	type: 'video',
	data: { status: 'pending_confirm', deliveryPlan: p, [DELIVERY_EXECUTION_KEY]: execValue },
})
const clipNode = (id: string, status = 'completed'): Node => ({ id, type: 'video', data: { status } })

describe('T2 · needs_repair 事务的恢复接线', () => {
	it('AC-9：全部 clip 已 completed ⇒ 恢复事务并推进（generate→done，下一 tick 走 timeline）', async () => {
		const d = fakeDeps([anchorNode(repairedExec()), clipNode('v1'), clipNode('v2')])
		const r = await d.tick()
		expect(d.resumes).toEqual([expect.objectContaining({ key: 'generate' })])
		// ⭐ 每 tick 只推进**一步**（既有语义）：恢复当 tick 把 generate 判 done
		expect(d.advances).toContainEqual(expect.objectContaining({ key: 'generate', status: 'done' }))
		expect(r.ok).toBe(true)
		// 下一 tick ⇒ 事务已是 running + generate done ⇒ timeline 步被派发（续跑真的发生）
		await d.tick()
		expect(d.createCalls).toHaveLength(1)
	})

	it('AC-2：恢复路径**不发起任何新的付费生成**（startVideoGeneration 不得被调用）', async () => {
		const d = fakeDeps([anchorNode(repairedExec()), clipNode('v1'), clipNode('v2')])
		await d.tick()
		expect(d.starts).toEqual([])
	})

	it('AC-3：clip 未全齐（其余仍 failed）⇒ 不恢复、不派发、保持 needs_repair', async () => {
		const d = fakeDeps([anchorNode(repairedExec()), clipNode('v1'), clipNode('v2', 'failed')])
		const r = await d.tick()
		expect(d.resumes).toEqual([])
		expect(d.starts).toEqual([])
		expect(d.advances).toEqual([])
		expect(r.decision).toEqual({ kind: 'noop' })
	})

	it('AC-4：计划指纹变化 ⇒ 不恢复（fail-closed）', async () => {
		const d = fakeDeps([anchorNode(repairedExec({ planDigest: 'stale' })), clipNode('v1'), clipNode('v2')])
		const r = await d.tick()
		expect(r.error).toBe('plan_changed')
		expect(d.resumes).toEqual([])
		expect(d.starts).toEqual([])
	})

	it('AC-6：失败步不是 generate（timeline 失败）⇒ 不恢复（不可由画布事实判定）', async () => {
		const e = repairedExec({
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'failed', detail: '草稿节点缺失' },
				{ key: 'render', status: 'pending' },
			],
		})
		const d = fakeDeps([anchorNode(e), clipNode('v1'), clipNode('v2')])
		await d.tick()
		expect(d.resumes).toEqual([])
		expect(d.starts).toEqual([])
	})

	it('AC-5：恢复次数达上界 ⇒ 不恢复', async () => {
		const e = repairedExec({
			steps: [
				{ key: 'generate', status: 'failed', detail: '镜头节点生成失败:v1 resume#3' },
				{ key: 'timeline', status: 'pending' },
				{ key: 'render', status: 'pending' },
			],
		})
		const d = fakeDeps([anchorNode(e), clipNode('v1'), clipNode('v2')])
		await d.tick()
		expect(d.resumes).toEqual([])
		expect(d.starts).toEqual([])
	})

	it('恢复写回失败（execution.resume 返回 ok=false）⇒ 不推进、不派发', async () => {
		const d = fakeDeps([anchorNode(repairedExec()), clipNode('v1'), clipNode('v2')])
		// 覆盖 resume 行为为失败
		const failing = new DeliveryRunnerService(
			{
				session: { findFirst: async () => ({ canvasData: JSON.stringify({ nodes: [anchorNode(repairedExec()), clipNode('v1'), clipNode('v2')], edges: [] }) }) },
				generationRecord: { count: async () => 0 },
				$transaction: async (fn: (t: unknown) => Promise<unknown>) => fn({ session: { update: async () => {} } }),
			} as never,
			{ startVideoGeneration: async () => ({ generationRecordId: 'g', status: 'generating', actions: [] }) } as never,
			{ create: async () => ({ ok: true, data: { nodeId: 'vt_1' } }), edit: async () => ({ ok: true }), render: async () => ({ ok: true }) } as never,
			{ advance: async () => ({ ok: true, execution: repairedExec() }), resume: async () => ({ ok: false, execution: null, error: 'canvas_write_failed' }) } as never,
		)
		const r = await failing.tick({ sessionId: 's1', userId: 'u1', nodeId: 'anchor' })
		expect(r.ok).toBe(false)
		expect(r.error).toBe('canvas_write_failed')
		expect(d.starts).toEqual([])
	})
})
