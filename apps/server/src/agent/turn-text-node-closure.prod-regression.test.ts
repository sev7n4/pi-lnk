/**
 * 闸门四 L1 补写 · 真实生产数据回归判据（spec 2026-12-16 §4 / §6 判据 3、5）。
 *
 * ## 为什么要有这个文件
 *
 * 本包的纯函数判据（`turn-text-node-closure.test.ts`）用的是**手搓的** ledger 事件；
 * 而事故的真正形态是「创建场景 + 无 node_id + toolCallId 配对」。
 * ⇒ 若纯函数判据的 fixture 形状与生产不符，就会出现「单测全绿但生产救不回」——
 *   这正是 2026-12-16 实测踩到的问题（第一版实现只认 node_id ⇒ L1 永不触发）。
 *
 * 本文件的 fixture **逐字段照抄生产 sqlite 取证**（事故 `cmxpmwjrh0b4ao201ealwkll2`）：
 *
 *   gSeq 1595 tool_call   toolCallId=call_5493c0090bec450d955d799b
 *                        args = {target_type, prompt, content(1915 字)}   ← 无 node_id
 *   gSeq 1596 tool_result toolCallId=call_5493c0090bec450d955d799b
 *                        result.details.actions[0].payload.id = text-1797395666188-25
 *
 *   gSeq 1964 tool_call   toolCallId=call_41d5c6a4b06045bc962c7386  content(657 字)
 *   gSeq 1965 tool_result toolCallId=call_41d5c6a4b06045bc962c7386
 *                        actions[0].payload.id = text-1797395687900-26
 *
 * ## 判据
 *
 *   ① 两次创建的内容**各自精确落回自己的节点**（不串台）；
 *   ② 补写动作写进画布后，`data.content` **逐字节**等于模型原始正文；
 *   ③ 补写后节点 status=completed（不再被判为「未落地」⇒ 不无限补写）。
 */
import { describe, expect, it } from 'vitest'
import type { CanvasData } from '@lnkpi/shared'
import {
	alignIntendedContent,
	buildBackfillActions,
	decideTurnClosure,
	extractIntendedContent,
	findUnfilledTextNodes,
	verifyBackfilledContent,
} from './turn-text-node-closure'

/** 生产实测：全剧大纲正文 1915 字（截取头尾以保持 fixture 可读，内容长度按真实值断言）。 */
const OUTLINE_HEAD = '# 全剧大纲 ·《回声公寓》\n\n## 基础信息\n- 类型：悬疑 × 治愈（漫剧 / 完整叙事，12 集）'
const OUTLINE_TAIL = '搬进 404 的老记者发现每晚 3:13'
const OUTLINE = `${OUTLINE_HEAD}${'·'.repeat(1915 - OUTLINE_HEAD.length - OUTLINE_TAIL.length)}${OUTLINE_TAIL}`
const EP01_HEAD = '# EP01 第一格「3:13」· 回声公寓\n\n**规格**：竖屏 9:16 / 约 70 秒'
const EP01 = `${EP01_HEAD}${'·'.repeat(657 - EP01_HEAD.length)}`

const NODE_OUTLINE = 'text-1797395666188-25'
const NODE_EP01 = 'text-1797395687900-26'

/** 生产形状的 tool_call（args 无 node_id —— 创建场景）。 */
function prodToolCall(callId: string, content: string): { type: string; data: string } {
	return {
		type: 'tool_call',
		data: JSON.stringify({
			toolCallId: callId,
			name: 'upsert_media_node',
			toolName: 'upsert_media_node',
			args: { target_type: 'text', prompt: '标题', content },
		}),
	}
}

/** 生产形状的 tool_result（details.actions 里是那次调用真实创建的节点 id）。 */
function prodToolResult(callId: string, nodeId: string): { type: string; data: string } {
	return {
		type: 'tool_result',
		data: JSON.stringify({
			toolCallId: callId,
			name: 'upsert_media_node',
			toolName: 'upsert_media_node',
			isError: false,
			result: {
				content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { nodeId: nodeId } }) }],
				details: {
					actions: [
						{
							type: 'add_node',
							payload: {
								id: nodeId,
								nodeType: 'text',
								position: { x: 0, y: 0 },
								data: { title: '标题', manifestKey: 'upsert_media_text', prompt: '标题', status: 'draft' },
							},
						},
					],
					affectedCount: 1,
					_signal: { status: 'ok' },
				},
			},
		}),
	}
}

/** 事故发生时的画布态：两个 draft 空节点 + 一个已完成的 digest 节点。 */
function accidentCanvas(): CanvasData {
	return {
		nodes: [
			{
				id: NODE_OUTLINE,
				type: 'text',
				position: { x: 0, y: 0 },
				data: { title: '全剧大纲 · 回声公寓', status: 'draft', prompt: '全剧大纲 · 回声公寓' },
			},
			{
				id: NODE_EP01,
				type: 'text',
				position: { x: 0, y: 0 },
				data: { title: 'EP01 第一格「3:13」· 回声公寓', status: 'draft', prompt: 'EP01 第一格' },
			},
			{
				id: 'digest-canvas',
				type: 'text',
				position: { x: 0, y: 0 },
				data: { title: '画布总览', status: 'completed', content: '总览正文' },
			},
		],
		edges: [],
	} as CanvasData
}

/** 本轮画布动作：两次 add_node（生产真实形态）。 */
const ACCIDENT_ACTIONS = [
	{
		type: 'add_node',
		payload: { id: NODE_OUTLINE, nodeType: 'text', position: { x: 0, y: 0 }, data: { status: 'draft' } },
	},
	{
		type: 'add_node',
		payload: { id: NODE_EP01, nodeType: 'text', position: { x: 0, y: 0 }, data: { status: 'draft' } },
	},
] as never[]

/** 生产 ledger 全量（本回合 4 条相关事件）。 */
const PROD_LEDGER = [
	prodToolCall('call_5493c0090bec450d955d799b', OUTLINE),
	prodToolResult('call_5493c0090bec450d955d799b', NODE_OUTLINE),
	prodToolCall('call_41d5c6a4b06045bc962c7386', EP01),
	prodToolResult('call_41d5c6a4b06045bc962c7386', NODE_EP01),
]

describe('事故形态回归：cmxpmwjrh0b4ao201ealwkll2 的两个空节点必须能被救回', () => {
	it('检出两个未落地节点（draft + 空正文），digest 节点不误报', () => {
		const unfilled = findUnfilledTextNodes(accidentCanvas(), ACCIDENT_ACTIONS)
		expect(unfilled.map((n) => n.nodeId)).toEqual([NODE_OUTLINE, NODE_EP01])
	})

	it('⭐ 从生产 ledger 精确恢复两份正文，各归各位（不串台）', () => {
		const intended = extractIntendedContent(PROD_LEDGER)
		const unfilled = findUnfilledTextNodes(accidentCanvas(), ACCIDENT_ACTIONS)
		const aligned = alignIntendedContent(intended, unfilled, { allowOrderFallback: true })
		const decision = decideTurnClosure(unfilled, aligned)

		expect(decision.unrecoverable, '两个节点都必须可救 —— 否则用户在生产上拿不回内容').toHaveLength(0)
		expect(decision.recoverable).toHaveLength(2)

		const byId = new Map(decision.recoverable.map((r) => [r.nodeId, r.content]))
		expect(byId.get(NODE_OUTLINE)).toBe(OUTLINE)
		expect(byId.get(NODE_EP01)).toBe(EP01)
		// 长度与生产取证一致（1915 / 657）
		expect(byId.get(NODE_OUTLINE)!.length).toBe(1915)
		expect(byId.get(NODE_EP01)!.length).toBe(657)
	})

	it('⭐ 补写后落库态逐字节等于模型原始正文（闸门三读回口径）', () => {
		const intended = extractIntendedContent(PROD_LEDGER)
		const unfilled = findUnfilledTextNodes(accidentCanvas(), ACCIDENT_ACTIONS)
		const aligned = alignIntendedContent(intended, unfilled, { allowOrderFallback: true })
		const decision = decideTurnClosure(unfilled, aligned)

		// 模拟 applier 应用补写动作（生产走事务内 applier；此处只验动作语义）。
		const actions = buildBackfillActions(decision.recoverable)
		const canvas = accidentCanvas()
		for (const action of actions) {
			const payload = action.payload as { id: string; data: Record<string, unknown> }
			const node = canvas.nodes.find((n) => n.id === payload.id)!
			node.data = { ...node.data, ...payload.data }
		}

		expect(
			verifyBackfilledContent(canvas, decision.recoverable),
			'补写后读回必须逐字节相等 —— 否则补写等于没写',
		).toBe(true)
		expect(canvas.nodes.find((n) => n.id === NODE_OUTLINE)!.data.content).toBe(OUTLINE)
		expect(canvas.nodes.find((n) => n.id === NODE_EP01)!.data.status).toBe('completed')
	})

	it('⭐ 补写后再判定 ⇒ 零命中（不无限补写）', () => {
		const intended = extractIntendedContent(PROD_LEDGER)
		const unfilled = findUnfilledTextNodes(accidentCanvas(), ACCIDENT_ACTIONS)
		const aligned = alignIntendedContent(intended, unfilled, { allowOrderFallback: true })
		const decision = decideTurnClosure(unfilled, aligned)

		const canvas = accidentCanvas()
		for (const action of buildBackfillActions(decision.recoverable)) {
			const payload = action.payload as { id: string; data: Record<string, unknown> }
			const node = canvas.nodes.find((n) => n.id === payload.id)!
			node.data = { ...node.data, ...payload.data }
		}
		expect(findUnfilledTextNodes(canvas, ACCIDENT_ACTIONS)).toEqual([])
	})

	it('⭐ 跨回合污染防护：只有上一回合的意图时，本回合节点零命中（不张冠李戴）', () => {
		// 模拟「上一回合的 tool_call 也在同一 thread 账本里」的最坏情况。
		const crossTurnLedger = [
			prodToolCall('call_OLD', '上一回合的正文，绝不能写进本回合节点'),
			prodToolResult('call_OLD', 'text-OLD-round'),
			...PROD_LEDGER,
		]
		const intended = extractIntendedContent(crossTurnLedger)
		const unfilled = findUnfilledTextNodes(accidentCanvas(), ACCIDENT_ACTIONS)
		// 无 runId ⇒ 顺序兜底禁用（只允许确定性配对）。
		const aligned = alignIntendedContent(intended, unfilled, { allowOrderFallback: false })
		const decision = decideTurnClosure(unfilled, aligned)

		expect(decision.recoverable).toHaveLength(2)
		for (const r of decision.recoverable) {
			expect(r.content, '绝不能混入上一回合的正文').not.toContain('上一回合的正文')
		}
	})
})
