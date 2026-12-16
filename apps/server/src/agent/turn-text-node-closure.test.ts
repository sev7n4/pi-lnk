/**
 * 回合终态收束判据（spec 2026-12-16 §4 闸门四 / §6 判据 5）。
 *
 * 事故 `cmxpmwjrh0b4ao201ealwkll2`：系统**当场就检测到**了空正文节点
 * （日志 `turn_text_nodes_unfilled`），但只 warn 不处置 ⇒ assistant 仍宣称「已写好」。
 * ⇒ 判据必须覆盖「处置」本身，不只是「检测」。
 *
 * ⚠️ **判据形状纪律**：ledger 事件必须按**生产真实形状**构造 ——
 * tool_call = `{toolCallId, name, toolName, args}`；tool_result = `{toolCallId, name, toolName, result:{content,details}}`，
 * 且 `details.actions[].payload.id` = 那次调用真实创建的节点 id。
 * 生产实证（事故会话）：
 *   gSeq 1595 tool_call   toolCallId=call_5493c…  args.content 1915 字（无 node_id）
 *   gSeq 1596 tool_result toolCallId=call_5493c…  actions[0].payload.id=text-1797395666188-25
 */
import { describe, expect, it } from 'vitest'
import type { CanvasAction, CanvasData } from '@lnkpi/shared'
import {
	alignIntendedContent,
	buildBackfillActions,
	buildPendingFillActions,
	decideTurnClosure,
	extractIntendedContent,
	findUnfilledTextNodes,
	verifyBackfilledContent,
} from './turn-text-node-closure'

function canvas(nodes: { id: string; data?: Record<string, unknown> }[]): CanvasData {
	return {
		nodes: nodes.map((n) => ({
			id: n.id,
			type: 'text',
			position: { x: 0, y: 0 },
			data: n.data ?? {},
		})),
		edges: [],
	} as CanvasData
}

const addText = (id: string): CanvasAction =>
	({
		type: 'add_node',
		payload: { id, nodeType: 'text', position: { x: 0, y: 0 }, data: { status: 'draft' } },
	}) as CanvasAction

/** ledger 事件：模型的 tool_call 原始 args（生产形状）。 */
function toolCallEvent(
	name: string,
	args: Record<string, unknown>,
	toolCallId = 'call-1',
): { type: string; data: string } {
	return {
		type: 'tool_call',
		data: JSON.stringify({ toolCallId, name, toolName: name, args }),
	}
}

/** ledger 事件：工具回执（生产形状：details.actions 里是那次调用真实作用的节点 id）。 */
function toolResultEvent(
	name: string,
	toolCallId: string,
	actionIds: string[],
): { type: string; data: string } {
	return {
		type: 'tool_result',
		data: JSON.stringify({
			toolCallId,
			name,
			toolName: name,
			isError: false,
			result: {
				content: [{ type: 'text', text: JSON.stringify({ ok: true, data: {} }) }],
				details: {
					actions: actionIds.map((id) => ({ type: 'add_node', payload: { id, nodeType: 'text' } })),
				},
			},
		}),
	}
}

describe('findUnfilledTextNodes — 检出「本轮新建且收束后无正文」的文本节点', () => {
	it('事故形态：新建节点停在 draft + 空正文 ⇒ 命中并带标题', () => {
		const c = canvas([
			{ id: 'text-old', data: { status: 'completed', content: '旧正文' } },
			{ id: 'text-new', data: { status: 'draft', title: '全剧大纲 · 回声公寓' } },
		])
		const out = findUnfilledTextNodes(c, [addText('text-new')])
		expect(out).toHaveLength(1)
		expect(out[0]!.nodeId).toBe('text-new')
		expect(out[0]!.title).toBe('全剧大纲 · 回声公寓')
	})

	it('修复后形态：正文已落库 ⇒ 零命中（零告警判据）', () => {
		const c = canvas([
			{ id: 'text-new', data: { status: 'completed', content: '大纲正文…' } },
		])
		expect(findUnfilledTextNodes(c, [addText('text-new')])).toEqual([])
	})

	it('非本轮节点不命中（零假阳）', () => {
		const c = canvas([{ id: 'text-old', data: { status: 'draft' } }])
		expect(findUnfilledTextNodes(c, [addText('text-new')])).toEqual([])
	})
})

describe('extractIntendedContent — 只认模型原始意图，不认入参回声', () => {
	it('tool_call 的 args.content ⇒ 被取出（带 node_id 的更新场景）', () => {
		const evs = [
			toolCallEvent('set_node_text', { node_id: 'text-1', content: '正文' }),
		]
		const out = extractIntendedContent(evs)
		expect(out.byNodeId.get('text-1')).toBe('正文')
	})

	it('⚠️ tool_result（入参回声）不被当作意图来源', () => {
		const evs = [
			{
				type: 'tool_result',
				data: JSON.stringify({ name: 'upsert_media_node', args: { content: '回声内容' } }),
			},
		]
		expect(extractIntendedContent(evs).byNodeId.size).toBe(0)
	})

	it('空白 content 不算意图（避免补写空正文）', () => {
		const evs = [toolCallEvent('upsert_media_node', { content: '   ' })]
		expect(extractIntendedContent(evs).byNodeId.size).toBe(0)
	})

	it('损坏的 JSON 不炸（fail-soft）', () => {
		const evs = [{ type: 'tool_call', data: '{not json' }]
		expect(extractIntendedContent(evs).byNodeId.size).toBe(0)
	})

	// ── 事故形态回归：创建场景（模型无从得知服务端分配的 nodeId）──
	it('⭐ 事故形态：创建场景（args 无 node_id）⇒ toolCallId 配对仍能定位到节点', () => {
		const evs = [
			toolCallEvent('upsert_media_node', { target_type: 'text', content: '1915 字大纲' }, 'call-A'),
			toolResultEvent('upsert_media_node', 'call-A', ['text-1797395666188-25']),
		]
		const out = extractIntendedContent(evs)
		expect(
			out.byNodeId.get('text-1797395666188-25'),
			'创建场景必须能定位 —— 否则闸门四 L1 永不触发，事故的 1915 字正文拿不回来',
		).toBe('1915 字大纲')
		expect(out.unlocated).toHaveLength(0)
	})

	it('⭐ 两次创建各自的内容不会串台（toolCallId 精确绑定）', () => {
		const evs = [
			toolCallEvent('upsert_media_node', { content: '大纲正文' }, 'call-A'),
			toolResultEvent('upsert_media_node', 'call-A', ['text-A']),
			toolCallEvent('upsert_media_node', { content: 'EP01 正文' }, 'call-B'),
			toolResultEvent('upsert_media_node', 'call-B', ['text-B']),
		]
		const out = extractIntendedContent(evs)
		expect(out.byNodeId.get('text-A')).toBe('大纲正文')
		expect(out.byNodeId.get('text-B')).toBe('EP01 正文')
	})

	it('tool_call 缺 tool_result ⇒ 落入 unlocated（交顺序兜底），不臆造节点', () => {
		const evs = [toolCallEvent('upsert_media_node', { content: '正文' }, 'call-A')]
		const out = extractIntendedContent(evs)
		expect(out.byNodeId.size).toBe(0)
		expect(out.unlocated).toEqual(['正文'])
	})
})

describe('alignIntendedContent — 确定性配对优先，顺序兜底受回合隔离约束', () => {
	it('确定性配对命中 ⇒ 直接对齐（无歧义）', () => {
		const intended = extractIntendedContent([
			toolCallEvent('upsert_media_node', { content: '正文' }, 'call-A'),
			toolResultEvent('upsert_media_node', 'call-A', ['text-1']),
		])
		const out = alignIntendedContent(
			intended,
			[
				{ nodeId: 'text-1', title: 'A' },
				{ nodeId: 'text-2', title: 'B' },
			],
			{ allowOrderFallback: true },
		)
		expect(out.get('text-1')).toBe('正文')
		expect(out.has('text-2')).toBe(false)
	})

	it('确定性配对命中的节点不被顺序兜底覆盖（不用推断盖事实）', () => {
		const intended = extractIntendedContent([
			toolCallEvent('upsert_media_node', { content: '配对的' }, 'call-A'),
			toolResultEvent('upsert_media_node', 'call-A', ['text-2']),
			toolCallEvent('upsert_media_node', { content: '未定位的' }, 'call-B'),
		])
		const out = alignIntendedContent(
			intended,
			[
				{ nodeId: 'text-1', title: 'A' },
				{ nodeId: 'text-2', title: 'B' },
			],
			{ allowOrderFallback: true },
		)
		expect(out.get('text-2')).toBe('配对的')
		expect(out.get('text-1')).toBe('未定位的')
	})

	it('顺序兜底：未定位意图按顺序配到未对齐节点', () => {
		const intended = extractIntendedContent([
			toolCallEvent('upsert_media_node', { content: '第一段' }, 'call-1'),
			toolCallEvent('upsert_media_node', { content: '第二段' }, 'call-2'),
		])
		const out = alignIntendedContent(
			intended,
			[
				{ nodeId: 'text-1', title: 'A' },
				{ nodeId: 'text-2', title: 'B' },
			],
			{ allowOrderFallback: true },
		)
		expect(out.get('text-1')).toBe('第一段')
		expect(out.get('text-2')).toBe('第二段')
	})

	it('⭐ 跨回合（allowOrderFallback=false）⇒ 顺序兜底禁用，绝不把旧正文写进新节点', () => {
		const intended = extractIntendedContent([
			toolCallEvent('upsert_media_node', { content: '上一回合的正文' }, 'call-old'),
		])
		const out = alignIntendedContent(
			intended,
			[{ nodeId: 'text-new', title: '本回合的新节点' }],
			{ allowOrderFallback: false },
		)
		expect(out.size, '张冠李戴比空节点更危险 ⇒ 必须零命中').toBe(0)
	})

	it('意图数量少于节点数 ⇒ 只配对能配上的，不臆造', () => {
		const intended = extractIntendedContent([
			toolCallEvent('upsert_media_node', { content: '第一段' }, 'call-1'),
		])
		const out = alignIntendedContent(
			intended,
			[
				{ nodeId: 'text-1', title: 'A' },
				{ nodeId: 'text-2', title: 'B' },
			],
			{ allowOrderFallback: true },
		)
		expect(out.get('text-1')).toBe('第一段')
		expect(out.has('text-2')).toBe(false)
	})
})

describe('decideTurnClosure — 两级处置的裁决（spec §7 产品裁决）', () => {
	it('有原始意图 ⇒ 可自动补写（L1：用户要内容，不是道歉）', () => {
		const d = decideTurnClosure(
			[{ nodeId: 'text-1', title: 'A' }],
			new Map([['text-1', '大纲正文']]),
		)
		expect(d.recoverable).toHaveLength(1)
		expect(d.recoverable[0]!.content).toBe('大纲正文')
		expect(d.unrecoverable).toHaveLength(0)
	})

	it('无原始意图 ⇒ 不可救（L2：必须标记待填写 + 禁止说谎）', () => {
		const d = decideTurnClosure([{ nodeId: 'text-1', title: 'A' }], new Map())
		expect(d.recoverable).toHaveLength(0)
		expect(d.unrecoverable.map((n) => n.nodeId)).toEqual(['text-1'])
	})

	it('混合场景：能救的救，救不了的留待标记', () => {
		const d = decideTurnClosure(
			[
				{ nodeId: 'text-1', title: 'A' },
				{ nodeId: 'text-2', title: 'B' },
			],
			new Map([['text-1', '正文']]),
		)
		expect(d.recoverable.map((r) => r.nodeId)).toEqual(['text-1'])
		expect(d.unrecoverable.map((n) => n.nodeId)).toEqual(['text-2'])
	})

	it('空白内容不算可救（否则补写还是空）', () => {
		const d = decideTurnClosure(
			[{ nodeId: 'text-1', title: 'A' }],
			new Map([['text-1', '   ']]),
		)
		expect(d.recoverable).toHaveLength(0)
		expect(d.unrecoverable).toHaveLength(1)
	})
})

describe('buildBackfillActions — 补写动作必须带正文（判据打在真实数据面上）', () => {
	it('动作的 data.content 就是模型原始正文（不是空串）', () => {
		const actions = buildBackfillActions([{ nodeId: 'text-1', content: '大纲正文' }])
		expect(actions).toHaveLength(1)
		const payload = actions[0]!.payload as { id: string; data: Record<string, unknown> }
		expect(payload.id).toBe('text-1')
		expect(payload.data.content).toBe('大纲正文')
	})

	it('⚠️ status 必须是 completed（否则节点停在 draft ⇒ 守卫会再判未落地 ⇒ 无限补写）', () => {
		const actions = buildBackfillActions([{ nodeId: 'text-1', content: 'x' }])
		const payload = actions[0]!.payload as { data: Record<string, unknown> }
		expect(payload.data.status).toBe('completed')
	})
})

describe('buildPendingFillActions — L2 标记不得伪造「已完成」', () => {
	it('只写 pendingFill，不动 content / status', () => {
		const actions = buildPendingFillActions(['text-1'])
		const payload = actions[0]!.payload as { id: string; data: Record<string, unknown> }
		expect(payload.id).toBe('text-1')
		expect(payload.data.pendingFill).toBe(true)
		expect('content' in payload.data).toBe(false)
		expect('status' in payload.data).toBe(false)
	})
})

describe('verifyBackfilledContent — 读回校验打在落库后的真实态上', () => {
	it('落库态正文逐字节相等 ⇒ 通过', () => {
		const c = canvas([{ id: 'text-1', data: { content: '正文' } }])
		expect(verifyBackfilledContent(c, [{ nodeId: 'text-1', content: '正文' }])).toBe(true)
	})

	it('⚠️ 缺陷形态：落库态为空 ⇒ 不通过（否则补写等于没写）', () => {
		const c = canvas([{ id: 'text-1', data: { status: 'draft' } }])
		expect(verifyBackfilledContent(c, [{ nodeId: 'text-1', content: '正文' }])).toBe(false)
	})

	it('节点不存在 ⇒ 不通过', () => {
		const c = canvas([])
		expect(verifyBackfilledContent(c, [{ nodeId: 'text-1', content: '正文' }])).toBe(false)
	})
})
