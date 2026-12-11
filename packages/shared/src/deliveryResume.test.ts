import { describe, expect, it } from 'vitest'
import {
	advanceDeliveryExecution,
	failDeliveryExecution,
	resumeDeliveryExecution,
	startDeliveryExecution,
	type DeliveryExecution,
} from './deliveryExecution'
import { DELIVERY_PLAN_VERSION, type DeliveryPlan } from './deliveryPlan'
import { decideRunnerResume, type RunnerResumeInput } from './deliveryRunner'

/**
 * 缺陷单 2026-12-12：needs_repair 不可续跑 ⇒ 恢复转移与恢复判定（T1 纯逻辑层）。
 *
 * ⭐ 采纳 A1：**只恢复「失败原因已被外部消除」的步**（全部 clip 已 completed 才恢复）
 * ⇒ 恢复**不产生任何新的付费生成**、不越过用户确认边界。
 *
 * ⭐ 口径纪律：
 * - **禁造数**：恢复次数从既有 `detail` 字段解析，缺失即 0，不另造字段；
 * - **fail-closed**：计划指纹不符 / 失败步不可判定 ⇒ 不恢复；
 * - **有界**：恢复次数达上界 ⇒ 保持 needs_repair（防无限恢复循环）。
 *
 * ⭐ 变异自检要点（见 scripts/delivery-resume-mutation.py）：
 * - R2「全部 clip completed」改成「任一」⇒ AC-3 必须转红（可变量传导锁）；
 * - 去掉 R4（digest 守卫）⇒ AC-4 必须转红；
 * - 去掉 R5（次数上界）⇒ AC-5 必须转红；
 * - 恢复时不重置步骤状态 ⇒ AC-13 必须转红；
 * - 恢复不幂等 ⇒ AC-14 必须转红。
 */

const NOW = '2026-12-12T00:00:00.000Z'
const DIGEST = 'abc123:400'

const basePlan = (): DeliveryPlan => ({
	version: DELIVERY_PLAN_VERSION,
	kind: 'simple',
	goal: '生成两条 12s 长镜头并拼成 24s 成片',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [
		{ role: 'shot1', durationSec: 12, modelKey: 'm1', nodeId: 'v1' },
		{ role: 'shot2', durationSec: 12, modelKey: 'm2', nodeId: 'v2' },
	],
	timeline: {
		title: '成片',
		sourceNodeIds: ['v1', 'v2'],
		trims: [],
		export: { fileName: 'final.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
	},
	budget: {},
	repairPolicy: 'auto_then_ask',
})

/** 一个「generate 步失败、事务 needs_repair」的既有终态。 */
const failedExec = (over: Partial<DeliveryExecution> = {}): DeliveryExecution => {
	const e = startDeliveryExecution(basePlan(), DIGEST, NOW, 'sess-1')
	return { ...failDeliveryExecution(e, 'generate', '镜头节点生成失败:v1'), ...over }
}

const resumeInput = (over: Partial<RunnerResumeInput> = {}): RunnerResumeInput => ({
	plan: basePlan(),
	execution: failedExec(),
	nodeStatuses: { v1: 'completed', v2: 'completed' },
	currentPlanDigest: DIGEST,
	...over,
})

describe('T1 · 恢复转移 resumeDeliveryExecution（唯一打破单调性的入口）', () => {
	it('needs_repair + 失败步 ⇒ 恢复到 running 且该步重置为 pending', () => {
		const r = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		expect(r.state).toBe('running')
		expect(r.steps.find((s) => s.key === 'generate')?.status).toBe('pending')
	})

	it('恢复只动被指定的失败步，其余步骤保持原状', () => {
		const r = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		expect(r.steps.find((s) => s.key === 'timeline')?.status).toBe('pending')
		expect(r.steps.find((s) => s.key === 'render')?.status).toBe('pending')
	})

	it('非 needs_repair 状态 ⇒ 拒绝恢复（幂等：已 running 的事务不再恢复）', () => {
		const running = startDeliveryExecution(basePlan(), DIGEST, NOW, 'sess-1')
		expect(resumeDeliveryExecution(running, 'generate', NOW)).toBe(running)
	})

	it('⚠️ state 守卫与 status 守卫**各自独立**生效（隔离用例，防变异等价逃逸）', () => {
		// 该用例让「state 守卫」成为**唯一**拦截点：目标步确实是 failed（status 守卫放行），
		// 但事务状态不是 needs_repair ⇒ 必须被 state 守卫拒绝。
		// ⇒ 若删掉 state 守卫，此用例必红（否则删守卫等价 ⇒ 变异逃逸、判据假绿）。
		const e: DeliveryExecution = {
			...failedExec(),
			state: 'running',
		}
		const after = resumeDeliveryExecution(e, 'generate', NOW)
		expect(after.steps.find((s) => s.key === 'generate')?.status).toBe('failed')
		expect(after).toBe(e)
	})

	it('目标步不存在 ⇒ 拒绝恢复', () => {
		const e = failedExec()
		expect(resumeDeliveryExecution(e, 'trim' as never, NOW)).toBe(e)
	})

	it('目标步不是 failed（仍 pending）⇒ 拒绝恢复', () => {
		const e = startDeliveryExecution(basePlan(), DIGEST, NOW, 'sess-1')
		expect(resumeDeliveryExecution(e, 'generate', NOW)).toBe(e)
	})

	it('已 done 的步 ⇒ 拒绝恢复（不得把已完成打回）', () => {
		const e = advanceDeliveryExecution(startDeliveryExecution(basePlan(), DIGEST, NOW, 'sess-1'), 'generate', 'done')
		expect(resumeDeliveryExecution(e, 'generate', NOW)).toBe(e)
	})

	it('恢复次数落在既有 detail 字段（零新字段），并可被再次解析出来', () => {
		const once = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		expect(once.steps.find((s) => s.key === 'generate')?.detail).toContain('resume#1')
		// 再次失败（用户重试后又失败）⇒ 恢复计数必须**留存**（否则 R5 上界失效 ⇒ 可能无限恢复循环）
		const failedAgain = failDeliveryExecution({ ...once, state: 'running' }, 'generate', '镜头节点生成失败:v1')
		expect(failedAgain.steps.find((s) => s.key === 'generate')?.detail).toContain('resume#1')
		const twice = resumeDeliveryExecution(failedAgain, 'generate', NOW)
		expect(twice.steps.find((s) => s.key === 'generate')?.detail).toContain('resume#2')
	})

	it('恢复会更新 updatedAt（事实留痕）', () => {
		const r = resumeDeliveryExecution(failedExec(), 'generate', '2026-12-12T01:02:03.000Z')
		expect(r.updatedAt).toBe('2026-12-12T01:02:03.000Z')
	})
})

describe('T1 · 恢复判定 decideRunnerResume（R1..R7）', () => {
	it('AC-1：全部 clip 已 completed ⇒ 判定可恢复', () => {
		const d = decideRunnerResume(resumeInput())
		expect(d).toEqual({ kind: 'resume' })
	})

	it('AC-2：恢复判定本身不派发任何生成（决策里无 dispatch）', () => {
		const d = decideRunnerResume(resumeInput())
		expect('action' in d).toBe(false)
	})

	it('AC-3：仅一个 clip completed、其余仍 failed ⇒ 不恢复', () => {
		const d = decideRunnerResume(resumeInput({ nodeStatuses: { v1: 'completed', v2: 'failed' } }))
		expect(d.kind).toBe('noop')
	})

	it('AC-3b：仅一个 clip completed、其余仍 generating ⇒ 不恢复', () => {
		const d = decideRunnerResume(resumeInput({ nodeStatuses: { v1: 'completed', v2: 'generating' } }))
		expect(d.kind).toBe('noop')
	})

	it('AC-4：计划指纹变化 ⇒ 不恢复', () => {
		const d = decideRunnerResume(resumeInput({ currentPlanDigest: 'zzz999:400' }))
		expect(d.kind).toBe('noop')
	})

	it('AC-5：恢复次数达上界 ⇒ 不恢复', () => {
		const d = decideRunnerResume(
			resumeInput({
				execution: failedExec({
					steps: [
						{ key: 'generate', status: 'failed', detail: '镜头节点生成失败:v1 resume#3' },
						{ key: 'timeline', status: 'pending' },
						{ key: 'render', status: 'pending' },
					],
				}),
			}),
		)
		expect(d.kind).toBe('noop')
	})

	it('AC-6：失败步不是 generate（不可判定的失败）⇒ 不恢复', () => {
		const e = failDeliveryExecution(startDeliveryExecution(basePlan(), DIGEST, NOW, 'sess-1'), 'timeline', '草稿节点缺失')
		const d = decideRunnerResume(resumeInput({ execution: e }))
		expect(d.kind).toBe('noop')
	})

	it('R1：state 不是 needs_repair ⇒ 不恢复', () => {
		const d = decideRunnerResume(
			resumeInput({ execution: startDeliveryExecution(basePlan(), DIGEST, NOW, 'sess-1') }),
		)
		expect(d.kind).toBe('noop')
	})

	it('R6：clip 缺 nodeId ⇒ 不恢复（不造节点、不猜）', () => {
		const plan = { ...basePlan(), clips: [{ role: 'shot1', durationSec: 12, modelKey: 'm1' } as never] }
		const d = decideRunnerResume(resumeInput({ plan }))
		expect(d.kind).toBe('noop')
	})

	it('AC-14：恢复判定幂等——已恢复为 running 的事务不再判定可恢复', () => {
		const resumed = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		const d = decideRunnerResume(resumeInput({ execution: resumed }))
		expect(d.kind).toBe('noop')
	})

	it('恢复次数上界前仍可恢复（第 2 次判定）', () => {
		const once = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		// 恢复后再次失败 ⇒ 回到 needs_repair（真实时序：恢复→续跑→又失败）
		const backToRepair = failDeliveryExecution(once, 'generate', '镜头节点生成失败:v1')
		const d = decideRunnerResume(resumeInput({ execution: backToRepair }))
		expect(d).toEqual({ kind: 'resume' })
	})

	it('恢复次数只读**失败步**的 detail（其他步的 resume#N 文本不得被误取）', async () => {
		const { deliveryResumeCount } = await import('./deliveryRunner')
		const e: DeliveryExecution = {
			...failedExec(),
			steps: [
				{ key: 'generate', status: 'failed', detail: '镜头节点生成失败:v1' },
				{ key: 'timeline', status: 'pending', detail: 'resume#9' },
				{ key: 'render', status: 'pending' },
			],
		}
		expect(deliveryResumeCount(e)).toBe(0)
	})

	it('detail 里的 resume#N 可被正确解析（含多次恢复）', async () => {
		const { deliveryResumeCount } = await import('./deliveryRunner')
		const e: DeliveryExecution = {
			...failedExec(),
			steps: [
				{ key: 'generate', status: 'failed', detail: '镜头节点生成失败:v1 resume#2' },
				{ key: 'timeline', status: 'pending' },
				{ key: 'render', status: 'pending' },
			],
		}
		expect(deliveryResumeCount(e)).toBe(2)
	})
})

describe('T1 · 恢复后 execute 判定闭环（AC-13：行为级断言）', () => {
	it('恢复后 decideRunnerStep 判定 generate 步为 done（不派发生成）', async () => {
		const { decideRunnerStep } = await import('./deliveryRunner')
		const resumed = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		const d = decideRunnerStep({
			plan: basePlan(),
			execution: resumed,
			nodeStatuses: { v1: 'completed', v2: 'completed' },
			authorizedNodeIds: ['v1', 'v2'],
		})
		expect(d).toEqual({ kind: 'advance', step: 'generate', status: 'done' })
	})

	it('恢复后若 clip 未全齐（未失败但未完成），decideRunnerStep 会派发生成 ⇒ 故 R2 前置条件必须成立', async () => {
		const { decideRunnerStep } = await import('./deliveryRunner')
		const resumed = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		const d = decideRunnerStep({
			plan: basePlan(),
			execution: resumed,
			// v2 未失败但也未完成（未启动）⇒ 若无 R2 守卫，恢复后会派发出新的付费生成
			nodeStatuses: { v1: 'completed', v2: 'draft' },
			authorizedNodeIds: ['v1', 'v2'],
		})
		expect(d.kind).toBe('dispatch')
	})

	it('恢复后若 clip 仍失败，generate 步判 failed（不派发、不静默抹平）', async () => {
		const { decideRunnerStep } = await import('./deliveryRunner')
		const resumed = resumeDeliveryExecution(failedExec(), 'generate', NOW)
		const d = decideRunnerStep({
			plan: basePlan(),
			execution: resumed,
			nodeStatuses: { v1: 'completed', v2: 'failed' },
			authorizedNodeIds: ['v1', 'v2'],
		})
		expect(d.kind).toBe('advance')
		expect(d.kind === 'advance' && d.status).toBe('failed')
	})
})
