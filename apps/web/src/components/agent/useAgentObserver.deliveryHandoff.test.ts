/**
 * S-18：交付执行「交回」信号通道（`useAgentObserver`）。
 *
 * 规格：docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md §12.1.2 (S-18)。
 *
 * ⭐⭐ **本判据打在缺陷真实发生的代码路径上**（2026-12-13 生产 CDP 取证）：
 *   缺陷 = 「**旁观模式**下 SSE 长连接收到的 `task_list` 帧被静默丢弃
 *   ⇒ 交回信号永远到不了画布 ⇒ 用户必须手动刷新页面」。
 *   ⇒ 本文件直接捕获 `createFollowUpTailListener` 收到的 `onEvent`，
 *     喂**真实帧形态**（`{type:'task_list', data:{items:[...]}}`），
 *     断言宿主 dep 回调被触发 ⇒ 咬得住「帧到了但没通知」这一层。
 *
 * ⚠️ **为什么不用静态断言**（「源码里含 delivery_handoff」）：
 *   静态断言**证明不了**它在生产形态下会触发（`import≠调用` 同族缺陷）。
 *
 * ⚠️ **会话归属检查的既有约束**：`useAgentObserver` 的 onEvent 首行是
 *   `if (getSessionId() !== sharedChannelSessionId) return`，
 *   而 `sharedChannelSessionId` 初值为 `''` ⇒ 本文件的「触发」用例让
 *   `getSessionId()` 也返回 `''` 以通过该检查；另有一条**反向**用例
 *   （`getSessionId()` 返回别的值 ⇒ 不触发）把该检查显式锁住。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { effectScope, ref } from 'vue'

/** 捕获 follow-up-tail 收到的 onEvent（生产里由 SSE 帧驱动）。 */
let capturedOnEvent: ((payload: { type: string; data: unknown }) => void) | null = null

vi.mock('./follow-up-tail', () => ({
	createFollowUpTailListener: vi.fn((deps: { onEvent?: (p: { type: string; data: unknown }) => void }) => {
		capturedOnEvent = deps.onEvent ?? null
		return {
			start: vi.fn(),
			stop: vi.fn(),
			dispose: vi.fn(),
			abort: vi.fn(),
			resubscribe: vi.fn(),
		}
	}),
	isTurnTerminal: (t: string) => ['done', 'turn_ack', 'error', 'turn_not_submitted'].includes(t),
}))

vi.mock('./shared-subscription', () => ({
	createSharedSubscription: vi.fn(() => ({
		start: vi.fn(),
		setVisible: vi.fn(),
		status: vi.fn(() => ({ degraded: false, leader: true })),
		broadcast: vi.fn(),
		subscribe: vi.fn(() => () => {}),
	})),
	needsStart: vi.fn(() => true),
	shouldAbortConnection: vi.fn(() => false),
	shouldOpenConnection: vi.fn(() => true),
}))

vi.mock('@/services/points-events', () => ({
	connectPointEvents: vi.fn(() => ({ close: vi.fn() })),
}))

const { useAgentObserver } = await import('./useAgentObserver')

/** deps 的最小形状（只需 `handleEvent` 可断言）。 */
interface TestDeps extends Record<string, unknown> {
	handleEvent: ReturnType<typeof vi.fn>
}

/** 最小 deps 假实现：只提供被顶层触碰到的字段。 */
function makeDeps(over: Record<string, unknown> = {}): TestDeps {
	return {
		agentThreadId: ref('t1'),
		getSessionId: () => '',
		agent: {
			isStreaming: false,
			messages: [],
			trackTurnSettled: vi.fn(),
			trackCreditTx: vi.fn(),
			trackTaskUpdate: vi.fn(),
			finishStreaming: vi.fn(),
			clearMessages: vi.fn(),
			appendMessage: vi.fn(),
			startAssistantMessage: vi.fn(),
			appendText: vi.fn(),
			replaceLastAssistant: vi.fn(),
		},
		handleEvent: vi.fn(),
		reconcileLatestAssistant: vi.fn().mockResolvedValue(undefined),
		mainTurnSuspended: ref(false),
		runCancelled: ref(false),
		scrollToBottom: vi.fn(),
		authHeaders: () => ({}),
		emitCanvasActions: vi.fn(),
		emitTurnComplete: vi.fn(),
		setPoints: vi.fn(),
		reloadAuthoritativeHistory: vi.fn(),
		...over,
	} as TestDeps
}

/** 在一个 Vue 作用域里建 observer（避免生命周期钩子告警）。 */
function buildObserver(deps: TestDeps) {
	const scope = effectScope()
	const api = scope.run(() => useAgentObserver(deps as never))!
	return { api, scope }
}

describe('S-18 · useAgentObserver 交付执行交回信号通道', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		capturedOnEvent = null
	})

	it('旁观模式（画布页常态）：task_list 含 needs_user ⇒ 触发交回信号', () => {
		const deps = makeDeps()
		buildObserver(deps)
		expect(capturedOnEvent).toBeTruthy()

		capturedOnEvent!({
			type: 'task_list',
			data: { items: [{ id: 'dexec:timeline', title: '时间线', status: 'needs_user' }] },
		})

		// ⭐ 合成事件（复用既有 handleEvent 键 ⇒ 不新增 agent rail 注入契约键）
		expect(deps.handleEvent).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'delivery_handoff' }),
		)
	})

	it('旁观模式：task_list 只有 retrying（自愈中）⇒ **不**触发（非终态不打扰）', () => {
		const deps = makeDeps()
		buildObserver(deps)

		capturedOnEvent!({
			type: 'task_list',
			data: { items: [{ id: 'dexec:timeline', title: '时间线', status: 'retrying' }] },
		})

		expect(deps.handleEvent).not.toHaveBeenCalled()
	})

	it('旁观模式：非 task_list 帧 ⇒ 不触发', () => {
		const deps = makeDeps()
		buildObserver(deps)

		capturedOnEvent!({ type: 'text_delta', data: { text: 'x' } })
		capturedOnEvent!({ type: 'heartbeat', data: {} })

		expect(deps.handleEvent).not.toHaveBeenCalled()
	})

	it('会话归属不匹配 ⇒ 不触发（既有归属检查不被绕过）', () => {
		const deps = makeDeps({ getSessionId: () => 'other-session' })
		buildObserver(deps)

		capturedOnEvent!({
			type: 'task_list',
			data: { items: [{ id: 'dexec:timeline', title: '时间线', status: 'needs_user' }] },
		})

		expect(deps.handleEvent).not.toHaveBeenCalled()
	})

	it('本端回合模式：同样触发（两种模式都覆盖，不因 ownTurn 分支重复或丢失）', () => {
		const deps = makeDeps()
		const { api } = buildObserver(deps)
		api.ownTurnViaObserver.value = true

		capturedOnEvent!({
			type: 'task_list',
			data: { items: [{ id: 'dexec:timeline', title: '时间线', status: 'needs_user' }] },
		})

		expect(deps.handleEvent).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'delivery_handoff' }),
		)
	})
})
