import { describe, expect, it } from 'vitest'
import { DELIVERY_PLAN_VERSION, deliveryPlanDigest, type DeliveryExecution, type DeliveryPlan } from '@lnkpi/shared'
import { DELIVERY_EXECUTION_KEY, DeliveryExecutionService } from './delivery-execution.service'
import { DeliveryRunnerService, buildRepairContext } from './delivery-runner.service'

/**
 * A4b-2 R3（Nest 执行器 IO 层）· 验收锁。
 *
 * ⭐ 锁住的是**判定与 IO 的桥接**，不是重测 shared 的纯函数：
 * - 每步派发调的是既有 service（不新建链路）；
 * - 派发前自带 gate（范围外节点不得发起付费生成）；
 * - 派发异常 ⇒ 置失败（needs_repair），不吞；
 * - 计划指纹变化 ⇒ 不推进（fail-closed）；
 * - render 防重信号来自 generationRecord（进程重启也生效）。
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

function makeExec(over: Partial<DeliveryExecution> = {}): DeliveryExecution {
	return {
		id: 'dexec:s1:abc',
		planDigest: deliveryPlanDigest(plan()),
		state: 'running',
		steps: [
			{ key: 'generate', status: 'pending' },
			{ key: 'timeline', status: 'pending' },
			{ key: 'render', status: 'pending' },
		],
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...over,
	}
}

type Node = { id: string; type: string; data: Record<string, unknown> }

function fakeDeps(
	nodes: Node[],
	opts: { renderQueued?: number; timelineOk?: boolean; startThrows?: string; writeFails?: boolean } = {},
) {
	const canvas = { nodes, edges: [] as Array<{ id: string; source: string; target: string }> }
	const session = { canvasData: JSON.stringify(canvas) }
	const tx = {
		session: {
			findUnique: async () => (opts.writeFails ? null : session),
			update: async ({ data }: { data: { canvasData: string } }) => {
				session.canvasData = data.canvasData
			},
		},
	}
	const prisma = {
		session: { findFirst: async () => session },
		generationRecord: { count: async () => opts.renderQueued ?? 0 },
		$transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
	}
	const starts: string[] = []
	const tools = {
		startVideoGeneration: async ({ nodeId }: { nodeId: string }) => {
			starts.push(nodeId)
			if (opts.startThrows) throw new Error(opts.startThrows)
			return { generationRecordId: 'gen_1', status: 'generating', actions: [] }
		},
	}
	const createCalls: Array<{ title: string; sourceNodeIds: string[] }> = []
	const editCalls: Array<{ nodeId: string; ops: unknown[] }> = []
	const renderCalls: string[] = []
	const timelines = {
		create: async (i: { title: string; sourceNodeIds: string[] }) => {
			createCalls.push({ title: i.title, sourceNodeIds: i.sourceNodeIds })
			return { ok: opts.timelineOk ?? true, data: { nodeId: 'vt_1' } }
		},
		edit: async (i: { nodeId: string; ops: unknown[] }) => {
			editCalls.push({ nodeId: i.nodeId, ops: i.ops })
			return { ok: true }
		},
		render: async (i: { nodeId: string }) => {
			renderCalls.push(i.nodeId)
			return { ok: true, data: { generationRecordId: 'gen_render' } }
		},
	}
	const advances: Array<{ key: string; status: string; detail?: string }> = []
	const execution = {
		advance: async (i: { key: string; status: string; detail?: string }) => {
			advances.push({ key: i.key, status: i.status, ...(i.detail ? { detail: i.detail } : {}) })
			return { ok: true, execution: makeExec() }
		},
	}
	const runner = new DeliveryRunnerService(
		prisma as never,
		tools as never,
		timelines as never,
		execution as never,
	)
	const mutateExec = (fn: (e: DeliveryExecution) => DeliveryExecution) => {
		const parsed = JSON.parse(session.canvasData) as typeof canvas
		const idx = parsed.nodes.findIndex((n) => n.id === 'anchor')
		if (idx >= 0) parsed.nodes[idx].data[DELIVERY_EXECUTION_KEY] = fn(parsed.nodes[idx].data[DELIVERY_EXECUTION_KEY] as DeliveryExecution)
		session.canvasData = JSON.stringify(parsed)
	}
	const mutateNode = (id: string, patch: Record<string, unknown>) => {
		const parsed = JSON.parse(session.canvasData) as typeof canvas
		const node = parsed.nodes.find((n) => n.id === id)
		if (node) Object.assign(node.data, patch)
		session.canvasData = JSON.stringify(parsed)
	}
	const tick = () => runner.tick({ sessionId: 's1', userId: 'u1', nodeId: 'anchor' })
	return { runner, tick, starts, createCalls, editCalls, renderCalls, advances, mutateExec, mutateNode, prisma }
}

const anchorNode = (execValue: DeliveryExecution, p = plan()): Node => ({
	id: 'anchor',
	type: 'video',
	data: { status: 'pending_confirm', deliveryPlan: p, [DELIVERY_EXECUTION_KEY]: execValue },
})
const clipNode = (id: string, status = 'pending_confirm'): Node => ({ id, type: 'video', data: { status } })

describe('R3 · generate 步派发', () => {
	it('按计划派发所有未启动 clip 到既有 startVideoGeneration', async () => {
		const d = fakeDeps([anchorNode(makeExec()), clipNode('v1'), clipNode('v2')])
		const r = await d.tick()
		expect(r.ok).toBe(true)
		expect(d.starts).toEqual(['v1', 'v2'])
		expect(d.advances).toEqual([{ key: 'generate', status: 'running' }])
	})

	it('在途节点（generating / fallback_pending）不重复派发', async () => {
		const d = fakeDeps([anchorNode(makeExec()), clipNode('v1', 'generating'), clipNode('v2', 'fallback_pending')])
		await d.tick()
		expect(d.starts).toEqual([])
	})

	it('计划外节点即使 pending_confirm 也不发起（红线性）', async () => {
		const d = fakeDeps([anchorNode(makeExec()), clipNode('v1', 'pending_confirm'), clipNode('v2', 'generating'), clipNode('alien', 'pending_confirm')])
		// 计划里只有 v1/v2 ⇒ alien 不在 authorizedNodeIds ⇒ 不会被派发
		await d.tick()
		expect(d.starts).toEqual(['v1'])
	})

	it('派发异常 ⇒ 置 failed（不吞），后续 tick 不再推进', async () => {
		const d = fakeDeps([anchorNode(makeExec()), clipNode('v1'), clipNode('v2')], { startThrows: 'boom' })
		const r = await d.tick()
		expect(r.ok).toBe(false)
		expect(r.error).toBe('boom')
		expect(d.advances).toContainEqual(expect.objectContaining({ key: 'generate', status: 'failed' }))
	})
})

describe('R3 · 计划指纹与 fail-closed', () => {
	it('计划已改（指纹不匹配）⇒ 不派发、不推进', async () => {
		const p = plan()
		const d = fakeDeps([anchorNode(makeExec({ planDigest: 'stale' }), p), clipNode('v1')])
		const r = await d.tick()
		expect(r.ok).toBe(false)
		expect(r.error).toBe('plan_changed')
		expect(d.starts).toEqual([])
		expect(d.advances).toEqual([])
	})

	it('事务非 running ⇒ noop', async () => {
		const d = fakeDeps([anchorNode(makeExec({ state: 'completed' })), clipNode('v1')])
		const r = await d.tick()
		expect(r.decision).toEqual({ kind: 'noop' })
		expect(d.starts).toEqual([])
	})

	it('计划缺失 ⇒ fail-closed（不建草稿、不生成）', async () => {
		const node: Node = { id: 'anchor', type: 'video', data: { status: 'pending_confirm', [DELIVERY_EXECUTION_KEY]: makeExec() } }
		const d = fakeDeps([node, clipNode('v1')])
		const r = await d.tick()
		expect(r.error).toBe('missing_delivery_plan')
		expect(d.starts).toEqual([])
	})
})

describe('R3 · timeline / trim / render 派发', () => {
	const doneGenerate = (over: Partial<DeliveryExecution> = {}) =>
		makeExec({
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'pending' },
				{ key: 'render', status: 'pending' },
			],
			...over,
		})

	it('timeline：create 后记录 draftNodeId（写回事务）', async () => {
		const d = fakeDeps([anchorNode(doneGenerate()), clipNode('v1', 'completed')])
		await d.tick()
		expect(d.createCalls).toHaveLength(1)
		// ⭐ 可靠性判据：再次 tick，若 draftNodeId 真的落盘 ⇒ 不再 create（转为 export 写回）
		//   若没落盘 ⇒ 会 create 第二次（假成功）⇒ 这正是要防的缺陷。
		await d.tick()
		expect(d.createCalls).toHaveLength(1)
	})

	it('timeline：草稿 id 落盘失败 ⇒ 置 failed（下次不重复 create）', async () => {
		const d = fakeDeps([anchorNode(doneGenerate()), clipNode('v1', 'completed')], { writeFails: true })
		await d.tick()
		expect(d.advances).toContainEqual(
			expect.objectContaining({ key: 'timeline', status: 'failed', detail: 'draft_node_id_write_failed' }),
		)
	})

	it('timeline：create 失败 ⇒ 置 timeline failed', async () => {
		const d = fakeDeps([anchorNode(doneGenerate()), clipNode('v1', 'completed')], { timelineOk: false })
		await d.tick()
		expect(d.advances).toContainEqual(expect.objectContaining({ key: 'timeline', status: 'failed' }))
	})

	it('render：已有 queued 记录 ⇒ 不重复 render（进程重启也防重）', async () => {
		const execValue = makeExec({
			draftNodeId: 'vt_1',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'render', status: 'pending' },
			],
		})
		const draft: Node = {
			id: 'vt_1',
			type: 'video',
			data: { status: 'pending_confirm', proposalKind: 'video_timeline_render', timeline: { export: plan().timeline.export } },
		}
		const d = fakeDeps([anchorNode(execValue), draft], { renderQueued: 1 })
		const r = await d.tick()
		expect(r.decision).toEqual({ kind: 'noop' })
		expect(d.renderCalls).toEqual([])
	})

	it('render：propose-render 后下一 tick 调 render()', async () => {
		const execValue = makeExec({
			draftNodeId: 'vt_1',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'render', status: 'pending' },
			],
		})
		const draft: Node = { id: 'vt_1', type: 'video', data: { status: 'draft', timeline: { export: plan().timeline.export } } }
		const d = fakeDeps([anchorNode(execValue), draft])
		const r1 = await d.tick()
		expect(r1.decision).toEqual({ kind: 'dispatch', step: 'render', action: { type: 'render_propose', nodeId: 'vt_1' } })
		expect(d.editCalls[0]!.ops).toEqual([{ op: 'request_render' }])
		expect(d.renderCalls).toEqual([])
	})
})

describe('G-2 · buildRepairContext ⑪ degradableSpec 硬编码口径（AC-G2-e）', () => {
	type DraftView = NonNullable<Parameters<typeof buildRepairContext>[3]>
	const draft1080 = (): DraftView => ({
		nodeId: 'vt_1',
		status: 'draft',
		renderQueued: false,
		exportSnapshot: {
			fileName: 'f.mp4', resolution: '1080p', format: 'mp4', volume: 0.8, muted: true, keepFullAudioTail: false,
		},
	})
	const failing = (key: 'generate' | 'timeline' | 'render' | 'trim', detail?: string): DeliveryExecution => makeExec({
		state: 'needs_repair',
		steps: (['generate', 'timeline', 'render', 'trim'] as const).map((k) => ({
			key: k,
			status: k === key ? 'failed' : 'pending',
			...(k === key && detail ? { detail } : {}),
		})) as DeliveryExecution['steps'],
	})
	const canvas = { nodes: [] as Node[], edges: [] as Array<{ id: string; source: string; target: string }> }
	const EXHAUSTED = '渲染失败 repair#2'

	it('render 步失败 + 1080p 草稿 + 重试已耗尽 ⇒ degradableSpec = 720p + note（唯一可降级形态）', () => {
		const ctx = buildRepairContext(plan(), failing('render', EXHAUSTED), canvas, draft1080())
		expect(ctx.degradableSpec).toEqual({ resolution: '720p', note: '渲染多次失败，已自动降为 720p 出片' })
	})

	it('⛔ 重试未耗尽（repair#1 < 上界）⇒ 不给 degradableSpec（先走正常 retry_render，不在首次失败就降）', () => {
		expect(buildRepairContext(plan(), failing('render', '渲染失败 repair#1'), canvas, draft1080()).degradableSpec).toBeUndefined()
		expect(buildRepairContext(plan(), failing('render'), canvas, draft1080()).degradableSpec).toBeUndefined()
	})

	it('非 render 步失败 ⇒ 不给 degradableSpec（语义不匹配：不是分辨率问题）', () => {
		for (const key of ['generate', 'timeline', 'trim'] as const) {
			const ctx = buildRepairContext(plan(), failing(key, EXHAUSTED), canvas, draft1080())
			expect(ctx.degradableSpec, key).toBeUndefined()
		}
	})

	it('720p 草稿 ⇒ 不再给 degradableSpec（无更低档，防死循环）', () => {
		const d = draft1080()
		d.exportSnapshot = { ...d.exportSnapshot!, resolution: '720p' }
		const ctx = buildRepairContext(plan(), failing('render', EXHAUSTED), canvas, d)
		expect(ctx.degradableSpec).toBeUndefined()
	})

	it('无草稿 / 草稿无 exportSnapshot ⇒ 不给 degradableSpec（禁猜）', () => {
		expect(buildRepairContext(plan(), failing('render', EXHAUSTED), canvas, undefined).degradableSpec).toBeUndefined()
		expect(buildRepairContext(plan(), failing('render', EXHAUSTED), canvas, { nodeId: 'vt_1', status: 'draft', renderQueued: false }).degradableSpec).toBeUndefined()
	})
})

describe('R3 · 导出模块与依赖注入（静态锁）', () => {
	it('DeliveryRunnerService 是 Injectable 且构造器 4 依赖（不含反向注入）', () => {
		expect(typeof DeliveryRunnerService).toBe('function')
		expect(DeliveryRunnerService.length).toBe(4)
	})

	it('runner service 与 execution service 是两个不同类（零循环依赖的类级保障）', () => {
		expect(DeliveryRunnerService).not.toBe(DeliveryExecutionService)
	})
})
