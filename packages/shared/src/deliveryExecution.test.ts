import { describe, expect, it } from 'vitest'
import {
	advanceDeliveryExecution,
	completeDeliveryExecution,
	deliveryExecutionId,
	deliveryExecutionPlanMatches,
	deliveryExecutionSteps,
	failDeliveryExecution,
	startDeliveryExecution,
	type DeliveryExecution,
} from './deliveryExecution'
import { DELIVERY_PLAN_VERSION, type DeliveryPlan } from './deliveryPlan'

/**
 * 交付执行事务（服务端以计划驱动）· 验收锁
 *
 * 规格：2026-12-11-delivery-execution-transaction-design.md §2 / FR-B1..FR-B8。
 *
 * ⭐ 这个模块要锁住的核心命题（父计划 §A4 前置核实）：
 * 「用户确认后执行必须按该计划，不得模型自由改写」——
 * 在此之前，每一步（生成/时间线/trim/render）都由**模型自由发起**，
 * ⇒「按计划执行」只是模型的自觉，没有任何机械保证。
 * ⇒ 本模块把「下一步该做什么」变成**由计划推导**的纯函数。
 */

const basePlan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: '生成两条 12s 多 beat 长镜头并拼成 24s 成片',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [
		{ role: 'shot1', durationSec: 12, beats: ['0-4s', '4-8s', '8-12s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: ['n1'], audio: 'model' },
		{ role: 'shot2', durationSec: 12, beats: ['0-4s', '4-8s', '8-12s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: [], audio: 'model' },
	],
	timeline: {
		title: '成片',
		sourceNodeIds: ['n1', 'n2'],
		trims: [],
		export: { fileName: 'final.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
	},
	budget: { estimatedCost: 12, currency: 'credits', estimatedSeconds: 300 },
	repairPolicy: 'auto_then_ask',
})

const DIGEST = 'abc123:400'
const NOW = '2026-12-11T00:00:00.000Z'

const startExec = (plan: DeliveryPlan = basePlan()): DeliveryExecution =>
	startDeliveryExecution(plan, DIGEST, NOW, 'sess-1')

describe('执行事务 · 步骤由计划推导（AC-B1 / AC-B2）', () => {
	it('基础计划推导出的步骤序列是 generate → timeline → render', () => {
		expect(deliveryExecutionSteps(basePlan()).map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
	})

	it('有 trims 时多出 trim 步（无 trims 不造步骤）', () => {
		const withTrims: DeliveryPlan = {
			...basePlan(),
			timeline: { ...basePlan().timeline, trims: [{ nodeId: 'n1', sourceInSec: 0, sourceOutSec: 12 }] },
		}
		expect(deliveryExecutionSteps(withTrims).map((s) => s.key)).toEqual(['generate', 'timeline', 'trim', 'render'])
	})

	// ⭐ 口径锁（不是数值锁）：断言「无 trims ⇒ 无 trim 步」这一**语义**，
	// 否则「无条件加 trim 步」这个变异只会让含 trims 的用例红，而基线用例的
	// 「基础计划推导出的步骤序列是 generate → timeline → render」也会红 ⇒
	// 变异自检会报「转红了但非期望用例」（假绿 disguised）。
	// ⇒ 必须双向断言：含 trims 有 trim 步，**不含 trims 无 trim 步**。
	it('无 trims 时不产生 trim 步（口径锁，非数值锁）', () => {
		const noTrims: DeliveryPlan = {
			...basePlan(),
			timeline: { ...basePlan().timeline, trims: [] },
		}
		expect(deliveryExecutionSteps(noTrims).map((s) => s.key)).not.toContain('trim')
		expect(deliveryExecutionSteps(noTrims).map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
	})

	it('步骤序列完全由计划决定：改 clip 数不改变步骤集合（生成是一步，不是一条 clip 一步）', () => {
		const one: DeliveryPlan = { ...basePlan(), clips: [basePlan().clips[0]] }
		expect(deliveryExecutionSteps(one).map((s) => s.key)).toEqual(deliveryExecutionSteps(basePlan()).map((s) => s.key))
	})

	it('新事务的步骤全为 pending、状态为 running', () => {
		const e = startExec()
		expect(e.state).toBe('running')
		expect(e.steps.every((s) => s.status === 'pending')).toBe(true)
	})

	it('步骤序列不被调用方篡改：advance 未知步骤键不新增步骤（计划外步骤无法塞入）', () => {
		// ⚠️ 必须用**真正不在计划里**的键（此前误用 'render'——它本就在步骤表里 ⇒
		// findIndex 命中 ⇒ 变异 M7 根本不触发 ⇒ 判据假绿）。
		const e = advanceDeliveryExecution(startExec(), 'audio_mix' as never, 'running')
		expect(e.steps.map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
		expect(e.steps.some((s) => (s.key as string) === 'audio_mix')).toBe(false)
	})
})

describe('执行事务 · 幂等与重入（AC-B8）', () => {
	it('事务 id 由计划指纹 + 会话确定性推导（同计划同会话 ⇒ 同 id）', () => {
		expect(deliveryExecutionId(DIGEST, 'sess-1')).toBe(deliveryExecutionId(DIGEST, 'sess-1'))
	})

	it('不同会话 ⇒ 不同事务 id', () => {
		expect(deliveryExecutionId(DIGEST, 'sess-1')).not.toBe(deliveryExecutionId(DIGEST, 'sess-2'))
	})

	it('不同计划指纹 ⇒ 不同事务 id（否则计划改了会被当成同一事务复用）', () => {
		expect(deliveryExecutionId(DIGEST, 'sess-1')).not.toBe(deliveryExecutionId('def456:400', 'sess-1'))
	})

	it('已完成的步骤不会被回退（单调性）：done → running 不生效', () => {
		const e = advanceDeliveryExecution(advanceDeliveryExecution(startExec(), 'generate', 'done'), 'generate', 'running')
		expect(e.steps.find((s) => s.key === 'generate')?.status).toBe('done')
	})

	it('已失败的步骤不会被改成 done（避免失败被静默抹平）', () => {
		const failed = failDeliveryExecution(startExec(), 'generate', '模型不可用')
		const after = advanceDeliveryExecution(failed, 'generate', 'done')
		expect(after.steps.find((s) => s.key === 'generate')?.status).toBe('failed')
		expect(after.state).toBe('needs_repair')
	})
})

describe('执行事务 · 完成判定（禁造数）', () => {
	it('全部步骤 done ⇒ completed', () => {
		let e = startExec()
		for (const k of ['generate', 'timeline', 'render'] as const) e = advanceDeliveryExecution(e, k, 'done')
		expect(completeDeliveryExecution(e).state).toBe('completed')
	})

	it('仍有 pending 步骤 ⇒ 不得置 completed（否则报假完成）', () => {
		const e = advanceDeliveryExecution(startExec(), 'generate', 'done')
		expect(completeDeliveryExecution(e).state).toBe('running')
	})

	it('零步骤的事务不得被置 completed', () => {
		const empty: DeliveryExecution = { ...startExec(), steps: [] }
		expect(completeDeliveryExecution(empty).state).toBe('running')
	})
})

describe('执行事务 · 失败即需修复（不重试，归交付物 3）', () => {
	it('任一步失败 ⇒ state=needs_repair 且该步标 failed', () => {
		const e = failDeliveryExecution(startExec(), 'generate', '生成失败')
		expect(e.state).toBe('needs_repair')
		expect(e.steps.find((s) => s.key === 'generate')?.status).toBe('failed')
		expect(e.steps.find((s) => s.key === 'generate')?.detail).toBe('生成失败')
	})

	it('失败后其余步骤保持原状（不得被连带标记）', () => {
		const e = failDeliveryExecution(startExec(), 'generate', 'x')
		expect(e.steps.find((s) => s.key === 'timeline')?.status).toBe('pending')
		expect(e.steps.find((s) => s.key === 'render')?.status).toBe('pending')
	})

	it('needs_repair 状态不因后续 advance 而回到 running', () => {
		const failed = failDeliveryExecution(startExec(), 'generate', 'x')
		const after = advanceDeliveryExecution(failed, 'timeline', 'running')
		expect(after.state).toBe('needs_repair')
	})
})

describe('执行事务 · 计划指纹比对（AC-B3 / AC-B6）', () => {
	it('指纹一致 ⇒ 允许继续', () => {
		expect(deliveryExecutionPlanMatches(startExec(), DIGEST)).toBe(true)
	})

	it('指纹不一致 ⇒ 判定计划已变更（关键字段变更必须重新确认）', () => {
		expect(deliveryExecutionPlanMatches(startExec(), 'zzz999:400')).toBe(false)
	})
})
