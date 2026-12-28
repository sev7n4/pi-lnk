import { describe, expect, it, vi } from 'vitest'
import { CHAIN_AUTO_RERUN_MAX, CHAIN_STAGE_IDS, chainImpact, decideChainStep } from '@lnkpi/shared'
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
	'| S01 | [0-3s] 甲 | MS | 平视 | 主体 | static | 3s | 变化 | 调度 | 静默 | 锚点 |',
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
			const evidence = s.chain.state === 'awaiting_user' ? 'impact_confirm' : undefined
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
		await svc.applyImpact('chain-1', plan, 'S4', { evidence: 'impact_confirm' })
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'auto_rerun_limit_reached' })
		for (let i = 0; i < 3; i++) expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		expect(s.sessionUpdates).toBe(updatesBefore)
		expect(runSpy).not.toHaveBeenCalled()
		expect(runnerTick).not.toHaveBeenCalled()
	})

	it('回溯影响 S4 时不越过硬门①：无冻结批准拒绝确认，decideChainStep 保持 handoff', async () => {
		const s = makeState('S1')
		for (const row of s.stages) { row.status = 'done'; row.artifactNodeId = `node-${row.stageId}`; row.artifactHash = `hash-${row.stageId}` }
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.applyImpact('chain-1', plan, 'S2')
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('stale')
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'handoff', stageId: 'S4', reason: 'script_freeze_reconfirm_required' })
		await expect(svc.confirmHardStage('chain-1', plan, 'S4')).rejects.toBeInstanceOf(ChainConfirmError)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'handoff', stageId: 'S4' })
	})
})
