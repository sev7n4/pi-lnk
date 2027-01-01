/** Tavily 单一真相检索函数契约（方案 B：runtime 持有凭据，web_search / web_trending 共用）。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { searchTavily } from "./tavily.js";

function mockFetch(response: { status?: number; body?: string } | { throwError: string }) {
	const calls: Array<{ url: string; init?: RequestInit }> = [];
	const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		if ("throwError" in response) throw new Error(response.throwError);
		const status = response.status ?? 200;
		return {
			ok: status >= 200 && status < 300,
			status,
			text: async () => response.body ?? "",
			json: async () => JSON.parse(response.body ?? "{}"),
		} as unknown as Response;
	}) as typeof fetch;
	return { impl, calls };
}

const RESULTS = [
	{ title: "A", url: "https://site.example/a", content: "first", published_date: "2027-01-01T00:00:00Z" },
	{ title: "B", url: "https://site.example/b" },
];

describe("searchTavily", () => {
	it("web_search 兼容形态：不传 timeRange ⇒ body 无 time_range / topic，返回原样 results", async () => {
		const { impl, calls } = mockFetch({ body: JSON.stringify({ results: RESULTS }) });
		const out = await searchTavily({ query: "设计", maxResults: 5, fetchImpl: impl, apiKey: "k1" });
		assert.equal(out.error, undefined);
		assert.deepEqual(out.results, RESULTS);
		assert.equal(calls[0]!.url, "https://api.tavily.com/search");
		const body = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
		assert.deepEqual(body, {
			api_key: "k1",
			query: "设计",
			max_results: 5,
			search_depth: "basic",
			include_raw_content: false,
		});
	});

	it("web_trending 形态：timeRange=day|week ⇒ time_range + topic=general 接线供应方原生窗口", async () => {
		for (const [timeRange, expected] of [["day", "day"], ["week", "week"]] as const) {
			const { impl, calls } = mockFetch({ body: JSON.stringify({ results: RESULTS }) });
			await searchTavily({ query: "AI 视频", maxResults: 20, timeRange, fetchImpl: impl, apiKey: "k1" });
			const body = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
			assert.equal(body.time_range, expected, `time_range for ${timeRange}`);
			assert.equal(body.topic, "general");
			assert.equal(body.max_results, 20);
		}
	});

	it("432 用量超限：透传响应体 detail（不丢语义）", async () => {
		const detail = JSON.stringify({ detail: { error: "exceeds your plan's set usage limit" } });
		const { impl } = mockFetch({ status: 432, body: detail });
		const out = await searchTavily({ query: "x", fetchImpl: impl, apiKey: "k1" });
		assert.deepEqual(out.results, []);
		assert.ok(out.error?.includes("tavily http 432"));
		assert.ok(out.error?.includes("usage limit"));
	});

	it("凭据缺失或 REPLACE_ME：不发起外呼，返回明确错误", async () => {
		const { impl, calls } = mockFetch({ body: "{}" });
		const a = await searchTavily({ query: "x", fetchImpl: impl, apiKey: "" });
		const b = await searchTavily({ query: "x", fetchImpl: impl, apiKey: "REPLACE_ME" });
		assert.equal(a.error, "TAVILY_API_KEY missing");
		assert.equal(b.error, "TAVILY_API_KEY missing");
		assert.equal(calls.length, 0);
	});

	it("网络异常文案若回显 apiKey 则脱敏（绝不随 searchError 泄露）", async () => {
		const { impl } = mockFetch({ throwError: "request failed with secret-k1" });
		const out = await searchTavily({ query: "x", fetchImpl: impl, apiKey: "secret-k1" });
		assert.ok(out.error?.includes("[redacted]"));
		assert.ok(!out.error?.includes("secret-k1"));
	});
});
