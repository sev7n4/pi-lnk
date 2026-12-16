/**
 * 回合终态收束：空正文文本节点的两级处置（spec 2026-12-16 §4 闸门四 / §7 裁决）。
 *
 * ## 为什么要升级守卫
 *
 * 2026-11-07 同族事故（`cmw56hqit00nck801povzca3e`）与 2026-12-16 事故（`cmxpmwjrh0b4ao201ealwkll2`）
 * 触发路径完全不同（一次是正文写错节点，一次是正文被静默丢弃），却撞上**同一个检测器**、
 * 产出**同一个结局**：assistant 声称「已写好」，画布上是空节点。
 *
 * 根因不是「没检测到」—— 两次都检测到了（2026-12-16 的日志里明确打了
 * `turn_text_nodes_unfilled`），而是**检测有、执行无**：只 warn 不处置。
 *
 * ## 三种声明必须区分
 *
 *   ① 工具**接受**了请求（receipt）→ ② 动作**发生**了（state）→ ③ 想要的**状态存在**（comparison）
 *
 * 只有 ③ 是「完成」。原实现只验了 ①。
 *
 * ## 本模块的两级处置（产品裁决见 spec §7）
 *
 *   L1 **可救则救**：模型在 ledger 里留下了原始 `content`（即它本来想写什么）
 *                 ⇒ 自动补写回节点 ⇒ 走闸门三读回校验 ⇒ 用户拿到内容而不是道歉。
 *   L2 **不可救则不许说谎**：ledger 里没有 content ⇒ 标记该节点为「待填写」，
 *                 并向回合注入「产物未落地」信号 ⇒ assistant 不得声称已完成。
 *
 * 优先级理由：用户要的是**内容**，不是一句道歉；但「编造成功」不是合法终态，
 * 所以 L1 失败时必须走 L2。
 *
 * ## 为什么补写是安全的
 *
 * 补写的内容来源是 **AgentEvent ledger 里模型原始 tool_call args** ——
 * 即模型**本来就想写**的东西，不是系统替模型重新生成 ⇒ 语义无损。
 */

import type { CanvasAction, CanvasData } from '@lnkpi/shared'

/** 一个「本轮新建但正文为空」的文本节点。 */
export interface UnfilledTextNode {
	nodeId: string
	title: string
}

/**
 * 从 ledger 事件里捞出模型原始 tool_call 的 content。
 *
 * ⚠️ 只认**模型原始意图**（tool_call args），不认工具回执（tool_result）——
 * 回执是入参派生的回声，用它补写等于用「它说要写什么」证明「它写了什么」。
 *
 * @param events 本回合的 ledger 事件（已按 gSeq 升序）
 */
export function extractIntendedContent(
	events: ReadonlyArray<{ type: string; data: string }>,
): Map<string, string> {
	/** nodeId → 模型原本想写的正文 */
	const intended = new Map<string, string>()
	for (const ev of events) {
		if (ev.type !== 'tool_call') continue
		let parsed: unknown
		try {
			parsed = JSON.parse(ev.data)
		} catch {
			continue
		}
		if (!parsed || typeof parsed !== 'object') continue
		const o = parsed as Record<string, unknown>
		const name = typeof o.name === 'string' ? o.name : typeof o.toolName === 'string' ? o.toolName : ''
		if (name !== 'upsert_media_node' && name !== 'set_node_text') continue
		const args = o.args
		if (!args || typeof args !== 'object' || Array.isArray(args)) continue
		const a = args as Record<string, unknown>
		const content = typeof a.content === 'string' ? a.content : undefined
		if (!content || content.trim().length === 0) continue
		// node_id 优先（更新既有节点）；缺失时不猜（创建场景的 nodeId 由服务端生成，
		// 模型侧无从得知 ⇒ 只能靠「本轮动作里同 key 的新建节点」在调用方对齐）。
		const nodeId = typeof a.node_id === 'string' ? a.node_id : undefined
		if (nodeId) intended.set(nodeId, content)
	}
	return intended
}

/**
 * 把 ledger 里的原始 content 对齐到「本轮新建的空节点」。
 *
 * 对齐依据：**动作顺序 + 节点类型**。模型连续调用 upsert_media_node 建多个节点时，
 * args 顺序与 add_node 动作顺序一一对应（runtime 的 write 调用是串行的）。
 * ⇒ 第 i 个「带 content 的 upsert_media_node」对应第 i 个「本轮新建的文本节点」。
 *
 * ⚠️ 这是一个**推断**，不是确定事实 ⇒ 使用方必须把它当「尽力而为的补写」，
 * 补写后仍要走闸门三读回校验（读回的是真实落库态，不是推断结果）。
 */
export function alignIntendedContent(
	intended: ReadonlyMap<string, string>,
	createdTextNodes: readonly UnfilledTextNode[],
): Map<string, string> {
	const aligned = new Map<string, string>()
	// 已有 node_id 的直接命中
	for (const [nodeId, content] of intended) {
		if (createdTextNodes.some((n) => n.nodeId === nodeId)) aligned.set(nodeId, content)
	}
	// 剩余的按顺序配对
	const remaining = createdTextNodes.filter((n) => !aligned.has(n.nodeId))
	const pendingContents = [...intended.entries()].filter(([nodeId]) => !aligned.has(nodeId))
	for (let i = 0; i < remaining.length && i < pendingContents.length; i++) {
		aligned.set(remaining[i]!.nodeId, pendingContents[i]![1])
	}
	return aligned
}

/**
 * 找出「本轮新建、收束后仍无正文」的文本节点。
 *
 * 沿用既有守卫 `findUnfilledDraftTextNodes` 的判据（draft + 空正文），
 * 但额外返回标题（供「待填写」标记与日志使用）。
 */
export function findUnfilledTextNodes(
	canvas: CanvasData,
	actions: readonly CanvasAction[],
): UnfilledTextNode[] {
	const created = new Set<string>()
	for (const action of actions) {
		if (action.type !== 'add_node') continue
		const { id, nodeType } = action.payload
		if (!id) continue
		if (nodeType === 'text' || String(id).startsWith('text-')) created.add(String(id))
	}
	if (created.size === 0) return []

	const out: UnfilledTextNode[] = []
	for (const node of canvas.nodes) {
		if (!created.has(node.id)) continue
		const data = (node.data ?? {}) as Record<string, unknown>
		const status = typeof data.status === 'string' ? data.status : ''
		const content = typeof data.content === 'string' ? data.content : ''
		if ((status === 'draft' || status === '') && content.trim().length === 0) {
			out.push({
				nodeId: node.id,
				title: typeof data.title === 'string' ? data.title : '',
			})
		}
	}
	return out.sort((a, b) => a.nodeId.localeCompare(b.nodeId))
}

/**
 * 收束决策（纯函数，便于单测与判据）。
 *
 * @param unfilled 本轮未落地的文本节点
 * @param alignedContent 可自动补写的正文（nodeId → content）
 */
export interface TurnClosureDecision {
	/** 可自动补写的节点（nodeId → content）。 */
	recoverable: Array<{ nodeId: string; content: string }>
	/** 无正文可救、必须标记「待填写」并禁止说「已完成」的节点。 */
	unrecoverable: UnfilledTextNode[]
}

export function decideTurnClosure(
	unfilled: readonly UnfilledTextNode[],
	alignedContent: ReadonlyMap<string, string>,
): TurnClosureDecision {
	const recoverable: Array<{ nodeId: string; content: string }> = []
	const unrecoverable: UnfilledTextNode[] = []
	for (const node of unfilled) {
		const content = alignedContent.get(node.nodeId)
		if (content && content.trim().length > 0) {
			recoverable.push({ nodeId: node.nodeId, content })
		} else {
			unrecoverable.push(node)
		}
	}
	return { recoverable, unrecoverable }
}

/**
 * 构造「补写正文」的画布动作（闸门四 L1）。
 *
 * ⚠️ `status: 'completed'` 与 `setNodeContent` 既有语义一致（写了正文即完成）；
 * 缺了它，节点会停在 draft ⇒ 回合终态守卫会把它再次判为「未落地」⇒ 无限补写。
 */
export function buildBackfillActions(
	items: ReadonlyArray<{ nodeId: string; content: string }>,
): CanvasAction[] {
	return items.map((it) => ({
		type: 'update_node',
		payload: {
			id: it.nodeId,
			data: { content: it.content, status: 'completed' },
		},
	}))
}

/**
 * 构造「标记待填写」的画布动作（闸门四 L2）。
 *
 * ⚠️ 只写 `pendingFill` 标记，**不动 content / status** ⇒ 不污染既有状态机语义，
 * 也不伪造「已完成」。前端据此把节点渲染成待补写态。
 */
export function buildPendingFillActions(nodeIds: readonly string[]): CanvasAction[] {
	return nodeIds.map((id) => ({
		type: 'update_node',
		payload: { id, data: { pendingFill: true } },
	}))
}

/**
 * 读回校验（闸门三在补写路径上的复用）：确认落库后的节点正文**逐字节**等于补写内容。
 *
 * ⚠️ 比对的是**落库后的真实态**（从 canvasData 读），不是入参回声。
 */
export function verifyBackfilledContent(
	canvas: CanvasData,
	items: ReadonlyArray<{ nodeId: string; content: string }>,
): boolean {
	return items.every((it) => {
		const node = canvas.nodes.find((n) => n.id === it.nodeId)
		const content = node?.data?.content
		return typeof content === 'string' && content === it.content
	})
}
