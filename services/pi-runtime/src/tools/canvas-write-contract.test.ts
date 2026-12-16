/**
 * 画布正文写入契约闭合 · runtime 侧判据
 * （spec 2026-12-16-canvas-write-content-contract-design.md §6 判据 2 / 3 / 6）。
 *
 * 事故 `cmxpmwjrh0b4ao201ealwkll2`：skill 教模型给 upsert_media_node 传 `content`，
 * 而工具从未声明它 ⇒ TypeBox 静默放行 ⇒ 正文在工具边界上蒸发 ⇒
 * 工具回执是**入参回声** ⇒ agent 拿它宣称「已写好」。
 *
 * 本文件断言**真实工具 execute** 的行为（不是替身内部函数）——
 * 判据必须打在缺陷真实发生的代码路径上。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCanvasWriteTools } from "./canvas-write.js";
import type { NestClient } from "./nest-client.js";
import type { LnkpiToolContext } from "./types.js";

type Recorded = { path: string; body: Record<string, unknown> };

/**
 * makeClient 可注入服务端返回（模拟读回证据）。
 *
 * ⚠️⚠️ **桩的形状必须等于生产形状，否则判据必假绿**（2026-12-16 实测踩过）：
 * 真实链路是「服务端 `{code:0,message:'ok',data:{...writeVerified}}` ⇒
 * `NestClient.post` **返回 `payload.data`（已拆包络）** ⇒ runtime 拿到的是
 * **`{nodeId, actions, writeVerified}`，`writeVerified` 在【顶层】**」。
 * 本桩早期照抄了「包络里带 data.writeVerified」⇒ 与真实生产差一层 ⇒
 * 断言读 `data.data.writeVerified` 时恰好命中 ⇒ 闸门三在生产上恒放行也测不出来。
 * ⇒ 现在桩返回**顶层** writeVerified（= 生产形状），并由判据钉死。
 */
function makeClient(response?: unknown) {
	const calls: Recorded[] = [];
	const client = {
		post: async (path: string, body: Record<string, unknown>) => {
			calls.push({ path, body });
			return response ?? { echoed: body };
		},
	};
	return { client: client as never, calls };
}

const CTX: LnkpiToolContext = {
	sessionId: "s1",
	userId: "u1",
	attachments: [],
	mentionedKeys: [],
};

function findTool(tools: ReturnType<typeof createCanvasWriteTools>, name: string) {
	const tool = tools.find((t) => t.name === name);
	assert.ok(tool, `tool ${name} not registered`);
	return tool;
}

async function run(
	tool: ReturnType<typeof createCanvasWriteTools>[number],
	params: unknown,
	ctx: LnkpiToolContext = CTX,
) {
	return tool.execute("tc1", params as never, () => {}, ctx, {} as never, undefined as never);
}

/** prepareArguments 是上游原生落点（vendor harness/execution/tools.ts:88，在校验之前执行）。 */
function prepare(
	tool: ReturnType<typeof createCanvasWriteTools>[number],
	args: unknown,
): unknown {
	const fn = (tool as unknown as { prepareArguments?: (a: unknown) => unknown }).prepareArguments;
	if (!fn) return args;
	return fn(args);
}

describe("闸门二: upsert_media_node 支持 content（建即带正文）", () => {
	it("content 被透传到 Nest body（不再蒸发）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "upsert_media_node"), {
			target_type: "text",
			prompt: "全剧大纲 · 回声公寓",
			content: "# 大纲\n\n第一集…".repeat(10),
		});
		assert.equal(calls[0].path, "/agent/internal/upsert-media-node");
		assert.equal(typeof calls[0].body.content, "string");
		assert.ok((calls[0].body.content as string).length > 0);
	});

	it("schema 声明了 content（判据 2 的前提：参数必须被声明）", () => {
		const tools = createCanvasWriteTools(makeClient().client);
		const schema = findTool(tools, "upsert_media_node").parameters as {
			properties?: Record<string, unknown>;
		};
		assert.ok(schema.properties, "schema 必须有 properties");
		assert.ok(
			"content" in schema.properties,
			"upsert_media_node 必须声明 content —— 否则模型传了也会被静默丢弃（原事故形态）",
		);
	});
});

describe("闸门一: 别名归一（救回意图，不制造失败）", () => {
	it("模型传 type（生产观测 8 次）⇒ 归一为 target_type", () => {
		const tools = createCanvasWriteTools(makeClient().client);
		const out = prepare(findTool(tools, "upsert_media_node"), {
			type: "text",
			prompt: "p",
		}) as Record<string, unknown>;
		assert.equal(out.target_type, "text", "type 必须被归一为 target_type");
	});

	it("模型传 node_idx（生产观测高频）⇒ 归一为 node_id", () => {
		const tools = createCanvasWriteTools(makeClient().client);
		const out = prepare(findTool(tools, "set_node_text"), {
			node_idx: "text-1",
			content: "c",
		}) as Record<string, unknown>;
		assert.equal(out.node_id, "text-1");
	});

	it("模型传 text（生产观测 1 次）⇒ 归一为 content（set_node_text）", () => {
		const tools = createCanvasWriteTools(makeClient().client);
		const out = prepare(findTool(tools, "set_node_text"), {
			node_id: "text-1",
			text: "正文",
		}) as Record<string, unknown>;
		assert.equal(out.content, "正文");
	});

	it("规范名已存在时不被别名覆盖（显式值优先）", () => {
		const tools = createCanvasWriteTools(makeClient().client);
		const out = prepare(findTool(tools, "set_node_text"), {
			node_id: "text-1",
			content: "显式值",
			text: "别名值",
		}) as Record<string, unknown>;
		assert.equal(out.content, "显式值");
	});
});

describe("闸门一: 跨工具错投拦截（不静默丢意图）", () => {
	it("set_node_text 传 title ⇒ 报错并指向 update_node（生产观测 title×14）", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		await assert.rejects(
			() =>
				run(findTool(tools, "set_node_text"), {
					node_id: "text-1",
					prompt: "p",
					title: "新标题",
				}),
			/不接受参数 "title".*update_node/s,
			"错投必须报错并说明正确入口",
		);
	});

	it("未传 title 时不误伤（零假阳）", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const out = await run(findTool(tools, "set_node_text"), {
			node_id: "text-1",
			content: "正文",
		});
		assert.ok(out);
	});
});

describe("闸门三: 写后读回校验（治本的那一层）", () => {
	it("服务端返回 writeVerified.match=false ⇒ 工具抛错（不能返回 ok）", async () => {
		// ⚠️ 形状 = 生产真实形状（NestClient.post 已拆包络 ⇒ writeVerified 在**顶层**）。
		const { client } = makeClient({
			nodeId: "text-1",
			actions: [],
			writeVerified: {
				match: false,
				intended: { contentLen: 2172, contentHash: "aaa" },
				readBack: { contentLen: 0, contentHash: "bbb" },
				reason: "读回不一致：节点存在但 content 字段缺失（正文未落库）",
			},
		});
		const tools = createCanvasWriteTools(client);
		await assert.rejects(
			() =>
				run(findTool(tools, "upsert_media_node"), {
					target_type: "text",
					prompt: "p",
					content: "正文",
				}),
			/读回校验/,
			"读回不通过必须抛错 —— 返回 ok 就是「入参回声当成功证据」（原事故形态）",
		);
	});

	it("服务端返回 writeVerified.match=true ⇒ 正常返回，且证据上提到 details.writeVerified", async () => {
		const { client } = makeClient({
			nodeId: "text-1",
			actions: [],
			writeVerified: {
				match: true,
				intended: { contentLen: 2, contentHash: "aaa" },
				readBack: { contentLen: 2, contentHash: "aaa" },
			},
		});
		const tools = createCanvasWriteTools(client);
		const out = await run(findTool(tools, "upsert_media_node"), {
			target_type: "text",
			prompt: "p",
			content: "正文",
		});
		assert.ok(out);
		// ⭐ 证据必须在 details（结构化可读），不能只藏在 content 文本的 JSON 里。
		const details = out.details as { writeVerified?: { match?: boolean } };
		assert.equal(details.writeVerified?.match, true, "证据必须上提到 details.writeVerified");
	});

	it("服务端未升级（无 writeVerified）⇒ 放行（灰度兼容，不阻断正常写入）", async () => {
		const { client } = makeClient({ nodeId: "text-1", actions: [] });
		const tools = createCanvasWriteTools(client);
		const out = await run(findTool(tools, "upsert_media_node"), {
			target_type: "text",
			prompt: "p",
			content: "正文",
		});
		assert.ok(out, "未升级服务端时不能阻断写入");
	});

	it("set_node_text 的 content 分支：读回证据也必须上提到 details（不能被 merge 丢掉）", async () => {
		const { client } = makeClient({
			nodeId: "text-1",
			actions: [],
			writeVerified: {
				match: true,
				intended: { contentLen: 2, contentHash: "aaa" },
				readBack: { contentLen: 2, contentHash: "aaa" },
			},
		});
		const tools = createCanvasWriteTools(client);
		const out = await run(findTool(tools, "set_node_text"), {
			node_id: "text-1",
			content: "正文",
		});
		const details = out.details as { writeVerified?: { match?: boolean } };
		assert.equal(
			details.writeVerified?.match,
			true,
			"set_node_text 只 merge 了 actions ⇒ 证据会被丢掉（闸门三在这条路径上失效）",
		);
	});
});
