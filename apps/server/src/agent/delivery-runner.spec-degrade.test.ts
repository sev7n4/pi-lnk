import { describe, expect, it } from 'vitest'
import {
	DELIVERY_PLAN_VERSION,
	deliveryPlanDigest,
	rearmDeliveryExecution,
	type DeliveryExecution,
	type DeliveryPlan,
} from '@lnkpi/shared'
import { DELIVERY_EXECUTION_KEY, DeliveryExecutionService } from './delivery-execution.service'
import { DeliveryRunnerService } from './delivery-runner.service'

/**
 * G-2 D-1 规格降级（AC-G2-d/f/g/h）· 执行层判据。
 *
 * ⭐ 锁的是**执行通路**（不是重测 shared 的 decideRepair）：
 * - degrade 决策 ⇒ 真执行 set_export(720p) + request_render + repair + detail 标注；
 * - 720p 草稿 ⇒ 不再降级（改交回）；
 * - 中途失败 ⇒ fail-closed（不推进、不谎报）；
 * - 标注在 rearm（stripRepairWindowMarks）后仍保留。
 */

type Node = { id: string; type: string; data: Record<string, unknown> }

const plan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: 'g',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [{ role: 's1', durationSec: 5, modelKey: 'm1', nodeId: 'v1' }],
	timeline: {
		title: 't',
		sourceNodeIds: ['v1'],
		trims: [],
		export: { fileName: 'f.mp4', resolution: '1080p', format: 'mp4', volume: 0.8, muted: true, keepFullAudioTail: false },
	},
	budget: {},
	repairPolicy: 'auto_then_ask',
})

const failingExec = (over: Partial<DeliveryExecution> = {}, repairCount = 2): DeliveryExecution => ({
	id: 'dexec:s1:abc',
	planDigest: deliveryPlanDigest(plan()),
	state: 'needs_repair',
	steps: [
		{ key: 'generate', status: 'done' },
		{ key: 'timeline', status: 'done' },
		// 次数闸：默认 render 已重试 2 次（repair#2），下一次失败才允许降级（与 T1 口径一致）
		{ key: 'render', status: 'failed', detail: `渲染超时 repair#${repairCount}` },
	],
	draftNodeId: 'vt_1',
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	...over,
})

const anchor = (exec: DeliveryExecution): Node => ({
	id: 'anchor',
	type: 'video',
	data: { status: 'pending_confirm', deliveryPlan: plan(), [DELIVERY_EXECUTION_KEY]: exec },
})
const draftNode = (resolution: '1080p' | '720p', status = 'failed'): Node => ({
	id: 'vt_1',
	type: 'videoTimeline',
	data: { status, timeline: { export: { ...plan().timeline.export, resolution } } },
})

type Opts = {
	resolution?: '1080p' | '720p'
	repairCount?: number
	editFails?: boolean
	repairFails?: boolean
	handoffFails?: boolean
}

function fakeDeps(opts: Opts = {}) {
	const resolution = opts.resolution ?? '1080p'
	const nodes: Node[] = [anchor(failingExec({}, opts.repairCount ?? 2)), draftNode(resolution)]
	const canvas = { nodes, edges: [] as Array<{ id: string; source: string; target: string }> }
	const session = { canvasData: JSON.stringify(canvas) }
	const tx = {
		session: {
			findUnique: async () => session,
			update: async ({ data }: { data: { canvasData: string } }) => { session.canvasData = data.canvasData },
		},
	}
	const prisma = {
		session: { findFirst: async () => session },
		generationRecord: { count: async () => 0 },
		$transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
	}
	const tools = { startVideoGeneration: async () => ({ generationRecordId: 'g', status: 'generating', actions: [] }) }
	const editCalls: Array<{ nodeId: string; ops: unknown[] }> = []
	const timelines = {
		create: async () => ({ ok: true, data: { nodeId: 'vt_1' } }),
		edit: async (i: { nodeId: string; ops: unknown[] }) => {
			editCalls.push({ nodeId: i.nodeId, ops: i.ops })
			if (opts.editFails) return { ok: false, error: 'edit_failed' }
			return { ok: true }
		},
		render: async () => ({ ok: true, data: { generationRecordId: 'g_render' } }),
	}
	const advances: Array<{ key: string; status: string; detail?: string }> = []
	const repairs: string[] = []
	const handoffs: string[] = []
	const execution = {
		advance: async (i: { key: string; status: string; detail?: string }) => {
			advances.push({ key: i.key, status: i.status, ...(i.detail ? { detail: i.detail } : {}) })
			return { ok: true, execution: failingExec() }
		},
		repair: async (i: { key: string }) => {
			repairs.push(i.key)
			if (opts.repairFails) return { ok: false, execution: null, error: 'repair_failed' }
			return { ok: true, execution: failingExec() }
		},
		handoff: async (i: { key: string; detail?: string }) => {
			handoffs.push(`${i.key}:${i.detail ?? ''}`)
			if (opts.handoffFails) return { ok: false, execution: null, error: 'handoff_failed' }
			return { ok: true, execution: failingExec() }
		},
		resume: async () => ({ ok: true, execution: failingExec() }),
	}
	const runner = new DeliveryRunnerService(prisma as never, tools as never, timelines as never, execution as never)
	const tick = () => runner.tick({ sessionId: 's1', userId: 'u1', nodeId: 'anchor' })
	const storedExecution = (): DeliveryExecution =>
		(JSON.parse(session.canvasData) as typeof canvas).nodes.find((n) => n.id === 'anchor')!.data[DELIVERY_EXECUTION_KEY] as DeliveryExecution
	return { runner, tick, editCalls, advances, repairs, handoffs, storedExecution, execution, timelines, prisma }
}

describe('G-2 · degrade 执行通路（AC-G2-d/f/g/h）', () => {
	it('AC-G2-d happy：degrade ⇒ set_export(720p) + request_render + repair(render) + detail 标注 + 不交回', async () => {
		const d = fakeDeps()
		const r = await d.tick()
		expect(r.ok).toBe(true)
		expect(r.repair?.kind).toBe('degrade')
		expect(d.editCalls.map((c) => c.ops)).toContainEqual([{ op: 'set_export', resolution: '720p' }])
		expect(d.editCalls.map((c) => c.ops)).toContainEqual([{ op: 'request_render' }])
		expect(d.repairs).toEqual(['render'])
		expect(d.handoffs).toEqual([])
		const marked = d.advances.find((a) => a.detail?.includes('degraded:720p'))
		expect(marked, '步 detail 必须带降级标注').toBeDefined()
	})

	it('AC-G2-gate · 重试未耗尽（repair#1）⇒ 首次失败走正常 retry_render，不降级（不在首次就降）', async () => {
		const d = fakeDeps({ repairCount: 1 })
		const r = await d.tick()
		expect(r.ok).toBe(true)
		expect(r.repair?.kind).toBe('repair')
		// 不降级：既不改写 export，也不写 degraded 标注
		expect(d.editCalls.some((c) => c.ops.some((op) => (op as { op?: string }).op === 'set_export'))).toBe(false)
		expect(d.advances.some((a) => a.detail?.includes('degraded:720p'))).toBe(false)
		// 走的是修复路径（prepare/request_render 后下一 tick 正常重试）
		expect(d.repairs).toEqual(['render'])
	})

	it('AC-G2-f 720p 草稿 ⇒ 不降级、不改写 export（重试仍可走，无更低档可降）', async () => {
		const d = fakeDeps({ resolution: '720p' })
		const r = await d.tick()
		expect(r.repair?.kind).not.toBe('degrade')
		expect(d.editCalls.filter((c) => c.ops.some((op) => (op as { op?: string }).op === 'set_export'))).toEqual([])
		// 720p 下可继续正常 retry_render（无更低档，但不阻止已有的重试能力）
		expect(d.handoffs).toEqual([])
	})

	it('AC-G2-g set_export 失败 ⇒ fail-closed（不 repair、不谎报、不交回）', async () => {
		const d = fakeDeps({ editFails: true })
		const r = await d.tick()
		expect(r.ok).toBe(false)
		expect(d.repairs).toEqual([])
		expect(d.handoffs).toEqual([])
	})

	it('AC-G2-g2 repair 失败 ⇒ fail-closed（不谎报成功）', async () => {
		const d = fakeDeps({ repairFails: true })
		const r = await d.tick()
		expect(r.ok).toBe(false)
		expect(d.handoffs).toEqual([])
	})

	it('AC-G2-h 降级标注在 rearm（stripRepairWindowMarks）后仍保留', () => {
		const handoffExec = failingExec({
			state: 'awaiting_user',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'render', status: 'failed', detail: '渲染超时 degraded:720p repair#1' },
			],
			handoff: {
				stepKey: 'render',
				stepStatus: 'failed',
				failureReason: '渲染超时',
				errorCode: 'unknown',
				repairOptions: [{
					kind: 'retry_render', label: '重试渲染', addsPayment: false,
					estimatedDuration: '秒级', expectedArtifact: '成片 mp4', reusePath: '执行器内部',
				}],
				autoTried: [],
			},
		})
		const rearmed = rearmDeliveryExecution(handoffExec, 'retry_render', '2026-01-01T00:00:05.000Z')
		expect(rearmed.ok).toBe(true)
		if (!rearmed.ok) return
		const step = rearmed.execution.steps.find((s) => s.key === 'render')!
		expect(step.detail).toContain('degraded:720p')
		expect(step.detail).not.toContain('repair#')
	})

	it('静态锁：runner service 仍 4 依赖（applyDegrade 不注入新服务）', () => {
		expect(DeliveryRunnerService.length).toBe(4)
		expect(DeliveryExecutionService).not.toBe(DeliveryRunnerService)
	})
})
