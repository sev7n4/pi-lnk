/**
 * plan-pending 状态披露接线测试：验证 hook 注册与幂等/共存语义。
 * 用 stub harness 捕获 handler 直调（同 plan-gate-wiring.test.ts 形态）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentHarness, AgentMessage } from "@earendil-works/pi-agent-core";
import type { LnkpiToolContext } from "../tools/types.js";
import { registerPlanDisclosureHook } from "./plan-disclosure-wiring.js";
import { DISCLOSURE_MARKER } from "./plan-disclosure.js";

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

test("pending+narrowed ⇒ transform_context 末条注入状态消息", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-1",
		stateOf: () => ({ pending: true, narrowed: true, removed: ["upsert_media_node"] }),
	});
	const handler = handlers.find((h) => h.name === "transform_context")?.fn;
	assert.ok(handler, "必须注册 transform_context");
	const messages = [msg("user", "好，继续推进")];
	const out = (await handler({ messages, systemPrompt: "sys" } as never, undefined as never)) as {
		messages: AgentMessage[];
	};
	assert.equal(out.messages.length, messages.length + 1, "追加一条");
	assert.ok(JSON.stringify(out.messages.at(-1)).includes(DISCLOSURE_MARKER), "末条含披露");
	assert.equal(messages.length, 1, "不改原数组（纯函数契约）");
});

test("非 pending ⇒ messages 逐字节不变（返回 undefined）", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-2",
		stateOf: () => ({ pending: false, narrowed: true }),
	});
	const handler = handlers.find((h) => h.name === "transform_context")!.fn;
	const messages = [msg("user", "hi")];
	const out = await handler({ messages, systemPrompt: "sys" } as never, undefined as never);
	assert.equal(out, undefined, "零变更返回 undefined");
});

test("planKey 惰性求值：canvasSessionId 自愈后用新键判定", async () => {
	const { harness, handlers } = stubHarness();
	let canvas: string | undefined;
	const states: Record<string, { pending: boolean; narrowed: boolean }> = {
		"pi-key": { pending: false, narrowed: false },
		"canvas-late": { pending: true, narrowed: true },
	};
	registerPlanDisclosureHook(harness, {
		planKey: () => canvas ?? "pi-key",
		stateOf: (key) => states[key] ?? { pending: false, narrowed: false },
	});
	const handler = handlers.find((h) => h.name === "transform_context")!.fn;
	assert.equal(
		await handler({ messages: [msg("user", "x")], systemPrompt: "" } as never, undefined as never),
		undefined,
		"自愈前不注入",
	);
	canvas = "canvas-late";
	const out = (await handler(
		{ messages: [msg("user", "x")], systemPrompt: "" } as never,
		undefined as never,
	)) as { messages: AgentMessage[] };
	assert.ok(JSON.stringify(out.messages.at(-1)).includes(DISCLOSURE_MARKER), "自愈后按新键注入");
});

test("链式共存：前序 handler 的 messages patch 被保留（不吞 patch）", async () => {
	const { harness, handlers } = stubHarness();
	// 模拟前序 handler：先追加一条「来源标注」
	harness.hooks.on("transform_context", (async (event: { messages: AgentMessage[] }) => ({
		messages: [...event.messages, msg("user", "【来源标注】前序")],
	})) as never);
	registerPlanDisclosureHook(harness, {
		planKey: "sess-3",
		stateOf: () => ({ pending: true, narrowed: true }),
	});
	// hookmap 按注册顺序链式 replace：最后注册的披露 handler 看到的是前序 patch 后的 messages。
	// 这里显式模拟链式传递——把前序 handler 的输出喂给披露 handler。
	const prior = handlers[0].fn;
	const disclosure = handlers[1].fn;
	const priorOut = (await prior({ messages: [msg("user", "orig")], systemPrompt: "" } as never, undefined as never)) as {
		messages: AgentMessage[];
	};
	const out = (await disclosure(
		{ messages: priorOut.messages, systemPrompt: "" } as never,
		undefined as never,
	)) as { messages: AgentMessage[] };
	const texts = out.messages.map((m) => JSON.stringify(m));
	assert.ok(texts.some((t) => t.includes("【来源标注】前序")), "前序 patch 不丢");
	assert.ok(texts.some((t) => t.includes(DISCLOSURE_MARKER)), "本 handler patch 在");
});

test("幂等：末条已含披露 marker 时不重复注入", async () => {
	const { harness, handlers } = stubHarness();
	registerPlanDisclosureHook(harness, {
		planKey: "sess-4",
		stateOf: () => ({ pending: true, narrowed: true }),
	});
	const handler = handlers.find((h) => h.name === "transform_context")!.fn;
	const messages = [msg("user", "hi"), msg("user", `${DISCLOSURE_MARKER}已注入`)];
	const out = await handler({ messages, systemPrompt: "" } as never, undefined as never);
	assert.equal(out, undefined, "已注入则零变更");
});

test("kill switch off ⇒ 不注册 hook", () => {
	process.env.PI_RUNTIME_PLAN_STATE_DISCLOSURE = "off";
	try {
		const { harness, handlers } = stubHarness();
		registerPlanDisclosureHook(harness, {
			planKey: "sess-5",
			stateOf: () => ({ pending: true, narrowed: true }),
		});
		assert.equal(handlers.length, 0, "off 时逐字节旧行为");
	} finally {
		delete process.env.PI_RUNTIME_PLAN_STATE_DISCLOSURE;
	}
});
