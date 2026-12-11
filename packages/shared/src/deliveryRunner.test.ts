import { describe, expect, it } from 'vitest'
import {
	DELIVERY_PLAN_VERSION,
	decideRunnerStep,
	deliveryExecutionSteps,
	exportMatches,
	exportWritebackOps,
	timelineTrimOps,
	type DeliveryExecutionStepKey,
	type DeliveryPlan,
} from './index'
import type { DeliveryExecution } from './deliveryExecution'
import type { RunnerInput } from './deliveryRunner'

/**
 * A4b-2 执行器纯逻辑层 · 验收锁（AC-B10..B14）。
 *
 * ⭐ 变异自检要点（见 scripts/a4b2-mutation-r2.py）：
 * - 「全齐 completed」改成「任一 completed」⇒ AC-B10 必红；
 * - export 写回判据去掉 ⇒ AC-B11 必红（2 个用例锁不同字段，防「条数×N」等价变异）；
 * - trim 口径（trims 空不产步）去掉 ⇒ AC-B12 必红；
 * - render 防重去掉 ⇒ AC-B13 必红；
 * - 授权范围过滤去掉 ⇒ AC-B14 必红。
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

const exec = (steps: DeliveryExecutionStepKey[], over: Partial<DeliveryExecution> = {}): DeliveryExecution => ({
	id: 'dexec:s1:abc',
	planDigest: 'abc',
	state: 'running',
	steps: steps.map((key) => ({ key, status: 'pending' })),
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	...over,
})

const input = (over: Partial<RunnerInput> = {}): RunnerInput => ({
	plan: plan(),
	execution: exec(['generate', 'timeline', 'render']),
	nodeStatuses: {},
	authorizedNodeIds: ['v1', 'v2'],
	...over,
})

describe('R4 事务对象 · draftNodeId', () => {
	it('startDeliveryExecution 不带 draftNodeId（延后产出，禁造数）', async () => {
		const { startDeliveryExecution } = await import('./deliveryExecution')
		const ex = startDeliveryExecution(plan(), 'abc', '2026-01-01T00:00:00.000Z', 's1')
		expect(ex.draftNodeId).toBeUndefined()
	})

	it('draftNodeId 可写入事务且不影响步骤表', () => {
		const ex = exec(['generate', 'timeline', 'render'], { draftNodeId: 'vt_1' })
		expect(ex.draftNodeId).toBe('vt_1')
		expect(ex.steps.map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
	})
})

describe('AC-B12 · trims 口径锁（空不产步）', () => {
	it('trims 为空 ⇒ 步骤表不含 trim', () => {
		expect(deliveryExecutionSteps(plan()).map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
	})

	it('trims 非空 ⇒ 步骤表含 trim，且位于 timeline 与 render 之间', () => {
		const p = plan({ timeline: { ...plan().timeline, trims: [{ nodeId: 'v1', sourceInSec: 1, sourceOutSec: 3 }] } })
		expect(deliveryExecutionSteps(p).map((s) => s.key)).toEqual(['generate', 'timeline', 'trim', 'render'])
	})

	it('timelineTrimOps 逐字段 camelCase → snake_case 映射', () => {
		const p = plan({ timeline: { ...plan().timeline, trims: [{ nodeId: 'v1', sourceInSec: 1, sourceOutSec: 3 }] } })
		expect(timelineTrimOps(p)).toEqual([{ op: 'trim', node_id: 'v1', source_in_sec: 1, source_out_sec: 3 }])
	})
})

describe('AC-B10 · generate 终态判定', () => {
	it('全部 clip completed ⇒ done', () => {
		expect(decideRunnerStep(input({ nodeStatuses: { v1: 'completed', v2: 'completed' } }))).toEqual({
			kind: 'advance',
			step: 'generate',
			status: 'done',
		})
	})

	it('只有一个 completed ⇒ 不 done（可变量传导：另一个未启动的仍被派发）', () => {
		const d = decideRunnerStep(input({ nodeStatuses: { v1: 'completed', v2: 'draft' } }))
		expect(d).toEqual({ kind: 'dispatch', step: 'generate', action: { type: 'generate', nodeIds: ['v2'] } })
	})

	it('任一 error ⇒ failed 且 detail 带节点 id', () => {
		const d = decideRunnerStep(input({ nodeStatuses: { v1: 'completed', v2: 'error' } }))
		expect(d).toEqual({ kind: 'advance', step: 'generate', status: 'failed', detail: '镜头节点生成失败:v2' })
	})

	it('fallback_pending 不算成功也不算失败（留在运行中）', () => {
		const d = decideRunnerStep(input({ nodeStatuses: { v1: 'completed', v2: 'fallback_pending' } }))
		expect(d.kind).toBe('noop')
	})

	it('缺 nodeId ⇒ failed（不造节点）', () => {
		const p = plan()
		p.clips[0] = { role: 's1', durationSec: 5, modelKey: 'm1' }
		expect(decideRunnerStep(input({ plan: p }))).toEqual({
			kind: 'advance',
			step: 'generate',
			status: 'failed',
			detail: '缺少镜头节点 id',
		})
	})
})

describe('AC-B14 · 授权范围过滤', () => {
	it('范围外节点即使待生成也不派发', () => {
		expect(decideRunnerStep(input({ authorizedNodeIds: [] })).kind).toBe('noop')
	})

	it('范围内未启动节点被派发', () => {
		expect(decideRunnerStep(input())).toEqual({
			kind: 'dispatch',
			step: 'generate',
			action: { type: 'generate', nodeIds: ['v1', 'v2'] },
		})
	})

	it('可变量传导：同一批节点，授权集合从空变为全 ⇒ noop 变 dispatch', () => {
		const base = input({ authorizedNodeIds: [] })
		expect(decideRunnerStep(base).kind).toBe('noop')
		expect(decideRunnerStep({ ...base, authorizedNodeIds: ['v1', 'v2'] }).kind).toBe('dispatch')
	})
})

describe('AC-B11 · export 写回清单', () => {
	it('exportWritebackOps 逐字段写入 set_export（含 keep_full_audio_tail）', () => {
		expect(exportWritebackOps(plan().timeline.export)).toEqual([
			{
				op: 'set_export',
				file_name: 'f.mp4',
				resolution: '720p',
				format: 'mp4',
				volume: 0.8,
				muted: true,
				keep_full_audio_tail: false,
			},
		])
	})

	it('exportMatches 逐字段比对：volume 不同 ⇒ false', () => {
		expect(exportMatches(plan().timeline.export, { ...plan().timeline.export, volume: 1 })).toBe(false)
	})

	it('exportMatches 逐字段比对：keepFullAudioTail 不同 ⇒ false', () => {
		expect(exportMatches(plan().timeline.export, { ...plan().timeline.export, keepFullAudioTail: true })).toBe(false)
	})

	it('exportMatches 全字段相同 ⇒ true；缺失 ⇒ false', () => {
		expect(exportMatches(plan().timeline.export, plan().timeline.export)).toBe(true)
		expect(exportMatches(plan().timeline.export, undefined)).toBe(false)
	})
})

describe('timeline 步', () => {
	it('首次无草稿 ⇒ dispatch timeline_create', () => {
		expect(decideRunnerStep(input({ execution: exec(['generate', 'timeline', 'render'], { steps: [{ key: 'generate', status: 'done' }, { key: 'timeline', status: 'pending' }, { key: 'render', status: 'pending' }] }) }))).toEqual({
			kind: 'dispatch',
			step: 'timeline',
			action: { type: 'timeline_create' },
		})
	})

	it('已有 draftNodeId 且 export 未写回 ⇒ dispatch export_writeback', () => {
		const d = decideRunnerStep(
			input({
				execution: exec(['generate', 'timeline', 'render'], {
					draftNodeId: 'vt_1',
					steps: [{ key: 'generate', status: 'done' }, { key: 'timeline', status: 'pending' }, { key: 'render', status: 'pending' }],
				}),
				draft: { nodeId: 'vt_1', status: 'draft', renderQueued: false, exportSnapshot: { ...plan().timeline.export, volume: 1 } },
			}),
		)
		expect(d).toEqual({
			kind: 'dispatch',
			step: 'timeline',
			action: { type: 'export_writeback', nodeId: 'vt_1', export: plan().timeline.export },
		})
	})

	it('已有 draftNodeId 且 export 已写回 ⇒ advance done', () => {
		const d = decideRunnerStep(
			input({
				execution: exec(['generate', 'timeline', 'render'], {
					draftNodeId: 'vt_1',
					steps: [{ key: 'generate', status: 'done' }, { key: 'timeline', status: 'pending' }, { key: 'render', status: 'pending' }],
				}),
				draft: { nodeId: 'vt_1', status: 'draft', renderQueued: false, exportSnapshot: plan().timeline.export },
			}),
		)
		expect(d).toEqual({ kind: 'advance', step: 'timeline', status: 'done' })
	})
})

describe('AC-B13 · render 防重与前置 propose', () => {
	const renderExec = () =>
		exec(['generate', 'render'], {
			draftNodeId: 'vt_1',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'render', status: 'pending' },
			],
		})

	it('已有 queued render 记录 ⇒ noop（不重复排队）', () => {
		expect(
			decideRunnerStep(
				input({
					execution: renderExec(),
					draft: { nodeId: 'vt_1', status: 'pending_confirm', proposalKind: 'video_timeline_render', renderQueued: true },
				}),
			),
		).toEqual({ kind: 'noop' })
	})

	it('草稿非 pending_confirm ⇒ 先 render_propose', () => {
		expect(
			decideRunnerStep(
				input({ execution: renderExec(), draft: { nodeId: 'vt_1', status: 'draft', renderQueued: false } }),
			),
		).toEqual({ kind: 'dispatch', step: 'render', action: { type: 'render_propose', nodeId: 'vt_1' } })
	})

	it('proposalKind 缺失 ⇒ 先 render_propose（渲染端点会自动拒绝）', () => {
		expect(
			decideRunnerStep(
				input({ execution: renderExec(), draft: { nodeId: 'vt_1', status: 'pending_confirm', renderQueued: false } }),
			),
		).toEqual({ kind: 'dispatch', step: 'render', action: { type: 'render_propose', nodeId: 'vt_1' } })
	})

	it('双 gate 齐且未排队 ⇒ dispatch render', () => {
		expect(
			decideRunnerStep(
				input({
					execution: renderExec(),
					draft: { nodeId: 'vt_1', status: 'pending_confirm', proposalKind: 'video_timeline_render', renderQueued: false },
				}),
			),
		).toEqual({ kind: 'dispatch', step: 'render', action: { type: 'render', nodeId: 'vt_1' } })
	})

	it('草稿 completed ⇒ render done（事务全齐⇒completed 由 A4b-1 完成）', () => {
		expect(
			decideRunnerStep(input({ execution: renderExec(), draft: { nodeId: 'vt_1', status: 'completed', renderQueued: false } })),
		).toEqual({ kind: 'advance', step: 'render', status: 'done' })
	})

	it('草稿 failed ⇒ render failed', () => {
		expect(
			decideRunnerStep(input({ execution: renderExec(), draft: { nodeId: 'vt_1', status: 'failed', renderQueued: false } })),
		).toEqual({ kind: 'advance', step: 'render', status: 'failed', detail: '渲染失败:vt_1' })
	})
})

describe('终态与 noop', () => {
	it('事务非 running ⇒ noop', () => {
		expect(decideRunnerStep(input({ execution: exec(['generate'], { state: 'completed' }) }))).toEqual({ kind: 'noop' })
		expect(decideRunnerStep(input({ execution: exec(['generate'], { state: 'needs_repair' }) }))).toEqual({ kind: 'noop' })
	})

	it('无待办步骤 ⇒ noop', () => {
		expect(decideRunnerStep(input({ execution: exec([]) }))).toEqual({ kind: 'noop' })
	})
})
