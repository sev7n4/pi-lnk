/**
 * B-1 toolset-overlay 纯函数测试（plan 2026-11-16-b1-gate-toolset-narrow-plan.md §2-D3/D4）。
 * 行为级（wiring 直调 fake lane）在 plan-gate-wiring.test.ts；这里钉差分语义边界。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeNarrow, computeRestore, computeRestored } from "./toolset-overlay.js";

const TIERS = new Map<string, string | undefined>([
	["w1", "write_light"],
	["w2", "destructive"],
	["g", "gen"],
	["gb", "graph_batch"],
	["r", "read"],
	["u", "ui_command"],
	["s", "skill"],
	["x", undefined], // 注册表外 / tier 未知
]);

test("computeNarrow：只移除 gated tier 写工具；豁免名单与未知 tier 放行", () => {
	const out = computeNarrow(["w1", "w2", "g", "gb", "todo_write", "spawn_subagent", "r", "u", "s", "x"], TIERS);
	assert.deepEqual(out.sort(), ["g", "gb", "w1", "w2"]);
});

test("computeNarrow：豁免名单（todo_write/spawn_subagent）即使 tier gated 也不移除", () => {
	const tiers = new Map([
		["todo_write", "write_light"],
		["spawn_subagent", "write_light"],
	]);
	assert.deepEqual(computeNarrow(["todo_write", "spawn_subagent"], tiers), []);
});

test("computeRestore：合并加回去重，保留现集（tool_search 激活不被覆盖）", () => {
	assert.deepEqual(
		computeRestore(["r", "undo"], ["w1", "w2"]),
		["r", "undo", "w1", "w2"],
	);
	assert.deepEqual(
		computeRestore(["r", "w1"], ["w1"]), // 已在现集的 removed 不重复
		["r", "w1"],
	);
});

/**
 * K1 不变量（spec 2026-12-23-prompt-single-truth-design.md §4.3）：
 * **还原目标集恒含 base 的每一个元素**（常驻工具一个不少）。
 *
 * ## 为什么这条要显式钉住（而非只靠集成测试）
 *
 * 生产事故（会话 cmx78m7kg05aoo801dvkuqlsm）的根因是「还原基线误用 current」：
 * 二次窄化把记账覆写成空 ⇒ `computeRestore(current, [])` 退化为空转写回
 * ⇒ 写工具**永久**不可见。L0 已把它改成 `computeRestored(base, activated)`
 * （幂等投影，与记账无关），`toolset-restore.test.ts` 有 13 条集成判据覆盖。
 *
 * ⛔ 但集成判据**不覆盖「base 元素恒在」这条纯函数性质**——
 * 若后续重构把 `computeRestored` 改回 `computeRestore(current, ...)` 形态，
 * 某些集成用例仍可能绿（它们从「已完整的初始集」出发）。
 * ⇒ 本条把该不变量提为**显式命名判据**，落在纯函数上（不重复集成测试）。
 */
test("K1 不变量：computeRestored 的输出恒含 base 的每一个元素（还原基线不得退回 current）", () => {
	const base = ["w1", "w2", "g", "tool_search"];
	// activated 为空 / 非空 / 与 base 有交集 —— 三种形态都必须恒含 base。
	for (const activated of [[], ["undo"], ["w1", "undo"]]) {
		const out = computeRestored(base, activated);
		for (const n of base) {
			assert.ok(out.includes(n), `还原目标集丢了常驻工具 \`${n}\`（activated=${JSON.stringify(activated)}）`);
		}
	}
	// ⭐ 变异形态：把 base 换成 current（事故原形）⇒ 恒含性立即不成立 ⇒ 本判据 RED。
	const mutated = computeRestore(["w1"], []); // 只剩 current 里的
	assert.equal(mutated.includes("w2"), false, "变异形态本身不含 w2 ⇒ 与 K1 判定形成对照");
});
