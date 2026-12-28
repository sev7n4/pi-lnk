import { describe, expect, it } from 'vitest'
import {
	CHAIN_STAGE_IDS,
	chainImpact,
	chainPlanDigest,
	validateChainPlan,
	type ChainPlan,
} from './creationChain'

const validPlan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: stageId === 'S1' ? ['brief'] : [],
		outputAnchor: 'outline_text',
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: stageId === 'S1' ? [] : [CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(stageId) - 1]],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}

describe('validateChainPlan', () => {
	it('接受剧情类合法计划且指纹稳定', () => {
		const r = validateChainPlan(validPlan)
		expect(r.ok).toBe(true)
		expect(chainPlanDigest(validPlan)).toBe(chainPlanDigest(structuredClone(validPlan)))
	})

	it('拒绝非剧情 format（商业题材维持硬分流，AC-9）', () => {
		expect(validateChainPlan({ ...validPlan, format: 'commercial_ugc' }).ok).toBe(false)
	})

	it('拒绝确认门集合不是 S1 软 + S4 冻结 + S7 执行（AC-11）', () => {
		const stages = validPlan.stages.map((s) =>
			s.stageId === 'S2' ? { ...s, confirmation: 'hard_freeze' as const } : s,
		)
		expect(validateChainPlan({ ...validPlan, stages }).ok).toBe(false)
	})
})

describe('chainImpact', () => {
	it('改 S4 的传递闭包含 S5/S6/S7 且不含 S1/S2/S3；S7 永不进 autoRerunStages（AC-7）', () => {
		const impact = chainImpact(validPlan, 'S4')
		expect(impact.affectedStages).toEqual(['S5', 'S6', 'S7'])
		expect(impact.autoRerunStages).toEqual(['S5', 'S6'])
		expect(impact.manualConfirmStages).toEqual(['S7'])
		expect(impact.requireReconfirm).toBe(true)
	})

	it('改 S2 时 S4 进入 manualConfirmStages（不越过硬门①）', () => {
		const impact = chainImpact(validPlan, 'S2')
		expect(impact.autoRerunStages).toEqual(['S3'])
		expect(impact.manualConfirmStages).toContain('S4')
	})
})
