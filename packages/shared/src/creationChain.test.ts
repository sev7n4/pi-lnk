import { describe, expect, it } from 'vitest'
import {
	CHAIN_LENGTH_PROFILES,
	CHAIN_STAGE_IDS,
	chainImpact,
	validateChainPlan,
	type ChainArtifactKind,
	type ChainPlan,
	type ChainStageId,
} from './creationChain'
import { chainPlanDigest } from './creationChain.server'

const STAGE_OUTPUT_ANCHORS: Record<ChainStageId, ChainArtifactKind> = {
	S1: 'story_row',
	S2: 'outline_text',
	S3: 'episode_synopsis_text',
	S4: 'script_text_frozen',
	S5: 'storyboard_table',
	S6: 'delivery_plan',
	S7: 'degrade_delivery',
}

const INPUT_ANCHORS: Record<ChainStageId, ChainArtifactKind[]> = {
	S1: ['brief'],
	S2: ['story_row'],
	S3: ['outline_text'],
	S4: ['episode_synopsis_text'],
	S5: ['script_text_frozen'],
	S6: ['storyboard_table'],
	S7: ['delivery_plan'],
}

const validPlan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: INPUT_ANCHORS[stageId],
		outputAnchor: STAGE_OUTPUT_ANCHORS[stageId],
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: stageId === 'S1' ? [] : [CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(stageId) - 1]],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
	length: CHAIN_LENGTH_PROFILES.drama_short,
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

	it('拒绝与 §5.2 契约不符的 outputAnchor（AC-1）', () => {
		const stages = validPlan.stages.map((s) =>
			s.stageId === 'S5' ? { ...s, outputAnchor: 'outline_text' as const } : s,
		)
		expect(validateChainPlan({ ...validPlan, stages }).ok).toBe(false)
	})

	it('拒绝非法 dependsOn（须落在 S1..S7 且早于当前阶段，AC-1）', () => {
		const forward = validPlan.stages.map((s) =>
			s.stageId === 'S3' ? { ...s, dependsOn: ['S4' as ChainStageId] } : s,
		)
		expect(validateChainPlan({ ...validPlan, stages: forward }).ok).toBe(false)
		const unknown = validPlan.stages.map((s) =>
			s.stageId === 'S3' ? { ...s, dependsOn: ['S9' as ChainStageId] } : s,
		)
		expect(validateChainPlan({ ...validPlan, stages: unknown }).ok).toBe(false)
	})

	it('拒绝与 §5.2 契约不符的 inputAnchor（Minor 8）', () => {
		const stages = validPlan.stages.map((s) =>
			s.stageId === 'S4' ? { ...s, inputAnchor: ['outline_text'] as ChainArtifactKind[] } : s,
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

	it('改 S2 时 S4 进入 manualConfirmStages（S4 重冻结后 S5/S6 仍可自动重跑，AC-7 / §6.2 / §8.4）', () => {
		const impact = chainImpact(validPlan, 'S2')
		expect(impact.autoRerunStages).toEqual(['S3', 'S5', 'S6'])
		expect(impact.manualConfirmStages).toContain('S4')
		expect(impact.manualConfirmStages).toEqual(['S4', 'S7'])
		expect(impact.requireReconfirm).toBe(true)
	})

	it('基于 dependsOn 的传递闭包 BFS（非线性依赖图，Minor 7）', () => {
		const branched: ChainPlan = {
			...validPlan,
			stages: validPlan.stages.map((s) => ({
				...s,
				dependsOn: s.stageId === 'S1' ? []
					: s.stageId === 'S2' || s.stageId === 'S3' ? ['S1'] as ChainStageId[]
					: s.stageId === 'S4' ? ['S2', 'S3'] as ChainStageId[]
					: s.stageId === 'S5' ? ['S4'] as ChainStageId[]
					: s.stageId === 'S6' ? ['S5'] as ChainStageId[]
					: ['S6'] as ChainStageId[],
			})),
		}
		const impact = chainImpact(branched, 'S3')
		expect(impact.affectedStages).toEqual(['S4', 'S5', 'S6', 'S7'])
		expect(impact.autoRerunStages).toEqual(['S5', 'S6'])
		expect(impact.manualConfirmStages).toEqual(['S4', 'S7'])
		expect(chainImpact(branched, 'S1').affectedStages).toEqual(['S2', 'S3', 'S4', 'S5', 'S6', 'S7'])
	})

	// ===== 集内作用域（spec 2027-01-01-per-episode-impact-rerun-design.md §5.2 D2）=====

	it('AC-1 回归钉死：无 episode ⇒ 输出逐字段等于整段闭包（episodeScoped 缺省）', () => {
		for (const from of ['S2', 'S3', 'S4', 'S5'] as ChainStageId[]) {
			const impact = chainImpact(validPlan, from)
			expect(impact.affectedStages).toEqual(CHAIN_STAGE_IDS.slice(CHAIN_STAGE_IDS.indexOf(from) + 1))
			expect(impact.episodeScoped).toBeUndefined()
			expect(impact.affectedNodeIds).toEqual([])
		}
	})

	it('D2：episode 作用域 S3 ⇒ affectedStages=[S3,S4,S5]（P2-b 收窄）；auto/manual 空集；requireReconfirm=false；downstreamUnscoped=[S6,S7]', () => {
		const impact = chainImpact(validPlan, 'S3', { episode: 2 })
		expect(impact.affectedStages).toEqual(['S3', 'S4', 'S5'])
		expect(impact.autoRerunStages).toEqual([])
		expect(impact.manualConfirmStages).toEqual([])
		expect(impact.requireReconfirm).toBe(false)
		expect(impact.episodeScoped).toEqual({ episode: 2, downstreamUnscopedStages: ['S6', 'S7'] })
	})

	it('D2：episode 作用域 S4 ⇒ affectedStages=[S4,S5]（P2-b 收窄）；requireReconfirm=true（重写后重冻结，复用 AC-5 闭环）', () => {
		const impact = chainImpact(validPlan, 'S4', { episode: 3 })
		expect(impact.affectedStages).toEqual(['S4', 'S5'])
		expect(impact.requireReconfirm).toBe(true)
		expect(impact.episodeScoped).toEqual({ episode: 3, downstreamUnscopedStages: ['S6', 'S7'] })
	})

	it('D2（P2-b）：episode 作用域 S5 ⇒ affectedStages=[S5]；requireReconfirm=false；downstreamUnscoped=[S6,S7]', () => {
		const impact = chainImpact(validPlan, 'S5', { episode: 1 })
		expect(impact.affectedStages).toEqual(['S5'])
		expect(impact.requireReconfirm).toBe(false)
		expect(impact.episodeScoped).toEqual({ episode: 1, downstreamUnscopedStages: ['S6', 'S7'] })
	})

	it('D2：非线性依赖图下集内作用域跟随真实闭包（branched：S4 dependsOn [S2,S3] ⇒ S3 闭包仍含 S4、S5）', () => {
		const branched: ChainPlan = {
			...validPlan,
			stages: validPlan.stages.map((s) => ({
				...s,
				dependsOn: s.stageId === 'S1' ? []
					: s.stageId === 'S2' || s.stageId === 'S3' ? ['S1'] as ChainStageId[]
					: s.stageId === 'S4' ? ['S2', 'S3'] as ChainStageId[]
					: s.stageId === 'S5' ? ['S4'] as ChainStageId[]
					: s.stageId === 'S6' ? ['S5'] as ChainStageId[]
					: ['S6'] as ChainStageId[],
			})),
		}
		const impact = chainImpact(branched, 'S3', { episode: 1 })
		expect(impact.affectedStages).toEqual(['S3', 'S4', 'S5'])
		expect(impact.episodeScoped?.downstreamUnscopedStages).toEqual(['S6', 'S7'])
	})

	it('防御 tripwire：非逐集 fromStage 带 episode ⇒ 抛 episode_not_scopable（服务端 D1 应先拦 400）', () => {
		for (const from of ['S1', 'S2', 'S6', 'S7'] as ChainStageId[]) {
			expect(() => chainImpact(validPlan, from, { episode: 1 })).toThrow('episode_not_scopable')
		}
	})
})
