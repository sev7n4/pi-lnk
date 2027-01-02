/**
 * 缺陷2 Part A · runtime 侧判据（spec 2027-01-02-d2-media-params-and-incomplete-media AC-5）。
 *
 * E2E R4 实证：agent 想表达「竖版 9:16」但工具 schema 无画幅参数 ⇒ 参数在工具边界蒸发
 * ⇒ 服务端按账号 prefs 默认落库（静默覆盖用户显式要求）。
 * 本文件断言**真实工具 execute** 的行为：image_aspect / video_aspect 进 schema、透传到
 * server body（camelCase），白名单/错投的 fail-closed 在 server 侧（400 回喂自愈）。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCanvasWriteTools } from "./canvas-write.js";
import type { NestClient } from "./nest-client.js";
import type { LnkpiToolContext } from "./types.js";

type Recorded = { path: string; body: Record<string, unknown> };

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

describe("upsert_media_node 画幅参数透传（缺陷2 Part A）", () => {
	it("AC-5a：schema 声明 image_aspect / video_aspect（参数面在工具边界存在，不再蒸发）", () => {
		const tools = createCanvasWriteTools({} as never);
		const tool = findTool(tools, "upsert_media_node");
		const props = (tool.parameters as { properties?: Record<string, unknown> }).properties ?? {};
		assert.ok(props.image_aspect, "schema 必须声明 image_aspect");
		assert.ok(props.video_aspect, "schema 必须须声明 video_aspect");
		const iaDesc = (props.image_aspect as { description?: string }).description ?? "";
		const vaDesc = (props.video_aspect as { description?: string }).description ?? "";
		assert.match(iaDesc, /9:16/, "image_aspect 描述必须带合法值集");
		assert.match(vaDesc, /9:16/, "video_aspect 描述必须带合法值集");
		assert.match(iaDesc, /IMAGE/i, "image_aspect 描述必须声明仅 image 节点");
		assert.match(vaDesc, /VIDEO/i, "video_aspect 描述必须声明仅 video 节点");
	});

	it("AC-5b：execute 透传 image_aspect ⇒ server body.imageAspect（camelCase）", async () => {
		const { client, calls } = makeClient({
			nodeId: "n1",
			actions: [],
			writeVerified: { match: true, intended: {}, readBack: {} },
		});
		const tool = findTool(createCanvasWriteTools(client), "upsert_media_node");
		await run(tool, { target_type: "image", prompt: "海报", image_aspect: "9:16" });
		assert.equal(calls.length, 1);
		assert.equal(calls[0].path, "/agent/internal/upsert-media-node");
		assert.equal(calls[0].body.imageAspect, "9:16");
	});

	it("AC-5c：execute 透传 video_aspect ⇒ server body.videoAspect；不传 ⇒ 不写键（键不出现纪律）", async () => {
		const { client, calls } = makeClient({
			nodeId: "n1",
			actions: [],
			writeVerified: { match: true, intended: {}, readBack: {} },
		});
		const tool = findTool(createCanvasWriteTools(client), "upsert_media_node");
		await run(tool, { target_type: "video", prompt: "预告片", video_aspect: "16:9" });
		assert.equal(calls[0].body.videoAspect, "16:9");
		assert.equal("imageAspect" in calls[0].body, false);

		await run(tool, { target_type: "image", prompt: "海报" });
		assert.equal("videoAspect" in calls[1].body, false);
		assert.equal("imageAspect" in calls[1].body, false);
	});
});
