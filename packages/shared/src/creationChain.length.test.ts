import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
	CHAIN_LENGTH_PROFILES,
	compileChainPlan,
	validateChainPlan,
	type ChainFormat,
	type ChainPlan,
} from './creationChain'
import { chainPlanDigest } from './creationChain.server'

/** 旧版摘要归一化（只含 `{format, stages, gates}` 三字段）——既有链的落库摘要就是它算出来的。 */
function legacyChainPlanDigest(plan: { format: string; stages: unknown; gates: unknown }): string {
	const normalized = JSON.stringify({ format: plan.format, stages: plan.stages, gates: plan.gates })
	return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
}

/** 类型面守卫：ChainPlan 一旦新增 `episodeCount` ⇒ 编译期红（AC-10 / C11）。 */
type HasEpisodeCount = 'episodeCount' extends keyof ChainPlan ? true : false
const _typeGuardHasNoEpisodeCount: HasEpisodeCount = false
void _typeGuardHasNoEpisodeCount

describe('篇幅参数常量与计划字段（P3-M2 / C6 / C7 / AC-1）', () => {
	it('AC-1：两个 format 的阶段契约逐字段相同，只有篇幅参数不同（长片仅调篇幅参数）', () => {
		const short = compileChainPlan('drama_short')
		const long = compileChainPlan('drama_long')
		expect(short.stages).toEqual(long.stages)
		expect(short.gates).toEqual(long.gates)
		expect(short.length).not.toEqual(long.length)
	})

	it('C6：短剧 profile 只含单集时长/字数；长剧 profile 只含三幕占比与 beat 下限（禁造数：数值逐字取自 skill 散文）', () => {
		const short = CHAIN_LENGTH_PROFILES.drama_short
		const long = CHAIN_LENGTH_PROFILES.drama_long
		expect(short.episodeDurationSec).toEqual({ min: 60, max: 90 })
		expect(short.episodeChars).toEqual({ min: 150, max: 220 })
		expect('actRatios' in short).toBe(false)
		expect('minVisualBeats' in short).toBe(false)
		expect(long.actRatios).toEqual([0.25, 0.5, 0.25])
		expect(long.minVisualBeats).toBe(9)
		expect('episodeDurationSec' in long).toBe(false)
		expect('episodeChars' in long).toBe(false)
	})

	it('C7：编译出的计划携带对应 format 的篇幅参数', () => {
		expect(compileChainPlan('drama_short').length).toEqual(CHAIN_LENGTH_PROFILES.drama_short)
		expect(compileChainPlan('drama_long').length).toEqual(CHAIN_LENGTH_PROFILES.drama_long)
		expect(validateChainPlan(compileChainPlan('drama_short')).ok).toBe(true)
		expect(validateChainPlan(compileChainPlan('drama_long')).ok).toBe(true)
	})
})

describe('摘要覆盖篇幅参数（P3-M2 / C9 / AC-2a）', () => {
	it('AC-2a：改 length ⇒ 摘要变化；改 format ⇒ 摘要变化', () => {
		const plan = compileChainPlan('drama_short')
		const base = chainPlanDigest(plan)
		const changedLength = chainPlanDigest({
			...plan,
			length: { ...plan.length, episodeChars: { min: 150, max: 200 } },
		})
		expect(changedLength).not.toBe(base)
		const changedFormat = chainPlanDigest({ ...plan, format: 'drama_long' as ChainFormat })
		expect(changedFormat).not.toBe(base)
	})

	it('C9 兼容：既有链（库内 planJson 无 length）的摘要与旧版归一化逐字节一致 ⇒ 不会误判 plan_digest_mismatch', () => {
		const plan = compileChainPlan('drama_short')
		const legacy = JSON.parse(JSON.stringify(plan))
		delete legacy.length
		expect(chainPlanDigest(legacy as ChainPlan)).toBe(legacyChainPlanDigest(legacy))
		// ⭐ 反向断言：新计划（含 length）的摘要必须与旧版不同 ⇒ 「摘要覆盖 length」不是假判据。
		expect(chainPlanDigest(plan)).not.toBe(legacyChainPlanDigest(legacy))
	})
})

describe('length 校验（P3-M2 / C8）', () => {
	it('C8：length 被改（自造区间 / 改边界 / 混入别的 format 的字段）⇒ 拒绝', () => {
		const plan = compileChainPlan('drama_short')
		expect(
			validateChainPlan({
				...plan,
				length: { episodeDurationSec: { min: 60, max: 90 }, episodeChars: { min: 150, max: 200 } },
			}).ok,
		).toBe(false)
		expect(
			validateChainPlan({
				...plan,
				length: { episodeDurationSec: { min: 61, max: 90 }, episodeChars: { min: 150, max: 220 } },
			}).ok,
		).toBe(false)
		expect(
			validateChainPlan({
				...plan,
				length: {
					episodeDurationSec: { min: 60, max: 90 },
					episodeChars: { min: 150, max: 220 },
					actRatios: [0.25, 0.5, 0.25],
				},
			}).ok,
		).toBe(false)
		expect(
			validateChainPlan({
				...plan,
				length: { episodeDurationSec: { min: 60, max: 90 } },
			}).ok,
		).toBe(false)
	})

	it('C8：长剧 profile 的等价物放行；短剧 profile 放到长剧上拒绝（format 与 length 必须配套）', () => {
		const long = compileChainPlan('drama_long')
		expect(validateChainPlan(long).ok).toBe(true)
		expect(validateChainPlan({ ...long, format: 'drama_short' as ChainFormat }).ok).toBe(false)
	})

	it('C8 兼容：缺 length 的旧计划保持放行（不破坏已落库的 planJson）', () => {
		const legacy = JSON.parse(JSON.stringify(compileChainPlan('drama_short')))
		delete legacy.length
		expect(validateChainPlan(legacy).ok).toBe(true)
	})
})

describe('禁造数守卫（P3-M2 / C11 / AC-10 / AC-11）', () => {
	it('AC-11：计划内不存在 episodeCount 键（计划集数只走 Story.episodeCount 既有列）', () => {
		expect(Object.keys(compileChainPlan('drama_short'))).not.toContain('episodeCount')
		expect(Object.keys(compileChainPlan('drama_long'))).not.toContain('episodeCount')
		expect(JSON.stringify(compileChainPlan('drama_long'))).not.toContain('episodeCount')
	})
})
