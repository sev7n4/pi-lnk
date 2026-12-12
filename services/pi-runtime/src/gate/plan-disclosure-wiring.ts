/**
 * plan-pending 状态披露 hook 接线（spec 2026-12-07-plan-gate-state-disclosure-design.md §3 P0-1）。
 *
 * 从 index.ts 抽成独立模块的原因（同 plan-gate-wiring.ts 先例）：index.ts 是模块级单例 +
 * env 装配，测试无法 import 驱动；本函数是唯一接线源，index.ts 与测试共调，杜绝
 * 「测试复制接线」漂移。
 *
 * 单一职责：只在 transform_context 注册一个 handler，把 buildPlanDisclosure 的产出
 * 追加到 messages 末条。状态由 stateOf(planKey) 从既有 isPlanPending / getToolsetNarrow
 * 派生后传入（本模块不 import store、不读 DB —— 第一原则③禁造数）。
 */
import type { AgentHarness, AgentMessage } from "@earendil-works/pi-agent-core";
import type { LnkpiToolContext } from "../tools/types.js";
import {
	buildPlanDisclosure,
	buildRestoreDisclosure,
	hasPlanDisclosure,
	DISCLOSURE_MARKER,
	RESTORE_MARKER,
	planStateDisclosureEnabled,
} from "./plan-disclosure.js";
import {
	consumeRestoreSignal,
	consumeUnblockSignal,
	getToolsetNarrow,
	isPlanPending,
} from "./plan-gate.js";

export interface PlanDisclosureState {
	pending: boolean;
	narrowed: boolean;
	removed?: readonly string[];
	/** L2：是否刚发生「已恢复」事件（一次性信号）。 */
	restored?: boolean;
	/** L2：本次恢复加回的工具名（可为空数组——恢复事实本身仍要告知模型）。 */
	restoredTools?: readonly string[];
	/**
	 * L1（spec 2026-12-13 §7）：**门禁解除**一次性信号（execute 后置位）。
	 *
	 * L1 下工具从未被移除 ⇒ 旧的「已恢复工具」信号恒不产生 ⇒ 需要独立信号承载
	 * 「门禁状态翻转」这一事实，否则模型在 execute 后收不到「现在可以直接调用了」。
	 */
	unblocked?: boolean;
}

/** 提取消息文本（字符串 content 或 text 块数组）——过滤/幂等检查用。 */
function textOfMessage(message: AgentMessage | undefined): string {
	if (!message) return "";
	const content = (message as unknown as { content?: unknown }).content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.filter((c: { type?: string; text?: string }) => c?.type === "text" && typeof c.text === "string")
			.map((c: { text: string }) => c.text)
			.join("\n");
	}
	return "";
}

/**
 * ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md）：**唯一**的披露状态派生面。
 *
 * 存在的理由（教训：替身重写生产逻辑 ⇒ 判据必然假绿）：状态派生若在 index.ts 里就地写，
 * 单测只能**复制**一份实现来驱动接线层 ⇒ 两份实现漂移时测试仍绿 ⇒ 判据失效。
 * ⇒ 派生逻辑下沉到本模块，**index.ts 与测试共用同一个函数** ⇒ 改一处即改两处。
 *
 * 状态全部来自既有数据面（isPlanPending / getToolsetNarrow）+ 一次性信号
 * （consumeRestoreSignal / consumeUnblockSignal）——**不新增持久化状态面**（禁造数）。
 */
export function derivePlanDisclosureState(key: string): PlanDisclosureState {
	const { narrowed, removed } = getToolsetNarrow(key);
	const pending = isPlanPending(key);
	// 一次性信号：消费即清（防每轮重复注入膨胀上下文）。
	const restore = consumeRestoreSignal(key);
	const unblocked = consumeUnblockSignal(key);
	return {
		pending,
		narrowed,
		removed,
		unblocked,
		restored: restore !== undefined,
		restoredTools: restore?.tools ?? [],
	};
}

export function registerPlanDisclosureHook(
	harness: AgentHarness<LnkpiToolContext>,
	opts: {
		/** 惰性求值（同 plan-gate 终审 Important #2）：canvasSessionId 每轮可能自愈，必须现算。 */
		planKey: string | (() => string);
		/** 状态读取：调用方从 isPlanPending / getToolsetNarrow 现算派生。 */
		stateOf: (planKey: string) => PlanDisclosureState;
	},
): void {
	if (!planStateDisclosureEnabled()) return;
	const resolveKey = () => (typeof opts.planKey === "function" ? opts.planKey() : opts.planKey);

	harness.hooks.on("transform_context", async (event) => {
		try {
			const key = resolveKey();
			const state = opts.stateOf(key);

			// ① L2 过期披露过滤（**双向**）：
			//    - 非 pending 态：上下文里仍声称「被门禁挡住」的旧披露必须滤掉
			//      （否则模型继续持有已经失效的错误认知；上游 `pi.on("context")` 同款义务）。
			//    - pending 态：上一次的「已解除」披露已过期（又进了待确认态）⇒ 同样滤掉。
			//    ⚠️ 宿主注入的披露不落盘（生产实测 transform_context 注入的 user 消息
			//    未持久化进 transcript）⇒ 该分支是**防御式**的：万一来日注入被持久化，
			//    这里就是唯一的认知纠偏点。
			const filtered = state.pending
				? event.messages.filter((m) => !textOfMessage(m).includes(RESTORE_MARKER))
				: event.messages.filter((m) => !hasPlanDisclosure(textOfMessage(m)));

			// ② L2/L1 对称注入：待确认态告知「被门禁挡住 + 恢复路径」；解锁态告知「已解除 +
			//    调用路径」。两者互斥（pending 时谈解除是错的；解锁时谈待确认也是错的）。
			//    ⭐ L1：披露条件由「pending && narrowed」放宽为「pending」——L1 下工具不再被
			//    物理摘除，若仍要求 narrowed，模型将完全收不到「为何被拒」的说明。
			const disclosure = state.pending ? buildPlanDisclosure(state) : undefined;
			const restore =
				state.restored || state.unblocked
					? buildRestoreDisclosure({ restoredTools: state.restoredTools })
					: undefined;
			const text = disclosure ?? restore;
			if (!text) {
				return filtered.length === event.messages.length ? undefined : { messages: filtered };
			}

			// 幂等：末条已含同类 marker ⇒ 不重复注入（防长会话每轮重复注入膨胀上下文）。
			const marker = text.includes(DISCLOSURE_MARKER) ? DISCLOSURE_MARKER : RESTORE_MARKER;
			const last = filtered.at(-1);
			if (last && textOfMessage(last).includes(marker)) {
				return filtered.length === event.messages.length ? undefined : { messages: filtered };
			}

			const injected = {
				role: "user",
				content: text,
				timestamp: Date.now(),
			} as unknown as AgentMessage;
			return { messages: [...filtered, injected] };
		} catch (err) {
			// fail-soft：披露是增强不是正确性依赖，异常原样放行。
			process.stderr.write(
				`[plan-disclosure] transform_context 注入失败（fail-soft）：` +
					`${err instanceof Error ? err.message : String(err)}\n`,
			);
			return undefined;
		}
	});
}
