/**
 * G-3：交回件超时兜底（**驱动层**）。
 *
 * 规格：docs/superpowers/specs/2026-12-13-delivery-gap-closure-batch-design.md §G-3。
 *
 * ⭐⭐ **本判据打在缺陷真实发生的代码路径上**：
 *   缺陷 = 「`awaiting_user` 事务被 driver 永久登记进活跃集合 ⇒ 每 5 秒一次无谓 tick」
 *          （每次 tick = 一次 canvas 读取 + 守卫判定 + 无效准备 ⇒ 纯空转）。
 *   ⇒ 本文件让 mock runner **记录每次 tick**，直接断言「超时后 tick 不再发生」。
 *
 * ⚠️ **反面（假绿）**：只断言「事务仍在活跃集合」会**假绿**——
 *   留集合 ≠ 停扫描（留集合是为了让用户点选后立即推进，不是为了继续空转）。
 *   ⇒ 必须**同时**断言「tick 被跳过」与「仍在集合」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeliveryRunnerDriver } from './delivery-runner.driver'
import { DEFAULT_HANDOFF_TIMEOUT_MS, type DeliveryExecution } from '@lnkpi/shared'
import { DELIVERY_EXECUTION_KEY } from './delivery-execution.service'

const HOUR = 60 * 60 * 1000
const T0 = Date.parse('2026-12-12T00:00:00.000Z')

type ExecState = 'running' | 'completed' | 'needs_repair' | 'awaiting_user'

function exec(state: ExecState, updatedAtMs: number, handoffAtMs?: number): DeliveryExecution {
	const iso = (ms: number) => new Date(ms).toISOString()
	return {
		id: 'dexec:s1:abc',
		planDigest: 'abc',
		state,
		steps: [{ key: 'render', status: 'failed' }],
		createdAt: iso(T0),
		updatedAt: iso(updatedAtMs),
		...(handoffAtMs !== undefined ? { handoffAt: iso(handoffAtMs) } : {}),
	}
}

function fakeDeps(sessions: Array<{ id: string; userId: string; canvasData: string; updatedAt: Date }>) {
	const sessionStore = new Map(sessions.map((s) => [s.id, s]))
	const prisma = {
		session: {
			findMany: async ({ where }: { where?: { updatedAt?: { gte: Date } } }) =>
				sessions.filter((s) => !where?.updatedAt?.gte || s.updatedAt >= where.updatedAt.gte),
			findUnique: async ({ where }: { where: { id: string } }) => sessionStore.get(where.id) ?? null,
		},
	}
	const ticks: Array<{ sessionId: string; userId: string; nodeId: string }> = []
	const runner = {
		tick: async (i: { sessionId: string; userId: string; nodeId: string }) => {
			ticks.push(i)
			return { ok: true, decision: { kind: 'noop' } }
		},
	}
	const driver = new DeliveryRunnerDriver(prisma as never, runner as never)
	return { driver, ticks, sessionStore, prisma }
}

function sessionWith(id: string, nodeId: string, e: DeliveryExecution, updatedAt = new Date()) {
	return {
		id,
		userId: 'u1',
		updatedAt,
		canvasData: JSON.stringify({
			nodes: [{ id: nodeId, type: 'video', data: { [DELIVERY_EXECUTION_KEY]: e } }],
			edges: [],
		}),
	}
}

describe('G-3 · 交回件超时 ⇒ 停止无谓 tick（但事务仍受管辖）', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date(T0 + 48 * HOUR))
		delete process.env.DELIVERY_HANDOFF_TIMEOUT_MS
	})
	afterEach(() => {
		vi.useRealTimers()
		delete process.env.DELIVERY_HANDOFF_TIMEOUT_MS
	})

	it('AC-C20 · 交回已超时 ⇒ driver **不**调用 runner.tick（空转停止）', async () => {
		const e = exec('awaiting_user', T0, T0) // 48h 前交回
		const { driver, ticks } = fakeDeps([sessionWith('s1', 'n1', e)])
		driver.register('s1', 'n1')

		await driver.tickOnce()

		expect(ticks).toHaveLength(0)
	})

	it('AC-C21 · 交回未超时 ⇒ 照常 tick（零回归：正常交回流程不受影响）', async () => {
		const e = exec('awaiting_user', T0 + 47 * HOUR, T0 + 47 * HOUR) // 1h 前交回
		const { driver, ticks } = fakeDeps([sessionWith('s1', 'n1', e)])
		driver.register('s1', 'n1')

		await driver.tickOnce()

		expect(ticks).toHaveLength(1)
		expect(ticks[0]).toMatchObject({ sessionId: 's1', nodeId: 'n1' })
	})

	it('AC-C22 · ⭐ 超时事务**仍在活跃集合**（⇒ 用户点选后立即被推进，零「点了没反应」窗口）', async () => {
		const e = exec('awaiting_user', T0, T0)
		const { driver, ticks } = fakeDeps([sessionWith('s1', 'n1', e)])
		driver.register('s1', 'n1')

		await driver.tickOnce()

		expect(ticks).toHaveLength(0)
		// ⭐ **绝不 unregister**：摘出集合 ⇒ 用户点选后要等 60s 的恢复扫描才能重新纳入
		expect(driver.activeEntries()).toEqual([{ sessionId: 's1', nodeIds: ['n1'] }])
	})

	it('AC-C23 · 阈值可配置（DELIVERY_HANDOFF_TIMEOUT_MS）且非正数 ⇒ 回落 24h 默认', async () => {
		const e = exec('awaiting_user', T0, T0)
		const { driver, ticks } = fakeDeps([sessionWith('s1', 'n1', e)])
		driver.register('s1', 'n1')

		// 配 7 天 ⇒ 48h 未到 ⇒ 照常 tick
		process.env.DELIVERY_HANDOFF_TIMEOUT_MS = String(7 * 24 * HOUR)
		await driver.tickOnce()
		expect(ticks).toHaveLength(1)

		// 配 0（非法）⇒ 回落 24h 默认 ⇒ 48h 已超时 ⇒ 跳过
		ticks.length = 0
		process.env.DELIVERY_HANDOFF_TIMEOUT_MS = '0'
		await driver.tickOnce()
		expect(ticks).toHaveLength(0)
		expect(DEFAULT_HANDOFF_TIMEOUT_MS).toBe(24 * HOUR)
	})

	it('AC-C24 · 非交回态（running / needs_repair）⇒ 绝不被超时判定误伤', async () => {
		for (const state of ['running', 'needs_repair'] as const) {
			const e = exec(state, T0, T0)
			const { driver, ticks } = fakeDeps([sessionWith('s1', 'n1', e)])
			driver.register('s1', 'n1')
			await driver.tickOnce()
			expect(ticks, `state=${state} 不得被超时跳过`).toHaveLength(1)
		}
	})

	it('AC-C25 · 超时后用户点选（事务回 running）⇒ 立即恢复推进（不再被跳过）', async () => {
		const e = exec('awaiting_user', T0, T0)
		const session = sessionWith('s1', 'n1', e)
		const { driver, ticks, sessionStore } = fakeDeps([session])
		driver.register('s1', 'n1')

		await driver.tickOnce()
		expect(ticks).toHaveLength(0)

		// 模拟用户点选 ⇒ rearm ⇒ 事务回 running（画布 SSOT 更新）
		const rearmed = exec('running', T0 + 48 * HOUR)
		sessionStore.set('s1', {
			...session,
			canvasData: JSON.stringify({
				nodes: [{ id: 'n1', type: 'video', data: { [DELIVERY_EXECUTION_KEY]: rearmed } }],
				edges: [],
			}),
		})

		await driver.tickOnce()
		expect(ticks).toHaveLength(1)
	})
})
