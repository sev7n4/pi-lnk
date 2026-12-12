/**
 * C3 Plan 确认门状态模块（spec docs/superpowers/specs/2026-10-10-plan-gate-design.md §3.1/§3.3）。
 * 会话级状态：pending（方案待确认/仅保留 → 拦写）+ executedThisRun（followUp 调度信号）。
 * 键域 = canvasSessionId ?? pi 会话键（propose_plan 的 tc.sessionId、index.ts 钩子的
 * manager.getCanvasSessionId(key) ?? key、session-manager 播种的 todoKey 三方同一公式）。
 * 模块级单例（tools/todo.ts store 同款先例）+ LRU 上限防泄漏。
 * 语义铁律（spec §3.1）：execute 是唯一解锁路径；refine/keep/timeout/aborted 全部 fail-closed
 * 保持拦写；pending 不因新用户轮自动清空（确认前绝不执行）。
 */
// B-2 一等账本条目读取（plan 2026-11-16-b2-task-contract-custom-entry-plan.md §3-D3）。
// task-state 只依赖 tools/acceptance，无循环。
import { readTaskEntry } from "../tools/task-state.js";

export type PlanDecision = "execute" | "refine" | "keep" | "timeout" | "aborted";

const PLAN_DECISION_SET: ReadonlySet<string> = new Set([
	"execute",
	"refine",
	"keep",
	"timeout",
	"aborted",
]);

interface PlanSessionState {
	pending: boolean;
	executedThisRun: boolean;
	/** B-1 门禁态声明集收缩（plan 2026-11-16-b1-gate-toolset-narrow-plan.md）：会话 lane
	 *  当前是否处于「gated 写工具已从 declared set 移除」状态 + 被移除名单（还原合并加回用）。
	 *  还原一律 getActiveTools 现算差分 + 本名单合并，不持跨会话快照（fork 陷阱，plan D3）。 */
	toolsetNarrowed: boolean;
	narrowedRemoved: string[];
	/** L0（spec 2026-12-12-gate-toolset-restore-rootfix-design.md §3-L0）：最近一次还原
	 *  加回的工具名（**一次性信号**）。披露层据此对称注入「已恢复」——上游 plan-mode
	 *  extension 的 `[EXECUTING PLAN - Full tool access enabled]` 对称披露的同款载体。
	 *  undefined = 无待播报的恢复事件；消费即清（防每轮重复注入膨胀上下文）。 */
	restoredTools?: string[];
	/** L0：曾发生过窄化（记账位）。还原时读即清——用于区分「本次还原值得播报」
	 *  （曾被门禁摘过工具）与「纯读会话本来就无 gated 工具」（后者不是恢复事件）。 */
	everNarrowed: boolean;
	/**
	 * L1（spec 2026-12-13-gate-before-tool-only-design.md）：**门禁解除**一次性信号。
	 *
	 * L1 下工具**从未被移除**（声明集恒定）⇒ 旧的「已恢复工具」信号（`restoredTools`）
	 * 恒不产生 ⇒ 模型在 execute 之后收不到任何「现在可以写了」的告知 ⇒ 会继续守着
	 * 「写工具被挡住」的旧认知绕路。故本信号承载**门禁状态翻转**这一事实。
	 *
	 * 置位点唯一：`markPlanDecision(key, "execute")`（execute 是**唯一**解锁路径）。
	 * `seedPlanState`（resume 播种）**不**置位——那是跨 run 播种，不是「用户刚确认」。
	 */
	unblocked?: boolean;
}

const store = new Map<string, PlanSessionState>();
const STORE_CAP = 1000;

function stateFor(key: string): PlanSessionState {
	let s = store.get(key);
	if (!s) {
		s = { pending: false, executedThisRun: false, toolsetNarrowed: false, narrowedRemoved: [], everNarrowed: false };
		store.set(key, s);
		if (store.size > STORE_CAP) {
			const first = store.keys().next().value;
			if (first !== undefined && first !== key) store.delete(first);
		}
	}
	return s;
}

export function isPlanPending(key: string): boolean {
	return stateFor(key).pending;
}

export function markPlanDecision(key: string, decision: PlanDecision): void {
	const s = stateFor(key);
	if (decision === "execute") {
		s.pending = false;
		s.executedThisRun = true;
		// L1：门禁解除信号——execute 是唯一解锁路径 ⇒ 此处是唯一置位点。
		// 披露层据此对称告知模型「门禁已解除，现在可以直接调用」。
		s.unblocked = true;
	} else {
		s.pending = true;
	}
}

/**
 * L1：消费「门禁解除」一次性信号。返回 false = 无待播报事件。
 * 消费即清（防每轮重复注入膨胀上下文）。
 */
export function consumeUnblockSignal(key: string): boolean {
	const s = stateFor(key);
	if (!s.unblocked) return false;
	s.unblocked = false;
	return true;
}

export function seedPlanState(key: string, decision: PlanDecision): void {
	const s = stateFor(key);
	s.pending = decision !== "execute";
	s.executedThisRun = false; // 播种的是跨 run 终态，run 内信号无从恢复
}

export function consumePlanExecutionSignal(key: string): boolean {
	const s = stateFor(key);
	if (!s.executedThisRun) return false;
	s.executedThisRun = false;
	return true;
}

export function clearPlanRunFlag(key: string): void {
	stateFor(key).executedThisRun = false;
}

export function resetPlanState(key: string): void {
	store.delete(key);
}

/**
 * B-1 声明集收缩记账（plan §2-D1）：收缩/还原完成后由 wiring 回写；
 *  before_run/after_tool 幂等判定读这里。removed 传 undefined = 保持原名单（只翻状态位）。
 *
 * ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md）：**仅窄化回滚态使用**。
 * L1 默认（`PI_RUNTIME_PLAN_TOOLSET_NARROW=off`）下动态窄化路径不可达 ⇒ 本记账恒空。
 */
export function setToolsetNarrow(key: string, narrowed: boolean, removed?: string[]): void {
	const s = stateFor(key);
	s.toolsetNarrowed = narrowed;
	if (narrowed) s.everNarrowed = true;
	if (removed !== undefined) s.narrowedRemoved = removed;
}

export function getToolsetNarrow(
	key: string,
): { narrowed: boolean; removed: string[] } {
	const s = stateFor(key);
	return { narrowed: s.toolsetNarrowed, removed: s.narrowedRemoved };
}

/**
 * L0：只翻「已窄化」状态位，**保留**原摘除名单。
 *
 * 缺陷背景（spec 2026-12-12 §3-L0，生产会话 cmx78m7kg05aoo801dvkuqlsm）：
 * 窄化分支在「当前集已无 gated 工具」时走 `setToolsetNarrow(key, true, [])`，
 * 用**空名单覆盖**了已有的有效摘除记账。两种语义被混为一谈——
 * ①「纯读会话（本就无 gated 工具）」与 ②「已窄化过（gated 已摘、无需再摘）」。
 * ②必须保留原名单，否则后续 execute 的还原退化为空转写回 ⇒ 写工具永久不可见
 * （生产 seq=11732 覆写 → seq=12520 空转）。
 *
 * 本函数是②的**唯一正确表达**：状态位翻 true，名单原样保留。
 */
export function markToolsetNarrowed(key: string): void {
	const s = stateFor(key);
	s.toolsetNarrowed = true;
	s.everNarrowed = true;
}

/**
 * L0/L2：读即清「曾窄化过」标志。用于判定本次还原是否属于「门禁摘过工具后的恢复」
 * ——纯读会话（本就无 gated 工具）读 false ⇒ 不播报恢复事件（避免噪音）。
 */
export function consumeEverNarrowed(key: string): boolean {
	const s = stateFor(key);
	const was = s.everNarrowed;
	s.everNarrowed = false;
	return was;
}

/**
 * L0/L2：登记一次「已还原」事件（加回了哪些工具），供披露层对称播报。
 * 与窄化记账互不干扰——**不**动 narrowedRemoved（还原后名单已无意义）。
 */
export function markToolsetRestored(key: string, tools: readonly string[]): void {
	stateFor(key).restoredTools = [...tools];
}

/**
 * L2：消费「已还原」一次性信号。返回 undefined = 无待播报事件。
 * 消费即清：披露层注入一次即可，长会话不因每轮重复注入而膨胀上下文。
 */
export function consumeRestoreSignal(
	key: string,
): { tools: string[] } | undefined {
	const s = stateFor(key);
	if (s.restoredTools === undefined) return undefined;
	const tools = s.restoredTools;
	s.restoredTools = undefined;
	return { tools };
}

/** 拦截判定：planPending 且 tier ∈ gated 且未豁免。tier 未知（注册表外工具）放行——
 * 收紧未知面属二线防线，plan-gate 只管「已注册的写类工具」。 */
export const PLAN_GATED_TIERS: ReadonlySet<string> = new Set(["gen", "destructive", "graph_batch", "write_light"]);
// P4 豁免（#841 F5，2026-11-14 落地）：调研是 plan 的输入而非写操作——子代理白名单
// 物理只读（gate/subagent.ts SUBAGENT_TOOL_WHITELIST），plan 期豁免无副作用面。
export const PLAN_EXEMPT_TOOLS: ReadonlySet<string> = new Set(["todo_write", "spawn_subagent"]);

export function shouldBlockForPlan(toolName: string, tier: string | undefined, key: string): boolean {
	if (!isPlanPending(key)) return false;
	if (PLAN_EXEMPT_TOOLS.has(toolName)) return false;
	return PLAN_GATED_TIERS.has(tier ?? "");
}

/**
 * L1：`before_tool` 阻断的 reason code（spec 2026-12-13-gate-before-tool-only-design.md §8）。
 *
 * 措辞纪律（对齐 Claude Code reason code 范式，E7）：
 * ① **说清为何被拒**——门禁在，工具被挡住；
 * ② **说清工具还在不在**——L1 常态下工具**仍在模型列表**（并未被移除）；
 * ③ **说清如何恢复**——等用户点「开始执行」或重新 propose_plan；
 * ④ **承诺恢复时告知**——避免模型守着失效认知绕路。
 *
 * ⭐ 必须按 `narrowed` 分支：窄化回滚态下工具**确实**被物理摘除 ⇒ 若也说「仍在列表」就是**说谎**
 * （模型会去找一个它其实调不到的工具）。禁造数：不得出现任何编造的次数。
 */
export function planGateBlockReason(opts: { narrowed: boolean }): string {
	if (opts.narrowed) {
		return (
			"方案待用户确认：写画布与生成类工具当前被门禁挡住" +
			"（它们已被临时从你的可用工具列表移除，确认后会重新出现）。" +
			"请等待用户在确认卡点点「开始执行」，或重新 propose_plan 提交方案征求确认；" +
			"确认后会在此告知你。"
		);
	}
	return (
		"方案待用户确认：写画布与生成类工具当前被门禁挡住" +
		"（工具仍在你的可用工具列表里，只是此刻调用会被拒绝，确认后即可直接调用）。" +
		"请等待用户在确认卡点点「开始执行」，或重新 propose_plan 提交方案征求确认；" +
		"确认后会在此告知你。"
	);
}

/** transcript 反向扫描最后一条 propose_plan 的 decision。
 * B-2 起两源并存、**最新条目胜出**（plan 2026-11-16-b2-task-contract-custom-entry-plan.md §3-D3）：
 * ① 首选源：custom entry（customType "lnkpi.task"，kind="plan"，v===1）；
 * ② fallback：toolResult details 副作用（防御式解析：2026-10-09 生产 probe 实测形态为
 *    message 包裹层，保留官方同构顶层形态兼容，观察期后退役）。两源不一致触发 onMismatch。 */
export function pickLatestPlanDecision(
	entries: readonly unknown[],
	opts?: { onMismatch?: () => void },
): PlanDecision | undefined {
	let customHit: PlanDecision | undefined;
	let fallbackHit: PlanDecision | undefined;
	let customHitIndex = -1;
	let fallbackHitIndex = -1;
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i];
		if (!e) continue;
		// ① 一等源（custom entry）
		const task = readTaskEntry(e);
		if (task && task.kind === "plan" && PLAN_DECISION_SET.has(task.decision as string)) {
			if (!customHit) {
				customHit = task.decision as PlanDecision;
				customHitIndex = i;
			}
			continue;
		}
		if (customHit && fallbackHit) break;
		// ② fallback：toolResult details 副作用（原样保留）
		const o = e as {
			toolName?: string;
			details?: unknown;
			result?: { details?: unknown };
			message?: { toolName?: string; details?: unknown; result?: { details?: unknown } };
		} | null;
		if (!o) continue;
		let raw: unknown;
		if (o.toolName === "propose_plan") {
			raw = o.details ?? o.result?.details;
		} else if (o.message?.toolName === "propose_plan") {
			raw = o.message.details ?? o.message.result?.details;
		} else {
			continue;
		}
		const d = (raw as { plan?: { decision?: unknown } } | undefined)?.plan?.decision;
		if (d === "execute" || d === "refine" || d === "keep" || d === "timeout" || d === "aborted") {
			if (!fallbackHit) {
				fallbackHit = d;
				fallbackHitIndex = i;
			}
		}
	}
	if (customHit && fallbackHit && customHit !== fallbackHit) {
		opts?.onMismatch?.();
	}
	const customLater = customHitIndex >= fallbackHitIndex;
	return customHit && fallbackHit
		? (customLater ? customHit : fallbackHit)
		: (customHit ?? fallbackHit);
}
