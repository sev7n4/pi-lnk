import { describe, expect, it, vi } from 'vitest'
import {
	CHAIN_AUTO_RERUN_ELIGIBLE,
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_STAGE_IDS,
	chainImpact,
	decideChainStep,
} from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { ChainConfirmError, CreationChainService } from './creation-chain.service'
import {
	DEGRADE_RECEIPT,
	DELIVERY_PLAN,
	QC_REPORT,
	injectS7,
	makePrisma,
	makeState,
	plan,
	withS6Plan,
} from './creation-chain.p2.test'

const TABLE = [
	'| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |',
	'|---|---|---|---|---|---|---|---|---|---|---|',
	'| S01 | [0-3s] 甲 | MS | 平视 | 主体 | static | 3s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
].join('\n')
const TIMELINE_EXPORT = {
	fileName: 'drama-s6', resolution: '720p' as const, format: 'mp4' as const,
	volume: 1, muted: false, keepFullAudioTail: true,
}

function injectS5S6(svc: CreationChainService) {
	svc.setStageDirective('chain-1', 'S5', {
		nodeId: 'node-S5', content: TABLE,
		storyboard: {
			table: TABLE, modelKey: 'seedance-2.0',
			assetNodeIds: ['asset-s01'], nodeBindings: { S01: 'asset-s01' },
		},
	})
	svc.setStageDirective('chain-1', 'S6', {
		nodeId: 'node-S6',
		compilePlan: { modelKey: 'seedance-2.0', timelineExport: TIMELINE_EXPORT },
	})
}

describe('有界自动重跑与付费隔离（AC-7 / AC-12 双向判据）', () => {
	it('chainImpact(S4) 闭包含 S5/S6/S7 不含 S1..S3；S7 永不进 autoRerunStages', () => {
		const impact = chainImpact(plan, 'S4')
		expect(impact.affectedStages).toEqual(['S5', 'S6', 'S7'])
		expect(impact.autoRerunStages).toEqual(['S5', 'S6'])
		expect(impact.manualConfirmStages).toEqual(['S7'])
		expect(impact.requireReconfirm).toBe(true)
	})

	it('chainImpact：付费阶段永不入 autoRerunStages（付费过滤独立可证伪，不靠 S7∉集合 侥幸）', () => {
		// ⚠️ 契约上 S7 是唯一付费阶段（validateChainPlan 强制 paid === (stageId === 'S7')），
		//    而 S7 本就不在 CHAIN_AUTO_RERUN_ELIGIBLE ⇒ 只靠「集合不含 S7」即可让付费阶段被排除，
		//    这会让 chainImpact 里的 paid 过滤变成**不可观测的噪音**。
		//    本例用「付费的 S5」把该过滤单独逼出来：过滤一旦被删，S5 会重新进入 autoRerunStages。
		const paidS5 = {
			...plan,
			stages: plan.stages.map((st) => (st.stageId === 'S5' ? { ...st, paid: true } : st)),
		}
		const impact = chainImpact(paidS5, 'S4')
		expect(impact.affectedStages).toContain('S5')
		expect(impact.autoRerunStages).not.toContain('S5')
		expect(impact.manualConfirmStages).toContain('S5')
	})

	it('S4 回溯后 S5/S6 在 ≤3 次内实际自动重跑，达上界转 needs_repair 且零后续派发；S7 零付费调用', async () => {
		const runSpy = vi.fn()
		const runnerTick = vi.fn()
		const s = makeState('S1')
		for (const row of s.stages) {
			row.status = 'done'
			row.artifactNodeId = `node-${row.stageId}`
			row.artifactHash = `hash-${row.stageId}`
			row.confirmed = true
		}
		s.canvas.nodes.push({ id: 'asset-s01', type: 'image', position: { x: 0, y: 0 }, data: { shotId: 'S01' } })
		s.canvas.nodes.push({ id: 'node-S6', type: 'text', position: { x: 0, y: 0 }, data: { deliveryPlan: DELIVERY_PLAN } })
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never, { runGenerate: runSpy }, undefined, { tick: runnerTick } as never)
		injectS5S6(svc)
		injectS7(svc)

		for (let round = 0; round < CHAIN_AUTO_RERUN_MAX; round++) {
			const evidence = s.chain.state === 'awaiting_user' ? 'impact_reconfirmed' : undefined
			await svc.applyImpact('chain-1', plan, 'S4', { evidence })
			expect(await svc.tick('chain-1')).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
			expect(await svc.tick('chain-1')).toMatchObject({ kind: 'autoRerun', stageId: 'S6' })
			expect(await svc.tick('chain-1')).toMatchObject({ kind: 'handoff', stageId: 'S7', reason: 'execution_confirm_required' })
			expect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(round + 1)
		}
		expect(runSpy).not.toHaveBeenCalled()
		expect(runnerTick).not.toHaveBeenCalled()

		// 第 4 次修改上游 ⇒ 达上界、转 needs_repair，连续 tick 零后续自动派发
		const updatesBefore = s.sessionUpdates
		await svc.applyImpact('chain-1', plan, 'S4', { evidence: 'impact_reconfirmed' })
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'auto_rerun_limit_reached' })
		for (let i = 0; i < 3; i++) expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		expect(s.sessionUpdates).toBe(updatesBefore)
		expect(runSpy).not.toHaveBeenCalled()
		expect(runnerTick).not.toHaveBeenCalled()
	})

	it('S7 永不进入自动重跑集合；S7 stale 决策恒为 handoff（付费隔离纯函数判据，单点可证伪）', () => {
		expect(CHAIN_AUTO_RERUN_ELIGIBLE).not.toContain('S7')
		expect(chainImpact(plan, 'S4').autoRerunStages).not.toContain('S7')
		const stages = CHAIN_STAGE_IDS.map((stageId) => ({
			stageId,
			status: stageId === 'S7' ? ('stale' as const) : ('done' as const),
			artifactNodeId: `node-${stageId}`,
			artifactHash: `hash-${stageId}`,
			autoRerunCount: 0,
		}))
		const facts = {
			planDigest: chainPlanDigest(plan),
			state: 'running' as const,
			stages,
			pendingScriptFreezeApproved: true,
		}
		expect(decideChainStep(plan, facts, chainPlanDigest(plan)))
			.toMatchObject({ kind: 'handoff', stageId: 'S7', reason: 'execution_confirm_required' })
	})

	it('回溯影响 S4 时不越过硬门①：无冻结批准拒绝确认，decideChainStep 保持 handoff', async () => {
		const s = makeState('S1')
		for (const row of s.stages) { row.status = 'done'; row.artifactNodeId = `node-${row.stageId}`; row.artifactHash = `hash-${row.stageId}` }
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// S2 回溯 ⇒ S3 自动重跑（非付费阶段），S4 才停在硬门①
		svc.setStageDirective('chain-1', 'S3', { nodeId: 'node-S3', content: 'S3 分集梗概重跑' })
		await svc.applyImpact('chain-1', plan, 'S2')
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('stale')
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'autoRerun', stageId: 'S3' })
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'handoff', stageId: 'S4', reason: 'script_freeze_reconfirm_required' })
		await expect(svc.confirmHardStage('chain-1', plan, 'S4')).rejects.toBeInstanceOf(ChainConfirmError)
		// 处于 awaiting_user 交回态 ⇒ 决策恒 noop（不自动越过硬门①，等用户显式答复）
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.state).toBe('awaiting_user')
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'noop' })
	})
})

describe('F5 · needs_repair 修复重入（D-R1：证据键 = 前置条件名）', () => {
	/** 造一条「S5 自愈计数已到上界」的链路事实。 */
	function makeLimitReachedState() {
		const s = makeState('S1')
		for (const row of s.stages) {
			row.status = 'done'
			row.artifactNodeId = `node-${row.stageId}`
			row.artifactHash = `hash-${row.stageId}`
			row.confirmed = true
		}
		s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount = CHAIN_AUTO_RERUN_MAX
		s.canvas.nodes.push({ id: 'asset-s01', type: 'image', position: { x: 0, y: 0 }, data: { shotId: 'S01' } })
		s.canvas.nodes.push({ id: 'node-S6', type: 'text', position: { x: 0, y: 0 }, data: { deliveryPlan: DELIVERY_PLAN } })
		return s
	}

	/**
	 * 造一条**已处于 `needs_repair`** 的链路事实（上界触发 repair 之后）。
	 *
	 * ⚠️ 为什么独立成 helper（N4）：M6 变异（`needs_repair` 不放行）必须**精确**红在
	 * 「合法证据重入」那条用例上 ⇒ 非法证据 / 无证据两条必须各自独立成 `it`，
	 * 否则红点会落在**前一条**断言上（兄弟断言），合法路径的可证伪性就丢了。
	 */
	async function makeNeedsRepairState() {
		const s = makeLimitReachedState()
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick: vi.fn() } as never)
		injectS5S6(svc)
		// 上界 ⇒ needs_repair
		await svc.applyImpact('chain-1', plan, 'S4')
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'auto_rerun_limit_reached' })
		expect(s.chain.state).toBe('needs_repair')
		return { s, svc }
	}

	it('needs_repair + 合法证据键 ⇒ 重入成功、autoRerunCount 归零、下一 tick 真的能再次 autoRerun S5', async () => {
		const { s, svc } = await makeNeedsRepairState()
		// 合法前置条件名证据 ⇒ 重入 ⇒ 计数窗口重置 ⇒ 下一 tick 真的能再自动重跑（不是立刻又撞上界）
		await svc.applyImpact('chain-1', plan, 'S4', { evidence: 'impact_reconfirmed' })
		expect(s.chain.state).toBe('running')
		expect(s.stages.find((x) => x.stageId === 'S5')!.status).toBe('stale')
		expect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(0)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
		expect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(1)
	})

	it('needs_repair + 无证据 ⇒ 拒绝（chain_state_needs_repair_requires_evidence）', async () => {
		const { svc } = await makeNeedsRepairState()
		await expect(svc.applyImpact('chain-1', plan, 'S4')).rejects.toThrow('chain_state_needs_repair_requires_evidence')
	})

	it('needs_repair + 非法证据键（旧动作 kind impact_confirm）⇒ 拒绝（chain_reentry_evidence_invalid）', async () => {
		const { svc } = await makeNeedsRepairState()
		await expect(svc.applyImpact('chain-1', plan, 'S4', { evidence: 'impact_confirm' }))
			.rejects.toThrow('chain_reentry_evidence_invalid')
	})

	it('awaiting_user 的常规影响面确认**不重置**自愈计数（上界仍可达）', async () => {
		const s = makeLimitReachedState()
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick: vi.fn() } as never)
		injectS5S6(svc)
		await svc.applyImpact('chain-1', plan, 'S4')
		await svc.tick('chain-1')
		expect(s.chain.state).toBe('needs_repair')
		// 制造 awaiting_user 态：S5 stale 达到上界时决策是 repair；这里直接改链态模拟交回态
		s.chain.state = 'awaiting_user'
		await svc.applyImpact('chain-1', plan, 'S4', { evidence: 'impact_reconfirmed' })
		expect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(CHAIN_AUTO_RERUN_MAX)
	})
})
