/** ask_user 阻塞分支（spec 2026-09-30-ask-user-blocking，B-1/B-5）：
 * 阻塞开（缺省 + registry 注入）→ 卡片带 callId、等待 answer 同 turn 续行；
 * off（ASK_USER_BLOCKING=off 或无 registry）→ 逐字节 v1 旧行为（立即返回、无 callId、不注册 pending）。
 * 铁律（B-4）：registry resolve 不 reject——超时/中止以正常值交还。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAskUserTools } from "./ask-user.js";
import { PendingToolRegistry } from "../pending-registry.js";

function lastText(result: { content: Array<{ type: string; text?: string }> }): string {
	const block = result.content[0];
	assert.ok(block && block.type === "text" && typeof block.text === "string");
	return block.text;
}

describe("ask_user 工具描述：单回合只调一次 / 不串行重发（P1-c，2026-11-08 根因修复）", () => {
	it("描述明确约束：同一回合只允许调用一次 ask_user，禁止连续多次逐张发卡", () => {
		const [tool] = createAskUserTools(new PendingToolRegistry());
		const desc = (tool as unknown as { description: string }).description;
		assert.ok(desc.includes("同一回合只允许调用一次 ask_user"), "必须约束单回合只调一次");
		assert.ok(desc.includes("禁止在同一回合内连续多次调用 ask_user"), "必须禁止串行重发");
		assert.ok(desc.includes("合并进这一张卡片"), "必须指引合并到同一张卡片");
	});
	it("描述明确约束：已在「用户已确认的偏好」里的维度不得再问", () => {
		const [tool] = createAskUserTools(new PendingToolRegistry());
		const desc = (tool as unknown as { description: string }).description;
		assert.ok(desc.includes("用户已确认的偏好"), "必须引用 confirmedPreferences 去重维度");
		assert.ok(desc.includes("不得再问"), "必须约束已确认维度不再问");
	});
});

describe("ask_user 阻塞分支（B-1/B-5）", () => {
	it("开关缺省开 + registry 注入 → 等待 answer 后同 promise 返回答案", async () => {
		const reg = new PendingToolRegistry();
		const [tool] = createAskUserTools(reg);
		const questions = [{ id: "style", question: "风格？", options: [{ label: "水墨", value: "ink" }] }];
		const updates: unknown[] = [];
		const pending = tool.execute!(
			"call-1",
			{ questions },
			(u) => updates.push(u),
			{ sessionId: "canvas-1" } as never,
			undefined as never,
			undefined as never,
		);
		// 卡片 payload 带 callId（前端提交依据）
		const card = (await Promise.race([pending.then(() => null), Promise.resolve(true)]));
		assert.ok(card); // execute 未提前返回（还在等待）
		const answered = reg.answer("canvas-1", "call-1", { style: ["ink"] });
		assert.equal(answered.deduped, false);
		const result = (await pending) as { content: Array<{ type: string; text: string }>; details: Record<string, unknown> };
		assert.match(lastText(result), /answered/);
		assert.match(lastText(result), /ink/);
		// onUpdate 下发的卡片（tool_execution_update 派生 canvas_command）：type=ask_user + callId
		assert.equal(updates.length, 1);
		const cardCmd = (
			updates[0] as { details: { canvasCommands: Array<Record<string, unknown>> } }
		).details.canvasCommands[0];
		assert.equal(cardCmd.type, "ask_user");
		assert.equal(cardCmd.callId, "call-1");
	});

	it("registry.cancel（abort 联动）→ 返回「用户已中止」文本，不抛错", async () => {
		const reg = new PendingToolRegistry();
		const [tool] = createAskUserTools(reg);
		const questions = [{ id: "q", question: "Q", options: [{ label: "A", value: "a" }] }];
		const pending = tool.execute!("c", { questions }, () => {}, { sessionId: "s" } as never, undefined as never, undefined as never);
		reg.abortAll("s");
		const result = (await pending) as { content: Array<{ type: string; text: string }> };
		assert.match(lastText(result), /中止/);
	});

	it("超时 → 全部题目标 skipped，且不交还任何部分答案（2026-10-02 删 recordPartial）", async () => {
		const reg = new PendingToolRegistry();
		const [tool] = createAskUserTools(reg, { timeoutMs: 20 });
		const questions = [
			{ id: "style", question: "风格？", options: [{ label: "水墨", value: "ink" }] },
			{ id: "count", question: "张数？", options: [{ label: "1", value: "1" }] },
		];
		const pending = tool.execute!("c", { questions }, () => {}, { sessionId: "s" } as never, undefined as never, undefined as never);
		const result = (await pending) as { content: Array<{ type: string; text: string }> };
		const text = lastText(result);
		// 没有 partial 通道：超时就是「一分没拿到」，模型不该基于半个答案推进
		assert.match(text, /未作答/);
		assert.match(text, /skipped/);
		assert.doesNotMatch(text, /ink/);
		assert.doesNotMatch(text, /partial/);
		// 两题都在 skipped 里（不是只标没答的那几题）
		assert.match(text, /"id":"style","skipped":true/);
		assert.match(text, /"id":"count","skipped":true/);
		// D7：每题附确定性推荐默认（首选项 label，不带 value ⇒ 不冒充用户答案/偏好）
		assert.match(text, /"recommended":\{"label":"水墨"\}/);
		assert.match(text, /"recommended":\{"label":"1"\}/);
		assert.match(text, /不得声称用户已选/);
		assert.match(text, /逐字复述所采用选项的完整名称/);
	});

	it("waiting 事件带题面（meta.questionTitle）——前端状态行能显示「等待你作答：…」", async () => {
		let seen: { meta?: { questionTitle?: string } } | undefined;
		const reg = new PendingToolRegistry({
			onWaitStart: (info) => { seen = info; },
		});
		const [tool] = createAskUserTools(reg, { timeoutMs: 20 });
		const questions = [{ id: "style", question: "风格？", options: [{ label: "水墨", value: "ink" }] }];
		void tool.execute!("c", { questions }, () => {}, { sessionId: "s" } as never, undefined as never, undefined as never);
		// 事件在 waitForUser 注册当拍下发，不等超时也要能看到
		assert.equal(seen!.meta?.questionTitle, "风格？");
		// 不悬着：放它超时 settle，避免定时器泄漏进后续用例
		await new Promise((r) => setTimeout(r, 40));
	});

	it("开关 off（env ASK_USER_BLOCKING=off）→ 逐字节旧行为：立即返回无 callId 等待", async () => {
		const prev = process.env.ASK_USER_BLOCKING;
		process.env.ASK_USER_BLOCKING = "off";
		try {
			const reg = new PendingToolRegistry();
			const [tool] = createAskUserTools(reg);
			const questions = [{ id: "q", question: "Q", options: [{ label: "A", value: "a" }] }];
			const result = (await tool.execute!("c", { questions }, () => {}, { sessionId: "s" } as never, undefined as never, undefined as never)) as { details: { canvasCommands: Array<Record<string, unknown>> } };
			const cmd = result.details.canvasCommands[0];
			assert.equal(cmd.type, "ask_user");
			assert.equal(cmd.callId, undefined); // off 分支无 callId
			assert.equal(reg.hasPending("s"), false); // 未注册 pending
		} finally {
			if (prev === undefined) delete process.env.ASK_USER_BLOCKING;
			else process.env.ASK_USER_BLOCKING = prev;
		}
	});

	it("T2 契约强制：题目数 >4 → 返回 invalidArgs tool_result，不注册 pending（卡片永不收到越界数据）", async () => {
		const reg = new PendingToolRegistry();
		const [tool] = createAskUserTools(reg);
		const questions = Array.from({ length: 5 }, (_, i) => ({
			id: `q${i}`, question: `Q${i}`, options: [{ label: "A", value: "a" }],
		}));
		const result = (await tool.execute!("c", ({ questions } as never), () => {}, { sessionId: "s" } as never, undefined as never, undefined as never)) as { content: Array<{ type: string; text: string }>; details: Record<string, unknown> };
		assert.match(lastText(result), /invalidArgs/);
		assert.match(lastText(result), /上限 4/);
		assert.equal(reg.hasPending("s"), false); // 未进入等待 → 越界卡不会渲染
	});

	it("T2 契约强制：畸形题（空 options）→ 被拒，带精确指引", async () => {
		const reg = new PendingToolRegistry();
		const [tool] = createAskUserTools(reg);
		const questions = [{ id: "q", question: "Q", options: [] as Array<{ label: string; value: string }> }];
		const result = (await tool.execute!("c", ({ questions } as never), () => {}, { sessionId: "s" } as never, undefined as never, undefined as never)) as { content: Array<{ type: string; text: string }>; details: Record<string, unknown> };
		assert.match(lastText(result), /invalidArgs/);
		assert.match(lastText(result), /至少要有 1 个选项/);
		assert.equal(reg.hasPending("s"), false);
	});

	it("T2 契约强制：合法 ≤4 题 → 正常进入等待，不误杀", async () => {
		const reg = new PendingToolRegistry();
		const [tool] = createAskUserTools(reg);
		const questions = [{ id: "q", question: "Q", options: [{ label: "A", value: "a" }] }];
		const pending = tool.execute!("c", { questions }, () => {}, { sessionId: "s" } as never, undefined as never, undefined as never);
		const stillWaiting = await Promise.race([pending.then(() => false), Promise.resolve(true)]);
		assert.equal(stillWaiting, true); // 进入等待（合法放行）
		reg.abortAll("s");
	});
});
