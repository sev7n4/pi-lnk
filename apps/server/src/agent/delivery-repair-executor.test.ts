import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
	DELIVERY_PLAN_VERSION,
	deliveryPlanDigest,
	ensureRepairAt,
	handoffDeliveryExecution,
	repairDeliveryExecution,
	type DeliveryExecution,
	type DeliveryPlan,
	type RepairHandoff,
} from '@lnkpi/shared'
import { DELIVERY_EXECUTION_KEY } from './delivery-execution.service'
import { DeliveryRunnerService, buildRepairContext } from './delivery-runner.service'

/**
 * A2-2 交付事务自愈执行器（服务端接线）。
 *
 * 规格：2026-12-12-delivery-repair-executor-design.md（AC-D1~D16）。
 *
 * ⭐ 锁的是**服务端 IO 层的接线**（不是重测 shared 纯函数）：
 * - A1 resume 不适用时 ⇒ 进入自愈判定（AC-D1 / AC-D2）；
 * - 三段执行序：预判 → prepare → 判定（AC-D3 / AC-D4 / AC-D6 / AC-D14）；
 * - 交回迁移落库（AC-D9 / AC-D13）；
 * - 计数与时长标记（AC-D5）。
 *
 * ⭐ 替身必须**忠实落盘**（真实 `repair`/`handoff` 都写回 `node.data.deliveryExecution`）
 * ⇒ 否则第二 tick 读到的仍是旧事务 ⇒ 测的是替身缺陷，不是产品行为。
 */

const plan = (over: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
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
		export: { fileName: 'f.mp4', resolution: '720p', format: 'mp4', volume: 0.8, muted: true, keepFullAudioTail: false },
	},
	budget: {},
	repairPolicy: 'auto_then_ask',
	...over,
})

type StepKey = DeliveryExecution['steps'][number]['key']

const execWith = (failedKey: StepKey, over: Partial<DeliveryExecution> = {}): DeliveryExecution => {
	const base: Record<StepKey, { key: StepKey; status: 'done' | 'failed' | 'pending'; detail?: string }> = {
		generate: { key: 'generate', status: 'done' },
		timeline: { key: 'timeline', status: 'done' },
		trim: { key: 'trim', status: 'done' },
		render: { key: 'render', status: 'done' },
	}
	base[failedKey] = { key: failedKey, status: 'failed', detail: 'boom' }
	return {
		id: 'dexec:1',
		planDigest: deliveryPlanDigest(plan()),
		state: 'needs_repair',
		steps: [base.generate, base.timeline, base.trim, base.render],
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...over,
	}
}

type Node = { id: string; type: string; data: Record<string, unknown> }

type Deps = ReturnType<typeof fakeDeps>

function fakeDeps(opts: {
	nodes: Node[]
	editOk?: boolean
	editError?: string
}) {
	const canvas = { nodes: opts.nodes, edges: [] as Array<{ id: string; source: string; target: string }> }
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
	const editCalls: Array<{ nodeId: string; ops: unknown[] }> = []
	const renderCalls: string[] = []
	const timelines = {
		create: async () => ({ ok: true, data: { nodeId: 'vt_1' } }),
		edit: async (i: { nodeId: string; ops: unknown[] }) => {
			editCalls.push({ nodeId: i.nodeId, ops: i.ops })
			if (opts.editOk === false) return { ok: false, error: opts.editError ?? 'edit_failed' }
			return { ok: true }
		},
		render: async (i: { nodeId: string }) => {
			renderCalls.push(i.nodeId)
			return { ok: true, data: { generationRecordId: 'gen_render' } }
		},
	}
	const advances: Array<{ key: string; status: string; detail?: string }> = []
	const repairs: Array<{ key: string }> = []
	const handoffs: Array<{ key: string; detail?: string }> = []

	const readExec = (): DeliveryExecution | undefined => {
		const parsed = JSON.parse(session.canvasData) as typeof canvas
		const node = parsed.nodes.find((n) => n.id === 'anchor')
		return node?.data[DELIVERY_EXECUTION_KEY] as DeliveryExecution | undefined
	}
	const writeExec = (next: DeliveryExecution) => {
		const parsed = JSON.parse(session.canvasData) as typeof canvas
		const node = parsed.nodes.find((n) => n.id === 'anchor')
		if (node) node.data[DELIVERY_EXECUTION_KEY] = next
		session.canvasData = JSON.stringify(parsed)
	}

	const execution = {
		advance: async (i: { key: string; status: string; detail?: string }) => {
			advances.push(i)
			const current = readExec()
			if (current) {
				// ⚠️⚠️ 替身必须**忠实实现**真实 `failDeliveryExecution` 的**合并**语义：
				// 计数标记（`resume#N`/`repair#N`）与时间戳标记（`repairAt=`）都要跨失败保留
				// ⇒ 若替身直接覆盖 detail ⇒ 计数归零 ⇒ 测的是**替身缺陷**，不是产品行为。
				const steps = current.steps.map((s) => {
					if (s.key !== i.key) return s
					const previous = s.detail ?? ''
					const incoming = i.detail ?? ''
					const markers = previous.match(/(?:resume|repair)#\d+|repairAt=\S+/g) ?? []
					const kept = markers.filter((m) => !incoming.includes(m))
					const merged = kept.length > 0 ? [incoming, ...kept].join(' ').trim() : incoming
					return { key: s.key, status: i.status as never, ...(merged ? { detail: merged } : {}) }
				})
				writeExec({
					...current,
					steps,
					state: i.status === 'failed' ? 'needs_repair' : current.state,
				})
			}
			return { ok: true, execution: current ?? null }
		},
		resume: async () => ({ ok: true, execution: readExec() ?? null }),
		// ⭐ 忠实实现：与真实服务同源（真实 repair() 内含 ensureRepairAt + repairDeliveryExecution）
		// ⚠️⚠️ **`ensureRepairAt` 必须用 shared 的同一份实现**（不得在替身里重写）：
		// 替身重写 ⇒ 与生产**漂移** ⇒ 「去掉幂等」这类变异**测不出来** ⇒ 判据假绿
		// （本轮变异自检 M4 实证：替身重写 ⇒ 变异后仍全绿）。
		repair: async (i: { key: string }) => {
			repairs.push(i)
			const current = readExec()
			if (!current) return { ok: false, execution: null, error: 'no_execution' }
			const now = new Date().toISOString()
			const stamped = ensureRepairAt(current, i.key as StepKey, now)
			const next = repairDeliveryExecution(stamped, i.key as StepKey, now)
			if (next === stamped || next === current) return { ok: false, execution: current, error: 'repair_rejected' }
			writeExec(next)
			return { ok: true, execution: next }
		},
		handoff: async (i: { key: string; detail?: string; handoff?: RepairHandoff }) => {
			handoffs.push(i)
			const current = readExec()
			if (!current) return { ok: false, execution: null, error: 'no_execution' }
			// ⭐ 忠实实现真实服务：交回件挂在事务上（`handoff` 字段）⇒ 与 state 同生命周期
			const withHandoff: DeliveryExecution = i.handoff ? { ...current, handoff: i.handoff } : current
			const next = handoffDeliveryExecution(withHandoff, i.key as StepKey, i.detail, new Date().toISOString())
			if (next === withHandoff) return { ok: false, execution: current, error: 'handoff_rejected' }
			writeExec(next)
			return { ok: true, execution: next }
		},
	}
	const runner = new DeliveryRunnerService(prisma as never, tools as never, timelines as never, execution as never)
	const tick = () => runner.tick({ sessionId: 's1', userId: 'u1', nodeId: 'anchor' })
	return { runner, tick, starts, editCalls, renderCalls, advances, repairs, handoffs, readExec }
}

const anchorNode = (execValue: DeliveryExecution, p = plan(), extra: Record<string, unknown> = {}): Node => ({
	id: 'anchor',
	type: 'video',
	data: { status: 'pending_confirm', deliveryPlan: p, [DELIVERY_EXECUTION_KEY]: execValue, ...extra },
})
const draftNode = (status: string, proposalKind?: string): Node => ({
	id: 'vt_1',
	type: 'video_timeline',
	data: { status, ...(proposalKind ? { proposalKind } : {}) },
})
const clipNode = (id: string, status = 'completed'): Node => ({ id, type: 'video', data: { status } })

const countOf = (exec: DeliveryExecution | undefined): number => {
	if (!exec) return 0
	let total = 0
	for (const s of exec.steps) {
		const m = /repair#(\d+)/g
		let hit: RegExpExecArray | null
		while ((hit = m.exec(s.detail ?? '')) !== null) total += Number(hit[1])
	}
	return total
}

/** 去掉块注释与行注释，只留**可执行代码**（静态断言必须排除注释）。 */
function stripComments(src: string): string {
	return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('A2-2 · 交付事务自愈执行器接线', () => {
	it('AC-D2：失败步是 render（A1 不适用）⇒ 进入自愈路径并重置失败步', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')] })
		const r = await d.tick()
		// ⭐ 草稿处于失败终态 ⇒ prepare 必须重置（与既有 render_propose 同 ops）
		expect(d.editCalls).toContainEqual(
			expect.objectContaining({ nodeId: 'vt_1', ops: [{ op: 'request_render' }] }),
		)
		// ⭐ 失败步被重置为可执行态（下一 tick 由既有 decideRunnerStep 推进）
		expect(d.repairs).toContainEqual(expect.objectContaining({ key: 'render' }))
		expect(r.ok).toBe(true)
	})

	it('AC-D3：prepare 重置后产出正向证据（reset_draft_status）⇒ 判定为可自动修复', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		expect(d.repairs.length).toBe(1)
		expect(d.handoffs).toEqual([])
	})

	it('AC-D4：草稿已就绪（pending_confirm + video_timeline_render）⇒ 不重复重置（epoch 不徒增）', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('pending_confirm', 'video_timeline_render'), clipNode('v1')] })
		await d.tick()
		expect(d.editCalls).toEqual([])
		expect(d.repairs).toContainEqual(expect.objectContaining({ key: 'render' }))
	})

	it('AC-D6 ⭐ 接线断言：已达次数上界（repair#3）⇒ 零派发 + 计数未增 + 事务转 awaiting_user', async () => {
		const e = execWith('render', {
			draftNodeId: 'vt_1',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'trim', status: 'done' },
				{ key: 'render', status: 'failed', detail: 'boom repair#3' },
			],
		})
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		expect(d.repairs).toEqual([])
		expect(d.editCalls).toEqual([])
		expect(countOf(d.readExec())).toBe(3)
		expect(d.readExec()?.state).toBe('awaiting_user')
	})

	it('AC-D14 ⭐ 计数绝不突破 REPAIR_MAX_COUNT（预判必须在上界处收口）', async () => {
		const e = execWith('render', {
			draftNodeId: 'vt_1',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'trim', status: 'done' },
				{ key: 'render', status: 'failed', detail: 'boom repair#3' },
			],
		})
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		expect(countOf(d.readExec())).toBeLessThanOrEqual(3)
		expect(countOf(d.readExec())).toBe(3)
		// ⭐⭐ **零 prepare 调用**（这是「预判段」存在的唯一理由）：
		// 上界已满时若仍执行 prepare ⇒ 草稿被重置（epoch 徒增）+ prepare 再失败 ⇒ 计数变 4
		// ⇒ **上界被突破**。⇒ 断言草稿**根本没被碰过**。
		expect(d.editCalls).toEqual([])
		expect(d.readExec()?.state).toBe('awaiting_user')
	})

	it('AC-D4 ⭐ prepare 重置失败 ⇒ 零 repair 动作派发（步必须保持 failed）', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')], editOk: false })
		await d.tick()
		// ⭐ 重置失败 ⇒ 步**必须仍是 failed** ⇒ 下一 tick 的 `decideRunnerStep` 不会误派发 retry_render
		const step = d.readExec()?.steps.find((s) => s.key === 'render')
		expect(step?.status).toBe('failed')
		// ⭐ 零动作派发（自动路径不派发任何 render/generate）
		expect(d.renderCalls).toEqual([])
		expect(d.starts).toEqual([])
	})

	it('AC-D13 ⭐ prepare 失败必须消耗一次计数（否则无限循环 + 上界失效）', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')], editOk: false })
		await d.tick()
		// 重置失败 ⇒ 记一次失败尝试（计数 +1）
		expect(countOf(d.readExec())).toBe(1)
		// 且不得派发任何修复动作（前置未达成 ⇒ 不进 retry_render）
		expect(d.renderCalls).toEqual([])
	})

	it('AC-D5 ⭐ repairAt= 只写一次且执行修复后确实存在', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		const detail = d.readExec()?.steps.find((s) => s.key === 'render')?.detail ?? ''
		expect(detail).toContain('repairAt=')
		expect(detail.match(/repairAt=/g)?.length ?? 0).toBe(1)
	})

	it('AC-D5 ⭐ repairAt= 连续两次失败后仍只写一次（否则起点被刷新 ⇒ 总时长上界永不触发）', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')], editOk: false })
		await d.tick()
		// 第二 tick：步仍是 failed ⇒ 再次进 A2 ⇒ 再次 prepare（再次失败）
		await d.tick()
		const detail = d.readExec()?.steps.find((s) => s.key === 'render')?.detail ?? ''
		expect(detail.match(/repairAt=/g)?.length ?? 0).toBe(1)
		// 计数随失败递增（两次 ⇒ 2）
		expect(countOf(d.readExec())).toBe(2)
	})

	it('D-R4 ⭐ repairAt= 必须跨失败保留（否则总时长起点重置 ⇒ 总时长上界永不触发）', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')], editOk: false })
		await d.tick()
		const detail = d.readExec()?.steps.find((s) => s.key === 'render')?.detail ?? ''
		// prepare 失败 ⇒ 记一次计数 + 标记步失败 ⇒ repairAt= 必须仍在
		expect(detail).toContain('prepare_failed')
		expect(detail).toContain('repairAt=')
	})

	it('AC-D7 ⭐ 自动路径不得发起付费生成（generate 步失败 ⇒ 交回，不自动重试 generate）', async () => {
		const e = execWith('generate')
		const d = fakeDeps({ nodes: [anchorNode(e), clipNode('v1', 'failed')] })
		await d.tick()
		expect(d.starts).toEqual([])
		expect(d.repairs).toEqual([])
		// ⭐⭐ S-13 / AC-D17：`generate` 步**不在 A2 的域**（唯一候选 `resubmit_generate` 付费）
		// ⇒ A2 既不修复、**也不交回** ⇒ 事务留在 `needs_repair`
		// ⇒ ⛔ 若这里交回 ⇒ A1 的复活路径被永久关闭（`decideRunnerResume` 只认 `needs_repair`）
		// ⇒ 用户手动重试成功后事务永远停在 `awaiting_user` ⇒ 交付永远不完成。
		expect(d.handoffs).toEqual([])
		expect(d.readExec()?.state).toBe('needs_repair')
	})

	it('AC-D9：awaiting_user 态 ⇒ 不派发任何动作、不消耗计数', async () => {
		const e = execWith('render', { draftNodeId: 'vt_1', state: 'awaiting_user' })
		const d = fakeDeps({ nodes: [anchorNode(e), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		expect(d.repairs).toEqual([])
		expect(d.handoffs).toEqual([])
		expect(d.editCalls).toEqual([])
		expect(countOf(d.readExec())).toBe(0)
	})

	it('AC-D1 ⭐ A1 resume 命中时零动作续跑 ⇒ 不走自愈路径', async () => {
		const e = execWith('generate')
		const d = fakeDeps({ nodes: [anchorNode(e), clipNode('v1'), clipNode('v1', 'completed')] })
		await d.tick()
		// A1 恢复（generate 全齐 completed）⇒ 不进自愈
		expect(d.repairs).toEqual([])
		expect(d.handoffs).toEqual([])
	})

	it('ask_only 策略 ⇒ 直接交回（不执行任何自动动作）', async () => {
		const p = plan({ repairPolicy: 'ask_only' })
		// ⚠️ 指纹必须与该 plan 一致 ⇒ 否则 tick 在进 A2 之前就 `plan_changed` 短路了
		const e = execWith('render', { draftNodeId: 'vt_1', planDigest: deliveryPlanDigest(p) })
		const d = fakeDeps({ nodes: [anchorNode(e, p), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		expect(d.repairs).toEqual([])
		expect(d.editCalls).toEqual([])
		expect(d.readExec()?.state).toBe('awaiting_user')
	})

	it('AC-D11 ⭐ 交回件落库：repairOptions 非空 + 每项带代价标注（前端 A2-3 的唯一数据源）', async () => {
		const p = plan({ repairPolicy: 'ask_only' })
		const e = execWith('render', { draftNodeId: 'vt_1', planDigest: deliveryPlanDigest(p) })
		const d = fakeDeps({ nodes: [anchorNode(e, p), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		const handoff = d.readExec()?.handoff
		// ⭐ 结构化交回件必须**落库**（不是只在内存里传给前端）
		// ⇒ 否则刷新页面后修复卡片消失 ⇒ 用户选完没人推进（AC-C18 失效）
		expect(handoff).toBeTruthy()
		expect(handoff!.stepKey).toBe('render')
		expect(handoff!.repairOptions.length).toBeGreaterThan(0)
		// ⭐ 每项必须带代价标注（用户点之前要知道要花多少 / 多久 / 得到什么）
		for (const opt of handoff!.repairOptions) {
			expect(typeof opt.addsPayment).toBe('boolean')
			expect(opt.estimatedDuration.length).toBeGreaterThan(0)
			expect(opt.expectedArtifact.length).toBeGreaterThan(0)
			expect(opt.reusePath.length).toBeGreaterThan(0)
		}
		// ⭐ 交回件的失败原因来自失败步的 detail
		expect(handoff!.failureReason).toBe('boom')
		expect(handoff!.errorCode).toBe('unknown')
		expect(Array.isArray(handoff!.autoTried)).toBe(true)
	})

	it('AC-D11 ⭐ 修复后交回件必须被清除（不得与「正在自动修复」并存 ⇒ 两个真相源）', async () => {
		const p = plan({ repairPolicy: 'ask_only' })
		const e = execWith('render', { draftNodeId: 'vt_1', planDigest: deliveryPlanDigest(p) })
		const d = fakeDeps({ nodes: [anchorNode(e, p), draftNode('failed'), clipNode('v1')] })
		await d.tick()
		expect(d.readExec()?.handoff).toBeTruthy()
		// 手工把事务放回 needs_repair 并清掉策略（模拟用户点完卡片后重新进入自动路径）
		const current = d.readExec()!
		d.readExec()!.state = 'needs_repair'
		const e2: DeliveryExecution = { ...current, state: 'needs_repair', planDigest: deliveryPlanDigest(plan()) }
		const d2 = fakeDeps({ nodes: [anchorNode(e2), draftNode('failed'), clipNode('v1')] })
		await d2.tick()
		expect(d2.readExec()?.state).toBe('running')
		expect(d2.readExec()?.handoff).toBeUndefined()
	})

	it('AC-D16 ⭐ D-2 选项：有素材时交回件含 degrade_content；无素材时不含', async () => {
		const p = plan({ repairPolicy: 'ask_only' })
		const e = execWith('render', { draftNodeId: 'vt_1', planDigest: deliveryPlanDigest(p) })
		// 场景一：画布上存在**其它** completed 生成节点（不在 plan.clips[].nodeId 里）⇒ 有素材
		const withMaterial = fakeDeps({
			nodes: [anchorNode(e, p), draftNode('failed'), clipNode('v1'), clipNode('v9')],
		})
		await withMaterial.tick()
		const opts1 = withMaterial.readExec()?.handoff?.repairOptions ?? []
		expect(opts1.map((o) => o.kind)).toContain('degrade_content')
		// 场景二：只有本事务自己的 clip ⇒ 无素材 ⇒ D-2 选项不得出现
		const noMaterial = fakeDeps({ nodes: [anchorNode(e, p), draftNode('failed'), clipNode('v1')] })
		await noMaterial.tick()
		const opts2 = noMaterial.readExec()?.handoff?.repairOptions ?? []
		expect(opts2.map((o) => o.kind)).not.toContain('degrade_content')
		// ⭐ 即便无素材，交回件也**不得为空**（空交回 ⇒ 用户无从下手 ⇒ AC-C8 失败）
		expect(opts2.length).toBeGreaterThan(0)
	})
})

/**
 * ⭐⭐ AC-D15：`RepairContext` **16 字段的产出方逐条落地**（规格 §2.6 / S-9）。
 *
 * ⚠️ 为什么必须**逐字段断言**而不是「跑过了」：
 * ctx 的任一字段拿不到可靠来源 ⇒ 就得**自造口径** ⇒ 判据失效
 * （最危险是 `stepInFlight`——单飞锁的**唯一输入**⇒ 恒传 false ⇒ 防线形同虚设）。
 */
describe('A2-2 · RepairContext 16 字段产出表（AC-D15）', () => {
	const canvasOf = (nodes: Array<{ id: string; type?: string; data: Record<string, unknown> }>) => ({
		nodes: nodes.map((n) => ({ type: 'video', ...n })),
		edges: [] as Array<{ id: string; source: string; target: string }>,
	})

	it('逐字段：默认计划（auto_then_ask）+ 无 repairAt + 恒 false 的 stepInFlight', () => {
		const p = plan()
		const e = execWith('render', { draftNodeId: 'vt_1' })
		const ctx = buildRepairContext(
			p,
			e,
			canvasOf([{ id: 'v1', data: { status: 'completed' } }]),
			{ nodeId: 'vt_1', status: 'failed', renderQueued: false },
		)
		expect(ctx.exec).toBe(e)
		expect(ctx.plan).toBe(p)
		// policy 缺省 auto_then_ask（**不猜**）
		expect(ctx.policy).toBe('auto_then_ask')
		// currentPlanDigest 用**既有** deliveryPlanDigest（禁自造指纹口径）
		expect(ctx.currentPlanDigest).toBe(deliveryPlanDigest(p))
		expect(Number.isFinite(Date.parse(ctx.now))).toBe(true)
		// 无 repairAt ⇒ 累计时长 0（总时长闸此刻不生效，符合语义）
		expect(ctx.autoElapsedMs).toBe(0)
		// ⭐ 不观测单次动作起点 ⇒ 不造第二处计时口径
		expect(ctx.singleActionStartedAt).toBeUndefined()
		// ⭐ stepInFlight 恒 false（三重保险，见 buildRepairContext 的注释）
		expect(ctx.stepInFlight).toBe(false)
		expect(ctx.renderQueued).toBe(false)
		// 只有本事务自己的 clip ⇒ 无素材
		expect(ctx.fallbackMaterialAvailable).toBe(false)
		// ⭐ 恒 undefined ⇒ A2-1 的降级分支自然不可达（规格 §2.3）
		expect(ctx.degradableSpec).toBeUndefined()
		expect(ctx.draftNodeId).toBe('vt_1')
		expect(ctx.failureReason).toBe('boom')
		expect(ctx.errorCode).toBe('unknown')
		expect(ctx.autoTried).toEqual([])
	})

	it('逐字段：ask_only 策略 / renderQueued=true / 有其它素材 / 已自动尝试过', () => {
		const p = plan({ repairPolicy: 'ask_only' })
		const e = execWith('render', {
			draftNodeId: 'vt_1',
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'trim', status: 'done' },
				{ key: 'render', status: 'failed', detail: 'boom repair#2' },
			],
		})
		const ctx = buildRepairContext(
			p,
			e,
			canvasOf([
				{ id: 'v1', data: { status: 'completed' } },
				{ id: 'v9', data: { status: 'completed' } },
			]),
			{ nodeId: 'vt_1', status: 'failed', renderQueued: true },
		)
		expect(ctx.policy).toBe('ask_only')
		expect(ctx.renderQueued).toBe(true)
		// 画布上有**其它** completed 生成节点 ⇒ 有素材（D-2 可用）
		expect(ctx.fallbackMaterialAvailable).toBe(true)
		// 已自动尝试过 ⇒ autoTried 有事实（动作 / 次数 / 结果）
		expect(ctx.autoTried).toEqual([{ action: 'retry_render', attempt: 2, result: 'failed' }])
	})

	it('AC-D15 ⭐ 静态断言：执行层不得自建第二份 `stepInFlight` 口径', () => {
		const code = stripComments(
			readFileSync(fileURLToPath(new URL('./delivery-runner.service.ts', import.meta.url)), 'utf8'),
		)
		// ⭐ `stepInFlight` 在执行层**只允许出现一次**（那一次必须是恒 false 的字面量）
		const hits = code.match(/stepInFlight/g) ?? []
		expect(hits).toHaveLength(1)
		expect(code).toMatch(/stepInFlight:\s*false/)
	})
})
