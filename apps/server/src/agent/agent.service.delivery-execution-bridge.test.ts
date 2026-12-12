/**
 * S-17：交付执行事务状态 → SSE `task_list` 帧补桥（**回合外也必须能到**）。
 *
 * 规格：docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md §12.1.2 (S-17)。
 *
 * ⭐⭐ **本判据打在缺陷真实发生的代码路径上**（2026-12-13 生产 CDP 取证）：
 *   缺陷 = 「**没有 agent 回合**时，SSE 长连接收不到交回帧」⇒ 用户必须手动刷新页面。
 *   ⇒ 本文件刻意让 mock 的 pi 客户端**不产生任何帧**（`streamEvents` 只返回退订函数），
 *     于是**唯一可能出现的帧就是补桥推入的那一帧** ⇒ 断言不会假绿。
 *   ⚠️ 反面：只断言「调用了 subscribeSessionDeliveryExecution」是**假绿**（import≠调用），
 *     必须断言**帧真的到达消费者**。
 *
 * ⭐ 变异自检映射（判据锚在可观测出口上，不锚实现名）：
 *   ① 删掉补桥里的 `queue.push(task)`  ⇒ 「帧到达」红
 *   ② 删掉补桥里的 `notify?.()`       ⇒ 「帧到达」红（超时，主循环不被唤醒）
 *   ③ 删掉 finally 里的 `deliveryExecutionUnsub?.()` ⇒ 「结束后退订」红
 */
import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'
import { SessionEventBus } from '../points/session-event-bus.service'

function buildPrisma() {
	return {
		agentMessage: {
			aggregate: vi.fn().mockResolvedValue({ _max: { seq: null } }),
			upsert: vi.fn().mockResolvedValue({}),
			findFirst: vi.fn().mockResolvedValue(null),
			update: vi.fn().mockResolvedValue({}),
			create: vi.fn(),
			findMany: vi.fn().mockResolvedValue([]),
			updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		},
		agentThread: { update: vi.fn(), upsert: vi.fn(), findUnique: vi.fn() },
		session: { findUnique: vi.fn(), update: vi.fn() },
		userAiPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
	} as never
}

/** eventBus 是第 12 个位置参数（prisma, material, providerResolver, canvasTools, applier, memory, points, pricing, turnState, moduleRef, reaper, bus）。 */
function busArgs(bus: SessionEventBus | undefined) {
	return [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, bus] as const
}

/** 一条交回事件（awaiting_user + 失败步）——与生产 A2-2 交回件同形态。 */
function handoffEvent() {
	return {
		sessionId: 't1',
		nodeId: 'n1',
		state: 'awaiting_user',
		steps: [{ key: 'timeline', status: 'failed', detail: 'unknown_node:x repair#3' }],
	}
}

describe('S-17 · runEventStream 扇出交付执行 task_list 帧（回合外可见性）', () => {
	let bus: SessionEventBus

	beforeEach(() => {
		vi.restoreAllMocks()
		process.env.PI_RUNTIME_MODE = 'active'
		process.env.PI_RUNTIME_URL = 'http://127.0.0.1:30100'
		bus = new SessionEventBus()
	})

	/**
	 * ⭐ 造一个「**没有 agent 回合**」的 SSE 长连接：
	 * pi 客户端**不产生任何帧** ⇒ 流会阻塞在 `await notify` ⇒
	 * 任何后续 yield 的帧都只能来自补桥 ⇒ 判据咬得住。
	 */
	function newServiceWithoutTurn() {
		const service = new AgentService(
			buildPrisma(),
			{ createFromAgent: vi.fn() } as never,
			{ resolveForGeneration: vi.fn() } as never,
			...busArgs(bus),
		)
		vi.spyOn(service as never, 'createPiRuntimeClient' as never).mockReturnValue({
			// 关键：**不调用回调** ⇒ 无任何 pi 帧（模拟「回合未开始 / 已结束」）
			streamEvents: vi.fn(() => () => {}),
		} as never)
		return service
	}

	it('回合外：交回事件 ⇒ SSE 长连接 yield task_list 帧（status=needs_user）', async () => {
		const service = newServiceWithoutTurn()
		const iter = service.runEventStream('t1')
		// 生成器惰性启动：第一次 next() 建立订阅（含交付执行补桥）后阻塞等待
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))

		bus.emitDeliveryExecution(handoffEvent())

		const frame = await Promise.race([
			pending,
			new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no frame in 1s')), 1000)),
		])
		expect(frame.done).toBe(false)
		const ev = frame.value as { type: string; data: { items: Array<{ id: string; status: string; title: string }> } }
		expect(ev.type).toBe('task_list')
		expect(ev.data.items).toHaveLength(1)
		expect(ev.data.items[0]!.id).toBe('dexec:timeline')
		// ⭐ 前端信号源的唯一依据：出现 needs_user ⇒ 触发「画布交回件自动可见」
		expect(ev.data.items[0]!.status).toBe('needs_user')
		await iter.return?.(undefined)
	})

	it('状态映射：needs_repair ⇒ retrying（非终态，**不得**触发「需你处理」信号）', async () => {
		const service = newServiceWithoutTurn()
		const iter = service.runEventStream('t1')
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))

		bus.emitDeliveryExecution({
			sessionId: 't1',
			nodeId: 'n1',
			state: 'needs_repair',
			steps: [{ key: 'timeline', status: 'failed' }],
		})

		const frame = await Promise.race([
			pending,
			new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no frame in 1s')), 1000)),
		])
		const ev = frame.value as { type: string; data: { items: Array<{ status: string }> } }
		expect(ev.type).toBe('task_list')
		expect(ev.data.items[0]!.status).toBe('retrying')
		await iter.return?.(undefined)
	})

	it('结束后退订（不泄漏订阅者）', async () => {
		const service = newServiceWithoutTurn()
		// ⭐ 用 spy 包住订阅返回值 ⇒ 真正断言「finally 里调用了退订」
		//   ⚠️ 反面：只断言「退订后仍可重新订阅」是**假绿**（根本没验退订被调用）
		const unsubSpy = vi.fn()
		const origSubscribe = bus.subscribeSessionDeliveryExecution.bind(bus)
		vi.spyOn(bus, 'subscribeSessionDeliveryExecution').mockImplementation(((...args: unknown[]) => {
			const unsub = (origSubscribe as (...a: unknown[]) => () => void)(...args)
			return () => {
				unsubSpy()
				unsub()
			}
		}) as never)

		const iter = service.runEventStream('t1')
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))
		bus.emitDeliveryExecution(handoffEvent())
		await Promise.race([
			pending,
			new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no frame in 1s')), 1000)),
		])
		expect(unsubSpy).not.toHaveBeenCalled()
		await iter.return?.(undefined)
		expect(unsubSpy).toHaveBeenCalledTimes(1)
	})

	it('防御性可选调用：mock bus 缺 subscribeSessionDeliveryExecution ⇒ 退化不崩溃', async () => {
		vi.restoreAllMocks()
		process.env.PI_RUNTIME_MODE = 'active'
		process.env.PI_RUNTIME_URL = 'http://127.0.0.1:30100'
		const legacyBus = {
			subscribeSession: vi.fn(() => () => {}),
			subscribeSessionTurnSettled: vi.fn(() => () => {}),
			subscribeSessionTurnAck: vi.fn(() => () => {}),
			subscribeSessionTurnNotSubmitted: vi.fn(() => () => {}),
		}
		const service = new AgentService(
			buildPrisma(),
			{ createFromAgent: vi.fn() } as never,
			{ resolveForGeneration: vi.fn() } as never,
			...busArgs(legacyBus as unknown as SessionEventBus),
		)
		vi.spyOn(service as never, 'createPiRuntimeClient' as never).mockReturnValue({
			streamEvents: vi.fn((_key: string, cb: (e: unknown) => void) => {
				setTimeout(() => cb({ type: 'heartbeat', data: {} }), 5)
				return () => {}
			}),
		} as never)
		const iter = service.runEventStream('t1')
		const frame = await Promise.race([
			iter.next(),
			new Promise<never>((_, rej) => setTimeout(() => rej(new Error('crashed / no frame in 1s')), 1000)),
		])
		expect(frame.done).toBe(false)
		expect((frame.value as { type: string }).type).toBe('pi_heartbeat')
		await iter.return?.(undefined)
	})
})
