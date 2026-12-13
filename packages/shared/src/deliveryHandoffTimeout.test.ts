/**
 * G-3：交回件超时兜底（纯函数层）。
 *
 * 规格：docs/superpowers/specs/2026-12-13-delivery-handoff-timeout-design.md。
 *
 * ⭐ 口径**下沉到 shared** ⇒ 执行层（driver）只调用本模块的函数，不另写计时口径。
 * ⭐ 本层只回答「还要不要继续空扫」，**不**回答「事务该不该结束」——后者是产品语义，本单不做。
 */
import { describe, expect, it } from 'vitest'
import type { DeliveryExecution } from './deliveryExecution'
import type { ErrorCode } from './generationDiagnostics'
import {
	DEFAULT_HANDOFF_TIMEOUT_MS,
	handoffDeliveryExecution,
	handoffElapsedMs,
	isHandoffExpired,
	rearmDeliveryExecution,
} from './deliveryRepair'

const HOUR = 60 * 60 * 1000

function execAt(state: DeliveryExecution['state'], updatedAt: string, extra: Partial<DeliveryExecution> = {}): DeliveryExecution {
	return {
		id: 'exec-1',
		planDigest: 'digest-1',
		state,
		steps: [{ key: 'render', status: 'failed' }],
		createdAt: '2026-12-12T00:00:00.000Z',
		updatedAt,
		...extra,
	}
}

describe('G-3 · 交回件超时兜底（shared 纯函数层）', () => {
	it('AC-C19-a · 非 awaiting_user 态 ⇒ 无计时（返回 null / 不超时）', () => {
		const running = execAt('running', '2026-12-12T00:00:00.000Z')
		expect(handoffElapsedMs(running, Date.parse('2026-12-20T00:00:00.000Z'))).toBeNull()
		expect(isHandoffExpired(running, Date.parse('2026-12-20T00:00:00.000Z'))).toBe(false)
	})

	it('AC-C19-b · awaiting_user ⇒ 等待时长 = now - 交回时刻；到点才超时', () => {
		const exec = execAt('awaiting_user', '2026-12-12T00:00:00.000Z', {
			handoffAt: '2026-12-12T00:00:00.000Z',
		})
		const t0 = Date.parse('2026-12-12T00:00:00.000Z')
		expect(handoffElapsedMs(exec, t0 + HOUR)).toBe(HOUR)
		expect(isHandoffExpired(exec, t0 + 23 * HOUR)).toBe(false)
		expect(isHandoffExpired(exec, t0 + 24 * HOUR)).toBe(true)
		expect(isHandoffExpired(exec, t0 + 48 * HOUR)).toBe(true)
	})

	it('AC-C19-c · 计时起点用 handoffAt（**不是** updatedAt：后者会被任意写入推后）', () => {
		// ⭐⭐ 夹具走**真实交回构造器**（而非手工拼 exec）⇒ 本判据同时咬住两件事：
		//   ① 交回时**真的写了** `handoffAt`（否则回落 `updatedAt` ⇒ elapsed=0 ⇒ 永不超时）；
		//   ② 计时起点**优先取** `handoffAt`（`updatedAt` 被后续无关写入推后也不影响起点）。
		// ⚠️ 用手工夹具（直接写 handoffAt）会**假绿**：交回路径不写该字段时判据仍绿。
		const needs = execAt('needs_repair', '2026-12-12T00:00:00.000Z')
		const handed = handoffDeliveryExecution(needs, 'render', 'boom', '2026-12-12T00:00:00.000Z')
		// 模拟「交回后又有一次无关写入把 updatedAt 推后」
		const exec = { ...handed, updatedAt: '2026-12-19T00:00:00.000Z' }
		const now = Date.parse('2026-12-19T00:00:00.000Z')
		// ⚠️ 若误用 updatedAt 作起点 ⇒ elapsed=0 ⇒ 永不超时（判据必须能区分）
		expect(handoffElapsedMs(exec, now)).toBe(7 * 24 * HOUR)
		expect(isHandoffExpired(exec, now)).toBe(true)
	})

	it('AC-C19-d · 存量事务（无 handoffAt）⇒ 回落 updatedAt，不误判为「刚交回」', () => {
		const exec = execAt('awaiting_user', '2026-12-01T00:00:00.000Z')
		const now = Date.parse('2026-12-13T00:00:00.000Z')
		expect(handoffElapsedMs(exec, now)).toBe(12 * 24 * HOUR)
		expect(isHandoffExpired(exec, now)).toBe(true)
	})

	it('AC-C19-e · 阈值非法（非正数）⇒ 回落 24h 默认（禁「配 0 = 永不超时」的隐式语义）', () => {
		const exec = execAt('awaiting_user', '2026-12-12T00:00:00.000Z')
		const t0 = Date.parse('2026-12-12T00:00:00.000Z')
		expect(isHandoffExpired(exec, t0 + DEFAULT_HANDOFF_TIMEOUT_MS, 0)).toBe(true)
		expect(isHandoffExpired(exec, t0 + DEFAULT_HANDOFF_TIMEOUT_MS - 1, 0)).toBe(false)
		expect(isHandoffExpired(exec, t0 + DEFAULT_HANDOFF_TIMEOUT_MS - 1, Number.NaN)).toBe(false)
	})

	it('AC-C19-f · 非法时间戳 ⇒ 不超时（fail-open 于「停止扫描」，禁误杀正常事务）', () => {
		const exec = execAt('awaiting_user', 'not-a-date')
		expect(handoffElapsedMs(exec, Date.now())).toBeNull()
		expect(isHandoffExpired(exec, Date.now())).toBe(false)
	})

	it('AC-C19-g · 交回时写入 handoffAt；重新武装时清除（与交回件同生命周期）', () => {
		const needs = execAt('needs_repair', '2026-12-12T00:00:00.000Z')
		const handed = handoffDeliveryExecution(needs, 'render', 'boom', '2026-12-12T01:00:00.000Z')
		expect(handed.state).toBe('awaiting_user')
		expect(handed.handoffAt).toBe('2026-12-12T01:00:00.000Z')

		const withHandoff = {
			...handed,
			handoff: {
				stepKey: 'render' as const,
				stepStatus: 'failed' as const,
				failureReason: 'x',
				errorCode: 'unknown' as ErrorCode,
				repairOptions: [
					{
						kind: 'retry_render' as const,
						label: '重试渲染',
						addsPayment: false,
						estimatedDuration: '',
						expectedArtifact: '',
						reusePath: '',
					},
				],
				autoTried: [],
			},
		}
		const rearmed = rearmDeliveryExecution(withHandoff, 'retry_render', '2026-12-12T02:00:00.000Z')
		expect(rearmed.ok).toBe(true)
		if (rearmed.ok) {
			expect(rearmed.execution.state).toBe('running')
			// ⭐ 计时起点必须随交回件一并结束
			expect(rearmed.execution.handoffAt).toBeUndefined()
			expect(isHandoffExpired(rearmed.execution, Date.now())).toBe(false)
		}
	})
})
