/**
 * A2-3 · 交付事务「重新武装」（rearm）纯函数层判据。
 *
 * 规格：docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md §5.3（交回后的推进）
 *
 * ⭐⭐ **为什么本判据从包出口（`./index`）消费，而不是直接 import 源文件**：
 * S-12 实证教训 —— A2-1 的 `deliveryRepair.ts` **从未被 `index.ts` 导出** ⇒ 服务端
 * `import { decideRepair } from '@lnkpi/shared'` 报 *not a function* ⇒
 * 而 A2-1 的单测**直接 import 源文件** ⇒ **本地全绿而集成不可用**。
 * ⇒ 凡「新增的公共契约」必须有一份**从出口消费**的判据。
 */
import { describe, expect, it } from 'vitest'
import {
	buildRepairHandoff,
	deliveryRepairCount,
	rearmDeliveryExecution,
	type DeliveryExecution,
	type RepairHandoff,
} from './index'

/** 构造一个「已交回」的事务：失败步 = timeline，交回件带三类候选选项。 */
function awaitingExec(overrides: Partial<DeliveryExecution> = {}): DeliveryExecution {
	const handoff: RepairHandoff = buildRepairHandoff({
		stepKey: 'timeline',
		stepStatus: 'failed',
		failureReason: 'unknown_node:missing_src',
		errorCode: 'unknown',
		repairOptions: [
			{
				kind: 'retry_timeline_create',
				label: '重试创建时间线草稿',
				addsPayment: false,
				estimatedDuration: '秒级',
				expectedArtifact: '时间线草稿节点',
				reusePath: '执行器内部',
			},
			{
				kind: 'resubmit_generate',
				label: '重试生成',
				addsPayment: true,
				estimatedDuration: '分钟级',
				expectedArtifact: '新的素材节点',
				reusePath: '既有 retryNodeGeneration',
			},
		],
		autoTried: [{ action: 'retry_timeline_create', attempt: 1, result: 'failed' }],
	})
	return {
		id: 'dexec-1',
		planDigest: 'digest-1',
		state: 'awaiting_user',
		steps: [
			{ key: 'generate', status: 'done' },
			// ⚠️ 模拟 P0 修复后的真实形态：detail 里带自愈计数与起点标记
			{ key: 'timeline', status: 'failed', detail: 'unknown_node:missing_src repair#3 repairAt=2026-12-12T16:29:53.672Z' },
			{ key: 'render', status: 'pending' },
		],
		handoff,
		createdAt: '2026-12-12T16:00:00.000Z',
		updatedAt: '2026-12-12T16:29:53.672Z',
		...overrides,
	}
}

describe('A2-3 · 重新武装：守卫（收口点必须早于消耗点）', () => {
	it('事务不在 awaiting_user ⇒ 拒绝（不得从别的状态被推着走）', () => {
		for (const state of ['running', 'needs_repair', 'completed'] as const) {
			const r = rearmDeliveryExecution(awaitingExec({ state }), 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
			expect(r.ok, `state=${state}  必须被拒绝`).toBe(false)
			if (!r.ok) expect(r.reason).toBe('not_awaiting_user')
		}
	})

	it('没有交回件 ⇒ 拒绝（事务不在等用户 ⇒ 用户无从选择）', () => {
		const exec = awaitingExec()
		const { handoff: _drop, ...rest } = exec
		const r = rearmDeliveryExecution(rest as DeliveryExecution, 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.reason).toBe('no_handoff')
	})

	it('选项不在交回件的 repairOptions 里 ⇒ 拒绝（用户不能自造动作）', () => {
		const r = rearmDeliveryExecution(awaitingExec(), 'retry_render', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.reason).toBe('option_not_in_handoff')
	})

	it('⭐ 付费选项（重试生成）⇒ 拒绝（禁新增服务端付费路径；自动路径新增付费恒等 0）', () => {
		const r = rearmDeliveryExecution(awaitingExec(), 'resubmit_generate', '2026-12-13T00:00:00.000Z')
		expect(r.ok, '服务端绝不能执行付费生成').toBe(false)
		if (!r.ok) expect(r.reason).toBe('option_not_executable')
	})

	it('⭐ 降级选项（内容/规格降级）⇒ 拒绝（服务端无降级执行路径 ⇒ 必须显式拒绝，不得静默）', () => {
		const exec = awaitingExec()
		const withDegrade: DeliveryExecution = {
			...exec,
			handoff: exec.handoff
				? {
						...exec.handoff,
						repairOptions: [
							...exec.handoff.repairOptions,
							{
								kind: 'degrade_content',
								label: '按已有素材降级出片',
								addsPayment: false,
								estimatedDuration: '分钟级',
								expectedArtifact: '有缺口成片',
								reusePath: '执行器内部',
							},
						],
					}
				: undefined,
		}
		const r = rearmDeliveryExecution(withDegrade, 'degrade_content', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(false)
		if (!r.ok) expect(r.reason).toBe('option_not_executable')
	})

	it('失败步不存在 / 不是 failed ⇒ 拒绝（不得打回已完成步）', () => {
		const noStep = awaitingExec({
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'render', status: 'pending' },
			],
		})
		const r1 = rearmDeliveryExecution(noStep, 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r1.ok).toBe(false)
		if (!r1.ok) expect(r1.reason).toBe('step_not_found')

		const doneStep = awaitingExec({
			steps: [
				{ key: 'generate', status: 'done' },
				{ key: 'timeline', status: 'done' },
				{ key: 'render', status: 'pending' },
			],
		})
		const r2 = rearmDeliveryExecution(doneStep, 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r2.ok).toBe(false)
		if (!r2.ok) expect(r2.reason).toBe('step_not_failed')
	})
})

describe('A2-3 · 重新武装：产出（用户的选择必须真的改变事务）', () => {
	it('零付费选项 ⇒ 事务回 running + 失败步重置为 pending + 交回件清除', () => {
		const r = rearmDeliveryExecution(awaitingExec(), 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect(r.execution.state).toBe('running')
		expect(r.execution.steps.find((s) => s.key === 'timeline')?.status).toBe('pending')
		expect(r.execution.handoff, '交回件必须清除（否则两个真相源）').toBeUndefined()
	})

	it('⭐ 自愈计数窗口必须重置（否则 repair#3 已达上界 ⇒ 用户点了立刻又交回 ⇒ 点了没反应）', () => {
		const r = rearmDeliveryExecution(awaitingExec(), 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect(deliveryRepairCount(r.execution), '新一轮自愈授权 ⇒ 计数归零').toBe(0)
		const detail = r.execution.steps.find((s) => s.key === 'timeline')?.detail ?? ''
		expect(detail, '自动修复起点必须清除（总时长上界要重新起算）').not.toContain('repairAt=')
		expect(detail, '失败原因必须保留（用户与下一次交回都要看到）').toContain('unknown_node:missing_src')
	})

	it('⭐ 事务级重置：所有步的 repair#N 都要清（否则跨步上界被突破）', () => {
		const exec = awaitingExec({
			steps: [
				{ key: 'generate', status: 'done', detail: 'ok repair#2' },
				{ key: 'timeline', status: 'failed', detail: 'unknown_node:missing_src repair#3 repairAt=2026-12-12T16:29:53.672Z' },
				{ key: 'render', status: 'pending' },
			],
		})
		const r = rearmDeliveryExecution(exec, 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect(deliveryRepairCount(r.execution)).toBe(0)
		for (const step of r.execution.steps) {
			expect(step.detail ?? '', `步 ${step.key} 不得残留 repair#N`).not.toMatch(/repair#\d+/)
		}
	})

	it('⛔ 不得误删 A1 的 resume#N（A1 与 A2 两个计数互不污染）', () => {
		const exec = awaitingExec({
			steps: [
				{ key: 'generate', status: 'done', detail: 'resume#1' },
				{ key: 'timeline', status: 'failed', detail: 'unknown_node:missing_src repair#3' },
				{ key: 'render', status: 'pending' },
			],
		})
		const r = rearmDeliveryExecution(exec, 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(r.ok).toBe(true)
		if (!r.ok) return
		expect(r.execution.steps.find((s) => s.key === 'generate')?.detail ?? '').toContain('resume#1')
	})

	it('幂等：已回 running 后再次调用 ⇒ 拒绝（不重复推进）', () => {
		const first = rearmDeliveryExecution(awaitingExec(), 'retry_timeline_create', '2026-12-13T00:00:00.000Z')
		expect(first.ok).toBe(true)
		if (!first.ok) return
		const second = rearmDeliveryExecution(first.execution, 'retry_timeline_create', '2026-12-13T00:01:00.000Z')
		expect(second.ok).toBe(false)
		if (!second.ok) expect(second.reason).toBe('not_awaiting_user')
	})
})
