/**
 * 刀 2「门禁拒绝不等于结算」单测
 *（spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2）。
 *
 * 根因（生产实证 S2，2026-12-08）：
 *   propose 被**门禁拒绝**（invalid_ref_slots / missing_object_slot_section /
 *   invalid_mode_or_capability / ref_upstream_not_ready）⇒ 提议**没落盘、无任何副作用**
 *   （节点仍 draft、没有确认卡、没有生成记录）。
 *   旧口径把「被拒绝」也算「结算」⇒ latch 锁死本轮 ⇒ 模型修好节点后（上游参考出图、
 *   补好对象引用段）**在同一轮**再提议被拦 ⇒ 节点永远停在 draft，而模型仍对用户
 *   宣称「生成确认卡此刻挂在画布上」（根因 D：虚假承诺）。
 *
 * 修法（两层）：
 *   ① store 层：markProposed({rejected}) 标记「无副作用失败」⇒ shouldBlockRePropose
 *      在**拒绝预算**内放行（默认 2 次/轮），超预算才重新锁死。
 *   ② gate 层：checkProposeGate 命中超预算时 kind='reject_budget'，reason 要求
 *      「把拒绝原因如实告诉用户」。
 *
 * ⭐ 护栏不破：成功提议（confirmed / timeout 等有副作用结算）仍然锁死本轮——
 *   老黄牛死循环护栏（2026-11-02 RCA v2 §4-A1）必须逐字节保留。
 *
 * 变异纪律：
 *   - 删 `if (rec.rejected) return (rec.rejects ?? 0) > rejectBudget;` → 「拒绝不锁死」用例必须红；
 *   - 把 rejected 归入旧语义（return !rec.transient）→ 同上必须红；
 *   - 删拒绝预算上限（return false）→ 「超预算被拦」用例必须红；
 *   - 删跨轮清零 → 「跨轮重置」用例必须红。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentHarness } from "@earendil-works/pi-agent-core";
import { GenerationGateStore, GATE_REJECT_ERROR_CODES } from "./generation-gate.js";
import { PendingToolRegistry } from "../pending-registry.js";
import { checkProposeGate, registerProposeGateHooks } from "./propose-gate.js";
import type { LnkpiToolContext } from "../tools/types.js";

function fakeClient(response: unknown) {
	return { post: async () => response };
}

function nodeWith(status: string) {
	return { data: { status } };
}

// ── store 层：拒绝计数与预算 ─────────────────────────────────────────────

test("刀2：被门禁拒绝（rejected）在本轮内**不锁死**重提议（预算内）", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	assert.equal(s.rejectCount("sess1", "n_1"), 1);
	// 预算 2 ⇒ 拒绝 1 次远未超预算 ⇒ 放行重提（旧口径这里会返回 true = 锁死）
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), false);
});

test("刀2：拒绝次数按 turn 累计，超预算才锁死", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // rejects=1
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), false);
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // rejects=2
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), false);
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // rejects=3 > 2
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), true);
});

test("刀2：预算 = 0 ⇒ 退回旧行为（拒绝也锁死本轮，逃生口）", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	// 预算 0 ⇒ rejects(1) > 0 ⇒ 锁死，与本刀上线前语义一致（回滚出口可验证）
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 0), true);
});

test("刀2：拒绝计数跨轮清零（用户下一条消息后重新给满预算）", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // rejects=3
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), true);
	s.bumpUserTurn("sess1");
	assert.equal(s.rejectCount("sess1", "n_1"), 0);
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), false);
});

test("刀2：跨轮后新的拒绝**从 1 重新计数**（不是接着上一轮累加到 4）", () => {
	// ⭐ 这条才是 markProposed 里 `prev.turn === turn ? prev.rejects : 0` 的守门用例：
	// 少了 turn 条件，新一轮的拒绝会接着上一轮累加 ⇒ 用户每发一条消息只少一次重试机会。
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // 上一轮 rejects=3
	s.bumpUserTurn("sess1");
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // 新一轮 ⇒ 期望 1
	assert.equal(s.rejectCount("sess1", "n_1"), 1);
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), false);
});

test("刀2：成功提议后拒绝计数归零（重试成功 ⇒ 不再受限）", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true });
	s.markProposed("sess1", "n_1", { confirmed: false, rejected: true }); // rejects=2
	assert.equal(s.rejectCount("sess1", "n_1"), 2);
	s.markProposed("sess1", "n_1", { confirmed: true }); // 成功结算
	assert.equal(s.rejectCount("sess1", "n_1"), 0);
});

test("刀2：老黄牛护栏回归——成功提议后仍然锁死本轮（confirmed 结算不因 rejected 逻辑而放行）", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: true });
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), true);
});

test("刀2：老黄牛护栏回归——timeout 等有副作用结算仍然锁死本轮", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false }); // 既非 transient 也非 rejected
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), true);
});

test("刀2：missing_refs（transient）语义不变——不锁死、无拒绝计数", () => {
	const s = new GenerationGateStore();
	s.markProposed("sess1", "n_1", { confirmed: false, transient: true });
	assert.equal(s.shouldBlockRePropose("sess1", "n_1", 2), false);
	assert.equal(s.rejectCount("sess1", "n_1"), 0);
});

test("刀2：拒绝码白名单覆盖生产实证的全部门禁 reason（含新增 ref_upstream_not_ready）", () => {
	for (const code of [
		"invalid_ref_slots",
		"missing_object_slot_section",
		"invalid_mode_or_capability",
		"ref_upstream_not_ready",
	]) {
		assert.equal(GATE_REJECT_ERROR_CODES.has(code), true, `${code} 必须进白名单`);
	}
	// ⭐ 白名单而非黑名单：未登记的码默认**不**进白名单 ⇒ 维持旧锁死语义（保守）
	assert.equal(GATE_REJECT_ERROR_CODES.has("missing_refs"), false, "missing_refs 走 transient 口径，不进拒绝白名单");
	assert.equal(GATE_REJECT_ERROR_CODES.has("some_unknown_reason"), false, "未知码必须保守（不进白名单）");
});

// ── gate 层：checkProposeGate 的拒绝预算裁决 ────────────────────────────

test("刀2 gate：被拒一次后同轮重提在预算内放行（生产 S2 事故形态的正解）", async () => {
	const store = new GenerationGateStore();
	store.markProposed("s1", "n1", { confirmed: false, rejected: true });
	const r = await checkProposeGate(
		store,
		new PendingToolRegistry(),
		fakeClient(nodeWith("draft")),
		"s1",
		"propose_generation",
		{ node_id: "n1" },
	);
	assert.equal(r.allowed, true, `被拒一次不得锁死本轮：${r.reason ?? ""}`);
});

test("刀2 gate：拒绝次数超预算 → 拦，kind='reject_budget'，reason 要求如实告知用户", async () => {
	const store = new GenerationGateStore();
	for (let i = 0; i < 3; i++) store.markProposed("s1", "n1", { confirmed: false, rejected: true });
	const r = await checkProposeGate(
		store,
		new PendingToolRegistry(),
		fakeClient(nodeWith("draft")),
		"s1",
		"propose_generation",
		{ node_id: "n1" },
	);
	assert.equal(r.allowed, false);
	assert.equal(r.kind, "reject_budget");
	assert.match(r.reason ?? "", /如实告诉用户/, `reason 必须是行动指令：${r.reason}`);
});

test("刀2 gate：老黄牛护栏回归——成功提议后同轮再提仍被 latch 拦", async () => {
	const store = new GenerationGateStore();
	store.markProposed("s1", "n1", { confirmed: true });
	const r = await checkProposeGate(
		store,
		new PendingToolRegistry(),
		fakeClient(nodeWith("draft")),
		"s1",
		"propose_generation",
		{ node_id: "n1" },
	);
	assert.equal(r.allowed, false);
	assert.equal(r.kind, "latch");
});

test("刀2 gate：在途护栏回归——registry 有未结算 pending 仍被拦", async () => {
	const store = new GenerationGateStore();
	const registry = new PendingToolRegistry();
	registry.waitForUser("canvas1", "callP", "propose_generation", 60_000, { nodeId: "n1" });
	try {
		const r = await checkProposeGate(
			store,
			registry,
			fakeClient(nodeWith("draft")),
			"s1",
			"propose_generation",
			{ node_id: "n1" },
			{ canvasSessionId: "canvas1" },
		);
		assert.equal(r.allowed, false);
		assert.equal(r.kind, "pending");
	} finally {
		registry.abortAll("canvas1");
	}
});

// ── 观测接线：kind 名漂移守门 ───────────────────────────────────────────

test("刀2 接线：超预算拦截 → metrics 观测到 kind='reject_budget'（防 kind 名漂移/漏打点）", async () => {
	// ⭐ 这条守的是「规格 §2.2 观察指标」：指标名 pi_runtime_propose_gate_blocked_total{kind="reject_budget"}
	// 靠 observeProposeGateBlocked 的**通用 kind 透传**自动出现；若将来有人把 kind 改名或漏打点，
	// 生产上就看不到「模型在被拒路径上死循环」的信号。
	const store = new GenerationGateStore();
	for (let i = 0; i < 3; i++) store.markProposed("s1", "n1", { confirmed: false, rejected: true });
	const blocked: string[] = [];
	const handlers = new Map<string, (event: never) => Promise<unknown>>();
	const harness = {
		hooks: {
			on: (name: string, fn: never) => {
				handlers.set(name, fn as never);
			},
		},
	} as unknown as AgentHarness<LnkpiToolContext>;
	registerProposeGateHooks(harness, {
		sessionKey: "s1",
		store,
		registry: new PendingToolRegistry(),
		client: fakeClient(nodeWith("draft")),
		canvasKey: () => "canvas1",
		metrics: { observeProposeGateBlocked: (kind: string) => blocked.push(kind) },
	});
	const beforeTool = handlers.get("before_tool")!;
	const out = (await beforeTool({
		toolName: "propose_generation",
		args: { node_id: "n1" },
	} as never)) as { block?: { reason?: string } };
	assert.ok(out?.block?.reason?.includes("如实告诉用户"), `reason 必须是行动指令：${out?.block?.reason}`);
	assert.deepEqual(blocked, ["reject_budget"], "metrics 必须观测到 kind=reject_budget");
});
