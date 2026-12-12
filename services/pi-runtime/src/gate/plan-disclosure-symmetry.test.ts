/**
 * 披露对称化与过期过滤（L2）— 失败测试先行（RED）。
 *
 * 生产缺陷：#1075 的披露仅在 `pending && narrowed` 时注入 ⇒ execute 后 pending=false
 * ⇒ 披露**立即消失** ⇒ 模型面对「工具被移除」的旧认知却收不到任何「已恢复」信号
 * ⇒ 生产实测 8 次 tool_search miss **全部 gateHint=false**（完全沉默的失败）。
 *
 * 上游对照：vendor plan-mode extension 的 `[PLAN MODE ACTIVE]` ↔
 * `[EXECUTING PLAN - Full tool access enabled]` **对称注入** + `pi.on("context")`
 * **过期披露过滤**。
 *
 * 参照：spec 2026-12-12-gate-toolset-restore-rootfix-design.md §3-L2。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentHarness, AgentMessage } from "@earendil-works/pi-agent-core";
import type { LnkpiToolContext } from "../tools/types.js";
import {
	buildPlanDisclosure,
	buildRestoreDisclosure,
	DISCLOSURE_MARKER,
	RESTORE_MARKER,
} from "./plan-disclosure.js";
import { registerPlanDisclosureHook } from "./plan-disclosure-wiring.js";

/* ===== 纯函数层 ===== */

test("L2-a 解锁态 ⇒ 产出「已恢复」披露，含恢复的工具清单", () => {
	const msg = buildRestoreDisclosure({ restoredTools: ["upsert_media_node", "set_node_text"] });
	assert.ok(msg, "解锁态必须注入");
	assert.ok(msg.includes(RESTORE_MARKER), "含幂等 marker");
	assert.ok(msg.includes("已恢复"), "说明工具已回来");
	assert.ok(msg.includes("upsert_media_node"), "点名恢复的工具");
	assert.ok(msg.includes("set_node_text"), "点名恢复的工具");
	assert.ok(
		msg.includes("可以直接调用") || msg.includes("无需再搜索"),
		"明确告知调用路径（对齐上游 EXECUTING PLAN 的口吻）",
	);
});

test("L2-a b 解锁态但无恢复工具清单 ⇒ 仍注入（说明解锁事实），不含清单段", () => {
	// ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md §4.2）**改写本判据**：
	// 空清单 = **从未被摘除**（L1 常态）⇒ 走「门禁已解除」措辞，**不含**「已恢复的工具」
	// 清单（不存在这回事，说了就是编造）；有清单 = 窄化回滚态（真摘过又加回）⇒ 旧措辞 + 清单。
	const msg = buildRestoreDisclosure({ restoredTools: [] });
	assert.ok(msg, "解锁事实本身必须告知模型");
	assert.ok(msg.includes("门禁已解除"), "L1 常态措辞：门禁已解除，现在可直接调用");
	assert.ok(!msg.includes("已恢复的工具"), "无清单段（工具从未被移除，无从「恢复」）");
});

test("L2-c 披露文案不含硬编码搜索次数（禁造数）", () => {
	const pendingMsg = buildPlanDisclosure({ pending: true, narrowed: true }) ?? "";
	const restoreMsg = buildRestoreDisclosure({ restoredTools: ["a"] }) ?? "";
	assert.doesNotMatch(pendingMsg, /18\s*次/, "不得编造搜索次数（实际次数与本常量无关）");
	assert.doesNotMatch(restoreMsg, /18\s*次/);
	// 更一般的口径：不得出现任何「N 次无效搜索」式的编造计数
	assert.doesNotMatch(pendingMsg, /\d+\s*次无效搜索/);
});

test("L2-c b kill switch off ⇒ 解锁态披露同样零产出", () => {
	process.env.PI_RUNTIME_PLAN_STATE_DISCLOSURE = "off";
	try {
		assert.equal(buildRestoreDisclosure({ restoredTools: ["a"] }), undefined);
	} finally {
		delete process.env.PI_RUNTIME_PLAN_STATE_DISCLOSURE;
	}
});

/* ===== 接线层 ===== */

function stubHarness() {
	const handlers: Array<{ name: string; fn: (...a: never[]) => Promise<unknown> }> = [];
	const harness = {
		hooks: {
			on: (name: string, fn: never) => {
				handlers.push({ name, fn: fn as never });
			},
		},
	} as unknown as AgentHarness<LnkpiToolContext>;
	return { harness, handlers };
}

const msg = (role: string, text: string) =>
	({ role, content: text, timestamp: 1 }) as unknown as AgentMessage;

test("L2-a c 解锁态（pending=false 但本会话曾窄化）⇒ transform_context 注入「已恢复」", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-r",
		stateOf: () => ({
			pending: false,
			narrowed: false,
			restored: true,
			restoredTools: ["upsert_media_node"],
		}),
	});
	const handler = handlers.find((h) => h.name === "transform_context")?.fn;
	assert.ok(handler, "必须注册 transform_context");
	const messages = [msg("user", "继续")];
	const out = (await handler({ messages, systemPrompt: "sys" } as never, undefined as never)) as {
		messages: AgentMessage[];
	};
	assert.equal(out.messages.length, messages.length + 1, "追加一条");
	assert.ok(JSON.stringify(out.messages.at(-1)).includes(RESTORE_MARKER), "末条含已恢复披露");
});

test("L2-d 普通会话（从未窄化）⇒ 零注入（不制造噪音）", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-q",
		stateOf: () => ({ pending: false, narrowed: false }),
	});
	const handler = handlers.find((h) => h.name === "transform_context")!.fn;
	const messages = [msg("user", "hi")];
	const out = await handler({ messages, systemPrompt: "sys" } as never, undefined as never);
	assert.equal(out, undefined, "从未窄化 ⇒ 零变更");
});

test("L2-b 过期披露过滤：非 pending 态下，上下文里的旧披露消息被滤掉", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-s",
		stateOf: () => ({ pending: false, narrowed: false, restored: true, restoredTools: ["x"] }),
	});
	const handler = handlers.find((h) => h.name === "transform_context")!.fn;
	const stale = msg("user", `${DISCLOSURE_MARKER}当前方案待确认，写画布与生成类工具临时不可用……`);
	const messages = [msg("user", "好，继续"), stale];
	const out = (await handler({ messages, systemPrompt: "sys" } as never, undefined as never)) as {
		messages: AgentMessage[];
	};
	const text = JSON.stringify(out.messages);
	assert.ok(
		!text.includes(DISCLOSURE_MARKER),
		"过期披露（仍声称工具不可用）必须被过滤——否则模型继续持有错误认知",
	);
	assert.ok(text.includes(RESTORE_MARKER), "同时注入已恢复披露");
});

test("L2-b b pending 态下旧披露不被过滤（当前事实仍成立）", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-t",
		stateOf: () => ({ pending: true, narrowed: true, removed: ["w1"] }),
	});
	const handler = handlers.find((h) => h.name === "transform_context")!.fn;
	const stale = msg("user", `${DISCLOSURE_MARKER}当前方案待确认……`);
	const messages = [msg("user", "继续"), stale];
	const out = (await handler({ messages, systemPrompt: "sys" } as never, undefined as never)) as {
		messages?: AgentMessage[];
	} | undefined;
	// pending 态下不产生任何变更 ⇒ 零变更返回 undefined；无论返回哪种形态，
	// 原消息都不得被过滤掉（旧披露内容仍成立）。
	const text = JSON.stringify(out?.messages ?? messages);
	assert.ok(
		text.includes(DISCLOSURE_MARKER),
		"pending 态下旧披露内容仍成立，不得过滤",
	);
});
