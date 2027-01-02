/** B-2 写工具契约测试：入参 snake_case → body camelCase、条件字段、userId 有无、短路语义。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCanvasWriteTools } from "./canvas-write.js";
import type { NestClient } from "./nest-client.js";
import type { LnkpiToolContext } from "./types.js";

type Recorded = { path: string; body: Record<string, unknown> };

function makeClient() {
	const calls: Recorded[] = [];
	const client = {
		post: async (path: string, body: Record<string, unknown>) => {
			calls.push({ path, body });
			return { echoed: body };
		},
	};
	return { client: client as never, calls };
}

const CTX: LnkpiToolContext = {
	sessionId: "s1",
	userId: "u1",
	attachments: [{ url: "https://x/a.png", mediaType: "image" }],
	mentionedKeys: ["I1"],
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

describe("canvas-write: body 形态与条件字段", () => {
	it("upsert_media_node 走 targetType；title/nodeId 条件发", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "upsert_media_node"), {
			target_type: "image",
			prompt: "a cat",
		});
		assert.equal(calls[0].path, "/agent/internal/upsert-media-node");
		assert.deepEqual(calls[0].body, { sessionId: "s1", userId: "u1", targetType: "image", prompt: "a cat" });

		await run(findTool(tools, "upsert_media_node"), {
			target_type: "text",
			prompt: "t",
			title: "标题",
			node_id: "n9",
		});
		assert.deepEqual(calls[1].body, {
			sessionId: "s1",
			userId: "u1",
			targetType: "text",
			prompt: "t",
			title: "标题",
			nodeId: "n9",
		});
	});

	it("upsert_media_node 带 storyboard ⇒ body 透传 { modelKey, gatewayModelId, episode }；白名单外键/非法集号回喂报错（2027-01-01 规格 §2 B + D2）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "upsert_media_node"), {
			target_type: "text",
			prompt: "分镜表 · 杯盏之间",
			content: "表正文",
			storyboard: { model_key: "agnes-video-2.5-flash", gateway_model_id: "gw-1", episode: 2 },
		});
		assert.deepEqual(calls[0].body.storyboard, {
			modelKey: "agnes-video-2.5-flash",
			gatewayModelId: "gw-1",
			episode: 2,
		});
		// 不带 storyboard ⇒ body 里没有这个键（存量语义不变）
		await run(findTool(tools, "upsert_media_node"), { target_type: "text", prompt: "t2", content: "c2" });
		assert.equal("storyboard" in calls[1].body, false);
		// 白名单外键（script / table / assetNodeIds）在 runtime 层就报错回喂，不静默丢弃
		await assert.rejects(
			run(findTool(tools, "upsert_media_node"), {
				target_type: "text",
				prompt: "分镜表",
				storyboard: { model_key: "agnes-video-2.5-flash", script: {} },
			}),
			/unsupported storyboard field/,
		);
		// D2：episode 必须是 1..99 整数（非法值 runtime 层 fail-closed 回喂）
		for (const bad of [0, 100, 1.5, "2"]) {
			await assert.rejects(
				run(findTool(tools, "upsert_media_node"), {
					target_type: "text",
					prompt: "分镜表",
					storyboard: { episode: bad },
				}),
				/storyboard\.episode must be an integer between 1 and 99/,
			);
		}
	});

	it("set_node_text 只传 prompt → set-node-prompt（不带 userId，对齐老 client）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "set_node_text"), { node_id: "n1", prompt: "p" });
		assert.equal(calls[0].path, "/agent/internal/set-node-prompt");
		assert.deepEqual(calls[0].body, { sessionId: "s1", nodeId: "n1", prompt: "p" });
	});

	it("set_node_text 只传 content → set-node-content（带 userId）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "set_node_text"), { node_id: "n1", content: "c" });
		assert.equal(calls[0].path, "/agent/internal/set-node-content");
		assert.deepEqual(calls[0].body, { sessionId: "s1", userId: "u1", nodeId: "n1", content: "c" });
	});

	it("set_node_text 双传 → 先 prompt 后 content 两个端点；双空 → 抛错不打 Nest", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "set_node_text"), { node_id: "n1", prompt: "p", content: "c" });
		assert.equal(calls[0].path, "/agent/internal/set-node-prompt");
		assert.equal(calls[1].path, "/agent/internal/set-node-content");
		assert.deepEqual(calls[1].body, { sessionId: "s1", userId: "u1", nodeId: "n1", content: "c" });

		await assert.rejects(run(findTool(tools, "set_node_text"), { node_id: "n1" }), /prompt or content/);
		assert.equal(calls.length, 2);
	});

	it("attach_refs 发 refOrder 且不带 userId；propose_generation 带 userId + sidebarImageCount", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "attach_refs"), { node_id: "n1", ref_order: ["a", "b"] });
		assert.deepEqual(calls[0].body, { sessionId: "s1", nodeId: "n1", refOrder: ["a", "b"] });

		await run(findTool(tools, "propose_generation"), { node_id: "n1" });
		assert.deepEqual(calls[1].body, { sessionId: "s1", userId: "u1", nodeId: "n1", sidebarImageCount: 1 });
	});

	it("propose_generation 内联参数：只发提供的字段并装进 params（2026-11-03 民谣事故）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "propose_generation"), {
			node_id: "a1",
			kind: "design",
			scripts: [{ text: "[主歌] 清晨的雾 散在远山" }],
			roles: [{ role: "旁白", voice: "warm_male" }],
			instruction: "节奏舒缓",
		});
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			userId: "u1",
			nodeId: "a1",
			sidebarImageCount: 1,
			params: {
				kind: "design",
				scripts: [{ text: "[主歌] 清晨的雾 散在远山" }],
				roles: [{ role: "旁白", voice: "warm_male" }],
				instruction: "节奏舒缓",
			},
		});

		// 未提供的字段不得出现（缺省 = 沿用节点参数，存量语义不变）
		await run(findTool(tools, "propose_generation"), { node_id: "a1", lyrics: "当月光洒满我的心房" });
		assert.deepEqual(calls[1].body, {
			sessionId: "s1",
			userId: "u1",
			nodeId: "a1",
			sidebarImageCount: 1,
			params: { lyrics: "当月光洒满我的心房" },
		});
	});

	it("duplicate_node 条件字段：includeUpstream 仅 true 才发", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "duplicate_node"), { node_id: "n1" });
		assert.deepEqual(calls[0].body, { sessionId: "s1", userId: "u1", nodeId: "n1" });

		await run(findTool(tools, "duplicate_node"), { node_id: "n1", include_upstream: false });
		assert.deepEqual(calls[1].body, { sessionId: "s1", userId: "u1", nodeId: "n1" });

		await run(findTool(tools, "duplicate_node"), { node_ids: ["a", "b"], include_upstream: true });
		assert.deepEqual(calls[2].body, {
			sessionId: "s1",
			userId: "u1",
			nodeIds: ["a", "b"],
			includeUpstream: true,
		});
	});

	it("grid_slice_image 条件发 sourceUrl/nodeId", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "grid_slice_image"), { cols: 2, rows: 2, source_url: "https://x/i.png" });
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			userId: "u1",
			cols: 2,
			rows: 2,
			sourceUrl: "https://x/i.png",
		});
		await run(findTool(tools, "grid_slice_image"), { cols: 3, rows: 1, node_id: "n1" });
		assert.deepEqual(calls[1].body, { sessionId: "s1", userId: "u1", cols: 3, rows: 1, nodeId: "n1" });
	});
});

describe("canvas-write: apply_sidebar_attachments", () => {
	it("attachments/mentionedKeys 缺省时回落 toolContext；refOrder 恒发、mentionedKeys 仅非空", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"], mode: "localRefs" });
		assert.equal(calls[0].path, "/agent/internal/apply-sidebar-attachments");
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			nodeIds: ["n1"],
			attachments: [{ url: "https://x/a.png", mediaType: "image" }],
			refOrder: [],
			mode: "localRefs",
			mentionedKeys: ["I1"],
		});
	});

	it("双层皆空 → 短路 {ok:false,error:'没有侧栏附件'}，不打 Nest", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"], mode: "localRefs" }, {
			sessionId: "s1",
			userId: "u1",
		});
		assert.equal(calls.length, 0);
		assert.ok(String((res.content as Array<{ text: string }>)[0].text).includes("没有侧栏附件"));
	});

	it("mode 缺省运行时兜底 localRefs（I-1：harness 不应用 TypeBox default）；显式空 attachments 回落 toolContext（M-1）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"] });
		assert.equal(calls[0].body.mode, "localRefs");
		assert.deepEqual(calls[0].body.attachments, [{ url: "https://x/a.png", mediaType: "image" }]);

		await run(
			findTool(tools, "apply_sidebar_attachments"),
			{ node_ids: ["n1"], mode: "localRefs", attachments: [] },
			{ sessionId: "s1", userId: "u1", attachments: [{ text: "side" }] },
		);
		assert.deepEqual(calls[1].body.attachments, [{ text: "side" }]);
	});

	it("显式 attachments 优先；mentionedKeys 独立回落 toolContext（对齐老链路各字段独立 fallback）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "apply_sidebar_attachments"), {
			node_ids: ["n1"],
			mode: "attach_edges",
			attachments: [{ text: "hello" }],
			ref_order: ["r1"],
		});
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			nodeIds: ["n1"],
			attachments: [{ text: "hello" }],
			refOrder: ["r1"],
			mode: "attach_edges",
			mentionedKeys: ["I1"],
		});
		// 显式 mentioned_keys 为空数组时不发 mentionedKeys
		await run(findTool(tools, "apply_sidebar_attachments"), {
			node_ids: ["n1"],
			mode: "localRefs",
			mentioned_keys: [],
		});
		assert.equal("mentionedKeys" in calls[1].body, false);
	});
});

describe("canvas-write: connect_nodes 与 registry", () => {
	it("edges ≤20；>20 工具侧抛错不打 Nest", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "connect_nodes");
		await run(tool, { edges: [{ source: "a", target: "b" }] });
		assert.deepEqual(calls[0].body, { sessionId: "s1", edges: [{ source: "a", target: "b" }] });

		const tooMany = Array.from({ length: 21 }, (_, i) => ({ source: `n${i}`, target: "z" }));
		await assert.rejects(run(tool, { edges: tooMany }), /at most 20/);
		assert.equal(calls.length, 1);
	});

	it("默认注册 15 个写工具，tier 正确；includeDeferred 时含 introduce_nodes_to_agent（2026-12-01 preset 工具 14→15）", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		assert.equal(tools.length, 15);
		const tiers = Object.fromEntries(tools.map((t) => [t.name, t.tier]));
		assert.equal(tiers.connect_nodes, "graph_batch");
		assert.equal(tiers.create_nodes_batch, "graph_batch");
		assert.equal(tiers.upsert_media_node, "write_light");
		assert.equal(tiers.set_node_generation_params, "write_light");
		assert.equal(tiers.set_video_prompt_preset, "write_light");
		assert.ok(!tools.some((t) => t.name === "introduce_nodes_to_agent"), "deferred 工具默认不暴露");
		assert.ok(!tools.some((t) => t.name === "set_node_prompt"), "set_node_prompt 已并入 set_node_text");
		assert.ok(!tools.some((t) => t.name === "set_node_content"), "set_node_content 已并入 set_node_text");
		assert.ok(!tools.some((t) => t.name === "upsert_prompt_node"), "upsert_prompt_node 随 prompt 节点下线删除");

		const withDeferred = createCanvasWriteTools(client, { includeDeferred: true });
		assert.equal(withDeferred.length, 16);
		assert.ok(withDeferred.some((t) => t.name === "introduce_nodes_to_agent"));
	});
});

describe("update_node（spec S2）", () => {
	it("snake_case 入参 → camelCase patch；userId/sessionId 只来自 toolContext", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "update_node");
		await run(tool, { node_id: "n1", title: "茶馆主视觉", image_model: "platform::seedream-4" });
		assert.equal(calls[0].path, "/agent/internal/update-node");
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			userId: "u1",
			nodeId: "n1",
			patch: { title: "茶馆主视觉", imageModel: "platform::seedream-4" },
		});
	});

	it("一个字段都不给 → fail-closed，不打 Nest", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "update_node");
		await assert.rejects(() => run(tool, { node_id: "n1" }), /at least one/);
		assert.equal(calls.length, 0);
	});

	it("禁止的字段不进 patch（模型无法借 update_node 改 prompt/content/status）", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "update_node");
		await run(tool, { node_id: "n1", title: "X", status: "completed", prompt: "注入" } as never);
		assert.deepEqual(Object.keys(calls[0].body.patch as object), ["title"]);
	});

	it("toolContext 缺 userId → fail-closed", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "update_node");
		await assert.rejects(
			() => run(tool, { node_id: "n1", title: "X" }, { sessionId: "s1" } as LnkpiToolContext),
			/requires userId/,
		);
		assert.equal(calls.length, 0);
	});

	it("返回 details.actions（实时通道）", async () => {
		const client = {
			post: async () => ({ nodeId: "n1", actions: [{ type: "update_node", payload: { id: "n1", data: { title: "X" } } }] }),
		} as never;
		const tool = findTool(createCanvasWriteTools(client), "update_node");
		const out = (await run(tool, { node_id: "n1", title: "X" })) as { details?: { actions?: unknown[] } };
		assert.equal(out.details?.actions?.length, 1);
	});
});

describe("set_node_generation_params（2026-10-03 生成参数预填）", () => {
	it("snake_case 入参 → Nest camelCase；image 扁平 / video 嵌套 / audio 扁平", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_generation_params");
		await run(tool, {
			node_id: "n1",
			guide_scene_id: "ecom_xiaohongshu",
			image_aspect: "3:4",
			image_resolution: "1K",
			image_count: 2,
		});
		assert.equal(calls[0].path, "/agent/internal/set-node-generation-params");
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			userId: "u1",
			nodeId: "n1",
			params: {
				guideSceneId: "ecom_xiaohongshu",
				imageAspect: "3:4",
				imageResolution: "1K",
				imageCount: 2,
			},
		});
	});

	it("视频参数收进嵌套 videoSettings（与 VideoDockPanel 消费的 node.data 形状一致）", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_generation_params");
		await run(tool, {
			node_id: "n2",
			video_aspect: "9:16",
			video_duration: 6,
			video_generate_audio: true,
		});
		assert.deepEqual((calls[0].body.params as { videoSettings: object }).videoSettings, {
			aspectRatio: "9:16",
			duration: 6,
			generateAudio: true,
		});
	});

	it("音频参数是**扁平**字段（AudioDockPanel 读audioSpeed/audioVolume，不是嵌套对象）", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_generation_params");
		await run(tool, { node_id: "n3", audio_voice: "female-1", audio_speed: 1.2, audio_pitch: -3 });
		const params = calls[0].body.params as Record<string, unknown>;
		assert.equal(params.audioVoice, "female-1");
		assert.equal(params.audioSpeed, 1.2);
		assert.equal(params.audioPitch, -3);
		assert.ok(!("audioSettings" in params), "不得产出嵌套 audioSettings（前端读不到）");
	});

	it("一个参数都不给 → fail-closed，不打 Nest", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_generation_params");
		await assert.rejects(() => run(tool, { node_id: "n1" }), /at least one parameter/);
		assert.equal(calls.length, 0);
	});

	it("未声明的字段不进 params（模型无法借它塞 prompt/status）", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_generation_params");
		await run(tool, {
			node_id: "n1",
			image_aspect: "3:4",
			status: "completed",
			prompt: "注入",
		} as never);
		assert.deepEqual(Object.keys(calls[0].body.params as object), ["imageAspect"]);
	});

	it("toolContext 缺 userId → fail-closed", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_generation_params");
		await assert.rejects(
			() => run(tool, { node_id: "n1", image_aspect: "3:4" }, { sessionId: "s1" } as LnkpiToolContext),
			/requires userId/,
		);
		assert.equal(calls.length, 0);
	});

	it("description 不含任何具体比例数值（数值归注册表/skill 管，description 只写推理规则）", () => {
		const tool = findTool(createCanvasWriteTools(makeClient().client), "set_node_generation_params");
		// 允许「举例格式」里的 1:1 / 3:4 这类格式示范，禁止「小红书→3:4」这类平台映射断言
		assert.ok(!/小红书|抖音|淘宝|Amazon|SHEIN/.test(tool.description), "description 不得内嵌平台映射表");
	});
});

/**
 * 实时通道回归锁（Task 7 Step 6）。
 *
 * 这里只断言"形状存在性"而不是内容：makeClient 返回 `{ echoed: body }`，没有
 * actions 字段，所以空数组也算通过。要锁的是"每个写工具都真的走了
 * resultWithActions 而不是某天被改回 textResult（details:undefined）"——
 * 那正是 PR #65 delete_nodes 踩过的坑（服务端已改、画布不动，要等回合末回拉）。
 */
describe("canvas-write: 全部写工具都推 details.actions（实时通道回归锁）", () => {
	const WRITE_TOOLS = [
		"upsert_media_node",
		"set_node_text",
		"attach_refs",
		"propose_generation",
		"apply_asset_to_node",
		"save_node_to_asset_library",
		"duplicate_node",
		"upload_media_to_canvas",
		"grid_slice_image",
		"connect_nodes",
		"update_node",
	] as const;

	it("每个写工具的返回都含 details.actions 数组", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const params: Record<string, unknown> = {
			upsert_media_node: { target_type: "image", prompt: "P" },
			set_node_text: { node_id: "n1", prompt: "P" },
			attach_refs: { node_id: "n1", ref_order: ["i1"] },
			propose_generation: { node_id: "n1" },
			apply_asset_to_node: { node_id: "n1", asset_id: "a1", source: "user" },
			save_node_to_asset_library: { node_id: "n1" },
			duplicate_node: { node_id: "n1" },
			upload_media_to_canvas: { url: "https://x/a.png", media_type: "image" },
			grid_slice_image: { cols: 2, rows: 2, source_url: "https://x/a.png" },
			connect_nodes: { edges: [{ source: "n1", target: "n2" }] },
			update_node: { node_id: "n1", title: "X" },
		};
		for (const name of WRITE_TOOLS) {
			const out = (await run(findTool(tools, name), params[name])) as { details?: { actions?: unknown } };
			assert.ok(Array.isArray(out.details?.actions), `${name} must expose details.actions`);
		}
	});

	it("set_node_text 只传 prompt 时不吞掉该分支的 actions（此前 prompt 返回值被丢弃）", async () => {
		const tools = createCanvasWriteTools({
			post: async () => ({ actions: [{ type: "update_node", payload: { id: "n1" } }] }),
		} as never);
		const out = (await run(findTool(tools, "set_node_text"), { node_id: "n1", prompt: "P" })) as {
			details?: { actions?: unknown[] };
		};
		assert.deepEqual(out.details?.actions, [{ type: "update_node", payload: { id: "n1" } }]);
	});

	it("set_node_text 双传时合并两个分支的 actions（顺序：prompt → content）", async () => {
		let n = 0;
		const tools = createCanvasWriteTools({
			post: async () => ({ actions: [{ type: "update_node", payload: { seq: ++n } }] }),
		} as never);
		const out = (await run(findTool(tools, "set_node_text"), { node_id: "n1", prompt: "P", content: "C" })) as {
			details?: { actions?: Array<{ payload: { seq: number } }> };
		};
		assert.deepEqual(
			out.details?.actions?.map((a) => a.payload.seq),
			[1, 2],
		);
	});
});

// ── propose_generation 阻塞确认（B-2，2026-09-30-ask-user-blocking）─────────
// 阻塞开（registry 注入且 ASK_USER_BLOCKING≠off）→ 双臂 race：轮询画布 SSOT
// （2026-10-13 起只认**正证据**：generating / generationRecordId 变化 / generationStartedAt
// 前进；completed/error 等旧终态永远没有 confirmed 表决权——虚假确认事故修复）
// vs registry resolution（abort→aborted / timer→timeout）。off → 旧行为逐字节保留。

import { PendingToolRegistry } from "../pending-registry.js";
import { NestToolError } from "./nest-client.js";

// P1-B job 化（2026-11-01）：终态等待臂退役，PI_RUNTIME_GEN_TERMINAL_WAIT_MS 环境变量
// 一并退役——确认成功后工具即返 job handle，不再有任何挂轮期需要预算注入。

type PollRead = string | { status: string; generationRecordId?: string; generationStartedAt?: string; url?: string; errorMessage?: string; content?: string };

/**
 * propose 专用 mock：propose-generation 恒成功。
 * 首次 get-node = propose 前快照（恒返回 pending_confirm + 可配旧生成指纹，不消耗序列、
 * 不吃 failFirst/throws）；后续 get-node 为轮询读，按序返回（可注 throw）。
 */
function fakeNestClient(
	pollReads: PollRead[],
	opts: {
		getNodeThrows?: boolean;
		failFirst?: number;
		snapshotRecordId?: string;
		snapshotStartedAt?: string;
		/** P0-1：propose-generation 返回的 summary（节点类型派发生成端点用）。 */
		proposeSummary?: Record<string, unknown>;
		/** P1-D：propose-generation 的整体返回覆盖（auto-approve 形态）。 */
		proposeResult?: Record<string, unknown>;
		/** P0-1：start 与 run 系启动端点抛错（模拟服务端启动失败）。 */
		startThrows?: boolean;
		/** P0-1：run-text-generation 的返回（默认 {ok:true}）。 */
		runTextResult?: Record<string, unknown>;
		/** B1：start-image-generation 的返回（缺省 {ok:true} ⇒ 无 recordId ⇒ 即返无 handle）。 */
		startResult?: Record<string, unknown>;
		/** B1：start-text/start-audio-generation 的返回（job 化后 text/audio 改走 start-*）。 */
		startTextResult?: Record<string, unknown>;
		/** B2：wait-image-generation 的返回。 */
		waitImageResult?: Record<string, unknown>;
		/** B2：wait-image-generation 抛错（模拟服务端等待失败 → 降级节点轮询）。 */
		waitImageThrows?: boolean;
		/** D2（spec 2026-12-02-propose-gate-hardening）：get-node 返回的节点真实 type（顶层）。缺省 = 无 type（不可解析）。 */
		nodeType?: string;
	} = {},
) {
	let i = 0;
	let called = 0;
	let snapshotDone = false;
	const stats = { getNodeCalls: 0 };
	const posts: Array<{ path: string; body: unknown }> = [];
	const fake = {
		stats,
		posts,
		post: async (path: string, body?: unknown, _opts?: { signal?: AbortSignal }) => {
			posts.push({ path, body });
			if (opts.startThrows && /\/agent\/internal\/(start-(image|video|text|audio)-generation|run-(text|audio)-generation)$/.test(path)) {
				throw new NestToolError("nest http 500: boom", "http", 500);
			}
			if (path === "/agent/internal/propose-generation") {
				return (
					opts.proposeResult ?? { ok: true, ...(opts.proposeSummary ? { summary: opts.proposeSummary } : {}) }
				);
			}
			if (path === "/agent/internal/start-text-generation" && opts.startTextResult) {
				return opts.startTextResult;
			}
			if (path === "/agent/internal/start-image-generation" && opts.startResult) {
				return opts.startResult;
			}
			if (path === "/agent/internal/wait-image-generation") {
				if (opts.waitImageThrows) throw new NestToolError("nest http 500: boom", "http", 500);
				return opts.waitImageResult ?? { ok: true };
			}
			if (path === "/agent/internal/get-node") {
				stats.getNodeCalls++;
				if (!snapshotDone) {
					snapshotDone = true;
					return {
						id: "n1",
						...(opts.nodeType ? { type: opts.nodeType } : {}),
						data: {
							status: "pending_confirm",
							...(opts.snapshotRecordId ? { generationRecordId: opts.snapshotRecordId } : {}),
							...(opts.snapshotStartedAt ? { generationStartedAt: opts.snapshotStartedAt } : {}),
						},
					};
				}
				// 404 用 NestClient 真实错误形态（NestToolError kind=http + status=404），锁定「立即 gone」判定不靠 message 字符串
				if (opts.getNodeThrows) throw new NestToolError("nest /agent/internal/get-node http 404: not found", "http", 404);
				if (opts.failFirst && called++ < opts.failFirst) throw new Error("503 transient");
				const read = pollReads[Math.min(i++, pollReads.length - 1)];
				const data = typeof read === "string" ? { status: read } : read;
				return { id: "n1", ...(opts.nodeType ? { type: opts.nodeType } : {}), data };
			}
			return { ok: true }; // propose-generation 等
		},
	};
	// 带类型的交叉断言：既满足 createCanvasWriteTools 的 NestClient 形参，
	// 又暴露 stats/posts 供断言读取（CI tsc 会编译测试文件，`as never` 会把成员收窄成 never）。
	return fake as unknown as NestClient & { stats: { getNodeCalls: number }; posts: typeof posts };
}

describe("propose_generation 阻塞确认（B-2）", () => {
	/** 轮询式等待（registry 挂载 / 其它异步条件），超时即抛错防用例假绿。 */
	async function waitFor(cond: () => boolean, timeoutMs = 1000): Promise<void> {
		const start = Date.now();
		while (!cond()) {
			if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
			await new Promise((r) => setTimeout(r, 2));
		}
	}

	it("P1-D：Nest auto-approve → 工具即返短路（不进阻塞等待/轮询，无 get-node、无 start post）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient([], {
			proposeResult: {
				ok: true,
				status: "generating",
				autoApproved: true,
				generationRecordId: "rec-auto",
			},
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		// 即返：只有 propose-generation 一次 post，零轮询读、零 start-* 调用
		assert.equal(client.posts.length, 1);
		assert.equal(client.posts[0].path, "/agent/internal/propose-generation");
		assert.equal(client.stats.getNodeCalls, 0);
		assert.equal(reg.hasPending("s1"), false);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /autoApproved/);
		assert.match(text, /generating/);
	});

	it("事故回归锁：stale 覆盖回 completed 且无新生成证据 → confirmed=false reason=stale_status，文案禁称出图（2026-10-12 会话 cmv51vwpu0008p801hxaxcf8m）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient([
			"pending_confirm",
			"completed", // stale 全量 PUT 盖写后的旧终态 —— 旧逻辑在此虚假 confirmed
		]);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /stale_status:completed/);
		assert.match(text, /未检测到生成启动/);
		assert.match(text, /不要声称正在出图/);
		assert.doesNotMatch(text, /生成已由画布启动/);
		assert.equal(reg.hasPending("s1"), false);
	});

	it("completed 但 generationRecordId 相对快照变化（极快完成的竞态）→ confirmed=true reason=new_record", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(
			[{ status: "completed", generationRecordId: "rec-new", generationStartedAt: "2026-10-13T01:00:00Z" }],
			{ snapshotRecordId: "rec-old", nodeType: "image" },
		);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		const details = result.details as { confirmed?: boolean; reason?: string };
		assert.equal(details.confirmed, true);
		assert.equal(details.reason, "new_record");
	});

	it("completed 且 generationStartedAt 相对快照前进（无 recordId 时的次优正证据）→ confirmed=true reason=new_generation", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(
			[{ status: "completed", generationStartedAt: "2026-10-13T01:05:00Z" }],
			{ snapshotStartedAt: "2026-10-13T01:00:00Z", nodeType: "image" },
		);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		const details = result.details as { confirmed?: boolean; reason?: string };
		assert.equal(details.confirmed, true);
		assert.equal(details.reason, "new_generation");
	});

	it("error 终态同样无 confirmed 表决权（与 completed 同族假状态）→ confirmed=false reason=stale_status:error", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm", "error"]);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /stale_status:error/);
	});

	it("确认路径 pending_confirm→generating（前端确认会清 pending_confirm 并自起生成）→ confirmed=true reason=generating 且文案不诱导 run_*", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm", "generating"], { nodeType: "image" });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		const details = result.details as { confirmed?: boolean; reason?: string };
		assert.equal(details.confirmed, true);
		assert.equal(details.reason, "generating");
		const text = String((result.content as Array<{ text: string }>)[0].text);
		// P1-B job 化：即返 job handle（不再有 cap 超限收尾）；防抢跑措辞保留
		assert.match(text, /生成已启动/);
		assert.match(text, /不要对该节点调用 run_\*/);
	});

	it("显式确认（前端 /answers → registry answered）→ confirmed=true，不等 SSOT 轮询", async () => {
		const reg = new PendingToolRegistry();
		// get-node 恒 pending_confirm：若仍靠轮询判定，本用例只能跑到 30min 超时——
		// answered 必须**自己**收口（2026-10-06 修：此前 answered 被映射成 timeout=
		// 用户点了生成却被回「未在时限内确认」）。
		const client = fakeNestClient(["pending_confirm"], { nodeType: "image" });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		assert.equal((result.details as { confirmed?: boolean }).confirmed, true);
		const details = result.details as { started?: boolean; generation?: { status?: string; recordId?: string } };
		const text = String((result.content as Array<{ text: string }>)[0].text);
		// P1-B job 化：即返 job handle（不再有 cap 超限等待期）
		assert.match(text, /生成已启动/);
		assert.equal(details.started, true);
		assert.equal(details.generation?.status, "started");
		assert.equal(reg.hasPending("s1"), false);
	});

	// ── B1 job 化（spec 2026-11-01-p1b-generation-job-design §4.1）────────────────
	// 确认成功后 start-* 即返 job handle，回合收口；终态由 Nest 写 SSOT + 直发 notify。
	// wait-* 挂住、只读降级轮询、终态 node_status 广播全部退役。

	it("B1 job 化：确认后 start 返回 recordId ⇒ 即返 job handle，绝不调 wait-*", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			startResult: { generationRecordId: "rec-new" },
		});
		const [propose] = createCanvasWriteTools(client, {
			registry: reg,
			pollMs: 5,
		}).filter((t) => t.name === "propose_generation");
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		const details = result.details as {
			confirmed?: boolean;
			started?: boolean;
			generation?: { status?: string; recordId?: string };
		};
		assert.equal(details.confirmed, true);
		assert.equal(details.started, true);
		assert.equal(details.generation?.status, "started");
		assert.equal(details.generation?.recordId, "rec-new");
		assert.equal(
			client.posts.some((p) => p.path === "/agent/internal/wait-image-generation"),
			false,
			"job 化后绝不打 wait-*（等待臂已退役）",
		);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /生成已启动/);
		assert.match(text, /generationRecordId/);
		assert.doesNotMatch(text, /生成已完成/);
	});

	it("B1 job 化：start 未回传 recordId ⇒ 仍即返（绝不降级只读轮询）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], { nodeType: "image" });
		const [propose] = createCanvasWriteTools(client, {
			registry: reg,
			pollMs: 5,
		}).filter((t) => t.name === "propose_generation");
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		const details = result.details as { confirmed?: boolean; started?: boolean; generation?: { status?: string } };
		assert.equal(details.confirmed, true);
		assert.equal(details.started, true);
		assert.equal(details.generation?.status, "started");
		assert.equal(
			client.posts.some((p) => p.path === "/agent/internal/wait-image-generation"),
			false,
		);
		// 确认臂的快照 get-node 仍发生（正证据确认路径），但无后续轮询读
		assert.ok(client.stats.getNodeCalls >= 1);
	});

	it("显式拒绝 + note（§17.8 批注流锚带回）→ confirmed=false，文案含批注意见与防抢跑提示", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"]);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.decline("s1", "tc1", "圈选的配色太冷了");
		const result = await pending;
		assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /批注模式/);
		assert.match(text, /圈选的配色太冷了/);
		assert.match(text, /正从对话发来/);
		assert.match(text, /不要在收到用户消息前盲目重试/);
	});

	it("answered 带 note（对话审核意见）→ confirmed:false reason='revise'，意见入 feedback 且不启动生成", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], { nodeType: "image" });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {}, "把镜头改成夜景");
		const result = await pending;
		const details = result.details as {
			confirmed?: boolean;
			reason?: string;
			feedback?: string;
			_signal?: { errorCode?: string };
		};
		assert.equal(details.confirmed, false);
		assert.equal(details.feedback, "把镜头改成夜景");
		assert.equal(details._signal?.errorCode, "revise");
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.equal(JSON.parse(text).reason, "revise");
		assert.equal(JSON.parse(text).feedback, "把镜头改成夜景");
		assert.match(text, /下一轮/);
		assert.match(text, /不要执行 run_\*/);
		assert.equal(
			client.posts.some((p) => p.path.includes("/agent/internal/start-")),
			false,
			"意见不等于授权：不得启动生成",
		);
	});

	it("显式拒绝无 note → 文案逐字节保持「用户已中止。」（旧行为保留）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"]);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.decline("s1", "tc1");
		const result = await pending;
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /用户已中止/);
		assert.doesNotMatch(text, /批注模式/);
	});

	// ── 等待登记/node_status 终态广播（2026-10-18 上游对齐）已随等待臂退役（B1）────

	it("B1 job 化：确认后零 node_status 广播、零等待登记（终态面收归 Nest）", async () => {
		const reg = new PendingToolRegistry();
		const calls: Array<{ sid: string; node: string; phase: string }> = [];
		const nodeStatuses: Array<Record<string, unknown>> = [];
		const client = fakeNestClient(["generating"], {
			nodeType: "image",
			startResult: { generationRecordId: "rec-new" },
		});
		const [propose] = createCanvasWriteTools(client, {
			registry: reg,
			pollMs: 2,
			onNodeStatus: (_sid: string, d: { status?: string }) => nodeStatuses.push(d),
			onRegisterGenerationWait: (sid: string, node: string) => {
				calls.push({ sid, node, phase: "register" });
				return () => calls.push({ sid, node, phase: "unregister" });
			},
		} as never).filter((t) => t.name === "propose_generation");
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		assert.equal((result.details as { started?: boolean }).started, true);
		assert.deepEqual(calls, [], "等待登记面已退役，绝不再注册");
		assert.deepEqual(nodeStatuses, [], "终态等待期 node_status 广播已退役");
	});


	it("取消路径：连续两次轮询停 draft（用户 clear-propose）→ confirmed=false reason=rejected", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["draft", "draft"]);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /rejected/);
		assert.equal(reg.hasPending("s1"), false);
		// P1 golden case ②（spec §6）：缺 confirmed → 信号 partial + retryable:false（§5 本地域事实：
		// 工具自己知道同参重试无意义）+ reason 进 errorCode；gate 契约键 ok/confirmed 原样保留。
		const sig = (result.details as { _signal?: Record<string, unknown> })._signal;
		assert.deepEqual(sig, { status: "partial", retryable: false, errorCode: "rejected" });
	});

	it("draft 翻转边界：单次 draft 后转 generating（draftStreak 重置）→ confirmed=true", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["draft", "generating"]);
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, true, "单次 draft 是确认翻转的中间态，不得误判 rejected");
	});

	it("瞬时错误容忍：get-node 首次 throw、次次返回 generating → confirmed=true（Finding 3）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["generating"], { failFirst: 1 });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, true);
		assert.equal(reg.hasPending("s1"), false);
	});

	it("节点 404（确定性消失）→ 第 1 拍立即 gone，不走错误容忍（Important-1 fail-closed 时序）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient([], { getNodeThrows: true }); // get-node 抛 NestToolError 404
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /gone/);
		// 2026-10-13 起 get-node 调用 = 1 次快照 + 轮询序列；404 判据不变：
		// 轮询**首轮**即 gone，不得消耗容忍额度（快照是 best-effort，不参与容忍计数）
		assert.equal((client as { stats: { getNodeCalls: number } }).stats.getNodeCalls, 2, "404 再等多久都不会回来：轮询首轮即 fail-closed，不得消耗容忍额度");
		assert.equal(reg.hasPending("s1"), false);
	});

	it("B-5 off（env=off 且 registry 注入）→ 立即返回、details 无 confirmed（Review Focus 5）", async () => {
		const prev = process.env.ASK_USER_BLOCKING;
		process.env.ASK_USER_BLOCKING = "off";
		try {
			const reg = new PendingToolRegistry();
			const client = fakeNestClient(["pending_confirm"]);
			const [propose] = createCanvasWriteTools(client, { registry: reg }).filter(
				(t) => t.name === "propose_generation",
			);
			const result = await run(propose, { node_id: "n1" });
			assert.equal((result.details as { confirmed?: boolean }).confirmed, undefined);
			assert.equal(reg.hasPending("s1"), false); // 从未挂 pending
		} finally {
			if (prev === undefined) delete process.env.ASK_USER_BLOCKING;
			else process.env.ASK_USER_BLOCKING = prev;
		}
	});
});

// ---- Task 3：details._signal + affectedCount 直报（spec 2026-10-12 §2.2/§3）----

describe("canvas-write: _signal + affectedCount 契约", () => {
	it("写工具 details._signal 存在且 actions/affectedCount 保留", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "upsert_media_node"), {
			target_type: "image",
			prompt: "p",
		});
		const d = res.details as Record<string, unknown>;
		assert.equal((d._signal as { status: string }).status, "ok");
		assert.equal(d.affectedCount, 1);
		assert.ok(Array.isArray(d.actions));
	});

	it("grid_slice_image affectedCount = cols×rows（与 actions.length 解耦）", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "grid_slice_image"), {
			cols: 3,
			rows: 2,
			source_url: "https://x/a.png",
		});
		const d = res.details as Record<string, unknown>;
		assert.equal(d.affectedCount, 6);
	});

	it("connect_nodes affectedCount = 请求边数（graph_batch）", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "connect_nodes"), {
			edges: [
				{ source: "a", target: "b" },
				{ source: "b", target: "c" },
			],
		});
		assert.equal((res.details as Record<string, unknown>).affectedCount, 2);
	});

	it("propose_generation 确认后 details 顶层 confirmed=true 且 _signal 存在（gate 回归锁）", async () => {
		// registry 不注入 → 旧行为分支（B-2 off）也必须有 _signal + affectedCount
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "propose_generation"), { node_id: "n1" });
		const d = res.details as Record<string, unknown>;
		assert.equal((d._signal as { status: string }).status, "ok");
		assert.equal(d.affectedCount, 1);
	});

	it("textRaw 短路分支 details 补齐 {ok:false, affectedCount:0}（不再 undefined）", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		// ctx 也不带 attachments（CTX 自带一份，会走 fallback 而非短路）
		const emptyCtx: LnkpiToolContext = { ...CTX, attachments: [], mentionedKeys: [] };
		const res = await run(
			findTool(tools, "apply_sidebar_attachments"),
			{ node_ids: ["n1"], attachments: [] },
			emptyCtx,
		);
		const d = res.details as Record<string, unknown>;
		assert.equal(d.ok, false);
		assert.equal(d.affectedCount, 0);
	});
});

describe("canvas-write: apply_sidebar_attachments prepareArguments 消毒（RB-D2）", () => {
	function toolWithArgs() {
		const { client } = makeClient();
		return findTool(createCanvasWriteTools(client), "apply_sidebar_attachments");
	}

	it("事故形态（source/target_node_id 字段全虚构）→ 整参数删除，execute 回落 tc.attachments", () => {
		const out = toolWithArgs().prepareArguments?.({
			node_ids: ["n1"],
			mode: "localRefs",
			attachments: [{ source: "I1", target_node_id: "image-x" }],
		});
		assert.deepEqual(out, { node_ids: ["n1"], mode: "localRefs" });
	});

	it("合法实体（id/mediaType/label + url）原样透传——不误杀老链路显式传参", () => {
		const att = [{ id: "mv6f", mediaType: "image", sourceKind: "upload", label: "a.jpg", url: "https://x/a.png" }];
		const out = toolWithArgs().prepareArguments?.({ node_ids: ["n1"], attachments: att });
		assert.deepEqual(out, { node_ids: ["n1"], attachments: att });
	});

	it("省略 / 空数组 / 非数组 attachments 原样透传（SM-D4、M-1 回归零变化）", () => {
		const t = toolWithArgs();
		assert.deepEqual(t.prepareArguments?.({ node_ids: ["n1"] }), { node_ids: ["n1"] });
		assert.deepEqual(t.prepareArguments?.({ node_ids: ["n1"], attachments: [] }), { node_ids: ["n1"], attachments: [] });
		assert.deepEqual(t.prepareArguments?.({ node_ids: ["n1"], attachments: "I1" }), { node_ids: ["n1"], attachments: "I1" });
	});

	it("混合形态（部分合法部分伪造）→ 整参数删除（确定性，不做逐项过滤）", () => {
		const out = toolWithArgs().prepareArguments?.({
			node_ids: ["n1"],
			attachments: [
				{ id: "a", mediaType: "image", sourceKind: "upload", label: "a.jpg", url: "https://x/a.png" },
				{ source: "I2", target_node_id: "n1" },
			],
		});
		assert.deepEqual(out, { node_ids: ["n1"] });
	});

	it("url 为 blob: 但形状合法 → 不消毒（形状判断与内容治理分离，blob 拒绝仍归 Nest）", () => {
		const att = [{ id: "b", mediaType: "image", sourceKind: "upload", label: "b.jpg", url: "blob:x" }];
		const out = toolWithArgs().prepareArguments?.({ node_ids: ["n1"], attachments: att });
		assert.deepEqual(out, { node_ids: ["n1"], attachments: att });
	});

	it(
		"事故形态端到端（G2 伪造 source/target_node_id）→ 消毒删除后回落 tc.attachments，apply 成功触发 onSidebarRefBind('ok') 一次",
		async () => {
			const { client, calls } = makeClient();
			const bind: string[] = [];
			const tools = createCanvasWriteTools(client, {
				onSidebarRefBind: (o) => bind.push(o),
			});
			const tool = findTool(tools, "apply_sidebar_attachments");
			// 模型传入的 G2 形态伪造参数
			const forged = [{ source: "I1", target_node_id: "image-x" }];
			// harness 契约：prepareArguments 先消毒，再以消毒后参数 execute
			// （vendor harness/execution/tools.ts:88：
			//  `const preparedArguments = tool.prepareArguments ? tool.prepareArguments(call.arguments) : call.arguments;`）
			const prepared = (tool.prepareArguments?.({
				node_ids: ["n1"],
				mode: "localRefs",
				attachments: forged,
			}) ?? { node_ids: ["n1"], mode: "localRefs", attachments: forged }) as Record<string, unknown>;
			// ① prepareArguments 直接断言：伪造项整删（与既有 RB-D2 用例同口径）
			assert.deepEqual(prepared, { node_ids: ["n1"], mode: "localRefs" });
			// ② 端到端：以消毒后参数执行（与 harness 同路径）
			await run(tool, prepared);
			assert.equal(calls[0].path, "/agent/internal/apply-sidebar-attachments");
			const sent = calls[0].body.attachments as Array<Record<string, unknown>>;
			// ③ POST body 的 attachments 不含伪造字段（source/target_node_id 已消毒）
			assert.ok(Array.isArray(sent));
			for (const a of sent) {
				assert.equal("source" in a, false, "消毒后不得残留 source 字段");
				assert.equal("target_node_id" in a, false, "消毒后不得残留 target_node_id 字段");
			}
			// ④ 回落 SM-D4 路径：body.attachments 等于 tc.attachments 实体（CTX，无 source/target_node_id）
			assert.deepEqual(sent, CTX.attachments);
			// ⑤ stub 恒返 200（makeClient 成功路径）→ apply 成功 → onSidebarRefBind('ok') 一次
			assert.equal(bind.length, 1);
			assert.equal(bind[0], "ok");
		},
	);
});

describe("canvas-write: apply_sidebar_attachments 平台填充对账文案（RB-D2）", () => {
	it("省略 attachments（平台填充）→ content 尾部追加来源说明行", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"] });
		const blocks = res.content as Array<{ type: string; text: string }>;
		assert.equal(blocks[0].type, "text");
		const note = blocks.find((b) => b.text.includes("本轮侧栏附件"));
		assert.ok(note, "missing reconciliation note");
		assert.ok(note.text.includes("平台填充"));
	});

	it("tc.attachments 实体缺 id（旧数据形态）→ 文案优雅降级不抛错", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const ctx: LnkpiToolContext = { sessionId: "s1", userId: "u1", attachments: [{ url: "https://x/a.png", mediaType: "image" }] };
		const res = await run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"] }, ctx);
		const blocks = res.content as Array<{ type: string; text: string }>;
		assert.ok(blocks.some((b) => b.text.includes("平台填充")));
	});

	it("显式传合法实体 → 不追加对账行（老链路 content 形态不变）", async () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const res = await run(findTool(tools, "apply_sidebar_attachments"), {
			node_ids: ["n1"],
			attachments: [{ id: "a", mediaType: "image", sourceKind: "upload", label: "a.jpg", url: "https://x/a.png" }],
		});
		const blocks = res.content as Array<{ type: string; text: string }>;
		assert.equal(blocks.length, 1);
	});
});

// ── propose_generation 结算归因回调（P2，spec 2026-10-13 §2）────────────────
// 一次 propose 恰好一条观测：race 收敛单点（等待结算）与早退路径（nonblocking）互斥不双计。
// ── P0-1 确认即启动（规格 2026-10-30-propose-confirm-execution-unity §5）──────────
// 2026-10-29 生产事故根因回归锁：确认（answered）后**必须**由 runtime 直调服务端
// 生成端点——此前内联卡只 POST /answers、前端不再自起，runtime 空轮询 13 分钟等一个
// 自己没启动的任务（GenerationRecord 零行，模型却被喂「生成仍在进行」）。
describe("propose_generation 确认即启动（P0-1）", () => {
	/** 轮询式等待（registry 挂载），超时即抛错防用例假绿。 */
	async function waitFor(cond: () => boolean, timeoutMs = 1000): Promise<void> {
		const start = Date.now();
		while (!cond()) {
			if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
			await new Promise((r) => setTimeout(r, 2));
		}
	}

	it("answered → runtime 直调 start-image-generation（执行权收编服务端，body 三字段）", async () => {
		const reg = new PendingToolRegistry();
		// D2（spec 2026-12-02-propose-gate-hardening）：`??"image"` 兜底已退役——无 summary
		// 时按 get-node 节点真实 type 兜底，测试显式注入 image。
		const client = fakeNestClient(["pending_confirm"], { nodeType: "image" });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		await pending;
		const start = client.posts.find((p) => p.path === "/agent/internal/start-image-generation");
		assert.ok(start, "start-image-generation 未被调用");
		assert.deepEqual(start.body, { sessionId: "s1", userId: "u1", nodeId: "n1" });
	});

	// ⭐ 生成中 live 上画布（2026-10-31 蓝色小汽车生产实证）：start 成功后必须立即经
	// onUpdate 快照下发 generating actions——此前丢弃导致确认→完成窗口画布零广播
	// （「待确认→空白」漂移的根因）。Nest extractCanvasActions 的 update 路径据此
	// 派生 canvas_action → 前端画布实时进入「生成中」并挂载终态轮询。
	it("answered → start 成功后立即 onUpdate 下发 started actions（响应自带则透传）", async () => {
		const reg = new PendingToolRegistry();
		const generating = {
			type: "update_node",
			payload: { id: "n1", data: { status: "generating", generationRecordId: "rec_live" } },
		};
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			startResult: { generationRecordId: "rec_live", actions: [generating] },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const updates: Array<{ details?: { actions?: unknown[] } }> = [];
		const pending = propose.execute(
			"tc1",
			{ node_id: "n1" } as never,
			(partial: unknown) => updates.push(partial as { details?: { actions?: unknown[] } }),
			CTX,
			{} as never,
			undefined as never,
		);
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		await pending;
		const live = updates.find((u) => Array.isArray(u.details?.actions) && u.details.actions.length > 0);
		assert.ok(live, "start 成功后未发射 onUpdate actions 快照");
		assert.deepEqual(live.details?.actions, [generating]);
	});

	it("answered → start 响应缺 actions 时现造 generating 快照（旧 Nest 兼容，绝不缺席）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			startResult: { generationRecordId: "rec_syn" },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const updates: Array<{ details?: { actions?: Array<Record<string, unknown>> } }> = [];
		const pending = propose.execute(
			"tc1",
			{ node_id: "n1" } as never,
			(partial: unknown) =>
				updates.push(partial as { details?: { actions?: Array<Record<string, unknown>> } }),
			CTX,
			{} as never,
			undefined as never,
		);
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		await pending;
		const live = updates.find((u) => Array.isArray(u.details?.actions) && u.details.actions.length > 0);
		assert.ok(live, "start 成功后未发射 onUpdate actions 快照");
		assert.deepEqual(live.details?.actions, [
			{
				type: "update_node",
				payload: { id: "n1", data: { status: "generating", generationRecordId: "rec_syn" } },
			},
		]);
	});

	it("summary.type=video → 派发 start-video-generation", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], { proposeSummary: { type: "video" } });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		await pending;
		assert.ok(
			client.posts.some((p) => p.path === "/agent/internal/start-video-generation"),
			"start-video-generation 未被调用",
		);
	});

	it("text 节点：改走 start-text-generation 即返（run-* 同步持住退役）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], {
			proposeSummary: { type: "text" },
			startTextResult: { generationRecordId: "rec-t" },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		const details = result.details as { started?: boolean; generation?: { status?: string; recordId?: string } };
		assert.equal(details.started, true);
		assert.equal(details.generation?.status, "started");
		assert.equal(details.generation?.recordId, "rec-t");
		assert.ok(client.posts.some((p) => p.path === "/agent/internal/start-text-generation"));
		assert.equal(
			client.posts.some((p) => p.path === "/agent/internal/run-text-generation"),
			false,
			"run-text-generation（同步持住）不再被 propose 调用",
		);
	});

	it("启动失败（start 抛 500）→ fail 信号 + 明说未启动，绝不装「生成中」", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], { nodeType: "image", startThrows: true });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		const details = result.details as {
			ok?: boolean;
			started?: boolean;
			confirmed?: boolean;
			_signal?: { status?: string; errorCode?: string };
		};
		assert.equal(details.ok, false);
		assert.equal(details.started, false);
		assert.equal(details.confirmed, true);
		assert.equal(details._signal?.errorCode, "generation_start_failed");
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /启动生成失败/);
		assert.match(text, /不要声称正在出图/);
		assert.doesNotMatch(text, /生成仍在进行/);
	});

	// ── stale 动作免疫锁（2026-10-31 黑猩猩/奶牛生产实证回归锁，B1 保留）────────
	// 事故形态：final result 透传提议时刻 base.actions[pending_confirm]，生成完成后
	// 广播把画布节点重新打回待确认 ⇒ 确认/取消胶囊永久残留。B1 后 details.actions
	// 只携带 start 时刻的 generating 快照（终态动作写者收归 Nest）。
	it("job 化：details.actions 只携带 start 时刻 generating 快照，绝不重放 pending_confirm", async () => {
		const reg = new PendingToolRegistry();
		const generating = {
			type: "update_node",
			payload: { id: "n1", data: { status: "generating", generationRecordId: "rec1" } },
		};
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			startResult: { generationRecordId: "rec1", actions: [generating] },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		const details = result.details as { actions?: Array<Record<string, unknown>> };
		assert.deepEqual(details.actions, [generating]);
		assert.ok(
			!JSON.stringify(details.actions).includes("pending_confirm"),
			"广播绝不允许携带 pending_confirm（胶囊残留根治锁）",
		);
	});
});

describe("propose_generation 结算归因回调（P2）", () => {
	it("无 registry（旧行为早退）→ onProposeOutcome(nonblocking, false) 且结果逐字节旧行为", async () => {
		const client = fakeNestClient(["pending_confirm"]);
		const outcomes: Array<[string, boolean]> = [];
		const [propose] = createCanvasWriteTools(client, {
			onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
		}).filter((t) => t.name === "propose_generation");
		const result = await run(propose, { node_id: "n1" });
		assert.deepEqual(outcomes, [["nonblocking", false]]);
		assert.equal((result.details as Record<string, unknown>).confirmed, undefined, "早退路径不产生 confirmed 语义");
	});

	it("B-5 off（env=off）→ 同样记 nonblocking（开关关闭也进分母）", async () => {
		const prev = process.env.ASK_USER_BLOCKING;
		process.env.ASK_USER_BLOCKING = "off";
		try {
			const reg = new PendingToolRegistry();
			const client = fakeNestClient(["pending_confirm"]);
			const outcomes: Array<[string, boolean]> = [];
			const [propose] = createCanvasWriteTools(client, {
				registry: reg,
				onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
			}).filter((t) => t.name === "propose_generation");
			await run(propose, { node_id: "n1" });
			assert.deepEqual(outcomes, [["nonblocking", false]]);
			assert.equal(reg.hasPending("s1"), false);
		} finally {
			if (prev === undefined) delete process.env.ASK_USER_BLOCKING;
			else process.env.ASK_USER_BLOCKING = prev;
		}
	});

	it("/answers 显式确认 → onProposeOutcome(answered, true)（唯一不依赖 SSOT 时序的路径）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"]); // 轮询臂永远看不到生成——确认只能来自 /answers
		const outcomes: Array<[string, boolean]> = [];
		const [propose] = createCanvasWriteTools(client, {
			registry: reg,
			pollMs: 5,
			onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
		}).filter((t) => t.name === "propose_generation");
		const pending = run(propose, { node_id: "n1" });
		// 轮询式等待 registry 挂载（复用本文件 waitFor 语义，避免挂载竞态假绿）
		const start = Date.now();
		while (!reg.hasPending("s1")) {
			if (Date.now() - start > 1000) throw new Error("waitFor pending timeout");
			await new Promise((r) => setTimeout(r, 2));
		}
		reg.answer("s1", "tc1", {});
		await pending;
		assert.deepEqual(outcomes, [["answered", true]]);
	});

	it("stale 覆盖回 completed → onProposeOutcome(stale_status:completed, false)（2026-10-12 事故形态的观测锚）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm", "completed"]);
		const outcomes: Array<[string, boolean]> = [];
		const [propose] = createCanvasWriteTools(client, {
			registry: reg,
			pollMs: 5,
			onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
		}).filter((t) => t.name === "propose_generation");
		await run(propose, { node_id: "n1" });
		assert.deepEqual(outcomes, [["stale_status:completed", false]]);
	});

	it("超时（registry timer）→ onProposeOutcome(timeout, false)", async () => {
		const reg = new PendingToolRegistry();
		// 轮询臂恒 pending_confirm（不出任何正证据），让 registry 超时臂赢下 race
		const client = fakeNestClient(["pending_confirm"]);
		const outcomes: Array<[string, boolean]> = [];
		// askUserTimeoutMs 走 env；注入最短档（>=1000ms 下限由实现保证的话用 1s）
		const prev = process.env.ASK_USER_TIMEOUT_MS;
		process.env.ASK_USER_TIMEOUT_MS = "1";
		try {
			const [propose] = createCanvasWriteTools(client, {
				registry: reg,
				pollMs: 50,
				onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
			}).filter((t) => t.name === "propose_generation");
			const result = await run(propose, { node_id: "n1" });
			assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
			assert.deepEqual(outcomes, [["timeout", false]]);
		} finally {
			if (prev === undefined) delete process.env.ASK_USER_TIMEOUT_MS;
			else process.env.ASK_USER_TIMEOUT_MS = prev;
		}
	});
});

// ── propose_generation RB-D5 门禁短路（spec 2026-10-13-sidebar-ref-bind-invariant-design）──
describe("propose_generation RB-D5 门禁短路", () => {
	function gateClient(gateBody: unknown, record: (path: string, body: Record<string, unknown>) => void) {
		return {
			post: async (path: string, body: Record<string, unknown>) => {
				record(path, body);
				if (path === "/agent/internal/propose-generation") return gateBody;
				return { ok: true };
			},
		} as never;
	}

	it("Nest fail-closed（confirmed:false missing_refs）→ 短路返回，不进阻塞等待、无 get-node 轮询", async () => {
		const paths: string[] = [];
		const outcomes: Array<[string, boolean]> = [];
		const client = gateClient(
			{ confirmed: false, reason: "missing_refs", message: "参考图未绑定成功，请重试 apply_sidebar_attachments（只传 node_ids 与 mentioned_keys），或请用户在画布上手动添加参考图" },
			(p) => paths.push(p),
		);
		const [propose] = createCanvasWriteTools(client, {
			registry: new PendingToolRegistry(),
			pollMs: 5,
			onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
		}).filter((t) => t.name === "propose_generation");

		const result = await run(propose, { node_id: "n1" });
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /missing_refs/);
		assert.match(text, /apply_sidebar_attachments/);
		const details = result.details as { ok?: boolean; confirmed?: boolean; _signal?: { status?: string; retryable?: boolean; errorCode?: string } };
		assert.equal(details.ok, false);
		assert.equal(details.confirmed, false);
		assert.deepEqual(details._signal, { status: "failed", retryable: false, errorCode: "missing_refs" });
		// 短路：只有 propose-generation 一次调用，无 get-node 快照/轮询，registry 无 pending
		assert.deepEqual(paths, ["/agent/internal/propose-generation"]);
		assert.equal(outcomes.length, 1);
		assert.equal(outcomes[0][0], "missing_refs");
		assert.equal(outcomes[0][1], false);
	});

	it("B-5 off（无 registry）短路同样生效——门禁独立于阻塞模式", async () => {
		const client = gateClient({ confirmed: false, reason: "missing_refs", message: "m" }, () => {});
		const [propose] = createCanvasWriteTools(client).filter((t) => t.name === "propose_generation");
		const result = await run(propose, { node_id: "n1" });
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /missing_refs/);
		assert.doesNotMatch(text, /"ok":true/);
	});

	it("tc.attachments 只计 image：text/video 附件不计入 body.sidebarImageCount", async () => {
		const bodies: Array<Record<string, unknown>> = [];
		const client = {
			post: async (path: string, body: Record<string, unknown>) => {
				bodies.push(body);
				return { ok: true };
			},
		} as never;
		const tools = createCanvasWriteTools(client);
		const ctx: LnkpiToolContext = {
			sessionId: "s1",
			userId: "u1",
			attachments: [
				{ url: "https://x/a.png", mediaType: "image" },
				{ text: "参考文案", mediaType: "text" },
				{ url: "https://x/v.mp4", mediaType: "video" },
			],
		};
		await run(findTool(tools, "propose_generation"), { node_id: "n1" }, ctx);
		assert.equal(bodies[0].sidebarImageCount, 1);
		// Ruling 6 锚：无附件（含 0）也恒上行，DTO 可选字段收到显式 0
		const emptyCtx: LnkpiToolContext = { sessionId: "s1", userId: "u1", attachments: [] };
		await run(findTool(tools, "propose_generation"), { node_id: "n1" }, emptyCtx);
		assert.equal(bodies[1].sidebarImageCount, 0);
	});

	it("Nest 正常放行（无 confirmed:false）→ 不短路，走既有路径（Review Focus 5 回归锚）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["generating"], { nodeType: "image" });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const result = await run(propose, { node_id: "n1" });
		assert.equal((result.details as { confirmed?: boolean }).confirmed, true);
	});
});

// ── propose_generation 通用门禁短路 + start 分派 fail-closed ──────────────────
// 生产实证（EP 会话 cmx4a7qh001jkq601q0a6zq8z，2026-12-02）：
// D1 = 旧代码只对 reason==='missing_refs' 短路，其余 confirmed:false 门禁短路
//      （missing_object_slot_section 等）漏进 4 秒阻塞确认窗 → waiting_user 卡照发 →
//      轮询见 draft×2 → 误判「用户取消」（8 次 propose 全部 4.05s 整点 rejected）。
// D2 = start 分派 `summary?.type ?? "image"` 兜底把 video 节点派发成
//      start-image-generation（agnes-image-2.1-flash 出 PNG 假视频，33 积分）。
// spec：docs/superpowers/specs/2026-12-02-propose-gate-hardening-design.md
describe("propose_generation 通用门禁短路 + start 分派 fail-closed（EP 会话双缺陷根治）", () => {
	/** 轮询式等待（registry 挂载），超时即抛错防用例假绿（与阻塞确认 describe 同形）。 */
	async function waitFor(cond: () => boolean, timeoutMs = 1000): Promise<void> {
		const start = Date.now();
		while (!cond()) {
			if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
			await new Promise((r) => setTimeout(r, 2));
		}
	}

	it("D1: confirmed:false reason=missing_object_slot_section → 通用短路返回，不进阻塞窗、零 get-node、registry 无 pending", async () => {
		const reg = new PendingToolRegistry();
		const outcomes: Array<[string, boolean]> = [];
		const bind: string[] = [];
		const client = fakeNestClient([], {
			proposeResult: {
				confirmed: false,
				reason: "missing_object_slot_section",
				message: "对象引用段为空，请至少写一行 对象名(refKey)=职责（不要写 (P1, image-xxx) 逗号清单）",
			},
		});
		const [propose] = createCanvasWriteTools(client, {
			registry: reg,
			pollMs: 5,
			onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
			onSidebarRefBind: (o) => bind.push(o),
		}).filter((t) => t.name === "propose_generation");

		const result = await run(propose, { node_id: "n1" });
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /missing_object_slot_section/);
		assert.match(text, /对象名\(refKey\)=职责/);
		const details = result.details as {
			ok?: boolean;
			confirmed?: boolean;
			_signal?: { status?: string; retryable?: boolean; errorCode?: string };
		};
		assert.equal(details.ok, false);
		assert.equal(details.confirmed, false);
		assert.deepEqual(details._signal, {
			status: "failed",
			retryable: false,
			errorCode: "missing_object_slot_section",
		});
		// 短路：只有 propose-generation 一次调用，无快照/轮询 get-node，registry 无 pending
		assert.equal(client.posts.length, 1);
		assert.equal(client.posts[0].path, "/agent/internal/propose-generation");
		assert.equal(client.stats.getNodeCalls, 0);
		assert.equal(reg.hasPending("s1"), false);
		// 结算归因：门禁短路也是一次 propose 结算；missing_refs 专属观测不得误触发
		assert.deepEqual(outcomes, [["missing_object_slot_section", false]]);
		assert.deepEqual(bind, []);
	});

	it("D1: 未知门禁 reason（invalid_prompt_preset）→ 原样透传 reason/message，errorCode 同名", async () => {
		const client = fakeNestClient([], {
			proposeResult: { confirmed: false, reason: "invalid_prompt_preset", message: "预设与时长不兼容" },
		});
		const outcomes: Array<[string, boolean]> = [];
		const [propose] = createCanvasWriteTools(client, {
			onProposeOutcome: (reason, confirmed) => outcomes.push([reason, confirmed]),
		}).filter((t) => t.name === "propose_generation");
		const result = await run(propose, { node_id: "n1" });
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /invalid_prompt_preset/);
		assert.match(text, /预设与时长不兼容/);
		const details = result.details as { _signal?: { errorCode?: string } };
		assert.equal(details._signal?.errorCode, "invalid_prompt_preset");
		assert.deepEqual(outcomes, [["invalid_prompt_preset", false]]);
	});

	it("D1: confirmed:false 无 reason → reason=gate_rejected 兜底（fail-closed 绝不进阻塞窗）", async () => {
		const client = fakeNestClient([], { proposeResult: { confirmed: false } });
		const [propose] = createCanvasWriteTools(client, {
			registry: new PendingToolRegistry(),
			pollMs: 5,
		}).filter((t) => t.name === "propose_generation");
		const result = await run(propose, { node_id: "n1" });
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /gate_rejected/);
		assert.equal(
			(result.details as { confirmed?: boolean }).confirmed,
			false,
		);
	});

	it("D2: 无 summary + get-node type=video → 兜底派发 start-video-generation（绝不误派 image）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], { nodeType: "video" });
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		await pending;
		assert.ok(
			client.posts.some((p) => p.path === "/agent/internal/start-video-generation"),
			"start-video-generation 未被调用",
		);
		assert.ok(
			!client.posts.some((p) => p.path === "/agent/internal/start-image-generation"),
			"video 节点被误派 start-image-generation（D2 事故形态）",
		);
	});

	it("D2: 无 summary 且节点 type 不可解析 → fail-closed started:false，零 start-* 调用", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"]); // 无 nodeType ⇒ get-node 也无 type
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = run(propose, { node_id: "n1" });
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending;
		const text = String((result.content as Array<{ text: string }>)[0].text);
		assert.match(text, /生成未启动/);
		assert.match(text, /不要声称正在出图/);
		const details = result.details as {
			ok?: boolean;
			confirmed?: boolean;
			started?: boolean;
			_signal?: { status?: string; retryable?: boolean; errorCode?: string };
		};
		assert.equal(details.ok, false);
		assert.equal(details.confirmed, true);
		assert.equal(details.started, false);
		assert.deepEqual(details._signal, {
			status: "failed",
			retryable: false,
			errorCode: "start_type_unresolved",
		});
		assert.ok(
			!client.posts.some((p) => p.path.startsWith("/agent/internal/start-")),
			"类型不可解析时仍调用了 start-*（fail-closed 失守）",
		);
	});
});

// ── RB-D9（PR-D Task 1）：侧栏参考图绑定观测批核心指标发射 ───────────────────
// 三个新回调只做 Map.set、不得抛；调用点不包 try/catch。本 describe 用注入回调断言
// 调用次数/取值，复用既有 makeClient / findTool / run 辅助与 NestToolError 形态。
describe("canvas-write: RB-D9 指标发射", () => {
	/** apply_sidebar_attachments 专用 stub：按 behavior 决定 POST 结果（200 / 400 / 500）。 */
	function applyClient(behavior: "ok" | "bad400" | "bad500") {
		return {
			post: async (path: string, _body: Record<string, unknown>) => {
				if (path === "/agent/internal/apply-sidebar-attachments") {
					if (behavior === "bad400") throw new NestToolError("nest apply zod 400", "http", 400);
					if (behavior === "bad500") throw new NestToolError("nest apply 500", "http", 500);
					return { ok: true };
				}
				return { ok: true };
			},
		} as never;
	}

	it("apply 成功（stub 200）→ onSidebarRefBind('ok') 调用一次", async () => {
		const bind: string[] = [];
		const tools = createCanvasWriteTools(applyClient("ok"), {
			onSidebarRefBind: (o) => bind.push(o),
		});
		await run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"] });
		assert.equal(bind.length, 1);
		assert.equal(bind[0], "ok");
	});

	it("apply 返回 400（NestToolError status 400）→ onSidebarRefBind('invalid_params') + onNestZodReject('apply-sidebar-attachments')", async () => {
		const bind: string[] = [];
		const reject: string[] = [];
		const tools = createCanvasWriteTools(applyClient("bad400"), {
			onSidebarRefBind: (o) => bind.push(o),
			onNestZodReject: (ep) => reject.push(ep),
		});
		// 失败仍向上 fail-visible（链路错误不静默吞），但指标已先行记录
		await assert.rejects(run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"] }));
		assert.equal(bind.length, 1);
		assert.equal(bind[0], "invalid_params");
		assert.equal(reject.length, 1);
		assert.equal(reject[0], "apply-sidebar-attachments");
	});

	it("apply 返回 500（NestToolError 5xx）→ onSidebarRefBind('upstream_error')", async () => {
		const bind: string[] = [];
		const tools = createCanvasWriteTools(applyClient("bad500"), {
			onSidebarRefBind: (o) => bind.push(o),
		});
		await assert.rejects(run(findTool(tools, "apply_sidebar_attachments"), { node_ids: ["n1"] }));
		assert.equal(bind.length, 1);
		assert.equal(bind[0], "upstream_error");
	});

	it("propose 短路（confirmed:false missing_refs）→ onSidebarRefBind('short_circuit') + onProposeMissingRefs()", async () => {
		const bind: string[] = [];
		let missingRefs = 0;
		const client = {
			post: async (path: string) => {
				if (path === "/agent/internal/propose-generation") {
					return { confirmed: false, reason: "missing_refs", message: "m" };
				}
				return { ok: true };
			},
		} as never;
		const [propose] = createCanvasWriteTools(client, {
			onSidebarRefBind: (o) => bind.push(o),
			onProposeMissingRefs: () => missingRefs++,
		}).filter((t) => t.name === "propose_generation");
		await run(propose, { node_id: "n1" });
		assert.equal(bind.length, 1);
		assert.equal(bind[0], "short_circuit");
		assert.equal(missingRefs, 1);
	});
});

describe("canvas-write: 写工具串行化（spec 2026-10-16 P1-A）", () => {
	it("upsert_media_node / set_node_generation_params / propose_generation 声明 executionMode=sequential", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		for (const name of ["upsert_media_node", "set_node_generation_params", "propose_generation"]) {
			const tool = findTool(tools, name);
			assert.equal(tool.executionMode, "sequential", `${name} 必须串行（同批写调用 create 先 finalize，P1b 捕获时序的前提）`);
		}
	});
});

describe("set_node_text format", () => {
	it("content+format:'html' ⇒ set-node-content body 带 format", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "set_node_text");
		await run(tool, { node_id: "n1", content: "<h1>hi</h1>", format: "html" });
		const body = calls.find((c) => c.path === "/agent/internal/set-node-content")?.body;
		assert.equal(body?.format, "html");
	});
	it("format 缺省 ⇒ body 无 format 键", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_text");
		await run(tool, { node_id: "n1", content: "纯文本" });
		const body = calls.find((c) => c.path === "/agent/internal/set-node-content")?.body;
		assert.equal("format" in (body ?? {}), false);
	});
	it("format 非法值 ⇒ 工具层抛错（信息列合法值），不发请求", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_text");
		await assert.rejects(
			() => run(tool, { node_id: "n1", content: "x", format: "jsx" }),
			/plain, markdown, html/,
		);
		assert.equal(calls.length, 0);
	});
	it("format 无 content ⇒ 抛错（format 仅与 content 同发）", async () => {
		const { client } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "set_node_text");
		await assert.rejects(
			() => run(tool, { node_id: "n1", prompt: "p", format: "html" }),
			/format requires content/,
		);
	});
});

describe("create_nodes_batch item format", () => {
	it("item.format:'html' ⇒ add-nodes-batch body items 带 format", async () => {
		const { client, calls } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "create_nodes_batch");
		await run(tool, { items: [{ key: "k1", type: "text", prompt: "落地页", format: "html" }] });
		const body = calls.find((c) => c.path === "/agent/internal/add-nodes-batch")?.body;
		assert.equal((body?.items as Array<Record<string, unknown>>)[0].format, "html");
	});
	it("item.format 非法值 ⇒ 抛错", async () => {
		const { client } = makeClient();
		const tool = findTool(createCanvasWriteTools(client), "create_nodes_batch");
		await assert.rejects(
			() => run(tool, { items: [{ key: "k1", type: "text", prompt: "p", format: "jsx" }] }),
			/plain, markdown, html/,
		);
	});
});

describe("set_node_text description 路由线索（规格 §10 skill 接线守卫）", () => {
	it("描述含 load_skill('html-craft') 强制线索", () => {
		const tool = findTool(createCanvasWriteTools((undefined as never) as never), "set_node_text");
		assert.match(tool.description, /load_skill\('html-craft'\)/);
	});
});

// ══════════════════════════════════════════════════════════════
// L2 内联校验（2026-11-06 用户定向）：create_nodes_batch 落地即读回布局跑确定性校验，
// 结果内联 validation 摘要——不靠模型主动调 validate_canvas_layout（A-6 实证靠不住）。
// R-V8：读回失败 fail-soft，不阻塞创建、不编造报告。
describe("create_nodes_batch 内联布局校验（L2，落地即报）", () => {
	function makeLayoutClient(layout: unknown, failReadback = false) {
		const calls: Recorded[] = [];
		const client = {
			post: async (path: string, body: Record<string, unknown>) => {
				calls.push({ path, body });
				if (path === "/agent/internal/get-canvas-layout") {
					if (failReadback) throw new Error("layout down");
					return layout;
				}
				return { echoed: body };
			},
		};
		return { client: client as never, calls };
	}

	function snapNode(id: string, x: number, y: number, w: number, h: number) {
		return { id, absolutePosition: { x, y }, size: { w, h } };
	}

	async function runCreate(client: never) {
		const tool = findTool(createCanvasWriteTools(client), "create_nodes_batch");
		const res = await run(tool, { items: [{ key: "k1", type: "text", prompt: "p" }] });
		return JSON.parse((res.content[0] as { type: "text"; text: string }).text) as Record<string, unknown>;
	}

	it("落地即读回布局 → data.validation 含确定性报告（OVERLAP 计入）", async () => {
		const { client, calls } = makeLayoutClient({
			nodes: [snapNode("a", 0, 0, 200, 100), snapNode("b", 80, 20, 200, 100)],
		});
		const out = await runCreate(client as never);
		const v = (out.data as Record<string, unknown>).validation as Record<string, unknown>;
		assert.ok(v, "validation must be attached");
		assert.equal(v.checked, 2);
		const violations = v.violations as Array<Record<string, unknown>>;
		assert.equal(violations.length, 1);
		assert.equal(violations[0]!.type, "OVERLAP");
		assert.equal(typeof v.summary, "string");
		// 创建请求在前，读回在后
		assert.equal(calls[0]!.path, "/agent/internal/add-nodes-batch");
		assert.equal(calls[1]!.path, "/agent/internal/get-canvas-layout");
	});

	it("读回失败 → fail-soft：创建结果原样返回，无 validation 字段（R-V8 不编造）", async () => {
		const { client } = makeLayoutClient(null, true);
		const out = await runCreate(client as never);
		assert.equal((out.data as Record<string, unknown>).validation, undefined);
		assert.equal(out.ok, true);
	});

	it("违规 > 10 → 截断到 10 并标 truncated", async () => {
		const nodes = Array.from({ length: 12 }, (_, i) => snapNode(`n${i}`, 0, 0, 100, 100));
		const { client } = makeLayoutClient({ nodes });
		const out = await runCreate(client as never);
		const v = (out.data as Record<string, unknown>).validation as Record<string, unknown>;
		assert.equal((v.violations as unknown[]).length, 10);
		assert.equal(v.truncated, true);
	});

	it("无重叠 → violations 空数组，无 truncated", async () => {
		const { client } = makeLayoutClient({
			nodes: [snapNode("a", 0, 0, 100, 100), snapNode("b", 500, 500, 100, 100)],
		});
		const out = await runCreate(client as never);
		const v = (out.data as Record<string, unknown>).validation as Record<string, unknown>;
		assert.deepEqual(v.violations, []);
		assert.equal(v.truncated, undefined);
	});
});

describe("canvas-write: set_video_prompt_preset", () => {
	it("schema exposes six preset dimensions", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "set_video_prompt_preset");
		const props = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
		for (const key of ["node_id", "style", "color", "composition", "rhythm", "camera", "time_segments", "continuous_take"]) {
			assert.ok(props[key], `schema missing ${key}`);
		}
	});

	it("posts label-direct preset body and returns write signal（根治 D1：label 单值，解析在 Nest 侧）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "set_video_prompt_preset"), {
			node_id: "v1",
			style: "港风复古风",
			color: "复古红绿色调",
			composition: "三分法构图",
			rhythm: "一镜到底",
			camera: { body: "Sony Venice", lens: "Cooke S4", focal: "35mm", aperture: "f/4" },
			time_segments: [{ start_sec: 0, end_sec: 5, action: "one arc" }],
			continuous_take: false,
		});
		assert.equal(calls[0].path, "/agent/internal/set-video-prompt-preset");
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			userId: "u1",
			nodeId: "v1",
			preset: {
				style: "港风复古风",
				color: "复古红绿色调",
				composition: "三分法构图",
				rhythm: "一镜到底",
				camera: { body: "Sony Venice", lens: "Cooke S4", focal: "35mm", aperture: "f/4" },
				time_segments: [{ start_sec: 0, end_sec: 5, action: "one arc" }],
				continuous_take: false,
			},
		});
	});

	it("schema：五维为单值字符串且 description 声明先 list 后 set、引用段 header（根治 D1/D6）", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "set_video_prompt_preset");
		const props = (tool.parameters as { properties: Record<string, { type: string }> }).properties;
		const style = props.style;
		assert.equal(style.type, "string");
		assert.match(String(tool.description), /list_video_prompt_presets/);
		assert.match(String(tool.description), /对象引用段/);
		assert.ok(!("id" in style));
	});
});

// ── A4a 交付计划透传（propose_generation → Nest propose-generation）──────
// 判据：模型侧 snake_case 的 delivery_plan 原样透传为 body 的 deliveryPlan；
// 缺省时**不得**出现该键（存量调用逐字节不变）。
describe("canvas-write: propose_generation 交付计划透传（A4a）", () => {
	it("带 delivery_plan ⇒ body 出现 deliveryPlan 且原样（不本地改写、不本地校验）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		const delivery_plan = {
			version: 1,
			kind: "simple",
			goal: "做一条 10 秒成片",
			clips: [{ role: "shot1", durationSec: 10, modelKey: "agnes-video-v2.0" }],
		};
		await run(findTool(tools, "propose_generation"), { node_id: "n1", delivery_plan });
		assert.deepEqual(calls[0].body, {
			sessionId: "s1",
			userId: "u1",
			nodeId: "n1",
			sidebarImageCount: 1,
			deliveryPlan: delivery_plan,
		});
	});

	it("未带 delivery_plan ⇒ body 不出现 deliveryPlan 键（存量逐字节不变）", async () => {
		const { client, calls } = makeClient();
		const tools = createCanvasWriteTools(client);
		await run(findTool(tools, "propose_generation"), { node_id: "n1" });
		assert.equal("deliveryPlan" in calls[0].body, false);
	});

	it("schema：delivery_plan 描述必须写清 audio 枚举、export 字段类型与 preflight 可省略", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "propose_generation");
		const props = (tool.parameters as { properties: Record<string, { description?: string }> }).properties;
		const desc = props.delivery_plan?.description ?? "";
		assert.match(desc, /audio\?: 'model' \| 'none' \| 'asset'/);
		assert.match(desc, /volume \(number\)/);
		assert.match(desc, /muted \(boolean\)/);
		assert.match(desc, /keepFullAudioTail \(boolean\)/);
		assert.match(desc, /preflight 可省略/);
		assert.match(desc, /budget 必填对象/);
		assert.match(desc, /最小合法骨架/);
	});

	it("schema：delivery_plan 描述必须写清 clips[].nodeId 是画布真实节点 id 且服务端不推导", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "propose_generation");
		const props = (tool.parameters as { properties: Record<string, { description?: string }> }).properties;
		const desc = props.delivery_plan?.description ?? "";
		assert.match(desc, /nodeId/);
		assert.match(desc, /画布/);
		assert.match(desc, /不推导|不新建/);
	});

	it("schema：delivery_plan 描述必须写清 clips[].beats 是字符串数组（模型写对象数组会被整链 needs_repair）", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "propose_generation");
		const props = (tool.parameters as { properties: Record<string, { description?: string }> }).properties;
		const desc = props.delivery_plan?.description ?? "";
		// ① 描述里必须显式声明 beats 的元素类型——此前只写 "beats?"，模型看不到类型，
		//    会写成 [{start,end,...}] 对象数组 ⇒ 服务端 validateDeliveryPlan 判 bad_beats ⇒ 整链 needs_repair。
		assert.match(desc, /beats\?\(beat 分段文本数组 string\[\]/);
		assert.match(desc, /每项必须是一个字符串/);
		// ② 最小骨架里的 beats 必须逐项是字符串（照抄即可被校验器接受）。
		const skeletonMatch = desc.match(/最小合法骨架（照抄再改值）：(\{.*\})。/s);
		assert.ok(skeletonMatch, "描述里应能提取最小合法骨架 JSON");
		const skeleton = JSON.parse(skeletonMatch![1]);
		for (const clip of skeleton.clips) {
			if (clip.beats === undefined) continue;
			assert.ok(Array.isArray(clip.beats), `骨架 clip.beats 必须是数组，实际=${JSON.stringify(clip.beats)}`);
			assert.ok(
				clip.beats.every((b: unknown) => typeof b === "string"),
				`骨架 clip.beats 每项必须是字符串，实际=${JSON.stringify(clip.beats)}`,
			);
		}
	});

	it("schema：delivery_plan 最小骨架的每个 clip 都带 nodeId（照抄即可被执行器消费）", () => {
		const { client } = makeClient();
		const tools = createCanvasWriteTools(client);
		const tool = findTool(tools, "propose_generation");
		const props = (tool.parameters as { properties: Record<string, { description?: string }> }).properties;
		const desc = props.delivery_plan?.description ?? "";
		const skeletonMatch = desc.match(/最小合法骨架（照抄再改值）：(\{.*\})。/s);
		assert.ok(skeletonMatch, "描述里应能提取最小合法骨架 JSON");
		const skeleton = JSON.parse(skeletonMatch![1]);
		assert.ok(Array.isArray(skeleton.clips) && skeleton.clips.length > 0, "骨架应含至少一条 clip");
		for (const clip of skeleton.clips) {
			assert.ok(
				typeof clip.nodeId === "string" && clip.nodeId.length > 0,
				`骨架里每个 clip 都要带非空 nodeId，实际=${JSON.stringify(clip)}`,
			);
		}
	});
});

// ── 提议时刻动作前置下发（执行收据渲染修复）────────────────────────────
// 规格：docs/superpowers/specs/2026-12-12-delivery-receipt-render-truth-probe-design.md §4 方案 A
//
// 缺陷（2026-12-12 真机坐实）：Nest 直写 DB 的 deliveryPlan **不经 runtime 事件流**
//   ⇒ 前端只认 agent 事件流的 canvas-actions ⇒ store 永不含 deliveryPlan
//   ⇒ 提议卡上的「执行收据」按 fail-closed **正确地**不渲染
//   ⇒ 用户在确认前看不到条数/时长/分镜表（one-confirm-video-chain FR-2 落空）。
//   差异定位：阻塞分支（生产默认 ASK_USER_BLOCKING=true）在返回时把 base.actions
//   替换成 liveActions（canvas-write.ts 的 details.actions 覆盖）⇒ 提议时刻动作从未下发；
//   非阻塞分支不丢 ⇒ 收据「刷新页面后可见、正常路径不可见」。
//
// 修法（零新增通道）：进阻塞等待**之前**经既有 B-6 onUpdate 通道下发一次 base.actions
//   ⇒ tool_execution_update ⇒ Nest extractCanvasActions 的 update 分支读 partialResult.details.actions
//   ⇒ 派生 canvas_action ⇒ 前端 @canvas-actions ⇒ mergeNodeData 键级 merge（幂等）。
//   时机要点：此刻节点尚未被用户确认，pending_confirm 是**真实状态**而非陈旧回灌
//   ⇒ 不违反「提议时刻动作绝不透传」的胶囊残留禁令（该禁令针对的是对终态节点的回灌）。
describe("propose_generation 提议时刻动作前置下发（执行收据渲染修复 §4-A）", () => {
	/** Nest propose-generation 返回的提议时刻动作（含 deliveryPlan）。 */
	const PROPOSE_ACTION = {
		type: "update_node",
		payload: {
			id: "n1",
			data: {
				status: "pending_confirm",
				proposalEpoch: 1,
				deliveryPlan: {
					version: 1,
					kind: "simple",
					confirmKind: "execution",
					clips: [{ nodeId: "n1", beats: ["镜头一"] }],
				},
			},
		},
	};

	/** 轮询式等待（registry 挂载），超时即抛错防用例假绿。 */
	async function waitFor(cond: () => boolean, timeoutMs = 1000): Promise<void> {
		const start = Date.now();
		while (!cond()) {
			if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
			await new Promise((r) => setTimeout(r, 2));
		}
	}

	it("阻塞分支在**进入等待之前**已下发一次含 deliveryPlan 的 update_node 动作（前端据此渲染执行收据）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			proposeResult: { ok: true, actions: [PROPOSE_ACTION] },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const updates: Array<{ details?: { actions?: unknown[] } }> = [];
		// 每次下发瞬间的「是否已挂 pending」——用来锁「前置」而非「等待中/等待后」。
		const pendingAtEmit: boolean[] = [];
		const pending = propose.execute(
			"tc1",
			{ node_id: "n1" } as never,
			(partial: unknown) => {
				updates.push(partial as { details?: { actions?: unknown[] } });
				pendingAtEmit.push(reg.hasPending("s1"));
			},
			CTX,
			{} as never,
			undefined as never,
		);
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		await pending;

		// ① 必须发过一次带 actions 的快照，且内容就是提议时刻那一条（含 deliveryPlan）。
		assert.ok(updates.length > 0, "阻塞分支未下发任何 onUpdate 快照");
		assert.deepEqual(updates[0].details?.actions, [PROPOSE_ACTION]);
		// ② 时机：下发瞬间**尚未**挂 pending ⇒ 一定发生在 waitForUser 之前。
		assert.equal(pendingAtEmit[0], false, "提议动作快照必须在 waitForUser 之前下发");
		// ③ 后续 live 快照（generating）不得夹带提议时刻的 pending_confirm/deliveryPlan
		//    （那是胶囊残留禁令的语义边界：live 通道只带 start 时刻的新鲜快照）。
		for (const u of updates.slice(1)) {
			for (const a of (u.details?.actions ?? []) as Array<{ payload?: { data?: Record<string, unknown> } }>) {
				assert.notEqual(a.payload?.data?.status, "pending_confirm", "live 快照不得重放 pending_confirm");
				assert.equal(a.payload?.data?.deliveryPlan, undefined, "live 快照不得夹带 deliveryPlan");
			}
		}
	});

	it("非阻塞路径（B-5 off）行为逐字节不变：不额外下发 onUpdate 快照，actions 仍走工具结果 details.actions", async () => {
		const prev = process.env.ASK_USER_BLOCKING;
		process.env.ASK_USER_BLOCKING = "off";
		try {
			const reg = new PendingToolRegistry();
			const client = fakeNestClient(["pending_confirm"], {
				nodeType: "image",
				proposeResult: { ok: true, actions: [PROPOSE_ACTION] },
			});
			const [propose] = createCanvasWriteTools(client, { registry: reg }).filter(
				(t) => t.name === "propose_generation",
			);
			const updates: unknown[] = [];
			const result = await propose.execute(
				"tc1",
				{ node_id: "n1" } as never,
				(partial: unknown) => updates.push(partial),
				CTX,
				{} as never,
				undefined as never,
			);
			assert.equal(updates.length, 0, "非阻塞路径不得额外下发快照");
			assert.deepEqual((result.details as { actions?: unknown[] }).actions, [PROPOSE_ACTION]);
		} finally {
			if (prev === undefined) delete process.env.ASK_USER_BLOCKING;
			else process.env.ASK_USER_BLOCKING = prev;
		}
	});

	it("门禁短路（confirmed=false）不下发提议动作快照（没有真实提议，无可下发之物）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			proposeResult: { ok: false, confirmed: false, reason: "missing_refs", actions: [PROPOSE_ACTION] },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const updates: unknown[] = [];
		const result = await propose.execute(
			"tc1",
			{ node_id: "n1" } as never,
			(partial: unknown) => updates.push(partial),
			CTX,
			{} as never,
			undefined as never,
		);
		assert.equal(updates.length, 0, "门禁短路不得下发提议动作快照");
		assert.equal((result.details as { confirmed?: boolean }).confirmed, false);
	});

	it("onUpdate 抛错不得炸掉工具主链路（进度上报纪律，同 start 快照先例）", async () => {
		const reg = new PendingToolRegistry();
		const client = fakeNestClient(["pending_confirm"], {
			nodeType: "image",
			proposeResult: { ok: true, actions: [PROPOSE_ACTION] },
		});
		const [propose] = createCanvasWriteTools(client, { registry: reg, pollMs: 5 }).filter(
			(t) => t.name === "propose_generation",
		);
		const pending = propose.execute(
			"tc1",
			{ node_id: "n1" } as never,
			() => {
				throw new Error("update sink boom");
			},
			CTX,
			{} as never,
			undefined as never,
		);
		await waitFor(() => reg.hasPending("s1"));
		reg.answer("s1", "tc1", {});
		const result = await pending; // 不得 reject
		assert.equal((result.details as { confirmed?: boolean }).confirmed, true);
	});
});
