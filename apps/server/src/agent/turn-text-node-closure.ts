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
 * 从 ledger 事件里捞出模型原始 tool_call 的 content，并**定位到具体节点**。
 *
 * ⚠️ 只认**模型原始意图**（tool_call args），不认工具回执（tool_result）里的正文 ——
 * 回执是入参派生的回声，用它补写等于用「它说要写什么」证明「它写了什么」。
 * 但 tool_result 的**节点 id**（`actions[].payload.id`）是允许用的：那是服务端分配的真实 id，
 * 不是模型的自我声明。
 *
 * ## 定位策略（三级，精度递减）
 *
 *   ① **toolCallId 配对（确定性，主路径）**：
 *      tool_call 与 tool_result 共享 `toolCallId`；tool_result 的
 *      `result.details.actions[0].payload.id` = 那次调用真实创建/更新的节点 id。
 *      ⇒ 「模型想写什么」与「写到了哪个节点」由**同一个 toolCallId** 绑定 ⇒ **无歧义**。
 *      生产实证（事故 `cmxpmwjrh0b4ao201ealwkll2`）：
 *        gSeq 1595 tool_call   toolCallId=call_5493c…  contentLen=1915
 *        gSeq 1596 tool_result toolCallId=call_5493c…  actionId=text-1797395666188-25
 *      ⇒ 1915 字正文 ↔ `text-1797395666188-25` **精确对应**。
 *
 *   ② **args.node_id（更新既有节点）**：模型显式给了 node_id ⇒ 直接命中。
 *
 *   ③ **顺序兜底（仅在 ① ② 都失配时）**：见 `alignIntendedContent` 的说明。
 *
 * ⚠️ **为什么 ① 是必须的（2026-12-16 修正）**：原实现只在「模型显式给了 node_id」时记录意图，
 * 而**创建场景**（`upsert_media_node` 新建节点）模型**无从得知**服务端分配的 nodeId
 * ⇒ 意图被整体丢弃 ⇒ 闸门四 L1 **永不触发** ⇒ 事故里 1915+657 字正文拿不回来。
 * 生产取证实证：事故两次 `upsert_media_node` 的 args **均无 node_id**（创建场景）。
 *
 * @param events 本回合的 ledger 事件（已按 gSeq 升序）
 */
export interface IntendedContent {
	/** 节点 id → 模型原本想写的正文（确定性配对命中）。 */
	byNodeId: Map<string, string>
	/** 未能定位到节点的正文（按出现顺序；交给顺序兜底）。 */
	unlocated: string[]
}

export function extractIntendedContent(
	events: ReadonlyArray<{ type: string; data: string }>,
): IntendedContent {
	/** toolCallId → 那次调用真实作用的节点 id（来自 tool_result 的 actions） */
	const nodeIdByCallId = new Map<string, string>()
	/** tool_call 出现顺序（配对失败时的顺序兜底用） */
	const callOrder: Array<{ callId: string; content: string; nodeId?: string }> = []

	for (const ev of events) {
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
		const callId = typeof o.toolCallId === 'string' ? o.toolCallId : ''

		if (ev.type === 'tool_call') {
			const args = o.args
			if (!args || typeof args !== 'object' || Array.isArray(args)) continue
			const a = args as Record<string, unknown>
			const content = typeof a.content === 'string' ? a.content : undefined
			if (!content || content.trim().length === 0) continue
			callOrder.push({
				callId,
				content,
				// 更新场景：模型显式给了 node_id。
				nodeId: typeof a.node_id === 'string' && a.node_id ? a.node_id : undefined,
			})
			continue
		}

		if (ev.type !== 'tool_result') continue
		// tool_result 的 actions 是「那次调用真实作用了什么」的客观记录 ⇒ 其节点 id 可信。
		const actions = (o.result as { details?: { actions?: unknown } } | undefined)?.details?.actions
		if (!Array.isArray(actions)) continue
		for (const action of actions) {
			const payload = (action as { payload?: { id?: unknown } } | undefined)?.payload
			const id = payload?.id
			if (typeof id === 'string' && id && callId && !nodeIdByCallId.has(callId)) {
				nodeIdByCallId.set(callId, id)
				break
			}
		}
	}

	const byNodeId = new Map<string, string>()
	const unlocated: string[] = []
	for (const item of callOrder) {
		// 优先级：args.node_id（②）→ toolCallId 配对（①）
		const nodeId = item.nodeId ?? (item.callId ? nodeIdByCallId.get(item.callId) : undefined)
		if (nodeId) byNodeId.set(nodeId, item.content)
		else unlocated.push(item.content)
	}
	return { byNodeId, unlocated }
}

/**
 * 把 ledger 里的原始 content 对齐到「本轮新建的空节点」。
 *
 * ## 对齐依据（精度递减）
 *
 * 1. **确定性配对（主路径）**：`extractIntendedContent` 已用 toolCallId 把「模型想写什么」
 *    与「那次调用真实创建的节点」绑定 ⇒ 直接命中，**无歧义**。
 *    ⚠️ 越权保护：只有**本轮新建**的节点才接受补写 ⇒ 上一回合的意图即使被误捞进来，
 *    也匹配不上本轮节点（nodeId 不同）⇒ 天然不污染。
 * 2. **顺序兜底（仅当 ① 未覆盖该节点，且调用方显式允许时）**：
 *    模型连续调用 upsert_media_node 建多个节点时，args 顺序与 add_node 动作顺序一一对应
 *    （runtime 的 write 调用是串行的）⇒ 第 i 个未定位意图对应第 i 个未对齐节点。
 *
 * ⚠️ 顺序兜底是**推断**，不是确定事实 ⇒
 *   - 使用方必须把它当「尽力而为的补写」，补写后仍要走闸门三读回校验；
 *   - **跨回合时必须禁用**（`allowOrderFallback: false`）：旧回合的正文顺序配到本回合节点上
 *     ⇒ 内容张冠李戴，比空节点更危险（用户无从察觉）。
 *     ⇒ 调用方按「是否拿到本回合 runId」决定是否允许。
 */
export function alignIntendedContent(
	intended: IntendedContent,
	createdTextNodes: readonly UnfilledTextNode[],
	opts?: { allowOrderFallback?: boolean },
): Map<string, string> {
	const aligned = new Map<string, string>()
	for (const [nodeId, content] of intended.byNodeId) {
		if (createdTextNodes.some((n) => n.nodeId === nodeId)) aligned.set(nodeId, content)
	}
	if (opts?.allowOrderFallback === false) return aligned
	const remaining = createdTextNodes.filter((n) => !aligned.has(n.nodeId))
	for (let i = 0; i < remaining.length && i < intended.unlocated.length; i++) {
		aligned.set(remaining[i]!.nodeId, intended.unlocated[i]!)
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
