/**
 * B-5 HITL Gate 状态（roadmap D3：确认权收归 harness，不让模型自批自审）。
 * 语义：propose 与 run 必须隔着至少一次真实用户轮次；同轮 propose→run 一律拦截。
 * 跨轮校验交给画布 SSOT（checkGenerationGate 的 get-node 分支），本 store 只管「同轮自批」。
 * B4 每轮 deleteSession 重建 → resetSession 清态，不影响跨轮放行逻辑。
 */
export class GenerationGateStore {
	private readonly proposals = new Map<
		string,
		Map<string, { turn: number; confirmed: boolean; transient?: boolean; rejected?: boolean; rejects?: number }>
	>();
	private readonly turns = new Map<string, number>();
	private readonly runs = new Map<string, Map<string, number>>(); // 会话 → 节点 → 已放行 run 次数（V-γ）

	/** propose_generation 成功后由 after_tool hook 调用，记录 {turn, confirmed}。
	 *  A1（2026-11-02 propose 死循环护栏）：`transient` = 无副作用失败（missing_refs）——
	 *  不锁重提议（模型修完 refs 需在同轮重提议），其余结算一律锁到本 user turn 结束。 */
	markProposed(
		sessionId: string,
		nodeId: string,
		opts: { confirmed?: boolean; transient?: boolean; rejected?: boolean } = {},
	): void {
		const turn = this.turns.get(sessionId) ?? 0;
		const map = this.proposals.get(sessionId) ?? new Map<string, { turn: number; confirmed: boolean; transient?: boolean; rejected?: boolean; rejects?: number }>();
		// 拒绝计数按 turn 累计（同一轮内连续被门禁拒绝的次数），跨轮清零。
		const prev = map.get(nodeId);
		const prevRejects = prev && prev.turn === turn ? prev.rejects ?? 0 : 0;
		const rejects = opts.rejected ? prevRejects + 1 : 0;
		map.set(nodeId, {
			turn,
			confirmed: opts.confirmed === true,
			transient: opts.transient === true,
			rejected: opts.rejected === true,
			rejects,
		});
		this.proposals.set(sessionId, map);
	}

	/** 仅当该节点的 propose 发生在「当前用户轮」**且未确认**时返回 true；
	 *  confirmed（阻塞确认）视同跨轮，交由 SSOT pending_confirm 校验兜底（spec §4.3）。 */
	wasProposedThisTurn(sessionId: string, nodeId: string): boolean {
		const turn = this.turns.get(sessionId) ?? 0;
		const rec = this.proposals.get(sessionId)?.get(nodeId);
		return !!rec && rec.turn === turn && !rec.confirmed;
	}

	/** 每次用户 prompt 进入时 turn +1（SessionManager.prompt 调用）。 */
	bumpUserTurn(sessionId: string): void {
		this.turns.set(sessionId, (this.turns.get(sessionId) ?? 0) + 1);
	}

	/**
	 * A1 propose 单飞不变量（2026-11-02 老黄牛死循环护栏，RCA v2 §4-A1）：
	 * 本 user turn 内该节点已结算过一次 propose 且非无副作用失败（missing_refs）→ 拦重提议。
	 * 事故形态：propose 确认成功后模型对同一节点再次 propose（纠正自己不知道的 id 改写 /
	 * 文案诱导），每次阻塞 5min 直到超时，run 永不结束。fail-closed：宁可误拦（用户下一条
	 * 消息即解锁），绝不放行第二次同节点提议。
	 */
	shouldBlockRePropose(sessionId: string, nodeId: string, rejectBudget = 0): boolean {
		const turn = this.turns.get(sessionId) ?? 0;
		const rec = this.proposals.get(sessionId)?.get(nodeId);
		if (!rec || rec.turn !== turn) return false;
		// spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2：
		// **被门禁拒绝（无副作用）不锁死本轮**——旧口径把「拒绝」也算「结算」，
		// 于是模型修好节点（如上游参考出图后）也无法在同一轮重提，节点永远停在 draft。
		// 护栏不破：同一轮内拒绝次数超预算（默认 2）即重新锁死（老黄牛死循环防线）。
		if (rec.rejected) return (rec.rejects ?? 0) > rejectBudget;
		return !rec.transient;
	}

	/** 本轮该节点被门禁拒绝的次数（观测用；spec 2026-12-08-bible-knife §2 刀 2）。 */
	rejectCount(sessionId: string, nodeId: string): number {
		const turn = this.turns.get(sessionId) ?? 0;
		const rec = this.proposals.get(sessionId)?.get(nodeId);
		if (!rec || rec.turn !== turn) return 0;
		return rec.rejects ?? 0;
	}

	/** V-γ：该会话该节点已放行的 run 次数（0/1/2）。 */
	runCount(sessionId: string, nodeId: string): number {
		return this.runs.get(sessionId)?.get(nodeId) ?? 0;
	}

	/** V-γ：仅在 checkGenerationGate 的两个放行分支调用（放行才消费预算）；调用方绝不可调。 */
	markRun(sessionId: string, nodeId: string): void {
		const map = this.runs.get(sessionId) ?? new Map<string, number>();
		map.set(nodeId, (map.get(nodeId) ?? 0) + 1);
		this.runs.set(sessionId, map);
	}

	/** V-γ 逃生口：用户重新确认后清零该节点预算（置 0，非递增）；仅 checkGenerationGate 调用。 */
	clearRun(sessionId: string, nodeId: string): void {
		const map = this.runs.get(sessionId);
		if (map) map.set(nodeId, 0);
	}

	/** 会话重建（create）/删除（remove）时清空该会话状态。 */
	resetSession(sessionId: string): void {
		this.proposals.delete(sessionId);
		this.turns.delete(sessionId);
		this.runs.delete(sessionId);
	}
}

export const GATED_TOOLS: ReadonlySet<string> = new Set([
	"run_image_generation",
	"run_video_generation",
	"run_text_generation",
	// 被删历史（2026-10-17 prompt 节点下线）："run_prompt_generation" 曾在本门禁集合。
	"run_audio_generation",
	// Seed-Audio 1.5 资产变换（2026-12-31 P1）：分轨 / 翻配——同一条「先提议+用户确认、
	// 再执行」的 HITL 矩阵（node_id = 已确认的锚点节点），同轮自批被本门禁拦下。
	"separate_audio_tracks",
	"dub_video",
	"video_timeline_render",
]);

/**
 * 门禁类拒绝码白名单（spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2）。
 *
 * 语义：这些 errorCode 全部代表「**提议没落盘、无任何副作用**」——节点状态未转移、
 * 没有确认卡、没有生成记录。旧口径把它们当「结算」⇒ 被拒一次即锁死本轮（生产事故 S2：
 * 上游参考出图后，同一轮重提被 latch 拦下，节点永远停在 draft，模型却宣称「确认卡已挂上」）。
 *
 * 修法：标记为 rejected ⇒ 本轮内允许模型自我纠正重提，但受**拒绝预算**约束
 * （默认 2 次/轮，见 runtime-config.proposeRejectRetryBudget），超预算才重新锁死，
 * 老黄牛死循环护栏不被打破。
 *
 * ⭐ 白名单而非黑名单：新增拒绝码默认**不**进白名单（保守＝维持旧锁死语义），
 * 避免漏登记导致护栏失效。
 */
export const GATE_REJECT_ERROR_CODES: ReadonlySet<string> = new Set([
	"invalid_ref_slots",
	"missing_object_slot_section",
	"invalid_mode_or_capability",
	"invalid_prompt_preset",
	"missing_prompt_preset_marker",
	"invalid_time_segments",
	"incompatible_preset_combination",
	// spec 2026-12-08 §2 刀 2 新增：连线在，但上游参考尚未出图（无副作用，可重提）。
	"ref_upstream_not_ready",
]);

export interface GateCheckResult {
	allowed: boolean;
	reason?: string;
	/** true = 本次放行走的是 V-γ 重试路径（供 index.ts 打 kind="retry"）。 */
	retry?: boolean;
}

export interface GateSsotOptions {
	/**
	 * 画布会话 id（#74 解耦语义）：SSOT（get-node）查询必须用它。
	 * ⚠️ gate 在 index.ts 的 onSessionCreated 闭包里只拿得到 pi 会话键；解耦后拿键查
	 * Nest 画布会话必 404 → fail-closed 假阳性（2026-09-29 生产冒烟实证：全部 run_* 被拦）。
	 * 缺省回落 `sessionId`（兼容旧调用与单测，退化为解耦前语义）。
	 */
	canvasSessionId?: string;
}

interface GateNode {
	data?: { status?: unknown; proposalKind?: unknown } | undefined;
}

function extractNodeStatus(node: unknown): string | undefined {
	const d = (node as GateNode | null | undefined)?.data;
	return d && typeof d === "object" && typeof d.status === "string" ? d.status : undefined;
}

/** 时间线渲染的确认事实：普通 run_* 只需 pending_confirm；render 必须额外带 proposalKind。 */
function acceptsTimelineProposal(node: unknown): boolean {
	const d = (node as GateNode | null | undefined)?.data;
	return d?.status === "pending_confirm" && d?.proposalKind === "video_timeline_render";
}

/**
 * B-5 HITL Gate（roadmap D3）：run_* 生成必须「画布节点处于 pending_confirm 且非本轮自批」。
 * 双重校验：① 同轮 propose→run 内存拦截（GenerationGateStore）；② 画布 SSOT
 * （get-node → node.data.status，跨轮/跨会话重建均成立）。
 * V-γ 重试预算：用户确认后首次 run 走 ①②；第 2 次直接放行（retry=true，用户意图已表达）；
 * 第 3 次拦截转 ask_user / propose_generation（若用户已重新确认、SSOT 回到 pending_confirm，
 * 则预算清零重新走首跑路径 —— 逃生口真实可用）。预算只在下方两个放行分支消费（markRun），
 * 被拦/fail-closed 分支零消费；非 GATED 工具在最前早返回，永不触碰预算。
 * 任一校验失败/异常 → fail-closed（block），绝不放行。
 */
export async function checkGenerationGate(
	store: GenerationGateStore,
	client: { post(path: string, body: unknown): Promise<unknown> },
	sessionId: string,
	toolName: string,
	args: Record<string, unknown>,
	ssot: GateSsotOptions = {},
): Promise<GateCheckResult> {
	if (!GATED_TOOLS.has(toolName)) return { allowed: true };
	// SSOT 查询专用 id：必须传画布会话 id（见 GateSsotOptions 注释）；store 仍按 pi 会话键记账。
	const ssotSessionId = ssot.canvasSessionId ?? sessionId;
	const nodeId = typeof args.node_id === "string" ? args.node_id : "";
	if (!nodeId) {
		return { allowed: false, reason: "run_* 需要 node_id（从画布摘要解析，不要用标题文本猜 id）" };
	}
	const runs = store.runCount(sessionId, nodeId);
	if (runs >= 2) {
		// V-γ 逃生口：用户重新确认（SSOT 回到 pending_confirm）= 新意图 → 预算清零，
		// 落到下方 runs===0 正常流程（重新走同轮自批 + SSOT 校验 + markRun 0→1）。
		// SSOT 拉取失败 → fail-closed 拦截，预算零变更。
		try {
			const node = await client.post("/agent/internal/get-node", { sessionId: ssotSessionId, nodeId });
			if (extractNodeStatus(node) !== "pending_confirm" || (toolName === "video_timeline_render" && !acceptsTimelineProposal(node))) {
				return {
					allowed: false,
					reason: `节点 ${nodeId} 的重试预算已尽（已尝试 ${runs} 次）；请用 ask_user 向用户说明自评结论与可选方向，或先 propose_generation 重新征得确认`,
				};
			}
			store.clearRun(sessionId, nodeId); // 重新确认 = 新意图：清零（非消费）
		} catch {
			return { allowed: false, reason: "生成前置校验暂时不可用（fail-closed），请稍后重试" };
		}
	}
	if (runs === 1) {
		store.markRun(sessionId, nodeId); // 放行才消费：1 → 2
		return { allowed: true, retry: true }; // V-γ：用户首次确认已表达该节点生成意图
	}
	// runs === 0：走既有双重校验（同轮自批 + SSOT pending_confirm）
	if (store.wasProposedThisTurn(sessionId, nodeId)) {
		return {
			allowed: false,
			reason: "本轮刚调用过 propose_generation，必须等待用户明确确认（下一条用户消息）后才能执行生成；请先向用户说明将生成什么并等待确认",
		};
	}
	try {
		const node = await client.post("/agent/internal/get-node", { sessionId: ssotSessionId, nodeId });
		const status = extractNodeStatus(node);
		if (status !== "pending_confirm" || (toolName === "video_timeline_render" && !acceptsTimelineProposal(node))) {
			return {
				allowed: false,
				reason: `节点 ${nodeId} 不在待确认状态（当前 ${status ?? "unknown"}）；须先用 propose_generation 提议并等用户确认，禁止未经确认直接生成`,
			};
		}
		store.markRun(sessionId, nodeId); // 放行才消费：0 → 1
		return { allowed: true };
	} catch {
		return { allowed: false, reason: "生成前置校验暂时不可用（fail-closed），请稍后重试" };
	}
}
