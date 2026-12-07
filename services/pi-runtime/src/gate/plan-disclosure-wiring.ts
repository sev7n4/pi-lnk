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
import { buildPlanDisclosure, hasPlanDisclosure, planStateDisclosureEnabled } from "./plan-disclosure.js";

export interface PlanDisclosureState {
	pending: boolean;
	narrowed: boolean;
	removed?: readonly string[];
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
			const text = buildPlanDisclosure(state);
			if (!text) return undefined;

			// 幂等：末条已含 marker ⇒ 零变更（防长会话每轮重复注入膨胀上下文）。
			const last = event.messages.at(-1);
			if (last) {
				const content = (last as unknown as { content?: unknown }).content;
				const textOf =
					typeof content === "string"
						? content
						: Array.isArray(content)
							? content
									.filter((c: { type?: string; text?: string }) => c?.type === "text" && typeof c.text === "string")
									.map((c: { text: string }) => c.text)
									.join("\n")
							: "";
				if (hasPlanDisclosure(textOf)) return undefined;
			}

			const injected = {
				role: "user",
				content: text,
				timestamp: Date.now(),
			} as unknown as AgentMessage;
			return { messages: [...event.messages, injected] };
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
