/**
 * PendingToolRegistry（spec 2026-09-30 §4.1/§4.4）：阻塞式确认类工具的等待注册表。
 *
 * 键 = 画布会话 id（tc.sessionId，工具域一致）：工具只有 toolContext.sessionId（画布 id），
 * abort 联动（session-manager）与 /answers 端点（index 侧）经 entry.canvasSessionId /
 * getCanvasSessionId 换算到本键，pi-runtime 内不做二次解析。
 * 语义铁律（B-4）：**resolve 不 reject** —— 超时/中止一律以带 status 的正常值交还，
 * 模型看到的是工具结果而非异常。
 *
 * ⚠️ 刻意不提供「部分答案」语义（2026-10-02 删除旧的 `recordPartial` API）：
 * 交互主路径是**单题即提交 / 多题答满即提交**，「答了几题就发呆到超时」本就是发呆态，
 * 带回半个答案只会让模型基于不完整输入继续推进。超时一律交还空 answers + 逐题 skipped，
 * 让模型明确知道「这轮没拿到任何答案」。
 */
export type PendingResolution =
	| { status: "answered"; answers: Record<string, string[]>; note?: string }
	| { status: "timeout"; answers: Record<string, string[]> }
	| { status: "aborted"; note?: string };

export interface PendingInfo {
	callId: string;
	toolName: string;
}

/**
 * P1-b（跨压缩「别重问」根治）：用户已作答的单个题目维度。
 *
 * 为什么在 registry 累积而非 Nest：registry 是**唯一同时持有「题目定义 + 用户答案」的环节**
 * （ask_user 把 questions 交给它、/answers 把 answers 交给它），且按画布会话 id 建键。
 * 累积后供压缩保留段渲染「用户已确认的偏好 → 下一轮直接遵守，不要重复追问」。
 * options 一并带上是为把答案 value（如 "watercolor"）映射回可读 label（如 "水彩"）。
 */
export interface ConfirmedQuestion {
	id: string;
	question: string;
	options?: Array<{ label: string; value: string }>;
	selected: string[];
}

/** waitForUser 透传的题目定义（与 ConfirmedQuestion 同形，去 options 之外的标签信息）。 */
type PendingQuestion = {
	id: string;
	question: string;
	options?: Array<{ label: string; value: string }>;
};

/**
 * P1-A（规格 2026-11-01 §4.3）：settle 后的**墓碑**——判别「竞态回放」与「真丢失」。
 *
 * 为什么必须有它：entry settle 后即从 Map 删除，而并发双 /answers 的第二发会在
 * part 翻终态落库**之前**到达（SSE 广播 → Nest 落库是异步链）。没有墓碑时第二发
 * 查不到条目 → 返回无 prior 的 deduped:true → Nest 误判为「重启丢失」→ late 注入
 * **双发**。有墓碑时第二发拿到 prior → Nest 按幂等回执收口。
 *
 * TTL 10min：覆盖「SSE 广播 → Nest 落库」的最坏延迟（>reaper 5min 巡检间隔）；
 * 纯内存不持久化——重启后墓碑清空与 registry 清空是同一事实（真丢失），语义自洽。
 */
interface PendingTombstone {
	status: PendingResolution["status"];
	settledAt: number;
}

/** 墓碑保留时长：10min（毫秒）。 */
const TOMBSTONE_TTL_MS = 10 * 60 * 1000;

interface PendingEntry {
	toolName: string;
	resolve: (r: PendingResolution) => void;
	timer: NodeJS.Timeout;
	settled: boolean;
	/** A1（2026-11-02 propose 单飞护栏）：waitForUser 的 meta 留底，供按 nodeId 查询在途提议。 */
	meta?: Record<string, unknown>;
	/** P1-b：ask_user 透传的题目定义，answered 时用于推导「哪些维度被确认」并映射可读 label。 */
	questions?: PendingQuestion[];
}

/**
 * 等待生命周期回调（2026-10-01 阻塞等待可见化）。
 *
 * 存在理由：阻塞式工具（ask_user / propose_generation）的 tool_result 要等**等待结束**
 * 才发出，前端据此推导「等待中」在本语义下永远不成立 —— 等待期间状态行会一直显示
 * 「生成回复中 · Ns」，用户看到的就是「卡死」（生产实证：cmuog0ye90005pp01t1mn1bk9
 * 12:23 轮，被用户判定为卡住）。因此等待**开始**必须由 registry 主动广播，
 * 而不是等 tool_result 反推。
 *
 * 回调是可选的：缺省 no-op，registry 保持纯数据结构（既有单测零改动仍通过）。
 */
export interface PendingHooks {
	/** 等待开始（条目已注册、timer 已武装）→ 广播 status="waiting"。 */
	onWaitStart?: (info: {
		sessionId: string;
		callId: string;
		toolName: string;
		timeoutMs: number;
		meta?: Record<string, unknown>;
		/** 题面透传（2026-11-30 生产实证）：mcp_connector_write 等非 ask_user 工具也带
		 *  questions，host 需随 waiting_user 事件下发，前端才能渲染可交互确认卡——
		 *  此前不下发 ⇒ 前端只出非交互 notice ⇒ 用户无批准入口 ⇒ 120s 超时 denied。 */
		questions?: PendingQuestion[];
	}) => void;
	/** 等待结束（answered / timeout / aborted 任一）→ 广播 status="resolved"。 */
	onSettled?: (info: {
		sessionId: string;
		callId: string;
		toolName: string;
		status: PendingResolution["status"];
		/** P1-b：仅 answered 且题目含有效答案时非空——已被用户确认的维度（用于累积「别重问」）。 */
		confirmed?: ConfirmedQuestion[];
	}) => void;
}

export class PendingToolRegistry {
	private readonly entries = new Map<string, Map<string, PendingEntry>>();
	/** P1-A：settle 墓碑（§4.3），键结构与 entries 同构。 */
	private readonly tombstones = new Map<string, Map<string, PendingTombstone>>();

	/**
	 * P1-b：已确认偏好累积（按画布会话 id → 题目 id → 偏好），供压缩保留段渲染「别重问」。
	 * 用 Map<string, ConfirmedQuestion> 而非数组：同一维度被二次作答时按 id 覆盖（不是无限追加重复串）。
	 * 进程内内存态——重启即清空，但保留段文本已被写进压缩摘要，跨重启仍由摘要承载。
	 */
	private readonly confirmed = new Map<string, Map<string, ConfirmedQuestion>>();

	/** 落墓碑 + 惰性清理过期项（无后台 timer，访问时顺手清）。 */
	private recordTombstone(sessionId: string, callId: string, status: PendingResolution["status"]): void {
		const now = Date.now();
		let byCall = this.tombstones.get(sessionId);
		if (!byCall) {
			byCall = new Map();
			this.tombstones.set(sessionId, byCall);
		}
		for (const [k, v] of byCall) {
			if (now - v.settledAt > TOMBSTONE_TTL_MS) byCall.delete(k);
		}
		byCall.set(callId, { status, settledAt: now });
	}

	private readTombstone(sessionId: string, callId: string): PendingTombstone | undefined {
		const t = this.tombstones.get(sessionId)?.get(callId);
		if (!t) return undefined;
		if (Date.now() - t.settledAt > TOMBSTONE_TTL_MS) {
			this.tombstones.get(sessionId)?.delete(callId);
			return undefined;
		}
		return t;
	}

	constructor(private readonly hooks: PendingHooks = {}) {}

	/**
	 * @param meta 透传给前端的上下文（如 propose 的 nodeId，供「定位节点」按钮）；
	 *             不进 registry 内部语义，只原样随 waiting 事件下发。
	 */
	waitForUser(
		sessionId: string,
		callId: string,
		toolName: string,
		timeoutMs: number,
		meta?: Record<string, unknown>,
		questions?: PendingQuestion[],
	): Promise<PendingResolution> {
		const byCall = this.entries.get(sessionId);
		if (byCall?.has(callId)) {
			throw new Error(`duplicate pending callId: ${callId} (session ${sessionId})`);
		}
		return new Promise<PendingResolution>((resolve) => {
			const entry: PendingEntry = {
				toolName,
				meta,
				questions,
				resolve: (r) => {
					if (entry.settled) return;
					entry.settled = true;
					clearTimeout(entry.timer);
					// P1-A：settle 即落墓碑（先于删除——answer/decline 对刚 settle 的 callId
					// 必须能答出 prior，防并发第二发被误判为「真丢失」而双注入）。
					this.recordTombstone(sessionId, callId, r.status);
					this.entries.get(sessionId)?.delete(callId);
					// P1-b：answered 且题目含有效答案时，把已确认维度累积进 confirmed（供压缩保留段「别重问」）。
					let confirmed: ConfirmedQuestion[] | undefined;
					if (r.status === "answered" && entry.questions && r.answers) {
						const acc = this.confirmed.get(sessionId) ?? new Map<string, ConfirmedQuestion>();
						for (const q of entry.questions) {
							const sel = r.answers[q.id];
							if (Array.isArray(sel) && sel.length > 0) {
								const cq: ConfirmedQuestion = {
									id: q.id,
									question: q.question,
									options: q.options,
									selected: sel,
								};
								acc.set(q.id, cq);
								(confirmed ??= []).push(cq);
							}
						}
						if (acc.size) this.confirmed.set(sessionId, acc);
					}
					// 广播必须在 resolve **之前**：等待方（工具 execute）紧接着会继续跑
					// 并可能立刻发下一批事件，晚一步前端就会多闪一帧「等待你确认」。
					this.hooks.onSettled?.({ sessionId, callId, toolName, status: r.status, confirmed });
					resolve(r);
				},
			timer: undefined as never,
			settled: false,
		};
		entry.timer = setTimeout(() => {
			// 一律空 answers（无部分作答语义，见文件头）：工具层据此把每道题都标 skipped
			entry.resolve({ status: "timeout", answers: {} });
		}, timeoutMs);
			// 不 unref：unref 后唯一 pending 工作是该 timer 时事件循环直接 resolve，
			// waitForUser 的 promise 永不 settle（node:test 实测 ERR_TEST_FAILURE）。
			// 泄漏防护已由 settle 路径 clearTimeout + session 关闭 abortAll 覆盖。
			if (!byCall) this.entries.set(sessionId, new Map([[callId, entry]]));
			else byCall.set(callId, entry);
			this.hooks.onWaitStart?.({ sessionId, callId, toolName, timeoutMs, meta, questions: entry.questions });
		});
	}

	/**
	 * 幂等：未知 callId / 已 settle 一律 {ok:true, deduped:true}（回答端点重试安全，spec §6.2）。
	 *
	 * P1-A（规格 2026-11-01 §4.3）：deduped:true 细分两态——
	 * - 带 `prior`：本进程内**刚 settle 过**（墓碑命中）⇒ Nest 按幂等回执收口，不 late 注入；
	 * - 不带 `prior`：真未知（重启丢失 / 脏 callId）⇒ Nest 据此触发 late/expired 裁决。
	 * 这个判别器是「竞态回放」与「真丢失」的唯一分界（并发双 /answers 防双注入）。
	 */
	answer(
		sessionId: string,
		callId: string,
		answers: Record<string, string[]>,
		note?: string,
	): { ok: true; deduped: boolean; prior?: PendingResolution["status"] } {
		const entry = this.entries.get(sessionId)?.get(callId);
		if (entry) {
			// 审核回路：带意见的答复仍是 answered（用户已回答），note 交工具侧判「意见≠授权」。
			entry.resolve(note ? { status: "answered", answers, note } : { status: "answered", answers });
			return { ok: true, deduped: false };
		}
		const tomb = this.readTombstone(sessionId, callId);
		if (tomb) return { ok: true, deduped: true, prior: tomb.status };
		return { ok: true, deduped: true };
	}

	/**
	 * 用户**显式拒绝**（2026-10-06）：propose 卡的「取消」走这里，而不是让工具靠 SSOT 轮询推断。
	 *
	 * 与 `answer` 的区别是语义而非实现：`answer` = 用户作答（propose 语义下 = 确认生成），
	 * `decline` = 用户明确说不（propose 语义下 = 取消该节点的生成提议）。
	 * 两者都幂等（未知/已 settle 一律 `{ok:true, deduped:true}`），回答端点重试安全。
	 *
	 * 存在理由（生产事故 cmus6ha64001dk601lzsymqfa 的第二处）：取消此前只写 Nest SSOT，
	 * 工具侧靠「连续两次读到 draft」**推断**用户拒绝 —— 推断链上任何一次 stale 写入都会
	 * 让模型收到错误的用户意图（修 bug 时只能给中性文案「不要断定用户已取消」，
	 * 于是用户真按了取消，模型也不知道）。显式 decline 让「取消」成为确定性事实。
	 *
	 * `note`（§17.8，2026-10-27）：批注流锚带回时随 decline 透传批注意见，
	 * 工具侧 tool_result 据此提示模型「反馈正从对话发来，勿盲目重提议」（防抢跑）。
	 *
	 * P1-A：与 `answer` 同款 prior 判别（墓碑命中 = 本进程刚 settle 过）。
	 */
	decline(
		sessionId: string,
		callId: string,
		note?: string,
	): { ok: true; deduped: boolean; prior?: PendingResolution["status"] } {
		const entry = this.entries.get(sessionId)?.get(callId);
		if (entry) {
			entry.resolve(note ? { status: "aborted", note } : { status: "aborted" });
			return { ok: true, deduped: false };
		}
		const tomb = this.readTombstone(sessionId, callId);
		if (tomb) return { ok: true, deduped: true, prior: tomb.status };
		return { ok: true, deduped: true };
	}

	/**
	 * propose 确认轮询收尾：清条目清 timer，等待方（Promise.race 另一臂）不消费此 resolve。
	 *
	 * @param resolution 缺省 `aborted`（用户中止/取消）。
	 *        ⚠️ **用户确认成功时必须显式传 `answered`** —— 收尾 cancel 也会触发
	 *        `onSettled` 广播，若一律按 aborted 上报，前端/排障会看到「用户已中止」
	 *        而 tool_result 明明是 confirmed:true（生产实证 2026-10-01：确认成功却
	 *        广播 `waiting_user resolved reason=aborted`）。
	 */
	cancel(sessionId: string, callId: string, resolution: PendingResolution = { status: "aborted" }): void {
		this.entries.get(sessionId)?.get(callId)?.resolve(resolution);
	}

	abortAll(sessionId: string): number {
		const byCall = this.entries.get(sessionId);
		if (!byCall) return 0;
		const n = byCall.size;
		for (const entry of [...byCall.values()]) entry.resolve({ status: "aborted" });
		this.entries.delete(sessionId);
		// P1-b：会话中止一并清掉本会话已确认偏好累积，避免跨会话 id 复用泄漏旧偏好。
		this.confirmed.delete(sessionId);
		return n;
	}

	hasPending(sessionId: string): boolean {
		return (this.entries.get(sessionId)?.size ?? 0) > 0;
	}

	/**
	 * A1（2026-11-02 propose 单飞护栏）：该会话下指定节点是否已有**在途**阻塞提议。
	 * 用途：before_tool 层拦「同节点重复 propose」——latch（settle 后）与本查询（settle 前）
	 * 合起来覆盖提议生命周期的全程。meta.nodeId 由 propose_generation 的 waitForUser 传入。
	 */
	hasPendingForNode(sessionId: string, nodeId: string, toolName = "propose_generation"): boolean {
		const byCall = this.entries.get(sessionId);
		if (!byCall) return false;
		for (const entry of byCall.values()) {
			if (entry.toolName !== toolName) continue;
			if (entry.meta?.["nodeId"] === nodeId) return true;
		}
		return false;
	}

	pendingInfo(sessionId: string): PendingInfo | null {
		const first = this.entries.get(sessionId)?.entries().next();
		if (!first || first.done) return null;
		return { callId: first.value[0], toolName: first.value[1].toolName };
	}

	/**
	 * P1-b：取某画布会话已确认偏好的人类可读串（压缩保留段用）。
	 * value→label 映射让摘要呈现「画风: 水彩」而非「画风: watercolor」；无 options 时回退 value。
	 * 返回空数组表示尚未累积任何偏好（保留段退化为通用兜底，与改动前一致）。
	 */
	getConfirmedPreferences(sessionId: string): string[] {
		const byId = this.confirmed.get(sessionId);
		if (!byId || byId.size === 0) return [];
		return [...byId.values()].map((c) => {
			const labels = (c.selected ?? []).map((v) => {
				const opt = c.options?.find((o) => o.value === v);
				return opt?.label ?? v;
			});
			return `${c.question}: ${labels.join("/")}`;
		});
	}
}
