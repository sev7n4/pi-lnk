/**
 * C3 Plan 确认门接线（spec docs/superpowers/specs/2026-10-10-plan-gate-design.md §3.3/§3.4）。
 *
 * 从 index.ts 抽成独立模块的原因：index.ts 是模块级单例 + env 依赖装配，测试无法 import
 * 驱动；本函数是唯一接线源，index.ts 与真实 harness 集成测试共调，杜绝「测试复制接线」漂移。
 *
 * 三只钩子（hooks 契约见 agent-harness.d.ts）：
 * - before_tool：planPending 且 tier ∈ gated 且未豁免 → block（fail-closed，唯一解锁 = 确认卡）。
 *   与 generation-gate 并存不合并（节点级 SSOT vs transcript 快照两套语义）。
 * - after_tool（B-1）：propose_plan 终态即时切换声明集——execute 同点还原、其余同点收缩。
 * - before_run（B-1）：跨 run 收敛 pending 收缩态（resume 播种 / keep 持续），幂等。
 *   before_tool 拦截保留不动（二线防线）；声明集收缩是优化不是正确性（fail-open）。
 * - before_run_end 已迁移到 registerRunEndHooks（subagent-barrier.ts）——统一合成
 *   plan-gate 续跑 + barrier 结果回注，避开上游 hooks.js 多 handler last-write-wins。
 */
import type { AgentHarness, Context, JsonValue } from "@earendil-works/pi-agent-core";
import type { LnkpiToolContext } from "../tools/types.js";
import type { Metrics } from "../metrics.js";
import { getTodoState } from "../tools/todo.js";
import { planGateEnabled, planToolsetNarrowEnabled } from "../runtime-config.js";
import {
	consumePlanExecutionSignal,
	shouldBlockForPlan,
	isPlanPending,
	setToolsetNarrow,
	markToolsetNarrowed,
	markToolsetRestored,
	consumeEverNarrowed,
	getToolsetNarrow,
	planGateBlockReason,
	PLAN_GATED_TIERS,
} from "./plan-gate.js";
import {
	computeConverged,
	computeNarrow,
	computeRestore,
	computeRestored,
	pickActivatedBySearch,
} from "./toolset-overlay.js";

/** 与 session-manager.ts 的 MAIN_LANE 同值。刻意本地声明：wiring 不 import session-manager
 * （避免巨模块依赖面 + 潜在循环）；两处语义锚定 vendor lane 名 "main"，漂移会被行为级
 * 测试抓（收缩写错 lane ⇒ getActiveTools 断言红）。 */
const MAIN_LANE = "main";

const PLAN_DECISIONS: ReadonlySet<string> = new Set([
	"execute",
	"refine",
	"keep",
	"timeout",
	"aborted",
]);

// ⭐ B-2 任务契约一等化（plan 2026-11-16-b2-task-contract-custom-entry-plan.md §3-D1/D2）。
const TASK_ENTRY_CUSTOM_TYPE = "lnkpi.task";
const TASK_ENTRY_MAX_BYTES = 32 * 1024;

/** B-2 payload 32KB 上限截断（plan §3-D2）：依次丢 snapshot 尾部条目 → diff → snapshot 全量，
 *  仍超则整条放弃；截断打点 truncated（观测层可见），**从不静默膨胀**。 */
function truncateTaskPayload(
	payload: { v: 1; kind: "todo" | "plan"; snapshot?: unknown[]; diff?: unknown; decision?: string },
	metrics: Pick<Metrics, "observeTaskEntryTruncated">,
): { v: 1; kind: "todo" | "plan"; snapshot?: unknown[]; diff?: unknown; decision?: string } | undefined {
	const fits = (p: unknown) => Buffer.byteLength(JSON.stringify(p), "utf8") <= TASK_ENTRY_MAX_BYTES;
	if (fits(payload)) return payload;
	metrics.observeTaskEntryTruncated(payload.kind);
	if (Array.isArray(payload.snapshot)) {
		let snap = [...payload.snapshot];
		while (snap.length > 0 && !fits({ ...payload, snapshot: snap })) snap = snap.slice(0, -1);
		if (fits({ ...payload, snapshot: snap })) return { ...payload, snapshot: snap };
	}
	const { diff: _diff, ...noDiff } = payload; // diff 体积次之，先弃
	if (fits(noDiff)) return noDiff;
	const { snapshot: _snap, ...decisionOnly } = noDiff;
	if (fits(decisionOnly)) return decisionOnly;
	return undefined; // 极端（decision 文案本身就超限）：整条放弃，宁缺不炸
}

/** B-2 一等写入（plan §3-D1）：todo_write / propose_plan 成功终态 → appendCustomEntry("lnkpi.task")。
 *  挂 after_tool wiring 而非工具层：details 已在 event、context 可达 harness，工具层零触碰。
 *  fail-open：账本写入是增强不是正确性依赖（读取侧 fallback 反扫仍在，观察期双轨）。 */
async function appendTaskEntry(
	harness: AgentHarness<LnkpiToolContext>,
	context: Context | undefined,
	event: { toolName: string; details?: unknown },
	metrics: Pick<Metrics, "observeTaskEntry" | "observeTaskEntryTruncated">,
): Promise<void> {
	try {
		if (!context) return;
		const details = event.details as
			| {
					todo?: { snapshot?: unknown; diff?: unknown; rejected?: unknown };
					plan?: { decision?: unknown; steps?: unknown };
			  }
			| undefined;
		if (!details || typeof details !== "object") return;
		let kind: "todo" | "plan";
		let snapshot: unknown[] | undefined;
		let diff: unknown;
		let decision: string | undefined;
		if (event.toolName === "todo_write") {
			const t = details.todo;
			// rejected=true 是 isError 语义补正（硬拒绝回执）：不是真实清单变更，不落账本
			if (!t || t.rejected === true || !Array.isArray(t.snapshot)) return;
			kind = "todo";
			snapshot = t.snapshot;
			diff = t.diff;
		} else if (event.toolName === "propose_plan") {
			const d = details.plan?.decision;
			if (typeof d !== "string" || !PLAN_DECISIONS.has(d)) return;
			kind = "plan";
			decision = d;
			if (Array.isArray(details.plan?.steps)) snapshot = details.plan.steps as unknown[];
		} else {
			return;
		}
		const payload = truncateTaskPayload({ v: 1, kind, snapshot, diff, decision }, metrics);
		if (!payload) return;
		// details 来源是 unknown ⇒ JSON 往返归一为 JsonValue（截断判定本就基于同一条序列化，
		// 往返不引入第二次形态漂移）。
		const jsonPayload = JSON.parse(JSON.stringify(payload)) as JsonValue;
		// appendCustomEntry 在 AgentLane（非 harness 根面）——main lane 与 B-1 声明集同域。
		const lane = await harness.lane(MAIN_LANE, context);
		await lane.appendCustomEntry(TASK_ENTRY_CUSTOM_TYPE, jsonPayload, context);
		metrics.observeTaskEntry(kind);
	} catch (err) {
		process.stderr.write(
			`[task-entry] appendCustomEntry 失败（fail-open，fallback 反扫仍在）：` +
				`${err instanceof Error ? err.message : String(err)}\n`,
		);
	}
}

/**
 * L0 还原权威面（spec 2026-12-12-gate-toolset-restore-rootfix-design.md §3-L0）。
 *
 * - `base`：装配期常驻全集（含 gated 写工具）——与 #914 `healToolsetOnResume` 的
 *   base 参数**同源**（session-manager 的 `getToolEnsemble().activeToolNames`）。
 * - `activated`：transcript 累计 tool_search 激活集——与 heal 的 activated 参数**同源**
 *   （`pickActivatedBySearch`）。缺省时由本模块从 lane 现算。
 *
 * 有了这两个面，**还原目标集可被幂等投影重算**（base ∪ activated），
 * 不再依赖 `narrowedRemoved` 记账 ⇒ 记账丢失/被覆写/进程重启都不影响正确性。
 */
export interface PlanGateToolsetFaces {
	/** 装配期常驻全集（base）。 */
	base: () => readonly string[];
	/** transcript 累计 tool_search 激活集（activated）；缺省时从 lane 的 transcript 现算。 */
	activated?: () => readonly string[] | Promise<readonly string[]>;
}

/** 从 lane 的 transcript 现算 tool_search 累计激活集（#914 heal 同源）。
 *  fail-soft：无 findEntries / 抛错 ⇒ 返回空集（退化为「只还原 base」，不抛不阻塞 run）。 */
async function pickActivatedFromLane(
	lane: unknown,
	context: Context,
): Promise<string[]> {
	try {
		const find = (lane as { findEntries?: (q: unknown, c: Context) => Promise<unknown[]> })
			.findEntries;
		if (typeof find !== "function") return [];
		const entries = await find.call(lane, undefined, context);
		return pickActivatedBySearch(Array.isArray(entries) ? entries : []);
	} catch {
		return [];
	}
}

/** B-1 声明集收缩/还原的单次应用（plan §2-D1/D2）。fail-open：声明集是优化不是正确性
 *  （before_tool 拦截仍在），任何 lane 访问失败只 warning，不阻塞 run。 */
async function applyToolsetOverlay(
	harness: AgentHarness<LnkpiToolContext>,
	context: Context | undefined,
	planKey: string,
	narrow: boolean,
	tiers: ReadonlyMap<string, string | undefined>,
	metrics: Pick<
		Metrics,
		"observePlanGateBlocked" | "observeToolsetGateNarrow" | "observeToolsetGateAnomaly"
	>,
	faces: PlanGateToolsetFaces,
): Promise<void> {
	try {
		if (!context) return;
		const lane = await harness.lane(MAIN_LANE, context);
		const current = await lane.getActiveTools(context);
		if (narrow) {
			const removed = computeNarrow(current, tiers);
			if (removed.length === 0) {
				// L0-1：**只翻状态位、保留原摘除名单**（不得用空名单覆盖）。
				// 「当前集已无 gated」有两种语义：①纯读会话（本就没 gated，名单本应为空）
				// ②已窄化过（gated 已摘、无需再摘）——②必须保留原名单，否则后续 execute
				// 的还原退化为空转写回 ⇒ 写工具永久不可见（生产 seq=11732→12520 事故）。
				markToolsetNarrowed(planKey);
				metrics.observeToolsetGateNarrow?.("narrow", 0);
				return;
			}
			const removedSet = new Set(removed);
			await lane.setActiveTools(
				current.filter((n) => !removedSet.has(n)),
				context,
			);
			setToolsetNarrow(planKey, true, removed);
			metrics.observeToolsetGateNarrow?.("narrow", removed.length);
		} else {
			// L0-2：还原 = **幂等投影重算**（base ∪ activated），完全摆脱对记账名单的依赖。
			// 目标集 = computeRestore(current, 投影) ⇒ 保留 D4「合并加回」语义
			// （窄化窗口内 tool_search 激活的延迟工具不丢），只把「从记账取 removed」
			// 换成「从投影算」⇒ 记账丢失/被覆写/进程重启都不再影响正确性。
			const wasNarrowed = consumeEverNarrowed(planKey);
			const baseNames = faces.base();
			const activatedNames = faces.activated
				? await faces.activated()
				: await pickActivatedFromLane(lane, context);
			const desired = computeRestore(current, computeRestored(baseNames, activatedNames));
			const added = desired.filter((n) => !current.includes(n));
			if (added.length === 0) {
				// 零偏差 ⇒ 不写盘（cache 零扰动）。
				// ⚠️ 此处**不打** state_mismatch：零偏差 ⇒ current == desired ⇒ desired ⊇ base
				// ⇒ current 已含 base ∩ gated ⇒ **写工具都在**（声明集完整）⇒ 打点即假警报。
				// 真正的异常（「解锁了但写工具仍不可见」）只可能出现在**写盘之后**——见下方校验。
				if (wasNarrowed) markToolsetRestored(planKey, []);
				setToolsetNarrow(planKey, false, []);
				metrics.observeToolsetGateNarrow?.("restore", 0);
				return;
			}
			await lane.setActiveTools(desired, context);
			// L3 异常态校验（**写盘后**）：vendor 可能因 `activeToolNames ⊆ config.tools`
			// 校验或白名单收敛而**裁掉**写工具 ⇒ 写盘「成功」但声明集仍缺 gated 工具
			// ⇒ 这就是「用户已确认、写工具却不可见」的真异常 ⇒ 必须可观测。
			// ⚠️ 判据方向：不是「零差异」，而是「**写完之后仍缺**」——前者恒不成立（见上）。
			const after = await lane.getActiveTools(context);
			const stillMissing = baseNames.filter(
				(n) => PLAN_GATED_TIERS.has(tiers.get(n) ?? "") && !after.includes(n),
			);
			if (stillMissing.length > 0) {
				metrics.observeToolsetGateAnomaly?.("state_mismatch");
			}
			if (wasNarrowed) markToolsetRestored(planKey, added);
			setToolsetNarrow(planKey, false, []);
			metrics.observeToolsetGateNarrow?.("restore", added.length);
		}
	} catch (err) {
		// fail-open：声明集是优化不是正确性（before_tool 拦截仍在）。
		// ⚠️ 但**还原**失败 = 写工具没回来 ⇒ 正是本次事故形态 ⇒ 必须可观测。
		if (!narrow) metrics.observeToolsetGateAnomaly?.("state_mismatch");
		process.stderr.write(
			`[plan-gate] toolset overlay ${narrow ? "narrow" : "restore"} 失败（fail-open，before_tool 拦截仍在）：` +
				`${err instanceof Error ? err.message : String(err)}\n`,
		);
	}
}

/** 纯函数：plan 执行信号命中且 todo 有未完成项 → followUp 文案；否则 undefined。
 *  供 run-end 合成器（subagent-barrier.ts）调用，只算不注册；信号一次性消费，只调用一次。 */
export function planGateFollowUp(planKey: string): string | undefined {
	if (!consumePlanExecutionSignal(planKey)) return undefined;
	const next = getTodoState(planKey).find((i) => i.status !== "completed");
	if (!next) return undefined;
	return `用户已确认方案，继续执行任务清单的下一步：「${next.content}」。完成或受挫后用 todo_write 更新状态；全部完成后提交空数组清空清单。`;
}

export function registerPlanGateHooks(
	harness: AgentHarness<LnkpiToolContext>,
	opts: {
		/** 键域解析器：canvasSessionId 每轮可能自愈（doCreate），钩子内必须**现算**——
		 * 急切捕获会让「晚绑定画布会话」的门禁静默 fail-open（终审 Important #2）。 */
		planKey: string | (() => string);
		tiers: ReadonlyMap<string, string | undefined>;
		metrics: Pick<
			Metrics,
			| "observePlanGateBlocked"
			| "observeToolsetGateNarrow"
			| "observeToolsetGateAnomaly"
			| "observeTaskEntry"
			| "observeTaskEntryTruncated"
		>;
		/** L0 还原权威面（base 必填 / activated 可注入）。base 必填是**强约束**：
		 *  漏注入 ⇒ 还原退回记账路径 ⇒ 生产事故形态复现 ⇒ 编译期即红，不给静默退化留口子。 */
		base: () => readonly string[];
		/** transcript 累计 tool_search 激活集；缺省时由 wiring 从 lane 现算。 */
		activated?: () => readonly string[] | Promise<readonly string[]>;
	},
): void {
	// kill switch 三面全关（终审 Critical #1）：off ⇒ 不注册（拦/注入自然不存在）。
	// 回滚止血场景：存量 planPending 会话不播种（session-manager 同门控）+ 工具不注册
	// （config.ts 同门控）⇒ 逐字节旧行为，无锁死出口。B-1 声明集收缩同门控（plan §2-D5）。
	if (!planGateEnabled()) return;
	const { tiers, metrics } = opts;
	const faces: PlanGateToolsetFaces = {
		base: opts.base,
		...(opts.activated ? { activated: opts.activated } : {}),
	};
	const resolveKey = () => (typeof opts.planKey === "function" ? opts.planKey() : opts.planKey);
	harness.hooks.on("before_tool", async (event) => {
		const planKey = resolveKey();
		if (!shouldBlockForPlan(event.toolName, tiers.get(event.toolName), planKey)) return undefined;
		metrics.observePlanGateBlocked(event.toolName);
		return {
			block: {
				// L1：reason 按「是否真被物理摘除」分支——窄化回滚态说「已移除」，L1 常态说「仍在列表」。
				reason: planGateBlockReason({ narrowed: getToolsetNarrow(planKey).narrowed }),
			},
		};
	});
	// ⭐ B-1 双挂点（plan §2-D1）+ B-2 一等写入（plan §3-D1）：
	// - after_tool（run 内即时双向）：propose_plan 终态即切——execute 同点还原（确认当轮就
	//   要写画布，收缩态带到 run 剩余部分 = 「确认了却写不了」严重回归）；refine/keep/
	//   timeout/aborted 同点收缩（fail-closed 的声明集化，run 内后续步立即看不到写工具）。
	//   B-2 同点一等写入：todo_write/propose_plan 成功终态落 lnkpi.task 账本（fail-open）。
	harness.hooks.on("after_tool", async (event, context) => {
		if (event.toolName === "todo_write" || event.toolName === "propose_plan") {
			await appendTaskEntry(harness, context, event, metrics);
		}
		if (event.toolName !== "propose_plan") return undefined;
		const decision = (event.details as { plan?: { decision?: unknown } } | undefined)?.plan
			?.decision;
		if (typeof decision !== "string" || !PLAN_DECISIONS.has(decision)) return undefined;
		// ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md）：动态窄化**默认下线**。
		// 声明集恒定 ⇒ 能力门禁只由 before_tool 承担（fail-closed）⇒ 写工具不会因
		// 记账/还原出错而永久不可见（结构性根治）。窄化开关 on 时走旧路径（回滚态）。
		if (planToolsetNarrowEnabled()) {
			await applyToolsetOverlay(
				harness,
				context,
				resolveKey(),
				decision !== "execute",
				tiers,
				metrics,
				faces,
			);
		}
		return undefined;
	});
	// - before_run（跨 run 态收敛）：覆盖 seedPlanState resume 播种、keep/timeout 跨 run
	//   持续。幂等：pending 与收缩态一致时跳过（防重复差分/重复打点）。
	//   ⭐ L1：窄化默认下线 ⇒ 声明集恒定 ⇒ **无收敛目标** ⇒ 直接早退；
	//   窄化开关 on（回滚态）时行为与 L0 逐字节一致。
	harness.hooks.on("before_run", async (_event, context) => {
		if (!planToolsetNarrowEnabled()) return undefined;
		const planKey = resolveKey();
		const pending = isPlanPending(planKey);
		const { narrowed } = getToolsetNarrow(planKey);
		if (pending === narrowed) return undefined;
		await applyToolsetOverlay(harness, context, planKey, pending, tiers, metrics, faces);
		return undefined;
	});
	// before_run_end 已迁移到 registerRunEndHooks（subagent-barrier.ts）——统一合成
	// plan-gate 续跑 + barrier 结果回注，避开上游 hooks.js 多 handler last-write-wins。
}

/** 无序集合相等（长度相等 + 互含；重复项折叠语义与 computeConverged 的去重输出对齐）。 */
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	const set = new Set(a);
	return b.every((n) => set.has(n));
}

/** B-1 修复（#906 重启泄漏）：resume 声明集治愈——`narrowedRemoved` 记账是进程内存态
 *  （plan-gate store LRU），重启即失；盘上 lane config 的收缩态被 vendor `pi.lane.config`
 *  持久化。旧逻辑在「重启 + transcript 末条 keep/refine」形态下重收缩会把 removed 覆成空
 *  ⇒ execute 还原 `computeRestore(current, [])` 原样放回收缩集 ⇒ gated 写工具**永久**
 *  不可见（写工具在常驻集，tool_search 无法找回）；「execute 决策后、restore 前死亡」窗口
 *  同理（pending=false ⇒ before_run 不动作）。
 *  治愈：resume 时无条件收敛声明集到 `base ∪ activated`（激活从 transcript 累计恢复——
 *  D4「合并加回」的同源镜像），随后 before_run 依据播种 pending 重差分并正确记账 removed。
 *  单写者纪律：host 侧 declared set 写点仍只有本文件（session-manager resume 调本函数）。
 *  fail-open：失败只 warn，before_tool 拦截仍在；零偏差零写（cache 零扰动）。 */
export async function healToolsetOnResume(
	harness: AgentHarness<LnkpiToolContext>,
	context: Context | undefined,
	planKey: string,
	base: readonly string[],
	activated: readonly string[],
	metrics?: Pick<Metrics, "observeToolsetGateNarrow">,
): Promise<void> {
	try {
		if (!context) return;
		const desired = computeConverged(base, activated);
		const lane = await harness.lane(MAIN_LANE, context);
		const current = await lane.getActiveTools(context);
		if (sameMembers(current, desired)) {
			// 零偏差：只归零内存记账（重启后本就是 fresh，此处幂等），不写盘。
			// L3：零偏差**必须**可观测（outcome=noop）——否则「空转还原」在指标上不可见
			// （生产事故正是被这个假绿掩盖）。
			setToolsetNarrow(planKey, false, []);
			metrics?.observeToolsetGateNarrow("restore", 0);
			return;
		}
		await lane.setActiveTools(desired, context);
		setToolsetNarrow(planKey, false, []);
		metrics?.observeToolsetGateNarrow("restore", desired.length - current.length);
	} catch (err) {
		process.stderr.write(
			`[plan-gate] toolset resume heal 失败（fail-open，before_tool 拦截仍在）：` +
				`${err instanceof Error ? err.message : String(err)}\n`,
		);
	}
}
