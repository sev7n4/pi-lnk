/**
 * 网页内容抓取 / 热度发现工具（规格 docs/superpowers/specs/2027-01-01-web-content-fetch-trending-design.md §3）。
 *
 * - `fetch_web_content`（tier: write_light）：链接/分享文本 → 平台托管产物（视频/图片/音频/文本 Markdown），
 *   可选 `add_to_canvas` 建画布节点；`dry_run` 只探测不下载（返回 probe:true，不含 assetId/url ⇒ 前端不建产物卡）；
 * - `web_trending`（tier: read）：最近/当天/本周高流量候选（只用平台原值与平台榜单原序，不编造热度）。
 *
 * 用法指引写进工具自身 description / promptGuidelines（不新增 prompt 规则文件，避免 prompt-registry 6 处同步）。
 * ⚠️ 两个工具必须常驻（tiering.ts ALWAYS_ON_TOOL_NAMES）：promptGuidelines 会被渲染进每轮 prompt，
 *    若工具在延迟集会形成「看得见名字、拿不到 schema」⇒ verify-tool-tiering 会红。
 */
import { Type } from "typebox";
import type { LnkpiTool, LnkpiToolContext } from "./types.js";
import type { NestClient } from "./nest-client.js";
import { extractActions, resultWithActions } from "./result-with-actions.js";
import { searchTavily } from "./tavily.js";

function setIfPresent(body: Record<string, unknown>, key: string, value: unknown): void {
	if (value !== undefined && value !== null && value !== "") body[key] = value;
}

function hasErrorCode(data: unknown): data is { errorCode: string; message?: string; hint?: string } {
	return !!data && typeof data === "object" && typeof (data as { errorCode?: unknown }).errorCode === "string";
}

function webContentResult(data: unknown): ReturnType<typeof resultWithActions> {
	if (hasErrorCode(data)) {
		return {
			content: [{ type: "text", text: JSON.stringify({ ok: false, ...data }) }],
			details: { actions: extractActions(data) },
		};
	}
	return resultWithActions(data);
}

export function buildWebContentTools(
	client: NestClient,
	deps: { fetchImpl?: typeof fetch; tavilyEndpoint?: string } = {},
): LnkpiTool[] {
	return [
		{
			tier: "write_light",
			name: "fetch_web_content",
			label: "抓取网页内容",
			description:
				"Fetch a public URL (Bilibili video, direct image/video/audio link, Fanqie book page, readable web chapter) into a platform-hosted artifact; accepts share text (first URL extracted, short links expanded). " +
				"dry_run=true probes metadata without downloading; add_to_canvas=true also creates a canvas node (text becomes a summary node). " +
				"Public free content only — paid/locked/DRM/login returns errorCode + hint; report it, do not loop-retry.",
			promptGuidelines: [
				"用户给出视频/图片/音频链接或小说/文章链接（含整段分享文本）要下载或抓取时用 fetch_web_content；先用 dry_run=true 探测再执行。",
				"是否加入画布由用户决定：用户本轮已表态按表态，否则同回合只用一次 ask_user 合并询问「选集/画质/是否加入画布」；未答或超时默认不加入画布（add_to_canvas=false）。",
				"付费章/锁章/需登录内容必须照实告知不支持（paid_chapter / needs_login / drm_protected），不要假装成功或反复重试。",
			],
			parameters: Type.Object({
				url: Type.String({
					description: "https URL or share text containing one",
				}),
				kind: Type.Optional(
					Type.Union(
						["auto", "video", "audio", "image", "text"].map((k) => Type.Literal(k)),
						{ description: "Expected kind; default auto" },
					),
				),
				quality: Type.Optional(
					Type.Union(
						["best", "<=1080p", "<=720p"].map((q) => Type.Literal(q)),
						{ description: "Audio/video quality ceiling; anonymous Bilibili max 720p" },
					),
				),
				dry_run: Type.Optional(Type.Boolean({ description: "Probe only (no download)" })),
				chapters: Type.Optional(
					Type.Number({ description: "Text only: chapters to fetch (1-5, default 1)" }),
				),
				episode: Type.Optional(
					Type.Number({ description: "Multi-part video: 1-based part index (default 1)" }),
				),
				add_to_canvas: Type.Optional(
					Type.Boolean({ description: "Default false; true also creates a canvas node" }),
				),
				title: Type.Optional(Type.String({ description: "Optional title override" })),
			}),
			execute: async (
				_id,
				p: {
					url: string;
					kind?: string;
					quality?: string;
					dry_run?: boolean;
					chapters?: number;
					episode?: number;
					add_to_canvas?: boolean;
					title?: string;
				},
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("fetch_web_content requires userId in toolContext");
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					url: p.url,
				};
				setIfPresent(body, "kind", p.kind);
				setIfPresent(body, "quality", p.quality);
				if (p.dry_run !== undefined) body.dryRun = p.dry_run === true;
				setIfPresent(body, "chapters", p.chapters);
				setIfPresent(body, "episode", p.episode);
				if (p.add_to_canvas !== undefined) body.addToCanvas = p.add_to_canvas === true;
				setIfPresent(body, "title", p.title);
				const data = await client.post("/agent/internal/fetch-web-content", body);
				return webContentResult(data);
			},
		},
		{
			tier: "read",
			name: "web_trending",
			label: "查看热门内容",
			description:
				"Today/week hot candidates from Bilibili/Douyin/Weibo boards; query adds Bilibili search p1 + Tavily. " +
				"Native order/metrics + rankReason; publishedAtUnknown=true is not window-filtered. " +
				"resultKind='topic' is a search entry, NOT downloadable. Degraded listed — never invent links or heat numbers.",
			promptGuidelines: [
				"用户要「最近/今天/本周最火、流量最高、爆款」内容时先用 web_trending 拿带平台热度字段的候选，再对选中的候选调用 fetch_web_content；不要凭印象列链接或编造热度数字。",
				"web_trending 返回里 publishedAtUnknown=true 的条目未做时间窗过滤，不得声称其符合时间窗；degraded 里列出的不可用来源要照实说明；B 站站内搜索仅取公开搜索第 1 页 20 条，非全站全量。",
				"热榜里的 resultKind='topic' 是话题词与搜索入口，不能把该 URL 直接交给 fetch_web_content 当作媒体下载；要拿到具体媒体需先定位到具体视频/文章 URL。",
			],
			parameters: Type.Object({
				query: Type.Optional(Type.String({ description: "Topic query (in-site + Tavily)" })),
				window: Type.Optional(
					Type.Union(
						[Type.Literal("today"), Type.Literal("week")],
						{ description: "24h or 7d; default week" },
					),
				),
				platform: Type.Optional(
					Type.Union(
						["all", "bilibili", "douyin", "fanqie", "weibo"].map((v) => Type.Literal(v)),
						{ description: "Platform filter; default all" },
					),
				),
				limit: Type.Optional(Type.Number({ description: "1-20; default 10" })),
			}),
			execute: async (
				_id,
				p: { query?: string; window?: string; platform?: string; limit?: number },
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("web_trending requires userId in toolContext");
				const body: Record<string, unknown> = { userId: tc.userId };
				setIfPresent(body, "query", p.query);
				setIfPresent(body, "window", p.window);
				setIfPresent(body, "platform", p.platform);
				setIfPresent(body, "limit", p.limit);
				// 方案 B：凭据只在 runtime（Helm Secret），由 runtime 调 Tavily 后把检索结果随
				// searchResults 交给 api 聚合排序；HTTP body 绝不含 api_key。
				if (p.query?.trim()) {
					const limit = Math.min(Math.max(Math.floor(p.limit ?? 10) || 10, 1), 20);
					const tavily = await searchTavily({
						query: p.query.trim(),
						maxResults: Math.min(limit * 2, 20),
						timeRange: p.window === "today" ? "day" : "week",
						fetchImpl: deps.fetchImpl,
						endpoint: deps.tavilyEndpoint,
					});
					if (tavily.results.length > 0) body.searchResults = tavily.results;
					if (tavily.error) body.searchError = "tavily: " + tavily.error;
				}
				const data = await client.post("/agent/internal/web-trending", body);
				return resultWithActions(data);
			},
		},
	];
}
