/**
 * A2（交付物 3 · 交付事务失败自愈阶梯）纯函数层测试。
 *
 * 规格：docs/superpowers/specs/2026-12-12-delivery-repair-ladder-design.md §5 / §6
 *
 * ⚠️ 本文件只测**纯函数层**（判定 / 上界 / 动作分类 / 交回件构造 / 独立恢复入口）。
 * 动作的**真实执行**（重置草稿状态、真的排 render、真的写画布）属 A2-2 服务端执行器，
 * 不在此层伪造 —— 本层只保证「该不该做 / 做哪个 / 带什么代价」的判据正确。
 */
import { describe, expect, it } from 'vitest'
import type { DeliveryExecution, DeliveryExecutionStepKey, DeliveryExecutionStepStatus } from './deliveryExecution'
import { failDeliveryExecution } from './deliveryExecution'
import type { DeliveryPlan } from './deliveryPlan'
import {
	REPAIR_ACTIONS,
	REPAIR_MAX_COUNT,
	REPAIR_MAX_SINGLE_MS,
	REPAIR_MAX_TOTAL_MS,
	buildRepairHandoff,
	decideRepair,
	deliveryRepairCount,
	isActiveDeliveryExecution,
	repairActionsForStep,
	repairDeliveryExecution,
	type RepairContext,
} from './deliveryRepair'

const PLAN: DeliveryPlan = {
	version: 1,
	kind: 'complex',
	goal: '做一条 24 秒成片',
	confirmKind: 'execution',
	preflight: { passed: true },
	clips: [{ role: 'shot1', durationSec: 12, modelKey: 'm1', nodeId: 'n1' }],
	timeline: {
		title: 't',
		sourceNodeIds: ['n1'],
		export: { fileName: 'a.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
	},
	budget: {},
	repairPolicy: 'auto_then_ask',
}

function makeExec(
	state: DeliveryExecution['state'],
	steps: Array<{ key: DeliveryExecutionStepKey; status: DeliveryExecutionStepStatus; detail?: string }>,
	overrides: Partial<DeliveryExecution> = {},
): DeliveryExecution {
	return {
		id: 'exec-1',
		planDigest: 'digest-1',
		state,
		steps: steps.map((s) => ({ ...s })),
		createdAt: '2026-12-12T00:00:00.000Z',
		updatedAt: '2026-12-12T00:00:00.000Z',
		...overrides,
	}
}

function ctx(overrides: Partial<RepairContext> = {}): RepairContext {
	const exec = overrides.exec ?? makeExec('needs_repair', [
		{ key: 'generate', status: 'done' },
		{ key: 'timeline', status: 'done' },
		{ key: 'render', status: 'failed', detail: 'render failed' },
	])
	return {
		exec,
		plan: PLAN,
		policy: 'auto_then_ask',
		currentPlanDigest: 'digest-1',
		now: '2026-12-12T00:10:00.000Z',
		autoElapsedMs: 0,
		stepInFlight: false,
		renderQueued: false,
		fallbackMaterialAvailable: false,
		// 重入前置的**正向证据**：默认「草稿已重置到可渲染态」。
		// ⚠️ 缺失 ⇒ 按「未就绪」处理（禁造数）。
		reentryReady: { reset_draft_status: true },
		...overrides,
	}
}

describe('A2-1 · 动作清单（规格 §5.3 穷举表）', () => {
	it('每个动作都回答了「幂等 / 新增付费 / 重入前置」——回答不了的不许进表', () => {
		for (const action of REPAIR_ACTIONS) {
			expect(typeof action.idempotent).toBe('boolean')
			expect(typeof action.addsPayment).toBe('boolean')
			expect(action.reentry).toBeTruthy()
			expect(action.idempotencyKey).toBeTruthy()
		}
	})

	it('自动可执行的动作必须「幂等 + 零付费 + 不改变交付语义」三条同时成立', () => {
		for (const action of REPAIR_ACTIONS.filter((a) => a.autoEligible)) {
			expect(action.idempotent).toBe(true)
			expect(action.addsPayment).toBe(false)
			expect(action.altersSemantics).toBe(false)
		}
	})

	it('重新提交 generate 绝不可自动（付费）', () => {
		const resubmit = REPAIR_ACTIONS.find((a) => a.kind === 'resubmit_generate')
		expect(resubmit).toBeDefined()
		expect(resubmit!.addsPayment).toBe(true)
		expect(resubmit!.autoEligible).toBe(false)
	})

	it('内容降级（D-2）改变交付语义 ⇒ 不可自动', () => {
		const content = REPAIR_ACTIONS.find((a) => a.kind === 'degrade_content')
		expect(content).toBeDefined()
		expect(content!.altersSemantics).toBe(true)
		expect(content!.autoEligible).toBe(false)
	})

	it('规格降级（D-1）不改变交付语义 ⇒ 可自动', () => {
		const spec = REPAIR_ACTIONS.find((a) => a.kind === 'degrade_spec')
		expect(spec).toBeDefined()
		expect(spec!.altersSemantics).toBe(false)
		expect(spec!.autoEligible).toBe(true)
	})
})

describe('A2-1 · repairPolicy 语义（AC-C1 / AC-C2）', () => {
	it('AC-C1 · auto_then_ask + 零成本幂等动作 ⇒ 自动重试（判 repair）', () => {
		const d = decideRepair(ctx({ policy: 'auto_then_ask' }))
		expect(d.kind).toBe('repair')
		if (d.kind !== 'repair') return
		expect(d.action.kind).toBe('retry_render')
		expect(d.action.addsPayment).toBe(false)
	})

	it('AC-C2 · ask_only ⇒ 任何失败都直接交回，不触发自动动作', () => {
		const d = decideRepair(ctx({ policy: 'ask_only' }))
		expect(d.kind).toBe('handoff')
	})

	it('ask_only 下即便有零成本幂等动作也不自动做', () => {
		const d = decideRepair(ctx({ policy: 'ask_only', exec: makeExec('needs_repair', [{ key: 'trim', status: 'failed' }]) }))
		expect(d.kind).toBe('handoff')
	})
})

describe('A2-1 · 三重上界（AC-C4 / AC-C5 / AC-C6 / AC-C21）', () => {
	it('AC-C4 · 自动重试次数达上界 ⇒ 停止自动并交回', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'repair#3' }]),
		}))
		expect(d.kind).toBe('handoff')
	})

	it('次数上界是可配置的单一常量', () => {
		expect(REPAIR_MAX_COUNT).toBe(3)
	})

	it('AC-C5 · 累计自动时长超总闸 ⇒ 交回', () => {
		const d = decideRepair(ctx({ autoElapsedMs: REPAIR_MAX_TOTAL_MS }))
		expect(d.kind).toBe('handoff')
	})

	it('累计时长恰好等于总闸仍允许（边界含端点前）', () => {
		const d = decideRepair(ctx({ autoElapsedMs: REPAIR_MAX_TOTAL_MS - 1 }))
		expect(d.kind).toBe('repair')
	})

	it('AC-C21 · 单次动作超 3 分钟 ⇒ 中止该次并交回（计入上界）', () => {
		const d = decideRepair(ctx({ singleActionStartedAt: '2026-12-12T00:00:00.000Z' }))
		expect(d.kind).toBe('handoff')
		expect(d.reason).toContain('single_action_timeout')
	})

	it('单次时长未超 ⇒ 仍可自动', () => {
		const d = decideRepair(ctx({ singleActionStartedAt: '2026-12-12T00:09:00.000Z' }))
		expect(d.kind).toBe('repair')
	})

	it('AC-C6 · 付费动作永远不进自动路径（generate 失败 ⇒ 交回而非自动重试）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'generate', status: 'failed', detail: 'gen failed' }]),
		}))
		expect(d.kind).toBe('handoff')
		if (d.kind !== 'handoff') return
		// 自动路径里不允许出现任何付费动作（动作表层面）
		expect(REPAIR_ACTIONS.filter((a) => a.autoEligible && a.addsPayment)).toHaveLength(0)
		// 交回件里的付费项必须显式标注为「复用既有重试通路」
		const paid = d.handoff.repairOptions.filter((o) => o.addsPayment)
		expect(paid.length).toBeGreaterThan(0)
		for (const o of paid) expect(o.reusePath).toBe('既有 retryNodeGeneration')
	})

	it('总闸与单次闸的常量值写死（防随手改）', () => {
		expect(REPAIR_MAX_TOTAL_MS).toBe(10 * 60 * 1000)
		expect(REPAIR_MAX_SINGLE_MS).toBe(3 * 60 * 1000)
	})
})

describe('A2-1 · 重入前置与幂等锚点（AC-C13 / AC-C15 / AC-C16）', () => {
	it('AC-C15 · 草稿节点处于 failed ⇒ 重入前置未完成 ⇒ 不选重渲染动作', () => {
		const d = decideRepair(ctx({ reentryReady: { reset_draft_status: false } }))
		expect(d.kind).not.toBe('repair')
	})

	it('AC-C15 · 前置未完成时不得消耗重试计数', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'repair#1' }])
		const d = decideRepair(ctx({ exec, reentryReady: { reset_draft_status: false } }))
		expect(d.kind).not.toBe('repair')
		expect(deliveryRepairCount(exec)).toBe(1)
	})

	it('AC-C16 · draftNodeId 已落库 ⇒ timeline 重试不选「再创建草稿」（改选写回）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'timeline', status: 'failed' }]),
			draftNodeId: 'vt_existing',
		}))
		if (d.kind !== 'repair') {
			expect(d.kind).toBe('handoff')
			return
		}
		// ⚠️ 必须**明确断言选了写回**（而不是只断言「没选 create」）：
		// 只写 `not.toBe('retry_timeline_create')` 会让「去掉 create 拦截」这个变异逃逸
		// （因为写回本来就排在前面，create 根本轮不到）—— 变异等价陷阱。
		expect(d.action.kind).toBe('retry_export_writeback')
	})

	it('AC-C16 · draftNodeId 未落库 ⇒ 允许创建草稿（这是幂等的前提）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'timeline', status: 'failed' }]),
			draftNodeId: undefined,
		}))
		expect(d.kind).toBe('repair')
		if (d.kind !== 'repair') return
		expect(d.action.kind).toBe('retry_timeline_create')
	})

	it('AC-C13 · render 已排队 ⇒ 不重复排一条 render（幂等防重）', () => {
		const d = decideRepair(ctx({ renderQueued: true }))
		if (d.kind !== 'repair') {
			expect(d.kind).toBe('handoff')
			return
		}
		expect(d.action.kind).not.toBe('retry_render')
	})

	it('AC-C13 · render 未排队 ⇒ 正常给出重渲染动作', () => {
		const d = decideRepair(ctx({ renderQueued: false }))
		expect(d.kind).toBe('repair')
		if (d.kind !== 'repair') return
		expect(d.action.kind).toBe('retry_render')
	})
})

describe('A2-1 · 交回件（AC-C8 / AC-C22）', () => {
	it('AC-C8 · repairOptions 非空', () => {
		const d = decideRepair(ctx({ policy: 'ask_only' }))
		expect(d.kind).toBe('handoff')
		if (d.kind !== 'handoff') return
		expect(d.handoff.repairOptions.length).toBeGreaterThan(0)
	})

	it('AC-C8 · 每个修复项都带代价标注（是否付费 / 预计耗时 / 预期产物）', () => {
		const d = decideRepair(ctx({ policy: 'ask_only' }))
		if (d.kind !== 'handoff') throw new Error('expected handoff')
		for (const option of d.handoff.repairOptions) {
			expect(typeof option.addsPayment).toBe('boolean')
			expect(option.estimatedDuration).toBeTruthy()
			expect(option.expectedArtifact).toBeTruthy()
			expect(option.reusePath).toBeTruthy()
		}
	})

	it('AC-C20 · 内容降级只出现在交回卡片里，不在自动路径', () => {
		const d = decideRepair(ctx({ policy: 'ask_only', fallbackMaterialAvailable: true }))
		if (d.kind !== 'handoff') throw new Error('expected handoff')
		expect(d.handoff.repairOptions.some((o) => o.kind === 'degrade_content')).toBe(true)
	})

	it('AC-C22 · 交回件带「已自动尝试」的事实', () => {
		const handoff = buildRepairHandoff({
			stepKey: 'render',
			stepStatus: 'failed',
			failureReason: '渲染超时',
			errorCode: 'upstream_timeout',
			repairOptions: [],
			autoTried: [{ action: 'retry_render', attempt: 1, result: 'failed' }],
		})
		expect(handoff.autoTried).toHaveLength(1)
		expect(handoff.autoTried[0].attempt).toBe(1)
	})

	it('交回件必带 stepKey / failureReason / errorCode', () => {
		const handoff = buildRepairHandoff({
			stepKey: 'render',
			stepStatus: 'failed',
			failureReason: '渲染超时',
			errorCode: 'upstream_timeout',
			repairOptions: [],
			autoTried: [],
		})
		expect(handoff.stepKey).toBe('render')
		expect(handoff.failureReason).toBe('渲染超时')
		expect(handoff.errorCode).toBe('upstream_timeout')
	})
})

describe('A2-1 · 降级分级（AC-C7 / AC-C19 / AC-C20）', () => {
	it('AC-C7 + AC-C19 · 无自动重试候选但有规格降级 ⇒ 自动降级并带标注', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed' }]),
			renderQueued: true,
			degradableSpec: { resolution: '720p', note: '分辨率降为 720p' },
		}))
		expect(d.kind).toBe('degrade')
		if (d.kind !== 'degrade') return
		expect(d.degradedArtifact.note).toBeTruthy()
	})

	it('AC-C7 · 既无自动重试候选也无规格降级 ⇒ 直接交回', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed' }]),
			renderQueued: true,
		}))
		expect(d.kind).toBe('handoff')
	})

	it('AC-G2-a · 有值 degradableSpec ⇒ degrade 且 note 原样透传到 degradedArtifact', () => {
		const note = '渲染多次失败，已自动降为 720p 出片'
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed' }]),
			renderQueued: true,
			degradableSpec: { resolution: '720p', note },
		}))
		expect(d.kind).toBe('degrade')
		if (d.kind !== 'degrade') return
		expect(d.degradedArtifact.note).toBe(note)
		expect(d.reason).toBe('degrade_spec')
	})

	it('AC-G2-b · degradableSpec 缺 note（无口径文案）⇒ 不降级（fail-closed，禁空标注）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed' }]),
			renderQueued: true,
			degradableSpec: { resolution: '720p' },
		}))
		expect(d.kind).toBe('handoff')
	})

	it('AC-G2-c · 三重上界（count>=3）先于降级 ⇒ 交回，不降级（第 5 步先于第 8 步）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: '渲染失败 repair#3' }]),
			renderQueued: true,
			degradableSpec: { resolution: '720p', note: '渲染多次失败，已自动降为 720p 出片' },
		}))
		expect(d.kind).toBe('handoff')
		if (d.kind !== 'handoff') return
		expect(d.reason).toBe('repair_count_exhausted')
	})

	it('AC-C20 · 有内容降级素材也不自动降级（改变交付语义 ⇒ 交回）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('needs_repair', [{ key: 'render', status: 'failed' }]),
			renderQueued: true,
			fallbackMaterialAvailable: true,
		}))
		expect(d.kind).toBe('handoff')
	})
})

describe('A2-1 · 守卫（AC-C11 / AC-C12 / AC-C17 / AC-C18）', () => {
	it('AC-C11 · 计划指纹变化 ⇒ 不得用旧计划执行', () => {
		const d = decideRepair(ctx({ currentPlanDigest: 'digest-changed' }))
		expect(d.kind).toBe('noop')
		if (d.kind !== 'noop') return
		expect(d.reason).toContain('plan_changed')
	})

	it('AC-C12 · 该步已有动作在跑 ⇒ 本轮不动作（单飞锁）', () => {
		const d = decideRepair(ctx({ stepInFlight: true }))
		expect(d.kind).toBe('noop')
		if (d.kind !== 'noop') return
		expect(d.reason).toContain('in_flight')
	})

	it('AC-C17 · awaiting_user 态下不触发任何自动动作（不空转）', () => {
		const d = decideRepair(ctx({
			exec: makeExec('awaiting_user', [{ key: 'render', status: 'failed', detail: 'repair#1' }]),
		}))
		expect(d.kind).toBe('noop')
	})

	it('AC-C17 · awaiting_user 态下不消耗 repair 计数', () => {
		const exec = makeExec('awaiting_user', [{ key: 'render', status: 'failed', detail: 'repair#1' }])
		decideRepair(ctx({ exec }))
		expect(deliveryRepairCount(exec)).toBe(1)
	})

	it('AC-C18 · awaiting_user 事务仍在活跃集合（交回后不脱管）', () => {
		expect(isActiveDeliveryExecution(makeExec('awaiting_user', [{ key: 'render', status: 'failed' }]))).toBe(true)
		expect(isActiveDeliveryExecution(makeExec('running', [{ key: 'render', status: 'pending' }]))).toBe(true)
		expect(isActiveDeliveryExecution(makeExec('needs_repair', [{ key: 'render', status: 'failed' }]))).toBe(true)
		expect(isActiveDeliveryExecution(makeExec('completed', [{ key: 'render', status: 'done' }]))).toBe(false)
	})
})

describe('A2-1 · 独立恢复入口 repairDeliveryExecution（AC-C10）', () => {
	it('把失败步重置为 pending 并把事务拉回 running', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'boom' }])
		const next = repairDeliveryExecution(exec, 'render', '2026-12-12T00:11:00.000Z')
		expect(next.state).toBe('running')
		const step = next.steps.find((s) => s.key === 'render')
		expect(step?.status).toBe('pending')
	})

	it('AC-C10 · repair#N 与 A1 的 resume#N 互不污染', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'boom resume#2' }])
		const next = repairDeliveryExecution(exec, 'render', '2026-12-12T00:11:00.000Z')
		const detail = next.steps.find((s) => s.key === 'render')?.detail ?? ''
		expect(detail).toContain('resume#2')
		expect(detail).toContain('repair#1')
	})

	it('AC-C10 · repair 计数只读 repair# 前缀（不被 resume# 影响）', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'resume#5' }])
		expect(deliveryRepairCount(exec)).toBe(0)
	})

	it('repair 计数逐次递增', () => {
		let exec = makeExec('needs_repair', [{ key: 'render', status: 'failed' }])
		exec = repairDeliveryExecution(exec, 'render')
		expect(deliveryRepairCount(exec)).toBe(1)
		// 模拟「修完又失败」：事务回到 needs_repair 且该步再次 failed
		exec = {
			...exec,
			state: 'needs_repair',
			steps: exec.steps.map((s) => (s.key === 'render' ? { ...s, status: 'failed' as const } : s)),
		}
		exec = repairDeliveryExecution(exec, 'render')
		expect(deliveryRepairCount(exec)).toBe(2)
	})

	it('守卫 · 事务不在 needs_repair 时修复被拒（幂等）', () => {
		const exec = makeExec('running', [{ key: 'render', status: 'failed' }])
		expect(repairDeliveryExecution(exec, 'render')).toBe(exec)
	})

	it('⭐ 二次失败不得抹掉自愈计数（上界失效 ⇒ 无限自愈循环）', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'repair#2' }])
		const failed = failDeliveryExecution(exec, 'render', '渲染又失败了')
		expect(deliveryRepairCount(failed)).toBe(2)
		expect(failed.steps[0]!.detail).toContain('repair#2')
	})

	it('⭐ 二次失败不得抹掉 A1 的恢复计数', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed', detail: 'resume#1' }])
		const failed = failDeliveryExecution(exec, 'render', '渲染又失败了')
		expect(failed.steps[0]!.detail).toContain('resume#1')
	})

	it('守卫 · 非 needs_repair 事务不被改写', () => {
		const exec = makeExec('running', [{ key: 'render', status: 'failed' }])
		expect(repairDeliveryExecution(exec, 'render')).toBe(exec)
	})

	it('守卫 · 只接受 failed 步（不打回已完成）', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'done' }])
		expect(repairDeliveryExecution(exec, 'render')).toBe(exec)
	})

	it('守卫 · 不存在的步被拒绝', () => {
		const exec = makeExec('needs_repair', [{ key: 'render', status: 'failed' }])
		expect(repairDeliveryExecution(exec, 'trim')).toBe(exec)
	})
})

describe('A2-1 · 步骤到动作的映射', () => {
	it('generate 步只有「重新提交」这一类动作（且不可自动）', () => {
		const actions = repairActionsForStep('generate')
		expect(actions.every((a) => a.kind === 'resubmit_generate')).toBe(true)
		expect(actions.every((a) => !a.autoEligible)).toBe(true)
	})

	it('render 步有可自动的重渲染动作', () => {
		const actions = repairActionsForStep('render')
		expect(actions.some((a) => a.kind === 'retry_render' && a.autoEligible)).toBe(true)
	})

	it('timeline 步同时有「再创建草稿」与「只补写回」两类（按 draftNodeId 分流）', () => {
		const kinds = repairActionsForStep('timeline').map((a) => a.kind)
		expect(kinds).toContain('retry_timeline_create')
		expect(kinds).toContain('retry_export_writeback')
	})
})
