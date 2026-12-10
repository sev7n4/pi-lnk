/**
 * SessionEventBus delivery_execution 通道（A4b 执行事务进度投影）。
 *
 * 规格：2026-12-11-delivery-execution-transaction-design.md §2.4 / §2.5 / AC-B7。
 *
 * ⭐ 本通道存在的理由（回代码核实）：既有 `task_list` 事件**只**从 runtime 工具结果的
 * `details.todo.diff` 提取 ⇒ 模型不调 `todo_write` 就没有 task 事件；而执行事务的进度
 * 是**服务端按计划推进**出来的（模型不参与）⇒ 必须有一条非工具结果派生的通道。
 *
 * 变异自检要点：
 * - 去掉 listenerCount 清理 ⇒ 「注册表清空（防泄漏）」用例红；
 * - 误加迟到回放 ⇒ 「刻意无迟到回放」用例红；
 * - 广播代替按 key 路由 ⇒ 「不同 key 不串台 / 无路由键丢弃」用例红；
 * - 去掉同 fn 去重 ⇒ 「重复订阅只计一次」用例红。
 *
 * ⭐ 变异自检实录（等价变异的典型）：「只删 `if (!ev.sessionId) return`」**转不了红**
 * —— 因为下一行 `get(ev.sessionId)?.emit()` 对 `undefined` 天然空操作 ⇒ 行为等价。
 * ⇒ 路由缺陷只能用「广播」类变异检出（脚本里的 B1 / B1b），
 * 这条等价变异本身说明：**「无路由键静默丢弃」靠的是 `?.` 空链，而不是那行 guard**。
 */
import { describe, expect, it, vi } from 'vitest'
import { SessionEventBus, type DeliveryExecutionBusEvent } from './session-event-bus.service'

function ev(over: Partial<DeliveryExecutionBusEvent> = {}): DeliveryExecutionBusEvent {
	return {
		sessionId: 't1',
		nodeId: 'v1',
		state: 'running',
		steps: [
			{ key: 'generate', status: 'done' },
			{ key: 'timeline', status: 'running' },
			{ key: 'render', status: 'pending' },
		],
		...over,
	}
}

describe('SessionEventBus delivery_execution 通道', () => {
	it('emit → 同 key 订阅者收到；不同 key 不串台', () => {
		const bus = new SessionEventBus()
		const a = vi.fn()
		const b = vi.fn()
		bus.subscribeSessionDeliveryExecution('t1', a)
		bus.subscribeSessionDeliveryExecution('t2', b)
		bus.emitDeliveryExecution(ev())
		expect(a).toHaveBeenCalledTimes(1)
		expect(b).not.toHaveBeenCalled()
		expect(a.mock.calls[0]![0]).toMatchObject({ nodeId: 'v1', state: 'running' })
		expect(a.mock.calls[0]![0].steps.map((s) => s.key)).toEqual(['generate', 'timeline', 'render'])
	})

	it('无路由键 emit 静默丢弃（不广播给所有订阅者）', () => {
		const bus = new SessionEventBus()
		const fn = vi.fn()
		bus.subscribeSessionDeliveryExecution('t1', fn)
		bus.emitDeliveryExecution(ev({ sessionId: undefined }))
		expect(fn).not.toHaveBeenCalled()
	})

	it('退订后不再收到；全部退订后注册表清空（防泄漏）', () => {
		const bus = new SessionEventBus()
		const fn = vi.fn()
		const unsub = bus.subscribeSessionDeliveryExecution('t1', fn)
		unsub()
		bus.emitDeliveryExecution(ev())
		expect(fn).not.toHaveBeenCalled()
		expect((bus as unknown as { deliveryExecutionEmitters: Map<string, unknown> }).deliveryExecutionEmitters.size).toBe(0)
	})

	it('同一 fn 重复订阅只计一次（与既有通道同款去重）', () => {
		const bus = new SessionEventBus()
		const fn = vi.fn()
		const u1 = bus.subscribeSessionDeliveryExecution('t1', fn)
		const u2 = bus.subscribeSessionDeliveryExecution('t1', fn)
		bus.emitDeliveryExecution(ev())
		expect(fn).toHaveBeenCalledTimes(1)
		// 去重共享一次注册：单次退订即完全移除
		u1()
		u2()
		expect((bus as unknown as { deliveryExecutionEmitters: Map<string, unknown> }).deliveryExecutionEmitters.size).toBe(0)
	})

	it('刻意无迟到回放：emit 后新订阅者不补投旧事件（进度是易失瞬时态）', () => {
		const bus = new SessionEventBus()
		const late = vi.fn()
		bus.emitDeliveryExecution(ev()) // 无订阅者，事件即丢（权威态在 node.data.deliveryExecution）
		bus.subscribeSessionDeliveryExecution('t1', late)
		expect(late).not.toHaveBeenCalled()
	})

	it('多订户同 key：全部收到（多设备/多标签）', () => {
		const bus = new SessionEventBus()
		const a = vi.fn()
		const b = vi.fn()
		bus.subscribeSessionDeliveryExecution('t1', a)
		bus.subscribeSessionDeliveryExecution('t1', b)
		bus.emitDeliveryExecution(ev())
		expect(a).toHaveBeenCalledTimes(1)
		expect(b).toHaveBeenCalledTimes(1)
	})
})
