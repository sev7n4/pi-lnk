/**
 * G-4 · **接线断言**：控制器 `runEvents` 必须把 api `sessionId` 透传给 `runEventStream`。
 *
 * 规格：docs/superpowers/specs/2026-12-13-sse-bus-session-route-key-design.md §6（AC-G4-4）。
 *
 * ⭐⭐ **为什么这条判据必须存在（不是「顺手加的」）」：
 *   缺陷本体在 `runEventStream` 内部（路由键集只含 `sessionKey`）。
 *   但**键集怎么算**取决于调用方有没有把 api `sessionId` 传下来
 *   ⇒ 将来有人新增/改写调用点时**静默漏传** ⇒ 缺陷原地复活，
 *     而**所有行为级判据都还在绿**（它们直接调 `runEventStream` 并显式传 sessionId）。
 *   ⇒ 只有把「控制器传了没有」也钉住，才是真正的护栏。
 *
 * ⚠️ 反面（假绿）：断言「源码里出现了 `sessionId,` 字样」是**弱判据**
 *   （可能匹配到同文件别处的 sessionId）⇒ 本文件用**行为级**做法：
 *   实例化真实控制器 + mock agentService ⇒ 断言 mock 收到的 opts。
 */
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { AgentController } from './agent.controller'

describe('G-4 · 接线断言：runEvents → runEventStream 必带 api sessionId', () => {
	it('AC-G4-4 · 控制器把请求里的 api sessionId 透传给 runEventStream 的 opts', async () => {
		const captured: Array<{ sessionKey: string; opts: Record<string, unknown> }> = []

		// mock agentService：runEventStream 立刻吐一帧就结束（避免长挂 + 触发清理路径）
		const agentService = {
			runEventStream: vi.fn(async function* (sessionKey: string, opts: Record<string, unknown>) {
				captured.push({ sessionKey, opts })
				yield { type: 'heartbeat', data: {} }
			}),
			checkIdempotencyKey: vi.fn().mockResolvedValue(null),
		}
		const sessionsService = { findOne: vi.fn().mockResolvedValue({ id: 'sess-1' }) }

		const controller = new AgentController(
			agentService as never,
			sessionsService as never,
			{} as never,
			{} as never,
			{} as never,
		)

		const res = {
			setHeader: vi.fn(),
			write: vi.fn(),
			end: vi.fn(),
			on: vi.fn(),
			off: vi.fn(),
			writableFinished: false,
		}

		await controller.runEvents(
			'sess-1',
			'thread-1', // ⚠️ 与 sessionId **不等** —— 「重跑后的会话」形态
			undefined,
			{ user: { sub: 'u1' } } as never,
			res as never,
		)

		expect(captured).toHaveLength(1)
		// 订阅键仍按既有口径（threadId 优先）
		expect(captured[0]!.sessionKey).toBe('thread-1')
		// ⭐ **必须**带上 api sessionId —— 否则路由键集退化为单键 ⇒ 事件 100% 丢弃
		expect(captured[0]!.opts.sessionId).toBe('sess-1')
	})
})
