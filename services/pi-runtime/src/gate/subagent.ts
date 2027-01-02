/**
 * C4 子代理三件套/白名单/并发闸/Coordinator
 * （spec docs/superpowers/specs/2026-10-10-c4-subagent-design.md §3.3/§3.4；
 *  D2 + non-block：2026-11-14-subagent-contract-d2-nonblock-design.md §6.2）。
 *
 * 三件套硬编码不可禁用（§3.4）：无 env、无 kill switch——它们是安全边界不是功能开关。
 * 白名单按「副作用面」三类划分（§3.3）：本地只读 + 网络出口（net-egress，裁决 8）进；
 * 状态写入 / 用户交互（ask_user）/ 自身（spawn_subagent，禁嵌套）排除。
 */
import { randomUUID } from "node:crypto";
import type { SubtaskLedger } from "./subtask-ledger.js";

export const SUBAGENT_TURN_BUDGET = 30;
export const SUBAGENT_TIMEOUT_MS = 5 * 60_000;
export const SUBAGENT_MAX_CONCURRENT = 2;
export const SUBAGENT_REPORT_MAX_CHARS = 20_000;

/**
 * 子代理工具白名单（spec §3.3）。名单每个名字由 gate/subagent.test.ts 的
 * 「幽灵工具」用例钉在真实注册面上——名单与注册面漂移时该测试先红。
 */
export const SUBAGENT_TOOL_WHITELIST: ReadonlySet<string> = new Set([
	"todo_write",
	// 本地只读（画布 / 生成 / 资产 / 模型 / 记忆读）
	"get_canvas_summary",
	"get_canvas_layout",
	"get_node",
	"list_generation_tasks",
	"get_generation_status",
	"get_generation_diagnostic",
	"list_generation_scenes",
	"list_user_assets",
	"list_model_options",
	"read_document",
	"recall_memory",
	// 网络出口（net-egress，裁决 8：宽派进白名单，护栏三层已成熟零新增）
	"web_search",
	"web_fetch",
]);

/** P2-c（spec 2027-01-01-p2c-writer-subrun-continuity §3.1）：子代理 profile。
 *  explore（缺省）= C4 一期只读调研合同；writer = 写面白名单 + 独立三件套；
 *  storyboard（P2-c.2，spec 2027-01-02-p2c2 §3.1）= 分镜面白名单（读剧本/模型选项 + 落分镜表与逐镜提示词）。
 *  C4 §2 将「可写工具/专家团」列为二期预留——本常量组即预留位落地，非扩 explore 白名单。 */
export type SubagentProfile = "explore" | "writer" | "storyboard";

/** writer profile 工具白名单（写手子 run 专用；与 explore 白名单互不包含）。
 *  写面收敛：只允许剧本/账本文本节点的写与定点读 + 确定性自检；
 *  付费生成 / 嵌套 spawn / ask_user 永不进（缺料走失败回执，不反问）。 */
export const WRITER_TOOL_WHITELIST: ReadonlySet<string> = new Set([
	"todo_write",
	"get_node", // 账本/梗概定点复查
	"set_node_text", // 改剧本/账本节点文字
	"upsert_media_node", // 新建剧本/账本 text 节点（targetType=text）
	"check_continuity", // P2-c 确定性连续性自检（tools/check-continuity.ts 注册）
]);
export const WRITER_TURN_BUDGET = 40;
export const WRITER_TIMEOUT_MS = 10 * 60_000;

/** storyboard profile 工具白名单（P2-c.2 spec §3.1；分镜师子 run：阶段三 分镜表 + 阶段四 逐镜提示词）。
 *  读面：剧本/资产节点（get_node）、IP bible 锚点（recall_memory）、合法模型 ref（list_model_options）；
 *  写面：分镜表 text 节点（带 storyboard 元数据）与逐镜提示词节点（upsert_media_node）、表修订（set_node_text）。
 *  付费生成 / 嵌套 spawn / ask_user 永不进（继承 C4 §3.3 不变量）。 */
export const STORYBOARD_TOOL_WHITELIST: ReadonlySet<string> = new Set([
	"todo_write",
	"get_node",
	"recall_memory",
	"list_model_options",
	"upsert_media_node",
	"set_node_text",
]);
export const STORYBOARD_TURN_BUDGET = 30;
export const STORYBOARD_TIMEOUT_MS = 10 * 60_000;

/** per-profile 超时缺省：writer/storyboard 单集产出预算远大于只读调研；显式 override 恒优先。 */
export function subagentTimeoutMs(profile: SubagentProfile, override?: number): number {
	if (override !== undefined) return override;
	if (profile === "writer") return WRITER_TIMEOUT_MS;
	if (profile === "storyboard") return STORYBOARD_TIMEOUT_MS;
	return SUBAGENT_TIMEOUT_MS;
}

/** per-profile per-entry turn 预算（机制行为由「per-entry 预算 30 生效」用例钉住，writer/storyboard 复用同路径）。 */
export function subagentTurnBudget(profile: SubagentProfile): number {
	if (profile === "writer") return WRITER_TURN_BUDGET;
	if (profile === "storyboard") return STORYBOARD_TURN_BUDGET;
	return SUBAGENT_TURN_BUDGET;
}

export function isSubagentTool(name: string, profile: SubagentProfile = "explore"): boolean {
	if (profile === "writer") return WRITER_TOOL_WHITELIST.has(name);
	if (profile === "storyboard") return STORYBOARD_TOOL_WHITELIST.has(name);
	return SUBAGENT_TOOL_WHITELIST.has(name);
}

/**
 * per-profile 子代理 systemPrompt（P2-c.2 spec §3.2）——SSOT。
 * 旧实现是全体共用一条「只读调研子代理…禁止写画布」常量，与 writer 写面白名单自相矛盾（存量隐患）；
 * 此处按 profile 分三条：explore 原文不动（零回归），writer / storyboard 各自声明写面角色与边界。
 */
export function subagentSystemPrompt(profile: SubagentProfile): string {
	if (profile === "writer") {
		return (
			"你是剧本写手子代理。按写作单写 EPk 剧本与本集流水账本文本节点，写面以白名单为准；" +
			"完成后按写作单要求调用 check_continuity 自检并按差异自改一轮。" +
			"不生成付费媒体、不嵌套派发子代理、不反问用户（缺料走失败回执）。" +
			"调研结束时给出结论先行的回执（分场清单 + 与大纲出入 + 差异摘要）。"
		);
	}
	if (profile === "storyboard") {
		return (
			"你是分镜师子代理。按分镜单读取指定剧本节点与模型选项，产出分镜表文本节点" +
			"（同一次写入带 storyboard 元数据 model_key 与 episode）与逐镜提示词节点，写面以白名单为准。" +
			"内容必须遵守分镜单内联的宿主 skill 契约；服务端硬门拒收时按回喂条目修正后重试同一调用。" +
			"不生成付费媒体、不改剧本与账本节点、不嵌套派发子代理、不反问用户（缺料走失败回执）。" +
			"结束时给出结论先行的回执（落点节点 id / 镜数 / model_key / 逐镜提示词节点数）。"
		);
	}
	return (
		"你是只读调研子代理。用白名单工具（画布只读/文档/记忆/联网）完成交给你的调研，禁止写画布或生成内容。" +
		"调研结束时给出结论先行的报告，末尾附「来源」清单，无法核实的说法标注「未核实」。"
	);
}

/** 全局并发信号量（跨会话共享；spec §3.4「第 3 个 spawn fail-soft 报错，不排队不挂起」）。 */
export class SubagentSlots {
	#active = 0;
	acquire(): boolean {
		if (this.#active >= SUBAGENT_MAX_CONCURRENT) return false;
		this.#active += 1;
		return true;
	}
	release(): void {
		this.#active = Math.max(0, this.#active - 1);
	}
	get active(): number {
		return this.#active;
	}
}

export type SubagentStatus = "completed" | "failed" | "timeout" | "budget_exceeded" | "stream_interrupted";

/** P1（spec 2026-11-15 §5.2）：barrier 等待单个 callId 的终态快照。status 可为 deadline 的 interrupted（本进程未收口）。 */
export type SettledSubagentResult = {
	callId: string;
	status: SubagentStatus | "interrupted";
	report: string;
	partial: boolean;
};

export interface SubagentOutcome {
	report: string;
	turns: number;
	durationMs: number;
	status: SubagentStatus;
	/** 刀B（spec 2026-11-14 §4.3）：报告原文超 SUBAGENT_REPORT_MAX_CHARS 被截尾时置 true；恰等长/未截不写字段。 */
	truncated?: boolean;
	/** P3（spec 2026-11-15 §7.1）：报告断流（provider 断流/尾部 toolCall 无 synthesis）置 true。 */
	partial?: boolean;
}

/** 刀B（§4.3）：截断唯一实现点——runSubagent 与测试共用；恰等长不置 truncated（JSON.stringify 丢 undefined = additive）。 */
export function applyReportTruncation(raw: string): { report: string; truncated?: boolean } {
	if (raw.length <= SUBAGENT_REPORT_MAX_CHARS) return { report: raw };
	return { report: raw.slice(0, SUBAGENT_REPORT_MAX_CHARS), truncated: true };
}

/** runSubagent 运行期可选项（评审 I2：主 run「停止」要能传播到子 run）。 */
export interface SubagentRunOpts {
	/** 超时覆盖（缺省按 profile：explore=5min / writer=10min，见 subagentTimeoutMs）。 */
	timeoutMs?: number;
	/** 外部取消信号（spawn 工具透传 chordCtx.abortSignal）。abort → cancel 子 run → status=failed。 */
	signal?: AbortSignal;
	/** 刀A（spec 2026-11-14 §6.2）：block（默认，同步等报告）/ background（立即返回 callId，后台跑，collect 取结果）。 */
	mode?: "block" | "background";
	/** P2-c：子代理 profile——explore（缺省，只读）/ writer（写面白名单 + 独立三件套）。 */
	profile?: SubagentProfile;
}

/** collect_subagent_result 的返回形状（spec §6.2/§6.5）。 */
export type SubagentCollectResult =
	| { status: "running" }
	| { status: "interrupted" }
	| { status: "unknown" }
	| ({ status: SubagentStatus; callId: string } & SubagentOutcome);

export interface SubagentRunner {
	runSubagent(piSessionKey: string, task: string, opts?: SubagentRunOpts): Promise<SubagentOutcome>;
}

/**
 * spawn 工具与 SessionManager 的解耦中转（PendingToolRegistry 同款装配顺序：
 * coordinator 先于 SessionManager 构造，工具经 deps 拿到它；SessionManager
 * 实例化后 attach 自身，运行期单向引用，无循环依赖）。
 *
 * D2（spec §6.2）：ledger 可选注入（未注入 = 全链 no-op，纯文本/旧测试路径零影响）；
 * block/background 都产 callId 并落账——block 的 tool_result 也带 callId，取证/collect 通用。
 */
export class SubagentCoordinator {
	private slots = new SubagentSlots();
	private runner?: SubagentRunner;
	/** background 在途：callId → promise（settle 后迁入 #settled） */
	#inFlight = new Map<string, Promise<SubagentOutcome>>();
	/** 已结算（本进程 + 磁盘 replay 回填）：callId → outcome */
	#settled = new Map<string, SubagentOutcome>();
	/** 磁盘懒 replay 一次性闸 */
	#replayed = false;
	#ledgerSpawnedIds?: Set<string>;
	/** P1：按会话聚合的未收口 background callId（barrier 用；block 模式不登记）。 */
	#pendingBySession = new Map<string, Set<string>>();

	constructor(private ledger?: SubtaskLedger) {}

	attach(runner: SubagentRunner): void {
		this.runner = runner;
	}

	tryRun(
		piSessionKey: string,
		task: string,
		opts?: SubagentRunOpts,
	): { ok: true; promise: Promise<SubagentOutcome>; callId: string } | { ok: false; reason: "not_attached" | "concurrency_full" } {
		if (!this.runner) return { ok: false, reason: "not_attached" };
		if (!this.slots.acquire()) return { ok: false, reason: "concurrency_full" };
		const callId = randomUUID();
		const mode: "block" | "background" = opts?.mode === "background" ? "background" : "block";
		if (mode === "background") {
			let set = this.#pendingBySession.get(piSessionKey);
			if (!set) {
				set = new Set();
				this.#pendingBySession.set(piSessionKey, set);
			}
			set.add(callId);
		}
		this.ledger?.append({
			type: "spawned", callId, sessionKey: piSessionKey,
			taskPreview: task.slice(0, 200), mode, ts: Date.now(),
		});
		// 契约：返回的 promise 永不 reject——runner 内部兜底 + 此处第二道安全网，
		// 调用方（spawn 工具）免 try/catch，也根除 unhandledRejection 窗口。
		// settle 时先落 terminal 账本（含全文 report，重启后 collect 仍可取回），再登记/清理。
		const promise = this.runner
			.runSubagent(piSessionKey, task, opts)
			.catch(
				(err: unknown): SubagentOutcome => ({
					report: `子代理运行失败: ${err instanceof Error ? err.message : String(err)}`,
					turns: 0,
					durationMs: 0,
					status: "failed",
				}),
			)
			.then((outcome): SubagentOutcome => {
				this.ledger?.append({
					type: "terminal", callId, status: outcome.status,
					turns: outcome.turns, durationMs: outcome.durationMs,
					truncated: outcome.truncated === true ? true : undefined,
					partial: outcome.partial === true ? true : undefined,
					reportChars: outcome.report.length, report: outcome.report, ts: Date.now(),
				});
				this.#settled.set(callId, outcome);
				return outcome;
			})
			.finally(() => {
				this.#inFlight.delete(callId);
				this.slots.release();
				const set = this.#pendingBySession.get(piSessionKey);
				if (set) {
					set.delete(callId);
					if (set.size === 0) this.#pendingBySession.delete(piSessionKey);
				}
			});
		this.#inFlight.set(callId, promise);
		return { ok: true, promise, callId };
	}

	/** P1（spec §5.2）：返回该会话仍在途的 background callId 快照（block 模式不在此列）。 */
	pendingFor(sessionKey: string): string[] {
		return [...(this.#pendingBySession.get(sessionKey) ?? [])];
	}

	/** P1：等到给定 callId 全部 settle（或 deadline）。永不 reject。
	 *  已 settled 立返；在途的 race 其 promise 与 deadline；deadline 未决标 interrupted（诚实：本进程未收口）。 */
	async awaitSettled(callIds: string[], opts: { deadlineMs: number }): Promise<SettledSubagentResult[]> {
		return Promise.all(
			callIds.map(async (callId): Promise<SettledSubagentResult> => {
				const settled = this.#settled.get(callId);
				if (settled) {
					return {
						callId, status: settled.status, report: settled.report,
						partial: settled.partial === true || settled.status === "stream_interrupted" || settled.status === "timeout",
					};
				}
				const inFlight = this.#inFlight.get(callId);
				if (!inFlight) {
					return { callId, status: "interrupted", report: "", partial: true };
				}
				let timer: ReturnType<typeof setTimeout> | undefined;
				const deadline = new Promise<"__deadline__">((resolve) => {
					timer = setTimeout(() => resolve("__deadline__"), opts.deadlineMs);
				});
				try {
					const winner = await Promise.race([
						inFlight.then((): "__done__" => "__done__"),
						deadline,
					]);
					if (winner === "__deadline__") {
						return { callId, status: "interrupted", report: "", partial: true };
					}
					const done = this.#settled.get(callId);
					return done
						? { callId, status: done.status, report: done.report, partial: done.partial === true || done.status === "stream_interrupted" || done.status === "timeout" }
						: { callId, status: "interrupted", report: "", partial: true };
				} finally {
					if (timer) clearTimeout(timer);
				}
			}),
		);
	}

	/** 刀A（spec §6.2/§6.5）：in-flight → running；settled → 终态；磁盘懒 replay（一次）→ 终态；
	 *  spawned 无 terminal（pod 重启蒸发）→ interrupted；全无 → unknown。 */
	collect(callId: string): SubagentCollectResult {
		if (this.#inFlight.has(callId)) return { status: "running" };
		const settled = this.#settled.get(callId);
		if (settled) return { callId, ...settled };
		if (this.ledger && !this.#replayed) {
			this.#replayed = true;
			for (const [id, st] of this.ledger.replay()) {
				if (!this.#settled.has(id)) {
					this.#settled.set(id, {
						report: st.report, turns: st.turns, durationMs: st.durationMs,
						status: st.status, truncated: st.truncated, partial: st.partial,
					});
				}
			}
			this.#ledgerSpawnedIds = this.ledger.spawnedCallIds();
			return this.collect(callId);
		}
		if (this.#ledgerSpawnedIds?.has(callId)) return { status: "interrupted" };
		return { status: "unknown" };
	}
}
