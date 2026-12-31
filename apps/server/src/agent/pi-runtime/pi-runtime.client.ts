/**
 * B8：Nest ↔ pi-runtime RPC 客户端（spec §6.2.0 B8）
 *
 * 轻量 fetch 封装（无 SDK 依赖），SSE 解析为手工帧处理：
 *   `event: <type>\n` + `data: <json>\n\n`，`: heartbeat` 注释帧忽略。
 *
 * D-ζ' 回退语义：老 agent-runtime（:8000）与 pi-runtime（:8100）迁移期共存，
 * 本客户端不持有全局状态，调用方（B4 Nest L6 入口）按开关选择 runtime。
 */
import type { SidebarAttachment } from "@lnkpi/shared";
import type { PiRuntimeEvent } from "./pi-events";

export interface PiRuntimeClientOptions {
	baseUrl: string;
	fetchImpl?: typeof fetch;
	/** 请求超时（ms），默认 10s；SSE 流式请求不受此限制 */
	timeoutMs?: number;
}

/**
 * P0-① 会话 create 三态：
 *  - created：新建；resumed：复用（内存或磁盘，语义由 pi-runtime 内部判定）；rebuilt：身份变更后重建。
 *  `resumedFrom` 仅 status=resumed 时存在（memory=内存快路径 / disk=repo.open 恢复），观测用。
 */
export type PiSessionCreateStatus = "created" | "resumed" | "rebuilt";

export interface CreateSessionResult {
	sessionId: string;
	provider: string;
	model: string;
	status: PiSessionCreateStatus;
	resumedFrom?: "memory" | "disk";
}

/** 每轮易变上下文（spec §5.3 T 层）：随 prompt 携带，不进对话历史、不参与静态段。 */
export interface PiTurnContext {
	dynamicBlocks?: string[];
	attachments?: SidebarAttachment[];
	mentionedKeys?: string[];
	refOrder?: string[];
	focusNodeId?: string;
	/**
	 * 跨压缩必须保留的领域状态（Round 2 W2①）。
	 *
	 * ⭐ 由 Nest 侧填，pi-runtime 不自行推断 ——「哪些节点正等用户确认」的真实状态在
	 * Nest 的生成记录里（`propose_generation` 已调用但用户未点确认）。
	 * pi-runtime 若自己猜，会产生第二套与画布不一致的真相。
	 */
	retention?: PiRetentionState;
	/** prompt 版本指纹（每轮带；Nest 的 manifest 是本轮拼装结果的哈希）。 */
	promptInfo?: PiPromptInfo;
}

/**
 * prompt 版本指纹（P0-3 收尾 / 审计 L-2）。
 *
 * Nest 侧 `PromptManifest` 已经算出这些值，但此前**只喂给了 logger**
 * ⇒ 生产无法回答「那批请求用的是不是同一版提示词」。
 * 送进 runtime 后落gauge + `meta.json`，事故回溯才有链条。
 */
export interface PiPromptInfo {
	promptVersion?: string;
	promptHash?: string;
	registryVersion?: string;
	registryHash?: string;
}

export interface PiRetentionState {
	/** 正等待用户确认的画布节点 id。 */
	pendingConfirmNodeIds?: string[];
	/** 用户已明确确认过的偏好（下一轮不该重复追问）。 */
	confirmedPreferences?: string[];
	/** 本轮已得出的关键工具结论（压缩后不应重复调用或谎称已执行）。 */
	keyToolConclusions?: string[];
}

/** lane.watch 快照投影（与 pi-runtime `LaneSnapshotProjection` 结构对齐；
 *  独立声明避免跨服务类型依赖。仅取重连对账所需的状态面。 */
export interface PiLaneSnapshot {
	lane: string;
	tipId: string | null;
	faulted: boolean;
	operation: null | {
		id: string;
		kind: string;
		status: string;
		startedAt: number;
		runningTools: Array<{ toolCallId: string; toolName: string; isError?: boolean }>;
	};
	queues: Array<{ kind: string; text?: string }>;
	transcriptTail: Array<{ seq: number; id: string; type: string; role?: string; text?: string; stopReason?: string }>;
}

/** K-1：会话级 LLM 覆盖（BYOK）。与 pi-runtime `SessionLlmOverride` 同构。
 * apiKey 明文仅在 Nest→pi-runtime 的 loopback/内网请求体中出现，不落盘、不入日志。 */
export interface PiSessionLlmOverride {
	model: string;
	apiKey: string;
	baseUrl: string;
	providerRef: string;
	source: "user" | "platform";
	reasoning?: boolean;
	contextWindow?: number;
	maxTokens?: number;
	/**
	 * BYOK 模型能否**接收图片输入**（#123）。
	 *
	 * 必须由 Nest 显式声明：pi-runtime 只拿到 providerRef，无从得知用户模型能力。
	 * 缺省时 `overrideProvider()` 会写死 `input:["text"]`，图片随后被 vendor
	 * `downgradeUnsupportedImages` 静默替换成 `(image omitted: ...)`，而上游照常
	 * 200 —— 无error、无 5xx、无日志，只能表现为「模型说看不见图」。
	 *
	 * 语义：`false` /缺省都表示「不接收图片」，故调用方**永远要显式赋值**
	 * （省略字段等于把判断交回pi-runtime 的硬编码，即故障形状）。
	 */
	supportsVision?: boolean;
	/**
	 * 渠道费率（USD / 百万 token）。P1 cost 接线：来自渠道 models[].pricing
	 * （resolveChannelModelCost），经 llm-override 白名单透传，model-assembly
	 * 填进 Model.cost → vendor calculateCost 自动计算 usage.cost。
	 * 缺省不传 = cost 全 0（行为不变）。
	 */
	cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** #12：/sessions 全量可选字段（pi-runtime 侧原样透传进 toolContext）。 */
export interface CreateSessionOptions {
	systemPrompt?: string;
	userId?: string;
	attachments?: Array<{ url?: string; text?: string; mediaType?: string }>;
	mentionedKeys?: string[];
	refOrder?: string[];
	focusNodeId?: string;
	thinkingLevel?: "off" | "medium" | "high";
	/** K-1：BYOK 覆盖；不传则 pi-runtime 走 env 装配 */
	llm?: PiSessionLlmOverride;
	/**
	 * 画布会话 id（= Nest `Session.id`，即 prisma 主键）。
	 *
	 * ⚠️ 与第一个参数 `sessionId`（pi 会话键）**不是**一回事：`sessionId` 是
	 * `threadId || 画布id` 的复合键，pi-runtime 会把它哈希成 `toSessionKey()` 当持久化目录名；
	 * 而 pi-runtime 侧的工具经 `toolContext.sessionId` 拿到的东西会被原样发回 Nest
	 * `/api/agent/internal/*`，Nest 直接拿它 `prisma.session.findUnique({id})` 查**画布**会话。
	 * 因此这里必须显式把画布 id 单独传过去，否则全部画布工具 404（2026-09-29 hotfix）。
	 */
	canvasSessionId?: string;
	/** P0-3 / L-2：建会话时的 prompt 版本指纹，落 meta.json 供 resume 比对。 */
	promptInfo?: PiPromptInfo;
	/**
	 * M1-3：Nest 组装的用户技能（上游 Skill[]），create 时透传给 runtime 注入 harness。
	 * runtime 侧 parseIncomingResources 校验形状；不传 = M0 内置 registry 行为。
	 */
	resources?: UserSkillResources;
}

/** M1-3：注入 runtime 的用户技能集合（上游 Skill 的可 JSON 序列化子集）。 */
export interface UserSkillResources {
	skills: Array<{
		name: string;
		description: string;
		content: string;
		filePath?: string;
		disableModelInvocation?: boolean;
	}>;
}

/**
 * 队列消息的**事实标记**（2026-10-02）：steer / followUp 落到 vendor lane 的都是普通 user 消息
 * （`lane.ts:1456-1460` 两者在 `enqueue` 里构造的是同一个载荷），而它们的送达时机差着好几秒到几十秒
 * —— steer 插在本轮回答进行中、followUp 等到收尾边界。模型看不出区别，自然也就不会重新规划。
 *
 * 所以在这里给**这一条**消息加一行 kind 标签：**信息，不是命令**。
 *  - 信息（这里）：告诉模型「这条消息是什么来头 / 什么时候到的」→ 它才会真的重新评估执行计划；
 *  - 命令（原先走 system prompt 的做法）：「你必须先复述…再调工具」→ 概率行为、每轮常驻、
 *    而且只会逼出空洞的复述体。2026-10-02 已把那段 `QUEUE_GUIDANCE` 从 system prompt 里删掉。
 *
 * 加在 Nest 这一层（而不是 pi-runtime 的 `session-manager.steer/followUp`）是有意的：
 * 只影响这一条消息，常态 context 零增加，且 **pi-runtime 无需重新部署**。
 *
 * ⚠️ 刻意保持"标签"而非"长指令前缀"：vendor 侧的原话顾虑是污染用户自己写的原话——
 * 回看会话历史时那串东西是噪音。一行方括号标签不是这个问题，别再加长。
 */
export const QUEUE_MARK: Record<"steer" | "followup", string> = {
	steer: "[用户补充 · 插在本轮回答进行中]",
	followup: "[用户补充 · 将在本轮收尾后接上]",
};

/**
 * 撤回已入队消息的三种结局（2026-10-20，照搬 vendor `CancelQueuedResult.kind`）。
 *
 * ⭐ `already_consumed` 是**必须如实透传**的那一支：它表示消息已被 turn 边界取走、
 * 真的进了对话历史，此刻撤回已晚。折成布尔会让 UI 显示「已撤回」而内容其实还在。
 */
export type QueueCancelOutcome = "cancelled" | "already_consumed" | "not_found";

/**
 * abort 时被 vendor 从 inbox 移除、并由 `AbortRequestResult` 吐回给我们的队列消息（2026-10-20）。
 *
 * 用途：用户在 turn 期间插队的消息，若被 abort 销毁，**内容必须还给用户**（放回输入框），
 * 否则就是静默的数据丢失 —— 队列里的东西没了，用户毫不知情。
 */
export interface RecoveredQueueItem {
	/** 原队列标签：插话 / 尾随指令。 */
	kind: "steer" | "followUp";
	/** 消息文本。 */
	text: string;
}

/**
 * 插话/尾随消息**自带**的上下文（2026-10-20 P1-1）。
 *
 * ⚠️ **刻意与会话级 `turnContext` 分开**：那是「每轮整体覆盖」语义，插话发生在别人那轮
 * 正在跑的时候，用它会冲掉在跑那轮的动态上下文。本通道只随**这一条队列消息**下发，
 * 由 pi-runtime 拼进该消息文本 —— 语义上「这条消息引用了这些素材/选中了这些节点」。
 *
 * 内容与正常发送同源（同一批 builder），避免两套口径漂移。
 */
export interface PiQueueContext {
  /** 上下文块（侧栏参考素材 / 画布选中摘要），按序拼进消息文本。 */
  blocks: string[]
}

export class PiRuntimeError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

export class PiRuntimeClient {
	private readonly fetchImpl: typeof fetch;

	constructor(readonly options: PiRuntimeClientOptions) {
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	private async request<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T | null }> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10_000);
		try {
			// content-type 仅在有 body 时携带：Fastify 对「空 body + application/json」
			// 直接 400（Body cannot be empty...），DELETE 这类无 body 请求必须不带
			// 该 header——2026-09-24 生产实测，此 bug 使 DELETE 全部 400 → 会话泄漏。
			const headers: Record<string, string> = { ...((init?.headers as Record<string, string>) ?? {}) };
			if (init?.body && !headers["content-type"]) headers["content-type"] = "application/json";
			const res = await this.fetchImpl(`${this.options.baseUrl}${path}`, {
				...init,
				signal: controller.signal,
				headers,
			});
			const text = await res.text();
			const body = text ? (JSON.parse(text) as T) : null;
			return { status: res.status, body };
		} finally {
			clearTimeout(timer);
		}
	}

	async healthz(): Promise<{ status: string; sessions: number } | null> {
		try {
			const { status, body } = await this.request<{ status: string; sessions: number }>("/healthz");
			return status === 200 ? body : null;
		} catch {
			return null; // health 探测失败返回 null（对齐老 AGENT_RUNTIME_URL health 语义）
		}
	}

	/**
	 * 幂等 create（P0-①）：同 threadKey 重复调用返回既有会话（200 `status=resumed`），
	 * 不再需要「409 → 删了重建」。旧 runtime（无 status 字段）按 `created` 容错。
	 */
	async createSession(sessionId: string, opts: CreateSessionOptions = {}): Promise<CreateSessionResult> {
		const { status, body } = await this.request<CreateSessionResult & { error?: string }>("/sessions", {
			method: "POST",
			body: JSON.stringify({
				sessionId,
				systemPrompt: opts.systemPrompt,
				userId: opts.userId,
				attachments: opts.attachments,
				mentionedKeys: opts.mentionedKeys,
				refOrder: opts.refOrder,
				focusNodeId: opts.focusNodeId,
				...(opts.thinkingLevel ? { thinkingLevel: opts.thinkingLevel } : {}),
				// K-1：BYOK 覆盖（不传则 pi-runtime 走 env 装配）
				...(opts.llm ? { llm: opts.llm } : {}),
				// 画布会话 id（与上面的 pi 会话键解耦，见 CreateSessionOptions.canvasSessionId）
				...(opts.canvasSessionId ? { canvasSessionId: opts.canvasSessionId } : {}),
				// P0-3 / L-2：prompt 版本指纹（runtime 落meta.json，磁盘 resume 时比对）
				...(opts.promptInfo ? { promptInfo: opts.promptInfo } : {}),
				// M1-3：Nest 组装的用户技能注入（不传则 M0 内置行为逐字节不变）
				...(opts.resources ? { resources: opts.resources } : {}),
			}),
		});
		if (status >= 400 || !body || body.error) {
			throw new PiRuntimeError(body?.error ?? `createSession failed: HTTP ${status}`, status);
		}
		// 灰度期兼容：旧 runtime 只回 {sessionId, provider, model}，缺失 status 一律按 created。
		const parsedStatus: PiSessionCreateStatus =
			body.status === "resumed" || body.status === "rebuilt" ? body.status : "created";
		return { ...body, status: parsedStatus };
	}

	async prompt(
		sessionId: string,
		text: string,
		lane = "main",
		opts?: {
			forceSkills?: string[]
			turnContext?: PiTurnContext
			/** T1 多模态直通：顶层 images（不进 turnContext，spec §4）。 */
			images?: Array<{ name: string; mimeType: string; data: string }>
		},
	): Promise<void> {
		const { status, body } = await this.request<{ error?: string }>(
			`/sessions/${encodeURIComponent(sessionId)}/prompt`,
			{
				method: "POST",
				body: JSON.stringify({
					text,
					lane,
					...(opts?.forceSkills?.length ? { forceSkills: opts.forceSkills } : {}),
					...(opts?.turnContext ? { turnContext: opts.turnContext } : {}),
					...(opts?.images?.length ? { images: opts.images } : {}),
				}),
			},
		);
		// pi-runtime ≥ P0-① 返回 202；旧 runtime 返回 200——两者都视为成功。
		if (status >= 400 || body?.error) {
			throw new PiRuntimeError(body?.error ?? `prompt failed: HTTP ${status}`, status);
		}
	}

	/**
	 * 用户插话（steering 队列）：run 进行中发言的正道（2026-10-02）。
	 *
	 * 与 `prompt()` 的差别是**失败语义**：`prompt()` 撞 busy 会 409 抛错，而插话恰恰是在
	 * 「上一轮还在跑」这个前提下才需要它 —— 所以这里入队失败就抛，由调用方决定怎么收。
	 *
	 * @returns `queued: true` + `entryId`（撤回键；`entryId` 缺失时为 undefined，见queue()）
	 */
	async steer(
		sessionId: string,
		text: string,
		lane = "main",
		opts?: {
			turnContext?: PiTurnContext
			queueContext?: PiQueueContext
			/** P1-2：多模态直通（与 prompt 顶层 images 同形状）。 */
			images?: Array<{ name: string; mimeType: string; data: string }>
		},
	): Promise<{ queued: boolean; entryId?: string }> {
		return this.queue(sessionId, text, "steer", lane, opts);
	}

	/** 尾随指令（followUp 队列）：run 收尾时再接一句，由 vendor 同一次 run 续跑一代。 */
	async followUp(
		sessionId: string,
		text: string,
		lane = "main",
		opts?: {
			turnContext?: PiTurnContext
			queueContext?: PiQueueContext
			/** P1-2：同 steer。 */
			images?: Array<{ name: string; mimeType: string; data: string }>
		},
	): Promise<{ queued: boolean; entryId?: string }> {
		return this.queue(sessionId, text, "followup", lane, opts);
	}

	/**
	 * 撤回单条已入队的插话（2026-10-20，对齐 vendor `AgentLane.cancelQueued`）。
	 *
	 * ⚠️ `outcome` 必须原样传给前端，**不能折成布尔**：`already_consumed` 意味着那条消息
	 * 已经进了对话历史（撤回晚了），此时前端该收起撤回按钮；折成 true/false 会让 UI 假装撤回成功。
	 */
	async cancelQueued(
		sessionId: string,
		entryId: string,
		lane = "main",
	): Promise<{ outcome: QueueCancelOutcome }> {
		const { status, body } = await this.request<{
			outcome?: QueueCancelOutcome;
			error?: string;
		}>(`/sessions/${encodeURIComponent(sessionId)}/queue/cancel`, {
			method: "POST",
			body: JSON.stringify({ entryId, lane }),
		});
		if (status >= 400 || body?.error) {
			throw new PiRuntimeError(body?.error ?? `queue/cancel failed: HTTP ${status}`, status);
		}
		if (body?.outcome !== "cancelled" && body?.outcome !== "already_consumed" && body?.outcome !== "not_found") {
			// 响应形状不认识 ⇒ 绝不静默当成功（撤回是「移除用户内容」的动作，宁可报错）
			throw new PiRuntimeError(`queue/cancel: unknown outcome ${String(body?.outcome)}`, 502);
		}
		return { outcome: body.outcome };
	}

	private async queue(
		sessionId: string,
		text: string,
		path: "steer" | "followup",
		lane: string,
		opts?: {
			turnContext?: PiTurnContext
			queueContext?: PiQueueContext
			/** P1-2：多模态直通，与 prompt 的顶层 images 同形状（base64，无 data: 前缀）。 */
			images?: Array<{ name: string; mimeType: string; data: string }>
		},
	): Promise<{ queued: boolean; entryId?: string }> {
		const { status, body } = await this.request<{
			queued?: boolean;
			entryId?: string;
			error?: string;
		}>(`/sessions/${encodeURIComponent(sessionId)}/${path}`, {
			method: "POST",
			body: JSON.stringify({
				text: QUEUE_MARK[path] + "\n" + text,
				lane,
				...(opts?.turnContext ? { turnContext: opts.turnContext } : {}),
				// ⭐ P1-1：这条队列消息自带的上下文（参考素材 / 画布选中摘要）。
				// ⚠️ 与 `turnContext` 是**两个独立通道**：后者是会话级覆盖写（会冲掉在跑那轮），
				// 前者只随本条消息走。
				...(opts?.queueContext ? { queueContext: opts.queueContext } : {}),
				// ⭐ P1-2：插话带图（vendor lane.steer 第二参本就收 ImageContent[]）。
				...(opts?.images?.length ? { images: opts.images } : {}),
			}),
		});
		if (status >= 400 || body?.error) {
			throw new PiRuntimeError(body?.error ?? `${path} failed: HTTP ${status}`, status);
		}
		// entryId 缺失不回退成空串：上层据此判定「这条撤不回来」，与「撤成功」区分开
		return { queued: body?.queued !== false, entryId: body?.entryId };
	}

	/**
	 * ③ 重跑：后端线程截断（与 WorkBuddy「编辑并重发」一致）。
	 *
	 * 以 `atEntryId` 为切点 fork 出一条新分支会话：目标消息及其之后全部丢弃（`position: "before"`），
	 * 之后的新 run 从切点父节点续写。来源会话不动。
	 *
	 * @returns `newKey` = 新会话的**原始** threadKey —— 后续所有调用（prompt / events /
	 * create / abort）都要用它作为 sessionId；pi-runtime 内部 `toSessionKey` 会推导回
	 * 同一内存键（绝不可二次哈希）。
	 */
	async forkSession(
		sessionId: string,
		atEntryId: string,
		opts?: { canvasSessionId?: string; thinkingLevel?: "off" | "medium" | "high" },
	): Promise<{ newKey: string; newSessionId: string }> {
		const { status, body } = await this.request<{
			newKey: string;
			newSessionId: string;
			error?: string;
		}>(`/sessions/${encodeURIComponent(sessionId)}/fork`, {
			method: "POST",
			body: JSON.stringify({
				atEntryId,
				// 分支会话仍属同一画布：工具回查 Nest 需要画布会话 id（2026-09-29 hotfix 语义）
				...(opts?.canvasSessionId ? { canvasSessionId: opts.canvasSessionId } : {}),
				...(opts?.thinkingLevel ? { thinkingLevel: opts.thinkingLevel } : {}),
			}),
		});
		if (status >= 400 || !body || body.error || !body.newKey) {
			throw new PiRuntimeError(body?.error ?? `forkSession failed: HTTP ${status}`, status);
		}
		return { newKey: body.newKey, newSessionId: body.newSessionId };
	}

	async listSkills(): Promise<{ skills: Array<{ name: string; description: string }> }> {
		const { status, body } = await this.request<{
			skills?: Array<{ name: string; description: string }>;
		}>("/skills", { method: "GET" });
		if (status >= 400) {
			throw new PiRuntimeError(`listSkills failed: HTTP ${status}`, status);
		}
		return { skills: body?.skills ?? [] };
	}

	/**
	 * 回合外生成终态通报（2026-10-18 上游对齐，Nest→lane followUp）。
	 * 通报不走 QUEUE_MARK：载荷是结构化事实字段，通报文案由 pi-runtime 侧拼装
	 * （SessionManager.notifyGenerationTerminal），与用户 followup 语义隔离。
	 */
	async notifyGeneration(
		sessionId: string,
		payload: {
			nodeId: string;
			status: "completed" | "failed" | "cancelled";
			recordId?: string;
			kind?: string;
			url?: string;
			error?: string;
			/** 失败时脱敏后的上游原文片段（P0，2026-12-31）；缺省不传 = 旧载荷。 */
			providerSnippet?: string;
			refundedPoints?: number;
		},
	): Promise<{ delivered: boolean; reason?: string }> {
		const { status, body } = await this.request<{ delivered?: boolean; reason?: string; error?: string }>(
			`/sessions/${encodeURIComponent(sessionId)}/notify-generation`,
			{ method: "POST", body: JSON.stringify(payload) },
		);
		if (status >= 400 || body?.error) {
			throw new PiRuntimeError(body?.error ?? `notifyGeneration failed: HTTP ${status}`, status);
		}
		return { delivered: body?.delivered === true, ...(body?.reason ? { reason: body.reason } : {}) };
	}

	/**
	 * lane.watch 快照（2026-10-18 上游对齐，快照重连）。GET /sessions/:id/snapshot，
	 * 404 抛 PiRuntimeError（会话不存在）。
	 */
	async snapshot(sessionId: string): Promise<PiLaneSnapshot> {
		const { status, body } = await this.request<PiLaneSnapshot & { error?: string }>(
			`/sessions/${encodeURIComponent(sessionId)}/snapshot`,
			{ method: "GET" },
		);
		if (status === 404) throw new PiRuntimeError("snapshot: session not found", 404);
		if (status >= 400 || !body || body.error) {
			throw new PiRuntimeError(body?.error ?? `snapshot failed: HTTP ${status}`, status);
		}
		return body;
	}

	/**
	 * 中断会话当前正在跑的 run（前端「停止」按钮走这条）。
	 * 会话保留——用户可接着发新消息；pi-runtime 侧无活跃 run 时 skipped=true。
	 *
	 * ⭐ **2026-10-20：`recovered` 透出被 abort 吐回的队列内容**。
	 * vendor 的 `requestOperationAbort` 会把 inbox 里的 steer/followUp 删掉（不可恢复），
	 * 但把内容返给调用方。我们此前丢弃了它 ⇒ 用户插队的消息在孤儿/看护结算路径上静默消失。
	 * 现在原样透出，由前端放回输入框（对齐上游 coding-agent 的 `clearQueue()`）。
	 *
	 * ⚠️ 老 runtime 不返回该字段 ⇒ `recovered` 退化为空数组（向后兼容，不是错误）。
	 */
	async abortRun(
		sessionId: string,
	): Promise<{ ok: boolean; skipped: boolean; recovered: RecoveredQueueItem[] }> {
		const { status, body } = await this.request<{
			ok?: boolean;
			skipped?: boolean;
			recovered?: RecoveredQueueItem[];
		}>(`/sessions/${encodeURIComponent(sessionId)}/abort`, { method: "POST" });
		if (status >= 400) {
			throw new PiRuntimeError(`abortRun failed: HTTP ${status}`, status);
		}
		return {
			ok: body?.ok === true,
			skipped: body?.skipped === true,
			// 只放行结构合法的项：kind 必须是两值之一，text 必须是字符串。
			// 形状不对的（老版本/未来版本）一律丢弃，避免把脏数据塞进用户输入框。
			recovered: Array.isArray(body?.recovered)
				? body.recovered.filter(
						(item): item is RecoveredQueueItem =>
							typeof item?.text === "string" &&
							(item.kind === "steer" || item.kind === "followUp"),
					)
				: [],
		};
	}

	/**
	 * B-2：向阻塞中的确认类工具提交用户回答（幂等；未知/已清理 callId 返回 deduped=true）。
	 *
	 * P1-A（规格 2026-11-01 §4.3）：deduped:true 细分——带 `prior` = 本进程刚 settle
	 * （墓碑命中，竞态回放收口）；不带 = 真丢失（重启/脏 callId），调用方据此触发裁决。
	 */
	async answer(
		sessionId: string,
		body: { callId: string; answers: Record<string, string[]>; decision?: "answer" | "decline"; note?: string },
	): Promise<{ ok: boolean; deduped: boolean; prior?: "answered" | "timeout" | "aborted" }> {
		const { status, body: resp } = await this.request<{
			ok?: boolean;
			deduped?: boolean;
			prior?: string;
			error?: string;
		}>(`/sessions/${encodeURIComponent(sessionId)}/answers`, {
			method: "POST",
			body: JSON.stringify(body),
		});
		if (status >= 400 || resp?.error) {
			throw new PiRuntimeError(resp?.error ?? `answer failed: HTTP ${status}`, status);
		}
		const prior =
			resp?.prior === "answered" || resp?.prior === "timeout" || resp?.prior === "aborted"
				? resp.prior
				: undefined;
		return { ok: resp?.ok === true, deduped: resp?.deduped === true, ...(prior ? { prior } : {}) };
	}

	/**
	 * P1-A（规格 2026-11-01 §4.4）：迟到答案注入（Nest 裁决「真丢失 + part 未过期」后调用）。
	 * runtime 侧幂等 create 激活会话后以 followUp 迟到语境注入；失败（装配 503 / 归属 409 /
	 * 激活 404）抛 PiRuntimeError 保留 status，调用方据此 503 让 part 保持 waiting 可重试。
	 */
	async lateAnswer(
		sessionId: string,
		body: {
			userId: string;
			callId: string;
			toolName?: string;
			kind: "answer" | "decline";
			answers?: Record<string, string[]>;
			note?: string;
			llm?: unknown;
			canvasSessionId?: string;
		},
	): Promise<{ queued: true; entryId: string }> {
		const { status, body: resp } = await this.request<{ queued?: boolean; entryId?: string; error?: string }>(
			`/sessions/${encodeURIComponent(sessionId)}/late-answer`,
			{ method: "POST", body: JSON.stringify(body) },
		);
		if (status >= 400 || resp?.error) {
			throw new PiRuntimeError(resp?.error ?? `lateAnswer failed: HTTP ${status}`, status);
		}
		return { queued: true, entryId: resp?.entryId ?? "" };
	}

	/** B-2：查询会话是否有阻塞中的确认类工具（前端 409 降级恢复用）。 */
	async getPending(sessionId: string): Promise<{ callId: string; toolName: string } | null> {
		const { status, body } = await this.request<{ pending?: { callId: string; toolName: string } | null }>(
			`/sessions/${encodeURIComponent(sessionId)}/pending`,
			{ method: "GET" },
		);
		if (status >= 400) return null; // 查询失败按无 pending（降级路径，不抛错阻断对话）
		return body?.pending ?? null;
	}

	async deleteSession(sessionId: string): Promise<void> {
		const { status } = await this.request(`/sessions/${encodeURIComponent(sessionId)}`, {
			method: "DELETE",
		});
		if (status !== 204 && status !== 404) {
			throw new PiRuntimeError(`deleteSession failed: HTTP ${status}`, status);
		}
	}

	/**
	 * 订阅会话事件流（SSE，内置断线重连）。
	 *
	 * 首连语义（P0-A，2026-09-29）：`opts.live = true` → 首连带 `?from=now`，
	 * 只收**未来**事件、不重放历史缓冲。持久会话的 buffer 跨轮累积，若首轮订阅全量重放，
	 * 客户端会先收到上一轮全部事件（含其 `agent_end`）→ 本轮回答被上一轮顶替。
	 * 断线重连仍走 `?lastEventId=`（P0-③），与 live 互不叠加（服务端 lastEventId 优先）。
	 *
	 * 重连语义（P0-③）：
	 *  - 网络错误 / 非 404 HTTP 错误：250ms 起指数退避（封顶 5s），总预算 120s；
	 *  - 重连请求携带 ?lastEventId=<最后收到的 seq>，服务端增量重放（需 pi-runtime ≥ 对应版本）；
	 *  - body clean end（服务端正常关闭）：直接返回，不重连、不回调 onError。
	 *  - 返回的取消函数随时可调；取消后不再重连。
	 *
	 * multi-device Task 4：opts.lastEventId —— **首连**即带游标（旁听端断线重连
	 * 时把浏览器 Last-Event-ID 传进来，从断点续传而非重放/丢增量）。未传时维持
	 * 既有 live/重放语义；传了则优先于 from=now（与服务端「lastEventId 优先」一致）。
	 * ⚠️ 调用方必须只传合法非负整数字符串（controller 已做 /^\d+$/ 闸门）——
	 * 空串/畸形值会落进 pi-runtime 的 `afterSeq=-1` 全量重放分支（plan 已知坑）。
	 *
	 * ⭐⭐ 2026-10-24：404 的语义被**拆分**为「会话真没了」与「lane 尚未驻留」。
	 *
	 * 生产取证（2026-10-24，`/api/agent/runs/events` 实测 47ms 断流）：pi-runtime 的
	 * `GET /sessions/:key/events` 在 `manager.hasKey(key)` 为假时返回 404。而
	 * `hasKey` 查的是**内存 Map**（session-manager.ts `this.sessions`）：
	 *  ① lane 只在**该 threadKey 上真的跑过一轮**时才创建；
	 *  ② 未活跃的 lane 会被 sweeper 按 `sessionTtlMs`（默认 30 分钟）回收（只关内存，
	 *     磁盘保留）。
	 * ⇒ 「另一端还没在这个 thread 上发过消息」或「跑完超过 TTL」都会命中 404。
	 *
	 * ⛔ 旧语义把 404 一律当「会话已删除」⇒ 立即 onError 终止 ⇒ 旁听流 47ms 断流
	 *    ⇒ 常驻订阅名存实亡（前端 clean-end 后也不重连，见 follow-up-tail.ts）。
	 *
	 * ⭐ 新语义：`opts.retryOnMissing`（**默认 false**，保持主流等既有调用方的
	 * 「404 = 真没了」语义不变）时，404 归入**退避重试**路径而非终止：
	 *  - 首次 404 走正常退避（250ms 起），预算照旧 120s；
	 *  - 预算耗尽仍 404 ⇒ 才回调 onError（此时确实该放弃）。
	 * 这样「lane 稍后才被另一端创建」的场景能被自动接上，而真删除的会话
	 * 最多多耗 120s 才放弃（旁听是只读旁路，延迟放弃无副作用）。
	 */
	streamEvents(
		sessionId: string,
		onEvent: (event: PiRuntimeEvent) => void,
		onError?: (err: unknown) => void,
		opts?: {
			live?: boolean
			lastEventId?: string
			retryOnMissing?: boolean
			onOpen?: () => void
			/**
			 * ⭐ **每次连接失败的即时信号**（2026-12-09 缺口② B-3 分桶）。
			 *
			 * 与 `onError` 的语义**完全不同**，不可混用：
			 * - `onError` = 「终止/放弃」信号。`retryOnMissing`（旁听流）下 404 会
			 *   **无限期**持续重试（不消耗 120s 重连预算）⇒ `onError` 可能**永远不触发**。
			 * - `onConnectError` = **每一次**连接失败**立刻**上报（带 HTTP status）。
			 *
			 * 为什么需要它：调用方（arm 预挂）等 SSE open 超时时，需要知道
			 * 「超时是因为 runtime 明确 404（会话不可达 ⇒ 环境性）还是别的原因
			 * （⇒ 真异常）」。等 `onError` 来判会等到天荒地老；发额外的探测请求
			 * 又会加延迟与成本 ⇒ **在既有的失败点上挂一个即时回调**是唯一零成本做法。
			 *
			 * 回调自身抛错**不得**影响重连主链路（try/catch 吞掉）。
			 */
			onConnectError?: (err: { status?: number; message: string }) => void
		},
	): () => void {
		const controller = new AbortController();
		const RECONNECT_BUDGET_MS = 120_000;
		void (async () => {
			let lastEventId: string | undefined = opts?.lastEventId;
			let backoff = 250;
			// 快照 resync 后强制转 live（上游范式「快照+增量」）：重放型消费者的
			// afterSeq=-1 在残缺 buffer 上必然再 409（`-1 >= droppedFromSeq` 恒假），
			// 不强制会掉进「409→快照→409」死循环。
			let forceLive = false;
			// 预算按「连续失败窗口」计（终审修复）：连接成功即清零。若从订阅起点绝对计时，
			// 健康运行 >120s 的长任务断线后将零次重连——恰是本特性最需要覆盖的场景。
			let firstFailureAt: number | undefined;
			while (!controller.signal.aborted) {
				// 首连（P0-A）：live=true → `from=now`（只收未来事件，不重放上一轮缓冲）。
				// 重连：带 lastEventId 断点续传（P0-③），不再叠加 from=now（服务端 lastEventId 优先）。
				const query =
					lastEventId !== undefined
						? `lastEventId=${encodeURIComponent(lastEventId)}`
						: opts?.live || forceLive
							? "from=now"
							: "";
				const url =
					`${this.options.baseUrl}/sessions/${encodeURIComponent(sessionId)}/events` +
					(query ? `?${query}` : "");
				try {
					const res = await this.fetchImpl(url, { signal: controller.signal });
					if (res.status === 404) {
						throw new PiRuntimeError("streamEvents: session not found", 404);
					}
				// T1：重放窗口已过期（服务端 buffer 溢出后淘汰了我们要的事件）。
				//
				// ⛔ 为什么不能落进下面的 `!res.ok`：那会 throw 进指数退避，而重连请求
				// **仍带同一个 lastEventId** ⇒ 服务端**必然再次 409** ⇒ 空转到
				// `RECONNECT_BUDGET_MS`(120s) 耗尽。即「重试一个必然失败的请求」，
				// 期间本轮内容完全拿不到——比直接失败更糟。
				//
				// ⭐ 2026-10-18 上游对齐（快照重连）：不再终止，改走上游范式
				// （vendor lane.ts:1705-1726 / events.ts:165-230）——「一次 lane.watch 快照
				// + 之后增量事件」替代「重放已淘汰的事件」。合成一条 `snapshot` resync
				// 事件交给上层（mapPiEventToUiEvent → ui("snapshot")，前端按 type 分支消费），
				// 随后清掉 lastEventId 继续订阅：live 消费者转 from=now（不重放旧 buffer），
				// 重放型消费者退化为全量 buffer 重放（优于断流）。快照也失败（会话消失/
				// 旧版 pi-runtime 无端点 404）→ 维持原语义：onError(409) 立即终止。
				if (res.status === 409) {
					try {
						const snap = await this.snapshot(sessionId);
						onEvent({ type: "snapshot", ts: Date.now(), data: snap } as PiRuntimeEvent);
					} catch {
						onError?.(new PiRuntimeError("streamEvents: replay window expired", 409));
						return;
					}
					lastEventId = undefined;
					forceLive = true;
					continue;
				}
					if (!res.ok || !res.body) {
						throw new PiRuntimeError(`streamEvents failed: HTTP ${res.status}`, res.status);
					}
					backoff = 250; // 连接成功即重置退避与失败窗口
					firstFailureAt = undefined;
					// 连接建立信号（2026-11-03 回合外投影 Layer 3）：服务端此刻已注册本订阅，
					// 「订阅先于触发」范式的关键锚点——调用方 await 本回调后再发 trigger
					// （如 notify-generation），保证被触发的 run 的 agent_start 落在
					// from=now 窗口内。重连也会再次触发（幂等由调用方自理）；
					// 回调抛错不可当网络错误重试（重连会重放已处理事件），只吞掉记 warn。
					if (opts?.onOpen) {
						try {
							opts.onOpen()
						} catch (err) {
							console.warn(
								`[pi-runtime] streamEvents onOpen callback failed: ${
									err instanceof Error ? err.message : String(err)
								}`,
							)
						}
					}
					for await (const frame of parseSseFrames(res.body)) {
						if (frame.id !== undefined) lastEventId = frame.id;
						if (frame.event && frame.data !== undefined) {
							try {
								onEvent(frame.data as PiRuntimeEvent);
							} catch (err) {
								// 回调侧异常不可当网络错误重试——重连会重放已处理事件，
								// 导致 Nest 侧 canvasActions/usage 重复累积。终止并上报。
								onError?.(err);
								return;
							}
						}
					}
					return; // body clean end = 会话删除/turn 结束：不重连
				} catch (err) {
					if (controller.signal.aborted) return;
					// ⭐ 即时上报本次连接失败（B-3 分桶的唯一信号源）：调用方据此把
					// 「等 open 超时」拆成「会话不可达（404，环境性）」与「订阅建不起来
					// （真异常）」两个桶。放在 404/409 特殊分支**之前** —— 404 恰恰是
					// 最需要被看见的那一类，而它恰好会被下面的 retryOnMissing 分支吞掉。
					try {
						opts?.onConnectError?.({
							status: err instanceof PiRuntimeError ? err.status : undefined,
							message: err instanceof Error ? err.message : String(err),
						});
					} catch {
						// 上报回调自身抛错不得影响重连主链路。
					}
					// 409 快照 resync 也失败（旧版 pi-runtime 无快照端点）：**重连无意义**，立即终止并上报。
					if (err instanceof PiRuntimeError && err.status === 409) {
						onError?.(err);
						return;
					}
					// ⭐ 404 的两种语义（2026-10-24）：
					//  - 默认：会话真没了 ⇒ 立即终止（保持既有调用方的语义不变）。
					//  - retryOnMissing（旁听流）：lane 尚未驻留 / 已被 TTL 回收 ⇒
					//    **无限期等待** lane 出现（见下方「不消耗重连预算」的说明）。
					const isMissing = err instanceof PiRuntimeError && err.status === 404;
					if (isMissing && !opts?.retryOnMissing) {
						onError?.(err);
						return;
					}
					// ⚠️ 只有**真实网络错误**才消耗 120s 重连预算。
					// 「lane 不存在」是旁听流的**常态**（另一端还没在这个 thread 上发过消息，
					// 或 lane 已被 TTL 回收）⇒ 若也计入预算，120s 后必放弃 ⇒
					// 旁听端在「另一端 3 分钟后才发消息」的场景下永远接不上。
					// ⇒ isMissing 走**不设预算**的持续等待（退避封顶 5s ⇒ 最多 5s 一次探测）。
					if (!isMissing) {
						if (firstFailureAt === undefined) firstFailureAt = Date.now();
						else if (Date.now() - firstFailureAt >= RECONNECT_BUDGET_MS) {
							onError?.(
								new PiRuntimeError("streamEvents: reconnect budget exhausted", 504),
							);
							return;
						}
					}
					await new Promise((r) => setTimeout(r, backoff));
					backoff = Math.min(backoff * 2, 5_000);
				}
			}
		})();
		return () => controller.abort();
	}
}

interface SseFrame {
	event?: string;
	id?: string;
	data?: unknown;
}

/** 把 SSE 字节流解析为帧序列（async generator，方便 for-await 消费）。 */
export async function* parseSseFrames(
	body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseFrame, void, unknown> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let sep: number;
			while ((sep = buffer.indexOf("\n\n")) !== -1) {
				const raw = buffer.slice(0, sep);
				buffer = buffer.slice(sep + 2);
				const frame = parseFrame(raw);
				if (frame) yield frame;
			}
		}
	} finally {
		reader.releaseLock();
	}
}

function parseFrame(raw: string): SseFrame | null {
	let event: string | undefined;
	let id: string | undefined;
	let data: string | undefined;
	for (const line of raw.split("\n")) {
		if (line.startsWith(":")) continue; // heartbeat 注释帧
		if (line.startsWith("event:")) event = line.slice(6).trim();
		if (line.startsWith("id:")) id = line.slice(3).trim();
		if (line.startsWith("data:")) data = line.slice(5).trim();
	}
	if (data === undefined) return null;
	return { event, id, data: JSON.parse(data) as unknown };
}
