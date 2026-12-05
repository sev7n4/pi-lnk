import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createProposePlanTool } from "./propose-plan.js";
import { getTodoState, resetTodoStoreForTest } from "./todo.js";
import { resetPlanState, isPlanPending, consumePlanExecutionSignal } from "../gate/plan-gate.js";
import { planGateEnabled } from "../runtime-config.js";
import type { PendingToolRegistry } from "../pending-registry.js";
import type { Metrics } from "../metrics.js";

/** stub registry：waitForUser 可编程返回。 */
function stubRegistry(resolution: Awaited<ReturnType<PendingToolRegistry["waitForUser"]>>): PendingToolRegistry {
	return { waitForUser: async () => resolution } as unknown as PendingToolRegistry;
}
const metrics = { observePlanProposed() {}, observePlanDecision() {}, observePlanGateBlocked() {}, observePlanAssumptions() {} } as unknown as Metrics;

const noopUpdate = () => {};
/** vendor AgentHarnessTool.execute 尾参 stub（invocation + chord Context）。 */
const invocation = {
	invocationId: "inv", operationId: "op", turnId: "t",
	getMemo: async () => undefined, setMemo: async () => {},
};
const ctx = { abortSignal: undefined, value: () => undefined, toString: () => "test" };

const CARD = { callId: "call-1" };

function toolCall(id: string, p: { summary: string; steps: { content: string; activeForm?: string }[]; explanation?: string; assumptions?: string[]; scope?: { inScope: string[]; outOfScope: string[] }; intent?: "script_freeze" }) {
	return { id, p };
}

describe("planGateEnabled kill switch", () => {
	it("缺省开；PI_RUNTIME_PLAN_GATE=off 关", () => {
		assert.equal(planGateEnabled({}), true);
		assert.equal(planGateEnabled({ PI_RUNTIME_PLAN_GATE: "off" }), false);
	});
});

describe("propose_plan 工具", () => {
	beforeEach(() => {
		resetTodoStoreForTest();
		resetPlanState("canvas-1");
	});

	it("execute：steps 全量落 todo store（pending + activeForm 透传）+ plan 置 idle + run 信号置位 + confirmed=true", async () => {
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
		const call = toolCall(CARD.callId, { summary: "三步配图", steps: [{ content: "建节点", activeForm: "正在建节点" }, { content: "生成图" }] });
		const res = await t.execute!(call.id, call.p, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		assert.deepEqual(getTodoState("canvas-1"), [
			{ id: "plan-1", content: "建节点", activeForm: "正在建节点", status: "pending" },
			{ id: "plan-2", content: "生成图", status: "pending" },
		]);
		const details = res.details as { plan: { decision: string; confirmed: boolean; summary: string } };
		assert.equal(details.plan.decision, "execute");
		assert.equal(details.plan.confirmed, true);
		assert.equal(isPlanPending("canvas-1"), false);
		assert.equal(consumePlanExecutionSignal("canvas-1"), true);
	});

	it("refine（选项）：保持拦写 + feedback 透传；todo 步骤仍落清单", async () => {
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["refine", "第二步换成竖版"] } }), metrics);
		const call = toolCall("c2", { summary: "s", steps: [{ content: "a" }] });
		const res = await t.execute!(call.id, call.p, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const details = res.details as { plan: { decision: string; confirmed: boolean; feedback?: string } };
		assert.equal(details.plan.decision, "refine");
		assert.equal(details.plan.feedback, "第二步换成竖版");
		assert.equal(details.plan.confirmed, false);
		assert.equal(isPlanPending("canvas-1"), true);
		assert.equal(getTodoState("canvas-1").length, 1);
	});

	it("refine（自由输入无选项）：values 全文作 feedback", async () => {
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["改成先出文案再配图"] } }), metrics);
		const call = toolCall("c3", { summary: "s", steps: [{ content: "a" }] });
		const res = await t.execute!(call.id, call.p, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const details = res.details as { plan: { decision: string; feedback?: string } };
		assert.equal(details.plan.decision, "refine");
		assert.equal(details.plan.feedback, "改成先出文案再配图");
	});

	it("keep：保持拦写；timeout / aborted：fail-closed 保持拦写", async () => {
		for (const [resolution, decision] of [
			[{ status: "answered", answers: { plan_confirm: ["keep"] } }, "keep"],
			[{ status: "timeout", answers: {} }, "timeout"],
			[{ status: "aborted" }, "aborted"],
		] as const) {
			resetPlanState("canvas-1");
			const t = createProposePlanTool(stubRegistry(resolution as never), metrics);
			const call = toolCall("cx", { summary: "s", steps: [{ content: "a" }] });
			const res = await t.execute!(call.id, call.p, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
			const details = res.details as { plan: { decision: string; confirmed: boolean } };
			assert.equal(details.plan.decision, decision);
			assert.equal(details.plan.confirmed, false);
			assert.equal(isPlanPending("canvas-1"), true, decision);
		}
	});

	it("确认卡经 onUpdate 下发（ask_user 通道同构：type=ask_user + callId + 三选项）", async () => {
		let update: { content: { text: string }[] } | undefined;
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
		const call = toolCall("c5", { summary: "三步配图", steps: [{ content: "a" }] });
		await t.execute!(call.id, call.p, (u: unknown) => { update = u as { content: { text: string }[] }; }, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		assert.ok(update);
		const card = JSON.parse(update!.content[0].text);
		assert.equal(card.ok, true);
		const cmd = card.canvasCommands[0];
		assert.equal(cmd.type, "ask_user");
		assert.equal(cmd.callId, "c5");
		assert.deepEqual(cmd.questions[0].options.map((o: { value: string }) => o.value), ["execute", "refine", "keep"]);
		assert.equal(cmd.questions[0].allowOther, true);
	});

	it("R2 + 2026-11-23 契约分层：征询题面独立于方案标题，二者不得同值（防确认卡双标题回归）", async () => {
		let update: { content: { text: string }[] } | undefined;
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
		const call = toolCall("c-r2", { summary: "完成QA质检 + 继续推进EP03剧本", steps: [{ content: "做 QA" }] });
		await t.execute!(call.id, call.p, (u: unknown) => { update = u as { content: { text: string }[] }; }, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const cmd = JSON.parse(update!.content[0].text).canvasCommands[0];
		const q = cmd.questions[0];
		assert.equal(q.question, "是否按此方案执行？", "题面必须是宿主固定征询语，不得复用方案标题");
		assert.equal(q.plan.summary, "完成QA质检 + 继续推进EP03剧本", "方案标题仍由模型参数提供");
		assert.notEqual(q.question, q.plan.summary, "R2：外层题干不得等于内层方案标题");
	});

	it("P0-1/P0-2/P1-1：details 同时含 todo（供 task_list 投影）与 plan（steps+explanation），确认卡 questions[0].plan.steps 透传", async () => {
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
		const call = toolCall("c6", {
			summary: "三步做视频",
			explanation: "先脚本再封面最后成片，分步可控",
			steps: [{ content: "写脚本", activeForm: "正在写脚本" }, { content: "做封面" }, { content: "出成片" }],
		});
		const res = await t.execute!(call.id, call.p, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const details = res.details as {
			todo?: { snapshot: unknown[]; diff: { list?: unknown[]; updates: unknown[] } };
			plan?: { summary: string; explanation?: string; steps: unknown[]; decision: string };
			canvasCommands: { type: string; callId: string; questions: { plan?: { summary: string; explanation?: string; steps: unknown[] } }[] }[];
		};
		// P0-1：todo 投影载体存在，且 diff.list 含 3 步 → extractTaskEvents 将派生 task_list
		assert.ok(details.todo, "details.todo 必须存在（供 extractTaskEvents 派生 task_list）");
		assert.equal(details.todo!.snapshot.length, 3);
		assert.ok(details.todo!.diff.list && details.todo!.diff.list.length === 3, "diff.list 含 3 步 → task_list 将发射");
		// P0-2 + P1-1：plan 承载步骤与说明
		assert.equal(details.plan!.summary, "三步做视频");
		assert.equal(details.plan!.explanation, "先脚本再封面最后成片，分步可控");
		assert.equal((details.plan!.steps as unknown[]).length, 3);
		// 确认卡 payload 透传 plan.steps（前端 AskUserCard 据此渲染方案本体）
		const q = details.canvasCommands[0].questions[0];
		assert.ok(q.plan, "确认卡 question 必须携带 plan");
		assert.equal(q.plan!.summary, "三步做视频");
		assert.equal(q.plan!.explanation, "先脚本再封面最后成片，分步可控");
		assert.equal(q.plan!.steps.length, 3);
	});

	it("A-3：assumptions/scope 透传 plan 工件（details.plan + question.plan）+ 显式化打点 present", async () => {
		const observed: boolean[] = [];
		const m = {
			observePlanProposed() {}, observePlanDecision() {}, observePlanGateBlocked() {},
			observePlanAssumptions(present: boolean) { observed.push(present); },
		} as unknown as Metrics;
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), m);
		const call = toolCall(CARD.callId, {
			summary: "三步配图",
			steps: [{ content: "建节点" }],
			assumptions: ["目标画布为空", "素材已上传"],
			scope: { inScope: ["生成 1 张配图"], outOfScope: ["排版与文案"] },
		});
		let update: { content: { text: string }[] } | undefined;
		const res = await t.execute!(call.id, call.p, (u: unknown) => { update = u as { content: { text: string }[] }; }, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const details = res.details as { plan: { assumptions?: string[]; scope?: { inScope: string[]; outOfScope: string[] } } };
		assert.deepEqual(details.plan.assumptions, ["目标画布为空", "素材已上传"]);
		assert.deepEqual(details.plan.scope, { inScope: ["生成 1 张配图"], outOfScope: ["排版与文案"] });
		const card = JSON.parse(update!.content[0].text);
		const q = card.canvasCommands[0].questions[0];
		assert.deepEqual(q.plan.assumptions, ["目标画布为空", "素材已上传"]);
		assert.deepEqual(q.plan.scope, { inScope: ["生成 1 张配图"], outOfScope: ["排版与文案"] });
		assert.deepEqual(observed, [true]);
	});

	it("A-3：不传 assumptions/scope ⇒ plan 工件无这两个键（键不出现纪律）+ 打点 absent", async () => {
		const observed: boolean[] = [];
		const m = {
			observePlanProposed() {}, observePlanDecision() {}, observePlanGateBlocked() {},
			observePlanAssumptions(present: boolean) { observed.push(present); },
		} as unknown as Metrics;
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), m);
		const call = toolCall(CARD.callId, { summary: "s", steps: [{ content: "a" }] });
		const res = await t.execute!(call.id, call.p, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const details = res.details as { plan: Record<string, unknown> };
		assert.ok(!("assumptions" in details.plan), "未传 assumptions 不得出现该键");
		assert.ok(!("scope" in details.plan), "未传 scope 不得出现该键");
		assert.deepEqual(observed, [false]);
	});

	it("intent:'script_freeze' 时 question 带标识；缺省时 question 逐字不变", async () => {
		const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
		const base = { summary: "冻结剧本", steps: [{ content: "写正文" }] };
		const plain = await t.execute!("c0", base, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const tagged = await t.execute!("c1", { ...base, intent: "script_freeze" }, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
		const qPlain = (plain.details as { canvasCommands: Array<{ questions: Array<Record<string, unknown>> }> }).canvasCommands[0].questions[0];
		const qTagged = (tagged.details as { canvasCommands: Array<{ questions: Array<Record<string, unknown>> }> }).canvasCommands[0].questions[0];
		assert.equal("intent" in qPlain, false);
		assert.equal(qTagged.intent, "script_freeze");
		assert.equal(qTagged.id, "plan_confirm");
		assert.equal(qTagged.question, "是否按此方案执行？");
		assert.deepEqual(qTagged.options, qPlain.options);
	});
});
