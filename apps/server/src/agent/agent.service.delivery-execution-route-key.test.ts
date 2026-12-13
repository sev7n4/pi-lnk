/**
 * G-4：SSE 总线事件路由键归一（**双键订阅**）。
 *
 * 规格：docs/superpowers/specs/2026-12-13-sse-bus-session-route-key-design.md §6。
 *
 * ⭐⭐ **本判据打在缺陷真实发生的形态上**（2026-12-13 生产取证）：
 *   缺陷 = 「会话发生过**重跑**⇒ 线程切到 pi fork 分支线程 ⇒ `threadId ≠ sessionId`」
 *         ⇒ 订阅键（`threadId`）与 emit 键（api `sessionId`）不等
 *         ⇒ 总线精确键匹配失败 ⇒ **事件 100% 丢弃** ⇒ 旁听端看不到交付交回。
 *   ⇒ 本文件**全程用两个不同的键**（`thread-1` / `sess-1`）⇒ 不覆盖旧路径。
 *
 * ⚠️ **反面（假绿）**：既有 S-17 判据里 `runEventStream('t1')` 与 `emit({sessionId:'t1'})`
 *   **同键** ⇒ 结构上覆盖不到本缺陷 ⇒ 「既有测试全绿」不能证明本缺陷已修。
 *
 * ⭐ 变异自检映射（判据锚在可观测出口——**帧真的到达消费者**，不是「调用了某函数」）：
 *   ① 路由键集退回单键 `[sessionKey]`        ⇒ AC-G4-1 红
 *   ② 控制器不再传 `sessionId`                 ⇒ AC-G4-1 红 + AC-G4-4 红
 *   ③ 路由键集改成 `[sessionId]`（丢 threadId 域）⇒ AC-G4-2 红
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

/** eventBus 是第 12 个位置参数。 */
function busArgs(bus: SessionEventBus | undefined) {
	return [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, bus] as const
}

/** 订阅键（pi-runtime 会话键 = threadId）与 emit 键（api sessionId）**不等** —— 缺陷形态。 */
const SUBSCRIBE_KEY = 'thread-1'
const EMIT_KEY = 'sess-1'

describe('G-4 · SSE 总线事件路由键归一（双键订阅）', () => {
	let bus: SessionEventBus

	beforeEach(() => {
		vi.restoreAllMocks()
		process.env.PI_RUNTIME_MODE = 'active'
		process.env.PI_RUNTIME_URL = 'http://127.0.0.1:30100'
		bus = new SessionEventBus()
	})

	/**
	 * 造一个「**没有 agent 回合**」的 SSE 长连接：
	 * pi 客户端**不产生任何帧** ⇒ 流阻塞在 `await notify`
	 * ⇒ 任何后续 yield 的帧都只能来自总线 ⇒ 判据咬得住。
	 */
	function newServiceWithoutTurn() {
		const service = new AgentService(
			buildPrisma(),
			{ createFromAgent: vi.fn() } as never,
			{ resolveForGeneration: vi.fn() } as never,
			...busArgs(bus),
		)
		vi.spyOn(service as never, 'createPiRuntimeClient' as never).mockReturnValue({
			streamEvents: vi.fn(() => () => {}),
		} as never)
		return service
	}

	/** 在超时窗口内取下一帧（无帧 ⇒ 抛 ⇒ 判据红）。 */
	async function nextFrame(pending: Promise<IteratorResult<unknown>>): Promise<{ type: string; data: unknown }> {
		const frame = await Promise.race([
			pending,
			new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no frame in 1s')), 1000)),
		])
		expect(frame.done).toBe(false)
		return frame.value as { type: string; data: unknown }
	}

	it('AC-G4-1 · emit 键 = api sessionId（≠ 订阅键）⇒ 交付执行帧仍到达', async () => {
		const service = newServiceWithoutTurn()
		// ⚠️ **两个键不等** —— 这正是「重跑后的会话」形态
		const iter = service.runEventStream(SUBSCRIBE_KEY, { sessionId: EMIT_KEY })
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))

		bus.emitDeliveryExecution({
			sessionId: EMIT_KEY,
			nodeId: 'n1',
			state: 'awaiting_user',
			steps: [{ key: 'timeline', status: 'failed', detail: 'unknown_node:x repair#3' }],
		})

		const ev = await nextFrame(pending)
		expect(ev.type).toBe('task_list')
		const items = (ev.data as { items: Array<{ id: string; status: string }> }).items
		expect(items).toHaveLength(1)
		expect(items[0]!.id).toBe('dexec:timeline')
		// 前端信号源的唯一依据：出现 needs_user ⇒ 触发「画布交回件自动可见」
		expect(items[0]!.status).toBe('needs_user')
		await iter.return?.(undefined)
	})

	it('AC-G4-2 · 反向口径：emit 键 = 订阅键（threadId 域）⇒ 帧仍到达（防「只修一半」）', async () => {
		const service = newServiceWithoutTurn()
		const iter = service.runEventStream(SUBSCRIBE_KEY, { sessionId: EMIT_KEY })
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))

		// turn_not_submitted 有一路 emit 用 baseThreadId（threadId 域）⇒ 必须仍命中
		bus.emitTurnNotSubmitted({ sessionId: SUBSCRIBE_KEY, reason: 'prompt_failed' })

		const ev = await nextFrame(pending)
		expect(ev.type).toBe('turn_not_submitted')
		await iter.return?.(undefined)
	})

	it('AC-G4-3 · 无重复：同一 emit 事件 ⇒ 帧恰 1 帧（双键不得重复投递）', async () => {
		const service = newServiceWithoutTurn()
		const ac = new AbortController()
		const iter = service.runEventStream(SUBSCRIBE_KEY, { sessionId: EMIT_KEY, signal: ac.signal })
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))

		bus.emitDeliveryExecution({
			sessionId: EMIT_KEY,
			nodeId: 'n1',
			state: 'awaiting_user',
			steps: [{ key: 'timeline', status: 'failed' }],
		})

		const ev = await nextFrame(pending)
		expect(ev.type).toBe('task_list')
		// ⚠️ 第二帧必须在窗口内**到不了**（到得了 = 重复投递）
		const second = await Promise.race([
			iter.next(),
			new Promise<'none'>((r) => setTimeout(() => r('none'), 300)),
		])
		expect(second).toBe('none')
		// ⛔ 收尾**不能**用 `iter.return()`：此时生成器挂在内部 `await notify` 上，
		//   `return()` 会等它完成 ⇒ 死锁（实测 5s 超时）⇒ 用 abort 唤醒主循环。
		ac.abort()
		await iter.return?.(undefined)
	})

	it('AC-G4-5 · 键相等时退化为单键订阅（行为与改前逐字节一致，零回归面）', async () => {
		const service = newServiceWithoutTurn()
		const iter = service.runEventStream('same-key', { sessionId: 'same-key' })
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))

		bus.emitDeliveryExecution({
			sessionId: 'same-key',
			nodeId: 'n1',
			state: 'awaiting_user',
			steps: [{ key: 'timeline', status: 'failed' }],
		})

		const ev = await nextFrame(pending)
		expect(ev.type).toBe('task_list')
		await iter.return?.(undefined)
	})

	it('AC-G4-6 · 退订聚合：结束后**所有**路由键的订阅都被退订（不泄漏订阅者）', async () => {
		const service = newServiceWithoutTurn()
		const unsubSpy = vi.fn()
		const origSubscribe = bus.subscribeSessionDeliveryExecution.bind(bus)
		vi.spyOn(bus, 'subscribeSessionDeliveryExecution').mockImplementation(((...args: unknown[]) => {
			const unsub = (origSubscribe as (...a: unknown[]) => () => void)(...args)
			return () => {
				unsubSpy()
				unsub()
			}
		}) as never)

		const iter = service.runEventStream(SUBSCRIBE_KEY, { sessionId: EMIT_KEY })
		const pending = iter.next()
		await new Promise((r) => setTimeout(r, 10))
		bus.emitDeliveryExecution({
			sessionId: EMIT_KEY,
			nodeId: 'n1',
			state: 'awaiting_user',
			steps: [{ key: 'timeline', status: 'failed' }],
		})
		await nextFrame(pending)
		expect(unsubSpy).not.toHaveBeenCalled()
		await iter.return?.(undefined)
		// ⭐ 两个路由键 ⇒ 两次退订（若只退订一个 ⇒ 另一个订阅者泄漏）
		expect(unsubSpy).toHaveBeenCalledTimes(2)
	})
})
