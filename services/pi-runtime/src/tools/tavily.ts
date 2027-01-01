/**
 * Tavily 检索单一真相（方案 B：凭据只在 runtime 侧 Helm Secret，web_search 与 web_trending 共用）。
 *
 * - `web_search` 直接消费 results 拼文本块；
 * - `web_trending` 把 results 作为 `searchResults` 传给 api 做确定性聚合排序，绝不在 HTTP body 里传 api_key。
 * - 沿用 web_search 既有语义：15s 超时、HTTP 432 透传 body detail（避免模型盲重试）、不抛裸异常。
 */
export interface TavilyResult {
	title?: string;
	url?: string;
	content?: string;
	published_date?: string;
}

export interface TavilySearchOptions {
	query: string;
	maxResults?: number;
	/** Tavily 原生时间窗；web_search 不传（保持既有请求体逐字不变）。 */
	timeRange?: "day" | "week";
	fetchImpl?: typeof fetch;
	/** 测试注入；生产读 process.env.TAVILY_API_KEY。 */
	apiKey?: string;
	endpoint?: string;
}

export interface TavilySearchOutcome {
	results: TavilyResult[];
	/** 失败文案（不含 api_key）；无错误时不出现。 */
	error?: string;
}

export const TAVILY_SEARCH_TIMEOUT_MS = 15_000;
export const TAVILY_DEFAULT_ENDPOINT = "https://api.tavily.com/search";

export async function searchTavily(opts: TavilySearchOptions): Promise<TavilySearchOutcome> {
	const apiKey = opts.apiKey ?? process.env.TAVILY_API_KEY;
	if (!apiKey || apiKey === "REPLACE_ME") return { results: [], error: "TAVILY_API_KEY missing" };
	const fetchImpl = opts.fetchImpl ?? fetch;
	const body: Record<string, unknown> = {
		api_key: apiKey,
		query: opts.query,
		max_results: opts.maxResults ?? 5,
		search_depth: "basic",
		include_raw_content: false,
	};
	if (opts.timeRange) {
		body.time_range = opts.timeRange;
		body.topic = "general";
	}
	try {
		const res = await fetchImpl(opts.endpoint ?? TAVILY_DEFAULT_ENDPOINT, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(TAVILY_SEARCH_TIMEOUT_MS),
		});
		if (!res.ok) {
			// E2E 2026-11-17 生产实证：432（套餐用量超限）时丢弃 body 导致模型只看到
			// 「tavily http 432」+ invalid_params 标注，盲改参数重试 12 次。透传
			// 响应体 detail（tavily 错误语义自解释），模型一次即可判定不可重试。
			let detail = "";
			try {
				detail = (await res.text()).trim().slice(0, 300);
			} catch {
				// body 读取失败不掩盖原始状态码
			}
			return { results: [], error: "tavily http " + res.status + (detail ? " " + detail : "") };
		}
		const payload = (await res.json()) as { results?: TavilyResult[] };
		return { results: Array.isArray(payload.results) ? payload.results : [] };
	} catch (err) {
		const raw = err instanceof Error ? err.message : String(err);
		return { results: [], error: redactKey(raw, apiKey) };
	}
}

function redactKey(text: string, apiKey: string): string {
	return apiKey && text.includes(apiKey) ? text.split(apiKey).join("[redacted]") : text;
}
