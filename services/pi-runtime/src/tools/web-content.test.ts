/** fetch_web_content / web_trending 工具契约测试（规格 2027-01-01 §3 / §10.1）。 */
import { afterEach, describe, it } from "node:test";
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

	it("web_trending：无 query 走 /agent/internal/web-trending，window/platform/limit 条件发且不调 Tavily", async () => {
		const { client, calls } = makeClient({ window: "today", items: [], sourcesUsed: [], degraded: [] });
		const fetchImpl = (async () => {
			throw new Error("Tavily must not be called without query");
		}) as typeof fetch;
		const tools = buildWebContentTools(client, { fetchImpl });
		await run(findTool(tools, "web_trending"), { window: "today", platform: "bilibili", limit: 5 });
		assert.equal(calls[0]!.path, "/agent/internal/web-trending");
		assert.deepEqual(calls[0]!.body, { userId: "u1", window: "today", platform: "bilibili", limit: 5 });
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
		assert.ok(text.includes("resultKind='topic'") && text.includes("不能把该 URL 直接交给 fetch_web_content"), "缺：话题入口不是可下载媒体");
		assert.ok(text.includes("第 1 页 20 条"), "缺：站内搜索第 1 页 20 条边界");
		assert.ok(tool.description?.includes("Douyin/Weibo") && tool.description.includes("Bilibili search p1"), "缺：多源热榜与站内搜索描述");
		assert.equal(tool.tier, "read");
	});
});

describe("web-content tools: web_trending 查询走 runtime Tavily（方案 B 单一凭据面）", () => {
	const prevKey = process.env.TAVILY_API_KEY;

	function mockTavily(body: unknown) {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			return {
				ok: true,
				status: 200,
				text: async () => JSON.stringify(body),
				json: async () => body,
			} as unknown as Response;
		}) as typeof fetch;
		return { fetchImpl, calls };
	}

	afterEach(() => {
		if (prevKey === undefined) delete process.env.TAVILY_API_KEY;
		else process.env.TAVILY_API_KEY = prevKey;
	});

	it("有 query ⇒ runtime 调 Tavily（time_range=day）并把 results 放入 searchResults；body 不含 api_key", async () => {
		process.env.TAVILY_API_KEY = "runtime-secret";
		const results = [
			{ title: "热点 A", url: "https://site.example/a", published_date: "2027-01-01T10:00:00Z" },
		];
		const { fetchImpl, calls } = mockTavily({ results });
		const { client, calls: apiCalls } = makeClient({ window: "today", items: [], sourcesUsed: ["tavily.search"], degraded: [] });
		const tools = buildWebContentTools(client, { fetchImpl });
		await run(findTool(tools, "web_trending"), { query: "AI 视频", window: "today", limit: 5 });

		assert.equal(calls.length, 1, "runtime 应直接调 Tavily");
		const tavilyBody = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
		assert.equal(tavilyBody.api_key, "runtime-secret");
		assert.equal(tavilyBody.time_range, "day");
		assert.equal(tavilyBody.max_results, 10);

		assert.equal(apiCalls[0]!.path, "/agent/internal/web-trending");
		assert.equal(apiCalls[0]!.body.searchResults, results);
		assert.equal(apiCalls[0]!.body.searchError, undefined);
		assert.ok(!JSON.stringify(apiCalls[0]!.body).includes("runtime-secret"), "api body 绝不含凭据");
	});

	it("week 窗口 ⇒ time_range=week；Tavily 失败 ⇒ 带 searchError 且仍调 api（不抛裸异常）", async () => {
		process.env.TAVILY_API_KEY = "runtime-secret";
		const fetchImpl = (async () => ({
			ok: false,
			status: 432,
			text: async () => '{"detail":{"error":"usage limit"}}',
		})) as unknown as typeof fetch;
		const { client, calls } = makeClient({ window: "week", items: [], sourcesUsed: [], degraded: ["tavily: ..."] });
		const tools = buildWebContentTools(client, { fetchImpl });
		await run(findTool(tools, "web_trending"), { query: "短剧", window: "week" });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.body.searchResults, undefined);
		assert.ok(String(calls[0]!.body.searchError).includes("tavily: tavily http 432"));
		assert.ok(String(calls[0]!.body.searchError).includes("usage limit"));
		assert.ok(!JSON.stringify(calls[0]!.body).includes("runtime-secret"));
	});

	it("runtime 无凭据 ⇒ searchError 明确，api 侧照实 degraded 而非静默空榜", async () => {
		delete process.env.TAVILY_API_KEY;
		const { client, calls } = makeClient({ window: "week", items: [], sourcesUsed: [], degraded: [] });
		const tools = buildWebContentTools(client);
		await run(findTool(tools, "web_trending"), { query: "AI 视频" });
		assert.equal(calls[0]!.body.searchError, "tavily: TAVILY_API_KEY missing");
		assert.equal(calls[0]!.body.searchResults, undefined);
	});
});

describe("web-content tools: 超时覆盖（规格 §8.7）", () => {
	it("fetch-web-content 300s、web-trending 20s", async () => {
		const { TOOL_TIMEOUT_OVERRIDES } = await import("./config.js");
		assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/fetch-web-content"], 300_000);
		assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/web-trending"], 20_000);
	});
});
