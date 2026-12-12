/**
 * L1 判据单测：门禁能力/可见性解耦（spec 2026-12-13-gate-before-tool-only-design.md §4.4）。
 *
 * 核心主张（L1）：**能力门禁不靠「物理摘 schema」实现**。
 * - 声明集恒定 ⇒ 写工具永不会因门禁记账/还原出错而永久不可见（结构性根治，非又一层补丁）。
 * - pending 态调用 gated 工具仍被 `before_tool` fail-closed 阻断（能力不降级）。
 *
 * ⭐ 判据纪律（承接 L0 教训）：判据必须打在**缺陷真实发生的代码路径**上：
 * - L1-1/L1-9/L1-10 打在 `after_tool`（propose_plan 终态驱动的窄化点），**不是** `before_run`
 *   （该路径有 `pending === narrowed` 短路，生产缺陷从未在此触发 ⇒ 判据会因错误原因通过）。
 * - L1-2/L1-3/L1-4 打在 `before_tool`（唯一能力防线）。
 * - L1-5 打在 `healToolsetOnResume`（存量窄化态迁移的生产路径）。
 *
 * ⭐ 本文件**不 import 任何本单新增的符号**（`planGateBlockReason` /
 * `planToolsetNarrowEnabled`）：新增符号在 RED 阶段尚不存在，若 import 会让整个文件加载失败
 * ⇒ 看不到逐条失败原因。新增符号的单测在 GREEN 阶段补入。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import type { AgentHarness, AgentMessage } from "@earendil-works/pi-agent-core";
import type { LnkpiTool, LnkpiToolContext } from "../tools/types.js";
import { registerPlanGateHooks, healToolsetOnResume } from "./plan-gate-wiring.js";
import { markPlanDecision, resetPlanState, type PlanDecision } from "./plan-gate.js";
import {
	buildPlanDisclosure,
	buildRestoreDisclosure,
	DISCLOSURE_MARKER,
	RESTORE_MARKER,
} from "./plan-disclosure.js";
import {
	derivePlanDisclosureState,
	registerPlanDisclosureHook,
} from "./plan-disclosure-wiring.js";
import { createLoadToolsTool } from "../tools/tiering.js";

/* ===== 测试桩 ===== */

const TIERS = new Map<string, string | undefined>([
	["fake_write", "write_light"], // gated 写工具
	["gen_tool", "gen"], // gated 生成工具
	["read_tool", "read"], // 非 gated
	["todo_write", "write_light"], // gated tier 但**豁免**
	["spawn_subagent", "skill"], // 豁免
]);

const BASE = ["fake_write", "gen_tool", "read_tool", "todo_write", "spawn_subagent", "tool_search"];
const NARROWED = ["read_tool", "todo_write", "spawn_subagent", "tool_search"]; // 缺 2 个 gated

const metrics = {
	observePlanGateBlocked() {},
	observeToolsetGateNarrow() {},
	observeToolsetGateAnomaly() {},
	observeTaskEntry() {},
	observeTaskEntryTruncated() {},
} as never;

/** 捕获式 stub harness + 声明集写盘计数器。 */
function setup(key: string, initial: string[] = BASE) {
	const handlers = new Map<string, (...args: never[]) => Promise<unknown>>();
	const writes: string[][] = [];
	let current = [...initial];
	const harness = {
		hooks: {
			on: (name: string, fn: never) => {
				handlers.set(name, fn as never);
			},
		},
		lane: async (_name: string, _ctx: unknown) => ({
			getActiveTools: async () => [...current],
			setActiveTools: async (names: string[]) => {
				writes.push([...names]);
				current = [...names];
			},
		}),
	} as unknown as AgentHarness<LnkpiToolContext>;
	registerPlanGateHooks(harness, {
		planKey: key,
		tiers: TIERS,
		metrics,
		base: () => BASE,
		activated: () => [],
	});
	return {
		handlers,
		writes,
		current: () => [...current],
		beforeTool: (toolName: string) =>
			handlers.get("before_tool")!({ toolName, toolCallId: "c1", args: {} } as never),
		afterTool: (decision: string) =>
			handlers.get("after_tool")!(
				{ toolName: "propose_plan", toolCallId: "c2", args: {}, details: { plan: { decision } } } as never,
				{} as never,
			),
	};
}

/**
 * 在指定窄化开关取值下执行 fn（**含 await**）。
 * ⚠️ 必须把**被测动作**也包进来：开关是运行时求值，fn 返回后即恢复 env ⇒
 * 若动作在作用域外执行，开关已复位 ⇒ 判据会「因错误原因通过/失败」。
 */
function withNarrowSwitch<T>(value: string | undefined, fn: () => T | Promise<T>): Promise<T> {
	const prev = process.env.PI_RUNTIME_PLAN_TOOLSET_NARROW;
	if (value === undefined) delete process.env.PI_RUNTIME_PLAN_TOOLSET_NARROW;
	else process.env.PI_RUNTIME_PLAN_TOOLSET_NARROW = value;
	return (async () => {
		try {
			return await fn();
		} finally {
			if (prev === undefined) delete process.env.PI_RUNTIME_PLAN_TOOLSET_NARROW;
			else process.env.PI_RUNTIME_PLAN_TOOLSET_NARROW = prev;
		}
	})();
}

/* ===== L1-1 / L1-9：pending 态声明集恒定，零写盘 ===== */

test("L1-1：pending 态（keep 决策）声明集零变化、零写盘——窄化路径默认不可达", async () => {
	resetPlanState("k-l1-1");
	markPlanDecision("k-l1-1", "keep");
	const s = setup("k-l1-1");
	await s.afterTool("keep");
	assert.deepEqual(s.writes, [], "pending 态不得写声明集（物理摘 schema 是优化，不是能力门禁）");
	assert.deepEqual(s.current(), BASE, "声明集必须与 base 完全一致");
});

test("L1-9：窄化开关缺省时全链路零 setActiveTools 调用", async () => {
	resetPlanState("k-l1-9");
	await withNarrowSwitch(undefined, async () => {
		const s = setup("k-l1-9");
		markPlanDecision("k-l1-9", "keep");
		await s.afterTool("keep");
		markPlanDecision("k-l1-9", "execute");
		await s.afterTool("execute");
		assert.deepEqual(s.writes, [], "开关缺省（off）⇒ 窄化路径完全不可达");
	});
});

test("L1-10：多轮 pending↔execute 反复切换，声明集始终零写入", async () => {
	resetPlanState("k-l1-10");
	await withNarrowSwitch(undefined, async () => {
		const s = setup("k-l1-10");
		const sequence: PlanDecision[] = ["keep", "execute", "keep", "execute", "timeout", "execute"];
		for (const decision of sequence) {
			markPlanDecision("k-l1-10", decision);
			await s.afterTool(decision);
		}
		assert.deepEqual(s.writes, [], "任意序列下声明集恒定——这正是「结构性根治」的含义");
		assert.deepEqual(s.current(), BASE, "写工具必须始终在声明集内");
	});
});

/* ===== L1-2 / L1-3 / L1-4：能力门禁（before_tool）语义 ===== */

test("L1-2：pending 态调用 gated 写工具被 block，reason 说清「仍在列表 + 如何恢复」", async () => {
	resetPlanState("k-l1-2");
	markPlanDecision("k-l1-2", "keep");
	const s = setup("k-l1-2");
	const r = (await s.beforeTool("fake_write")) as { block?: { reason: string } } | undefined;
	assert.ok(r?.block, "pending 态必须 block（fail-closed，能力门禁不降级）");
	const reason = r!.block!.reason;
	// 措辞纪律：L1 下工具**仍在列表**⇒ 不得说「已被移除 / 不在列表」。
	assert.doesNotMatch(reason, /移除|不在列表|从工具列表/);
	assert.match(reason, /仍在|还在|列表/, "必须告诉模型工具仍在列表里");
	assert.match(reason, /确认|恢复/, "必须给出恢复路径");
});

test("L1-3：execute（用户确认）后调用 gated 写工具不再被 block", async () => {
	resetPlanState("k-l1-3");
	const s = setup("k-l1-3");
	markPlanDecision("k-l1-3", "execute");
	const r = await s.beforeTool("fake_write");
	assert.equal(r, undefined, "用户已确认 ⇒ 门禁必须放行");
});

test("L1-4：豁免工具（todo_write / spawn_subagent）在 pending 态不被 block", async () => {
	resetPlanState("k-l1-4");
	markPlanDecision("k-l1-4", "keep");
	const s = setup("k-l1-4");
	assert.equal(await s.beforeTool("todo_write"), undefined, "todo_write 豁免");
	assert.equal(await s.beforeTool("spawn_subagent"), undefined, "spawn_subagent 豁免");
	assert.ok((await s.beforeTool("gen_tool")) as { block?: unknown } | undefined, "非豁免 gated 仍须拦");
});

/* ===== L1-5：存量窄化态迁移（生产盘上已有窄化 config） ===== */

test("L1-5：存量窄化态 ⇒ resume 后收敛到 base ∪ activated（写工具全部回来）", async () => {
	const writes: string[][] = [];
	let current = [...NARROWED];
	const harness = {
		hooks: { on: () => {} },
		lane: async () => ({
			getActiveTools: async () => [...current],
			setActiveTools: async (names: string[]) => {
				writes.push([...names]);
				current = [...names];
			},
		}),
	} as unknown as AgentHarness<LnkpiToolContext>;
	await healToolsetOnResume(harness, {} as never, "k-l1-5", BASE, [], metrics);
	assert.equal(writes.length, 1, "窄化态必须被治愈（写盘一次）");
	assert.ok(current.includes("fake_write"), "gated 写工具必须回来");
	assert.ok(current.includes("gen_tool"), "gated 生成工具必须回来");
});

/* ===== L1-6：披露语义（禁造数 + 语义诚实） ===== */

test("L1-6：pending 态披露必须产出，且措辞为「仍在列表/被阻断」而非「已移除」", () => {
	const text = buildPlanDisclosure({ pending: true, narrowed: false });
	assert.ok(text, "pending 态必须注入披露（模型需知道为何被拦）");
	assert.doesNotMatch(text!, /移除|不在列表/, "L1 下工具未被移除，措辞不得说移除");
	assert.match(text!, /仍在|还在/, "必须说明工具仍在列表里");
	assert.match(text!, /阻断|挡住|拒绝/, "必须说明被门禁阻断");
	assert.doesNotMatch(text!, /\d+\s*次/, "禁造数：不得编造次数");
});

test("L1-6b：非 pending 态不注入披露", () => {
	assert.equal(buildPlanDisclosure({ pending: false, narrowed: false }), undefined);
});

test("L1-6c：L1 常态（从未摘除）解锁态披露措辞为「门禁已解除」而非「恢复到列表」", () => {
	// L1 常态下工具**从未被移除** ⇒ 无「恢复」可言，也无「已恢复的工具」清单。
	// ⚠️ 判据自审：旧写法的正则 `/恢复到你的可用工具列表/` 匹配不到实际文案
	//（实际为「**已恢复**到你的可用工具列表」，中间夹 markdown 标记）⇒ 假绿。已改为宽匹配。
	const text = buildRestoreDisclosure({});
	assert.ok(text);
	// ⚠️ 判据自审（两轮）：① 旧正则 `/恢复到你的可用工具列表/` 匹配不到实际文案
	//（中间夹 markdown `**`）⇒ 假绿；② 改成宽匹配 `/恢复/` 又会撞上 marker
	//「【方案已恢复】」（说的是**方案**恢复，语义正确且须保留）⇒ 假红。
	// ⇒ 最终断言「工具列表恢复」这一**具体**错误措辞。
	assert.doesNotMatch(text!, /可用工具列表/, "L1 常态下工具本就在列表，无「恢复到列表」可言");
	assert.match(text!, /解除|可以直接调用|现在可以/, "必须说明现在可直接调用");
	assert.doesNotMatch(text!, /已恢复的工具/, "L1 常态无「已恢复的工具」清单");
	assert.doesNotMatch(text!, /\d+\s*次/, "禁造数");
});

test("L1-6d：窄化回滚态（真摘过又加回）保留旧措辞 + 恢复清单", () => {
	// 回滚态（PI_RUNTIME_PLAN_TOOLSET_NARROW=on）下工具**真的**被摘过 ⇒ 旧语义正确，
	// 且「已恢复的工具」清单是**真实事实**（不是编造）⇒ 必须保留。
	const text = buildRestoreDisclosure({ restoredTools: ["fake_write"] });
	assert.ok(text);
	assert.match(text!, /已恢复的工具/, "回滚态须列出实际加回的工具");
	assert.match(text!, /fake_write/);
});

/* ===== L1-7：tool_search miss 的 gateHint 文案 ===== */

function fakeTool(name: string): LnkpiTool {
	return {
		tier: "read",
		name,
		label: name,
		description: `desc of ${name}`,
		parameters: Type.Object({}),
		execute: async () => ({ content: [{ type: "text", text: "ok" }], details: undefined }),
	} as never;
}

test("L1-7：tool_search miss 的 gateHint 不得说「临时从工具列表移除」（L1 下未被移除）", async () => {
	const loader = createLoadToolsTool([fakeTool("delete_nodes")], undefined, {
		getGateState: () => ({ pending: true }),
	});
	const res = (await loader.execute(
		"call-x",
		{ query: "upsert_media_node" } as never,
		() => {},
		undefined as never,
		{ sessionId: "s1" } as never,
		undefined as never,
	)) as { content: Array<{ type: string; text?: string }> };
	const text = res.content[0]?.text ?? "";
	assert.doesNotMatch(text, /临时从工具列表移除/, "L1 下常驻工具未被移除，miss 文案不得这么说");
	assert.match(text, /不需要搜索|本来就在|已在/, "必须说明常驻工具本来就在列表、不需要搜索");
});

/* ===== L1-12：披露注入的**接线层**断言（跨阶段） ===== */

test("L1-12：接线层 pending 态（narrowed=false）⇒ 必须注入「待确认」披露", async () => {
	// ⭐ 跨阶段接线断言：L1-6 打在**纯函数层**（buildPlanDisclosure），而「是否注入」的
	// 条件判断在**接线层**（plan-disclosure-wiring）⇒ 只测纯函数时，接线层退化成
	// `pending && narrowed` 也**测不到**（变异自检 M2 实证：目标判据未转红 ⇒ 假绿）。
	// ⇒ 必须补一条走接线层的断言。
	resetPlanState("k-l1-12");
	const handlers = new Map<string, (...args: never[]) => Promise<unknown>>();
	const harness = {
		hooks: {
			on: (name: string, fn: never) => {
				handlers.set(name, fn as never);
			},
		},
	} as unknown as AgentHarness<LnkpiToolContext>;
	registerPlanDisclosureHook(harness, {
		planKey: "k-l1-12",
		stateOf: (key) => derivePlanDisclosureState(key),
	});
	const handler = handlers.get("transform_context")!;
	markPlanDecision("k-l1-12", "keep"); // ⇒ pending=true、narrowed=false（L1 常态）
	const messages = [{ role: "user", content: "继续", timestamp: 1 } as unknown as AgentMessage];
	const out = (await handler({ messages, systemPrompt: "sys" } as never, undefined as never)) as {
		messages: AgentMessage[];
	};
	const text = JSON.stringify(out.messages);
	assert.ok(
		text.includes(DISCLOSURE_MARKER),
		"接线层：pending 态必须注入待确认披露（否则模型收不到「为何被拦」）",
	);
});

/* ===== L1-8：窄化回滚态（开关 on）⇒ 旧窄化行为必须仍然可用 ===== */

test("L1-8：窄化开关 on（回滚态）⇒ 恢复旧窄化行为（gated 写工具被摘除）", async () => {
	resetPlanState("k-l1-8");
	await withNarrowSwitch("true", async () => {
		const s = setup("k-l1-8");
		markPlanDecision("k-l1-8", "keep");
		await s.afterTool("keep");
		assert.ok(s.writes.length > 0, "回滚态必须恢复窄化行为（回滚出口必须始终可用）");
		assert.ok(!s.current().includes("fake_write"), "回滚态下 gated 写工具应被摘除");
	});
});

/* ===== L1-11：门禁解除信号的端到端判据（接线层） ===== */

test("L1-11：execute 后注入「门禁已解除」披露（走生产信号链，且只注入一次）", async () => {
	resetPlanState("k-l1-11");
	const handlers = new Map<string, (...args: never[]) => Promise<unknown>>();
	const harness = {
		hooks: {
			on: (name: string, fn: never) => {
				handlers.set(name, fn as never);
			},
		},
	} as unknown as AgentHarness<LnkpiToolContext>;
	registerPlanDisclosureHook(harness, {
		planKey: "k-l1-11",
		// ⭐ 用**生产派生函数**（index.ts 同款）⇒ 判据不会被「替身重写生产逻辑」架空。
		stateOf: (key) => derivePlanDisclosureState(key),
	});
	const handler = handlers.get("transform_context")!;
	// execute ⇒ 门禁解除信号置位（markPlanDecision 是唯一置位点）。
	markPlanDecision("k-l1-11", "execute");
	const messages = [{ role: "user", content: "继续", timestamp: 1 } as unknown as AgentMessage];
	const out = (await handler({ messages, systemPrompt: "sys" } as never, undefined as never)) as {
		messages: AgentMessage[];
	};
	const text = JSON.stringify(out.messages);
	assert.ok(text.includes(RESTORE_MARKER), "execute 后必须注入解锁态披露（否则模型不知道可以写了）");
	assert.ok(text.includes("门禁已解除"), "措辞为「门禁已解除」");
	// 一次性：信号消费即清 ⇒ 第二轮不得重复注入（防长会话上下文膨胀）。
	const out2 = await handler({ messages, systemPrompt: "sys" } as never, undefined as never);
	assert.equal(out2, undefined, "解锁披露是一次性信号，第二轮不得重复注入");
});
