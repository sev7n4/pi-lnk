import { describe, expect, it } from 'vitest'
import {
	advanceDeliveryExecution,
	failDeliveryExecution,
	startDeliveryExecution,
	type DeliveryExecution,
} from './deliveryExecution'
import { deliveryRepairCount, ensureRepairAt, repairDeliveryExecution } from './deliveryRepair'
import { DELIVERY_PLAN_VERSION, type DeliveryPlan } from './deliveryPlan'

/**
 * ⭐⭐ **自愈计数标记的存活契约**（P0 回归锁，2026-12-12 生产取证）。
 *
 * 生产实证（`scripts/prod-delivery-repair-probe.mjs` 真机取证）：
 *   事务在 `running ↔ needs_repair` 之间**无限震荡**（每 5s 一轮，3 分钟内 22 轮），
 *   `repair#` **恒为 1**、`repairAt=` **每次被刷新** ⇒
 *   `deliveryRepairCount` 恒为 0 ⇒ `REPAIR_MAX_COUNT`（次数）与
 *   `REPAIR_MAX_TOTAL_MS`（时长）**两条上界同时失效** ⇒
 *   交回永不发生（用户永远看不到「需你处理」）；render 步将变成**无界付费渲染**。
 *
 * ⚠️⚠️ **为什么既有单测没抓到（假绿的成因，必须记住）**：
 *   既有判据**直接**调 `failDeliveryExecution(exec, key, detail)`，
 *   此时 `exec` 的 step.detail 里还带着 `repair#N` ⇒ 合并生效 ⇒ 全绿。
 *   而**生产路径**是 `DeliveryExecutionService.advance()` 的两段组合：
 *       advanceDeliveryExecution(...)  ← 整体替换 step.detail ⇒ 标记在此丢失
 *       failDeliveryExecution(...)      ← 再去「合并」⇒ 已经没标记可合 ⇒ 合了个空
 *   ⇒ **判据打在了纯函数层，缺陷在调用方组合**（与 S-12「import≠调用」同型）。
 *   ⇒ 本文件的判据必须**复刻组合顺序**才算咬得住。
 */
const plan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'complex',
	goal: '自愈计数标记存活契约',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [],
	timeline: {
		title: 't',
		sourceNodeIds: ['missing'],
		export: {
			fileName: 'a.mp4',
			resolution: '1080p',
			format: 'mp4',
			volume: 1,
			muted: false,
			keepFullAudioTail: false,
		},
	},
	budget: {},
	repairPolicy: 'auto_then_ask',
})

const startExec = (): DeliveryExecution =>
	startDeliveryExecution(plan(), 'dig', '2026-12-12T00:00:00.000Z', 'sess')

/** 复刻 `DeliveryExecutionService.advance()` 的真实组合顺序（失败分支）。 */
const advanceFailed = (exec: DeliveryExecution, detail: string): DeliveryExecution => {
	const failed = failDeliveryExecution(exec, 'timeline', detail, '2026-12-12T00:00:01.000Z')
	return advanceDeliveryExecution(failed, 'timeline', 'failed', undefined, '2026-12-12T00:00:01.000Z')
}

/** 复刻 `DeliveryExecutionService.repair()` 的真实组合顺序。 */
const repair = (exec: DeliveryExecution, now: string): DeliveryExecution => {
	const stamped = ensureRepairAt(exec, 'timeline', now)
	return repairDeliveryExecution(stamped, 'timeline', now)
}

describe('P0 · 自愈计数标记在「失败 → 修复」组合路径上存活', () => {
	it('连续三轮失败后仍读得出 repair#3（否则次数上界永不触发 ⇒ 无限重试）', () => {
		let exec = startExec()
		exec = repair(advanceFailed(exec, 'unknown_node:X'), '2026-12-12T00:00:02.000Z')
		exec = repair(advanceFailed(exec, 'unknown_node:X'), '2026-12-12T00:00:03.000Z')
		exec = repair(advanceFailed(exec, 'unknown_node:X'), '2026-12-12T00:00:04.000Z')
		exec = advanceFailed(exec, 'unknown_node:X')

		const detail = exec.steps.find((s) => s.key === 'timeline')?.detail ?? ''
		expect(detail, 'repair#N 必须逐轮累积').toContain('repair#3')
		expect(detail, '失败原因必须保留').toContain('unknown_node:X')
		expect(deliveryRepairCount(exec), '事务级计数必须等于 3').toBe(3)
	})

	it('repairAt= 起点只写一次（否则总时长上界的起点被不断刷新 ⇒ 时长上界失效）', () => {
		let exec = startExec()
		exec = repair(advanceFailed(exec, 'unknown_node:X'), '2026-12-12T00:00:02.000Z')
		const first = exec.steps.find((s) => s.key === 'timeline')?.detail ?? ''
		exec = repair(advanceFailed(exec, 'unknown_node:X'), '2026-12-12T00:09:00.000Z')
		const second = exec.steps.find((s) => s.key === 'timeline')?.detail ?? ''
		const stampOf = (d: string) => /repairAt=(\S+)/.exec(d)?.[1] ?? null
		expect(stampOf(first)).not.toBeNull()
		expect(stampOf(second), '起点不得被刷新').toBe(stampOf(first))
	})

	it('对照：直接调 failDeliveryExecution（既有单测口径）同样保留标记 ⇒ 证明差异只在组合顺序', () => {
		// ⚠️ 必须先失败（`repairDeliveryExecution` 的守卫要求 state==='needs_repair'）。
		const failed = failDeliveryExecution(startExec(), 'timeline', 'unknown_node:X', '2026-12-12T00:00:01.000Z')
		const exec = repairDeliveryExecution(
			ensureRepairAt(failed, 'timeline', '2026-12-12T00:00:02.000Z'),
			'timeline',
			'2026-12-12T00:00:02.000Z',
		)
		expect(exec.steps.find((s) => s.key === 'timeline')?.detail ?? '').toContain('repair#1')
		const direct = failDeliveryExecution(exec, 'timeline', 'unknown_node:X', '2026-12-12T00:00:03.000Z')
		expect(direct.steps.find((s) => s.key === 'timeline')?.detail ?? '').toContain('repair#1')
	})
})

describe('P0 · 单调推进不得抹掉 step 里已记录的事实', () => {
	it('advance 未显式传 detail 时保留既有 detail', () => {
		const e = failDeliveryExecution(startExec(), 'timeline', 'unknown_node:X repair#2 repairAt=T1')
		// ⚠️ 已失败的步不可再推进（单调性守卫）⇒ 用一个 running 步来观察「保留」语义。
		const running = advanceDeliveryExecution(startExec(), 'timeline', 'running', 'unknown_node:X repair#2 repairAt=T1')
		const after = advanceDeliveryExecution(running, 'timeline', 'running')
		expect(after.steps.find((s) => s.key === 'timeline')?.detail ?? '').toContain('repair#2')
		expect(e.steps.find((s) => s.key === 'timeline')?.detail ?? '').toContain('repair#2')
	})

	it('显式传入新 detail 时以新值为准', () => {
		const running = advanceDeliveryExecution(startExec(), 'timeline', 'running', '旧说明')
		const after = advanceDeliveryExecution(running, 'timeline', 'running', '新的失败原因')
		expect(after.steps.find((s) => s.key === 'timeline')?.detail).toBe('新的失败原因')
	})
})
