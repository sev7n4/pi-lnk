import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeliveryRunnerDriver } from './delivery-runner.driver'
import type { DeliveryExecution } from '@lnkpi/shared'
import { DELIVERY_EXECUTION_KEY } from './delivery-execution.service'

/**
 * A4b-2 R5（周期驱动）· 验收锁（FR-B13 / AC-B16）。
 *
 * ⭐ 四条：
 * - 默认关闭：未设 DELIVERY_RUNNER_ENABLED ⇒ onModuleInit 不起 timer（真实扣费需授权）；
 * - 生命周期：onModuleDestroy 清 timer（不留悬挂定时器）；
 * - 恢复扫描：从 canvasData 找 running 事务并登记（进程重启自愈）；
 * - 活跃集合收敛：事务离开 running ⇒ 自动移出；单飞防重叠。
 */

const exec = (state: 'running' | 'completed' | 'needs_repair' = 'running'): DeliveryExecution => ({
	id: 'dexec:s1:abc',
	planDigest: 'abc',
	state,
	steps: [{ key: 'generate', status: 'pending' }],
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
})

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

const sessionWith = (id: string, nodeId: string, state: 'running' | 'completed' | 'needs_repair', updatedAt = new Date()) => ({
	id,
	userId: 'u1',
	updatedAt,
	canvasData: JSON.stringify({
		nodes: [{ id: nodeId, type: 'video', data: { [DELIVERY_EXECUTION_KEY]: exec(state) } }],
		edges: [],
	}),
})

describe('生命周期与默认关闭', () => {
	const saved = process.env.DELIVERY_RUNNER_ENABLED
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => {
		vi.useRealTimers()
		if (saved === undefined) delete process.env.DELIVERY_RUNNER_ENABLED
		else process.env.DELIVERY_RUNNER_ENABLED = saved
	})

	it('默认未设 flag ⇒ onModuleInit 不起 timer（不自动扣费）', () => {
		delete process.env.DELIVERY_RUNNER_ENABLED
		const { driver } = fakeDeps([])
		driver.onModuleInit()
		const spy = vi.spyOn(driver, 'tickOnce')
		vi.advanceTimersByTime(60_000)
		expect(spy).not.toHaveBeenCalled()
		driver.onModuleDestroy()
	})

	it('flag=false ⇒ 同样不起 timer', () => {
		process.env.DELIVERY_RUNNER_ENABLED = 'false'
		const { driver } = fakeDeps([])
		driver.onModuleInit()
		const spy = vi.spyOn(driver, 'tickOnce')
		vi.advanceTimersByTime(60_000)
		expect(spy).not.toHaveBeenCalled()
		driver.onModuleDestroy()
	})

	it('flag=true ⇒ 起 timer；onModuleDestroy 清掉后不再触发', async () => {
		process.env.DELIVERY_RUNNER_ENABLED = 'true'
		const { driver } = fakeDeps([])
		driver.onModuleInit()
		await vi.advanceTimersByTimeAsync(11_000)
		expect(driver['tickCount']).toBeGreaterThan(0)
		driver.onModuleDestroy()
		const before = driver['tickCount']
		await vi.advanceTimersByTimeAsync(30_000)
		expect(driver['tickCount']).toBe(before)
	})
})

describe('register 加速通道', () => {
	it('登记后可被 tickOnce 消费；空值被忽略', async () => {
		const { driver, ticks } = fakeDeps([sessionWith('s1', 'v1', 'running')])
		driver.register('s1', 'v1')
		driver.register('', 'v1')
		driver.register('s1', '')
		expect(driver.activeEntries()).toEqual([{ sessionId: 's1', nodeIds: ['v1'] }])
		await driver.tickOnce()
		expect(ticks).toContainEqual({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
	})
})

describe('recover 恢复扫描（进程重启自愈）', () => {
	it('找到 running 与 needs_repair 事务并登记；completed 不登记', async () => {
		const { driver } = fakeDeps([
			sessionWith('s1', 'v1', 'running'),
			sessionWith('s2', 'v2', 'completed'),
			sessionWith('s3', 'v3', 'needs_repair'),
		])
		const found = await driver.recover()
		// ⭐ needs_repair 也登记（缺陷单缺口①）：否则恢复判定永远不会被访问
		expect(found).toBe(2)
		expect(driver.activeEntries()).toEqual([
			{ sessionId: 's1', nodeIds: ['v1'] },
			{ sessionId: 's3', nodeIds: ['v3'] },
		])
	})

	it('有界扫描：截止时间之外的会话不进入集合', async () => {
		const old = new Date(Date.now() - 3 * 60 * 60 * 1000)
		const { driver } = fakeDeps([sessionWith('old', 'v1', 'running', old)])
		expect(await driver.recover()).toBe(0)
		expect(driver.activeEntries()).toEqual([])
	})

	it('损坏的 canvasData 不抛（fail-soft）', async () => {
		const { driver } = fakeDeps([{ id: 'bad', userId: 'u1', updatedAt: new Date(), canvasData: '{not json' }])
		expect(await driver.recover()).toBe(0)
	})
})

describe('tickOnce 收敛与单飞', () => {
	it('事务完成（completed）⇒ 自动移出活跃集合', async () => {
		const s = sessionWith('s1', 'v1', 'running')
		const { driver, sessionStore } = fakeDeps([s])
		driver.register('s1', 'v1')
		// 模拟 tick 后事务完成
		const completed = sessionWith('s1', 'v1', 'completed')
		sessionStore.set('s1', completed)
		await driver.tickOnce()
		expect(driver.activeEntries()).toEqual([])
	})

	it('⚠️ AC-12：needs_repair 事务**不得**在 tick 后被移出活跃集合（缺口①）', async () => {
		// ⭐ 这是缺陷单评审发现的阻断级缺口：
		// 若 tick 后把 needs_repair 事务踢出活跃集合 ⇒ 它只能靠 12×5s=60s 的周期扫描
		// 侥幸捞回 ⇒ 60s 内用户重试成功则续跑**根本不发生**。
		const s = sessionWith('s1', 'v1', 'needs_repair')
		const { driver, ticks } = fakeDeps([s])
		driver.register('s1', 'v1')
		await driver.tickOnce()
		expect(driver.activeEntries()).toEqual([{ sessionId: 's1', nodeIds: ['v1'] }])
		// 且下一轮 tick 仍会访问它（持续观察画布事实）
		await driver.tickOnce()
		expect(ticks.filter((t) => t.nodeId === 'v1')).toHaveLength(2)
	})

	it('needs_repair 事务在 tick 后仍被访问（恢复判定的输入来源）', async () => {
		const s = sessionWith('s1', 'v1', 'needs_repair')
		const { driver, ticks } = fakeDeps([s])
		driver.register('s1', 'v1')
		await driver.tickOnce()
		expect(ticks).toContainEqual({ sessionId: 's1', userId: 'u1', nodeId: 'v1' })
	})

	it('单飞：并发 tickOnce 不重叠（第二个直接返回）', async () => {
		const { driver, ticks } = fakeDeps([sessionWith('s1', 'v1', 'running')])
		driver.register('s1', 'v1')
		await Promise.all([driver.tickOnce(), driver.tickOnce()])
		expect(ticks).toHaveLength(1)
	})

	it('会话不存在 ⇒ 从活跃集合移除，不卡死', async () => {
		const { driver } = fakeDeps([])
		driver.register('ghost', 'v1')
		await driver.tickOnce()
		expect(driver.activeEntries()).toEqual([])
	})
})
