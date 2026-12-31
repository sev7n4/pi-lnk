/** fetch_web_content / web_trending 工具契约测试（规格 2027-01-01 §3 / §10.1）。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildWebContentTools } from "./web-content.js";
import type { LnkpiToolContext } from "./types.js";

type Recorded = { path: string; body: Record<string, unknown> };

function makeClient(response: unknown = { probe: false, assetId: "a1", url: "https://cdn/x" }) {
	const calls: Recorded[] = [];
	const client = {
		post: async (path: string, body: Record<string, unknown>) => {
			calls.push({ path, body });
			return response;
		},
	};
	return { client: client as never, calls };
}

const CTX: LnkpiToolContext = { sessionId: "s1", userId: "u1" };

function findTool(tools: ReturnType<typeof buildWebContentTools>, name: string) {
	const tool = tools.find((t) => t.name === name);
	assert.ok(tool, `tool ${name} not registered`);
	return tool;
}

async function run(tool: ReturnType<typeof buildWebContentTools>[number], params: unknown, ctx: LnkpiToolContext = CTX) {
	return tool.execute("tc1", params as never, () => {}, ctx, {} as never, undefined as never);
}

function textOf(result: unknown): string {
	const r = result as { content: Array<{ text: string }> };
	return r.content[0]!.text;
}

describe("web-content tools: body 形态", () => {
	it("fetch_web_content：snake_case → camelCase（dry_run→dryRun, add_to_canvas→addToCanvas），缺省字段不发", async () => {
		const { client, calls } = makeClient();
		const tools = buildWebContentTools(client);
		await run(findTool(tools, "fetch_web_content"), {
			url: "https://www.bilibili.com/video/BV1rv2rzpEYd",
			kind: "video",
			quality: "<=720p",
			dry_run: true,
			chapters: 2,
			episode: 1,
			add_to_canvas: false,
			title: "t",
		});
		assert.equal(calls[0]!.path, "/agent/internal/fetch-web-content");
		assert.deepEqual(calls[0]!.body, {
			sessionId: "s1",
			userId: "u1",
			url: "https://www.bilibili.com/video/BV1rv2rzpEYd",
			kind: "video",
			quality: "<=720p",
			dryRun: true,
			chapters: 2,
			episode: 1,
			addToCanvas: false,
			title: "t",
		});

		await run(findTool(tools, "fetch_web_content"), { url: "https://example.com/a" });
		assert.deepEqual(calls[1]!.body, {
			sessionId: "s1",
			userId: "u1",
			url: "https://example.com/a",
		});
	});

	it("web_trending：走 /agent/internal/web-trending，query/window/platform/limit 条件发", async () => {
		const { client, calls } = makeClient({ window: "today", items: [], sourcesUsed: [], degraded: [] });
		const tools = buildWebContentTools(client);
		await run(findTool(tools, "web_trending"), { query: "短剧", window: "today", platform: "bilibili", limit: 5 });
		assert.equal(calls[0]!.path, "/agent/internal/web-trending");
		assert.deepEqual(calls[0]!.body, { userId: "u1", query: "短剧", window: "today", platform: "bilibili", limit: 5 });
		await run(findTool(tools, "web_trending"), {});
		assert.deepEqual(calls[1]!.body, { userId: "u1" });
	});

	it("缺 userId 时两个工具都明确报错", async () => {
		const { client } = makeClient();
		const tools = buildWebContentTools(client);
		await assert.rejects(
			() => run(findTool(tools, "fetch_web_content"), { url: "https://example.com/a" }, { sessionId: "s1" }),
			/requires userId/,
		);
		await assert.rejects(
			() => run(findTool(tools, "web_trending"), {}, { sessionId: "s1" }),
			/requires userId/,
		);
	});
});

describe("web-content tools: 结果形态", () => {
	it("错误码 payload 返回 ok:false + errorCode（不抛裸异常，模型可据 hint 自愈）", async () => {
		const { client } = makeClient({ errorCode: "paid_chapter", message: "锁章", hint: "只抓免费章" });
		const tools = buildWebContentTools(client);
		const res = await run(findTool(tools, "fetch_web_content"), { url: "https://fanqienovel.com/reader/1" });
		const parsed = JSON.parse(textOf(res)) as Record<string, unknown>;
		assert.equal(parsed.ok, false);
		assert.equal(parsed.errorCode, "paid_chapter");
		assert.equal(parsed.hint, "只抓免费章");
		const details = (res as { details?: { actions?: unknown[] } }).details;
		assert.deepEqual(details?.actions ?? [], []);
	});

	it("成功快照返回 ok:true + data（data 即前端产物卡来源）", async () => {
		const snapshot = { probe: false, assetId: "a1", kind: "video", url: "https://cdn/x.mp4" };
		const { client } = makeClient(snapshot);
		const tools = buildWebContentTools(client);
		const res = await run(findTool(tools, "fetch_web_content"), { url: "https://www.bilibili.com/video/BV1rv2rzpEYd" });
		const parsed = JSON.parse(textOf(res)) as { ok: boolean; data: unknown };
		assert.equal(parsed.ok, true);
		assert.deepEqual(parsed.data, snapshot);
	});

	it("dry_run 的 probe:true 快照也走 ok:true（由前端按 probe 判定不建卡）", async () => {
		const { client } = makeClient({ probe: true, kind: "video", title: "t", platform: "bilibili" });
		const tools = buildWebContentTools(client);
		const res = await run(findTool(tools, "fetch_web_content"), {
			url: "https://www.bilibili.com/video/BV1rv2rzpEYd",
			dry_run: true,
		});
		const parsed = JSON.parse(textOf(res)) as { ok: boolean; data: { probe: boolean } };
		assert.equal(parsed.ok, true);
		assert.equal(parsed.data.probe, true);
	});
});

describe("web-content tools: promptGuidelines 文本契约（ask_user 裁决 / 热度诚实口径）", () => {
	it("fetch_web_content 引导含「超时默认不加入画布」「同回合只用一次」「先 dry_run」与付费/锁章告知", () => {
		const tools = buildWebContentTools(makeClient().client);
		const tool = findTool(tools, "fetch_web_content");
		const text = [tool.description ?? "", ...(tool.promptGuidelines ?? [])].join("\n");
		assert.ok(text.includes("超时默认不加入画布"), "缺：超时默认不加入画布");
		assert.ok(text.includes("同回合只用一次"), "缺：同回合只用一次");
		assert.ok(text.includes("dry_run"), "缺：先 dry_run 指引");
		assert.ok(text.includes("paid_chapter") && text.includes("needs_login"), "缺：付费/需登录照实告知");
		assert.equal(tool.tier, "write_light");
	});

	it("web_trending 引导含不凭印象列链接 / publishedAtUnknown 不得声称符合时间窗", () => {
		const tools = buildWebContentTools(makeClient().client);
		const tool = findTool(tools, "web_trending");
		const text = [tool.description ?? "", ...(tool.promptGuidelines ?? [])].join("\n");
		assert.ok(text.includes("不要凭印象列链接"), "缺：不要凭印象列链接");
		assert.ok(text.includes("publishedAtUnknown"), "缺：publishedAtUnknown 说明");
		assert.ok(/不得声称.*时间窗/.test(text), "缺：publishedAtUnknown 不得声称符合时间窗");
		assert.equal(tool.tier, "read");
	});
});

describe("web-content tools: 超时覆盖（规格 §8.7）", () => {
	it("fetch-web-content 300s、web-trending 20s", async () => {
		const { TOOL_TIMEOUT_OVERRIDES } = await import("./config.js");
		assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/fetch-web-content"], 300_000);
		assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/web-trending"], 20_000);
	});
});
