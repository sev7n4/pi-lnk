/**
 * B-2 批次写工具（13 个）+ connect_nodes（自 B-6 提前，见计划决策 D1）。
 * 端点/body 对照 services/agent-runtime/app/tools/nest_client.py 与 （注：老 LangGraph runtime 已于 2026-09-27 退役删除，该路径为历史语义出处）
 * apps/server/src/agent/agent-canvas-tools.controller.ts（2026-09-24 逐条核对）。
 * introduce_nodes_to_agent 属老链路 DEFERRED_TOOL_NAMES：默认不暴露（includeDeferred 显式开启）。
 */
import { Type } from "typebox";
import type { Context, AgentHarnessToolUpdateCallback } from "@earendil-works/pi-agent-core";
import type { LnkpiTool, LnkpiToolContext } from "./types.js";
import type { NestClient } from "./nest-client.js";
import type { SidebarAttachment } from "./types.js";
import { extractActions, resultWithActions } from "./result-with-actions.js";
import { signalFromUpstream, withSignal } from "./result-signal.js";
import { askUserBlocking, askUserTimeoutMs } from "../runtime-config.js";
import type { NodeStatusData } from "../session-manager.js";
import type { PendingToolRegistry } from "../pending-registry.js";
import { NestToolError } from "./nest-client.js";
import { assertTextNodeFormat, TEXT_NODE_FORMATS } from "./text-format.js";
import { normalizeCameraShape } from "./preset-shape-guard.js";
import {
	detectCrossToolMisroute,
	misrouteMessage,
	normalizeFieldAliases,
} from "./write-intent-guard.js";
import {
	boxesFromSnapshot,
	formatViolationReport,
	LAYOUT_VALIDATION_MAX_DETAILS,
	validateCanvasLayoutLocal,
} from "./validate-canvas-layout.js";

const CONNECT_NODES_MAX_EDGES = 20;
/** SP-A：create_nodes_batch 单批上限（Nest 侧 BATCH_NODES_MAX 同值；工具层先拦，端点侧兜底）。 */
const CREATE_NODES_BATCH_MAX_NODES = 12;
const CREATE_NODES_BATCH_MAX_EDGES = 20;
/**
 * SP-A：可批量创建的节点类型（= NodeType 4 项，Nest 侧 CREATABLE_NODE_TYPES 同值）。
 * 已下线类型（prompt 2026-10-17 / group·shot·sceneComposer 2026-10-19 / mediaInput）
 * 不得再被生产出来——存量历史节点照常渲染（存量冻结只读），但不能新建。
 */
const CREATE_NODES_BATCH_ALLOWED_TYPES: ReadonlySet<string> = new Set(["image", "video", "audio", "text"]);

/**
 * 写工具的规范参数名（闸门一别名归一的基准表）。
 * 与各自 `parameters: Type.Object({...})` 的声明**逐字一致** ⇒ 改 schema 时必须同步改这里。
 */
const UPSERT_MEDIA_NODE_FIELDS = ["target_type", "prompt", "title", "node_id", "content", "format", "storyboard"] as const;
const SET_NODE_TEXT_FIELDS = ["node_id", "prompt", "content", "format"] as const;


/**
 * 无 actions 语义的直出文本（仅用于短路分支，如 apply_sidebar_attachments 的
 * 「没有侧栏附件」——那里根本不打 Nest，不存在 CanvasAction 可推）。
 * 其余一律走 resultWithActions：Nest 的实时通道只认 details.actions。
 */
function textRaw(value: unknown): {
	content: [{ type: "text"; text: string }];
	details: { ok: false; affectedCount: 0 };
} {
	return { content: [{ type: "text", text: JSON.stringify(value) }], details: { ok: false, affectedCount: 0 } };
}

/**
 * 写类统一包装（Task 3，spec 2026-10-12 §2.2/§3）：`_signal` 注入 + affectedCount 工具直报。
 * affectedCount 由各调用点按自身语义显式传（单对象=1；批量=请求语义计数）；
 * ⭐ 禁止通用 `actions.length` 反推——一条 action 可覆盖批量，反推必错（§2.1 护栏）。
 *
 * ⭐ 闸门三的读回证据（`writeVerified`）**上提到 details**（spec 2026-12-16 §4「证据放进
 * tool_result 的 details，沿用既有 withWriteSignal 约定，不新造协议」）：
 * 证据只藏在 content 文本的 JSON 里 ⇒ 消费方（探针 / 前端 / 账本）只能靠解析字符串取，
 * 极易取错层级 ⇒ 实测踩过一次（NestClient.post 已拆包络，证据在**顶层**不是 `data.writeVerified`）。
 * ⇒ 显式上提到 `details.writeVerified`，结构化可读。
 */
function withWriteSignal(data: unknown, affectedCount: number) {
	const base = resultWithActions(data);
	const details: Record<string, unknown> = { ...base.details, affectedCount };
	const evidence = (data as { writeVerified?: unknown } | null | undefined)?.writeVerified;
	if (evidence && typeof evidence === "object") details.writeVerified = evidence;
	return withSignal({ ...base, details }, signalFromUpstream(data));
}

/**
 * 闸门三断言：写工具落库后，服务端已从画布 SSOT **读回**并与入参比对（spec 2026-12-16 §4）。
 *
 * ⚠️ **兼容策略（必须如此，否则灰度期会炸正常写入）**：
 *   - 响应里**没有** `writeVerified` 字段 ⇒ 服务端是未升级版本 ⇒ **放行**（不阻断）；
 *   - 有 `writeVerified` 且 `match === false` ⇒ **抛错** ⇒ 上游判 `invalid_arguments`
 *     ⇒ `createErrorToolResult(isError:true)` ⇒ **回喂模型** ⇒ 模型自愈重试。
 *
 * ⚠️ **为什么「有证据且不通过」必须抛错而不是返回 ok**：
 * 返回 ok 就是「入参回声当成功证据」—— 正是原事故 `cmxpmwjrh0b4ao201ealwkll2` 的形态。
 * 「could not verify」不是合法终态，编造成功更不是。
 *
 * ⚠️⚠️ **取值层级：`writeVerified` 在响应的【顶层】，不是 `data.writeVerified`**（2026-12-16 修正）。
 * 依据：`NestClient.post` 返回的是 `payload.data`（**已拆掉 `{code,message,data}` 包络**），
 * 而服务端的 `writeVerified` 是 `upsertMediaNode()` 的返回值成员 ⇒ 拆包络后就在**顶层**。
 * ⛔ 原实现读 `data.data.writeVerified` ⇒ 恒为 `undefined` ⇒ **恒放行** ⇒ 闸门三在生产上从未生效，
 *   且因配套测试桩也照抄了这个错层级 ⇒ **判据假绿**（这正是「替身重写生产逻辑 ⇒ 判据必然假绿」）。
 * ⇒ 现在同时接受两种层级（顶层优先），并由判据**钉死真实生产形状**（顶层）必须被识别。
 */
function assertWriteVerified(data: unknown, toolName: string): void {
	// 顶层优先（真实生产形状：NestClient.post 已拆包络）；`.data` 为历史/直调兜底。
	const candidates = [
		(data as { writeVerified?: unknown } | null | undefined)?.writeVerified,
		(data as { data?: { writeVerified?: unknown } } | null | undefined)?.data?.writeVerified,
	];
	const evidence = candidates.find(
		(e): e is { match?: boolean; reason?: string } =>
			!!e && typeof e === "object" && typeof (e as { match?: unknown }).match === "boolean",
	);
	if (!evidence) return; // 未升级服务端（无证据）⇒ 放行
	if (evidence.match) return;
	throw new Error(
		`${toolName} 写入未通过读回校验：${evidence.reason ?? '落库内容与请求不一致'}。` +
			`请重试写入（同一节点可重复写），不要向用户声称已完成。`,
	);
}

/**
 * RB-D2（spec 2026-10-13-sidebar-ref-bind-invariant-design.md）：引用不是值。
 * 事故 cmv6f48s20041p401qm0hxfkh：模型伪造 attachments（{source,target_node_id}）穿透空对象
 * schema 后被 Nest Zod 拒成 500。消毒判据复用 packages/shared SidebarAttachmentSchema 的
 * 必填形状（id/mediaType/label 非空 + url|text 至一非空）；任一项不符 ⇒ 整参数删除，
 * execute 既有回落 `p.attachments?.length ? p.attachments : tc.attachments` 自然命中
 * tc.attachments（SM-D4 路径），execute 逻辑零改动。
 * 全有或全无：混合形态整删——逐项过滤会产出「部分模型编造+部分真实」的杂交数组，不可对账。
 */
function looksLikeSidebarEntity(x: unknown): boolean {
	if (typeof x !== "object" || x === null) return false;
	const a = x as Record<string, unknown>;
	const hasUrl = typeof a.url === "string" && a.url.trim().length > 0;
	const hasText = typeof a.text === "string" && a.text.trim().length > 0;
	return (
		typeof a.id === "string" &&
		a.id.length > 0 &&
		typeof a.mediaType === "string" &&
		a.mediaType.length > 0 &&
		typeof a.label === "string" &&
		a.label.length > 0 &&
		(hasUrl || hasText)
	);
}

function sanitizeSidebarAttachmentsArg(args: unknown): unknown {
	if (typeof args !== "object" || args === null) return args;
	const a = args as Record<string, unknown>;
	if (!Array.isArray(a.attachments) || a.attachments.length === 0) return args;
	if (a.attachments.every(looksLikeSidebarEntity)) return args;
	const { attachments: _fabricated, ...rest } = a;
	return rest;
}

/** 条件字段：仅非空（undefined/空串）才进 body。 */
function setIfPresent(body: Record<string, unknown>, key: string, value: unknown): void {
	if (value !== undefined && value !== null && value !== "") body[key] = value;
}

/**
 * opts.registry（2026-09-30-ask-user-blocking B-2）：阻塞式确认注册表。
 * 注入且 askUserBlocking() 开 → propose_generation 走阻塞确认分支；否则逐字节旧行为。
 * opts.pollMs：画布 SSOT 轮询间隔（仅测试注入；缺省 2s，spec §4.2）。
 * opts.onProposeOutcome（P2，spec 2026-10-13 §2）：propose 结算回调观察者——工具层不持
 * Metrics（2026-10-04 纪律），config.ts 接线到 metrics.observeProposeOutcome。
 * opts.onSidebarRefBind / onProposeMissingRefs / onNestZodReject（RB-D9，#407 观测批）：侧栏
 * 参考图绑定链路 outcome 观察者，config.ts 接线到 metrics 三方法。
 * 约定：四个回调都只做 Map.set，**不得抛**（调用点不 try/catch，抛错会污染结算/绑定路径）。
 */
export function createCanvasWriteTools(
	client: NestClient,
	opts: {
		includeDeferred?: boolean;
		registry?: PendingToolRegistry;
		pollMs?: number;
		onProposeOutcome?: (reason: string, confirmed: boolean) => void;
		onSidebarRefBind?: (outcome: "ok" | "invalid_params" | "upstream_error" | "short_circuit") => void;
		onProposeMissingRefs?: () => void;
		onNestZodReject?: (endpoint: string) => void;
		// P1-B job 化：回合挂住等终态面退役——onNodeStatus/onRegisterGenerationWait/
		// genTerminalWaitMs/tickerIntervalMs 随 waitForGenerationTerminal 一并删除（SDD §4.1）。
	} = {},
): LnkpiTool[] {
	const write = { tier: "write_light" as const };
	const registry = opts.registry;
	const onProposeOutcome = opts.onProposeOutcome;
	const onSidebarRefBind = opts.onSidebarRefBind;
	const onProposeMissingRefs = opts.onProposeMissingRefs;
	const onNestZodReject = opts.onNestZodReject;
	const tools: LnkpiTool[] = [
		// 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
		// upsert_prompt_node（"新建/更新提示词节点" → /agent/internal/upsert-prompt-node）
		// 曾定义于此（全量覆盖语义：prompt+content 双必填）。随 prompt 节点下线整链移除；
		// 文案写入统一走 upsert_media_node(target_type="text") / set_node_text。
		{
			...write,
			name: "upsert_media_node",
			label: "新建/更新媒体节点",
			executionMode: "sequential", // P1a（spec 2026-10-16）：同批写调用串行，create 先 finalize 落 id
			description:
				"Create or update a single media node (image|video|text|audio) with a prompt. Does not start generation — use propose_generation after the node is ready. " +
				"For video nodes with reference image(s), the prompt must describe ONLY motion (one camera move + one subject action + ambient secondary motion + prohibitions). Do NOT restate the frame's static appearance — the reference image already defines it. " +
				"FOR TEXT NODES: pass `prompt` as the node title AND `content` as the body text — pass content in the SAME call so the node is created with its text already written (a later separate write can fail and leave an empty node).",
			parameters: Type.Object({
				target_type: Type.String({ description: "Media node type: image, video, text, or audio" }),
				prompt: Type.String({ description: "Generation prompt to store on the media node" }),
				title: Type.Optional(Type.String({ description: "Optional node title" })),
				node_id: Type.Optional(Type.String({ description: "Existing media node id to update" })),
				// 文本节点正文（spec 2026-12-16 §4 闸门二）。
				// 事故 cmxpmwjrh0b4ao201ealwkll2：skill 教模型传 content，而本工具从未声明它
				// ⇒ TypeBox 静默放行 ⇒ 正文在工具边界上蒸发 ⇒ agent 拿入参回声宣称「已写好」。
				content: Type.Optional(
					Type.String({
						description:
							"TEXT NODES ONLY: the body text of the node (Markdown allowed). Writing it in the same call as the create guarantees the node is never left empty. Media nodes (image/video/audio) must NOT carry content — put generation instructions in `prompt` instead.",
					}),
				),
				format: Type.Optional(
					Type.Union(
						TEXT_NODE_FORMATS.map((f) => Type.Literal(f)),
						{
							description:
								"Optional content format for TEXT nodes: 'html' for webpage / interactive artifacts (then call load_skill('html-craft') before writing html content).",
						},
					),
				),
				// 2027-01-01（spec 2027-01-01-storyboard-script-reachability §2 B）：
				// 分镜表 text 节点的机检输入元数据（**仅** model_key / gateway_model_id / episode）。
				// 作用：S5 发现（data.storyboard 数据驱动）与 S5 机检的 modelKey 闸在
				// 「表单首次保存之前」就有合法输入，打破「入口要 artifactNodeId、artifactNodeId
				// 要 data.storyboard、data.storyboard 只有表单能写」的死锁。
				// D2 契约修复（2027-01-02）：server 白名单与 S5 集内回溯都需要 episode（1..99），
				// runtime schema 同步放开，不再「先拒未知键、再降级重试」。
				storyboard: Type.Optional(
					Type.Object(
						{
							model_key: Type.Optional(
								Type.String({
									description:
										"Target video model ref for the S5 分镜表 node (must come from list_model_options(modality='video')).",
								}),
							),
							gateway_model_id: Type.Optional(
								Type.String({ description: "Optional upstream gateway model id of the selected video model." }),
							),
							episode: Type.Optional(
								Type.Integer({
									minimum: 1,
									maximum: 99,
									description:
										"Episode number (1..99) this 分镜表 belongs to; REQUIRED whenever the canvas has the matching EPnn 剧本 node.",
								}),
							),
						},
						{
							description:
								"TEXT NODES ONLY: storyboard machine-check input metadata (model_key / gateway_model_id / episode). Pass it in the same call that creates the S5 分镜表 text node; script/table/assetNodeIds are NOT writable here.",
						},
					),
				),
				// 缺陷2 Part A（spec 2027-01-02-d2-media-params-and-incomplete-media §2.1）：
				// 画幅参数——用户显式要求画幅时必须传，否则服务端按账号偏好默认值落库
				//（生产实证：「竖版 9:16」被静默覆盖成 1:1）。IMAGE 节点专用。
				image_aspect: Type.Optional(
					Type.String({
						description:
							"IMAGE nodes ONLY: aspect ratio, one of 1:1 | 2:3 | 3:2 | 3:4 | 4:3 | 4:5 | 5:4 | 9:16 | 16:9 | 21:9 | auto. " +
							"Pass it whenever the user specifies a framing (e.g. 竖版/横版/方形) — omitting it applies the account default silently.",
					}),
				),
				// VIDEO 节点专用画幅（落到 videoSettings.aspectRatio）。
				video_aspect: Type.Optional(
					Type.String({
						description:
							"VIDEO nodes ONLY: aspect ratio, one of 1:1 | 2:3 | 3:2 | 3:4 | 4:3 | 4:5 | 5:4 | 9:16 | 16:9 | 21:9 | auto. " +
							"Pass it whenever the user specifies a framing (e.g. 竖版/横版) — omitting it applies the account default silently.",
					}),
				),
			}),
			// 闸门一：别名归一（上游原生 prepareArguments 落点，见 write-intent-guard.ts 头注）。
			// 生产观测模型会传 `type`（8 次）而不是 `target_type` ⇒ 当前被静默忽略 ⇒ 节点类型丢失。
			prepareArguments: (args: unknown) => normalizeFieldAliases(args, UPSERT_MEDIA_NODE_FIELDS).args,
			execute: async (
				_id,
				p: {
					target_type: string
					prompt: string
					title?: string
					node_id?: string
					content?: string
					format?: string
					storyboard?: { model_key?: string; gateway_model_id?: string; episode?: number }
					image_aspect?: string
					video_aspect?: string
				},
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("upsert_media_node requires userId in toolContext");
				// 闸门一（错投段）：模型给本工具传了别的工具独有的参数 ⇒ 报错回喂，不静默丢弃。
				const misroute = detectCrossToolMisroute(p, "upsert_media_node")
				if (misroute) throw new Error(misrouteMessage("upsert_media_node", misroute.param, misroute.useTool));
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					targetType: p.target_type,
					prompt: p.prompt,
				};
				setIfPresent(body, "title", p.title);
				setIfPresent(body, "nodeId", p.node_id);
				setIfPresent(body, "content", p.content);
				setIfPresent(body, "format", p.format);
				// 缺陷2 Part A：画幅透传（白名单/错投校验在 server，fail-closed 400 回喂自愈）。
				setIfPresent(body, "imageAspect", p.image_aspect);
				setIfPresent(body, "videoAspect", p.video_aspect);
				// 2027-01-01：storyboard 元数据（仅 model_key / gateway_model_id / episode；其余键报错回喂，不静默丢弃）。
				if (p.storyboard !== undefined) {
					if (!p.storyboard || typeof p.storyboard !== "object" || Array.isArray(p.storyboard)) {
						throw new Error(
							"upsert_media_node: storyboard must be an object { model_key?, gateway_model_id?, episode? }",
						);
					}
					const unknownKeys = Object.keys(p.storyboard).filter(
						(k) => k !== "model_key" && k !== "gateway_model_id" && k !== "episode",
					);
					if (unknownKeys.length) {
						throw new Error(
							`upsert_media_node: unsupported storyboard field(s): ${unknownKeys.join(", ")} ` +
								"(only model_key / gateway_model_id / episode; script/table/assetNodeIds are form/asset-manager territory)",
						);
					}
					if (
						p.storyboard.episode !== undefined &&
						(typeof p.storyboard.episode !== "number" ||
							!Number.isInteger(p.storyboard.episode) ||
							p.storyboard.episode < 1 ||
							p.storyboard.episode > 99)
					) {
						throw new Error(
							"upsert_media_node: storyboard.episode must be an integer between 1 and 99 (分镜所属集号)",
						);
					}
					const sb: Record<string, unknown> = {};
					setIfPresent(sb, "modelKey", p.storyboard.model_key);
					setIfPresent(sb, "gatewayModelId", p.storyboard.gateway_model_id);
					setIfPresent(sb, "episode", p.storyboard.episode);
					if (Object.keys(sb).length) body.storyboard = sb;
				}
				const done = await client.post("/agent/internal/upsert-media-node", body);
				// 闸门三：服务端已从画布 SSOT 读回并比对；不通过 ⇒ 报错回喂模型（自愈重试）。
				// ⚠️ 不通过时**不能**返回 ok:true —— 那正是原事故的形态（入参回声当成功证据）。
				assertWriteVerified(done, "upsert_media_node");
				return withWriteSignal(done, 1);
			},
		},
		{
			...write,
			name: "set_node_text",
			label: "改节点文本",
			description:
				"Update prompt and/or content text on an EXISTING node (at least one of prompt/content; passing both updates both). For creating nodes use upsert_media_node instead. For HTML pages (webpage / prototype / interactive / canvas overview card) set format='html' and ALWAYS call load_skill('html-craft') FIRST — required before writing any html content. Keep it a single self-contained file: images as data URI or inline SVG (remote images blocked), no alert/confirm, everything else inline.",
			parameters: Type.Object({
				node_id: Type.String({ description: "Canvas node id" }),
				prompt: Type.Optional(
					Type.String({ description: "New prompt text (generation prompt; doubles as node title)" }),
				),
				content: Type.Optional(Type.String({ description: "New node content text" })),
				format: Type.Optional(
					Type.Union(
						TEXT_NODE_FORMATS.map((f) => Type.Literal(f)),
						{
							description:
								"Optional content format: 'html' for webpage / interactive artifacts (then call load_skill('html-craft') before writing content via set_node_text).",
						},
					),
				),
			}),
			// 闸门一：别名归一（上游原生 prepareArguments 落点）。
			// 生产观测：模型给 set_node_text 传 `text`（正文别名）——当前被静默忽略 ⇒ 正文没写进去。
			prepareArguments: (args: unknown) => normalizeFieldAliases(args, SET_NODE_TEXT_FIELDS).args,
			execute: async (
				_id,
				p: { node_id: string; prompt?: string; content?: string; format?: string },
				_u,
				tc: LnkpiToolContext,
			) => {
				// 闸门一（错投段）：模型想改标题却用了本工具 ⇒ 报错并告知正确入口（update_node）。
				// 生产观测 set_node_text 带 title×14 —— 当前静默丢弃（标题没改，模型却以为改了）。
				const misroute = detectCrossToolMisroute(p, "set_node_text")
				if (misroute) throw new Error(misrouteMessage("set_node_text", misroute.param, misroute.useTool));
				if (!p.prompt && !p.content) {
					throw new Error("set_node_text requires prompt or content (at least one)");
				}
				if (p.format !== undefined) {
					if (!p.content) {
						throw new Error("set_node_text: format requires content (format is a content attribute)");
					}
					assertTextNodeFormat(p.format);
				}
				// content 路径 Nest DTO 必填 userId，fail-closed：缺身份时提前抛错而非发 undefined。
				if (p.content && !tc.userId) {
					throw new Error("set_node_text with content requires userId in toolContext (session identity missing)");
				}
				// 各端点 body 形态对齐老 client：set-node-prompt 不带 userId；set-node-content 带 userId。
				// ⚠️ prompt 分支此前丢弃了返回值 → 它返回的 canvas_action 被丢掉，
				// 实时通道断掉（画布要等回合末全量回拉才更新）。两个分支的 actions 需合并回传。
				const collected: Record<string, unknown>[] = [];
				// 闸门三证据（content 分支才有）：透传到最终回执的 details.writeVerified，
				// 否则读回证据在 set_node_text 这条路径上会被丢掉（只 merge 了 actions）。
				let writeVerified: unknown;
				if (p.prompt) {
					const done = await client.post("/agent/internal/set-node-prompt", {
						sessionId: tc.sessionId,
						nodeId: p.node_id,
						prompt: p.prompt,
					});
					collected.push(...extractActions(done));
				}
				if (p.content) {
					const done = await client.post("/agent/internal/set-node-content", {
						sessionId: tc.sessionId,
						userId: tc.userId,
						nodeId: p.node_id,
						content: p.content,
						...(p.format !== undefined ? { format: p.format } : {}),
					});
					// 闸门三：正文写入后服务端已从 SSOT 读回并比对；不通过 ⇒ 报错回喂模型。
					assertWriteVerified(done, "set_node_text");
					writeVerified = (done as { writeVerified?: unknown } | null | undefined)?.writeVerified;
					collected.push(...extractActions(done));
				}
				// 两个分支的 actions 合并后一次性回给 Nest（details.actions 是实时通道）
				return withWriteSignal(
					writeVerified ? { actions: collected, writeVerified } : { actions: collected },
					1,
				);
			},
		},
		{
			...write,
			name: "update_node",
			label: "改节点属性",
			description:
				"Update an existing canvas node's title and/or its model (the chip shown in the node dock). Accepts exactly one model field, matching the node type. Ref must come from list_model_options — invented names are rejected. Does NOT touch prompt/content; use set_node_text for text.",
			parameters: Type.Object({
				node_id: Type.String({ description: "Canvas node id" }),
				title: Type.Optional(Type.String({ description: "New node title (non-empty)" })),
				image_model: Type.Optional(Type.String({ description: "image node model ref from list_model_options" })),
				video_model: Type.Optional(Type.String({ description: "video node model ref from list_model_options" })),
				text_model: Type.Optional(Type.String({ description: "text or prompt node model ref from list_model_options" })),
				audio_model: Type.Optional(Type.String({ description: "audio node model ref from list_model_options" })),
			}),
			execute: async (
				_id,
				p: {
					node_id: string;
					title?: string;
					image_model?: string;
					video_model?: string;
					text_model?: string;
					audio_model?: string;
				},
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("update_node requires userId in toolContext");
				// 白名单在 pi 侧再夹一层：harness 不校验 schema，多余字段必须在此丢弃，
				// 否则模型可以用 {status:...} 之类绕过（Nest 侧也会拒，但别让脏数据出网）
				const patch: Record<string, unknown> = {};
				setIfPresent(patch, "title", p.title);
				setIfPresent(patch, "imageModel", p.image_model);
				setIfPresent(patch, "videoModel", p.video_model);
				setIfPresent(patch, "textModel", p.text_model);
				setIfPresent(patch, "audioModel", p.audio_model);
				if (Object.keys(patch).length === 0) {
					throw new Error("update_node requires at least one of title/image_model/video_model/text_model/audio_model");
				}
				return withWriteSignal(
					await client.post("/agent/internal/update-node", {
						sessionId: tc.sessionId,
						userId: tc.userId,
						nodeId: p.node_id,
						patch,
					}),
					1,
				);
			},
		},
		{
			...write,
			name: "set_video_prompt_preset",
			label: "设置视频提示词模板",
			executionMode: "sequential",
			// camera 形态归一（spec 2026-12-22）：模型常把 camera 写成扁平四字段，
			// prepareArguments 在校验前聚合为嵌套对象，零改 vendor 校验器。
			prepareArguments: (args: unknown) => normalizeCameraShape(args).args,
			description:
				"Select professional prompt presets for a video node before propose_generation. " +
				"Call list_video_prompt_presets first; pass each value EXACTLY as listed there (do not invent labels or ids). " +
				"style/color/composition/rhythm take one catalog label string each; camera body/lens/focal/aperture take one whitelist value each. " +
				"For duration>=8 with continuous_take=true provide time_segments that are continuous, start at 0 and cover the full duration. " +
				"Returns expanded prompt blocks and markers; include every marker in the final node prompt. " +
				"When reference images exist, the final prompt's first line must be the object-reference section header: 对象引用段：",
			parameters: Type.Object({
				node_id: Type.String({ description: "Canvas video node id (the id returned by upsert_media_node)" }),
				style: Type.String({ description: "Catalog style label, exactly as returned by list_video_prompt_presets" }),
				color: Type.String({ description: "Catalog color label, exactly as returned by list_video_prompt_presets" }),
				composition: Type.String({ description: "Catalog composition label, exactly as returned by list_video_prompt_presets" }),
				rhythm: Type.String({ description: "Catalog rhythm label, exactly as returned by list_video_prompt_presets" }),
				camera: Type.Object({
					body: Type.String({ description: "Camera body from the catalog whitelist (e.g. Sony Venice)" }),
					lens: Type.String({ description: "Lens from the catalog whitelist (e.g. Cooke S4)" }),
					focal: Type.String({ description: "Focal length from the catalog whitelist (e.g. 35mm)" }),
					aperture: Type.String({ description: "Aperture from the catalog whitelist (e.g. f/4)" }),
				}),
				time_segments: Type.Optional(
					Type.Array(
						Type.Object({
							start_sec: Type.Number(),
							end_sec: Type.Number(),
							action: Type.String(),
						}),
					),
				),
				continuous_take: Type.Optional(Type.Boolean()),
			}),
			execute: async (
				_id,
				p: {
					node_id: string;
					style: string;
					color: string;
					composition: string;
					rhythm: string;
					camera: { body: string; lens: string; focal: string; aperture: string };
					time_segments?: Array<{ start_sec: number; end_sec: number; action: string }>;
					continuous_take?: boolean;
				},
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("set_video_prompt_preset requires userId in toolContext");
				// label 直传（spec D1）：canonical {id,resolved} 解析在 Nest 侧（resolvePresetSlotFromLabel），
				// 非法 label 由 Nest 返回带合法清单的错误，模型一轮自纠；pi 侧不做二次猜测。
				const preset: Record<string, unknown> = {
					style: p.style,
					color: p.color,
					composition: p.composition,
					rhythm: p.rhythm,
					camera: p.camera,
				};
				if (p.time_segments !== undefined) preset.time_segments = p.time_segments;
				if (p.continuous_take !== undefined) preset.continuous_take = p.continuous_take;
				return withWriteSignal(
					await client.post("/agent/internal/set-video-prompt-preset", {
						sessionId: tc.sessionId,
						userId: tc.userId,
						nodeId: p.node_id,
						preset,
					}),
					1,
				);
			},
		},
		{
			...write,
			name: "set_node_generation_params",
			label: "配生成参数",
			executionMode: "sequential", // P1a（spec 2026-10-16）：与 upsert/propose 同批时按序执行
			description:
				"Prefill the generation parameters shown at the bottom of a node's dock (aspect ratio, resolution, count, video duration, audio voice/speed...) so the user does not have to pick them. Call this AFTER upsert_media_node and BEFORE propose_generation. " +
				"How to choose values: infer from the stated purpose, target platform and template conventions, and load the matching skill first when one covers this domain. " +
				"Pass guide_scene_id when a registered scene matches (it carries vetted defaults and makes the dock show the scene as active) — prefer this over inventing numbers. " +
				"State your reasoning in one short sentence in your reply. Invalid values are rejected with an allowed list; never fall back to a default silently. " +
				"Accepts only fields matching the node's own modality — image params on an image node, video params on a video node, audio params on an audio node. " +
				"For video nodes with reference image(s), the node's prompt must describe ONLY motion (one camera move + one subject action + ambient secondary motion + prohibitions) — never restate the frame's static appearance.",
			parameters: Type.Object({
				node_id: Type.String({ description: "Canvas node id" }),
				guide_scene_id: Type.Optional(
					Type.String({
						description:
							"Registered generation scene id (e.g. from the scene list). Carries vetted aspect/resolution/count defaults; the dock marks it active.",
					}),
				),
				// image
				image_aspect: Type.Optional(
					Type.String({ description: "image node: aspect ratio, e.g. 1:1 / 3:4 / 9:16 / 16:9 / 4:5 / 21:9" }),
				),
				image_resolution: Type.Optional(Type.String({ description: "image node: 1K / 2K / 4K" })),
				image_count: Type.Optional(Type.Number({ description: "image node: how many images, 1..4" })),
				image_model: Type.Optional(Type.String({ description: "image node model ref from list_model_options" })),
				// video
				video_aspect: Type.Optional(Type.String({ description: "video node: aspect ratio" })),
				video_resolution: Type.Optional(Type.String({ description: "video node: 480p / 720p / 768p / 1080p / 2k / 4k" })),
				video_duration: Type.Optional(Type.Number({ description: "video node: seconds (clamped to the model capability range)" })),
				video_generate_audio: Type.Optional(Type.Boolean({ description: "video node: generate an audio track" })),
				video_mode: Type.Optional(
					Type.String({ description: "video node: text_to_video | image_to_video | first_last_frame | reference_to_video. first_last_frame needs two image refs; reference_to_video needs a model with reference support and at least one image/video/audio ref" }),
				),
				seed: Type.Optional(Type.Number({ description: "video node: integer seed for reproducibility" })),
				negative_prompt: Type.Optional(Type.String({ description: "video node: what to avoid" })),
				video_model: Type.Optional(Type.String({ description: "video node model ref from list_model_options" })),
				// audio
				audio_voice: Type.Optional(Type.String({ description: "audio node: voice id available for the current audio model" })),
				audio_emotion: Type.Optional(Type.String({ description: "audio node: emotion, e.g. neutral / happy / serious" })),
				audio_language: Type.Optional(Type.String({ description: "audio node: language, e.g. zh / en / ja" })),
				audio_speed: Type.Optional(Type.Number({ description: "audio node: speed 0.5..2" })),
				audio_volume: Type.Optional(Type.Number({ description: "audio node: volume 0.1..2" })),
				audio_pitch: Type.Optional(Type.Number({ description: "audio node: pitch -12..12" })),
				audio_model: Type.Optional(Type.String({ description: "audio node model ref from list_model_options" })),
			}),
			execute: async (_id, p: Record<string, unknown>, _u, tc: LnkpiToolContext) => {
				if (!tc.userId) throw new Error("set_node_generation_params requires userId in toolContext");
				// 与 update_node 同款纪律：harness 不校验 schema，未注册字段必须在此丢弃，
				// 脏字段不得出网（Nest 侧也会拒，但别让模型以为已生效）
				const params: Record<string, unknown> = {};
				setIfPresent(params, "guideSceneId", p.guide_scene_id);
				setIfPresent(params, "imageAspect", p.image_aspect);
				setIfPresent(params, "imageResolution", p.image_resolution);
				setIfPresent(params, "imageCount", p.image_count);
				setIfPresent(params, "imageModel", p.image_model);
				setIfPresent(params, "videoMode", p.video_mode);
				setIfPresent(params, "seed", p.seed);
				setIfPresent(params, "negativePrompt", p.negative_prompt);
				if (p.video_aspect !== undefined || p.video_resolution !== undefined || p.video_duration !== undefined || p.video_generate_audio !== undefined) {
					const videoSettings: Record<string, unknown> = {};
					setIfPresent(videoSettings, "aspectRatio", p.video_aspect);
					setIfPresent(videoSettings, "resolution", p.video_resolution);
					setIfPresent(videoSettings, "duration", p.video_duration);
					setIfPresent(videoSettings, "generateAudio", p.video_generate_audio);
					params.videoSettings = videoSettings;
				}
				// audio 是**扁平**字段（与 AudioDockPanel 消费的 node.data 键一一对应）
				setIfPresent(params, "audioVoice", p.audio_voice);
				setIfPresent(params, "audioEmotion", p.audio_emotion);
				setIfPresent(params, "audioLanguage", p.audio_language);
				setIfPresent(params, "audioSpeed", p.audio_speed);
				setIfPresent(params, "audioVolume", p.audio_volume);
				setIfPresent(params, "audioPitch", p.audio_pitch);
				setIfPresent(params, "audioModel", p.audio_model);
				if (Object.keys(params).length === 0) {
					throw new Error("set_node_generation_params requires at least one parameter");
				}
				return withWriteSignal(
					await client.post("/agent/internal/set-node-generation-params", {
						sessionId: tc.sessionId,
						userId: tc.userId,
						nodeId: p.node_id,
						params,
					}),
					1,
				);
			},
		},
		{
			...write,
			name: "attach_refs",
			label: "挂引用",
			description:
				"Attach ordered canvas node ids (image-* / video-* / audio-*) as refs. Never pass sidebar chip keys (I1/I2/@I*). Use apply_sidebar_attachments for chips. Audio refs are first-class: audio generation reads them as reference audio (Seed-Audio reference_audio: 1-6 audio refs, each 2-30s, in ref order = @音频1, @音频2; a voice id shares the same 6-slot quota).",
			// ⭐ B-3 下沉（spec 2026-12-23-prompt-single-truth-design.md §4.1 / P1）：
			// 原 `canvas_daily_ops` 规则 21 前半句逐字迁入此处；registry 侧同量删除 ⇒ L6 下降。
			promptGuidelines: ["引用已有媒体节点用 attach_refs。"],
			parameters: Type.Object({
				node_id: Type.String({ description: "Target node id" }),
				ref_order: Type.Array(Type.String(), { description: "Ordered reference node ids" }),
			}),
			execute: async (_id, p: { node_id: string; ref_order: string[] }, _u, tc: LnkpiToolContext) => {
				return withWriteSignal(
					await client.post("/agent/internal/attach-refs", {
						sessionId: tc.sessionId,
						nodeId: p.node_id,
						refOrder: p.ref_order,
					}),
					1,
				);
			},
		},
		{
			...write,
			name: "propose_generation",
			label: "提议生成",
			executionMode: "sequential", // P1a（spec 2026-10-16）：同批写调用串行，见 P1b 捕获时序
			description:
				"Mark a media node pending user confirm for generation. Never calls run_*; wait for the user to confirm in the UI. " +
				"Audio inline params (optional, take precedence over node params and land on the node at propose time): " +
				"design uses roles/scripts/instruction, music uses caption/lyrics/instrumental, voice uses voice/emotion. " +
				"⚠️ design 类模型（综合音频）上游要求必须传 scripts（台词段）——歌词/台词务必经本参数随提议携带，" +
				"不要只写进节点正文或 prompt（上游会 400 'director or scripts is required'）。" +
				" delivery_plan (optional): structured delivery plan for a one-shot final-cut chain; only for video nodes. " +
				"It is the SSOT of 'what the user confirmed' (rendered as the execution receipt on the confirm card, and the " +
				"plan the server executes after confirmation). The server validates it field by field and rejects the whole " +
				"proposal if invalid — so send a complete plan or omit it; a half-filled plan only costs a retry.",
			parameters: Type.Object({
				node_id: Type.String({ description: "Canvas node id" }),
				kind: Type.Optional(Type.String({ description: "audio: voice | design | music" })),
				voice: Type.Optional(Type.String({ description: "audio voice: 音色 id" })),
				emotion: Type.Optional(Type.String({ description: "audio voice: 情绪" })),
				roles: Type.Optional(
					Type.Array(Type.Object({ role: Type.String(), voice: Type.String() }), {
						description: "audio design: 角色→音色表",
					}),
				),
				scripts: Type.Optional(
					Type.Array(
						Type.Object({
							role: Type.Optional(Type.String()),
							text: Type.String({ description: "台词；() 内为语气、[] 内为音效" }),
						}),
						{ description: "audio design: 脚本段（歌词/台词）；design 类模型必传" },
					),
				),
				instruction: Type.Optional(Type.String({ description: "audio design: 整体演绎指导（≤500 字）" })),
				caption: Type.Optional(Type.String({ description: "audio music: 风格描述" })),
				lyrics: Type.Optional(Type.String({ description: "audio music: 歌词（可空）" })),
			instrumental: Type.Optional(Type.Boolean({ description: "audio music: 纯音乐（无歌词）" })),
			task_type: Type.Optional(
				Type.String({
					description:
						"audio Seed-Audio 1.5 only (REQUIRED for that model): text_to_audio | reference_audio | reference_image | reference_video",
				}),
			),
			delivery_plan: Type.Optional(
				Type.Record(Type.String(), Type.Unknown(), {
					description:
						"成片交付计划（结构化 JSON 对象；仅视频节点用）。必填：version=1、kind='simple'|'complex'、" +
						"goal（一句话目标）、confirmKind='execution'|'plan'、repairPolicy='auto_then_ask'|'ask_only'、" +
						"clips[{role, durationSec(秒,>0), modelKey, nodeId(画布上已存在的视频节点 id，必填；" +
						"服务端不推导、不新建，缺失则整链 needs_repair 需用户修复), beats?(beat 分段文本数组 string[]：每项必须是一个字符串，禁写成对象数组或数字数组), refNodeIds?, " +
						"audio?: 'model' | 'none' | 'asset'（字符串枚举，禁写 true/false）}]、" +
						"timeline{title, sourceNodeIds[], export{fileName, resolution:'720p'|'1080p'|'2k'|'4k', " +
						"format:'mp4'|'mov', volume (number), muted (boolean), keepFullAudioTail (boolean)}}" +
						"（export 六个字段全必填，即使无音频也要写 volume/muted/keepFullAudioTail）、" +
						"budget 必填对象（可写 {}；estimatedCost?/estimatedSeconds? 可选）。" +
						"preflight 可省略（由服务端 A5 预检写入，不要自报通过）。" +
						`最小合法骨架（照抄再改值）：{"version":1,"kind":"simple","goal":"两条12秒成片","confirmKind":"execution","repairPolicy":"auto_then_ask","clips":[{"role":"shot1","durationSec":12,"modelKey":"agnes-video-2.5-flash","nodeId":"画布上真实的视频节点id","audio":"none","beats":["0-4s 运镜:固定缓慢推；画面:产品特写；文案:一句话卖点"]}],"timeline":{"title":"成片","sourceNodeIds":["画布上真实的视频节点id"],"export":{"fileName":"final.mp4","resolution":"1080p","format":"mp4","volume":1,"muted":true,"keepFullAudioTail":false}},"budget":{}}。`,
				}),
			),
		}),
			execute: async (
				id,
				p: {
					node_id: string;
					kind?: string;
					voice?: string;
					emotion?: string;
					roles?: Array<{ role: string; voice: string }>;
					scripts?: Array<{ role?: string; text: string }>;
					instruction?: string;
				caption?: string;
				lyrics?: string;
				instrumental?: boolean;
				task_type?: string;
				delivery_plan?: Record<string, unknown>;
			},
				onUpdate,
				tc: LnkpiToolContext,
				_invocation,
				context: Context,
			) => {
				if (!tc.userId) throw new Error("propose_generation requires userId in toolContext");
				// RB-D5（spec 2026-10-13-sidebar-ref-bind-invariant-design.md）：本轮侧栏图片计数随
				// body 上行；门禁 SSOT 在 Nest（localRefs 空 ⇒ confirmed:false missing_refs，不做状态转移）。
				const sidebarImageCount = (tc.attachments ?? []).filter((a) => a.mediaType === "image").length;
				// 内联生成参数（2026-11-03 民谣音乐事故）：只把调用方真的给了的字段装进
				// params 上行——缺省 = 沿用节点参数（存量调用逐字节不变）。Nest 侧在
				// propose 时把合法参数落到节点 data（audio* 字段），确认后的 start-* 自然读到。
				const params: Record<string, unknown> = {};
				for (const key of [
					"kind",
					"voice",
					"emotion",
					"roles",
					"scripts",
					"instruction",
					"caption",
					"lyrics",
					"instrumental",
					"task_type",
				] as const) {
					if (p[key] !== undefined) params[key] = p[key];
				}
			const hasParams = Object.keys(params).length > 0;
			const base = await client.post("/agent/internal/propose-generation", {
				sessionId: tc.sessionId,
				userId: tc.userId,
				nodeId: p.node_id,
				sidebarImageCount,
				...(hasParams ? { params } : {}),
				// A4a 交付计划：原样透传，**不在 runtime 本地校验/改写**——
				// 口径唯一持有者是 Nest（validateDeliveryPlan），runtime 无 @lnkpi/shared 依赖。
				...(p.delivery_plan !== undefined ? { deliveryPlan: p.delivery_plan } : {}),
			});
			// RB-D5 短路：Nest fail-closed ⇒ 不进阻塞等待，镜像同工具 not-confirmed 结果形状
			// （Ruling 1：withWriteSignal 会包出 {ok:true,data} 与 fail-closed 语义矛盾）。
			// D1（spec 2026-12-02-propose-gate-hardening-design §4.1）：判定放宽为**任意**
			// confirmed === false——生产实证（EP 会话 cmx4a7qh，2026-12-02）：旧代码只认
			// reason==='missing_refs'，其余门禁短路（missing_object_slot_section 等）漏进
			// 4 秒阻塞确认窗 → waiting_user 卡照发 → 轮询见 draft×2 → 误判「用户取消」。
			const gate = (base ?? null) as {
				confirmed?: unknown
				reason?: unknown
				message?: unknown
				/** spec 2026-12-08-bible-knife §2 刀 2：拒绝时的节点真实状态（Nest 侧回传）。 */
				nodeStatus?: unknown
				/** spec 2026-12-08-bible-knife §2 刀 2：是否真的存在待确认卡（Nest 侧回传）。 */
				pendingConfirmExists?: unknown
			} | null;
			if (gate && gate.confirmed === false) {
				const reason =
					typeof gate.reason === "string" && gate.reason ? gate.reason : "gate_rejected";
				// missing_refs 保留专属观测（RB-D9 sidebar_ref_bind short_circuit + 计数）
				if (reason === "missing_refs") {
					// P2 结算归因：短路也是一次 propose 结算（分母不失真）
					onProposeOutcome?.("missing_refs", false);
					// RB-D9（#407）：门禁短路 = 一条 sidebar_ref_bind 的 short_circuit 观测 + 一次 missing_refs 短路累计
					onSidebarRefBind?.("short_circuit");
					onProposeMissingRefs?.();
						const message =
							typeof gate.message === "string" && gate.message
								? gate.message
								: "参考图未绑定成功，请重试 apply_sidebar_attachments，或请用户在画布上手动添加参考图";
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({ ok: false, confirmed: false, reason: "missing_refs", message }),
								},
							],
							details: {
								ok: false,
								confirmed: false,
								_signal: { status: "failed", retryable: false, errorCode: "missing_refs" },
							},
						};
				}
				// 通用门禁短路（D1 根治）：结构化透传 reason/message 给模型自纠，绝不发
				// waiting_user、绝不进阻塞窗。same-args 重试无意义（须先改 prompt/参考）⇒ retryable:false。
				onProposeOutcome?.(reason, false);
				const gateMessage =
					typeof gate.message === "string" && gate.message
						? gate.message
						: "生成门禁拒绝了本次提议（prompt/参考不满足契约），未向用户弹出确认卡；请按上述原因修正节点内容后重试 propose_generation。";
				// spec 2026-12-08-bible-knife §2 刀 2（根因 D「虚假承诺」）：
				// 生产实证 S2——提议被门禁拒绝、节点仍是 draft、**没有任何确认卡**，
				// 但模型仍对用户宣称「生成确认卡此刻挂在画布上」。
				// 修法：把**服务端事实**（节点真实状态 + 是否真有 pending_confirm）原样透传，
				// 并在工具结果里明写「没有确认卡」——模型据此如实汇报，
				// 而不是凭空宣称（虚构承诺 = 用户侧最严重的失败形态）。
				const nodeStatus =
					typeof gate.nodeStatus === "string" && gate.nodeStatus ? gate.nodeStatus : undefined;
				const pendingConfirmExists = gate.pendingConfirmExists === true;
				const facts = {
					nodeStatus: nodeStatus ?? "unknown",
					pendingConfirmExists,
				};
				const honestyNote = pendingConfirmExists
					? `画布上存在待确认卡（nodeStatus=${facts.nodeStatus}）。`
					: `本次提议**未生效**：画布上**没有**待确认卡（nodeStatus=${facts.nodeStatus}）。请如实告诉用户「提议未生效 + 原因 + 下一步」，禁止宣称确认卡已挂上、禁止宣称已生成。`;
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								ok: false,
								confirmed: false,
								reason,
								message: gateMessage,
								...facts,
								note: honestyNote,
							}),
						},
					],
					details: {
						ok: false,
						confirmed: false,
						...facts,
						_signal: { status: "failed", retryable: false, errorCode: reason },
					},
				};
			}
				// P1-D（spec 2026-11-02-p1d-approval-tiering-design §3.2）：服务端 auto-approve
				// 短路——Nest 已判 tier 并直调 start-*（节点已 generating），工具不进阻塞
				// 等待/轮询；返回形态与 B-5 off 非阻塞路径一致（withWriteSignal）。
				// 判定严格双条件：autoApproved === true 且 status === 'generating'。
				const autoApproved = (base ?? null) as { status?: unknown; autoApproved?: unknown } | null;
				if (autoApproved && autoApproved.autoApproved === true && autoApproved.status === "generating") {
					// P2 结算归因：auto 也是一次 propose 结算（分母不失真）
					onProposeOutcome?.("auto_approved", true);
					return withWriteSignal(base, 1);
				}
				// B-5 off（或无 registry）→ 旧行为逐字节保留（spec §8 回退纪律）
				if (!registry || !askUserBlocking()) {
					// P2 结算归因：非阻塞路径也是一次 propose 结算（不记会使 outcome 分布的分母失真）
					onProposeOutcome?.("nonblocking", false);
					return withWriteSignal(base, 1);
				}

			// 阻塞确认：registry 挂 pending（供 /pending 查询与 abort 联动），双臂 race——
			// ① 轮询画布 SSOT（缺省 2s 间隔，spec §4.2）；
			// ② registry resolution：**answered = 前端显式确认**（/answers，2026-10-06 接上）/
			//    aborted = 中止 / timer→timeout。
			// meta.nodeId：随 waiting_user 事件下发，前端据此渲染「定位节点」入口（等待可见化，2026-10-01）
			// ⚠️ answered 必须映射成 confirmed，不能再落到 timeout 分支（修 2026-10-06 生产事故：
			//    用户点画布生成 → 前端 /answers 已 resolve，却被回「未在时限内确认」）。
			//    它是**唯一不依赖 SSOT 时序**的确认路径；轮询退化为兜底（画布侧直接生成、无 /answers 时）。
			// ⭐ 提议时刻动作前置下发（spec 2026-12-12-delivery-receipt-render-truth-probe-design
			// §4 方案 A）：阻塞分支的最终 details.actions 会被 liveActions 覆盖（见下方 stale 免疫段）
			// ⇒ 提议时刻那条带 deliveryPlan 的 update_node **从未下发** ⇒ 前端 store 永不含 deliveryPlan
			// ⇒ 提议卡上的「执行收据」按 fail-closed **正确地**不渲染 ⇒ 用户在确认前看不到条数/时长/分镜表
			//   （one-confirm-video-chain FR-2 落空；生产实证：手动刷新页面后收据才出现）。
			// 修法（零新增通道）：进阻塞等待**之前**经既有 B-6 onUpdate 通道下发一次 base.actions
			//   ⇒ tool_execution_update ⇒ Nest extractCanvasActions 的 update 分支读 partialResult.details.actions
			//   ⇒ 派生 canvas_action ⇒ 前端 @canvas-actions ⇒ mergeNodeData 键级 merge（幂等）。
			// 时机要点：此刻节点尚未被用户确认，pending_confirm 是**真实状态**而非陈旧回灌
			//   ⇒ 不违反下方 stale 免疫段「提议时刻 pending_confirm 动作绝不透传」的胶囊残留禁令
			//   （该禁令针对的是对**已终态节点**的回灌，由 mergeNodeData 守卫 1/2 兜底）。
			// 只下发 base.actions（提议时刻快照）；liveActions（start 时刻 generating 快照）语义不动。
			const proposeActions = extractActions(base);
			if (proposeActions.length > 0) {
				try {
					onUpdate?.({
						content: [{ type: "text", text: JSON.stringify({ status: "proposed", nodeId: p.node_id }) }],
						details: { ok: true, actions: proposeActions },
					});
				} catch {
					/* 进度上报绝不在工具主链路上炸（progress-ticker 同纪律） */
				}
			}
			const wait = registry.waitForUser(tc.sessionId, id, "propose_generation", askUserTimeoutMs(), {
				nodeId: p.node_id,
			});
				const POLL_MS = opts.pollMs ?? 2_000;
				let settled = false; // race 收尾后让落败的轮询臂退出，防 30min timeout 后仍在空转
				// 2026-10-13 虚假确认修复（会话 cmv51vwpu0008p801hxaxcf8m）：
				// 旧逻辑把**任何**非 pending/draft 状态当「已确认自起生成」——而 completed/error 是
				// **旧生成的合法终态**，前端 stale 全量 PUT 把 pending_confirm 盖回 completed 时
				// 轮询首读即虚假 confirmed（零生成，模型却被告知「生成已由画布启动」）。
				// 修法：轮询臂只认**正证据**（见下），终态本身永远没有 confirmed 表决权。
				// 先快照 propose 时刻的生成指纹，用于判定「是否有**新**生成启动」。
				let snapRecordId: string | undefined;
				let snapStartedAtMs = 0;
				try {
					const snap = (await client.post("/agent/internal/get-node", {
						sessionId: tc.sessionId,
						nodeId: p.node_id,
					})) as { data?: { generationRecordId?: unknown; generationStartedAt?: unknown } } | null;
					snapRecordId = typeof snap?.data?.generationRecordId === "string" ? snap.data.generationRecordId : undefined;
					const t = Date.parse(String(snap?.data?.generationStartedAt ?? ""));
					snapStartedAtMs = Number.isFinite(t) ? t : 0;
				} catch {
					// 快照 best-effort：失败则退化为仅 status 正证据（generating），不阻断主流程
				}
				const confirmResult = (async (): Promise<{ confirmed: boolean; reason?: string }> => {
					// Finding 2：draft 稳定性启发式——前端取消（clear-propose）节点停在 draft，
					// 确认则 draft→generating；连续 ≥2 次轮询仍 draft → 用户拒绝（fail-closed）。
					let draftStreak = 0;
					// Finding 3：瞬时错误容忍——连续 ≤3 次 get-node 失败继续轮询，成功查询重置。
					let errorStreak = 0;
					for (;;) {
						if (settled) return { confirmed: false, reason: "aborted" }; // 不会被消费
						context?.abortSignal?.throwIfAborted();
						await new Promise((r) => setTimeout(r, POLL_MS));
						try {
							const node = await client.post("/agent/internal/get-node", {
								sessionId: tc.sessionId,
								nodeId: p.node_id,
							});
							errorStreak = 0;
							const data = (node as {
								data?: { status?: unknown; generationRecordId?: unknown; generationStartedAt?: unknown };
							} | null)?.data;
							const status = data?.status;
							if (status === "pending_confirm") {
								draftStreak = 0; // 仍在待确认（用户已确认/未动，语义见 spec §4.2）
								continue;
							}
							if (status === "draft") {
								draftStreak++;
								if (draftStreak >= 2) return { confirmed: false, reason: "rejected" }; // 取消：clear-propose 停在 draft
								continue;
							}
							draftStreak = 0;
							// 正证据（任一）：① in-flight 状态；② generationRecordId 相对快照变化
							// （cuid 服务端签发，无浏览器/容器时钟偏差问题）；③ generationStartedAt 相对
							// 快照前进（相对比较，对时钟偏差稳健；快照无值时任何非空值都算新）。
							const recId = typeof data?.generationRecordId === "string" ? data.generationRecordId : undefined;
							const startedAtMs = Date.parse(String(data?.generationStartedAt ?? ""));
							const recChanged = !!recId && recId !== snapRecordId;
							const startedFresh = Number.isFinite(startedAtMs) && startedAtMs > snapStartedAtMs;
							if (status === "generating" || status === "fallback_pending") {
								return { confirmed: true, reason: String(status) };
							}
							if (recChanged) return { confirmed: true, reason: "new_record" };
							if (startedFresh) return { confirmed: true, reason: "new_generation" };
							// 终态（completed/error/failed 等）但无新生成证据 = 旧状态残留或被 stale
							// 覆盖（2026-10-12 事故形态）⇒ fail-closed，绝不出 confirmed。
							return { confirmed: false, reason: `stale_status:${String(status ?? "unknown")}` };
						} catch (err) {
							// 404 = 节点确定性消失（用户删除/取消）→ 立即 gone，不走容忍
							// （404 再等多久都不会回来，fail-closed 时序恢复首轮即决）
							if (err instanceof NestToolError && err.kind === "http" && err.status === 404) {
								return { confirmed: false, reason: "gone" };
							}
							// 其余查询失败 → 容忍瞬时错误（网络抖动/5xx）；连续超过 3 次视为用户拒绝（fail-closed 不出图）
							errorStreak++;
							if (errorStreak <= 3) continue;
							return { confirmed: false, reason: "gone" };
						}
					}
				})();
			const outcome = await Promise.race([
				confirmResult,
				wait.then((r) =>
					r.status === "answered"
						? // 审核回路：带修改意见的答复不是授权（意见≠授权），结算为 revise 交模型下一轮重提。
							r.note
							? { confirmed: false, reason: "revise", note: r.note }
							: { confirmed: true, reason: "answered" }
						: r.status === "aborted"
							? // §17.8：decline 携带的批注意见随 outcome 透传给 tool_result 文案（防抢跑）。
								{ confirmed: false, reason: "aborted", note: r.note }
							: { confirmed: false, reason: "timeout" },
				),
			]);
				settled = true;
				// P2 结算归因（spec 2026-10-13 §2）：race 收敛单点，恰好一条观测。
				// stale_status:<status> 的 label 归一在 Metrics.observeProposeOutcome 内做，
				// 这里透传原始 reason（模型可见文本不变）。
				onProposeOutcome?.(outcome.reason ?? "unknown", outcome.confirmed);
				// 收尾清理（另一臂未 settle 也无妨：cancel 即清）。
				// ⚠️ 语义：确认成功必须按 answered 上报，否则 waiting_user 的 resolved 会误报 aborted
				// （生产实证 2026-10-01：画布确认成功却广播 reason=aborted，与 tool_result confirmed:true 矛盾）。
				registry.cancel(
					tc.sessionId,
					id,
					outcome.confirmed ? { status: "answered", answers: {} } : { status: "aborted" },
				);
				if (!outcome.confirmed) {
					// ⚠️ race 联合里 confirmResult 臂的 reason 是宽 string，字面比较判别不出
					// aborted 臂 ⇒ 用 `in` 窄化（note 仅声明在 aborted 映射臂上）。
					const reviewNote =
						(outcome.reason === "aborted" || outcome.reason === "revise") && "note" in outcome
							? (outcome as { note?: string }).note
							: undefined;
					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								ok: false,
								confirmed: false,
								reason: outcome.reason,
								...(outcome.reason === "revise" && reviewNote ? { feedback: reviewNote } : {}),
								message:
									// A2（2026-11-02 老黄牛死循环护栏 RCA v2 §4-A2）：timeout = 终局（LangGraph
									// HITL 纪律：超时必须有终局行为，绝不「超时=再试」）。旧文案「请等待用户
									// 后续指示」+ _signal「调整参数后重试」正是事故循环燃料（模型照办重提议
									// ×5，args 恒 {node_id} 无参可调）。
									outcome.reason === "timeout"
										? "用户未在时限内确认。不要再次 propose_generation：结束本轮，等待用户指示（用户可能稍后确认提议卡、在画布上操作或回复新消息）。"
									: outcome.reason === "revise"
										? `用户提出了修改意见：${reviewNote}。请下一轮修改参数后重新调用 propose_generation 征求确认；本轮不要执行 run_*，也不要重复提交相同的提议。`
									: outcome.reason === "aborted"
										? // §17.8（2026-10-27）：批注流锚带回 ⇒ decline 携带批注意见，
											// 明说「反馈正从对话发来」，防模型抢在截图到达前凭空重提议。
											reviewNote
											? `用户已拒绝本次提议（批注模式）。批注意见：${reviewNote}。带标记的批注截图正从对话发来，请等待用户消息后再修改提示词并重新提议，不要在收到用户消息前盲目重试。`
											: "用户已中止。"
											: outcome.reason?.startsWith("stale_status:")
												// 2026-10-12 事故形态：状态被 stale 覆盖回旧终态，零生成。
												// 必须明说「未启动」，禁止模型复述「正在出图」。
												// A2：旧文案的「重新提议」指令是死循环文本诱导源（RCA v2 R3），
												// 改为终局引导；重提议闸由 propose-gate latch 兜底。
												? `未检测到生成启动（节点状态为 ${outcome.reason.slice("stale_status:".length)} 但无新生成证据），不要声称正在出图或已启动生成，不要执行 run_*；请等待用户在画布节点上确认或回复指示，不要再次 propose_generation。`
												// rejected 是**推断**（SSOT 连续两次停 draft）而非事实，文案不得替用户
												// 下定论：2026-10-06 生产事故里用户点了生成，模型却照此复述「用户取消了生成确认」。
												: "未检测到该节点的生成确认（节点已回到草稿状态），不要执行 run_*；请先向用户确认是继续生成还是调整参数，不要断定用户已取消。",
							}),
						}],
						// P1 golden case ②（spec §6）：缺 confirmed 是本地域事实——工具自己知道
						// 同参重试无意义（§5 retryable:false），reason 进 errorCode；partial =
						// 提议未完成但无破坏性。gate 契约键 ok/confirmed 原样保留（只增不改）。
						details: {
							ok: false,
							confirmed: false,
							...(outcome.reason === "revise" && reviewNote ? { feedback: reviewNote } : {}),
							_signal: { status: "partial", retryable: false, errorCode: outcome.reason },
						},
					};
				}
				// ⭐ P0-1 确认即启动（规格 2026-10-30-propose-confirm-execution-unity §5）：
				// 执行权收编服务端。confirmed（answered / 画布自起兜底）后由 runtime 直调 Nest
				// **既有**内部生成端点（与 run_* 工具同一执行入口，不新增端点）。2026-10-29 生产
				// 事故根因即「确认后无人启动生成」——内联卡只 POST /answers，前端又已不再自起，
				// runtime 空轮询 13 分钟等一个自己没启动的任务。启动失败必须如实报错（fail 信号），
				// 绝不装「生成中」。
				// ⭐ P1-B job 化（spec 2026-11-01-p1b-generation-job-design §4.1）：确认成功后
				// 直调 Nest start-*（四类统一入口），**即返 job handle**——回合在此收口，生成在
				// Nest 异步执行；终态由 Nest 写 SSOT + 结算点直发 notify-generation（reaper 5min
				// 兜底），模型经 lane followUp 注入获知结果（P1-A 同形态）。runtime 侧 13min
				// 持轮等待臂 / wait-*-generation 挂住 / 终态 terminalActions 广播 / capMs 全部退役。
				// 保留：SSOT 正证据确认臂（上方 race——画布自起且无 /answers 时的唯一确认路径，
				// 2026-10-06 事故防线）与启动失败 fail 信号（P0-1 语义：绝不装「生成中」）。
				let startedRecordId: string | undefined;
				let liveActions: Record<string, unknown>[] = [];
				try {
				// 节点类型取 propose-generation 返回的 summary（Nest 侧已算好，不二次 get-node
				// ——二次读会吃掉测试与生产的轮询序列，summary.type 是既有字段）。
				// P1-B B6（spec §4.1 幂等/epoch）：start 请求原样带回 propose 时的
				// proposalEpoch，Nest 校验不等 ⇒ 409（撤回重提后迟到确认被拒）。
				// run_* 工具无 propose 上下文 ⇒ 不带（Nest 缺省跳过校验，兼容面）。
				const baseInfo = (base ?? null) as {
					summary?: { type?: unknown; audioKind?: unknown; proposalEpoch?: unknown };
				} | null;
				// D2（spec 2026-12-02-propose-gate-hardening-design §4.2）：`??"image"` 兜底已退役。
				// 生产实证（EP 会话 cmx4a7qh，2026-12-02）：门禁短路响应无 summary ⇒ 兜底 image
				// 把 video 节点派发成 start-image-generation（PNG 假视频）。summary.type 合法时
				// 直用（现行为零改动）；缺失/未知时按 get-node 节点真实 type 二次确认；仍不可解析
				// ⇒ fail-closed（started:false，绝不猜 image、绝不调 start-*）。
				const KNOWN_START_TYPES = ["video", "text", "audio", "image"];
				let nodeType: string | undefined;
				const summaryType = baseInfo?.summary?.type;
				if (typeof summaryType === "string" && KNOWN_START_TYPES.includes(summaryType)) {
					nodeType = summaryType;
				}
				if (!nodeType) {
					try {
						const fallbackNode = (await client.post("/agent/internal/get-node", {
							sessionId: tc.sessionId,
							nodeId: p.node_id,
						})) as { type?: unknown } | null;
						const t = typeof fallbackNode?.type === "string" ? fallbackNode.type : "";
						if (KNOWN_START_TYPES.includes(t)) nodeType = t;
					} catch {
						/* 读不回节点 ⇒ 落到下方 fail-closed */
					}
				}
				if (!nodeType) {
					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								ok: false,
								confirmed: true,
								started: false,
								message:
									"生成确认已收到，但无法确定节点类型（propose 响应与节点数据均无合法 type），生成未启动。请如实告知用户生成未能启动，不要声称正在出图；向用户说明情况并等待用户指示，不要对该节点调用 run_*。",
							}),
						}],
						details: {
							ok: false,
							confirmed: true,
							started: false,
							_signal: { status: "failed", retryable: false, errorCode: "start_type_unresolved" },
						},
					};
				}
				const startEndpoint =
					nodeType === "video" ? "/agent/internal/start-video-generation"
					: nodeType === "text" ? "/agent/internal/start-text-generation"
					: nodeType === "audio" ? "/agent/internal/start-audio-generation"
					: "/agent/internal/start-image-generation";
					const startRes = (await client.post(
						startEndpoint,
						{
							sessionId: tc.sessionId,
							userId: tc.userId,
							nodeId: p.node_id,
							...(nodeType === "audio" && typeof baseInfo?.summary?.audioKind === "string"
								? { kind: baseInfo.summary.audioKind }
								: {}),
							...(typeof baseInfo?.summary?.proposalEpoch === "number" &&
							Number.isFinite(baseInfo.summary.proposalEpoch)
								? { proposalEpoch: baseInfo.summary.proposalEpoch }
								: {}),
						},
						{ signal: context?.abortSignal ?? undefined },
					)) as { generationRecordId?: unknown };
					startedRecordId =
						typeof startRes?.generationRecordId === "string" && startRes.generationRecordId
							? startRes.generationRecordId
							: undefined;
					// ⭐ A4b：确认成功后启动**交付执行事务**（服务端以计划驱动）。
					// ⚠️ **只在确认臂里调用**（本分支的前提就是 outcome.confirmed === true）
					// ⇒ 未确认绝不建事务（AC-B5 的反面：不绕过「用户确认的到底是什么」）。
					// ⚠️ **只在视频节点上启动**：交付计划只属成片视频节点（A4a 的写侧约束）。
					// ⚠️ **失败不炸主链**：事务启动失败（最常见 = 节点没有合法计划 ⇒ fail-closed）
					// 不得让已成功的生成启动变成失败 ⇒ 记 warn 并继续。
					if (nodeType === "video") {
						try {
							await client.post("/agent/internal/delivery-execution/start", {
								sessionId: tc.sessionId,
								userId: tc.userId,
								nodeId: p.node_id,
							});
						} catch (err) {
							console.warn(
								`[delivery-execution] 启动执行事务失败（不影响已启动的生成）：${err instanceof Error ? err.message : String(err)}`,
							);
						}
					}
					// ⭐ 生成中 live 上画布（2026-10-31 蓝色小汽车生产实证，保留）：start 响应的
					// started actions（generating + generationRecordId）立即经 B-6 onUpdate 通道
					// 下发全量快照；缺 actions（旧 Nest）时按 Nest startImageGeneration.started
					// 同形状现造。终态动作不再由 runtime 广播（写者收归 Nest，§4.3-①）。
					const startedLiveActions = extractActions(startRes);
					liveActions = startedLiveActions.length
						? startedLiveActions
						: [{
								type: "update_node",
								payload: {
									id: p.node_id,
									data: {
										status: "generating",
										...(startedRecordId ? { generationRecordId: startedRecordId } : {}),
									},
								},
							}];
					try {
						onUpdate?.({
							content: [{ type: "text", text: JSON.stringify({ status: "generating", nodeId: p.node_id }) }],
							details: { ok: true, actions: liveActions },
						});
					} catch {
						/* 进度上报绝不在工具主链路上炸（progress-ticker 同纪律） */
					}
				} catch (err) {
					// 用户中止（composer 停止）≠ 启动失败：保持上游 abort 语义（与原等待臂同形）。
					context?.abortSignal?.throwIfAborted();
					const detail = err instanceof Error ? err.message : "unknown";
					return {
						content: [{
							type: "text",
							text: JSON.stringify({
								ok: false,
								confirmed: true,
								started: false,
								message: `生成确认已收到，但服务端启动生成失败：${detail}。请如实告知用户生成未能启动，不要声称正在出图；向用户说明情况并等待用户指示，不要自行重试 propose_generation。`,
							}),
						}],
						details: {
							ok: false,
							confirmed: true,
							started: false,
							_signal: { status: "failed", retryable: true, errorCode: "generation_start_failed" },
						},
					};
				}
				// ⭐ stale 动作免疫（2026-10-31 黑猩猩/奶牛生产实证，保留）：details.actions 只携带
				// start 时刻的新鲜 generating 快照——base 里的提议时刻 pending_confirm 动作绝不
				// 透传，否则已完成节点被重新打回待确认（胶囊残留根治）。终态呈现走 Nest 广播/对账。
				const baseWrapped = withWriteSignal(base, 1);
				const withActions = {
					...baseWrapped,
					details: { ...baseWrapped.details, actions: liveActions },
				};
				return {
					...withActions,
					details: {
						...withActions.details,
						confirmed: true,
						reason: outcome.reason,
						started: true,
						generation: { status: "started", recordId: startedRecordId } as const,
					},
					content: [{
						type: "text",
						// Finding 1（保留）：前端画布确认会清 pending_confirm 并自起生成 →
						// 文案不得诱导模型调用 run_*（gate runs===0 + SSOT 拦截不变）。
						text: JSON.stringify({
							ok: true,
							confirmed: true,
							started: true,
							reason: outcome.reason,
							generationRecordId: startedRecordId,
							message: "生成已启动，画布节点会自动更新；完成后我会向用户简报结果。不要声称已完成，也不要对该节点调用 run_*。",
						}),
					}],
				};
			},
		},
		{
			...write,
			name: "apply_sidebar_attachments",
			label: "落侧栏附件",
			description:
				"Write sidebar chip attachments onto canvas nodes as localRefs (default). mentioned_keys are I1/I2 chip keys, not canvas image-* ids. attachments may be omitted; falls back to this-turn sidebar attachments from the conversation context.",
			prepareArguments: sanitizeSidebarAttachmentsArg,
			parameters: Type.Object({
				node_ids: Type.Array(Type.String(), { description: "Target canvas node ids" }),
				attachments: Type.Optional(
					Type.Array(Type.Object({}, { additionalProperties: true }), {
						description: "Sidebar attachment payloads; omit to use this-turn sidebar attachments",
					}),
				),
				ref_order: Type.Optional(Type.Array(Type.String(), { description: "Attachment id order" })),
				mode: Type.Optional(Type.String({ default: "localRefs", description: "localRefs or attach_edges" })),
				mentioned_keys: Type.Optional(
					Type.Array(Type.String(), {
						description: "Sidebar chip keys such as I1/I2, never canvas image-* ids",
					}),
				),
			}),
			execute: async (
				_id,
				p: {
					node_ids: string[];
					attachments?: Record<string, unknown>[];
					ref_order?: string[];
					mode?: string;
					mentioned_keys?: string[];
				},
				_u,
				tc: LnkpiToolContext,
			) => {
				// harness 不应用 TypeBox default（I-1）：mode 缺省必须在运行时兜底，否则 Nest DTO 必填 400。
				const mode = p.mode || "localRefs";
				// 对齐老链路 fallback：显式空数组同样回落本轮侧栏（M-1）；两层皆空短路（不打 Nest、不计熔断）。
				const attachments = p.attachments?.length ? p.attachments : tc.attachments;
				if (!attachments || attachments.length === 0) {
					return textRaw({ ok: false, error: "没有侧栏附件" });
				}
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					nodeIds: p.node_ids,
					attachments,
					refOrder: p.ref_order ?? tc.refOrder ?? [],
					mode,
				};
			const mentioned = p.mentioned_keys ?? tc.mentionedKeys;
			if (mentioned && mentioned.length > 0) body.mentionedKeys = mentioned;
			const usedPlatformFill = !p.attachments?.length;
			let result: Awaited<ReturnType<typeof withWriteSignal>>;
			try {
				result = withWriteSignal(
					await client.post("/agent/internal/apply-sidebar-attachments", body),
					p.node_ids.length,
				);
			} catch (err) {
				// RB-D9（#407）：apply 链路 outcome 观测。无侧栏附件（上文已 textRaw 早退，根本不打 Nest）不计——属用户侧无图，非链路失败。
				if (err instanceof NestToolError && err.status === 400) {
					onSidebarRefBind?.("invalid_params");
					onNestZodReject?.("apply-sidebar-attachments");
				} else {
					onSidebarRefBind?.("upstream_error");
				}
				throw err;
			}
			// RB-D9：apply POST 成功 = 一条 sidebar_ref_bind 的 ok 观测
			onSidebarRefBind?.("ok");
			// RB-D2 对账：平台填充路径必须声明实际挂载来源（省略参数与消毒删除都落到本分支）。
			if (usedPlatformFill) {
				const ids = (tc.attachments ?? [])
					.map((a) => (typeof (a as { id?: unknown }).id === "string" ? (a as { id: string }).id : ""))
					.filter(Boolean)
					.join(", ");
				const note = `📎 参考图来源：本轮侧栏附件${ids ? `（${ids}）` : ""}，由平台填充并挂载。`;
				const content: Array<{ type: "text"; text: string }> = [...result.content, { type: "text", text: note }];
				return { ...result, content } as typeof result;
			}
			return result;
			},
		},
		{
			...write,
			name: "apply_asset_to_node",
			label: "落资产到节点",
			description: "Apply a user or public asset URL to a compatible canvas node",
			parameters: Type.Object({
				node_id: Type.String({ description: "Target canvas node id" }),
				asset_id: Type.String({ description: "User or public asset id" }),
				source: Type.String({ description: "user or public" }),
			}),
			execute: async (
				_id,
				p: { node_id: string; asset_id: string; source: string },
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("apply_asset_to_node requires userId in toolContext");
				return withWriteSignal(
					await client.post("/agent/internal/apply-asset-to-node", {
						sessionId: tc.sessionId,
						userId: tc.userId,
						nodeId: p.node_id,
						assetId: p.asset_id,
						source: p.source,
					}),
					1,
				);
			},
		},
		{
			...write,
			name: "save_node_to_asset_library",
			label: "存入资产库",
			description: "Save a canvas node's media URL to the user asset library",
			parameters: Type.Object({
				node_id: Type.String({ description: "Canvas node with media to save" }),
				label: Type.Optional(Type.String({ description: "Optional asset label override" })),
			}),
			execute: async (_id, p: { node_id: string; label?: string }, _u, tc: LnkpiToolContext) => {
				if (!tc.userId) throw new Error("save_node_to_asset_library requires userId in toolContext");
				const body: Record<string, unknown> = { sessionId: tc.sessionId, userId: tc.userId, nodeId: p.node_id };
				setIfPresent(body, "label", p.label);
				return withWriteSignal(await client.post("/agent/internal/save-node-to-asset-library", body), 1);
			},
		},
		{
			...write,
			name: "duplicate_node",
			label: "复制节点",
			description:
				"Duplicate canvas node(s). Default: copy nodes only, no edges. Use node_ids for multi-select. Set include_upstream=true to reuse existing upstream nodes and connect them to the copies via inbound edges (edges only, upstream nodes are not duplicated).",
			parameters: Type.Object({
				node_id: Type.Optional(Type.String({ description: "Single seed node id" })),
				node_ids: Type.Optional(Type.Array(Type.String(), { description: "Multi-select subgraph ids" })),
				include_upstream: Type.Optional(
					Type.Boolean({
						description:
							"Single-node mode: reuse existing upstream nodes and connect them to the copy via inbound edges (upstream nodes are not duplicated)",
					}),
				),
			}),
			execute: async (
				_id,
				p: { node_id?: string; node_ids?: string[]; include_upstream?: boolean },
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("duplicate_node requires userId in toolContext");
				const body: Record<string, unknown> = { sessionId: tc.sessionId, userId: tc.userId };
				setIfPresent(body, "nodeId", p.node_id);
				if (p.node_ids && p.node_ids.length > 0) body.nodeIds = p.node_ids;
				if (p.include_upstream === true) body.includeUpstream = true;
				return withWriteSignal(await client.post("/agent/internal/duplicate-node", body), p.node_ids?.length ?? 1);
			},
		},
		{
			...write,
			name: "upload_media_to_canvas",
			label: "上传媒体",
			description: "Add a media node from a public URL",
			parameters: Type.Object({
				url: Type.String({ description: "Public media URL to attach" }),
				media_type: Type.String({ description: "image, video, or audio" }),
				title: Type.Optional(Type.String({ description: "Optional node title" })),
			}),
			execute: async (
				_id,
				p: { url: string; media_type: string; title?: string },
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("upload_media_to_canvas requires userId in toolContext");
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					url: p.url,
					mediaType: p.media_type,
				};
				setIfPresent(body, "title", p.title);
				return withWriteSignal(await client.post("/agent/internal/upload-media-to-canvas", body), 1);
			},
		},
		{
			...write,
			name: "grid_slice_image",
			label: "切图",
			description:
				"Equal-split an image into cols×rows tiles and return uploaded URLs. Does NOT write to canvas. Requires source_url or node_id (prefer source_url when both).",
			parameters: Type.Object({
				cols: Type.Number({ description: "Grid column count" }),
				rows: Type.Number({ description: "Grid row count" }),
				source_url: Type.Optional(
					Type.String({ description: "Image URL to slice; preferred over node_id when both are set" }),
				),
				node_id: Type.Optional(
					Type.String({
						description: "Canvas image node id; reads data.url from the session when source_url is omitted",
					}),
				),
			}),
			execute: async (
				_id,
				p: { cols: number; rows: number; source_url?: string; node_id?: string },
				_u,
				tc: LnkpiToolContext,
			) => {
				if (!tc.userId) throw new Error("grid_slice_image requires userId in toolContext");
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					cols: p.cols,
					rows: p.rows,
				};
				setIfPresent(body, "sourceUrl", p.source_url);
				setIfPresent(body, "nodeId", p.node_id);
				return withWriteSignal(await client.post("/agent/internal/grid-slice-image", body), p.cols * p.rows);
			},
		},
		{
			tier: "graph_batch",
			name: "connect_nodes",
			label: "连节点",
			description: `Connect canvas nodes with directed edges (max ${CONNECT_NODES_MAX_EDGES} edges per call). ` +
				"Endpoints must be existing node ids; self-loops and cycles are rejected server-side (fail-closed); " +
				"duplicate same-direction edges are skipped idempotently.",
			parameters: Type.Object({
				edges: Type.Array(
					Type.Object({
						source: Type.String({ description: "source node id" }),
						target: Type.String({ description: "target node id" }),
					}),
					{ description: "Directed edges as source/target node ids" },
				),
			}),
			execute: async (_id, p: { edges: Array<{ source: string; target: string }> }, _u, tc: LnkpiToolContext) => {
				if (p.edges.length > CONNECT_NODES_MAX_EDGES) {
					throw new Error(
						`connect_nodes accepts at most ${CONNECT_NODES_MAX_EDGES} edges per call (got ${p.edges.length})`,
					);
				}
				return withWriteSignal(await client.post("/agent/internal/connect-nodes", { sessionId: tc.sessionId, edges: p.edges }), p.edges.length);
			},
		},
		{
			tier: "graph_batch",
			name: "create_nodes_batch",
			label: "批量建节点",
			description:
				`Create multiple canvas nodes in one atomic call (draft only, max ${CREATE_NODES_BATCH_MAX_NODES} nodes + ${CREATE_NODES_BATCH_MAX_EDGES} edges per call). ` +
				"Edges reference nodes in the same batch by their key, or existing nodes by id. " +
				"Self-loops and cycles in edges are rejected server-side (fail-closed); duplicate same-direction edges are skipped idempotently. " +
				"Nodes are placed server-side (no coordinates accepted) and laid out in a tidy chain. " +
				"Does NOT start generation: call propose_generation per node afterwards.",
			// ⭐ B-3 下沉（spec 2026-12-23-prompt-single-truth-design.md §4.1 / P1）：
			// 原 `canvas_daily_ops` 规则 23 逐字迁入此处；registry 侧同量删除 ⇒ L6 下降。
			promptGuidelines: ["多节点用 create_nodes_batch。"],
			parameters: Type.Object({
				items: Type.Array(
					Type.Object({
						key: Type.String({ description: "Batch-local unique id used to reference this node in edges" }),
						type: Type.String({ description: "Node type: image | video | text | audio" }),
						prompt: Type.String({ description: "Node prompt (required)" }),
						title: Type.Optional(Type.String({ description: "Node title (defaults to prompt)" })),
						format: Type.Optional(
							Type.Union(
								TEXT_NODE_FORMATS.map((f) => Type.Literal(f)),
								{
									description:
										"Optional content format: 'html' for webpage / interactive artifacts (then call load_skill('html-craft') before writing content via set_node_text).",
								},
							),
						),
					}),
					{ description: `Nodes to create (max ${CREATE_NODES_BATCH_MAX_NODES})` },
				),
				edges: Type.Optional(
					Type.Array(
						Type.Object({
							source: Type.String({ description: "Source: batch key or existing node id" }),
							target: Type.String({ description: "Target: batch key or existing node id" }),
						}),
						{ description: `Directed edges (max ${CREATE_NODES_BATCH_MAX_EDGES}); endpoints resolve batch key first, then existing node id` },
					),
				),
			}),
			execute: async (
				_id,
				p: {
					items: Array<{ key: string; type: string; prompt: string; title?: string; format?: string }>;
					edges?: Array<{ source: string; target: string }>;
				},
				_u,
				tc: LnkpiToolContext,
			) => {				if (!tc.sessionId) throw new Error("create_nodes_batch requires sessionId in toolContext (missing sessionId)");
				if (!Array.isArray(p.items) || p.items.length === 0) {
					throw new Error("create_nodes_batch requires at least one item");
				}
				if (p.items.length > CREATE_NODES_BATCH_MAX_NODES) {
					throw new Error(
						`create_nodes_batch accepts at most ${CREATE_NODES_BATCH_MAX_NODES} nodes per call (got ${p.items.length})`,
					);
				}
				if (p.edges && p.edges.length > CREATE_NODES_BATCH_MAX_EDGES) {
					throw new Error(
						`create_nodes_batch accepts at most ${CREATE_NODES_BATCH_MAX_EDGES} edges per call (got ${p.edges.length})`,
					);
				}
				// ⭐ type 白名单（工具层先拦，服务端还有同款兜底）：NodeType 已收敛为 4 项，
				//   已下线类型（prompt/group/shot/sceneComposer/mediaInput）不得再被生产出来。
				//   工具描述已写「image | video | text | audio」，此处把它变成真闸门——
				//   否则模型传错 type 会一路打到服务端才被拒（浪费一轮 + 错误信息绕）。
				for (const it of p.items) {
					const t = String(it.type ?? "").trim();
					if (!CREATE_NODES_BATCH_ALLOWED_TYPES.has(t)) {
						throw new Error(
							`create_nodes_batch: unsupported node type "${t}" (allowed: ${[...CREATE_NODES_BATCH_ALLOWED_TYPES].join(", ")})`,
						);
					}
					if (it.format !== undefined) assertTextNodeFormat(it.format);
				}
				// L2 内联布局校验（2026-11-06 用户定向）：落地即读回布局跑确定性校验，
				// 结果内联 validation 摘要——不靠模型主动调 validate_canvas_layout
				// （A-6 生产实证：三轮全跳过）。服务端 add-nodes-batch 同步落库 ⇒ 读回即落地后状态。
				// R-V8 fail-soft：读回失败不阻塞创建、不编造报告。
				const created = await client.post("/agent/internal/add-nodes-batch", {
					sessionId: tc.sessionId,
					userId: tc.userId,
					items: p.items.map((it) => ({
						key: it.key,
						title: it.title ?? it.prompt,
						targetType: it.type,
						prompt: it.prompt,
						...(it.format !== undefined ? { format: it.format } : {}),
					})),
					edges: p.edges,
				});
				let validation: Record<string, unknown> | undefined;
				try {
					const snapshot = await client.post("/agent/internal/get-canvas-layout", {
						sessionId: tc.sessionId,
					});
					const boxes = boxesFromSnapshot(snapshot);
					if (boxes.length > 0) {
						const all = validateCanvasLayoutLocal({ nodes: boxes });
						validation = {
							checked: boxes.length,
							violations: all.slice(0, LAYOUT_VALIDATION_MAX_DETAILS),
							...(all.length > LAYOUT_VALIDATION_MAX_DETAILS ? { truncated: true } : {}),
							summary: formatViolationReport(boxes.length, all),
						};
					}
				} catch {
					// fail-soft：布局读回不可用 ≠ 创建失败；无 validation 字段即「未校验」。
				}
				const data =
					validation !== undefined && created && typeof created === "object"
						? { ...(created as Record<string, unknown>), validation }
						: created;
				return withWriteSignal(data, p.items.length);
			},
		},
	];

	if (opts.includeDeferred) {
		tools.push({
			...write,
			name: "introduce_nodes_to_agent",
			label: "引入节点到侧栏",
			description: "Add canvas node content to agent sidebar context",
			parameters: Type.Object({
				node_ids: Type.Array(Type.String(), { description: "Canvas node ids to add as agent sidebar refs" }),
			}),
			execute: async (_id, p: { node_ids: string[] }, _u, tc: LnkpiToolContext) => {
				if (!tc.userId) throw new Error("introduce_nodes_to_agent requires userId in toolContext");
				return withWriteSignal(
					await client.post("/agent/internal/introduce-nodes-to-agent", {
						sessionId: tc.sessionId,
						userId: tc.userId,
						nodeIds: p.node_ids,
					}),
					p.node_ids.length,
				);
			},
		});
	}

	return tools;
}
