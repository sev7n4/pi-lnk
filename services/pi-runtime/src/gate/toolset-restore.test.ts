/**
 * 门禁声明集还原根治（L0）— 失败测试先行（RED）。
 *
 * 缺陷来源：生产会话 cmx78m7kg05aoo801dvkuqlsm 的 `pi.lane.config` 声明集变更全史——
 * seq=11732 二次窄化时 `computeNarrow(current)=[]` ⇒ `setToolsetNarrow(key,true,[])`
 * **用空名单覆盖了有效摘除记账** ⇒ seq=12520 execute 后的「还原」写回与窄化态
 * 逐字节相同（identicalToPrev=true, +0/-0）⇒ 写工具永久不可见。
 *
 * ⚠️ **判据必须打在生产形态的路径上**：窄化覆写发生在 **after_tool**（propose_plan
 * 终态触发），而 before_run 路径有 `pending === narrowed` 短路 ⇒ 二次 before_run
 * **根本不会进窄化分支**（写在 before_run 上的判据会「因错误原因通过」＝假绿）。
 * ⇒ 本文件的二次窄化一律用 after_tool 触发，与生产 seq=11732 同形。
 *
 * 本文件钉两条判据：
 *   ① 窄化分支**不得**覆写已有的有效摘除名单（记账面）；
 *   ② 还原**不依赖记账**——幂等投影重算（base ∪ activated），记账丢失/被覆写/
 *      进程重启都**不影响正确性**（正确性面）。
 *
 * 参照：spec docs/superpowers/specs/2026-12-12-gate-toolset-restore-rootfix-design.md §3-L0。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentHarness, Context } from "@earendil-works/pi-agent-core";
import type { LnkpiToolContext } from "../tools/types.js";
import { registerPlanGateHooks } from "./plan-gate-wiring.js";
import {
	getToolsetNarrow,
	markPlanDecision,
	resetPlanState,
	setToolsetNarrow,
} from "./plan-gate.js";
import { computeRestored } from "./toolset-overlay.js";

// ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md）：本文件专测**窄化行为**
// （L0 记账/还原）⇒ 在**窄化回滚态**（PI_RUNTIME_PLAN_TOOLSET_NARROW=on）下运行，
// 保持旧行为判据逐条有效（回滚出口必须始终可用 ⇒ 它的行为必须有护栏）。
// L1 默认态（不窄化 ⇒ 声明集恒定）的判据在 gate/gate-before-tool-only.test.ts。
// 注：node:test 每个测试文件独立进程 ⇒ 文件级 env 不污染其它文件。
process.env.PI_RUNTIME_PLAN_TOOLSET_NARROW = "true";

const TIERS = new Map<string, string | undefined>([
	["write_a", "write_light"], // gated 写工具
	["gen_a", "gen"], // gated 写工具
	["read_a", "read"],
	["tool_search", "skill"],
	["undo", "skill"], // 延迟集代表：tool_search 激活后并入 declared set
]);

/** 记账式 fake lane（与 plan-gate-wiring.test.ts 同款，直调 handler 不驱动真实 run）。 */
function setup(
	key: string,
	initial: string[],
	opts?: {
		base?: string[];
		activated?: string[];
		/** 模拟 vendor 拒绝/裁剪：写盘时被剔除的工具名（`activeToolNames ⊆ config.tools` 校验等）。 */
		clipRejected?: string[];
		/** 异常态打点收集器（`observeToolsetGateAnomaly` 的 kind）。 */
		anomalies?: string[];
	},
) {
	let current = [...initial];
	const applied: string[][] = [];
	const base = opts?.base ?? initial;
	const activated = opts?.activated ?? [];
	const clipRejected = new Set(opts?.clipRejected ?? []);
	const anomalies = opts?.anomalies ?? [];
	const handlers = new Map<string, (...args: never[]) => Promise<unknown>>();
	const harness = {
		hooks: {
			on: (name: string, fn: never) => {
				handlers.set(name, fn as never);
			},
		},
		lane: async () => ({
			getActiveTools: async () => [...current],
			setActiveTools: async (names: string[]) => {
				applied.push([...names]);
				current = names.filter((n) => !clipRejected.has(n));
			},
		}),
	} as unknown as AgentHarness<LnkpiToolContext>;
	registerPlanGateHooks(harness, {
		planKey: key,
		tiers: TIERS,
		metrics: {
			observePlanGateBlocked() {},
			observeToolsetGateNarrow() {},
			observeToolsetGateAnomaly(kind: string) {
				anomalies.push(kind);
			},
		} as never,
		base: () => base,
		activated: () => activated,
	});
	const runBeforeRun = () =>
		handlers.get("before_run")!({ prompt: [], resources: {} } as never, {} as never);
	const runAfterTool = (details: unknown) =>
		handlers.get("after_tool")!(
			{ toolName: "propose_plan", toolCallId: "t", args: {}, content: [], details } as never,
			{} as never,
		);
	return {
		applied,
		runBeforeRun,
		runAfterTool,
		currentNames: () => [...current],
	};
}

/**
 * 模拟记账丢失/被覆写——生产 seq=11732 的形态（`removed` 被覆成空名单）。
 * `setToolsetNarrow(key,false,[])` 即「记账说没窄化过、名单为空」，等价于进程重启后
 * 内存记账全失（#906 泄漏面）。
 */
function corruptLedger(key: string): void {
	setToolsetNarrow(key, false, []);
}

/* ===== 判据 ①：窄化分支不得覆写有效摘除名单 ===== */

test("L0-1 二次窄化（当前集已无 gated）⇒ 记账名单**保留**，不被空名单覆盖", async () => {
	const key = "l0-narrow-preserve";
	resetPlanState(key);
	const s = setup(key, ["write_a", "gen_a", "read_a"]);
	// 第一次窄化（生产形态：propose_plan timeout → after_tool 窄化）
	await s.runAfterTool({ plan: { decision: "timeout" } });
	assert.deepEqual(
		getToolsetNarrow(key).removed.sort(),
		["gen_a", "write_a"],
		"首次窄化必须记账摘除名单",
	);
	// 第二次窄化（生产 seq=11732 形态）：当前集已无 gated ⇒ computeNarrow=[] ⇒
	// **不得**把记账覆写成 []
	await s.runAfterTool({ plan: { decision: "timeout" } });
	assert.deepEqual(
		getToolsetNarrow(key).removed.sort(),
		["gen_a", "write_a"],
		"二次窄化的空差分不得覆盖已有有效摘除名单——生产 seq=11732 的覆写即此缺陷",
	);
	resetPlanState(key);
});

test("L0-1b 纯读会话首次窄化（本就无 gated）⇒ 记账 narrowed=true、名单为空", async () => {
	const key = "l0-pure-read";
	resetPlanState(key);
	const s = setup(key, ["read_a", "tool_search"]);
	await s.runAfterTool({ plan: { decision: "timeout" } });
	const st = getToolsetNarrow(key);
	assert.equal(st.narrowed, true, "仍须记账，防 before_run 每轮重试差分");
	assert.deepEqual(st.removed, []);
	resetPlanState(key);
});

test("L0-1c before_run 二次窄化（pending===narrowed 短路）⇒ 记账不变", async () => {
	const key = "l0-before-run-idempotent";
	resetPlanState(key);
	const s = setup(key, ["write_a", "gen_a", "read_a"]);
	markPlanDecision(key, "keep");
	await s.runBeforeRun();
	assert.deepEqual(getToolsetNarrow(key).removed.sort(), ["gen_a", "write_a"]);
	await s.runBeforeRun();
	assert.deepEqual(
		getToolsetNarrow(key).removed.sort(),
		["gen_a", "write_a"],
		"before_run 幂等路径同样不得丢名单",
	);
	resetPlanState(key);
});

/* ===== 判据 ②：还原不依赖记账（幂等投影重算）===== */

test("L0-2 生产形态（二次窄化覆写记账）后 execute ⇒ 声明集仍还原为 base ∪ activated", async () => {
	const key = "l0-restore-projection";
	resetPlanState(key);
	// base=常驻全集 4 项；activated=tool_search 累计激活 1 项（undo）
	const s = setup(key, ["write_a", "gen_a", "read_a", "tool_search"], {
		base: ["write_a", "gen_a", "read_a", "tool_search"],
		activated: ["undo"],
	});
	await s.runAfterTool({ plan: { decision: "timeout" } });
	assert.deepEqual(s.currentNames(), ["read_a", "tool_search"], "窄化期 gated 写工具不可见");
	// 生产 seq=11732 形态：二次窄化把记账覆写成空名单
	await s.runAfterTool({ plan: { decision: "timeout" } });
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.deepEqual(
		s.currentNames().sort(),
		["gen_a", "read_a", "tool_search", "undo", "write_a"].sort(),
		"还原必须产出 base ∪ activated 全集——**不得**依赖记账名单",
	);
	resetPlanState(key);
});

test("L0-2b 记账被清空（进程重启形态）后 execute ⇒ 声明集仍还原为 base ∪ activated", async () => {
	const key = "l0-ledger-lost";
	resetPlanState(key);
	const s = setup(key, ["write_a", "gen_a", "read_a", "tool_search"], {
		base: ["write_a", "gen_a", "read_a", "tool_search"],
		activated: ["undo"],
	});
	await s.runAfterTool({ plan: { decision: "timeout" } });
	corruptLedger(key);
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.deepEqual(
		s.currentNames().sort(),
		["gen_a", "read_a", "tool_search", "undo", "write_a"].sort(),
		"记账丢失（重启）也不得影响还原正确性——正确性不得依赖进程内存态",
	);
	resetPlanState(key);
});

test("L0-2c 窄化分支修正后：二次窄化不再破坏还原（端到端）", async () => {
	const key = "l0-e2e";
	resetPlanState(key);
	const s = setup(key, ["write_a", "gen_a", "read_a", "tool_search"], {
		base: ["write_a", "gen_a", "read_a", "tool_search"],
		activated: [],
	});
	await s.runAfterTool({ plan: { decision: "timeout" } });
	// 二次窄化（生产形态：propose_plan timeout 再触发）
	await s.runAfterTool({ plan: { decision: "timeout" } });
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.deepEqual(
		s.currentNames().sort(),
		["gen_a", "read_a", "tool_search", "write_a"].sort(),
		"execute 后写工具必须回来（否则 = 生产事故复现）",
	);
	resetPlanState(key);
});

test("L0-3 还原幂等：重复还原目标集相同，且零偏差不写盘", async () => {
	const key = "l0-idempotent";
	resetPlanState(key);
	const s = setup(key, ["write_a", "read_a"], {
		base: ["write_a", "read_a"],
		activated: [],
	});
	await s.runAfterTool({ plan: { decision: "timeout" } });
	await s.runAfterTool({ plan: { decision: "execute" } });
	const writesAfterFirst = s.applied.length;
	assert.deepEqual(s.currentNames().sort(), ["read_a", "write_a"]);
	// 记账丢失后再次还原：目标集与当前集相同 ⇒ 零偏差 ⇒ 不写盘（cache 零扰动）
	corruptLedger(key);
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.equal(
		s.applied.length,
		writesAfterFirst,
		"零偏差还原不得写盘（cache 零扰动）",
	);
	assert.deepEqual(
		s.currentNames().sort(),
		["read_a", "write_a"],
		"零偏差路径下声明集仍须正确",
	);
	resetPlanState(key);
});

test("L0-4 activated 为空 ⇒ 还原集 = base（不引入模型自报、不造数）", async () => {
	const key = "l0-no-activated";
	resetPlanState(key);
	const s = setup(key, ["write_a", "read_a"], { base: ["write_a", "read_a"], activated: [] });
	await s.runAfterTool({ plan: { decision: "timeout" } });
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.deepEqual(s.currentNames().sort(), ["read_a", "write_a"]);
	resetPlanState(key);
});

/* ===== L3 异常态可观测：写盘后仍缺 gated 工具 ===== */

test("L0-5 写盘后校验：vendor 裁掉写工具 ⇒ 打 state_mismatch（真异常才可观测）", async () => {
	const key = "l0-anomaly";
	resetPlanState(key);
	const anomalies: string[] = [];
	const s = setup(key, ["write_a", "gen_a", "read_a"], {
		base: ["write_a", "gen_a", "read_a"],
		activated: [],
		// 模拟 vendor 拒绝裁剪（activeToolNames ⊆ config.tools 校验 / 白名单收敛）
		clipRejected: ["write_a", "gen_a"],
		anomalies,
	});
	await s.runAfterTool({ plan: { decision: "timeout" } });
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.deepEqual(
		anomalies,
		["state_mismatch"],
		"写盘后写工具仍不在声明集 ⇒ 必须打异常信号（用户已确认却写不了）",
	);
	resetPlanState(key);
});

test("L0-5 b 正常还原 ⇒ 不得误报 state_mismatch（声明集完整时零告警）", async () => {
	const key = "l0-no-false-alarm";
	resetPlanState(key);
	const anomalies: string[] = [];
	const s = setup(key, ["write_a", "gen_a", "read_a"], {
		base: ["write_a", "gen_a", "read_a"],
		activated: [],
		anomalies,
	});
	await s.runAfterTool({ plan: { decision: "timeout" } });
	await s.runAfterTool({ plan: { decision: "execute" } });
	assert.deepEqual(anomalies, [], "正常还原后声明集完整 ⇒ 零告警（否则指标即噪音）");
	resetPlanState(key);
});

/* ===== 纯函数层：computeRestored ===== */
test("computeRestored：base ∪ activated 去重保序，base 序在前", () => {
	assert.deepEqual(computeRestored(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
	assert.deepEqual(computeRestored([], ["x"]), ["x"]);
	assert.deepEqual(computeRestored(["a"], []), ["a"]);
});

test("computeRestored：与记账无关——同输入必同输出（幂等投影）", () => {
	const a = computeRestored(["w", "r"], ["u"]);
	const b = computeRestored(["w", "r"], ["u"]);
	assert.deepEqual(a, b);
});
