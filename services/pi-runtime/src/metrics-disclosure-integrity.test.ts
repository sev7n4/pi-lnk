/**
 * 指标去假绿（L3）+ 压缩摘要纪律（L4）— 失败测试先行（RED）。
 *
 * L3 缺陷：生产 metrics `narrow=1/restore=2` 全绿，而实际 seq=12520 的「还原」是
 * **空转写回**（写回值与窄化态逐字节相同）⇒ 空转也计 restore 成功 ⇒ 监控失明。
 * 同时「narrowed ≠ pending」这一事故直接信号**完全不可观测**。
 *
 * L4 缺陷：压缩摘要把模型自报的「工具不可用」升格为 confirmed 事实
 * （实测 `Tool limitation (confirmed)` / `session-level constraint`）⇒ 后续每轮复述、
 * 从不复查（认知固化）。
 *
 * 参照：spec 2026-12-12-gate-toolset-restore-rootfix-design.md §3-L3 / §3-L4。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Metrics } from "./metrics.js";
import { COMPACTION_RETENTION_INSTRUCTIONS } from "./compaction-summary.js";

/* ===== L3 指标去假绿 ===== */

test("L3-1 空转还原（restoredCount=0）计 noop，**不得**计 restore 成功", () => {
	const m = new Metrics();
	m.observeToolsetGateNarrow("restore", 0);
	const out = m.render(0, "test");
	assert.match(out, /pi_runtime_toolset_gate_narrow_total\{kind="restore",outcome="noop"\} 1/);
	assert.doesNotMatch(
		out,
		/pi_runtime_toolset_gate_narrow_total\{kind="restore",outcome="applied"\}/,
		"空转不得计 restore 成功——生产事故正是被这个假绿掩盖",
	);
});

test("L3-1 b 实际还原（restoredCount>0）计 applied", () => {
	const m = new Metrics();
	m.observeToolsetGateNarrow("restore", 19);
	const out = m.render(0, "test");
	assert.match(out, /pi_runtime_toolset_gate_narrow_total\{kind="restore",outcome="applied"\} 1/);
	assert.doesNotMatch(out, /outcome="noop"/);
});

test("L3-1 c 窄化计 narrow/applied（既有 kind 标签保留，Prometheus 契约不破）", () => {
	const m = new Metrics();
	m.observeToolsetGateNarrow("narrow", 19);
	const out = m.render(0, "test");
	assert.match(out, /pi_runtime_toolset_gate_narrow_total\{kind="narrow",outcome="applied"\} 1/);
});

test("L3-2 异常态可观测：narrowed ≠ pending 计 state_mismatch", () => {
	const m = new Metrics();
	m.observeToolsetGateAnomaly("state_mismatch");
	m.observeToolsetGateAnomaly("state_mismatch");
	const out = m.render(0, "test");
	assert.match(
		out,
		/pi_runtime_toolset_gate_anomaly_total\{kind="state_mismatch"\} 2/,
		"「记账说已窄化但门禁已解锁」是本次事故的直接信号，必须可观测",
	);
});

test("L3-2 b 异常态零样本不渲染数据行（与既有 Map 族同款）", () => {
	const m = new Metrics();
	const out = m.render(0, "test");
	assert.doesNotMatch(out, /pi_runtime_toolset_gate_anomaly_total\{/);
	assert.ok(out.includes("pi_runtime_toolset_gate_anomaly_total"), "HELP/TYPE 仍在");
});

test("L3-3 既有 kind 维度不破：无 outcome 的旧调用仍按 applied 计数（向后兼容）", () => {
	const m = new Metrics();
	(m.observeToolsetGateNarrow as (k: string, c?: number) => void)("narrow");
	const out = m.render(0, "test");
	assert.match(out, /pi_runtime_toolset_gate_narrow_total\{kind="narrow",outcome="applied"\} 1/);
});

/* ===== L4 压缩摘要纪律 ===== */

test("L4-1 保留段含「工具可用性」纪律：模型自报约束不得升格为 confirmed 事实", () => {
	const s = COMPACTION_RETENTION_INSTRUCTIONS;
	assert.match(s, /工具/, "缺工具可用性相关纪律");
	assert.match(
		s,
		/不得.*(升格|当作|视为).*(confirmed|已确认|既定事实|事实)/,
		"缺「模型自报不得升格为 confirmed 事实」纪律句",
	);
});

test("L4-3 追加后长度仍在 800 字符上限内（纯 token 成本约束）", () => {
	assert.ok(
		COMPACTION_RETENTION_INSTRUCTIONS.length <= 800,
		`保留段过长（${COMPACTION_RETENTION_INSTRUCTIONS.length}），会白烧摘要 token`,
	);
});

test("L4-4 保留段不含反引号 / ${}（vendor prompt 拼接安全）", () => {
	assert.doesNotMatch(COMPACTION_RETENTION_INSTRUCTIONS, /`/);
	assert.doesNotMatch(COMPACTION_RETENTION_INSTRUCTIONS, /\$\{/);
});
