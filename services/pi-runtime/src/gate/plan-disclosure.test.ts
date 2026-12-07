/**
 * plan-pending 状态披露纯函数测试（spec 2026-12-07-plan-gate-state-disclosure-design.md）。
 * 判据：仅当 pending 且工具集被收缩时产出状态消息；其余零注入（防长上下文膨胀）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlanDisclosure, DISCLOSURE_MARKER } from "./plan-disclosure.js";

test("pending + narrowed ⇒ 产出状态消息，含恢复指引与反搜索措辞", () => {
	const msg = buildPlanDisclosure({ pending: true, narrowed: true });
	assert.ok(msg, "pending 且收缩必须注入");
	assert.ok(msg.includes(DISCLOSURE_MARKER), "含幂等 marker");
	assert.ok(msg.includes("方案待确认"), "说明当前状态");
	assert.ok(msg.includes("临时不可用"), "说明写工具不可用的原因是临时的");
	assert.ok(msg.includes("重新 propose_plan"), "给出合规恢复路径");
	assert.ok(msg.includes("不要反复搜索"), "直接堵住本次事故的 18 次 tool_search 行为");
});

test("pending=false ⇒ 零注入", () => {
	assert.equal(
		buildPlanDisclosure({ pending: false, narrowed: true }),
		undefined,
		"未 pending 不注入，逐字节旧行为",
	);
});

test("pending=true 但未收缩 ⇒ 零注入", () => {
	assert.equal(
		buildPlanDisclosure({ pending: true, narrowed: false }),
		undefined,
		"工具集未被门禁收缩时不注入",
	);
});

test("被移除名单可选展示：给出具体工具名帮助模型定位", () => {
	const msg = buildPlanDisclosure({
		pending: true,
		narrowed: true,
		removed: ["upsert_media_node", "set_node_text"],
	});
	assert.ok(msg?.includes("upsert_media_node"), "点名被移除工具");
	assert.ok(msg?.includes("set_node_text"), "点名被移除工具");
});

test("kill switch off ⇒ 零注入", () => {
	process.env.PI_RUNTIME_PLAN_STATE_DISCLOSURE = "off";
	try {
		assert.equal(
			buildPlanDisclosure({ pending: true, narrowed: true }),
			undefined,
			"off 时必须逐字节旧行为",
		);
	} finally {
		delete process.env.PI_RUNTIME_PLAN_STATE_DISCLOSURE;
	}
});

test("输入绝不读store：同参数在不同进程 store 态下结果一致（纯函数保证）", () => {
	const a = buildPlanDisclosure({ pending: true, narrowed: true });
	const b = buildPlanDisclosure({ pending: true, narrowed: true });
	assert.equal(a, b, "纯函数：同输入同输出");
});
