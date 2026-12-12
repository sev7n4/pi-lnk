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

export interface PlanDisclosureState {
	pending: boolean;
	narrowed: boolean;
	removed?: readonly string[];
	/** L2：是否刚发生「已恢复」事件（一次性信号）。 */
	restored?: boolean;
	/** L2：本次恢复加回的工具名（可为空数组——恢复事实本身仍要告知模型）。 */
	restoredTools?: readonly string[];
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

			// ① L2 过期披露过滤：非 pending 态下，上下文里仍声称「工具被临时移除」的
			//    旧披露消息必须滤掉——否则模型继续持有已经失效的错误认知
			//    （上游 `pi.on("context")` 的过期披露过滤同款义务）。
			//    ⚠️ 宿主注入的披露不落盘（生产实测 transform_context 注入的 user 消息
			//    未持久化进 transcript）⇒ 该分支是**防御式**的：万一来日注入被持久化，
			//    这里就是唯一的认知纠偏点。
			const filtered = state.pending
				? event.messages
				: event.messages.filter((m) => !hasPlanDisclosure(textOfMessage(m)));

			// ② L2 对称注入：待确认态告知「临时隐藏 + 恢复路径」；解锁态告知「已恢复 +
			//    调用路径」。两者互斥（pending 时谈恢复是错的；解锁时谈待确认也是错的）。
			const disclosure =
				state.pending && state.narrowed ? buildPlanDisclosure(state) : undefined;
			const restore = state.restored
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
