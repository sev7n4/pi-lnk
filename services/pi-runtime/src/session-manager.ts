/**
 * 会话管理（spec §6.2.0 B8 pi-runtime 侧）
 *
 * 职责：把 vendored pi 的 AgentHarness 会话生命周期封装为可被 Nest RPC 的形态。
 * 所有 API 均基于 PoC（packages/pi-poc 5/5 PASS）实测过的调用模式。
 *
 * 事件归一（实测校准，对应 spec §8.5.1 命名）：
 *   pi harness 层事件名与底层 Agent.subscribe() 的 AgentEvent 有命名差：
 *     run_start      → agent_start
 *     run_end        → agent_end
 *     tool_start     → tool_execution_start
 *     tool_update    → tool_execution_update
 *     tool_end       → tool_execution_end
 *   message_* / turn_* 同名直传；fault / handler_error 归一为 error（spec 称 pi
 *   无独立 error 事件是指 AgentEvent 层——harness 层有，必须转发否则丢错）。
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	AgentHarness,
	type AgentHarnessTool,
	type AgentLane,
	type Context,
	type JsonlSessionMetadata,
	type AgentMessage,
	type LaneSnapshot,
	type OpenOperation,
	type QueueMode,
	type Session,
	type ThinkingLevel,
	BACKGROUND_CONTEXT,
	InMemoryTelemetryContext,
	JsonlSessionRepo,
	withCancel,
	compact,
	formatSkillInvocation,
	formatSkillsForSystemPrompt,
} from "@earendil-works/pi-agent-core";
import { buildSkillResources } from "./skills/resources.js";
import {
	mergeSkillResources,
	readUserSkills,
	writeUserSkills,
	type IncomingSkill,
} from "./skills/inject.js";
import type { Skill } from "@earendil-works/pi-agent-core";
import { withTelemetryContext } from "@earendil-works/pi-agent-core/harness/context";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";
import {
	classifyCompactionError,
	decideCompaction,
	type CompactionOutcome,
	type CompactionSkipReason,
} from "./compaction-check.js";
import {
	buildRetentionInstructions,
	mergeConfirmedPreferences,
	type RetentionState,
} from "./compaction-retention.js";
import type { Metrics, PromptInfo } from "./metrics.js";
import { graphTurnObserver } from "./graph-observation/observer-instance.js";
import { extractParamNames, extractViewName } from "./graph-observation/tool-args.js";
import { COMPACTION_RETENTION_INSTRUCTIONS, missingSummarySections } from "./compaction-summary.js";
import { assembleModel, type SessionLlmOverride } from "./model-assembly.js";
import { effectiveCompactionSettings, loadRuntimeConfig, DEFAULT_MAX_RESUME_BYTES, DEFAULT_JOURNAL_MAX_BYTES, DEFAULT_TURN_BUDGET, type RuntimeConfig } from "./runtime-config.js";
import { applyDynamicBudget, classifyBlock } from "./dynamic-budget.js"
import { estimateImageTokens, toImageContents, type DirectImage } from "./direct-images.js";
import { annotateImagesForSummary } from "./compaction-images.js";
import { enforceRetention } from "./session-retention.js";
import { preflightCompactTranscript } from "./session-resume-preflight.js";
import {
	createNoticeCoalescer,
	renderNoticeText,
	type NoticeCoalescer,
} from "./notify-coalesce.js";
import { EventJournal, isJournalable, readJournal, recoverNextSeq, type JournalRecord } from "./events-journal.js";
import { buildToolEnsemble } from "./tools/tiering.js";
import { seedTodoState, getTodoState } from "./tools/todo.js";
import { pickLatestSnapshot, renderTodoBlock } from "./tools/task-state.js";
import { pickLatestPlanDecision, seedPlanState } from "./gate/plan-gate.js";
import { healToolsetOnResume } from "./gate/plan-gate-wiring.js";
import { pickActivatedBySearch } from "./gate/toolset-overlay.js";
import {
	applyReportTruncation,
	isSubagentTool,
	subagentTimeoutMs,
	subagentTurnBudget,
	subagentSystemPrompt,
	SUBAGENT_TIMEOUT_MS,
	SUBAGENT_TURN_BUDGET,
	type SubagentOutcome,
	type SubagentProfile,
	type SubagentRunOpts,
} from "./gate/subagent.js";
import {
	createTurnBudgetState,
	turnBudgetOnTurnStart,
	turnBudgetRunEnd,
	turnBudgetRunStart,
	type TurnBudgetState,
} from "./gate/turn-budget.js";
import {
  ArgShapeBreaker,
  argsSignature,
  errorSignature,
} from "./gate/arg-shape-circuit-breaker.js";
import { ARG_SHAPE_SOFT_HINT, ARG_SHAPE_HARD_REASON } from "./tools/preset-shape-guard.js";
import { planGateEnabled } from "./runtime-config.js";
import type { PendingToolRegistry } from "./pending-registry.js";
import type { SkillRegistry } from "./skills/registry.js";
import { stripImageBlocks } from "./sse-sanitize.js";
import { classifyLlmFailure, shouldCountLlmFailure } from "./llm-error-class.js";
import type { LnkpiToolContext, SidebarAttachment, LnkpiTool } from "./tools/types.js";

/** P1：从 vendor 遥测 span 里数出 `pi.harness.checkpoint{kind:abort_reconcile}` 的数量。
 *
 * ⚠️ vendor 遥测是**结构化**的——`RecordedTelemetrySpan` 没有墙钟时间戳（memory.d.ts 已核实），
 * 所以它**不能**算耗时；它提供的是「取消收尾路径是否真走了」的**结构证据**：孤儿结算先
 * `requestAbort` 再 `drive`，正常必走 reconcile 合成结算、发出 `abort_reconcile` checkpoint，
 * 故这里计数应 ≥1；为 0 即 vendor 行为漂移（可能又 resume 上游），需告警。
 * 入参用结构类型而非 vendor 具体类型，避免本仓与 vendor 内部 span 形状耦合。 */
export function countAbortReconcileSpans(
	spans: readonly { name: string; attributes: Readonly<Record<string, unknown>> }[],
): number {
	let n = 0;
	for (const s of spans) {
		if (s.name === "pi.harness.checkpoint" && s.attributes["pi.checkpoint.kind"] === "abort_reconcile") {
			n += 1;
		}
	}
	return n;
}

export type NormalizedEventType =
	| "agent_start"
	| "agent_end"
	| "turn_start"
	| "turn_end"
	| "message_start"
	| "message_update"
	| "message_end"
	| "tool_execution_start"
	| "tool_execution_update"
	| "tool_execution_end"
	| "compaction"
	| "error"
	/** 阻塞式确认工具（ask_user / propose_generation）进入/退出等待（2026-10-01）。
	 *  等待**开始**即发：tool_result 在等待结束后才到，靠它反推「等待中」永远不成立。 */
	| "waiting_user"
	/** 「正在做什么 / 做到第几步」（P1 决策 8）。与 tool_start 同源，紧跟 tool_execution_start 之后一条。 */
	| "activity"
	/** P2：vendor 把「调度恢复中」显式标记（`retry_scheduled{recovery:true}`，仅 branch_summary
	 *  重试一处带）——与真上游超时区分。仅 recovery 时下发，普通重试不下发，避免误报。 */
	| "recovery"
	/** 画布节点生成状态（2026-10-18 回合挂住等终态）：propose_generation 阻塞等待期 /
	 *  run_* 工具持有期由宿主侧合成，让「生成中→终态」在回合收束前经 SSE 流出。
	 *  服务端持久化白名单（TRACE_PERSIST_EVENT_TYPES）与前端 trackNodeStatus 均已就位。 */
	| "node_status";

/** `activity` 事件载荷。
 *
 * 刻意只带英文工具名 + 步号，**不含中文文案**：人话翻译由客户端目录决定
 * （决策 7：agent 只声明意图，按钮与措辞由客户端渲染层出），避免 runtime 与 Web 两份文案漂移。
 * `total` 在 vendor harness 侧无源（`turn_start` 不带计划步数）→ 不广播，
 * 客户端按「第 N 步」措辞，不要渲染「3/8」这种假分母。
 */
export interface ActivityData {
	toolName?: string;
	/** 本轮第几个工具（1-based，turn_start 归零）；前端据此出进度语义。 */
	done?: number;
}

/** `waiting_user` 事件载荷。status: waiting = 刚挂起等用户；resolved = 已作答/超时/中止。 */
export interface WaitingUserData {
	status: "waiting" | "resolved";
	toolName: string;
	callId: string;
	/** 等待上限（ms）；resolved 时也带上，便于前端算倒计时。 */
	timeoutMs?: number;
	/** 工具透传上下文（propose → nodeId，供前端「定位节点」）。 */
	nodeId?: string;
	/** resolved 的原因（answered / timeout / aborted）；waiting 时省略。 */
	reason?: "answered" | "timeout" | "aborted";
	/**
	 * 题面透传（2026-11-30 生产实证）：mcp_connector_write 等非 ask_user 工具的确认卡。
	 * waiting 时携带 ⇒ 前端按 callId 建可交互 question part；省略 ⇒ 保持 notice 兜底。
	 */
	questions?: Array<{
		id: string;
		question: string;
		options: { label: string; value: string }[];
		multiSelect?: boolean;
	}>;
}

/** `node_status` 事件载荷：单个画布媒体节点的生成状态迁移（宿主侧合成）。
 *  口径与前端 `mapNodeStatus`「有正据才动」对齐——`done` 必须带 url（或文本内容），
 *  无正据不下发，避免前端把未确认 propose 节点误翻终态。 */
export interface NodeStatusData {
	nodeId: string;
	status: "generating" | "done" | "failed";
	/** done 时的产物 url（媒体）——前端缩略图/定位按钮的数据源。 */
	url?: string;
	/** failed 时的人类可读原因（取自节点 errorMessage，截断由前端负责）。 */
	error?: string;
}

/** 回合外生成终态通报（2026-10-18 上游对齐，Nest→lane followUp）。
 *  Nest 侧（generation-reaper 巡检）发现某条生成在**回合已经不在等待**时才落终态
 *  （propose 终态等待 13min cap 超限 / run_* HTTP 阻塞返回 timeout 后生成才完成），
 *  经 POST /sessions/:id/notify-generation 送到这里；宿主裁决：工具仍在等 ⇒ 抑制
 *  （等待者自己会把终态交还模型），否则入 lane followUp 队列——idle 时由 drainQueued
 *  以通报文案为非空 prompt 兜底立刻开一轮（2026-11-02 契约：空 prompt 会被 harness
 *  验收门禁拒断），模型主动向用户简报（上游 followUp 语义，boundary.ts:106）。 */
export interface GenerationTerminalNotice {
	nodeId: string;
	/** 生成记录 id（Nest 侧去重键；宿主不再重复判重）。 */
	recordId?: string;
	/** 生成类型（image/video/text/audio），用于通报文案。 */
	kind?: string;
	/**
	 * 终态三值（规格 2026-11-04-generation-terminal-projection §5.4）：cancelled
	 * 一等公民化——用户取消不再被通报成「生成失败」。
	 */
	status: "completed" | "failed" | "cancelled";
	/** completed 时的产物 url（若有）。 */
	url?: string;
	/** failed 时的人类可读原因。 */
	error?: string;
	/**
	 * failed 时脱敏后的上游原始错误片段（P0，2026-12-31）。
	 * 进通报文案尾部（`（上游原文：…）`），让模型拿到真因即可自纠，不必等用户手动点诊断。
	 */
	providerSnippet?: string;
	/** cancelled 时的退分事实（积分），通报文案拼装用。 */
	refundedPoints?: number;
}

/**
 * P3-b（2026-12-26）：run 的触发来源（token 归因维度）。
 *
 * - `user`：用户发言（`prompt()` / Nest `queue()` 的 steer、followUp）；
 * - `notification`：回合外生成终态通报（P1-c 合并后的一轮）；
 * - `system_event`：迟到答案注入 / 自动续跑等系统注入；
 * - `unknown`：来源不可判（老队列条目、边界路径）——**诚实口径，不猜**。
 */
export type TurnTrigger = "user" | "notification" | "system_event" | "unknown";

/** `lane.watch()` 快照的可序列化投影（2026-10-18 上游对齐，快照重连）。
 *  上游 `WatchHandle<LaneSnapshot>`（agent-harness.ts:181/228）的宿主裁剪版：
 *  只保留 Nest 重连恢复所需的状态面（在跑工具 / 队列积压 / transcript 尾部），
 *  绝不透传整份 transcript（体积与敏感面都不必要）。 */
export interface LaneSnapshotProjection {
	lane: string;
	tipId: string | null;
	faulted: boolean;
	operation: null | {
		id: string;
		kind: "run" | "compaction" | "navigation";
		status: string;
		startedAt: number;
		runningTools: Array<{ toolCallId: string; toolName: string; isError?: boolean }>;
	};
	queues: Array<{ kind: string; text?: string }>;
	/** transcript 尾部（最旧→最新，最多 16 条）：role/摘要文本，供 Nest 409 重连时对账。 */
	transcriptTail: Array<{
		seq: number;
		id: string;
		type: string;
		role?: string;
		text?: string;
		stopReason?: string;
	}>;
	/** 会话累计 token 用量（vendor LaneSnapshot.stats.usage 防御式投影；eval usage 对照小刀
	 *  2026-11-16：SSE 流不透传 usage 事件 ⇒ 这是唯一的会话级 usage HTTP 读数）。
	 *  字段全可选：vendor Usage 字段随 provider 上报漂移，缺哪个省哪个键。 */
	usage?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		totalTokens?: number;
	};
}

const TRANSCRIPT_TAIL_LIMIT = 16;
const SNAPSHOT_TEXT_LIMIT = 400;

/** 从 vendor AgentMessage 的 content 块里抽纯文本（防御式：结构漂移时返回 undefined）。 */
function messageTextOf(message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const block of content) {
		if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
			const text = (block as { text?: unknown }).text;
			if (typeof text === "string") parts.push(text);
		}
	}
	const joined = parts.join("\n").trim();
	if (!joined) return undefined;
	return joined.length > SNAPSHOT_TEXT_LIMIT ? `${joined.slice(0, SNAPSHOT_TEXT_LIMIT)}…` : joined;
}

/** 从 vendor AgentMessage 的 content 块里抽纯文本（不截断，供 drain 回灌 prompt 用）。 */
function extractTextBlocks(message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const block of content) {
		if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
			const text = (block as { text?: unknown }).text;
			if (typeof text === "string") parts.push(text);
		}
	}
	const joined = parts.join("\n").trim();
	return joined.length > 0 ? joined : undefined;
}

/** LaneSnapshot → 可序列化投影（纯函数，测试直测）。 */
export function projectLaneSnapshot(snap: LaneSnapshot): LaneSnapshotProjection {
	const tail = snap.transcript.slice(-TRANSCRIPT_TAIL_LIMIT).map((entry) => {
		const base = { seq: entry.seq, id: entry.id, type: entry.type };
		if (entry.type === "message") {
			const message = (entry as { message?: unknown }).message as
				| { role?: unknown; stopReason?: unknown }
				| undefined;
			return {
				...base,
				...(typeof message?.role === "string" ? { role: message.role } : {}),
				...(typeof message?.stopReason === "string" ? { stopReason: message.stopReason } : {}),
				...(messageTextOf((entry as { message?: unknown }).message) !== undefined
					? { text: messageTextOf((entry as { message?: unknown }).message) }
					: {}),
			};
		}
		if (entry.type === "compaction" || entry.type === "branch_summary") {
			const summary = (entry as { summary?: unknown }).summary;
			return {
				...base,
				...(typeof summary === "string" && summary
					? { text: summary.length > SNAPSHOT_TEXT_LIMIT ? `${summary.slice(0, SNAPSHOT_TEXT_LIMIT)}…` : summary }
					: {}),
			};
		}
		return { ...base, ...((entry as { customType?: unknown }).customType ? { role: String((entry as { customType?: unknown }).customType) } : {}) };
	});
	return {
		lane: snap.lane,
		tipId: snap.tipId,
		faulted: snap.faulted === true,
		operation: snap.operation
			? {
					id: snap.operation.id,
					kind: snap.operation.kind,
					status: String(snap.operation.status),
					startedAt: snap.operation.startedAt,
					runningTools: (snap.operation.runningTools ?? []).map((t) => ({
						toolCallId: t.toolCallId,
						toolName: t.toolName,
						...(t.status === "settled" && t.isError ? { isError: true } : {}),
					})),
				}
			: null,
		queues: (snap.queues ?? []).map((q) =>
			q.type === "message"
				? { kind: q.kind, ...(messageTextOf(q.message) !== undefined ? { text: messageTextOf(q.message) } : {}) }
				: { kind: q.kind },
		),
		transcriptTail: tail,
		...(projectUsage(snap.stats?.usage) ? { usage: projectUsage(snap.stats?.usage)! } : {}),
	};
}

/** usage 投影（防御式：字段非有限数值 ⇒ 键省略；三主字段全缺 ⇒ undefined）。 */
function projectUsage(
	u: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number } | undefined,
): LaneSnapshotProjection["usage"] | undefined {
	if (!u || typeof u !== "object") return undefined;
	const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
	const input = num(u.input);
	const output = num(u.output);
	const cacheRead = num(u.cacheRead);
	const cacheWrite = num(u.cacheWrite);
	const totalTokens = num(u.totalTokens);
	if (input === undefined && output === undefined && cacheRead === undefined) return undefined;
	return {
		...(input !== undefined ? { input } : {}),
		...(output !== undefined ? { output } : {}),
		...(cacheRead !== undefined ? { cacheRead } : {}),
		...(cacheWrite !== undefined ? { cacheWrite } : {}),
		...(totalTokens !== undefined ? { totalTokens } : {}),
	};
}

export interface NormalizedEvent {
	type: NormalizedEventType;
	lane?: string;
	ts: number;
	/** 会话内单调递增（从 0 起），SSE id 帧与客户端增量重连的 offset（P0-③）。 */
	seq: number;
	/**
	 * 回合身份（上游 operationId，随 `run_start` 携带；run 结束即失效）。
	 *
	 * 存在理由（2026-10-17 回合身份与单一写者）：下游（Nest）一次 run 会被 N 条
	 * 订阅流各记一本账（生产实证：同秒落 4 条正文相同的助手消息），根因是**流的
	 * 局部 seq 各自从 1 起**，谁都分不清「这是同一 run 的两个切片」还是「两个 run」。
	 * 只有把上游权威的 operationId 透下去，下游才能用 `(threadId, runId)` 唯一索引
	 * 把「同一次 run 只有一条助手消息」变成**数据库不变式**而非各端默契。
	 *
	 * ⚠️ 取值优先级见 `dispatch`：`evt.runId ?? entry.currentRunId` —— 上游只在
	 * run_start / turn_start 等少数事件上带 runId（vendor 侧该字段是 optional），
	 * 逐事件不兜就会大量事件缺身份。
	 */
	runId?: string;
	data: unknown;
}

export type EventListener = (event: NormalizedEvent) => void;

/**
 * T1：`subscribe` 返回值上「断点重放是否完整」的**唯一判读规则**。
 *
 * `droppedFromSeq` 是「buffer 里已被淘汰的最早 seq」，0 = 没丢过任何事件。
 * 调用方要的起点 `afterSeq` 若**小于**它，中间那段已被 `dispatch` 的 `shift()` 丢掉，
 * 拿到的重放是**断头的残缺集**，调用方应改走全量重建而非当完整交付。
 *
 * 放在生产代码而非测试里，是因为 `app.ts` 的 SSE 路径要用同一份判据——
 * 两处各写一遍 `a < b` 必然漂移（测试绿了、线上判错）。
 */
export function isReplayComplete(
	replay: { droppedFromSeq: number },
	afterSeq: number,
): boolean {
	return afterSeq >= replay.droppedFromSeq;
}

/** harness 事件类型 → SSE 归一事件类型（同名直传的映射也显式列出，便于审计）。 */
const EVENT_MAP: ReadonlyArray<readonly [string, NormalizedEventType]> = [
	["run_start", "agent_start"],
	["run_end", "agent_end"],
	["turn_start", "turn_start"],
	["turn_end", "turn_end"],
	["message_start", "message_start"],
	["message_update", "message_update"],
	["message_end", "message_end"],
	["tool_start", "tool_execution_start"],
	["tool_update", "tool_execution_update"],
	["tool_end", "tool_execution_end"],
	// P0-①：上下文压缩（vendor 事件名实测为 compaction_start / compaction_end，载荷带 status）。
	// 两者都归一到 "compaction"，前端据此显示「正在压缩上下文」；成败计数只在 end 分支。
	["compaction_start", "compaction"],
	["compaction_end", "compaction"],
	["fault", "error"],
	["handler_error", "error"],
];

/** 可携带 tool result（含 image block）的 harness 事件：SSE/缓冲副本必须剥离图数据。 */
const TOOL_RESULT_EVENT_TYPES = new Set(["tool_end", "message_start", "message_end", "turn_end"]);

/** attachEvents 里要读的 tool 类载荷字段（vendor 侧 tool_start 全 camelCase）。 */
type ToolLikeEvent = {
	toolName?: string;
	toolCallId?: string;
	/** tool_end 专用：错误标记（vendor `AgentHarnessEvent` 的 tool_end 分支）。 */
	isError?: boolean;
	/** tool_end 专用：模型主动终止（归 blocked，不污染错误率）。 */
	terminate?: boolean;
	/** tool_end 专用：工具结果（`AgentToolResult`，含 content 文本块）。 */
	result?: unknown;
	/**
	 * tool_start 专用：工具入参。
	 * ⛔ 只用于取**参数名**与枚举校验过的 `view`，参数值一律不进任何 label / 日志。
	 */
	args?: unknown;
};

/**
 * 入队标签（vendor inbox item kind，见 `agent-harness.ts:219` LaneQueuedItem）。
 *
 * 只关心 steer / followUp / nextRun：三者是「插话 / 尾随 / 下一段」三类用户意图，
 * `write` 是 vendor 内部写入，不进用户队列口径。
 */
export type QueuedKind = "steer" | "followUp" | "nextRun";

/**
 * abort 时被 vendor 从 inbox 移除、并由 `AbortRequestResult` 吐回给我们的队列消息（2026-10-20）。
 *
 * vendor 的 `requestOperationAbort`（`harness/runtime/lane.ts:1047-1089`）会**删掉**
 * 这些条目的 pending entry（不可恢复），但把消息内容返给调用方 —— 上游 coding-agent
 * 的 `clearQueue()` 就是拿它把队列内容放回编辑器的。我们此前丢弃了该返回值 ⇒
 * 用户插队的消息在孤儿/看护结算路径上静默消失。
 */
export interface RecoveredQueueItem {
	/** 原队列标签：插话 / 尾随指令。 */
	kind: "steer" | "followUp";
	/** 消息文本（从 vendor 的 AgentMessage 里取出的纯文本部分）。 */
	text: string;
}

/**
 * 从 vendor 的 `AgentMessage[]` 抽出可回灌给用户的纯文本。
 *
 * ⚠️ `AgentMessage` 是**联合类型**（user / assistant / bashExecution / custom /
 * branchSummary / compactionSummary …），只有 `role: "user"` 那支有 `content` 数组。
 * 队列里入队的**一定是 user 消息**（`lane.ts` 的 `enqueue` 构造 `{role:"user"}`），
 * 但类型系统不知道这件事 ⇒ 这里显式按 role 收窄，其余变体跳过。
 *
 * 只取 text 段：vendor 的 `content` 是 `TextContent | ImageContent` 数组，
 * 图片段没有可直接回灌的形态（上游 coding-agent 的 clearQueue 也只回灌文本）。
 * 空文本的消息**保留但标空**（上层据此知道「有条消息但没有文字」），不静默丢弃 ——
 * 丢弃就是数据丢失的另一种形态。
 */
export function toRecoveredQueueItems(
	steer: readonly AgentMessage[] | undefined,
	followUp: readonly AgentMessage[] | undefined,
): RecoveredQueueItem[] {
	const out: RecoveredQueueItem[] = [];
	// ⚠️ 防御 `?? []`：vendor 的 AbortRequestResult 恒带两组（lane.ts:1043/1078），
	// 但 fake lane / 上游漂移都可能缺键 —— 这里抛 TypeError 会把整个 force 分支
	// 打进 catch，`drive` 都不会执行（CI 实测：stall watchdog 3 例红）。
	const push = (kind: "steer" | "followUp", messages?: readonly AgentMessage[]) => {
		for (const message of messages ?? []) {
			// 联合类型收窄：只有 user 消息带 content
			if (message.role !== "user") continue;
			const content = message.content;
			// ⚠️ `content` 有两种形态：纯字符串，或 `TextContent | ImageContent` 数组。
			// 队列里通常是数组，但类型允许字符串 ⇒ 两种都要处理（漏一个就是「取不到文字」）。
			const text =
				typeof content === "string"
					? content
					: (content ?? [])
							.filter(
								(part): part is { type: "text"; text: string } => part.type === "text",
							)
							.map((part) => part.text)
							.join("");
			out.push({ kind, text });
		}
	};
	push("steer", steer);
	push("followUp", followUp);
	return out;
}

/**
 * 插话/尾随消息**自带**的上下文（2026-10-20 P1-1）。
 *
 * ⚠️ **刻意与会话级 `turnContext` 分开**：那是「每轮整体覆盖」语义，而插话发生在
 * **别人那一轮正在跑**的时候 —— 用它会冲掉在跑那轮的动态上下文（`setTurnContext` 是覆盖写）。
 * 本通道只随**这一条队列消息**下发，由 `withQueueContext` 拼进该消息文本。
 *
 * 内容与正常发送同源（同一批 builder），避免两套口径漂移。
 */
export interface QueueContext {
	/** 上下文块（侧栏参考素材 / 画布选中摘要），按序拼进消息文本。 */
	blocks: string[];
}

/**
 * 把队列消息自带的上下文块拼进消息文本。
 *
 * 为什么拼进**文本**而不是走 `turnContext`：见 `QueueContext` 的说明 —— 会话级上下文是
 * 覆盖写，插话时用它会冲掉在跑那轮的动态上下文。文本是**消息级**的，天然只作用于这一条。
 *
 * 拼在**用户原话之后**（而不是之前）：上下文是对「这句话」的注解，放前面会让模型
 * 先读注解再读问题，反而稀释了用户原话。空块/无上下文 ⇒ 原样返回（不添任何标记）。
 */
export function withQueueContext(text: string, context?: QueueContext): string {
	const blocks = (context?.blocks ?? []).map((b) => b.trim()).filter(Boolean);
	if (!blocks.length) return text;
	return `${text}\n\n${blocks.join("\n\n")}`;
}

interface SessionEntry {
	id: string;
	harness: AgentHarness<LnkpiToolContext>;
	env: NodeExecutionEnv;
	repo: JsonlSessionRepo;
	listeners: Set<EventListener>;
	buffer: NormalizedEvent[];
	unsubscribes: Array<() => void>;
	prompting: boolean;
	/**
	 * 当前滞留在 vendor lane inbox 里的队列标签（由 `queue_update` 事件维护全量快照）。
	 *
	queue_update 之外另有一条 lock 事件，落盘队列与内存状态可能不一致；故本字段只作
	 * **尽力而为**的提示（用于「要不要替用户开一轮」的判定），不作为强不变式。
	 */
	queued: Set<QueuedKind>;
	/**
	 * 当前在跑 run 的身份（上游 operationId），由 `run_start` 置、`run_end` 清。
	 *
	 * 用途只有一个：给 `dispatch` 里**不带 runId 的事件**兜底打戳（vendor 只在
	 * run_start / turn_start 等少数事件上带该字段）。纯内存、重启即失——它是「当前
	 * run」而非「历史 run」，重启后本来就没有在跑的 run 可标识。
	 */
	currentRunId?: string;
	/** 排空 in-flight 守卫：防止 run 收尾 drain 与新 prompt 撞车时重复 accept。 */
	draining?: boolean;
	/** 当前 run 的取消函数（withCancel 产出）；run 结束后清空。用户点「停止」时调用。 */
	cancelRun?: (reason?: unknown) => void;
	/** 本轮 run 是否被用户主动取消（用于抑制取消引发的 error 事件，避免重连补发假警报）。 */
	userAborted?: boolean;
	/**
	 * run 后的异步压缩是否在途（reviewer Critical #1）。
	 *
	 * vendor Lane 维持「同一时刻只允许一个 active operation」的不变式
	 * （`lane.ts` 里 `state.operation !== null → LaneBusy`）。压缩是 fire-and-forget 的，
	 * 若期间放行新 prompt，该 prompt 会撞上 LaneBusy：接口返回 200 accepted，
	 * 用户最终只收到一个 error 事件、**拿不到任何回答**。故必须与 `prompting` 同等对待：
	 * 在途期间一律 fail-closed 拒绝。
	 */
	compacting?: boolean;
	/** 下一个待分配的事件 seq（会话内单调递增，P0-③）。 */
	nextSeq: number;
	/**
	 * P2：结构性事件 journal（`events.jsonl`，会话目录内）。
	 *
	 * 落盘内容 = 全部 NormalizedEventType − message_update（写放大防线），
	 * 供「TTL 驱逐后 / 进程重启后」磁盘 resume 时 rebuild buffer 与 nextSeq——
	 * `lastEventId` 游标跨重启连续，Nest P0 对账 probe 在重启窗不再恒 missing。
	 * TTL 驱逐（destroyMemoryOnly）只 close 句柄不删文件；destroy（删目录）随目录清理。
	 */
	journal?: EventJournal;
	/**
	 * buffer 里**已被淘汰**的最早 seq；0 = 什么都没丢（T1）。
	 *
	 * `buffer` 上限 `BUFFER_LIMIT`（500），溢出时 `dispatch` 会 `shift()` 丢最旧事件。
	 * 而 `message_update` 是**每 token 一个事件**（见 `extractTextDelta`），
	 * 一段几百字的中文回答单轮就能破 500 ⇒ 溢出是**常规路径**，不是边缘情况。
	 *
	 * 丢掉的 seq **永久不可恢复**（内存态，重启即全失；`replicas=1` 时无其他实例可兜）。
	 * 本字段的作用是让 `subscribe` 能对调用方**说真话**：
	 * `afterSeq < droppedFromSeq` 意味着「你要的重放段已经残缺」，
	 * 调用方据此改走全量重建，而不是把残缺集当完整交付。
	 *
	 * ⚠️ 2026-10-03 复核：此处曾判为「未登记的状态可能永久错位」（PR #139 欠账 T1）。
	 * 修正认知——**错位早已发生，本字段不制造它、只让它可见**。
	 * 真正的根治（`lane.watch()` 快照机制）另立项目：它的快照是**对话状态**，
	 * 重建不出 `text_delta` 增量，与 SSE 重放不同源，不能直接替换。
	 */
	droppedFromSeq: number;
	/** 本轮已广播的 activity 步数（turn_start 归零），供 `activity.done` 使用。 */
	activityStep: number;
	/** create 时确定的静态段（base 规则段）。skills index 与 <tool_guidelines> 不再固化在
	 *  这里：M0 起二者在 composeEntryAndObserve 每轮装配（index 随 harness.getResources()
	 *  求值，§7.3-4 / U-8），B-3 顺序 index→guidelines 恒定。 */
	staticPrompt: string;
	/** 未装饰的 base prompt（不含 skills index / 工具引导段）。fork 复用必须传它
	 *  而非 staticPrompt，否则 composeSystemPrompt 会把装饰块拼两份（评审 finding 1）。 */
	basePrompt: string;
	/** 会话身份（BYOK provider 哈希），用于 create 时判定是否需重建。 */
	identity: LlmIdentity;
	/** 会话归属用户；resume 时不一致 → 409 fail-closed。 */
	userId?: string;
	/**
	 * 画布会话 id（与 pi 会话键**解耦**）：工具经 `toolContext.sessionId` 拿到的就是它。
	 *
	 * ⚠️ 本字段存在的原因：`id`（= `toSessionKey(threadKey)`）是 pi 侧的持久化键，
	 * 而 Nest 的 `/agent/internal/*` 拿 `sessionId` 去 `prisma.session.findUnique({id})`
	 * 查**画布**会话。二者混用会让全部画布工具 404（2026-09-29 hotfix 复盘）。
	 * 未提供时回落 `id`（见 `toolContext`），语义退化为旧行为而非崩溃。
	 */
	canvasSessionId?: string;
	/** 每轮易变上下文（spec §5.3 T 层）。 */
	turn: TurnContext;
	/** 当前思考档位（常驻会话下换档走 lane setter，不重建会话；spec §5.5）。 */
	thinkingLevel: ThinkingLevel;
	/**
	 * 本会话实际使用的上下文窗口上限（来自 model.contextWindow，可被 env 覆盖）。
	 *
	 * run 后压缩判定的阈值基准：缺失时 `decideCompaction` 一律短路为 `no_window`、
	 * 不压缩（fail-safe）。存在理由见下 build 处注释（agnes 的 100 万声明值）。
	 */
	contextWindow?: number;
	/**
	 * 底层 vendored Session 引用：fork 校验目标 entry 是否存在用（避免依赖 vendored 的
	 * 英文报错文案来映射 400）。会话常驻时该句柄一直打开，可直接 `getEntry`。
	 */
	session: Session<JsonlSessionMetadata>;
	/** 会话磁盘元数据快照（cwd + uuid id）：fork 时作为 `repo.fork` 的 source。 */
	sessionMeta: JsonlSessionMetadata;
	/** 解析后的模型集合/单模型描述：fork 须沿用来源 LLM 身份（BYOK/model），不重算。 */
	models: ReturnType<typeof assembleModel>["models"];
	model: ReturnType<typeof assembleModel>["model"];
	/** 最近一次活动时间，TTL 的唯一数据源。 */
	lastActivityAt: number;
	/**
	 * 最近一次**收到 harness 事件**的时间戳（运行期无进展看护用，2026-10-07）。
	 *
	 * 与 `lastActivityAt` 刻意分开：后者是「宿主侧动作」（create/prompt/settle），
	 * 前者是「被驱动侧真的在动」。卡死形态恰恰是宿主以为在跑、被驱动侧早已静默，
	 * 两者混用会把卡死会话的 lastActivityAt 一直刷新，看护永远不触发。
	 */
	lastProgressAt: number;
	/** watchdog 判定卡死后置位，避免同一个 run 被反复结算。 */
	stallSettled?: boolean;
	/** C2 turnBudget per-run 状态（run_start/turn_start/run_end 事件维护；纯内存，重启即失）。 */
	turnBudget: TurnBudgetState;
	/** P2：同参校验失败熔断器（tool_end 观测层驱动；复用 turn-budget 硬停通道）。 */
	argShapeBreaker: ArgShapeBreaker;
	/** P2：toolCallId → args 结构签名（tool_start 缓存，tool_end 消费后删除）。 */
	argShapeSignatures: Map<string, string>;
	/** P2：本 run 已执行 arg-shape 硬停（独立于 turnBudget.settled，防重复中止）。 */
	argShapeStopped?: boolean;
	/** C4：per-entry turn 预算覆盖（子代理=30）。undefined = 用全局 turnBudgetLimit。 */
	turnBudgetLimit?: number;
	/**
	 * C4：子会话白名单工具名（build() 装配 ensemble 时快照）。runSubagent 用它对 lane
	 * 做 setActiveTools 覆盖——fork 还原的盘上 lane config 带着来源会话的全量
	 * activeToolNames（含白名单外工具），不覆盖会在 vendor generation 校验
	 * （activeToolNames ⊆ config.tools）处撞 configured_tools_unavailable，run 直接 failed。
	 */
	subagentToolNames?: string[];
	/**
	 * C4（评审 C1）：内存状态 store（todo/plan）作用域键 = toolContext.storeScopeKey。
	 * 常规会话 = canvasSessionId ?? key（逐字节旧行为）；子会话 = 自身 pi 键——
	 * 子 run 的 todo_write 绝不落到主会话共享键上（fork 隔离，spec §3.6）。
	 */
	storeScopeKey: string;
	/**
	 * P2：steer/followUp 入队时间戳（entryId → enqueue ms）。
	 *
	 * 用于 `drainQueued` 新鲜度判定：入队超 `config.queueFreshnessMs` 仍滞留队列的指令，
	 * 到 drain 时上下文早已漂移 ⇒ 按过期丢弃而非静默注入。消费/撤回即清理，避免无限增长。
	 */
	queuedEnqueueAt: Map<string, number>;
	/**
	 * P3-b（2026-12-26）：入队条目的**触发来源**（按 entryId 记），drain 开轮时取第一条的来源
	 * 作为本 run 的 `trigger`，随 `agent_end` 事件 data 透出，供 Nest 折叠进 `turn_usage`
	 * ——把「通知风暴占多少 token」从手工归因变成常驻指标。
	 */
	queuedTriggerById: Map<string, TurnTrigger>;
	/**
	 * P3-b：本 run 的触发来源。`prompt()` 置 `user`；`drainQueued` 取被排空条目的来源；
	 * 未知（老队列条目 / 边界）留 `unknown`。
	 */
	turnTrigger?: TurnTrigger;
	/**
	 * P2：本会话内被新鲜度门禁丢弃的过期 steer/followUp 留痕（observability，不落盘）。
	 * 运维排障可据此答「用户那条旧指令为什么没被执行」——它确实被显式丢弃了。
	 */
	staleDropped: Array<{ entryId: string; text: string; enqueuedAt: number; droppedAt: number }>;
	/**
	 * M1-2（契约 1/2）：本会话用户技能集（Nest 透传，create body / resources 端点全量换集）。
	 * harness resources 不落盘（U-11）⇒ 宿主落 user-skills.json sidecar + 每次重注入。
	 */
	userSkills: IncomingSkill[];
}

const BUFFER_LIMIT = 500;

/** 默认（也是唯一）对话 lane 名；换档等 lane 级操作必须落在与 prompt 同一条 lane 上。 */
const MAIN_LANE = "main";

/** P2（spec 2026-11-15 §6.3）：子代理 systemPrompt 不含主 run 的 skill index / spawn hint /
 *  collect 纪律（避免工具集 fail-open：提示词说能用 collect、白名单却无此工具）。
 *  P2-c.2：提示正文按 profile 由 `gate/subagent.ts` 的 subagentSystemPrompt 出（SSOT；
 *  旧共享只读常量与 writer 写面白名单自相矛盾，已移除）。结构化 task 由首条 user 消息独占注入。 */

/**
 * run 后压缩（摘要 LLM 调用）的等待上限。
 *
 * 刻意不做成 env 旋钮：这是「防会话被永久卡死」的兜底值，调小会把正常长上下文摘要掐掉，
 * 调大毫无收益；运维没有安全的取值区间，配错反而制造事故。
 */
const COMPACTION_MAX_WAIT_MS = 120_000;

export type HarnessFactory = typeof AgentHarness.create;

/**
 * B-5：会话级生命周期钩子。onSessionCreated 在 harness 创建后（注册事件订阅之前）
 * 调用——HITL Gate 用它注册 per-session before_tool/after_tool hook（闭包捕获 sessionId）；
 * onPrompt 在每次用户 prompt 进入时调用——Gate 的 turn 计数数据源。
 */
export interface SessionHooks {
	onSessionCreated?(sessionId: string, harness: AgentHarness<LnkpiToolContext>): void;
	onPrompt?(sessionId: string): void;
}

/** 每轮易变上下文（spec §5.3 T 层）：由 Nest 随 prompt 携带，不进对话历史。 */
export interface TurnContext {
	dynamicBlocks?: string[];
	attachments?: SidebarAttachment[];
	mentionedKeys?: string[];
	refOrder?: string[];
	focusNodeId?: string;
	/**
	 * 跨压缩必须保留的领域状态（审计 Round 2 W2①）。
	 *
	 * ⭐ **由 Nest 侧提供，宿主不自行推断** —— 「哪些节点正等用户确认」的真实状态在
	 * Nest 的生成记录里（`propose_generation` 已调用但用户未点确认）。
	 * pi-runtime 若自己猜，会得到第二套与画布不一致的真相，
	 * 那正是「假装已执行」类问题的温床。缺省即为空⇒ 保留段退化为通用兜底要求。
	 */
	retention?: RetentionState;
	/**
	 * 本轮生效的 prompt 版本指纹（P0-3 收尾 / L-2），由 Nest 随每轮 prompt 送来。
	 *
	 * ⭐ 每轮送而不是只在 create 送：动态段（画布摘要/侧栏/记忆）每轮都在变，
	 * 而 Nest 侧的 `promptHash` 是**本轮拼装结果**的哈希 ⇒ 跨轮送才能反映真实在用哪版。
	 */
	promptInfo?: PromptInfo;
}

/**
 * TurnContext 写入归一（spec §5.4「整体覆盖」）：缺省字段一律归一为空值。
 * 复核 Important #1——若只在写入时做 `{ ...old, ...new }` 合并，Nest 在「本轮无附件 /
 * 无 @ 提及」时传 undefined，旧轮的侧栏附件/焦点节点会泄漏进本轮 toolContext（工具拿
 * 到用户已不再指涉的素材）。Nest 侧契约是「每轮发送完整 turnContext，缺省即清空」。
 */
export function normalizeTurnContext(turn: TurnContext): TurnContext {
	return {
		dynamicBlocks: turn.dynamicBlocks ?? [],
		attachments: turn.attachments ?? [],
		mentionedKeys: turn.mentionedKeys ?? [],
		refOrder: turn.refOrder ?? [],
		focusNodeId: turn.focusNodeId,
		retention: turn.retention,
		promptInfo: turn.promptInfo,
	};
}

/**
 * 静态段块追加（幂等，评审 finding 1）：base 已含某块时跳过。
 * 存在理由：fork 曾把已装饰的 staticPrompt 当 base 再喂 build → composeSystemPrompt，
 * skills index（既有）与延迟工具索引块（本评审发现）都会拼两份、每轮白烧 token。
 * 幂等守卫让「传错已装饰串」不再放大成重复块；fork 侧同时改为传未装饰的 basePrompt。
 */
export function appendPromptBlocks(base: string, blocks: readonly string[]): string {
	const parts = [base, ...blocks.filter((b) => b.length > 0 && !base.includes(b))].filter(
		(p) => p.length > 0,
	);
	return parts.join("\n\n");
}

/**
 * B-3 工具引导一等化（spec `2026-11-15-b3-tool-guidelines-design.md` §2.2 / D-3）：
 * 把 LnkpiTool.promptGuidelines 静态渲染成 `<tool_guidelines>` XML 段。
 *
 * - 来源 = `toolEnsemble.registered` **全集**（D-1 静态渲染）：不随 tiering/门禁/active
 *   变化 ⇒ guidelines 段内容会话期内恒定，cache 零新增扰动。上游段级 diff 的「内容不变
 *   则缓存不动」精神由此推到极值；diffSystemPromptSections 真身在 coding-agent 包
 *   （依赖纪律禁止引入），pico3 `SystemSection` 未转正——本函数是过渡形态而非平行轮子。
 * - 格式（D-3）：XML 包装对齐上游 sections 渲染；bullet 流对齐上游 buildRules；
 *   每条 bullet 带工具名前缀（`- <tool>: <rule>`）——静态段无 tools 段承载归属，不前缀则模型无法归属。
 * - 无 guidelines 的工具不出现；段空（无任何工具声明）整段返回空串——与 A-3「缺省键不出现」一致。
 * - 工具级 kill switch 天然兼容：`PI_RUNTIME_TODO_TOOL=off` 时 todo_write 不注册
 *   （tools/todo.ts），registered 不含它 ⇒ 其引导自动消失（B-3 结构解耦的直接体现）。
 */
export function renderToolGuidelinesBlock(tools: readonly LnkpiTool[]): string {
	const lines: string[] = [];
	for (const tool of tools) {
		for (const guideline of tool.promptGuidelines ?? []) {
			const text = guideline.trim();
			if (text) lines.push(`- ${tool.name}: ${text}`);
		}
	}
	if (lines.length === 0) return "";
	return `<tool_guidelines>\n${lines.join("\n")}\n</tool_guidelines>`;
}

/**
 * 会话身份。provider 二态（model-assembly.assembleModel）：
 * - Nest 注入 llm override（现状所有会话都发）→ `byok-<12hex>` = sha1(providerRef) 前 12 位，
 *   **platform 渠道同形**（`platform::agnes-2.5-flash` → byok-ea8288a2e48b）——`byok-` 前缀只是
 *   「会话注入渠道」的命名空间，不代表用户自带 key（平台 key/baseUrl 同样走这条路）。
 *   判渠道真源 = 反算 sha1(providerRef)，别按前缀望文生义。
 * - llm 缺省（旧客户端兼容路径）→ env 装配的内置 `agnes`（AGNES_API_KEY / AGNES_BASE_URL）。
 */
export interface LlmIdentity {
	provider: string;
	model: string;
}

/** create 的三态：新建 / 复用（内存或磁盘）/ 因身份变更重建。 */
export type CreateStatus = "created" | "resumed" | "rebuilt";

export interface CreateOptions {
	systemPrompt?: string;
	workingDir?: string;
	userId?: string;
	attachments?: SidebarAttachment[];
	mentionedKeys?: string[];
	refOrder?: string[];
	focusNodeId?: string;
	thinkingLevel?: string;
	/** K-1：BYOK 会话级模型覆盖（仅来自 Nest create 注入，本进程不从其它来源读取）。 */
	llm?: SessionLlmOverride;
	/**
	 * 画布会话 id（Nest 的 `/sessions` body 字段）。工具经 `toolContext.sessionId` 取用，
	 * 用于回打 Nest 的画布端点；**不要**与 pi 会话键 `key` 混用。
	 */
	canvasSessionId?: string;
	/**
	 * 建会话时生效的 prompt 版本指纹（P0-3 / L-2）。
	 *
	 * ⭐ 与 turnContext.promptInfo 的分工：这个是**建会话那一刻**的版本，
	 * 落进 `meta.json` 供 resume 侧比对；那个是每轮的，供metrics gauge。
	 * 两者都要：前者回答「这个会话目录是哪版规则建的」，后者回答「现在跑的是哪版」。
	 */
	promptInfo?: PromptInfo;
	/** C4 内部（runSubagent 专用，Nest 入参不透传）：子会话工具表按白名单过滤。 */
	subagentTools?: boolean;
	/** P2-c：与 subagentTools 配合的 profile（缺省 explore）。 */
	subagentProfile?: SubagentProfile;
	/** C4 内部：per-entry turn 预算覆盖（子代理 = SUBAGENT_TURN_BUDGET）。 */
	turnBudgetLimit?: number;
	/**
	 * M1-2（契约 1）：Nest 组装的用户技能集（`/sessions` create body `resources.skills`）。
	 * 语义：提供 = 全量换集 + 落 sidecar；缺省 = 读 sidecar 恢复（U-11，重启后 Nest 不重发 payload）。
	 */
	resources?: { skills?: IncomingSkill[] };
}

export interface CreateResult {
	provider: string;
	model: string;
	status: CreateStatus;
	/** 仅 status=resumed 时存在：复用来源（内存快速路径 vs 磁盘 repo.open）。 */
	resumedFrom?: "memory" | "disk";
}

const SESSION_KEY_INVALID = /[^A-Za-z0-9._-]/g;

/**
 * threadKey → 磁盘安全且可寻回的会话键（spec §4 键 sanitize 判据）。
 * `:`（threadId 的规范分隔符）等非法字符替换为 `_`，再追加原文 sha256 前 8 位保证无碰撞；
 * 非幂等——调用方（路由入口）只应用一次。
 */
export function toSessionKey(threadKey: string): string {
	const trimmed = threadKey.trim();
	if (!trimmed) throw new Error("toSessionKey requires a non-empty threadKey");
	const digest = createHash("sha256").update(trimmed).digest("hex").slice(0, 8);
	return `${trimmed.replace(SESSION_KEY_INVALID, "_")}-${digest}`;
}

/**
 * C4（评审 I1）：子会话键判别。子键由 runSubagent 构造：`${source.id}__sub_${forkId}` 经
 * toSessionKey 消毒（`_` 是合法字符，`__sub_` 标记原样保留）。供 per-session 钩子装配点
 * （index.ts onSessionCreated）跳过子会话——plan-gate 钩子/播种是主对话语义，spec §3.6
 * 明文排除子代理。用键形状而非 sessions map 查找：onSessionCreated 触发早于 sessions.set，
 * 查表会漏判。
 */
export function isSubagentSessionKey(key: string): boolean {
	return key.includes("__sub_");
}

/**
 * ⚠️ 这里**不再**给 system prompt 挂「运行中插话须先复述再动工具」这类约定段（原 `QUEUE_GUIDANCE`，2026-10-02 取消）。
 *
 * 取消的不是需求，是**杠杆**：
 *  1. system prompt 在会话**创建时**拼一次、此后整轮对话每轮都带；而「有 steer/followUp 积压」是几秒级的
 *     窗口 ⇒ 绝大多数轮次在为一个瞬态付常驻 context 税，还顺手稀释了原本稳定的人设/工作流；
 *  2. 它换回来的是**概率行为**：模型照样可以一个字不说直接跳工具，而且这种退化没有任何事件可观测
 *     （当年 load_tools 强指令化也是同一形状 —— 模型能逐字复述指令，就是不执行）；
 *  3. 「用户看得到它接住了」本来就有一半是**确定性**可解的问题（前端状态 + 事件），不该摊给模型即兴发挥；
 *     至于「它怎么改计划」，那是模型 reasoning 的自然产物，用 instruction 逼它"复述"只会产出空洞的复述体。
 *
 * 替代做法见 `apps/server/src/agent/pi-runtime/pi-runtime.client.ts` 的 `queue()`：
 * 在 steer / followUp 这**一条**消息上加一行 kind 标签（"用户补充 · 插在本轮进行中"），
 * 告诉模型这条消息**是什么来头**（这是「先重新规划」的真实触发条件），而不是命令它「你该说什么」。
 * 常态 context 零增加，且行为确定性由消息结构保证，不靠模型记性。
 */

/** 静态段在前、动态段尾部追加（spec §4 动态上下文判据：稳定前缀不被易变内容推到后面）。 */
export function composeSystemPrompt(
	staticPart: string,
	dynamicBlocks: readonly string[],
	budget?: {
		totalChars: number;
		onDrop?: (kind: string) => void;
		onUnknownKind?: () => void;
	},
): string {
	const blocks = dynamicBlocks.map((b) => b.trim()).filter(Boolean);
	if (blocks.length === 0) return staticPart;
	let joined: string;
	if (budget) {
		// T3：预算截断（byte-stable——判定只依赖块内容；off/未传时走原路径逐字节不变）。
		const r = applyDynamicBudget(blocks, { totalChars: budget.totalChars });
		for (const [kind, n] of Object.entries(r.dropped)) {
			for (let i = 0; i < n; i++) budget.onDrop?.(kind);
		}
		for (const b of blocks) {
			if (classifyBlock(b) === "general") budget.onUnknownKind?.();
		}
		joined = r.blocks.join("\n\n");
	} else {
		joined = blocks.join("\n\n");
	}
	if (!staticPart) return joined;
	return `${staticPart}\n\n${joined}`;
}

export function isSameLlmIdentity(a: LlmIdentity, b: LlmIdentity): boolean {
	return a.provider === b.provider && a.model === b.model;
}

/** 会话目录里的归属/身份落盘记录（磁盘路径 fail-closed 的数据源，复核 Important #4）。 */
export interface SessionMeta {
	/** null = 匿名会话（未带 userId 创建）。 */
	userId: string | null;
	provider: string;
	model: string;
	/**
	 * 画布会话 id（Nest 的 `/sessions` body 字段）。
	 *
	 * ⚠️ 落盘它**不是**为了 resume 时回填（`entry.canvasSessionId` 取自 `opts`，见 `build()`），
	 * 而是因为 `meta.json` 是归属与身份在磁盘上的唯一 record（见 `create` 里的 fail-closed 校验）——
	 * 一个「写进去却读不出来」的字段是残缺的，将来拿它做兜底会成隐藏坑。
	 *
	 * 缺失时读作 `undefined`（旧会话目录没有这个键），**不得**因此让 resume 失败。
	 */
	canvasSessionId?: string;
	/**
	 * 建会话时生效的 prompt 版本指纹（P0-3 收尾 / L-2）。
	 *
	 * ⭐ 存在的理由：磁盘 resume 时**身份一致（provider+model）不代表提示词一致**。
	 * 规则改了但模型没换 ⇒ 旧会话被复用，历史上下文带着旧规则继续跑，
	 * 而外部**看不出来**（日志里也只有建会话那一条）。落盘后resume 侧能warn。
	 *
	 * 刻意 optional：旧会话目录没有这个字段，读时当「未知」而不是「不匹配」——
	 * 否则每次升级 pi-runtime 都会让全部存量会话变成不可resume。
	 */
	promptVersion?: string;
	promptHash?: string;
}

const SESSION_META_FILE = "meta.json";

async function readSessionMeta(cwd: string): Promise<SessionMeta | undefined> {
	try {
		const raw = await readFile(join(cwd, SESSION_META_FILE), "utf8");
		const parsed = JSON.parse(raw) as Partial<SessionMeta>;
		if (typeof parsed.provider !== "string" || typeof parsed.model !== "string") return undefined;
		return {
			userId: typeof parsed.userId === "string" ? parsed.userId : null,
			provider: parsed.provider,
			model: parsed.model,
			// 🔴 同写盘侧：读回时必须带上画布会话 id，否则恢复后 `entry.canvasSessionId`
			// 恒为 undefined ⇒ `toolContext.sessionId` 回落成 `key`（复合串）⇒ 画布工具全 404。
			// 存量 meta.json 没有这个 key 时回落 undefined（不报错）——
			// 那类会话本来就是「拿不到画布 id」的历史数据，不该因此 resume 失败。
			canvasSessionId: typeof parsed.canvasSessionId === "string" ? parsed.canvasSessionId : undefined,
			// ⚠️ 缺字段当「未知」而非「不匹配」：存量会话目录没有这两个key，
			// 若当成不匹配会让升级后全部会话不可 resume。
			promptVersion: typeof parsed.promptVersion === "string" ? parsed.promptVersion : undefined,
			promptHash: typeof parsed.promptHash === "string" ? parsed.promptHash : undefined,
		};
	} catch {
		return undefined; // 不存在 / 半截写入 / 权限问题：按「无记录」处理（调用方走不恢复路径）
	}
}

async function writeSessionMeta(cwd: string, meta: SessionMeta): Promise<void> {
	// 写盘失败不阻断建会话（历史照常落 JSONL）；代价仅是下次磁盘 resume 按「无记录」新建。
	// 这条 warn 是磁盘 resume 静默退化的唯一线索，不能吞。
	await writeFile(join(cwd, SESSION_META_FILE), JSON.stringify(meta), "utf8").catch((err: unknown) => {
		console.warn(
			`[pi-runtime] write session meta failed for ${cwd}: ${err instanceof Error ? err.message : String(err)}`,
		);
	});
}

/**
 * 从 tool_end.result 提取用于错误分类的短文本。上限 500 字，够正则判定且不撑大内存。
 *
 * 为什么限长：工具结果可以是整篇网页/大段 JSON，全量留在内存里只为跑几条正则不划算；
 * 而分类正则（429/5xx/timeout/abort…）只看开头特征，500 字足够。
 * **提取出的文本绝不进 label**（会变基数爆炸），只作 `resultText` 传入分类器。
 */
function extractResultText(result: unknown): string {
	try {
		const content = (result as { content?: unknown })?.content;
		if (typeof content === "string") return content.slice(0, 500);
		if (Array.isArray(content)) {
			return content
				.map((c) => (typeof (c as { text?: unknown })?.text === "string" ? (c as { text: string }).text : ""))
				.join(" ")
				.slice(0, 500);
		}
		return "";
	} catch {
		return "";
	}
}

	/**
	 * 从 `message_update` 里取助手文本增量（vendor 实测两种载荷形状都出现过）。
	 *
	 * ⚠️ 只用于**观测**，不参与任何 SSE 派生（那条链路在 Nest 侧 `pi-events.ts` 另有实现，
	 * 本函数不得反向依赖它，也不得改动事件载荷）。
	 */
	function extractAssistantDelta(evt: unknown): string {
		const e = evt as {
			event?: { type?: string; delta?: string };
			assistantMessageEvent?: { type?: string; delta?: string };
		};
		const ame = e?.event ?? e?.assistantMessageEvent;
		if (ame?.type === "text_delta" && typeof ame.delta === "string") return ame.delta;
		return "";
	}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
	const left = a ?? [];
	const right = b ?? [];
	return left.length === right.length && left.every((v, i) => v === right[i]);
}

function sameAttachments(a?: readonly SidebarAttachment[], b?: readonly SidebarAttachment[]): boolean {
	const left = a ?? [];
	const right = b ?? [];
	return (
		left.length === right.length &&
		left.every(
			(v, i) =>
				(v.url ?? "") === (right[i]?.url ?? "") &&
				(v.text ?? "") === (right[i]?.text ?? "") &&
				(v.mediaType ?? "") === (right[i]?.mediaType ?? ""),
		)
	);
}

/** RetentionState 的结构化相等（三个字段全是 string[]，逐项比）。 */
function sameRetention(a?: RetentionState, b?: RetentionState): boolean {
	return (
		sameStringArray(a?.pendingConfirmNodeIds, b?.pendingConfirmNodeIds) &&
		sameStringArray(a?.confirmedPreferences, b?.confirmedPreferences) &&
		sameStringArray(a?.keyToolConclusions, b?.keyToolConclusions)
	);
}

/** 判断 turnContext 是否真的变了（避免每轮无谓替换导致 systemPrompt 缓存抖动）。 */
export function isTurnContextEqual(a: TurnContext, b: TurnContext): boolean {
	return (
		sameStringArray(a.dynamicBlocks, b.dynamicBlocks) &&
		sameStringArray(a.mentionedKeys, b.mentionedKeys) &&
		sameStringArray(a.refOrder, b.refOrder) &&
		(a.focusNodeId ?? "") === (b.focusNodeId ?? "") &&
		sameAttachments(a.attachments, b.attachments) &&
		// ⚠️ retention 必须参与比较：漏掉它会让 setTurnContext 判定「没变」而整轮跳过，
		// 保留段永远是上一轮的值 —— 且系统提示词不抖动、指标全绿，看不出任何异常。
		// 这类「加字段忘了加进相等判定」是缓存优化的经典副作用，纯函数测试抓不到，
		// 由 compaction-retention-wiring.test.ts 的接线断言兜住。
		sameRetention(a.retention, b.retention) &&
		// ⚠️ promptInfo 必须参与比较：它不进 system prompt，
		// 漏掉 ⇒ turnContext 判定「没变」而整轮跳过 ⇒ 指标停在旧版本，
		// 而系统提示词不抖动、日志也只在建会话时有一条 ⇒ 外部完全看不出来。
		samePromptInfo(a.promptInfo, b.promptInfo)
	);
}

/** PromptInfo 的结构化相等（四个字段都可空，逐项比）。 */
function samePromptInfo(a?: PromptInfo, b?: PromptInfo): boolean {
	return (
		(a?.promptVersion ?? "") === (b?.promptVersion ?? "") &&
		(a?.promptHash ?? "") === (b?.promptHash ?? "") &&
		(a?.registryVersion ?? "") === (b?.registryVersion ?? "") &&
		(a?.registryHash ?? "") === (b?.registryHash ?? "")
	);
}

/** 思考默认档位：vendored pi harness 默认 off（模型不产出 thinking_delta，前端「思考」步骤恒空）。
 * 会话级默认 medium（P1 前端开关落地前的过渡值）；ops 可用 env PI_RUNTIME_THINKING_LEVEL=off 快速关闭（helm --set env.* 后 rollout restart）。 */
export const DEFAULT_THINKING_LEVEL = (process.env.PI_RUNTIME_THINKING_LEVEL ?? "medium") as ThinkingLevel;

const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** 会话级 thinking 档位：Nest 显式传入且合法时覆盖 env 默认。
 * 常驻会话下同键换档走 lane.setThinkingLevel（applyThinkingLevel，失败降级沿用旧档），
 * 只有 LLM 身份（provider+model）变更才重建会话（isSameLlmIdentity，spec §5.5）。 */
export function resolveThinkingLevel(level?: string): ThinkingLevel {
	if (level && THINKING_LEVELS.has(level)) return level as ThinkingLevel;
	return DEFAULT_THINKING_LEVEL;
}

export class SessionManager {
	private readonly sessions = new Map<string, SessionEntry>();
	/**
	 * P1-c（2026-12-26）：每会话的通报合并器（懒建）。
	 * key = threadKey（与 `notifyGenerationTerminal` 入参一致）。
	 */
	private readonly noticeCoalescers = new Map<string, NoticeCoalescer<GenerationTerminalNotice>>();
	/** 生成终态等待登记表（2026-10-18 上游对齐）：键 = 画布会话 id，值 = nodeId → 持有计数
	 *  （propose 终态等待 / run_* HTTP 阻塞可对同一节点叠加）。notify-generation 通报据此
	 *  裁决「抑制还是 followUp」——等待者自己会把终态交还模型，重复通报只会多啰嗦一轮。 */
	private readonly generationWaits = new Map<string, Map<string, number>>();
	/** 在途 create（按会话键）：并发同键共享同一次 build（防句柄泄漏，见 create 注释）。 */
	private readonly creating = new Map<string, Promise<CreateResult>>();
	private readonly context: Context = BACKGROUND_CONTEXT;
	private sweeper?: NodeJS.Timeout;
	/** 阻塞式确认类工具的等待注册表（index.ts 装配注入，abort 联动用）。 */
	private pendingRegistry?: PendingToolRegistry;

	/**
	 * run 后压缩（扫盘 + 摘要 LLM 调用）的整体等待上限；**仅用于测试注入**，
	 * 生产恒为 COMPACTION_MAX_WAIT_MS。见 maybeCompact 的 deadline 注释。
	 */
	compactionMaxWaitMs: number = COMPACTION_MAX_WAIT_MS;

	constructor(
		private readonly tools: AgentHarnessTool<LnkpiToolContext>[] = [],
		private readonly systemPromptDefault = process.env.PI_RUNTIME_SYSTEM_PROMPT ?? "",
		private readonly modelFactory: typeof assembleModel = assembleModel,
		private readonly harnessFactory: HarnessFactory = AgentHarness.create,
		private readonly hooks?: SessionHooks,
		private readonly skills?: SkillRegistry,
		private readonly config: RuntimeConfig = loadRuntimeConfig(process.env),
		/** P0-① 观测：compaction 成败计数（只在 compaction_end 且 completed/failed 时回调）。 */
		private readonly onCompaction?: (result: "ok" | "error") => void,
	/**
	 * 压缩「跳过理由」计数。刻意与 `onCompaction` 分开：后者由 harness 事件驱动
	 * （ok/error 是**结果**），本度量则是**未发生的理由**（disabled/no_window/
	 * below_threshold/lane_busy…）。二者混计会把真实失败率稀释掉。
	 */
	private readonly metrics?: Metrics,
	/**
	 * 审计 #6/#7：压缩完成后的摘要上报钩子（宿主把摘要落 Nest ContextSnapshot）。
	 * 刻意由构造器注入而非直接 fetch：SessionManager 不依赖传输层，测试可捕获。
	 */
	private readonly compactionAudit?: {
		onSnapshot: (payload: {
			threadId: string;
			sessionId: string;
			stage: string;
			planSummary: string;
			messageCount: number | null;
		}) => void;
	},
) {}

	/** threadKey（Nest 的 threadId || sessionId）→ 是否已有内存驻留会话。 */
	hasKey(threadKey: string): boolean {
		return this.sessions.has(toSessionKey(threadKey));
	}

	/**
	 * P2：events 端点的磁盘尝试重载（只读语义——绝不创建新会话、绝不删目录）。
	 *
	 * 背景：TTL 逐出只关内存句柄、磁盘保留，但重启窗内 `hasKey=false` 让对账
	 * probe（Nest `reconcileLatestAssistant`）恒 missing，误判轮次失败。
	 * 本方法在 404 之前给一次磁盘机会：
	 *
	 * - 内存在 ⇒ true（幂等快路径）；
	 * - 磁盘无 meta ⇒ false（伪 id / 已删会话：404 语义不变，**零副作用**）；
	 * - ⛔ 身份预检：`create` 的磁盘分支在 LLM 身份不一致时会**删目录 rebuilt**。
	 *   probe 订阅绝不能有删除副作用，且 BYOK 身份无法从 meta 复位
	 *   （apiKey 不落盘是红线）⇒ 预检不匹配直接 false（probe 退化为 P2 前行为，
	 *   零数据损失）；匹配（平台会话常态）才走 `create` 的磁盘 resume 分支，
	 *   Task 2 的 journal rebuild 保证 buffer/nextSeq 跨重启连续。
	 */
	async ensureLoaded(threadKey: string): Promise<boolean> {
		const key = toSessionKey(threadKey);
		if (this.sessions.has(key)) return true;
		try {
			const cwd = join(this.config.dataRoot, key);
			const meta = await readSessionMeta(cwd);
			if (!meta) return false;
			const { providerId, model } = this.modelFactory(undefined);
			if (
				!isSameLlmIdentity(
					{ provider: meta.provider, model: meta.model },
					{ provider: providerId, model: model.id },
				)
			) {
				return false;
			}
			await this.create(threadKey, {});
			return this.sessions.has(key);
		} catch {
			// 装配失败 / 目录竞态：fail-soft 降级为 404（对齐 journal 的诊断流定位，不阻断订阅面）。
			return false;
		}
	}

	/** 内存驻留会话键集合（TTL / LRU 豁免的唯一数据源）。 */
	activeKeys(): Set<string> {
		return new Set(this.sessions.keys());
	}

	count(): number {
		return this.sessions.size;
	}

	listSkills(): Array<{ name: string; description: string }> {
		return (this.skills?.entries ?? []).map((e) => ({ name: e.name, description: e.description }));
	}

	/**
	 * 幂等 upsert（spec §5.4）：
	 *   内存命中且身份一致 → resumed（不重置历史、不重设静态段）
	 *   内存命中但身份变更 → rebuilt（关闭并删目录后按新身份重建）
	 *   仅磁盘命中         → repo.open + harness.create（vendor 自动 restoreSession）→ resumed
	 *   都没有             → created
	 * userId 不一致一律 ConflictError（fail-closed，不返回任何会话内容）——内存与磁盘两条路径都校验。
	 */
	async create(threadKey: string, opts: CreateOptions = {}): Promise<CreateResult> {
		const key = toSessionKey(threadKey);
		// 复核 Important #3：并发同键去重。两个 create 同时 miss 会各自 openExisting/build，
		// 后写者覆盖前写者 → 前者的 harness/repo/env 永不 close（句柄泄漏 + 事件订阅悬空）。
		// 共享同一在途 Promise 后，第二个调用方拿到的就是同一次 build 的结果。
		const inflight = this.creating.get(key);
		if (inflight) {
			const shared = await inflight;
			// 归属竞争兜底：若共享结果的归属者不是本次调用方，fail-closed。
			// （返回体只含 provider/model/status，窗口内没有会话内容外泄；下一轮 create 亦会拦截。）
			const entry = this.sessions.get(key);
			if (entry?.userId && opts.userId !== undefined && entry.userId !== opts.userId) {
				throw new ConflictError(key);
			}
			return shared;
		}
		const task = this.doCreate(key, opts).finally(() => this.creating.delete(key));
		this.creating.set(key, task);
		return task;
	}

	private async doCreate(key: string, opts: CreateOptions): Promise<CreateResult> {
		const { models, model, providerId } = this.modelFactory(opts.llm);
		const identity: LlmIdentity = { provider: providerId, model: model.id };

		const existing = this.sessions.get(key);
		if (existing) {
			if (existing.userId && existing.userId !== opts.userId) throw new ConflictError(key);
			if (!isSameLlmIdentity(existing.identity, identity)) {
				// 复核 Minor #6：run 进行中不得抽走在跑的 harness（重建会话 = 换掉 harness 实例）。
				if (existing.prompting) throw new BusyError(key);
				// 压缩在途同样是 active operation：此时 destroy 会让 lane.compact 以 Closed 收场，
				// 且摘要写回的会话已被丢弃 —— 白跑一次 LLM 调用。
				if (existing.compacting) throw new BusyError(key, "compacting");
				await this.destroy(key);
				const created = await this.build(key, opts, models, model, identity);
				return { ...created, status: "rebuilt" };
			}
			// spec §5.5：身份一致时换档不重建会话，走 lane setter（失败降级为沿用旧档位）。
			const level = resolveThinkingLevel(opts.thinkingLevel);
			if (level !== existing.thinkingLevel) await this.applyThinkingLevel(existing, level);
			// 画布会话 id 每轮自愈：Nest 每轮都调 create，若本会话是在「旧 Nest 未传该字段」
			// 期间建的，这里补上即可消除残留错值（否则要等 TTL 回收才恢复）。
			if (opts.canvasSessionId) existing.canvasSessionId = opts.canvasSessionId;
			existing.lastActivityAt = Date.now();
			return { provider: existing.identity.provider, model: existing.identity.model, status: "resumed", resumedFrom: "memory" };
		}

		const cwd = opts.workingDir ?? join(this.config.dataRoot, key);
		const env = new NodeExecutionEnv({ cwd });
		const repo = new JsonlSessionRepo({ fileSystem: env, sessionsRoot: join(cwd, "sessions") });
		// 复核 Important #4：磁盘路径同样 fail-closed。内存回收（TTL）不删磁盘，meta.json 是
		// 归属与身份在磁盘上的唯一记录——threadKey 来自客户端可伪造，缺这层校验时，另一用户
		// 持同键可在会话被回收后恢复他人对话上下文。
		const meta = await readSessionMeta(cwd);
		if (meta) {
			if (meta.userId !== null && opts.userId !== undefined && meta.userId !== opts.userId) {
				throw new ConflictError(key);
			}
			if (!isSameLlmIdentity({ provider: meta.provider, model: meta.model }, identity)) {
				// 与内存路径同语义：身份变更 → 删目录重建（历史随旧身份一起作废）。
				await rm(join(this.config.dataRoot, key), { recursive: true, force: true }).catch(() => {});
				const built = await this.build(key, opts, models, model, identity);
				return { ...built, status: "rebuilt" };
			}
		}
		// 无 meta（部署前遗留目录 / meta 写盘失败）不恢复历史：fail-closed 于「未知归属」，
		// 代价是遗留目录里的旧会话历史不接续（旧链路本就每轮删除会话，遗留目录无接续价值）。
		const opened = meta ? await this.openExisting(repo, cwd) : undefined;
		if (opened && meta) {
			// P0-3 / L-2：规则版本与建会话时不一致 ⇒ 只 warn，**不阻断 resume**。
			// ⚠️ 阻断是错的取舍：会话历史已经在这条磁盘上，拒 resume 只会把用户
			// 刚接上的对话打断，且下次 create 依然会撞同一份历史 —— 问题不会消失，
			// 只是从「规则不一致」变成「对话莫名重开」。warn 才是可处置的信号。
			// 两侧都 undefined（存量会话 / 旧 Nest 不传）时静默，不刷无意义日志。
			// ⭐ 判断放在 `opened && meta` 之内：`opened` 有值时 `meta` 仍可能是
			// undefined（两者来自不同来源），在 if 外读 meta 会拿到「可能为 undefined」。
			if (
				meta.promptVersion !== undefined &&
				opts.promptInfo?.promptVersion !== undefined &&
				meta.promptVersion !== opts.promptInfo.promptVersion
			) {
				console.warn(
					`[pi-runtime] resumed session built with a different prompt version: ` +
						`session=${key} meta=${meta.promptVersion} current=${opts.promptInfo.promptVersion} ` +
						`(历史上下文带着旧规则继续跑；如需干净状态请让用户新建会话)`,
				);
			}
			const built = await this.build(key, opts, models, model, identity, { env, repo, session: opened });
			// P2：从 journal rebuild 重放 buffer 与 nextSeq —— lastEventId 游标跨重启连续，
			// Nest P0 对账 probe 在重启窗不再恒 missing（rootfix T5 验收）。
			await this.rebuildReplayFromJournal(key);
			return { ...built, status: "resumed", resumedFrom: "disk" };
		}
		const created = await this.build(key, opts, models, model, identity, { env, repo });
		return { ...created, status: "created" };
	}

	/**
	 * P2：磁盘 resume 后，用 events.jsonl rebuild `buffer`/`droppedFromSeq`/`nextSeq`。
	 *
	 * - journal 缺失（存量旧会话）⇒ fail-soft：buffer 空、nextSeq=0（对齐新建语义）；
	 * - 超过 BUFFER_LIMIT 时截取最近 500 条，`droppedFromSeq` = 保留段最早 seq
	 *   （与内存溢出路径 `dropped.seq + 1` 在连续 seq 下等值）。
	 */
	private async rebuildReplayFromJournal(key: string): Promise<void> {
		const entry = this.sessions.get(key);
		const dir = entry?.journal?.directory;
		if (!entry || !dir) return;
		const recs = await readJournal(dir).catch(() => [] as JournalRecord[]);
		entry.buffer = recs.slice(-BUFFER_LIMIT).map((r) => r.event);
		entry.droppedFromSeq =
			recs.length > BUFFER_LIMIT ? recs[recs.length - BUFFER_LIMIT].event.seq : 0;
		entry.nextSeq = recoverNextSeq(recs);
	}

	/** 磁盘上存在可恢复会话时返回它（repo.list 按 createdAt 降序，取最新一条）。 */
	private async openExisting(
		repo: JsonlSessionRepo,
		cwd: string,
	): Promise<Session<JsonlSessionMetadata> | undefined> {
		const list = await repo.list({ cwd }, this.context).catch(() => []);
		const newest = list[0];
		if (!newest) return undefined;
		// OOM 止血（2026-11-29）：上游 openV4 整文件读入 + 逐行 parse，超大 transcript
		// 会在 resume 时撑爆 V8 堆（生产实测 345MB / 单行 31MB）。两段式：
		//   ① 先跑 host 侧 preflight（零改 vendor）：流式删掉「已终态的巨型 preparation
		//      set 行」，语义等价（后续 delete 本会抵消），345MB 可降到几 MB；
		//   ② 压缩后仍超限才 413 拒绝，绝不把大文件喂给 repo.open。
		const limit = this.config.maxResumeBytes ?? DEFAULT_MAX_RESUME_BYTES;
		if (limit > 0 && newest.path) {
			const before = await stat(newest.path).catch(() => undefined);
			if (before && before.size > limit) {
				await preflightCompactTranscript(newest.path);
				const after = await stat(newest.path).catch(() => undefined);
				if (after && after.size > limit) {
					// P2 预防告警（2026-12-11）：复用既有 promptErrors counter 的 reason 维度，
					// 零新增 metric 类型 ⇒ Prometheus pi_runtime_llm_prompt_errors_total
					// {reason="session_too_large"} 可直接配告警，早于用户报"正在准备…永转"发现。
					this.metrics?.observePromptError("session_too_large");
					throw new SessionTooLargeError(newest.path, after.size, limit);
				}
			}
		}
		return repo.open(newest, this.context);
	}

	/** 建 harness（新建或恢复）并登记 entry；静态段在此定型。 */
	private async build(
		key: string,
		opts: CreateOptions,
		models: ReturnType<typeof assembleModel>["models"],
		model: ReturnType<typeof assembleModel>["model"],
		identity: LlmIdentity,
		existingFs?: {
			env: NodeExecutionEnv;
			repo: JsonlSessionRepo;
			// 必须带 JsonlSessionMetadata 泛型：否则 session.metadata 退化为基类
			// SessionMetadata（缺 path/modifiedAt），fork 拿不到合规的 source 元数据。
			session?: Session<JsonlSessionMetadata>;
		},
	): Promise<{ provider: string; model: string }> {
		const cwd = opts.workingDir ?? join(this.config.dataRoot, key);
		await mkdir(cwd, { recursive: true });
		const env = existingFs?.env ?? new NodeExecutionEnv({ cwd });
		const repo = existingFs?.repo ?? new JsonlSessionRepo({ fileSystem: env, sessionsRoot: join(cwd, "sessions") });
		const session = existingFs?.session ?? (await repo.create({ cwd }, this.context));

		// M1-2（契约 1/2 + U-11）：用户技能集两层持久化。create 带 resources.skills ⇒ 采信 +
		// 落 sidecar；resume/重建不带 ⇒ 读 sidecar 恢复（重启后 Nest 不会重发 create payload，
		// 磁盘是唯一恢复源）。fork 子会话无 sidecar → 内置集（子会话不消费用户技能，C4 白名单同理）。
		let userSkills: IncomingSkill[];
		if (opts.resources) {
			userSkills = opts.resources.skills ?? [];
			await writeUserSkills(cwd, userSkills);
		} else {
			userSkills = await readUserSkills(cwd);
		}

		const thinkingLevel = resolveThinkingLevel(opts.thinkingLevel);
		const entry: SessionEntry = {
			id: key,
			harness: undefined as never,
			env,
			repo,
			listeners: new Set(),
			buffer: [],
			unsubscribes: [],
			prompting: false,
			queued: new Set(),
			nextSeq: 0,
			droppedFromSeq: 0,
			activityStep: 0,
			turnBudget: createTurnBudgetState(),
			argShapeBreaker: new ArgShapeBreaker(),
			argShapeSignatures: new Map(),
			turnBudgetLimit: opts.turnBudgetLimit,
			// ⚠️ base 必须回落到构造时的 systemPromptDefault：`POST /sessions` 的 systemPrompt 是可选
			// 字段（app.ts:113），传空串 / 不传时这里**不能**退化成「没有 base prompt」——
			// 否则默认系统提示被整段顶替掉（生产上表现为 agent 没有任何基础人设，只剩裸动态段）。
			// M0（§7.3-4）：staticPrompt 只承载 base 规则段；skills index 与 <tool_guidelines>
			// 在 composeEntryAndObserve 每轮装配（index 随 harness.getResources() 求值）。
			staticPrompt: opts.systemPrompt || this.systemPromptDefault,
			basePrompt: opts.systemPrompt ?? "",
			identity,
			userId: opts.userId,
			canvasSessionId: opts.canvasSessionId,
			// C4（评审 C1）：内存状态 store 作用域键。子会话**强制**用自身 pi 键——
			// 若沿用 canvasSessionId（主会话常态），子 run 的 todo_write 会经
			// toolContext.sessionId 直接覆写主会话的 C1 清单，fork 隔离被击穿。
			// canvasSessionId 本身保留：画布读工具（get_canvas_summary 等）仍靠它查 Nest。
			storeScopeKey: opts.subagentTools ? key : (opts.canvasSessionId ?? key),
			// M1-2：本会话用户技能集（见上方解析逻辑；注入点在 harnessFactory resources）。
			userSkills,
		queuedEnqueueAt: new Map(),
		queuedTriggerById: new Map(),
		staleDropped: [],
			turn: normalizeTurnContext({
				attachments: opts.attachments,
				mentionedKeys: opts.mentionedKeys,
				refOrder: opts.refOrder,
				focusNodeId: opts.focusNodeId,
			}),
			thinkingLevel,
			// 压缩阈值基准。优先级刻意是「配置覆盖 → 模型声明值」：agnes provider 把
			// contextWindow 声明为 1_000_000，直接用它算出的阈值 983,616 永不触及，
			// 触发链路接好了也一次都不会压缩（2026-09-30 诊断 F-01 · Review Focus #1）。
			contextWindow: this.config.compactionContextWindow ?? model.contextWindow,
			// fork 复用需要：底层 Session / 元数据 / 模型对象（来源身份沿用，不重算）
			session,
			sessionMeta: session.metadata,
			models,
			model,
			lastActivityAt: Date.now(),
			lastProgressAt: Date.now(),
		};
		// P2：打开事件 journal（新建与磁盘 resume 共用；文件随会话目录生命周期）。
		// open 失败不阻断建会话（对齐 :879 写盘失败不阻断的取舍）——代价仅是重启窗重放缺失。
		// 有界化（spec 2026-11-29 §2）：maxBytes 超限在 flush 点轮转；config 字面量缺省
		// 时取 DEFAULT_JOURNAL_MAX_BYTES，保证生产语义一致（0 = 关闭）。
		entry.journal = await EventJournal.open(cwd, {
			maxBytes: this.config.journalMaxBytes ?? DEFAULT_JOURNAL_MAX_BYTES,
		}).catch((err) => {
			console.warn(`[pi-runtime] events journal open failed for ${key}: ${(err as Error).message}`);
			return undefined;
		});
		// 归属/身份落盘（磁盘 resume 的 fail-closed 数据源，复核 Important #4）。
		await writeSessionMeta(cwd, {
			userId: opts.userId ?? null,
			provider: identity.provider,
			model: identity.model,
			// 🔴 必须落盘画布会话 id：`toolContext.sessionId = entry.canvasSessionId ?? key`
			// （:898）。丢了它就会回落到 `key`，而 key 的真实形态是
			// `<画布id>_<pi键>-<hash>-<random>` ⇒ **整个复合串被当 sessionId 传给 Nest**
			// ⇒ `prisma.session.findUnique({id})` 查不到 ⇒ 全���画布工具 404「会话不存在」。
			// 生产取证（2026-10-05，pod 内 /data/sessions）：200 个 meta.json **全无**此字段。
			canvasSessionId: opts.canvasSessionId,
			// P0-3 / L-2：落盘建会话时的 prompt 指纹，供下次磁盘 resume 比对。
			promptVersion: opts.promptInfo?.promptVersion,
			promptHash: opts.promptInfo?.promptHash,
		});

		// C4：子会话 ensemble 按白名单过滤（tiering 强制 off——白名单全量激活，无 tool_search），
		// 不走缓存（主会话 ensemble 与子会话 ensemble 是两个不同集合）。
		const subagentProfile: SubagentProfile = opts.subagentProfile ?? "explore";
		const toolEnsemble = opts.subagentTools
			? buildToolEnsemble(
					this.tools.filter((t) => isSubagentTool(t.name, subagentProfile)) as LnkpiTool[],
					false,
					undefined,
				)
			: this.getToolEnsemble();
		if (opts.subagentTools) entry.subagentToolNames = toolEnsemble.registered.map((t) => t.name);
		// ⚠️ `open` 是 vendor 在 attach 时从盘上还原出来的**未完成 operation** 列表
		// （`createAgentHarness` → `restoreSession`）。2026-10-07 之前这里只解构了
		// `harness`，`open` 被整个丢弃 —— 那正是「lane 被孤儿 operation 永久占死」的
		// 根因，详见 settleOrphanOperations 的注释。
		const { harness, open } = await this.harnessFactory<LnkpiToolContext>(
			{
				session,
				models,
				model,
				// 审计 P0-④ 官方模式（vendor coding-agent docs/extensions.md Dynamic Tool Loading）：
				// 全部工具注册进 config.tools（延迟工具「存在但未激活」），activeToolNames 初始
				// = 常驻集 + tool_search。vendor generation.ts 只下发 active 的 schema（省上下文
				// 不变）；tiering off → registered=全量、activeToolNames=全量（逐字节现状）。
				tools: toolEnsemble.registered,
				activeToolNames: toolEnsemble.activeToolNames,
				// M0 W1（规格 §7.3 / U-7/U-11）：resources 唯一注入点 —— build() 收敛
				// created/rebuilt/resume/fork 四条路径；resources 是 harness 内存 config
				// **不落盘**（探针 RESUME_RESOURCES_PERSISTED=false），故每次 create 必须
				// 显式重注入，禁止依赖 setResources 做持久化。禁自建 index/正文通道（§4.8）。
				// M1-2（契约 2）：合并语义 = 内置 ∪ 用户传入（后者覆盖同名内置，用户显式安装优先）。
				resources: { skills: mergeSkillResources(this.builtinSkillList(), userSkills) },
				// 函数形态（spec §5.3/§5.4）：harness 在每次 LLM 调用前求值，读到的是最新 turn。
				// ⚠️ `sessionId` 语义 = **画布会话 id**（Nest 用它查库），不是 pi 会话键 `key`。
				// 取值优先级：本轮/建会话时传入的 canvasSessionId → 会话内已存值 → 回落 pi 会话键
				// （旧 Nest 不传该字段时语义退化为 #70 行为，不产生新失败形态）。
						toolContext: () => ({
							sessionId: entry.canvasSessionId ?? key,
							// C4（评审 C1）：内存状态 store 作用域键——todo/plan store 用它做键，
							// 子会话指向自身（隔离）；其余工具继续用 sessionId（画布 id 语义不变）。
							storeScopeKey: entry.storeScopeKey,
							// C4：spawn_subagent 定位来源会话做 fork（画布 id 与 pi 键分离，见 types.ts）
							piSessionKey: key,
					// 终审 I-3：只有真canvasSessionId 才给可信字段；回落 pi 键时留undefined，
					// 让记忆写入方选择「不挂画布」而不是挂一个不存在的 Session。
					trustedCanvasSessionId: entry.canvasSessionId,
					userId: entry.userId,
					...entry.turn,
				}),
				systemPrompt: () => this.composeEntryAndObserve(entry),
				thinkingLevel,
				// 终审 C1（spec 2026-10-16-canvas-write-tool-chain-design.md §4.1 P1a）：run 级串行是
				// canvas-id-binding 捕获/重写的时序前置——harness 运行时栈不消费 per-tool executionMode
				// （该字段仅低层 agent-loop 读取，源码实证 pi-agent-core harness/runtime/harness.js:46
				// 默认 "parallel"、harness/agent-harness.d.ts:632 才有 run 级 toolExecution），per-tool
				// 声明是死配置。代价 = 本 run 全部工具批次（含读工具）串行；正确性 ≫ 吞吐（规格风险表已接受）。
				// 注意：此设置不受 canvas id binding kill switch 影响——串行恒开。
				toolExecution: "sequential",
				// steering / followUp 队列模式（2026-10-02）：此前这两个值只在 configmap 里
				// 写过、没人读（死配置），harness 实际吃的是 vendor 默认 "all"。
				steeringMode: this.config.steeringMode,
				followUpMode: this.config.followUpMode,
				compaction: effectiveCompactionSettings(
					this.config.compaction,
					this.config.compactionContextWindow ?? model.contextWindow,
				),
			},
			this.context,
		);
		entry.harness = harness;

		// C1（spec 2026-10-09-task-tool-design.md §3.4）：create/resume/rebuild 三态收敛点播种
		// todo 快照——从 transcript 扫最后一个 todo_write 的 details（oldestFirst 保证数组尾=最新）。
		// 键 = toolContext.sessionId 同式（canvasSessionId ?? key）；注意 canvasSessionId 后续每轮
		// 自愈（doCreate :770）时 store 键不会迁移——同画布会话内恒定，属可接受边界（台账 Ruling）。
		// ⭐ 只在 existingFs.session（磁盘 resume / fork）时扫：新建路径（doCreate :820）也传
		// existingFs={env,repo} 但无 session、transcript 必空，扫描是纯 no-op；而压缩测试用
		// 门控 stub lane（findEntries await 外部 gate），无条件调用会把 create 挂死并破坏
		// findEntries 查询形状断言（实测 2026-10-09，17 cancelled）。
		// fail-soft：lane/扫描失败只 warn，绝不阻断会话建立。
		if (existingFs?.session) {
			try {
				// C4（评审 C1）：播种键 = storeScopeKey（子会话=自身键，fork 快照落自己作用域，
				// 与 fork 语义一致——子代理看到 fork 时点的主会话清单，但写不进主会话）。
				const todoKey = entry.storeScopeKey ?? (entry.canvasSessionId ?? key);
				const lane = await harness.lane(MAIN_LANE, this.context);
				const entries = (await lane.findEntries({ order: "oldestFirst" }, this.context)) as readonly unknown[];
				// B-2 双轨观察期（plan 2026-11-16-b2-task-contract-custom-entry-plan.md §5）：
				// 一等源（custom entry）与 fallback（toolResult details）不一致时打点不告警，人工裁决。
				seedTodoState(
					todoKey,
					pickLatestSnapshot(Array.isArray(entries) ? entries : [], {
						onMismatch: () => this.metrics?.observeTaskEntryMismatch?.("todo"),
					}),
				);
				// C3（spec §3.5）：plan 状态播种——SSOT = transcript 末条 propose_plan details。
				// 无 propose_plan 记录（老会话）不播种，保持默认 idle。
				// kill switch 同门控（终审 Critical #1）：off 时恢复旧行为，存量 planPending
				// 会话不得播种——propose_plan 已注销，播种=永久拦写无解锁出口。
				// C4（评审 I1）：子会话**跳过 plan 播种**——plan 状态键与主会话共享
				// （storeScopeKey 之外的闸门状态域），fork 快照回灌会回退主会话刚做的
				// 确认/拒绝决策；且子代理无 propose_plan（白名单排除），闸门对子无意义。
				if (!opts.subagentTools && planGateEnabled()) {
					const planDecision = pickLatestPlanDecision(
						Array.isArray(entries) ? entries : [],
						{ onMismatch: () => this.metrics?.observeTaskEntryMismatch?.("plan") },
					);
					if (planDecision) seedPlanState(todoKey, planDecision);
					// B-1 修复（#906 重启泄漏）：resume 声明集治愈——盘上 lane config 残留收缩态
					// 且 narrowedRemoved 内存态已失（重启）⇒ 无条件收敛到 base∪activated（激活从
					// transcript 累计恢复）；pending 态由 before_run 依据播种重差分并正确记账 removed。
					// 块内最后一步（fail-soft，wiring 内部已兜）；子会话不进本分支（外层守卫）。
					await healToolsetOnResume(
						harness,
						this.context,
						todoKey,
						this.getToolEnsemble().activeToolNames,
						pickActivatedBySearch(Array.isArray(entries) ? entries : []),
						this.metrics,
					);
				}
			} catch (err) {
				console.warn("[todo-resume] transcript seeding failed (fail-soft):", err);
			}
		}

		// T4 压缩图片占位（spec §3.3 / B1 取证 Ruling）：before_compaction hook 只能整体替代
		// 压缩结果、宿主又没有 compaction 触发路径，因此在此对 preparation 的消息**副本**做
		// 图片侧注（annotateImagesForSummary）后调 vendor 导出的 compact() 自产摘要并整体返回。
		// fail-soft：无图消息零变换 → 返回 undefined 走 vendor 原生路径；compact 失败同样让路。
		// 已知代价（B1 Ruling）：fromHook 路径 vendor 不记 summary usage 行（观测缺口）。
		{
			const compactionContext = this.context;
			harness.hooks?.on?.("before_compaction", async (event) => {
				try {
					const prep = event.preparation as unknown as Record<string, unknown>;
					const annotated: Record<string, unknown> = { ...prep };
					let changed = false;
					for (const field of ["messagesToSummarize", "turnPrefixMessages"] as const) {
						const list = prep[field];
						if (!Array.isArray(list)) continue;
						const next = annotateImagesForSummary(list as never);
						if (next) {
							annotated[field] = next;
							changed = true;
						}
					}
					if (!changed) return undefined; // 纯文本会话：逐字节原生路径
					// ⚠️ 这里**不能**用 `event.customInstructions`：宿主从不注册 vendor 侧的
					// 填充路径，它恒为 undefined ⇒ 有图会话（走本 hook 自产摘要）会拿不到保留段。
					// 与 sweeper 路径同源生成（静态清单 + 动态状态），两条压缩路径才一致。
					// kill switch 语义同样对齐：显式 false 才回退到`undefined`。
					const customInstructions =
						this.config.compactionRetention === false
							? undefined
							: `${COMPACTION_RETENTION_INSTRUCTIONS}\n\n${buildRetentionInstructions({
							...entry.turn.retention,
							confirmedPreferences: mergeConfirmedPreferences(
								entry.turn.retention?.confirmedPreferences,
								this.pendingRegistry?.getConfirmedPreferences(entry.canvasSessionId ?? entry.id),
							),
						})}`;
					const result = await compact(
						annotated as never,
						entry.models,
						entry.model,
						customInstructions,
						entry.thinkingLevel,
						undefined,
						undefined,
						compactionContext,
					);
					return result.ok ? { compaction: result.value } : undefined;
				} catch (err) {
					console.warn("[pi-runtime] before_compaction image annotation failed (fail-soft):", err);
					return undefined;
				}
			});
		}

		this.hooks?.onSessionCreated?.(key, harness);

		this.attachEvents(entry, harness);

		this.sessions.set(key, entry);
		// ⚠️ 顺序不变量：必须在 attachEvents + sessions.set **之后**。结算会经 lane 发出
		// message_start/message_end（recovery 标记），要能被归一后 dispatch 到订阅者与缓冲；
		// 且必须 await —— create 返回时 lane 必须是空闲的，否则紧随其后的 prompt 又会撞
		// LaneBusy（这正是事故形态）。结算全程只读本地 jsonl、不调上游，耗时为毫秒级。
		await this.settleOrphanOperations(entry, open);
		return { provider: identity.provider, model: identity.model };
	}

	/**
	 * 结算「上一个进程死时未完成」的 operation（2026-10-07 生产事故 P0-1）。
	 *
	 * 事故链：`AgentHarness.create()` 在 attach 时会把盘上还原出来的未完成 operation
	 * 逐个列进返回值 `open`，但本文件此前只解构了 `harness` ⇒ `open` 被丢弃 ⇒ 那些
	 * operation 既没人推进、也没人结算，`lane.state.currentOperationId` 永久非空 ⇒
	 * 此后每个 prompt 都被 vendor 以 `LaneBusy: Lane "main" already has an active
	 * operation` 拒掉（run 压根没起 ⇒ 零事件 ⇒ 前端永远停在「生成回复中」）。
	 * **重启不治**：harness 从盘上还原 lane 状态，锁原样回来（生产实测：换 pod 后
	 * 30 秒同一会话继续 LaneBusy）。
	 *
	 * 这里对每个 open operation 走一次 `requestAbort` + `lane.drive`（见 `settleOneOrphan`）：
	 * 先取消标记、drive 走 `reconcileOperation → recoverCancelledAssistantEffect` 取消收尾路径，
	 * 绝不调上游、**绝不 resume 上次被中断的 run**，毫秒级释放 lane。
	 *
	 * 两条不变量：
	 *   - 只在 `build()`（created / rebuilt / 磁盘 resume）里调用。内存快路径的
	 *     `doCreate` 提前 return、不经过这里 —— 那条路上的 open operation 是**本进程
	 *     正在跑的**合法在途 operation，绝不能结算。
	 *   - fail-soft：结算失败只 warn，不阻断 create。create 还承担归属校验与事件
	 *     订阅，抛错会把「一个孤儿 operation」放大成「整个会话建不起来」。
	 */
	/**
	 * 结算「上一个进程死时未完成」的 operation（2026-10-07 P0-1），**取消收尾**语义。
	 *
	 * 关键修正（2026-10-12 生产事故 cmv3zzid）：先前这里直接 `lane.drive`，对 run-kind 孤儿
	 * 会命中「续推」分支 = **真实 resume 上游 LLM**（上游 612s 才返回 ⇒ create 被同步阻塞、
	 * Nest 10s 超时 abort ⇒ 前端 11s 报「上游响应超时」，重试必现）。
	 *
	 * 正确语义与 P0-2 `forceSettleLaneOperation` 完全一致：先 `requestAbort` 标记
	 * cancel_requested，再 `drive` 走 `reconcileOperation → recoverCancelledAssistantEffect`
	 * 取消收尾路径，**绝不 resume 上游**。孤儿永远是「收尾」不是「重生」。
	 *
	 * 不变量（同 1137-1140）：create 返回时 lane 必须空闲；结算全程本地、毫秒级。仍包 8s
	 * 兜底（见 `settleOneOrphan`）防 vendor 行为漂移再次拖死 create。fail-soft：任一孤儿结算
	 * 失败/超时只 warn，不阻断 create（否则会把「一个孤儿」放大成「整个会话建不起来」）。
	 */
	private async settleOrphanOperations(entry: SessionEntry, open: OpenOperation[] | undefined): Promise<void> {
		// `open` 允许为 undefined：测试注入的 fake harnessFactory 普遍只返回 `{ harness }`。
		if (!open || open.length === 0) return;
		for (const op of open) {
			try {
				await this.settleOneOrphan(entry, op);
			} catch (err) {
				console.warn(
					`[pi-runtime] settle orphan operation timed out/threw (fail-soft): session=${entry.id} ` +
						`lane=${op.lane} operation=${op.operationId}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}
	}

	/** 单个孤儿 operation 的结算：requestAbort 收尾 + drive，整体包 8s 硬超时 fail-soft。 */
	private async settleOneOrphan(entry: SessionEntry, op: OpenOperation): Promise<void> {
		const lane = await entry.harness.lane(op.lane, this.context);
		// P1：在 scoped telemetry sink 上跑取消收尾，drive 后读 abort_reconcile checkpoint 计数——
		// 这是「取消收尾路径真走了」的结构证据（vendor 遥测不计时，墙钟 8s 兜底保留作耗时上限）。
		const scopedTelemetry = new InMemoryTelemetryContext();
		const settleContext = withTelemetryContext(scopedTelemetry, this.context);
		const result = await this.withSettleTimeout(
			(async () => {
				// 孤儿 = 收尾而非重生：先取消标记，drive 才走 reconcile 取消路径（不 resume 上游）
				await lane.requestAbort(op.operationId, settleContext);
				return lane.drive({ operationId: op.operationId }, settleContext);
			})(),
			`session=${entry.id} operation=${op.operationId}`,
		);
		if (!result.ok) {
			console.warn(
				`[pi-runtime] settle orphan operation rejected: session=${entry.id} lane=${op.lane} ` +
					`operation=${op.operationId} kind=${op.kind} error=${String(result.error)}`,
			);
			return;
		}
		// P1：读 vendor 结构信号——取消收尾路径是否真走（正常必 ≥1；0 = vendor 漂移强告警）。
		const abortReconcile = countAbortReconcileSpans(scopedTelemetry.getSpans());
		this.metrics?.observeOrphanSettle(abortReconcile > 0);
		if (abortReconcile === 0) {
			console.warn(
				`[pi-runtime] orphan settle took NO abort_reconcile path (vendor drift?): session=${entry.id} ` +
					`lane=${op.lane} operation=${op.operationId} kind=${op.kind} outcome=${result.value.kind}`,
			);
		}
		// warn 而非 info：这是「上一轮被中断」的信号，正常情况下不该出现，出现即需排查。
		console.warn(
			`[pi-runtime] settled orphan operation left by a previous process: session=${entry.id} ` +
				`lane=${op.lane} operation=${op.operationId} kind=${op.kind} ` +
				`startedAt=${new Date(op.startedAt).toISOString()} outcome=${result.value.kind}`,
		);
	}

	/**
	 * 孤儿结算兜底（纵深防御，2026-10-12 事故）：单个 operation 的 requestAbort+drive 整体包
	 * 8s 硬超时。正常情况下 drive 走取消收尾路径、毫秒级返回；一旦 vendor 行为漂移再次 resume
	 * 上游，超时会 fail-soft 放行 create（底层 promise 仍在跑但不再阻塞会话建立），避免重演
	 * cmv3zzid 的「会话被锁死 ~10min」形态。
	 */
	private withSettleTimeout<T>(p: Promise<T>, label: string): Promise<T> {
		const ms = 8_000;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error(`settle orphan timed out after ${ms}ms: ${label}`)),
				ms,
			);
		});
		return Promise.race([p, timeout]).finally(() => {
			if (timer) clearTimeout(timer);
		});
	}

	/** 事件归一订阅：EVENT_MAP 全量透传；compaction_end 顺带计数（同一监听内，避免重复订阅）。
	 *  tool_start 额外发一条 `activity`（决策 8），同样在同一监听内，保证与 tool_execution_start 同帧。 */
	private attachEvents(entry: SessionEntry, harness: AgentHarness<LnkpiToolContext>): void {
		const metrics = this.metrics;
		for (const [harnessType, sseType] of EVENT_MAP) {
			entry.unsubscribes.push(
				harness.events.on(
					harnessType as never,
					(evt: {
						lane?: string;
						status?: string;
						runId?: string;
						error?: { code?: string; message?: string };
						message?: { role?: string; stopReason?: string; errorMessage?: string };
} & ToolLikeEvent) => {
					// 运行期无进展看护：任何 harness 事件都是「被驱动侧还在动」的证据，
					// 逐事件刷新进度戳（2026-10-07）。
					entry.lastProgressAt = Date.now();
					if (harnessType === "compaction_end") {
						this.observeCompactionOutcome(evt.status);
						// 审计 #6/#7：压缩成功后异步审计摘要（缺段计 metrics + 摘要上报）。
						// fire-and-forget：审计失败不影响事件分发与会话主链路。
						if (evt.status === "completed") void this.auditCompactionSummary(entry);
					}
				if (harnessType === "run_start") {
					// C2 turnBudget：开新计数窗口（重置 count/warned/settled，spec §3.1）。
					turnBudgetRunStart(entry.turnBudget, evt.runId ?? "");
					// P2：arg-shape 硬停闸按 run 重置（独立于 turnBudget）。
					entry.argShapeStopped = false;
					// 回合身份：本 run 内所有事件都戳这个 id（下游据此做「一次 run 一条账」）。
					entry.currentRunId = evt.runId;
				}
				if (harnessType === "run_end") {
					// P0.5：vendor 把 LLM 上游失败物化成正常结算的 run（见
					// observeLlmRunOutcome 注释）——这是 lane.prompt 结算层看不到的失败形态。
					this.observeLlmRunOutcome(entry, evt);
					// C2 turnBudget：关计数窗口（下一 run 的 run_start 会重置，此处保底）。
					turnBudgetRunEnd(entry.turnBudget);
					// P2：run 结束清同参失败计数 + 签名缓存（跨 run 不串）。
					entry.argShapeBreaker.reset(entry.currentRunId ?? "");
					entry.argShapeSignatures.clear();
					// run 已结束 ⇒ 之后到达的事件（如收尾后的 compaction）不该再挂这个身份，
					// 否则下游会把它们并进刚结束的那一轮账里。
					entry.currentRunId = undefined;
				}
					if (harnessType === "tool_start") {
						this.dispatchActivity(entry, evt);
						// spec §3.2：工具计数/耗时在**事件层**统一结算，39 个工具零改动全覆盖
						// （各工具内部自埋会与这里双计，故已全部删除）。
					if (metrics && evt.toolCallId) {
						metrics.toolMetrics().observeStart({ toolCallId: evt.toolCallId });
					}
					// P2：缓存 args 结构签名（只键名+嵌套层级，不含值）——tool_end 消费。
					if (evt.toolCallId) {
						entry.argShapeSignatures.set(evt.toolCallId, argsSignature(evt.args));
					}
					// 图形化表达观测（D1）：工具名 + 参数名 + 校验过的 view。
					// 参数**值**不进 —— 只传名字（见 `tool-args.ts` 的安全判据）。
					graphTurnObserver.feed({
						kind: "tool",
						toolName: evt.toolName ?? "unknown",
						paramNames: extractParamNames(evt.args),
						...(extractViewName(evt.args) !== undefined
							? { view: extractViewName(evt.args) }
							: {}),
					});
					}
					if (harnessType === "message_update") {
						// 模型自述文本（含「让我先搜索…」这类绕路自白）——
						// 与用户问句分来源统计，见 `turn-observer.ts` 文件头。
						const delta = extractAssistantDelta(evt);
						if (delta) graphTurnObserver.feed({ kind: "text", text: delta });
					}
					if (harnessType === "turn_end") {
						graphTurnObserver.feed({ kind: "turn_end" });
					}
					if (harnessType === "tool_end" && metrics && evt.toolCallId) {
						metrics.toolMetrics().observeEnd({
						toolName: evt.toolName ?? "unknown",
						toolCallId: evt.toolCallId,
						isError: evt.isError === true,
						terminate: evt.terminate === true,
						resultText: extractResultText(evt.result),
						channel: entry.identity.provider,
						model: entry.identity.model,
					});
					}
					// P2：同参校验失败熔断（独立于 metrics 开关——止损不是观测特性）。
					// 校验失败只发 tool_end（不触发 before/after_tool hook），故信号在此取。
					if (harnessType === "tool_end" && evt.toolCallId) {
						const sig = entry.argShapeSignatures.get(evt.toolCallId) ?? "";
						entry.argShapeSignatures.delete(evt.toolCallId);
						const resultText = extractResultText(evt.result);
						const errSig = errorSignature(resultText);
						if (errSig && evt.isError === true && sig) {
							const tool = evt.toolName ?? "unknown";
							const combined = `${errSig}|${sig}`;
							entry.argShapeBreaker.note(tool, combined, evt.runId ?? "");
							const level = entry.argShapeBreaker.level(tool, combined, evt.runId ?? "");
							if (level === "soft") {
								// 独立文案（含正确示例），不复用 turn-budget 的"轮次预算将尽"提示。
								void this.argShapeSteer(entry);
							} else if (level === "hard" && !entry.argShapeStopped) {
								// 独立中止：reason=arg_shape_failed，不碰 turnBudget.settled/指标。
								this.argShapeHardStop(entry, tool);
							}
						}
					}
					if (harnessType === "turn_start") {
					entry.activityStep = 0;
					// C2 turnBudget：计数 + 软着陆/硬停判定（warn/exceed 副作用全 fail-soft）。
					this.turnBudgetTick(entry, evt.runId);
				}
					this.dispatch(entry, {
						type: sseType,
						lane: evt.lane,
						ts: Date.now(),
						// 事件自带身份优先；`run_end` 必须显式带上（它在上面的分支里
						// 已经把 entry.currentRunId 清了，不带就丢身份）。
						runId: evt.runId,
						// ⑦：图只进模型上下文，SSE/缓冲副本剥离（无图时原引用返回）
						// P3-b：run 终态带上触发来源（Nest 折叠 turn_usage 时透出，做 token 归因）。
					data:
						sseType === "agent_end" && entry.turnTrigger
							? { ...(evt as unknown as Record<string, unknown>), trigger: entry.turnTrigger }
							: TOOL_RESULT_EVENT_TYPES.has(harnessType)
								? stripImageBlocks(evt)
								: evt,
					});
				}),
			);
		}
		// 审计 P0-③：usage 事件只进 metrics，**不进** EVENT_MAP / SSE —— Nest 侧
		// PiRuntimeEvent 是封闭联合，未知类型有被静默丢弃或误解析的风险；tokens/cost
		// 的 UI 呈现走 Nest 既有的 message_end.usage 路径，不靠这条。
		// 队列积压追踪（2026-10-02 steering/followUp 接入）：`queue_update` 的 `queues` 是 vendor
		// 的**全量** inbox 快照（`enqueue` 用含新条目的 `state.inbox` 求 readLaneQueues，lane.ts:1499），
		// 故直接整体重建 entry.queued，不增量增删。
		// 刻意**不**派发进 SSE：队列是内部状态，暴露给前端只会让客户端再去画一层「待发队列」。
		entry.unsubscribes.push(
			harness.events.on("queue_update" as never, (evt: { queues?: Array<{ kind?: string }> }) => {
				const kinds = new Set<QueuedKind>();
				for (const item of evt.queues ?? []) {
					if (item.kind === "steer" || item.kind === "followUp" || item.kind === "nextRun") {
						kinds.add(item.kind);
					}
				}
				entry.queued = kinds;
			}),
		);

		if (metrics) {
			entry.unsubscribes.push(
				harness.events.on("usage" as never, (evt: { row?: { usage?: Parameters<Metrics["observeUsage"]>[0] } }) => {
					if (evt.row?.usage) metrics.observeUsage(evt.row.usage);
				}),
			);

			// retry_scheduled 不进 EVENT_MAP（Nest 侧 PiRuntimeEvent 是封闭联合，未知类型可能被静默丢弃），
			// 但 L1-B 复用既有 `recovery` 通道下发可见状态：以 `reason` 区分「上游重试」与
			// 「结构性恢复」，指标侧 `stage="unknown"` 的诚实口径保持不变。
			//
			// ⚠️ `stage` 只能是 `"unknown"`，**不是** `"main_turn"`。vendor 有三处发这个事件：
			//   - drive/response.ts:392    step=turnId            → assistant 主轮重试
			//   - drive/structural.ts:989  step=task.taskId       → compaction 重试（同函数 958-970 处理 kind==="compaction"）
			//   - drive/structural.ts:1098 step=task.taskId       → branch_summary 重试（summaryContext 的重试）
			// 三者语义不同，但载荷里**没有任何字段能区分**（逐字段核实）：
			//   - `step`：主轮是 `generationContext.stepId`，结构化是 `task.taskId`，
			//     两者都来自 `lane.session.idGenerator.next()`（uuid7）⇒ opaque id，不可映射。
			//     （唯一带信息的是 deferred 分支的 `${stepId}:poll:${poll}` 后缀，但那也只区分 poll。）
			//   - `maxAttempts`/`delayMs`/`notBefore`：两侧的 retryPolicy 都来自
			//     `normalizedRetryPolicy(lane)`（boundary.ts:43）⇒ 数值恒等。
			//   - `runId`：in-run compaction 走 checkpoint.ts:152，operationId 就是**主轮那个**
			//     ⇒ 同 runId。（只有手动 `lane.compact()` 才换 operationId。）
			//   - `recovery`：仅 structural.ts:1098 带 `recovery: true`，只覆盖三处里的一处。
			// 本仓能额外拿到的 `entry.compacting` 也**不可靠**：它只覆盖 pi-runtime 自己发起的
			// `maybeCompact`，而 in-run threshold/overflow 压缩期间它是 false。
			//
			// 故本轮报 `unknown`：让「阶段不可判定」在看板上可见，而不是把压缩重试
			// 静默混进主轮（那会让看板无法区分「模型主轮在重试」和「压缩在重试」，
			// 且错误映射比现状更危险——现状至少是诚实的「全算主轮」）。
			// **待 vendor 配合**：给 `retry_scheduled` 事件加判别字段（`stage`/`kind`），
			// 落地后这里直接透传，`ToolMetrics` 与渲染逻辑无需改动。
			entry.unsubscribes.push(
				harness.events.on("retry_scheduled" as never, (evt: {
					attempt?: number;
					maxAttempts?: number;
					delayMs?: number;
					errorMessage?: string;
					recovery?: boolean;
				}) => {
					metrics.toolMetrics().observeLlmRetry({
						stage: "unknown",
						channel: entry.identity.provider,
						model: entry.identity.model,
					});
					// P2：vendor 把「调度恢复中」显式标记（仅 structural.ts:1098 带 recovery:true）。
					// L1-B：普通重试也经同一 `recovery` 通道下发可见状态，靠 `reason` 严格区分——
					// 不声称「主轮」（vendor 三处载荷无可判别字段），不透传 errorMessage（含上游 JSON dump）。
					const positive = (v: unknown): number | undefined =>
						typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
					if (evt.recovery === true) {
						this.dispatch(entry, {
							type: "recovery",
							ts: Date.now(),
							data: { reason: "structural_recovery" },
						});
					} else {
						const attempt = positive(evt.attempt);
						const maxAttempts = positive(evt.maxAttempts);
						const delayMs = positive(evt.delayMs);
						this.dispatch(entry, {
							type: "recovery",
							ts: Date.now(),
							data: {
								reason: "llm_retry",
								...(attempt !== undefined ? { attempt } : {}),
								...(maxAttempts !== undefined ? { maxAttempts } : {}),
								...(delayMs !== undefined ? { delayMs } : {}),
							},
						});
					}
				}),
			);

			// P3 架构裁决（vendor 设计哲学对齐）：工具计时/分类的 SSOT 维持 raw
			// tool_start/tool_end 事件——hooks 是**可变更的中间件面**（截断/信号/门控，
			// 返回值会 patch 结果），events 是**纯观测总线**（成对 start/end + terminate）。
			// vendor after_tool 事件缺 start 时间戳与 terminate 字段（agent-harness.d.ts:564
			// 核实），迁移会丢每次调用耗时直方图与「模型主动终止=blocked 不算错误」分类。
			// after_tool 只做 raw 事件没有的**增量**观测：每工具调用的 token usage
			// （hook 独有字段）。返回 undefined 不改结果，不影响既有 listener 链。
			// ⚠️ 测试注入的 fake harness 可能只有 events 没有 hooks（CI 实证）——
			// P3 观测是增量能力，hooks 缺席时 fail-soft 跳过，不得拖垮事件订阅装配。
			if (harness.hooks) {
				entry.unsubscribes.push(
					harness.hooks.on("after_tool", async (event) => {
						if (event.usage) metrics.observeToolUsage(event.toolName, event.usage);
						return undefined;
					}),
				);
			}
		}
	}

	/**
	 * 「正在做什么」广播（P1 决策 8）：每个工具**开始**执行时紧跟一条 `activity`。
	 *
	 * 为什么不让前端从 tool_execution_start 自己攒：长工具（生成 / 压缩 / 联网）期间状态行会
	 * 停在上一句，用户看到的是「正在做 X」而 X 早就结束了 —— activity 让状态行在工具**起手**
	 * 那一刻就换词。载荷只给英文工具名，中文由客户端目录翻译（决策 7）。
	 *
	 * @param evt tool_start 载荷（lane/status 之外只取 toolName）
	 */
	private dispatchActivity(entry: SessionEntry, evt: ToolLikeEvent): void {
		entry.activityStep += 1;
		this.dispatch(entry, {
			type: "activity",
			ts: Date.now(),
			data: { toolName: evt.toolName, done: entry.activityStep } satisfies ActivityData,
		});
	}

	/** declined / aborted 不算失败（hook 拒绝或用户中断），不进错误率。 */
	private observeCompactionOutcome(status?: string): void {
		if (status === "completed") this.onCompaction?.("ok");
		else if (status === "failed") this.onCompaction?.("error");
	}

	/**
	 * 审计 #6/#7：压缩完成后读最新 compaction entry——摘要缺段计 metrics（观测告警，
	 * 不阻断），摘要全文经 compactionAudit.onSnapshot 上报（宿主落 Nest ContextSnapshot）。
	 *
	 * findEntries 用 newestFirst + stopAtType:"compaction"：返回数组第一条即最新压缩点
	 * （与 runCompaction 的 oldestFirst 方向相反，这里只要最新一条）。fail-soft 全包：
	 * lane 缺失/扫盘失败只 warn，绝不影响事件分发与会话主链路。
	 */
	private async auditCompactionSummary(entry: SessionEntry): Promise<void> {
		try {
			const lane = await entry.harness.lane(MAIN_LANE, this.context);
			const entries = (await lane.findEntries(
				{ order: "newestFirst", stopAtType: "compaction" },
				this.context,
			)) as Array<{ type: string; summary?: string; tokensBefore?: number }>;
			const comp = Array.isArray(entries) ? entries.find((e) => e?.type === "compaction") : undefined;
			if (!comp?.summary) return;
			const missing = missingSummarySections(comp.summary);
			if (missing.length) this.metrics?.observeCompactionSummaryGap(missing);
			// P3-a（2026-12-26）：摘要体积水位 + 超预算计数（**只观测不截断**——
			// 硬截断会破坏 missingSummarySections 的必需段结构）。
			const budget = this.config.compactionSummaryMaxChars ?? 1_500;
			this.metrics?.observeCompactionSummaryChars(comp.summary.length, comp.summary.length > budget);
			this.compactionAudit?.onSnapshot({
				threadId: entry.id,
				sessionId: entry.canvasSessionId ?? entry.id,
				stage: "compaction",
				planSummary: comp.summary,
				messageCount: typeof comp.tokensBefore === "number" ? comp.tokensBefore : null,
			});
		} catch (err) {
			console.warn("[compaction-summary] audit failed (fail-soft):", err);
		}
	}

	/** 关闭并删除：内存句柄 + 磁盘目录（身份变更 / 显式删除共用）。 */
	private async destroy(key: string): Promise<void> {
		const entry = this.sessions.get(key);
		if (!entry) return;
		this.sessions.delete(key);
		// P1-c：会话销毁 ⇒ 丢弃其通报缓冲（防 map 泄漏；flush 时也会因会话不存在而丢弃）。
		this.noticeCoalescers.get(key)?.dispose();
		this.noticeCoalescers.delete(key);
		await this.releaseHandles(entry);
		await rm(join(this.config.dataRoot, key), { recursive: true, force: true }).catch(() => {});
	}

	/** 只释放内存句柄（harness/repo/env close），**不删磁盘**（TTL 回收专用）。 */
	private async destroyMemoryOnly(key: string): Promise<void> {
		const entry = this.sessions.get(key);
		if (!entry) return;
		this.sessions.delete(key);
		this.noticeCoalescers.get(key)?.dispose();
		this.noticeCoalescers.delete(key);
		await this.releaseHandles(entry);
	}

	private async releaseHandles(entry: SessionEntry): Promise<void> {		for (const unsub of entry.unsubscribes) unsub();
		entry.listeners.clear();
		// P2：journal 句柄一并关闭（flush 积压），文件保留在会话目录（磁盘 resume 的重放源）。
		await entry.journal?.close().catch(() => {});
		await entry.harness.close(this.context).catch(() => {});
		await entry.repo.close(this.context).catch(() => {});
		await entry.env.cleanup(this.context).catch(() => {});
	}

	/**
	 * 常驻会话换档（spec §5.5）：harness 的 thinkingLevel 只在 create 时可设，但会话不再每轮重建，
	 * 故复用路径必须走 lane setter。setter 不可用时降级为沿用旧档位（不阻断本轮对话）。
	 */
	private async applyThinkingLevel(entry: SessionEntry, level: ThinkingLevel): Promise<void> {
		try {
			const lane = await entry.harness.lane(MAIN_LANE, this.context);
			await lane.setThinkingLevel(level, this.context);
			entry.thinkingLevel = level;
		} catch (err) {
			console.warn(
				`[pi-runtime] setThinkingLevel failed for ${entry.id}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	/** 正在跑 run 的会话：TTL 与磁盘 LRU 双豁免（长任务期间不能把会话/工作目录抽走）。 */
	private runningKeys(): Set<string> {
		const running = new Set<string>();
		for (const [key, entry] of this.sessions) if (entry.prompting) running.add(key);
		return running;
	}

	/**
	 * 一次回收：TTL 只关内存（磁盘保留）；磁盘 LRU 跳过「内存驻留 + 正在跑 run」。
	 * `now` 可注入，便于测试。
	 */
	async sweepOnce(now = Date.now()): Promise<{ closed: string[]; removedFromDisk: string[]; stalled: string[] }> {
		const closed: string[] = [];
		const stalled: string[] = [];
		for (const [key, entry] of [...this.sessions]) {
			// ⭐ 无进展看护必须排在下面 `prompting/compacting` 的跳过**之前**：
			// 正是在跑（prompting=true）却长时间零事件的会话才会被卡死并锁死 lane。
			if (this.stallWatchdogTick(entry, now)) {
				stalled.push(key);
				continue;
			}
			// 压缩在途同样是 active operation：此刻回收会让摘要白跑一次（Closed）。
			if (entry.prompting || entry.compacting) continue;
			if (now - entry.lastActivityAt < this.config.sessionTtlMs) continue;
			await this.destroyMemoryOnly(key);
			closed.push(key);
		}
		const protectedKeys = new Set<string>([...this.sessions.keys(), ...this.runningKeys()]);
		const removedFromDisk = await enforceRetention(
			this.config.dataRoot,
			{ maxBytes: this.config.sessionsMaxBytes, maxCount: this.config.sessionsMaxCount },
			protectedKeys,
		);
		return { closed, removedFromDisk, stalled };
	}

	/**
	 * 运行期无进展看护（2026-10-07 生产事故 P1）：**同步判定 + 后台结算**。
	 *
	 * 为什么不设 provider 请求超时：`openai@6` 客户端自带 10min 默认超时
	 * （`client.js:695 DEFAULT_TIMEOUT = 600000`），HTTP 层挂起本就有底；
	 * 而 `streamOptions.timeoutMs` 是**总时长**超时，调小会连带砍掉正常的长生成，
	 * pi-ai 也没有独立的 idle 旋钮（除codex 的 WebSocket 路径）。所以那不是正确的杠杆。
	 *
	 * 这里看的是**运行期是否还有进展**：处于 prompting/compacting 却超过阈值
	 * 没收到任何 harness 事件 ⇒ 判定卡死。卡死形态（实测 2h13m 零写入）由此不再成立。
	 *
	 * 结算复用 P0-2 的 `forceSettleLaneOperation`：先 `cancelRun` 解开在途 await
	 * （让真正卡住的那个 promise 有机会抛），再 requestAbort + drive 释放 lane 锁。
	 * 同一个 run 只结算一次（`stallSettled` 闸），避免 sweeper 每轮重复动手。
	 * 不 await 结算本身：sweepOnce 必须快速返回，否则会拖住整个回收循环。
	 */
	private stallWatchdogTick(entry: SessionEntry, now: number): boolean {
		if (this.config.stallWatchdog === false) return false;
		const threshold = this.config.stallWatchdogMs;
		if (threshold === undefined || threshold <= 0) return false;
		if (!entry.prompting && !entry.compacting) return false;
		if (entry.stallSettled) return false;
		const idleMs = now - entry.lastProgressAt;
		if (idleMs < threshold) return false;

		entry.stallSettled = true;
		entry.compacting = false;
		const cancelRun = entry.cancelRun;
		entry.cancelRun = undefined;
		if (cancelRun) {
			// 用户主动取消的语义（抑制假警报 error 事件）；看护判定同理：这是中止不是崩溃。
			entry.userAborted = true;
			try {
				cancelRun("stall_watchdog");
			} catch {
				/* 解不开也要继续走 force-settle */
			}
		}
		console.warn(
			`[pi-runtime] stall watchdog: no harness event for ${idleMs}ms (threshold ${threshold}ms), ` +
				`settling session=${entry.id} prompting=${entry.prompting}`,
		);
		void this.forceSettleLaneOperation(entry)
			.then((settled) => {
				// ⚠️ 返回值是对象（{aborted, recovered}）不是 boolean：恒真值判断会把
				// 「结算失败」也当成成功清掉 prompting，必须显式看 .aborted。
				if (settled.aborted) entry.prompting = false;
			})
			.catch(() => {});
		return true;
	}

	// ── C2 turnBudget（spec 2026-10-10-turn-budget-design.md §3.1-3.3）──────────

	/** 预算解析：config 未配走默认 120；"off" 全旁路（不计数 / 不 warn / 不硬停）。 */
	private turnBudgetLimit(): number | "off" {
		return this.config.turnBudget ?? DEFAULT_TURN_BUDGET;
	}

	/** turn_start 计数入口。warn/exceed 的副作用全部 fail-soft，绝不影响事件分发主链路。 */
	private turnBudgetTick(entry: SessionEntry, runId: string | undefined): void {
		// C4：per-entry 预算覆盖优先（子代理=30，三件套不可禁用——全局 off 也不旁路子代理）。
		const globalBudget = this.turnBudgetLimit();
		const budget = entry.turnBudgetLimit ?? globalBudget;
		if (budget === "off") return;
		const action = turnBudgetOnTurnStart(entry.turnBudget, runId, budget);
		if (action === "warn") {
			this.metrics?.observeTurnBudgetWarned();
			void this.turnBudgetSteer(entry);
		} else if (action === "exceed") {
			this.turnBudgetHardStop(entry);
		}
	}

	/**
	 * §3.2 软着陆：vendor 原生插话通道（steer() 同款 lane 调用）。前端展示复用
	 * 既有「用户补充 · 插在本轮进行中」链路，零前端改动。每 run 至多一次由状态机保证。
	 */
	private async turnBudgetSteer(entry: SessionEntry): Promise<void> {
		try {
			const lane = await entry.harness.lane(MAIN_LANE, this.context);
			const res = await lane.steer(
				"轮次预算将尽（剩余约 10 轮），请尽快收尾并总结当前进展。",
				undefined,
				this.context,
			);
			if (!res.ok) {
				console.warn(
					`[pi-runtime] turn budget steer rejected: session=${entry.id}: ${describeQueueError(res.error)}`,
				);
			}
		} catch (err) {
			console.warn(
				`[pi-runtime] turn budget steer failed (fail-soft): session=${entry.id}: ` +
					`${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	/**
	 * §3.3 硬停：与 stallWatchdogTick 完全同路径（userAborted + cancelRun + forceSettle），
	 * reason="turn_budget"。userAborted 语义 = 中止不是崩溃：不派发 error、不进错误率。
	 * 只结算一次由状态机 settled 闸保证（结算期后续 turn_start 漂移无害，§5-4）。
	 */
	private turnBudgetHardStop(entry: SessionEntry): void {
		entry.turnBudget.settled = true;
		const cancelRun = entry.cancelRun;
		entry.cancelRun = undefined;
		if (cancelRun) {
			entry.userAborted = true;
			try {
				cancelRun("turn_budget");
			} catch {
				/* 解不开也要继续走 force-settle */
			}
		}
		console.warn(
			`[pi-runtime] turn budget exceeded (${entry.turnBudget.count} turns), settling session=${entry.id}`,
		);
		this.metrics?.observeTurnBudgetExceeded();
		void this.forceSettleLaneOperation(entry)
			.then((settled) => {
				if (settled) entry.prompting = false;
			})
			.catch(() => {});
	}

	/**
	 * P2 软着陆（spec §5.5）：同参校验失败 2 次 ⇒ 用独立文案（含正确示例）插话。
	 * ⚠️ 刻意不复用 turnBudgetSteer 的"轮次预算将尽"文案与指标——语义不同。
	 * fail-soft：steer 失败只告警，不影响事件分发主链路。
	 */
	private async argShapeSteer(entry: SessionEntry): Promise<void> {
		try {
			const lane = await entry.harness.lane(MAIN_LANE, this.context);
			const res = await lane.steer(ARG_SHAPE_SOFT_HINT, undefined, this.context);
			if (!res.ok) {
				console.warn(
					`[pi-runtime] arg-shape steer rejected: session=${entry.id}: ${describeQueueError(res.error)}`,
				);
			}
		} catch (err) {
			console.warn(
				`[pi-runtime] arg-shape steer failed (fail-soft): session=${entry.id}: ` +
					`${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	/**
	 * P2 硬停（spec §5.5）：同参校验失败 3 次 ⇒ 中止本轮并要求如实告知用户。
	 * 复用 cancelRun + forceSettle 的**机械动作**（同 stallWatchdog），但：
	 * - reason=arg_shape_failed（不是 turn_budget，不污染中止原因分类）；
	 * - 不碰 turnBudget.settled / observeTurnBudgetExceeded（独立幂等闸 argShapeStopped）；
	 * - 硬停后由 ARG_SHAPE_HARD_REASON 经 console.warn 留痕供观测（模型侧已由 soft steer 给过示例）。
	 */
	private argShapeHardStop(entry: SessionEntry, toolName: string): void {
		entry.argShapeStopped = true;
		const cancelRun = entry.cancelRun;
		entry.cancelRun = undefined;
		if (cancelRun) {
			entry.userAborted = true;
			try {
				cancelRun("arg_shape_failed");
			} catch {
				/* 解不开也要继续走 force-settle */
			}
		}
		console.warn(
			`[pi-runtime] arg-shape circuit breaker: tool=${toolName} 同参校验失败达上限，中止本轮 session=${entry.id}。${ARG_SHAPE_HARD_REASON}`,
		);
		void this.forceSettleLaneOperation(entry)
			.then((settled) => {
				if (settled.aborted) entry.prompting = false;
			})
			.catch(() => {});
	}

	startSweeper(): void {
		if (this.sweeper) return;
		this.sweeper = setInterval(() => {
			void this.sweepOnce().catch(() => {});
		}, this.config.sweepIntervalMs);
		// 不让 sweeper 拖住进程退出
		this.sweeper.unref?.();
	}

	stopSweeper(): void {
		if (!this.sweeper) return;
		clearInterval(this.sweeper);
		this.sweeper = undefined;
	}

	/**
	 * B-5 gate 用：按 pi 会话键取画布会话 id（#74 解耦语义）。
	 * gate 的 before_tool 钩子闭包里只有 pi 会话键，而 Nest `/agent/internal/get-node`
	 * 拿 `sessionId` 查**画布**会话 —— 直接传键必 404 → run_* 全被 fail-closed 假阳性拦截。
	 * 未提供建会话时的回落值 = 键本身（退化旧语义，不崩溃）。会话不存在时同样回落键。
	 */
	getCanvasSessionId(threadKey: string): string {
		return this.sessions.get(threadKey)?.canvasSessionId ?? threadKey;
	}

	/**
	 * 按 pi 会话键取该会话的 **LLM 身份**（`channel`/`model` 两个 label 的唯一来源）。
	 *
	 * 为什么需要它：`identity` 是 `SessionEntry` 的私有字段，路由层拿不到。而
	 * `POST /sessions/:key/prompt` 的 503兜底分支要按 channel/model 维度记 LLM 错误
	 * （`pi_runtime_llm_errors_total`），否则那条链路的错误全部堆在 `channel="unknown"`，
	 * 维度等于没加。取值**只能**来自这里——`LlmIdentity.provider/model` 由 `create` 的
	 * `modelFactory` 解析并定型（`llm-override.ts` 已做白名单校验），而请求体里的
	 * 任意字符串不可信且会让 label 基数无界。
	 *
	 * 语义同 `getCanvasSessionId`：**取不到返回 null，绝不抛**——观测口不得把业务
	 * 请求变成失败（调用方回落到字面量 `"unknown"`）。
	 *
	 * ⚠️ 返回值只作 Prometheus label 用，**不得**回显进 HTTP 响应体
	 * （同 `POST /sessions` 的 409 分支：身份信息不外泄）。
	 */
	llmIdentityFor(threadKey: string): LlmIdentity | null {
		return this.sessions.get(toSessionKey(threadKey))?.identity ?? null;
	}

	/**
	 * 记录一条 LLM 主路径的失败（1.5-a · spec §4.5）。
	 *
	 * 补这个口的理由：`lane.prompt(...)` 的失败分支此前**只派发 SSE error 事件、零指标**，
	 * 于是 `pi_runtime_llm_errors_total` 只能反映「入口早拒」（`app.ts` 的 catch），
	 * **看不到「模型调用失败」** —— 那才是我们真正想知道的。
	 *
	 * 三条硬约束：
	 * 1. **观测口绝不抛**：任何异常都吞掉。理由同 `llmIdentityFor` ——
	 *    观测代码把业务请求变成失败是不可接受的（本仓栽过：漏 import 的 ReferenceError
	 *    被 `fire-and-forget` 静默吞掉，表现为「功能没生效」，排查了很久）。
	 * 2. **错误原文只喂分类器，不进 label**：分类器内部已保证返回值不含原文。
	 * 3. **用户主动取消不计数**：取消不是错误，计进去会污染错误率分子。
	 */
	private observeLlmFailure(entry: SessionEntry, err: unknown, opts?: { aborted?: boolean }): void {
		try {
			// ⚠️ `entry.userAborted` 在类型上是可选 boolean，兜底成 false
			// （undefined = 没标记过取消 = 按真错误处理，与既有 `.catch` 的早退判断同义）。
			const aborted = opts?.aborted ?? entry.userAborted ?? false;
			if (!shouldCountLlmFailure({ aborted, text: "" })) return;

			const { errorClass, stage } = classifyLlmFailure({
				aborted,
				text: err instanceof Error ? err.message : String(err),
				compacting: entry.compacting,
			});
			this.metrics?.toolMetrics().observeLlmError({
				stage,
				errorClass,
				// 拿不到身份时用闭集内的字面量，绝不透传任意字符串（label 基数会无界）。
				channel: entry.identity?.provider ?? "unknown",
				model: entry.identity?.model ?? "unknown",
			});
		} catch {
			// 观测口永不抛（见上方约束 1）
		}
	}

	/**
	 * P0.5（2026-10-06）：LLM 错误维度的**结构性盲区**补口（挂 `run_end` 终态事件）。
	 *
	 * 盲区机理（线上受控注入 + 真 harness 探针双实证）：vendor 把 LLM 上游失败物化成
	 * `stopReason:"error"` 的 assistant 消息并**正常结算** run —— `lane.prompt` 以 ok
	 * 结算 ⇒ 下方 `.then(!result.ok)` 与 `.catch` 的 observeLlmFailure 都不触发 ⇒
	 * `llm_errors_total` 恒空（retries 正常计数），且用户侧只收到一条空 assistant 消息。
	 *
	 * 为什么挂 `run_end` 而不是 `message_end`：重试的**每次**失败尝试都各提交一条
	 * error 消息（探针实证 4 次尝试 = 4 条 message_end、同一 runId），挂在 message_end
	 * 上必须再做 runId 去重，且「首次失败即计数」会把**经重试恢复成功的 run**误计为失败。
	 * `run_end` 每 run 恰一条且自带终态：`status:"failed"` + 结构化 `error{code,message}`
	 * （物化失败的实测 code = "assistant_error"）⇒ 语义就是「失败的 run 数」，零去重、
	 * 不误计恢复成功的 run。
	 *
	 * - `status:"aborted"` 是用户取消 ⇒ 不算错误（与 shouldCountLlmFailure 同判）；
	 * - stage 归因沿用 classifyLlmFailure（entry.compacting ⇒ "compaction"）；
	 * - 与 `.then`/`.catch` 分支不双计的边界：RunResult 的错误联合只有 LaneBusy /
	 *   InvalidMessage / UnknownSkill / UnknownTemplate / Closed —— 全是 run 接受期的
	 *   harness 级拒绝，operation 未启动、没有 run_end；唯一理论重叠是 harness 关闭
	 *   （Closed）中途，概率极低且方向是多计一次，可接受。
	 */
	private observeLlmRunOutcome(
		entry: SessionEntry,
		evt: { status?: string; error?: { code?: string; message?: string } },
	): void {
		try {
			if (evt.status !== "failed") return;
			const { errorClass, stage } = classifyLlmFailure({
				aborted: false,
				text: evt.error?.message ?? `run failed (code: ${evt.error?.code ?? "unknown"})`,
				compacting: entry.compacting,
			});
			this.metrics?.toolMetrics().observeLlmError({
				stage,
				errorClass,
				// 拿不到身份时用闭集内的字面量，绝不透传任意字符串（label 基数会无界）。
				channel: entry.identity?.provider ?? "unknown",
				model: entry.identity?.model ?? "unknown",
			});
		} catch {
			// 观测口永不抛（与 observeLlmFailure 同约束）
		}
	}

	/**
	 * 阻塞等待可见化（2026-10-01）：按**画布会话 id** 广播 `waiting_user` 事件。
	 *
	 * registry 侧只有画布会话 id（工具域语义），而事件派发需要 pi 会话键的 entry ——
	 * 这里做一次反向查找（`canvasSessionId` 相等，或未提供时回落 `entry.id` 与之相等，
	 * 与 abort 联动 `abortAll(entry.canvasSessionId ?? entry.id)` 同键语义）。
	 * 命中 0 个会话不是错误（sweeper 已回收 / 会话在别的实例）→ 静默返回 0。
	 *
	 * @returns 命中的会话数（诊断用；调用方不据此判成败）
	 */
	dispatchWaitingUser(canvasSessionId: string, data: WaitingUserData): number {
		let hits = 0;
		for (const entry of this.sessions.values()) {
			const key = entry.canvasSessionId ?? entry.id;
			if (key !== canvasSessionId) continue;
			// 宿主侧合成事件也是会话活性证据（2026-10-18）：resolved 尤其重要——
			// answered 后进入终态等待，若生成从未启动则整段无 harness 事件，
			// 不刷新进度戳会被 stall watchdog（15min）在终态等待 cap 前误杀。
			entry.lastProgressAt = Date.now();
			this.dispatch(entry, { type: "waiting_user", ts: Date.now(), data });
			hits += 1;
		}
		return hits;
	}

	/**
	 * 画布节点生成状态广播（2026-10-18 回合挂住等终态）：按**画布会话 id** 广播
	 * `node_status` 事件，反向查找语义与 dispatchWaitingUser 完全一致。
	 *
	 * 为什么在这里刷新 `lastProgressAt`：终态等待期（propose 确认后 / run_* 阻塞中）
	 * 没有任何 harness 事件（工具 promise 未 settle、无 onUpdate），stall watchdog
	 * （默认 15min）只认 harness 事件刷新的进度戳——宿主侧合成事件就是「这条会话
	 * 还活着」的领域证据，逐次刷新之，避免长生成被看护误杀。
	 *
	 * @returns 命中的会话数（诊断用）
	 */
	dispatchNodeStatus(canvasSessionId: string, data: NodeStatusData): number {
		let hits = 0;
		for (const entry of this.sessions.values()) {
			const key = entry.canvasSessionId ?? entry.id;
			if (key !== canvasSessionId) continue;
			entry.lastProgressAt = Date.now();
			this.dispatch(entry, { type: "node_status", ts: Date.now(), data });
			hits += 1;
		}
		return hits;
	}

	/**
	 * 登记一次「工具正在等待该节点的生成终态」（2026-10-18 上游对齐）。
	 *
	 * 调用方 = 生成等待工具本体（generation.ts run_* / canvas-write.ts 终态等待），
	 * 持有期 = 从「确认生成已启动」到「工具 promise settle」。重复登记同节点是集合语义
	 * （幂等）；返回的解绑函数**必须**在 finally 里调用，泄漏会让 notify-generation
	 * 对该节点永久抑制。
	 *
	 * @returns 解绑函数（重复调用无害）
	 */
	registerGenerationWait(canvasSessionId: string, nodeId: string): () => void {
		// 计数语义：同节点可被多层等待叠加（run_* 与 propose 等待重叠 / 重试），
		// 解绑按计数递减——先解绑的层不得误删仍在持有的层（测试锁定该次序）。
		let counts = this.generationWaits.get(canvasSessionId);
		if (!counts) {
			counts = new Map<string, number>();
			this.generationWaits.set(canvasSessionId, counts);
		}
		counts.set(nodeId, (counts.get(nodeId) ?? 0) + 1);
		let unregistered = false;
		return () => {
			if (unregistered) return;
			unregistered = true;
			const current = this.generationWaits.get(canvasSessionId);
			if (!current) return;
			const left = (current.get(nodeId) ?? 1) - 1;
			if (left <= 0) current.delete(nodeId);
			else current.set(nodeId, left);
			if (current.size === 0) this.generationWaits.delete(canvasSessionId);
		};
	}

	/** 该节点是否正被工具等待（诊断用；notify-generation 内部同键判据）。 */
	hasGenerationWait(canvasSessionId: string, nodeId: string): boolean {
		return (this.generationWaits.get(canvasSessionId)?.get(nodeId) ?? 0) > 0;
	}

	/**
	 * 回合外生成终态通报（Nest→lane followUp，上游对齐 vendor followUp 语义）。
	 *
	 * 裁决：该节点仍有工具等待 ⇒ 抑制（`delivered:false`，等待者会把终态交还模型）；
	 * 否则把通报写进 lane followUp 队列——run 在跑时由收尾边界消费（boundary.ts:106，
	 * 同 run 续跑一代）；idle 时由 `followUp` 内的 `drainQueued` 以通知文案兜底开一轮
	 * （非空 prompt 绕过空 prompt 验收门禁，lane.ts:614-626），模型据此主动向用户简报。
	 * 通报文案在 `notify-coalesce.ts` 拼装（Nest 只传事实字段，不传文案）。
	 *
	 * ⭐ P1-c（2026-12-26）：**合并投递**。窗口内多条终态合成一条 followUp、只开一轮。
	 * 生产实证：315 条通报各开一轮 ⇒ 730 次 LLM 调用、占该会话 prompt token 的 62.5%。
	 * 窗口由 `PI_RUNTIME_NOTIFY_COALESCE_MS` 控制，**0 = 关闭**（逐条立即投递 = 旧行为）。
	 * 抑制判定**在入缓冲之前**（不进缓冲、不延后）。
	 *
	 * @throws NotFoundError 会话不存在（Nest 侧 fail-soft 吞掉即可）
	 */
	async notifyGenerationTerminal(
		threadKey: string,
		data: GenerationTerminalNotice,
	): Promise<{ delivered: boolean; reason?: string }> {
		const entry = this.require(threadKey);
		const canvasId = entry.canvasSessionId ?? entry.id;
		if (this.hasGenerationWait(canvasId, data.nodeId)) {
			// P2 观测（RCA v2 R5）：抑制≠丢失——终态交还等待者回传，但持续走量即信号黑洞探针。
			this.metrics?.observeNotifyGeneration(false, "tool-wait-active");
			return { delivered: false, reason: "tool-wait-active" };
		}
		const coalescer = this.noticeCoalescerFor(threadKey);
		// 前沿触发命中时返回 Promise ⇒ await 它以保持「返回时 followUp 已入队」的既有契约；
		// 进缓冲（窗口内后续条目）时返回 undefined，本条立即返回。
		const immediate = coalescer.push(data);
		if (immediate) await immediate;
		// 语义保持「已接受投递」（进缓冲 ⇒ 窗口到期必送达）；合并轮数由 coalesce 指标观测。
		this.metrics?.observeNotifyGeneration(true);
		return { delivered: true };
	}

	/**
	 * P1-c：取（或懒建）该会话的通报合并器。
	 *
	 * ⭐ map 键必须是 `toSessionKey(threadKey)`（与 `require` / `destroy` 同源）——
	 * 用原始 threadKey 会让「会话是否还在」判定恒为 false（通报被误判为会话已回收而丢弃），
	 * 也会让 destroy 时的 dispose 找不到条目（map 泄漏）。CI 的既有契约测试抓到了这一点。
	 */
	private noticeCoalescerFor(threadKey: string): NoticeCoalescer<GenerationTerminalNotice> {
		const key = toSessionKey(threadKey);
		const existing = this.noticeCoalescers.get(key);
		if (existing) return existing;
		const created = createNoticeCoalescer<GenerationTerminalNotice>({
			windowMs: this.config.notifyCoalesceMs ?? 3_000,
			// ⭐ 必须**返回** Promise（不能 void）：前沿触发时调用方要 await 到 followUp 真正入队，
			// 否则破坏「await notifyGenerationTerminal 返回时通报已入队」的既有契约。
			onFlush: (items) => this.flushGenerationNotices(threadKey, key, items),
		});
		this.noticeCoalescers.set(key, created);
		return created;
	}

	/** P1-c：窗口到期 → 一条合并文案开一轮（会话已回收则丢弃，不开轮）。 */
	private async flushGenerationNotices(
		threadKey: string,
		key: string,
		items: GenerationTerminalNotice[],
	): Promise<void> {
		if (items.length === 0) return;
		if (!this.sessions.has(key)) {
			// 会话已回收/删除：积压无处投递 ⇒ 丢弃并留痕（不开轮、不重试）。
			this.metrics?.observeNotifyCoalesced(items.length, "dropped");
			return;
		}
		try {
			await this.followUp(threadKey, renderNoticeText(items), MAIN_LANE, { trigger: "notification" });
			this.metrics?.observeNotifyCoalesced(items.length, "flushed");
		} catch (err) {
			console.warn(
				`[pi-runtime] generation notice flush failed for ${threadKey}: ${
					err instanceof Error ? err.message : String(err)
				}`,
			);
		}
	}

	/**
	 * P1-A（规格 2026-11-01 §4.4）：迟到答案注入——重启后 registry 条目已丢，Nest 裁决
	 * 「part 未过期」时把用户对**已死等待**的回应以 followUp 新轮输入送达。
	 *
	 * 语境铁律（总纲 §5.2-4 / 红队 Part E 风险②）：文本必须显式声明「迟到 + 仅作背景参考 +
	 * 不要重复执行」，防模型把迟到答案当新指令重新行动。decline 分支同理（不要等待、
	 * 不要断定用户已同意）。
	 *
	 * ⛔ 全程不 resolve 任何 promise、不写 tool_result、不 `lane.resume()`（A5 守卫对象）：
	 * 上游 drive 对重启前未决 tool_call 的 interrupted 合成发生在下轮运行时
	 * （drive.ts:68 / tools.ts:576，见规格 §2.1 分工表），与本注入天然正交。
	 *
	 * 前置：调用方（/late-answer 端点）须先 `manager.create()` 幂等激活会话——重启后
	 * 内存无会话，`require()` 会抛 NotFoundError，激活后 followUp 才可用。
	 *
	 * @throws NotFoundError 会话不存在且无法激活（端点映射 409/404，Nest 侧 503 可重试）
	 */
	async lateAnswerInject(
		threadKey: string,
		data: {
			callId: string;
			toolName?: string;
			kind: "answer" | "decline";
			answers?: Record<string, string[]>;
			note?: string;
		},
	): Promise<{ queued: true; entryId: string }> {
		// 会话存在性守卫（不存在抛 NotFoundError）；真正注入走 followUp。
		this.require(threadKey);
		const what = data.toolName?.trim() || "确认提问";
		let text: string;
		if (data.kind === "decline") {
			text =
				`[迟到取消] 用户取消了此前等待的提问（${what}）。` +
				"不要等待该事项，也不要断定用户已同意；若相关节点状态需要核实，先用画布工具查看。" +
				(data.note?.trim() ? `用户附言：${data.note.trim()}` : "");
		} else {
			const answersSummary =
				data.answers && Object.keys(data.answers).length > 0
					? Object.entries(data.answers)
							.map(([k, v]) => `${k}: ${(v ?? []).join("、") || "（未答）"}`)
							.join("；")
					: "（无具体作答内容）";
			text =
				`[迟到答案] 用户此前对提问（${what}）的回应已超过会话等待窗口。` +
				"以下为迟到回应，仅作背景参考：若该事项已在后续进展中处理，不要重复执行；" +
				`若尚未处理，按此意图继续。迟到回应内容——${answersSummary}`;
		}
		return this.followUp(threadKey, text, MAIN_LANE, { trigger: "system_event" });
	}

	/**
	 * lane.watch() 快照（2026-10-18 上游对齐，快照重连）。
	 *
	 * 上游范式（lane.ts:1705-1726）：`watch()` 返回的 `WatchHandle` 自带**完整快照**
	 * （transcript + 在跑 operation（含 runningTools 的 partial result）+ inbox 队列），
	 * 重连/追赶用「一次快照 + 之后增量事件」替代「事件重放」。这里取一次快照即退订，
	 * 投影成可序列化形态供 GET /sessions/:id/snapshot（Nest 在 SSE 409「重放窗口过期」
	 * 时抓取，合成 resync 事件后转 live，不再 120s 空转后静默断流）。
	 *
	 * @returns 快照投影；会话不存在返回 undefined（端点据此 404）
	 */
	async snapshot(threadKey: string): Promise<LaneSnapshotProjection | undefined> {
		const entry = this.sessions.get(toSessionKey(threadKey));
		if (!entry) return undefined;
		const lane = await entry.harness.lane(MAIN_LANE, this.context);
		const watcher = await lane.watch(this.context);
		try {
			return projectLaneSnapshot(watcher.snapshot);
		} finally {
			watcher.unsubscribe();
		}
	}

	/**
	 * 订阅 + 断点重放（P0-③）。
	 *
	 * 返回值是**数组本身**（保持既有调用形态：`replay.map(...)` / `replay[0]` /
	 * `replay.length` 全部照旧可用），额外挂一个只读属性 `droppedFromSeq`
	 * 说明「本次重放是否残缺」。这是刻意的兼容设计：把返回类型换成
	 * `{ events, droppedFromSeq }` 会一次改掉三处既有断言与全部调用方，
	 * 收益却仅是多带一个数字。
	 *
	 * ## `droppedFromSeq` 的判读（T1）
	 *
	 * - `0` ⇒ 什么都没丢，重放**完整**
	 * - `> afterSeq` ⇒ 调用方要的区间**已被淘汰**，当前返回的是残缺集，
	 *   应当改走全量重建（`/thread-timeline`）而不是当完整交付
	 * - `<= afterSeq` ⇒ 调用方要的事件都还在，重放**完整**
	 *
	 * ⚠️ 内容语义仍是 #67 锁定的 best-effort 全给（`afterSeq` 早于 buffer 最旧时
	 * 返回全部 buffered）——本次**不动内容、只增加可观测性**。
	 * 让 `afterSeq` 真的补不回缺口的修复留给上游事件源（见 `droppedFromSeq` 字段注释）。
	 */
	subscribe(
		threadKey: string,
		listener: EventListener,
		afterSeq = -1,
	): NormalizedEvent[] & { droppedFromSeq: number } {
		const entry = this.require(threadKey);
		entry.listeners.add(listener);
		// 增量重放（P0-③）：只回放 seq > afterSeq 的缓冲；afterSeq 早于 buffer 最旧条目时
		// best-effort 返回全部 buffered（内容语义见上方注释，保持 #67 锁定行为不变）。
		const events = entry.buffer.filter((e) => e.seq > afterSeq);
		return Object.assign(events, { droppedFromSeq: entry.droppedFromSeq });
	}

	unsubscribe(threadKey: string, listener: EventListener): void {		this.sessions.get(toSessionKey(threadKey))?.listeners.delete(listener);
	}

	/**
	 * 订阅「只收未来事件」——**不重放缓冲**（P0-A 跨轮重放修复，2026-09-29）。
	 *
	 * 语义 = from now：挂上监听后，只有此后 `dispatch` 的事件会送达。
	 * 供 Nest **每轮新订阅** 用。持久会话的 `buffer` 跨轮累积（`dispatch` 只 push 不清），
	 * 若每轮都从 `afterSeq=-1` 全量重放，客户端会先收到上一轮的全部事件（含其 `agent_end`）
	 * → Nest 命中即 emit `done` 关流 → 本轮回答被上一轮回答顶替（生产实证：S2–S6 每轮
	 * ~100ms 内返回与 S1 逐字相同的回复）。
	 * 断线重连仍走 `subscribe(afterSeq)`（P0-③），二者职责不同、互不替代。
	 */
	subscribeLive(threadKey: string, listener: EventListener): void {
		this.require(threadKey).listeners.add(listener);
	}

	/**
	 * 每轮刷新易变上下文；返回是否真的变化（供 metrics/日志）。
	 * 复核 Important #1（spec §5.4「整体覆盖」）：**替换语义**——Nest 每轮发送完整
	 * turnContext，缺省即清空；不做 `{ ...old, ...new }` 合并（undefined 会保留旧值，
	 * 上一轮的侧栏附件/焦点节点会泄漏进本轮 toolContext）。
	 */
	setTurnContext(threadKey: string, turn: TurnContext): boolean {
		const entry = this.require(threadKey);
		const next = normalizeTurnContext(turn);
		const changed = !isTurnContextEqual(entry.turn, next);
		if (changed) entry.turn = next;
		// P0-3 / L-2：每轮把 prompt 版本指纹喂给 metrics（gauge 语义：现在跑的是哪版）。
		// ⚠️ 放在 `if (changed)` **之外**：promptInfo 变了但其他字段没变时
		// `changed` 为 false，若随之跳过指标就会漏掉「规则刚改完」的那一刻——
		// 而那恰恰是唯一需要被观测到的时刻。
		if (next.promptInfo) this.metrics?.setPromptInfo(next.promptInfo);
		entry.lastActivityAt = Date.now();
		return changed;
	}

	/** 测试观测口：按会话当前 turn 求值 systemPrompt（与 harness 内部同一组合函数）。 */
	async resolveSystemPromptForTest(threadKey: string): Promise<string> {
		return this.composeEntryAndObserve(this.require(threadKey));
	}

	/** T3 预算选项：off（或未配）返回 undefined = 逐字节回退旧行为；on 时挂 metrics 回调。 */
	private dynamicBudgetOption():
		| { totalChars: number; onDrop?: (kind: string) => void; onUnknownKind?: () => void }
		| undefined {
		if (!(this.config.dynamicBudget ?? true)) return undefined;
		const m = this.metrics;
		return {
			totalChars: this.config.dynamicBudgetTotalChars ?? 48_000,
			onDrop: m ? (kind) => m.observeDynamicBudgetDrop(kind) : undefined,
			onUnknownKind: m ? () => m.observeUnknownBlockKind() : undefined,
		};
	}

	/**
	 * 动态块装配（C1 §3.4）：Nest 每轮 turnContext 块 + todo 跨压缩块（store 非空才注入）。
	 * todo 块在**组装时**从内存 store 实时读取——不进 turn 状态（turn 是 Nest 整体覆盖语义，
	 * 存进去会被下一轮 Nest 载荷冲掉），这才是「跨压缩存活」的实现点：压缩后每次 LLM 请求
	 * 重新求值 systemPrompt，块恒在。预算走 dynamic-budget 的独立 "todo" kind（5% 份额）。
	 */
	private assembleDynamicBlocks(entry: SessionEntry): string[] {
		const blocks = [...(entry.turn.dynamicBlocks ?? [])];
		// C4（评审 C1）：读侧同走 storeScopeKey（子会话读自己的作用域，不读主会话清单）。
		const todoItems = getTodoState(entry.storeScopeKey ?? entry.canvasSessionId ?? entry.id);
		if (todoItems.length > 0) blocks.push(renderTodoBlock(todoItems));
		return blocks;
	}

	/** 组装 systemPrompt 并上报 bytes 水位（T3 观测）。闭包捕获 entry 而非 require(threadKey)：
	 * harness 可能在会话注册进 this.sessions 之前就调用此闭包（create/fork 时序），require 会炸。
	 *
	 * M0 W2（§7.3-4 / M0-P8，U-8）：skills index **每轮**从 `harness.getResources()` 求值
	 * （上游 `formatSkillsForSystemPrompt`：空集→""、hidden 过滤、XML 转义全由上游负责），
	 * 不假设 resources 自动进 systemPrompt。vendor `resolveSystemPrompt` 原生 await 本闭包
	 * （generation.js:18-27，签名 `string | Promise<string>`）。
	 * B-3 顺序恒定：index → <tool_guidelines>；二者是静态语义段，**不进 dynamic-budget**
	 * （未识别块按 general 份额 0 截到 80 字保底 —— 静态段截断=静默丢能力）。
	 */
	/** 内置 registry → 上游 Skill[]（M0 buildSkillResources 唯一转换层，复用不重写，§4.8）。 */
	private builtinSkillList(): Skill[] {
		return buildSkillResources(
			this.skills?.entries ?? [],
			(name) => this.skills?.loadBody(name),
		).skills;
	}

	/**
	 * M1-2（契约 3）：全量换集用户技能（U-6 harness.setResources，不做增量 diff——旧名自然
	 * `UnknownSkill`）。Nest 在启停/回滚/重装后携**全量新集**调用本端点。
	 *
	 * @throws NotFoundError 会话不存在（端点映 404）
	 * @throws BusyError run 在途 / 压缩在途（与 prompt 同口径，端点映 409）
	 */
	async setUserResources(
		threadKey: string,
		skills: readonly IncomingSkill[],
	): Promise<{ applied: number }> {
		const key = toSessionKey(threadKey);
		const entry = this.sessions.get(key);
		if (!entry) throw new NotFoundError(threadKey);
		if (entry.prompting || entry.compacting) {
			this.metrics?.observeUserSkillsSwap("busy");
			throw new BusyError(key, entry.compacting ? "compacting" : "running");
		}
		const userSkills = [...skills];
		const merged = mergeSkillResources(this.builtinSkillList(), userSkills);
		try {
			await entry.harness.setResources({ skills: merged }, this.context);
		} catch (err) {
			this.metrics?.observeUserSkillsSwap("error");
			throw err;
		}
		entry.userSkills = userSkills;
		// setResources 成功是持久化前置：落盘失败 warn-only 不回滚内存集（磁盘落后一拍可接受，
		// 反向——内存已回退而盘上还是新集——会让 resume 恢复出比当前更旧的集合）。
		await writeUserSkills(entry.sessionMeta.cwd, userSkills);
		this.metrics?.observeUserSkillsSwap("ok");
		return { applied: userSkills.length };
	}

	/**
	 * 无 skills 时 index 为空串 ⇒ appendPromptBlocks 过滤 ⇒ 输出与既有行为逐字节一致。 */
	private async composeEntryAndObserve(entry: SessionEntry): Promise<string> {
		const index = await this.assembleSkillIndexBlock(entry);
		const staticPart = appendPromptBlocks(entry.staticPrompt, [
			index,
			renderToolGuidelinesBlock(this.getToolEnsemble().registered),
		]);
		const sp = composeSystemPrompt(staticPart, this.assembleDynamicBlocks(entry), this.dynamicBudgetOption());
		this.metrics?.observeSystemPromptBytes(Buffer.byteLength(sp, "utf8")); // M2：utf8 字节（名字是 bytes，UTF-16 length 会低估 CJK 2~3x）
		return sp;
	}

	/** M0 W2：skills index 块 = 上游 formatter(getResources().skills ?? [])。fail-soft：
	 * getResources 异常只 warn 不阻断会话（对齐 journal open 的取舍），但必须留痕可观测。 */
	private async assembleSkillIndexBlock(entry: SessionEntry): Promise<string> {
		try {
			const resources = await entry.harness.getResources(this.context);
			return formatSkillsForSystemPrompt(resources.skills ?? []);
		} catch (err) {
			console.warn(`[pi-runtime] skills index assemble failed: ${err instanceof Error ? err.message : String(err)}`);
			return "";
		}
	}

	/**
	 * 触发一次 prompt。不 await 完成——事件经 events 总线流出；run 结束由 agent_end 表达。
	 * `opts.turnContext` 在 busy 校验**之后**同步应用（复核 Important #5）：被 409 拒绝的
	 * 请求不得改写在跑 run 下一轮 LLM 调用将读到的动态上下文。
	 */
	async prompt(
		threadKey: string,
		text: string,
		laneName = MAIN_LANE,
		opts?: { forceSkills?: string[]; turnContext?: TurnContext; images?: DirectImage[] },
	): Promise<{ accepted: boolean }> {
		const entry = this.require(threadKey);
		// 会话常驻后同键并发会串台（同一 harness 上两个 run 交错），fail-closed 拒绝。
		// 复核 Important #2（TOCTOU）：置位必须在任何 await 之前同步完成——原先
		// 「检查 → await harness.lane() → 置位」的窗口里，第二个并发请求能通过检查。
		// 压缩在途同样属于「active operation」，必须与 prompting 一并拒绝（Critical #1）。
		// 只判 prompting 的话，撞 LaneBusy 的那一轮会以 200 accepted 落空——用户拿不到回答。
		if (entry.prompting) throw new BusyError(entry.id);
		if (entry.compacting) throw new BusyError(entry.id, "compacting");
		entry.prompting = true;
		// P3-b：用户发言开的轮 ⇒ trigger=user（token 归因维度）。
		entry.turnTrigger = "user";
		// 新一轮开始：复位看护闸门与进度戳（上一轮若被看护结算过，本会话要能重新被看护）。
		entry.stallSettled = false;
		entry.lastProgressAt = Date.now();
		if (opts?.turnContext) this.setTurnContext(threadKey, opts.turnContext);
		try {
			this.hooks?.onPrompt?.(entry.id);
			entry.lastActivityAt = Date.now();
			// 每个 run 一个可取消的子 context：用户点「停止」时 abort 这一条链路。
			// vendored pi 的中断入口是 context（withCancel → { context, cancel }），
			// 不是 lane.prompt 的参数（其第二参是 images，传不了 signal）。
			const run = withCancel(this.context);
			entry.cancelRun = run.cancel;
			entry.userAborted = false;
			const lane = await entry.harness.lane(laneName, this.context);
			// 多模态直通（T1）：payload 顶层 images → lane.prompt 第二参（ImageContent[]）。
			// 门控 off / 载荷为空 → undefined（纯文本发送，绝不发空数组，Review Focus 1）。
			const directImages = this.config.directImages === false ? undefined : toImageContents(opts?.images);
			if (directImages) {
				const tokensEst = (opts?.images ?? []).reduce((acc, img) => acc + estimateImageTokens(img.data ?? ""), 0);
				this.metrics?.observeDirectImage("sent", tokensEst);
			}
			// M0 W3（§7.3 / U-7/U-8）：forceSkills 显式调用收敛到上游 `lane.skill()`——
			// 正文块由上游 `formatSkillInvocation` 组装，不再走宿主自研装饰与 fail-soft 文案。
			// 未知名 fail-closed：`InvalidInputError`（路由 400），取代旧的「告知不存在再尽力完成」
			// （admission 未通过 ⇒ 零消息注入，与上游 UnknownSkill 硬拒语义一致）。
			// 多技能：首个走 lane.skill 的 name，其余以上游 formatter 块并入 additionalInstructions。
			// ⚠️ 带图例外：`lane.skill` 无 images 参数（vendor lane.js:884 签名）⇒ 带 directImages
			// 时回落 `lane.prompt`，正文仍由上游 formatter 组装（不做宿主装饰）。
			let skillInvocation: { name: string; instructions: string } | undefined;
			const forced = opts?.forceSkills ?? [];
			if (forced.length > 0) {
				const resources = await entry.harness.getResources(this.context);
				const byName = new Map((resources.skills ?? []).map((s) => [s.name, s] as const));
				const missing = forced.filter((n) => !byName.has(n));
				if (missing.length > 0) throw new InvalidInputError(`unknown skill: ${missing.join(", ")}`);
				const blocks = forced.map((n) => formatSkillInvocation(byName.get(n)!, undefined));
				if (directImages) {
					console.warn(`[pi-runtime] forceSkills with direct images: falling back to lane.prompt (${forced.join(",")})`);
					text = [...blocks, text].join("\n\n");
				} else {
					skillInvocation = { name: forced[0], instructions: [...blocks.slice(1), text].join("\n\n") };
				}
			}
			const runRequest =
				skillInvocation !== undefined
					? lane.skill(skillInvocation.name, skillInvocation.instructions, run.context)
					: lane.prompt(text, directImages, run.context);
			void runRequest
				.then((result) => {
					if (!result.ok) {
						// 1.5-a：主路径失败也进指标（此前只发 SSE、零指标）。
						// ⚠️ 必须先记指标再 dispatch —— dispatch 之后代码还会继续跑收尾逻辑。
						this.observeLlmFailure(entry, result.error);
						this.dispatch(entry, {
							type: "error",
							lane: laneName,
							ts: Date.now(),
							data: { source: "prompt", message: String(result.error) },
						});
					}
					// 只有正常完成的那一轮才判定压缩：取消/出错的轮留到下一轮再说。
					// 位置必须在 finally（会清 userAborted）之前，否则读不到用户的停止意愿。
					// fire-and-forget 的固有代价曾经咬过一次（漏 import 的 ReferenceError 被静默吞掉，
					// 表现为「功能没生效」），故这里必须留痕，哪怕只是 console.warn。
					if (result.ok) {
						// 排空与压缩互不依赖：压缩动历史摘要，排空动 lane inbox；
						// 若压缩已经接管（entry.compacting），drainQueued 会自己让位。
						void this.drainAfterRun(entry, lane).catch((err: unknown) => {
							console.warn(
								`[pi-runtime] drain-after-run hook failed: ${
									err instanceof Error ? err.message : String(err)
								}`,
							);
						});
						void this.maybeCompact(entry, lane).catch((err: unknown) => {
							console.warn(
								`[pi-runtime] post-run compaction hook failed: ${
									err instanceof Error ? err.message : String(err)
								}`,
							);
						});
					}
				})
				.catch((err: unknown) => {
					// 用户主动取消：不派发 error（否则重连补发 buffer 时会显示「出错了」的假警报）
					if (entry.userAborted) {
						console.log(`[pi-runtime] run aborted by user: ${entry.id}`);
						return;
					}
					// 1.5-a：真错误进指标（用户取消在上面已早退，故到这里一定是真错误）。
					this.observeLlmFailure(entry, err, { aborted: false });
					this.dispatch(entry, {
						type: "error",
						lane: laneName,
						ts: Date.now(),
						data: { source: "prompt", message: err instanceof Error ? err.message : String(err) },
					});
				})
				.finally(() => {
					entry.prompting = false;
					entry.cancelRun = undefined;
					entry.userAborted = false;
				});
		} catch (err) {
			// lane 解析失败等同步段异常：复位守卫位，否则会话永久卡在 busy。
			entry.prompting = false;
			entry.cancelRun = undefined;
			entry.userAborted = false;
			throw err;
		}
		return { accepted: true };
	}

	/**
	 * 用户插话（steering 队列）——「run 进行中发言」的唯一正道。
	 *
	 * ⚠️ 消费点（durable lane 的真实位置，**不是** `agent-loop.ts:168/195/257` 那三处，
	 * 那是 legacy `Agent` 的消费点，durable `AgentHarness` 走 `Lane` 运行时、根本不进 agent-loop）：
	 *   1. run 内边界 `runtime/drive/boundary.ts:85-89` —— 每个 checkpoint / 收尾边界把 steer
	 *      选中并让**同一次 run** 再生成一代。这就是「run 进行中插话立刻接上」的落点；
	 *   2. idle 接受 `lane.ts:588-592`（`selectAcceptedInbox`）—— run 不在跑时入的队，
	 *      由本文件的 `drainQueued` 兜底开一轮把它接住。
	 *
	 * 刻意**不**用 followUp 做这条路径：followUp 只在「本轮已无任何 trigger 条目」时才被拉
	 * （boundary.ts:106），且语义是「run 收尾时追加」；工具阻塞（ask_user / propose_generation）
	 * 期间连 checkpoint 边界都不会有，followUp 必睡，steer 才是唯一能等到边界的标签。
	 *
	 * @returns `queued: true`（入队成功）。消息经 `pi.pending.entry` 落盘，进程重启不丢。
	 */
	async steer(
		threadKey: string,
		text: string,
		laneName = MAIN_LANE,
		opts?: {
			turnContext?: TurnContext;
			queueContext?: QueueContext;
			images?: DirectImage[];
			/** P3-b：入队条目的触发来源（drain 开轮时作为本 run 的 trigger）。缺省 = unknown。 */
			trigger?: TurnTrigger;
		},
	): Promise<{ queued: true; entryId: string }> {
		const entry = this.require(threadKey);
		const trimmed = text.trim();
		if (!trimmed) throw new InvalidInputError("steer requires a non-empty text");
		const lane = await entry.harness.lane(laneName, this.context);
		const payload = withQueueContext(trimmed, opts?.queueContext);
		// ⭐ P1-2（2026-10-20）：插话带图 —— vendor `lane.steer` 第二参本就是
		// `ImageContent[] | undefined`（lane.ts:1418），此前恒传 undefined ⇒「对着这张图说」
		// 场景下 agent 收不到图。门控与主链路 prompt 同款（directImages !== false），
		// 绝不发空数组（Review Focus 1）。
		const directImages = this.config.directImages === false ? undefined : toImageContents(opts?.images);
		if (directImages) {
			const tokensEst = (opts?.images ?? []).reduce((acc, img) => acc + estimateImageTokens(img.data ?? ""), 0);
			this.metrics?.observeDirectImage("sent", tokensEst);
		}
		const res = await lane.steer(payload, directImages, this.context);
		if (!res.ok) throw new QueueRejectedError(entry.id, `steer: ${describeQueueError(res.error)}`);
		if (opts?.turnContext) this.setTurnContext(threadKey, opts.turnContext);
		entry.queuedEnqueueAt.set(res.value.entryId, Date.now());
		entry.queuedTriggerById.set(res.value.entryId, opts?.trigger ?? "unknown");
		entry.lastActivityAt = Date.now();
		// idle 时入队 vendor 不会自己跑（没有 terminal drain），这里当场兜底开一轮。
		// run 在跑时不排空：该轮自己的 checkpoint/finish 边界会消费，抢 accept 只会撞 busy。
		// 入队成功本身就是「有积压」的证据，故不必再看 queue_update 快照。
		if (!entry.prompting) void this.drainQueued(entry, lane);
		// ⭐ 回传 entryId（2026-10-20）：vendor `QueueResult` 自带 `{entryId}`，此前被丢掉 ⇒
		// 上层想撤回这条消息时没有 key，`lane.cancelQueued(entryId)` 根本调不了。
		return { queued: true, entryId: res.value.entryId };
	}

	/**
	 * 撤回单条已入队的 steer / followUp（2026-10-20，对齐 vendor `AgentLane.cancelQueued`）。
	 *
	 * 存在理由：前端气泡上的「🗑 放弃」「✎ 取回内容」此前**只清前端槽位**，服务端那条
	 * 仍留在 vendor inbox 里、照常被消费 —— 用户以为撤回了，其实它还会插进 agent 上下文。
	 * 上游 coding-agent 的 `clearQueue()` 就是靠这个能力把队列内容放回编辑器的。
	 *
	 * 语义（照搬 vendor `CancelQueuedResult`）：
	 * - `cancelled`       本次真的撤回；
	 * - `already_consumed` 已被 turn 边界取走（撤回晚了，内容已在上下文里）；
	 * - `not_found`       entryId 不存在（进程重启后 lane 被回收等）。
	 *
	 * ⚠️ 不做成「静默成功」：`already_consumed` 必须让前端知道，因为那时消息**确实**
	 * 已经进了对话历史，撤回按钮该消失而不是假装生效。
	 */
	async cancelQueued(
		threadKey: string,
		entryId: string,
		laneName = MAIN_LANE,
	): Promise<{ outcome: "cancelled" | "already_consumed" | "not_found" }> {
		const entry = this.require(threadKey);
		const trimmed = entryId.trim();
		if (!trimmed) throw new InvalidInputError("cancelQueued requires a non-empty entryId");
		const lane = await entry.harness.lane(laneName, this.context);
		const res = await lane.cancelQueued(trimmed, this.context);
		if (!res.ok) {
			throw new QueueRejectedError(entry.id, `cancelQueued: ${describeQueueError(res.error)}`);
		}
		return { outcome: res.value.kind };
	}

	/**
	 * 尾随指令（followUp 队列）——「run 收尾时再补一句」的正道。
	 *
	 * 与 steer 的区别不是「谁先谁后」，而是**消费时机**：followUp 只在收尾边界
	 * （`finishRunBoundary`，boundary.ts:187 的 `followUpWhenNoTrigger` 硬编码 true）且本轮
	 * 无 trigger 条目时被选中，作用是把**同一次 run** 续跑一代（同 operationId，不是新 run）。
	 * 所以 run 进行中入 followUp，效果要等到那轮快结束时才出现；想立刻接话请用 `steer`。
	 *
	 * @returns `queued: true` + `entryId`（撤回键，见 steer 的同款说明）
	 */
	async followUp(
		threadKey: string,
		text: string,
		laneName = MAIN_LANE,
		opts?: {
			turnContext?: TurnContext;
			queueContext?: QueueContext;
			images?: DirectImage[];
			/** P3-b：入队条目的触发来源（drain 开轮时作为本 run 的 trigger）。缺省 = unknown。 */
			trigger?: TurnTrigger;
		},
	): Promise<{ queued: true; entryId: string }> {
		const entry = this.require(threadKey);
		const trimmed = text.trim();
		if (!trimmed) throw new InvalidInputError("followUp requires a non-empty text");
		const lane = await entry.harness.lane(laneName, this.context);
		const payload = withQueueContext(trimmed, opts?.queueContext);
		// ⭐ P1-2：与 steer 同款带图通道（见 steer 内注释）。
		const directImages = this.config.directImages === false ? undefined : toImageContents(opts?.images);
		if (directImages) {
			const tokensEst = (opts?.images ?? []).reduce((acc, img) => acc + estimateImageTokens(img.data ?? ""), 0);
			this.metrics?.observeDirectImage("sent", tokensEst);
		}
		const res = await lane.followUp(payload, directImages, this.context);
		if (!res.ok) throw new QueueRejectedError(entry.id, `followUp: ${describeQueueError(res.error)}`);
		if (opts?.turnContext) this.setTurnContext(threadKey, opts.turnContext);
		entry.queuedEnqueueAt.set(res.value.entryId, Date.now());
		entry.queuedTriggerById.set(res.value.entryId, opts?.trigger ?? "unknown");
		entry.lastActivityAt = Date.now();
		if (!entry.prompting) void this.drainQueued(entry, lane);
		return { queued: true, entryId: res.value.entryId };
	}

	/**
	 * idle 排空兜底（vendor 明确没有 terminal drain）。
	 *
	 * `docs/work-packages/05-direct-durable-drive.md:69` 原话 "There is no terminal drain"：
	 * run 结束后入队的 steer/followUp 会一直睡到下一次 `accept()`。用户视角就是「我明明发了，
	 * 但它不理我」—— 这正是本项目此前只有前端单槽队列（刷新即丢）且服务端一律 409 的老毛病。
	 *
	 * 原实现用 `lane.prompt("")` 空 prompt 兜底开一轮，指望 accept 走 `selectAcceptedInbox`
	 * 把积压取走。但 harness 验收门禁（lane.ts:614-626）要求「空 prompt 时必须有 captured
	 * conversation（即 inbox 里有非 write 条目）」，否则直接拒 `Acceptance must append at least
	 * one message`。生产实证（2026-11-02 鲸鱼用例）该拒断稳定触发，导致回合外生成终态通报永久沉睡。
	 *
	 * 改为：读取积压的 followUp/steer 文案，先撤回该条目（避免 prompt 文案 + inbox 捕获双发同一句），
	 * 再以文案作为**非空 prompt** 开一轮——非空 prompt 直接绕过空 prompt 验收门禁，模型据此向用户简报。
	 * 失败不重试：撞 busy 时把文案补回队列，下一条 prompt 到来时自然再被消费一次。
	 */
	private async drainQueued(entry: SessionEntry, lane: AgentLane): Promise<void> {
		// 缺口 A：排空路径全程可观测。此前除 stale_dropped 外**没有任何** drain 指标，
		// 导致「排空是否送达」在生产上不可观测（详见 spec 2026-12-08-gap-a-drain-observability-design.md）。
		// 约定：动作级路径用 kind="queued"；消息级路径用该条消息自身 kind（与 stale_dropped 粒度一致）。
		if (entry.draining) {
			this.metrics?.observeQueueOp("drain", "queued", "rejected");
			return;
		}
		// 压缩在途时 lane 判 busy（Critical #1 同构）：排空必失败，保留积压等下一次时机，
		// 不在此处刷 warn——那是正常状态而非故障，刷了只会淹没真错误。
		if (entry.compacting) {
			this.metrics?.observeQueueOp("drain", "queued", "busy");
			return;
		}
		const q = await this.queuedTriggerItems(lane);
		if (q.status === "read_failed") {
			// 读取失败 ≠ 队列真空：必须与 empty 分开记，否则故障会被误报成「无事发生」。
			this.metrics?.observeQueueOp("drain", "queued", "not_found");
			return;
		}
		const items = q.items;
		if (items.length === 0) {
			this.metrics?.observeQueueOp("drain", "queued", "empty");
			return; // 没有可排空的尾随指令，保留积压等下一次时机。
		}

		// 兜底清理：消费/撤回后 lane 已无此 entryId 的残留 key，避免 queuedEnqueueAt 无限增长。
		const liveIds = new Set(items.map((i) => i.entryId));
		for (const k of entry.queuedEnqueueAt.keys()) {
			if (!liveIds.has(k)) {
				entry.queuedEnqueueAt.delete(k);
				entry.queuedTriggerById.delete(k);
			}
		}

		// P2：新鲜度门禁——steer/followUp 入队超 queueFreshnessMs 仍滞留队列，说明 run 卡了很久
		// （典型 ask_user 超时堆叠）、上下文早已漂移；到 drain 时**绝不静默注入**，改为取消移除 +
		// 记录，让用户重新发指令（治理「23min 前发的 execute 被静默消费」）。
		const now = Date.now();
		const freshMs = this.config.queueFreshnessMs ?? 600_000;
		const fresh: Array<{ entryId: string; kind: string; text: string }> = [];
		for (const it of items) {
			const enq = entry.queuedEnqueueAt.get(it.entryId);
			if (enq !== undefined && now - enq > freshMs) {
				try {
					await lane.cancelQueued(it.entryId, this.context);
				} catch {
					/* 已被消费则忽略 */
				}
				entry.queuedEnqueueAt.delete(it.entryId);
				entry.staleDropped.push({ entryId: it.entryId, text: it.text, enqueuedAt: enq, droppedAt: now });
				const kind = it.kind === "steer" ? "steer" : it.kind === "followUp" ? "followUp" : "queued";
				this.metrics?.observeQueueOp("drain", kind, "stale_dropped");
			} else {
				fresh.push(it);
			}
		}
		if (fresh.length === 0) {
			// 全部过期丢弃：无需开轮，积压已清。逐条 stale_dropped 已在上面记过，
			// 这里再记一条聚合口径（动作级），便于一眼看出「这一轮排空全部被新鲜度门禁拦下」。
			this.metrics?.observeQueueOp("drain", "queued", "stale_dropped");
			return;
		}

		entry.draining = true;
		try {
			// 撤回已入队项，避免「prompt 文案 + inbox 捕获」双发同一句。
			for (const it of fresh) {
				try {
					await lane.cancelQueued(it.entryId, this.context);
				} catch {
					/* 已被消费则忽略 */
				}
			}
			const text = fresh.map((i) => i.text).join("\n");
			// P3-b：本 run 的触发来源取被排空条目的来源（首条为准；未知留 unknown）。
			entry.turnTrigger = entry.queuedTriggerById.get(fresh[0]!.entryId) ?? "unknown";
			const res = await lane.prompt(text, undefined, this.context);
			if (res.ok) {
				entry.queued.clear();
				for (const it of fresh) {
					entry.queuedEnqueueAt.delete(it.entryId);
					entry.queuedTriggerById.delete(it.entryId);
				}
				// 排空送达（缺口 A 的核心信号）：此前成功路径完全无指标 ⇒ 「是否送达」不可观测。
				for (const it of fresh) {
					const kind = it.kind === "steer" ? "steer" : it.kind === "followUp" ? "followUp" : "queued";
					this.metrics?.observeQueueOp("drain", kind, "ok");
				}
				return;
			}
			// 仍忙（压缩在途 / 别的 operation）：把文案补回队列，等下一次时机。
			const msg = describeQueueError(res.error);
			if (/busy|already has an active operation/i.test(msg)) {
				for (const it of fresh) {
					try {
						if (it.kind === "steer") await lane.steer(it.text, undefined, this.context);
						else await lane.followUp(it.text, undefined, this.context);
					} catch {
						/* best-effort */
					}
				}
				for (const it of fresh) {
					const kind = it.kind === "steer" ? "steer" : it.kind === "followUp" ? "followUp" : "queued";
					this.metrics?.observeQueueOp("drain", kind, "busy");
				}
				return;
			}
			console.warn(`[pi-runtime] drain queued messages failed for ${entry.id}: ${msg}`);
			for (const it of fresh) {
				const kind = it.kind === "steer" ? "steer" : it.kind === "followUp" ? "followUp" : "queued";
				this.metrics?.observeQueueOp("drain", kind, "rejected");
			}
		} finally {
			entry.draining = false;
		}
	}

	/** 取 inbox 中待排空的 followUp / steer / nextRun 文案（含 entryId 以便撤回）。 */
	/**
	 * 返回**可区分**的读取结果（缺口 A）：`read_failed` 与「队列真空」必须分开。
	 *
	 * 此前 catch 直接 `return []`，把「lane.watch 读取失败」伪装成「队列里没有东西」——
	 * 两者在调用方眼里完全同形 ⇒ 排空路径上「什么都没发生」既可能是正常空闲、
	 * 也可能是读取故障，**生产上无法区分**（`drain` 指标当时也只覆盖 stale_dropped 一个分支）。
	 */
	private async queuedTriggerItems(
		lane: AgentLane,
	): Promise<
		| { status: "ok"; items: Array<{ entryId: string; kind: string; text: string }> }
		| { status: "read_failed" }
	> {
		try {
			const watcher = await lane.watch(this.context);
			try {
				const queues = (watcher.snapshot.queues ?? []) as Array<{
					entryId: string;
					kind: string;
					type?: string;
					message?: { content?: unknown };
				}>;
				const out: Array<{ entryId: string; kind: string; text: string }> = [];
				for (const q of queues) {
					if (
						(q.kind === "followUp" || q.kind === "steer" || q.kind === "nextRun") &&
						q.type === "message" &&
						q.message
					) {
						const text = extractTextBlocks(q.message);
						if (text) out.push({ entryId: q.entryId, kind: q.kind, text });
					}
				}
				return { status: "ok", items: out };
			} finally {
				watcher.unsubscribe();
			}
		} catch {
			return { status: "read_failed" };
		}
	}

	/**
	 * run 正常结束后的排空检查：用户在跑这段期间插了话，就该接着跑，而不是等用户再发一次。
	 *
	 * 此时 `entry.prompting` 仍为 true（`.finally` 还没跑），所以**不能**在这里把 prompting
	 * 当守卫——那条守卫只配挂在「消息到达的那一刻」（见 `steer`/`followUp` 调用点）。
	 * 撞 busy 的代价仅是本轮没排上：积压留在 vendor inbox，下一次机会接着试。
	 */
	private async drainAfterRun(entry: SessionEntry, lane: AgentLane): Promise<void> {
		await this.drainQueued(entry, lane);
	}

	/**
	 * run 后压缩判定与触发（诊断 F-01：能力齐全、唯独缺失的那一环）。
	 *
	 * vendor 的决策原语（`shouldCompact`）与执行 API（`lane.compact`）都已写好，但 harness
	 * 自己不调前者、pi-runtime 此前也不调后者，于是 `compaction.enabled` 什么都不控制。
	 * 本方法就是那个「谁来问」的角色。
	 *
	 * 刻意 fire-and-forget（不 await 完成）：不为一次摘要调用阻塞用户对下一条消息的响应。
	 * 刻意不重试：每轮 run 至多走到这里一次，失败留给下一轮再判定（Review Focus #3）。
	 * 「每轮至多一次」由调用位置本身保证——只有 run 的**正常完成**分支会走到这里。
	 *
	 * 压缩在途期间会话处于 busy（`entry.compacting`），新 prompt 会被 BusyError 挡掉——
	 * 因为 vendor Lane 同一时刻只容一个 active operation，放行会让请求静默落空（Critical #1）。
	 */
	private async maybeCompact(entry: SessionEntry, lane: AgentLane): Promise<void> {
		// 置位必须是第一条语句（Critical #2）：调用点在 `lane.prompt().then()` 内，同步段会在
		// run 的 `.finally`（清 prompting）之前跑完；一旦把置位挪到某个 await 之后，就会出现
		// 「run 已结束但压缩尚未接管」的空档，请求溜进去后撞 LaneBusy → 用户拿不到回答。
		entry.compacting = true;
		// 压缩也是一次在途操作，同样受看护；复位闸门与进度戳（见 prompt() 的同名注释）。
		entry.stallSettled = false;
		entry.lastProgressAt = Date.now();
		// 截止自上而下覆盖**整条**链路（扫盘 + 摘要），而不只是摘要那一段：任何一环 hanging
		// 都会让本方法永不返回，`entry.compacting` 就永远不清 —— 该会话此后永久 409。
		const bounded = withCancel(this.context);
		const maxWaitMs = this.compactionMaxWaitMs;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const deadline = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => {
				// 双保险：既取消 context（真正掐断摘要的 HTTP 流），也在 await 这一侧设逃生口。
				// 后者不可或缺 —— lane 自身不读 abortSignal，全仓只有一处清理 operation
				// （lane.ts:439），若 vendor 未能 settle，光靠 cancel 仍会把这里吊死。
				bounded.cancel(new Error(`compaction exceeded ${maxWaitMs}ms`));
				resolve("timeout");
			}, maxWaitMs);
		});
		try {
			const outcome = await Promise.race([this.runCompaction(entry, lane, bounded.context), deadline]);
			// outcome 为 undefined 表示压缩已成功发起：ok 由 harness 自己下发的
			// compaction_end(status=completed) 事件计数，这里再计一次会翻倍（Review Focus #4）。
			if (outcome === "timeout") this.metrics?.observeCompactionSkip("timeout");
			else if (outcome) this.metrics?.observeCompactionSkip(outcome);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
			// 会话可能已在压缩期间被回收；布尔位无所谓，清掉即可。
			// try/finally 覆盖整段（含跳过路径），保证不存在「永久 busy」的残留。
			entry.compacting = false;
		}
	}

	/**
	 * 压缩的决策 + 执行体；返回一个 skip 理由，或 `undefined` 表示已成功发起。
	 *
	 * 刻意不重试：失败留给下一轮再判定（Review Focus #3）。
	 */
	private async runCompaction(
		entry: SessionEntry,
		lane: AgentLane,
		context: Context,
	): Promise<CompactionSkipReason | CompactionOutcome | undefined> {
		// 用户按了停止：不再追加一次摘要类 LLM 调用（Review Focus #2）
		if (entry.userAborted) return undefined;
		// 顺序不可省略（Critical #3）：vendor 的 `getLastAssistantUsage` 把**末元素当最新**
		// （compaction.ts:183），而 `lane.findEntries` 缺省 `newestFirst`（lane.ts:1906）——
		// 两者方向相反。原样透传会让多轮会话取到**第一轮**的 usage，contextTokens 恒为几千，
		// 压缩永不触发，而 skips_total{below_threshold} 照常累加（最危险的一类「假修好」）。
		// `stopAtType: "compaction"` 与 vendor acceptCompaction 同构（lane.ts:703）：
		// 只扫到上一个压缩点为止，避免长会话每轮全量读历史。
		// 缺方法的守卫必须在**调用之前**：`lane.findEntries` 为 undefined 时同步抛 TypeError，
		// 链式 `.catch` 接不住，异常会一路穿到调用点变成一行 console.warn —— 指标上什么都不留。
		// 这与 F-01 同构：「看起来没报错、实际从未压缩」，是本次要根治的形态。
		if (typeof lane.findEntries !== "function") return "lane_unavailable";
		const scanned = await lane
			.findEntries({ order: "oldestFirst", stopAtType: "compaction" }, context)
			.then((entries) => ({ ok: true as const, entries }), () => ({ ok: false as const }));
		// 扫盘失败 ≠ 用量没超阈值：合并成一个 label 就等于放弃了「扫盘有没成功」这个信号。
		if (!scanned.ok) return "entries_unavailable";
		// 阈值口径与 harness options 同源（effectiveCompactionSettings，审计 P0-①）：
		// targetRatio 生效时 reserveTokens 由 entry.contextWindow 反推。
		// ⚠️ 有效窗口口径只约束本 hook 路径；vendor 中途自动压缩仍用 model.contextWindow
		// （vendor 只读），删掉本 hook 会让压缩退回 ~96% 才触发（详见 runtime-config 注释）。
		// entry.contextWindow 理论上必有值（create 时必算）；undefined 走原始配置，fail-soft。
		const settings =
			entry.contextWindow === undefined
				? this.config.compaction
				: effectiveCompactionSettings(this.config.compaction, entry.contextWindow);
		const decision = decideCompaction(scanned.entries, entry.contextWindow, settings);
		if (!decision.shouldRun) return decision.skipReason ?? "unknown";
		try {
			// 压缩保留段（Round 2 W2① / 首轮 P2-1）：把画布领域的「必须跨压缩保留」清单喂给
			// vendor 摘要 prompt（compaction.ts:567 拼成 "\n\nAdditional focus: …"）。
			// vendor 模板是为编码助手写的（只要求保留文件路径/函数名/报错），节点 id、待确认态、
			// 用户偏好、工具结论四类在这条默认指令里一个都没有 ⇒ 压完就漂移。
			// 开关语义与 directImages / toolTiering 同构：显式 false 才回退到改动前的 `undefined`。
			//
			// 两层内容（#141 的静态清单 + 本分支的动态状态）：
			// - 动态部分来自 Nest 逐轮填的 `turn.retention`（画布里真正`pending_confirm` 的节点 id），
			//   这是静态清单给不出的真实状态；
			// - `buildRetentionInstructions()` 无状态时返回通用兜底要求，恒非空
			//   （空串会被 vendor 判falsy走原生路径 ⇒ 保留段静默失效而一切看起来正常）。
			// ⚠️ 这里是 run 后的 sweeper 路径；before_compaction hook 路径见 createSession，
			// 两处都要传，否则「有图的会话」走了 hook 分支就漏了保留段。
			const retention =
				this.config.compactionRetention === false
					? undefined
					: {
							customInstructions: `${COMPACTION_RETENTION_INSTRUCTIONS}\n\n${buildRetentionInstructions({
							...entry.turn.retention,
							confirmedPreferences: mergeConfirmedPreferences(
								entry.turn.retention?.confirmedPreferences,
								this.pendingRegistry?.getConfirmedPreferences(entry.canvasSessionId ?? entry.id),
							),
						})}`,
						};
			const res = await lane.compact(retention, context);
			if (res.ok) return undefined; // ok 由事件计，不得在此重复计数
			return classifyCompactionError(res.error);
		} catch (err) {
			// sweeper 抢走句柄等会以异常而非 Result 抛出，同样要归类而非静默。
			return classifyCompactionError(err);
		}
	}

	/**
	 * 中断该会话当前正在跑的 run（用户点「停止」）。
	 * 会话本身保留——用户可以接着发新消息；无活跃 run 时走下方 force 分支
	 * （lane 上确有孤儿 operation ⇒ 返回 true；否则 false，前端按「已断开」提示）。
	 *
	 * abort 联动（2026-09-30-ask-user-blocking）：entry 找到即清理该会话的全部阻塞等待
	 * （防御性——即使 cancelRun 已空，ask_user 挂起的 waitForUser 也要以 aborted 交还，
	 * 否则模型侧永久悬挂）。键 = entry.canvasSessionId（工具域），未提供时回落 entry.id，
	 * 与 toolContext.sessionId 的回落语义一致。
	 *
	 * **force 语义（2026-10-07 生产事故 P0-2）** —— 旧实现首判
	 * `!entry?.cancelRun ⇒ return false`，于是「lane 上还钉着上一个进程留下的孤儿
	 * operation」这一形态下，点「停止」是**空操作**：前端拿到 `{aborted:false}`，
	 * 用户既看不到提示也没法自救 —— 而这正是 LaneBusy 卡死的现场本身。
	 *
	 * force 分支读 lane 的**实时**执行态（`inspectExecution`，不依赖 build 时的快照，
	 * 因此对本进程内新产生的挂死同样有效）拿当前 operationId，先 `requestAbort` 标记
	 * cancel_requested，再 `drive` 一次让 vendor 走
	 * `reconcileOperation → recoverCancelledAssistantEffect` 把它结算掉：既取消、又释放锁。
	 *
	 * 保持 fail-soft：force 分支任何异常都只 warn 并返回 false，绝不让「停止」变成 500。
	 *
	 * ⭐ **2026-10-20：返回被 abort 吐回的队列内容**（`recovered`）。
	 * vendor 的 `requestOperationAbort`（`harness/runtime/lane.ts:1047-1089`）在中止时会把
	 * inbox 里的 steer/followUp **移除并删除其 pending entry**，但把内容经
	 * `AbortRequestResult.steer/followUp` 返给调用方 —— 上游 coding-agent 的 `clearQueue()`
	 * 就是拿它把队列内容放回编辑器的。我们此前**丢弃**了该返回值 ⇒ 用户插队的消息在
	 * 孤儿/看护结算路径上**静默消失**。现在原样透出，由上层决定怎么还给用户。
	 */
	async abort(threadKey: string): Promise<{ aborted: boolean; recovered: RecoveredQueueItem[] }> {
		const entry = this.sessions.get(toSessionKey(threadKey));
		if (entry) this.pendingRegistry?.abortAll(entry.canvasSessionId ?? entry.id);
		if (!entry) return { aborted: false, recovered: [] };
		if (entry.cancelRun) {
			entry.userAborted = true;
			entry.cancelRun("user_cancel");
			entry.cancelRun = undefined;
			// ⚠️ 正常取消走 context cancel（`entry.cancelRun`），**不走** vendor 的
			// `requestOperationAbort` ⇒ 队列内容不会被移除，这里也就没有可吐回的。
			// 只有 force 分支（lane 上钉着孤儿 operation）会真删 inbox。
			return { aborted: true, recovered: [] };
		}
		return await this.forceSettleLaneOperation(entry);
	}


	/**
	 * force 分支：lane 上确有孤儿 operation 时结算它并返回 true；没有则返回 false
	 * （= 真没东西可停，语义与旧实现一致，前端提示「后台可能仍在收尾」）。
	 *
	 * ⭐ 同时回收被 abort 吐回的队列内容（见 `abort()` 的说明）：`requestAbort` 的返回值
	 * 里有 `steer`/`followUp` 两组消息，此前被丢弃 ⇒ 用户插队的消息静默消失。
	 */
	private async forceSettleLaneOperation(
		entry: SessionEntry,
	): Promise<{ aborted: boolean; recovered: RecoveredQueueItem[] }> {
		try {
			const lane = await entry.harness.lane(MAIN_LANE, this.context);
			const execution = await lane.inspectExecution(this.context);
			const current = execution.current;
			if (!current) return { aborted: false, recovered: [] };
			const abortResult = await lane.requestAbort(current.id, this.context);
			const recovered = abortResult.ok
				? toRecoveredQueueItems(abortResult.value.steer, abortResult.value.followUp)
				: [];
			const result = await lane.drive({ operationId: current.id }, this.context);
			if (!result.ok) {
				console.warn(
					`[pi-runtime] force abort could not settle orphan: session=${entry.id} ` +
						`operation=${current.id} error=${String(result.error)}`,
				);
				return { aborted: false, recovered };
			}
			if (recovered.length > 0) {
				// 队列内容被 vendor 移除了 ⇒ 必须让上层知道，否则用户的消息凭空消失
				console.warn(
					`[pi-runtime] force abort recovered ${recovered.length} queued message(s): ` +
						`session=${entry.id} operation=${current.id}`,
				);
				this.metrics?.observeQueueOp("abort", "queued", "recovered");
			}
			console.warn(
				`[pi-runtime] force abort settled orphan operation: session=${entry.id} ` +
					`operation=${current.id} kind=${current.kind} outcome=${result.value.kind}`,
			);
			return { aborted: true, recovered };
		} catch (err) {
			console.warn(
				`[pi-runtime] force abort threw (fail-soft): session=${entry.id}: ` +
					`${err instanceof Error ? err.message : String(err)}`,
			);
			return { aborted: false, recovered: [] };
		}
	}

	/** index.ts 装配用（构造签名长，避免位置参数漂移）。 */
	setPendingRegistry(registry: PendingToolRegistry): void {
		this.pendingRegistry = registry;
	}

	/**
	 * ③ 重跑：后端线程截断（与 WorkBuddy「编辑并重发」一致）。
	 *
	 * 以 `atEntryId` 为切点，从来源会话 fork 出一条**新**分支会话：目标消息及其之后全部
	 * 丢弃（`position: "before"`），新 run 从切点父节点续写。来源会话磁盘/内存均不动。
	 *
	 * 关键不变量（踩过双重哈希的坑）：
	 *   - 返回给调用方的 `newKey` 是**原始** threadKey（`<来源>__fork_<uuid>`），Nest 后续
	 *     以它作为 threadId → pi-runtime 内部 `toSessionKey(newKey)` 得到与本方法注册时
	 *     完全一致的内存键。绝不可把已哈希的键回传，否则二次哈希后会话对不上。
	 *   - forkedSession 已在 `source.repo` 内打开，故 `build` 走 `existingFs` 分支直接挂
	 *     harness，不重建磁盘、不重复 open（避免 "Session is already open"）。
	 *   - 沿用来源 `identity`/`staticPrompt`/`canvasSessionId`，保证分支与原对话同模型、同系统上下文。
	 */
	async fork(
		threadKey: string,
		atEntryId: string,
	): Promise<{ newKey: string; newSessionId: string }> {
		const source = this.require(threadKey);
		// 正在跑 run 的会话不允许 fork（fork 会读 source 快照，串台风险 fail-closed）。
		if (source.prompting) throw new BusyError(source.id);
		// 压缩在途也不允许：压缩会改写会话条目（截断 + 写摘要），此刻 fork 可能拷到中间态。
		if (source.compacting) throw new BusyError(source.id, "compacting");
		if (!source.session || !source.sessionMeta) {
			throw new Error(`session ${source.id} missing underlying session snapshot; cannot fork`);
		}
		// 先校验目标 entry 确实存在（main 分支上）。用底层句柄自查，不依赖 vendored 的
		// 英文报错文案 —— 不存在统一映射 400（WorkBuddy「重跑」要求 branchFromEntryId 有效）。
		const target = await source.session
			.getEntry(atEntryId, this.context)
			.catch(() => undefined);
		if (!target) throw new ForkTargetUnknownError(source.id, atEntryId);

		const forkedSession = await source.repo.fork(
			source.sessionMeta,
			{ scope: "branch", branch: MAIN_LANE, entryId: atEntryId, position: "before" },
			this.context,
		);
		const newSessionId = forkedSession.metadata.id;
		const rawNewKey = `${threadKey}__fork_${newSessionId}`;
		const internalKey = toSessionKey(rawNewKey);
		// 复用来源 env/repo（forkedSession 已在其中打开），直接挂 harness，不重建磁盘。
		await this.build(
			internalKey,
			{
				systemPrompt: source.basePrompt,
				workingDir: source.sessionMeta.cwd,
				canvasSessionId: source.canvasSessionId,
				userId: source.userId,
				thinkingLevel: source.thinkingLevel,
			},
			source.models,
			source.model,
			source.identity,
			{ env: source.env, repo: source.repo, session: forkedSession },
		);
		return { newKey: rawNewKey, newSessionId };
	}

	/**
	 * C4：运行一个只读 Explore 子代理（spec docs/superpowers/specs/2026-10-10-c4-subagent-design.md
	 * §3.1/§3.2/§3.4）。fork 主会话全量历史 → 白名单 ensemble 建 sub entry → 同步 await
	 * lane.prompt（三重硬边界内）→ 提取最终报告 → 清理。
	 *
	 * 与公共 fork() 的唯一语义分歧：**不检查 source.prompting**——spawn 本就发生在主 run
	 * 进行中的工具执行内；vendor fork 读快照 + fresh idle lane（session/types.ts ForkOptions），
	 * 串台风险不成立（公共 fork 的守卫是产品级 fail-closed，非 vendor 限制）。
	 *
	 * ⚠️ 清理铁律：sub entry 结束只 `sessions.delete` + `harness.close`——**绝不**
	 * releaseHandles（其 env/repo 与来源会话共享，误清 = 主会话瘫痪）。
	 */
	async runSubagent(
		piSessionKey: string,
		task: string,
		opts?: SubagentRunOpts,
	): Promise<SubagentOutcome> {
		const t0 = Date.now();
		// 双形态查找：toolContext 传的 piSessionKey 就是 sessions map key（本就是映射产物），
		// 而 require() 的 toSessionKey **非幂等**（每次追加 -<sha8>），对已映射键二次调用必
		// NotFound（集成测试实锤：spawn 嵌在主 run 内时 100% 复现）。优先精确键，回落原始
		// threadKey 映射（外部直调/测试传入未映射形态）。
		const source =
			this.sessions.get(piSessionKey) ?? this.sessions.get(toSessionKey(piSessionKey));
		if (!source) throw new NotFoundError(piSessionKey);
		if (!source.session || !source.sessionMeta) {
			throw new Error(`session ${source.id} missing underlying session snapshot; cannot spawn subagent`);
		}
		// I3（评审）：硬边界覆盖 fork/build 段——计时器从 fork 之前起跳（原来只盖 lane.prompt）。
		// fork 传 run.context：超时/外部取消能让 fork 本身 fail-fast；build 内部走 this.context
		// 不可中断（纯本地磁盘操作、无 LLM/网络等待），若 build 结束时已超时，直接短路返回，
		// 不再进入 prompt。残余暴露面 = build 自身挂死（本地 IO，风险极低）。
		const run = withCancel(this.context);
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			run.cancel();
		}, subagentTimeoutMs(opts?.profile ?? "explore", opts?.timeoutMs));
		// I2（评审）：主 run「停止」传播——spawn 工具透传 chordCtx.abortSignal，这里联动
		// run.cancel。用户中止的子 run 归类 failed（诚实语义：非完成非超时非超限）。
		const onAbort = () => run.cancel();
		opts?.signal?.addEventListener("abort", onAbort, { once: true });
		let subKey: string | undefined;
		try {
			// P2（spec 2026-11-15 §6）：干净子会话——不 fork 全量历史（fork 的 ForkOptions 无清空 transcript
			// 选项，子代理会继承主 run 的 skill/spawn hint/collect 纪律，撞白名单 unavailable）。
			// build() 不传 session ⇒ repo.create 建全新空 session；canvasSessionId / models / model /
			// identity 沿用来源身份与画布指针，storeScopeKey 用子键（build 内 subagentTools 分支已隔离）。
			try {
				subKey = toSessionKey(`${source.id}__sub_${randomUUID()}`);
				await this.build(
					subKey,
					{
						systemPrompt: subagentSystemPrompt(opts?.profile ?? "explore"),
						workingDir: source.sessionMeta.cwd,
						canvasSessionId: source.canvasSessionId,
						userId: source.userId,
						thinkingLevel: source.thinkingLevel,
						subagentTools: true,
						subagentProfile: opts?.profile ?? "explore",
						turnBudgetLimit: subagentTurnBudget(opts?.profile ?? "explore"),
					},
					source.models,
					source.model,
					source.identity,
					{ env: source.env, repo: source.repo }, // 关键：不传 session ⇒ repo.create 全新空会话
				);
			} catch (err) {
				if (timedOut) return { report: "", turns: 0, durationMs: Date.now() - t0, status: "timeout" };
				throw err;
			}
			const sub = this.sessions.get(subKey);
			if (!sub) throw new Error(`subagent entry ${subKey} missing after build`);
			sub.prompting = true; // 防其他入口（prompt/steer/followUp）误用子会话
			if (timedOut) {
				return { report: "", turns: 0, durationMs: Date.now() - t0, status: "timeout" };
			}
			const lane = await sub.harness.lane(MAIN_LANE, this.context);
			// P2：干净 session 的 config.tools 已是白名单子集（build 的 subagentTools 分支只注册
			// 白名单），activeToolNames 初始亦为白名单——这里 setActiveTools 是幂等保险：
			// 防 vendor 从盘上还原的 lane config 残留非白名单 activeToolNames 触发
			// configured_tools_unavailable。落在子会话自己的存储上，不触碰主会话。
			if (sub.subagentToolNames) {
				await lane.setActiveTools(sub.subagentToolNames, this.context);
			}
			sub.cancelRun = run.cancel;
			sub.userAborted = false;
			let result: { ok: boolean; value?: { status?: string; error?: unknown }; error?: unknown };
			try {
				result = (await lane.prompt(task, undefined, run.context)) as {
					ok: boolean;
					value?: { status?: string; error?: unknown };
					error?: unknown;
				};
			} catch (err) {
				// 预算硬停（turnBudgetHardStop）/ 超时 / 外部取消都经 cancel(run.context) 表达，
				// vendor 对在途 run 以 throw AbortError 结束（主链路 prompt() 的 catch
				// userAborted 同款语义）。按可见状态归类，绝不外抛——SubagentCoordinator
				// 契约：promise 永不 reject，失败兜底转 failed outcome（settled/timedOut
				// 检查在其前，budget_exceeded / timeout 优先级不受影响）。
				result = { ok: false, error: err };
			}
			// ⚠️ result.ok 只是 vendor 的信封（operation 跑到终态），**run 真实状态在
			// result.value.status**（TerminalStatus：completed/declined/aborted/failed）——
			// configured_tools_unavailable 等配置失败也是 ok:true + status:"failed"，把信封
			// ok 当 run 成功会把失败静默报成 completed（探针实锤）。
			const outcome = result.ok
				? (result.value ?? {})
				: { status: "failed", error: result.error };
			const turns = sub.turnBudget.count;
			const durationMs = Date.now() - t0;
			// 刀B（spec 2026-11-14-subagent-contract-d2-nonblock-design.md §4.3）：截断不再静默——
			// applyReportTruncation（gate/subagent.ts）唯一实现点：原文超限置 truncated（additive）。
			// P3：报告提取返回 { report, partial }——断流（尾部 toolCall 无 synthesis / 开场白被当报告）
			// 标 partial，避免半截结论被主 run 当成功 synthesis（spec 2026-11-15 §7.1）。
			const { report: rawReport, partial } = await this.extractSubagentReport(lane);
			const { report, truncated } = applyReportTruncation(rawReport);
			this.metrics?.observeSubagentReport(
				partial ? (report ? "partial" : "empty") : "synthesis",
			);
			// 状态判定优先级：预算超限（settled 闸是权威信号——forceSettle 会把 run 折叠成
			// 正常结算的 completed，run status 不可信）> 超时（我们 cancel）> 断流升级 > run 终态 > 其他失败。
			// P3 D3（spec §7.2）：vendor 报 completed 但报告断流（partial，无 synthesis）⇒ 升级为
			// stream_interrupted——与真 completed 区分；timeout/budget 有独立权威信号，不被覆盖。
			if (sub.turnBudget.settled) {
				return { report, turns, durationMs, status: "budget_exceeded", truncated, partial };
			}
			if (timedOut) {
				return { report, turns, durationMs, status: "timeout", truncated, partial };
			}
			if (outcome.status === "completed") {
				return {
					report,
					turns,
					durationMs,
					status: partial ? "stream_interrupted" : "completed",
					truncated,
					partial,
				};
			}
			return { report, turns, durationMs, status: "failed", truncated, partial };
		} finally {
			clearTimeout(timer);
			opts?.signal?.removeEventListener("abort", onAbort);
			// 清理铁律：只摘内存 + 关子 harness；绝不 releaseHandles（env/repo 共享）。
			// fork/build 抛错（subKey 未定）时无 entry 可摘，同样安全。
			if (subKey) {
				const sub = this.sessions.get(subKey);
				this.sessions.delete(subKey);
				if (sub) await sub.harness.close(this.context).catch(() => {});
			}
		}
	}

	/** P3（spec 2026-11-15 §7.1）子 run 报告提取：取最新有实质内容的 assistant 文本为 synthesis；
	 *  断流（尾部 toolCall/toolResult 无后续 synthesis，或最新文本是开场白/过渡话术）标 partial，
	 *  且报告不取该过渡话术——避免 provider 断流时开场白被当最终报告落账（生产事故 L3 根因）。 */
	private async extractSubagentReport(
		lane: AgentLane,
	): Promise<{ report: string; partial: boolean }> {
		const entries = await lane
			.findEntries({ order: "newestFirst" }, this.context)
			.then((v) => (Array.isArray(v) ? v : []), () => []);
		const assistantTexts: string[] = [];
		let sawToolTail = false;
		for (const e of entries) {
			const entry = e as {
				role?: string;
				content?: unknown;
				message?: { role?: string; content?: unknown };
			} | null;
			if (!entry) continue;
			const role = entry.message?.role ?? entry.role;
			// newestFirst：数组首条最新。若最新条目是 toolResult 且此前无 assistant 文本 ⇒ 尾部工具流（断流信号）。
			if (role === "toolResult" && !sawToolTail && assistantTexts.length === 0) sawToolTail = true;
			if (role !== "assistant") continue;
			const content = entry.message?.content ?? entry.content;
			const text = Array.isArray(content)
				? content
						.filter((p) => (p as { type?: string })?.type === "text")
						.map((p) => (p as { text?: string })?.text ?? "")
						.join("\n")
				: typeof content === "string"
					? content
					: "";
			if (text.trim()) assistantTexts.push(text.trim());
		}
		if (assistantTexts.length === 0) return { report: "", partial: true };
		// 最新一条 assistant 文本即候选 synthesis（newestFirst ⇒ assistantTexts[0] 最新）。
		const newest = assistantTexts[0]!;
		// 最小启发式（spec §7.1）：短文本 + 过渡词开头 = 开场白/过渡话术，不是结论。
		const looksLikeTransition =
			newest.length < 40 && /^(我来|我先|好的|收到|让我|后台)/.test(newest);
		if (looksLikeTransition && (assistantTexts.length === 1 || sawToolTail)) {
			return { report: "", partial: true };
		}
		return { report: newest, partial: false };
	}

	async remove(threadKey: string): Promise<boolean> {
		const key = toSessionKey(threadKey);
		if (this.sessions.has(key)) {
			await this.destroy(key);
			return true;
		}
		// 删除级联（spec 2026-11-29-session-lifecycle-cleanup-design §1）：内存 miss
		// （runtime 重启 / TTL 驱逐后）回落删磁盘目录——否则 UI 删会话后残留
		// 360MB 级 transcript 且重启窗内 DELETE 404，残留永久无法经 API 清理。
		// 安全性：键经 toSessionKey 确定性派生（sanitize + sha256 后缀，见 §4 判据），
		// 无遍历无通配，端点在服务间网络边界内。
		const dir = join(this.config.dataRoot, key);
		if (existsSync(dir)) {
			await rm(dir, { recursive: true, force: true }).catch(() => {});
			return true;
		}
		return false;
	}

	/** seq 由本方法独占分配；调用方只提供无 seq 的事件骨架。 */
	private dispatch(entry: SessionEntry, event: Omit<NormalizedEvent, "seq">): void {
		// 与 `seq` 同层打戳：事件自带 runId 优先（vendor 只在少数事件上带），
		// 否则落回「当前在跑的 run」。放在 dispatch 而不是每个调用点，是为了让
		// waiting_user / recovery / activity 这些**宿主侧合成事件**也拿到身份——
		// 它们同样属于当前 run，缺了会让下游的账本出现「无归属段」。
		const withSeq = { ...event, seq: entry.nextSeq++, runId: event.runId ?? entry.currentRunId };
		entry.buffer.push(withSeq);
		if (entry.buffer.length > BUFFER_LIMIT) {
			const dropped = entry.buffer.shift();
			// 记下被淘汰的最早 seq（T1）：不记的话，subscribe 无法区分
			// 「afterSeq 早于 buffer 起点」与「只是没有更早事件」这两种情况。
			if (dropped) entry.droppedFromSeq = dropped.seq + 1;
		}
		// P2：结构性事件落 journal（message_update 除外——每 token 一条，写放大）。
		// append 内部 200ms 节流 + 写失败只 warn：不阻断广播、不改变 dispatch 同步语义。
		if (entry.journal && isJournalable(withSeq.type)) {
			entry.journal.append({ seq: withSeq.seq, event: withSeq });
		}
		for (const listener of entry.listeners) {
			try {
				listener(withSeq);
			} catch {
				// 单个订阅者异常不阻断其他订阅者（对齐 HarnessEventBus 的隔离语义）
			}
		}
	}

	private require(threadKey: string): SessionEntry {
		const entry = this.sessions.get(toSessionKey(threadKey));
		if (!entry) throw new NotFoundError(threadKey);
		return entry;
	}
/** 工具分层（审计 P0-④，懒计算一次）：官方模式两件套 registered / activeToolNames。 */
	private toolEnsemble?: ReturnType<typeof buildToolEnsemble>;
	private getToolEnsemble(): ReturnType<typeof buildToolEnsemble> {
		if (!this.toolEnsemble) {
			// 构造入参类型是 AgentHarnessTool（无 tier 字段），生产链路传入的全部是
			// LnkpiTool（tools/config.ts 组装）；此处按 name 分档，字段消费只到 name/description。
			// 搜索语义观测（hit/miss/empty + 激活数）→ metrics；无 metrics 实例则不打点。
			this.toolEnsemble = buildToolEnsemble(
				[...this.tools, ...(this.skills?.tools ?? [])] as LnkpiTool[],
				this.config.toolTiering ?? true,
				this.metrics
					? (outcome, activated, gatePending) =>
							this.metrics!.observeToolSearch(outcome, activated, gatePending)
					: undefined,
			);
		}
		return this.toolEnsemble;
	}

	/**
	 * 门禁声明集还原的 **base 权威面**（装配期常驻全集，含 gated 写工具）。
	 *
	 * 与 `healToolsetOnResume` 的 base 参数**同源**（同一个 getToolEnsemble 快照）——
	 * 两处口径必须一致，否则声明集会在「resume 治愈」与「execute 还原」两条路径间
	 * 反复漂移（spec 2026-12-12-gate-toolset-restore-rootfix-design.md §3-L0）。
	 * public：index.ts 的 plan-gate wiring 注入需要（还原目标集的权威面来源）。
	 */
	getBaseToolNames(): readonly string[] {
		return this.getToolEnsemble().activeToolNames;
	}
}

export class ConflictError extends Error {
	constructor(id: string) {
		super(`session exists: ${id}`);
	}
}

export class NotFoundError extends Error {
	constructor(id: string) {
		super(`session not found: ${id}`);
	}
}

/** 队列入参非法（空文本等）：路由层映射 400，不进 503 混淆「下游不可用」。 */
export class InvalidInputError extends Error {
	constructor(message: string) {
		super(message);
	}
}

/**
 * 磁盘 transcript 超过 maxResumeBytes：路由层映射 413（OOM 止血，2026-11-29）。
 * 上游 JsonlStorage.openV4 会整文件读入 + 逐行 parse；345MB 会话直接撑爆 V8 堆。
 * 在 repo.open 前 stat 拦截，绝不读文件、不 parse——用明确的可执行错误代替进程崩溃。
 */
export class SessionTooLargeError extends Error {
	readonly bytes: number;
	readonly limit: number;
	constructor(path: string, bytes: number, limit: number) {
		super(
			`session transcript too large (${bytes} bytes exceeds ${limit}): ${path}. ` +
				`Use a new session or ask an admin to archive this one.`,
		);
		this.name = "SessionTooLargeError";
		this.bytes = bytes;
		this.limit = limit;
	}
}

/** vendor 拒绝入队（Closed / InvalidMessage 等）：路由层按上游错误映射 503。 */
export class QueueRejectedError extends Error {
	constructor(id: string, detail: string) {
		super(`queue rejected (${detail}): ${id}`);
	}
}

/**
 * vendor `Result` 的 err 侧宽松取值。
 *
 * `lane.steer()` / `lane.followUp()` 返回的是 Result 而非抛异常，错误既可能是
 * `{_tag:"err", error: Error}`，也可能是裸字符串文案。这里逐个兜住，避免只处理一种形态
 * 导致另 50% 的情况退化成 "[object Object]" 的可观测性黑洞（历史教训：静默吞异常会让
 * 「插话没生效」这种事永远查不到）。
 */
function describeQueueError(err: unknown): string {
	const shaped = err as { message?: string; error?: unknown } | undefined;
	const inner = shaped?.error;
	if (inner instanceof Error) return inner.message;
	if (typeof inner === "string" && inner) return inner;
	return shaped?.message ?? String(err);
}

/** 同键并发 prompt：会话常驻后同一 harness 上两个 run 会交错，一律拒绝（路由层映射 409）。 */
export class BusyError extends Error {
	readonly reason: "running" | "compacting";

	constructor(id: string, reason: "running" | "compacting" = "running") {
		super(`session busy (${reason}): ${id}`);
		this.reason = reason;
	}
}

/** ③ 重跑：fork 切点 entry 在来源会话 main 分支上不存在（路由层映射 400）。 */
export class ForkTargetUnknownError extends Error {
	constructor(sessionId: string, entryId: string) {
		super(`fork target entry ${entryId} not found in session ${sessionId}`);
	}
}
