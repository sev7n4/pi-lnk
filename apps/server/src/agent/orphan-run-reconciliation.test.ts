/**
 * 孤儿回合消息对账——纯函数判据测试（spec AC-1/2/3/6 + 变异点）。
 *
 * fixture 逐字段对齐生产形状：
 * - 扫描行 = `OrphanScanRow`（phase 1 最小投影）；
 * - 重建输入 = `PersistedExecutionEvent[]`（由 `ledgerRowToPersistedEvent` 从
 *   `AgentEvent` 行转换而来——形状以 packages/shared/src/agentTrace.ts 为准）。
 */
import { describe, expect, it } from 'vitest'
import {
	ORPHAN_SCAN_DEFAULTS,
	reconstructSnapshotFromLedger,
	selectOrphanRuns,
	type OrphanScanRow,
} from './orphan-run-reconciliation'
import type { PersistedExecutionEvent } from '@lnkpi/shared'

const NOW = 1_800_000_000_000
const QUIET = ORPHAN_SCAN_DEFAULTS.quietMs

function scanRow(partial: Partial<OrphanScanRow> & { threadId: string; runId: string }): OrphanScanRow {
	return { type: 'text', ts: NOW - QUIET - 1_000, ...partial }
}

describe('selectOrphanRuns（AC-2/AC-6）', () => {
	it('AC-2：已有 AgentMessage 行的 (threadId, runId) 被排除', () => {
		const rows: OrphanScanRow[] = [
			scanRow({ threadId: 't1', runId: 'r1' }),
			scanRow({ threadId: 't1', runId: 'r2' }),
		]
		const out = selectOrphanRuns(rows, new Set(['t1|r1']), NOW)
		expect(out.map((c) => c.runId)).toEqual(['r2'])
	})

	it('AC-6：runId 为空的行不参与分组', () => {
		const rows: OrphanScanRow[] = [
			scanRow({ threadId: 't1', runId: '' }),
			scanRow({ threadId: 't1', runId: 'ok' }),
		]
		const out = selectOrphanRuns(rows, new Set(), NOW)
		expect(out.map((c) => c.runId)).toEqual(['ok'])
	})

	it('quiet 未满 10min 的 run 跳过（在跑的 run 等下一轮扫描）', () => {
		const rows: OrphanScanRow[] = [
			scanRow({ threadId: 't1', runId: 'fresh', ts: NOW - QUIET + 1_000 }),
			scanRow({ threadId: 't1', runId: 'stale', ts: NOW - QUIET - 1_000 }),
		]
		const out = selectOrphanRuns(rows, new Set(), NOW)
		expect(out.map((c) => c.runId)).toEqual(['stale'])
	})

	it('lastEventAt 取分组内最大 ts；eventCount 计全部行', () => {
		const rows: OrphanScanRow[] = [
			scanRow({ threadId: 't1', runId: 'r1', ts: NOW - QUIET - 5_000 }),
			scanRow({ threadId: 't1', runId: 'r1', ts: NOW - QUIET - 1_000, type: 'tool_result' }),
			scanRow({ threadId: 't1', runId: 'r1', ts: NOW - QUIET - 9_000, type: 'tool_call' }),
		]
		const [c] = selectOrphanRuns(rows, new Set(), NOW)
		expect(c.lastEventAt).toBe(NOW - QUIET - 1_000)
		expect(c.eventCount).toBe(3)
	})
})

// ── 重建 fixture：形状对齐 ledgerRowToPersistedEvent 的输出（agent.service.ts）──
function textEv(gSeq: number, text: string, messageIndex = 0): PersistedExecutionEvent {
	return { type: 'text', data: { text }, gSeq, seq: gSeq, ts: NOW - 1000, messageIndex }
}
function ev(gSeq: number, type: string, data: unknown = {}): PersistedExecutionEvent {
	return { type, data, gSeq, seq: gSeq, ts: NOW - 1000, messageIndex: 0 }
}

describe('reconstructSnapshotFromLedger（AC-1/AC-3）', () => {
	it('AC-1：assistantText = text 段按 gSeq 序拼接（乱序输入也按 gSeq 归位）', () => {
		const snap = reconstructSnapshotFromLedger([
			textEv(30, '第三段'),
			textEv(10, '第一段'),
			textEv(20, '第二段'),
			ev(40, 'turn_usage'),
		])
		expect(snap?.assistantText).toBe('第一段第二段第三段')
	})

	it('AC-3a：账本含 error 行 ⇒ failed=true 且 sawTerminalEvent=true', () => {
		const snap = reconstructSnapshotFromLedger([textEv(10, '开头'), ev(20, 'error', { message: '429' })])
		expect(snap?.failed).toBe(true)
		expect(snap?.sawTerminalEvent).toBe(true)
	})

	it('AC-3b：无终态证据 ⇒ sawTerminalEvent=false（落库标 truncated，不谎称收束）', () => {
		const snap = reconstructSnapshotFromLedger([textEv(10, '前缀'), ev(20, 'tool_call')])
		expect(snap?.failed).toBe(false)
		expect(snap?.sawTerminalEvent).toBe(false)
	})

	it('executionEvents 只保留兼容集类型（text 不入——正文已拼接）', () => {
		const snap = reconstructSnapshotFromLedger([
			textEv(10, '正文'),
			ev(20, 'tool_call', { name: 'get_node' }),
			ev(30, 'tool_result', {}),
			ev(35, 'thinking', {}),
			ev(40, 'turn_usage', {}),
		])
		expect(snap?.executionEvents.map((e) => e.type)).toEqual(['tool_call', 'tool_result', 'turn_usage'])
	})

	it('空账本 / 全部无 gSeq ⇒ null（不造假记录）', () => {
		expect(reconstructSnapshotFromLedger([])).toBeNull()
		expect(reconstructSnapshotFromLedger([{ type: 'text', data: { text: 'x' } }])).toBeNull()
	})

	it('变异点反向自检：gSeq 顺序敏感——把最大 gSeq 的 text 放末位会改变拼接结果', () => {
		const a = reconstructSnapshotFromLedger([textEv(10, 'A'), textEv(20, 'B')])
		const b = reconstructSnapshotFromLedger([textEv(20, 'B'), textEv(10, 'A')])
		expect(a?.assistantText).toBe('AB')
		expect(b?.assistantText).toBe('AB') // 排序归位后等价——判据打在排序键上
	})
})
