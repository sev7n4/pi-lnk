/**
 * B-5/B-3 批次：生成执行 + 生命周期（6 个）。
 * 端点/body 对照 services/agent-runtime/app/tools/nest_client.py:335-499 与 （注：老 LangGraph runtime 已于 2026-09-27 退役删除，该路径为历史语义出处）
 * apps/server/src/agent/agent-canvas-tools.controller.ts:1037-1127（2026-09-24 逐条核对）。
 *
 * 声明偏离（计划 §已知偏离）：
 *  - start/wait_* 变体不迁（graph 专用 task_update 进度发射，pi 无 graph）；
 *  - upscale_image 不迁（roadmap D4 断头工具）；run_icon_refine 为 stub；
 *  - confirm/cancel_platform_fallback 不迁为 LLM 工具（D3：fallback_pending 确认入口
 *    = 前端 ByokFallbackConfirmDialog 直连 studio HTTP，模型不批自己的审批）。
 *  - 无自动重试（老 graph max 2 次；pi 侧由模型依 error tool result 决定重试）。
 *
 * HITL：run_* 由 before_tool Gate 强制（src/gate/generation-gate.ts），此处不含门禁逻辑。
 */
import { Type } from "typebox";
import type { Context } from "@earendil-works/pi-agent-core";
import type { LnkpiTool, LnkpiToolContext } from "./types.js";
import type { NestClient } from "./nest-client.js";
import { fetchImageAsBlock, isImageRefineEnabled, type ImageBlock } from "./image-refine.js";
// B-5：Nest 返回的 CanvasAction[] 进 details.actions，由 Nest pi-events 派生 canvas_action SSE。
// helper 已抽到 result-with-actions.ts（canvas-write / delete-nodes / 本文件共用一份）。
import { resultWithActions } from "./result-with-actions.js";
// 工具结果质量信号（spec 2026-10-12 §2.2/§3）：_signal 注入 + GenDetails 必填字段。
import { signalFromUpstream, withSignal, type ToolResultSignal } from "./result-signal.js";

/** Nest run / wait 响应的 used 回读（agent-canvas-tools.service.ts ImageGenUsedParams）。 */
type NestUsedParams = {
	model?: string;
	aspectRatio?: string;
	resolution?: string;
	count?: number;
	kind?: string;
	voice?: string;
};

/** GenDetails 组装：used 缺失（Nest 版本偏斜）→ "unspecified"/{}，fail-soft 不造值。 */
function genDetailsFromUsed(used: NestUsedParams | undefined): {
	modelUsed: string;
	generationParams: Record<string, unknown>;
} {
	return {
		modelUsed: typeof used?.model === "string" && used.model ? used.model : "unspecified",
		generationParams: {
			...(used?.aspectRatio !== undefined ? { aspectRatio: used.aspectRatio } : {}),
			...(used?.resolution !== undefined ? { resolution: used.resolution } : {}),
			...(used?.count !== undefined ? { count: used.count } : {}),
			...(used?.kind !== undefined ? { kind: used.kind } : {}),
			...(used?.voice !== undefined ? { voice: used.voice } : {}),
		},
	};
}

/** 统一包装：resultWithActions + GenDetails + _signal（actions/confirmed 消费方契约由 withSignal 展开保留）。 */
function withGenSignal(data: unknown): {
	content: [{ type: "text"; text: string }];
	details: { actions: Record<string, unknown>[]; modelUsed: string; generationParams: Record<string, unknown>; _signal: ToolResultSignal };
} {
	const base = resultWithActions(data);
	return withSignal(
		{
			...base,
			details: { ...base.details, ...genDetailsFromUsed((data as { used?: NestUsedParams } | null)?.used) },
		},
		signalFromUpstream(data),
	);
}

/** 成功路径 content 可为「文本 + 图」两 block；details 契约与共享 helper 完全一致。 */
type ToolResultContent = { type: "text"; text: string } | ImageBlock;
type ToolResultWithActions = {
	content: ToolResultContent[];
	details: ReturnType<typeof resultWithActions>["details"];
};

/**
 * 视觉自评闭环（spec 2026-09-29 §4.2）：把 imageRefine 标记并入文本 JSON 的 data，
 * 保持原有 key 顺序（`{ ...data, imageRefine }`），按 resultWithActions 的方式重建 content[0]，
 * details 原样透传。
 */
function withImageRefine(
	base: ReturnType<typeof resultWithActions>,
	data: Record<string, unknown>,
	mark: "attached" | "skipped" | "n/a",
	reason?: string,
): ToolResultWithActions {
	const nextData: Record<string, unknown> = { ...data, imageRefine: mark };
	if (reason !== undefined) nextData.imageRefineReason = reason;
	return { ...base, content: [{ type: "text" as const, text: JSON.stringify({ ok: true, data: nextData }) }] };
}

export function createGenerationTools(
	client: NestClient,
	deps: {
		fetchImpl?: typeof fetch;
	} = {},
): LnkpiTool[] {
	const gen = { tier: "gen" as const };
	const runTool = (
		name: string,
		label: string,
		description: string,
		path: string,
	): LnkpiTool => ({
		...gen,
		name,
		label,
		description,
		parameters: Type.Object({
			node_id: Type.String({
				description: "Media node id to generate for (from canvas summary, not title text)",
			}),
		}),
		execute: async (
			_id,
			p: { node_id: string },
			_onUpdate,
			tc: LnkpiToolContext,
			_invocation,
			context: Context,
		) => {
			if (!tc.userId) throw new Error(`${name} requires userId in toolContext`);
			// ⭐ P1-B job 化（spec 2026-11-01-p1b-generation-job-design §4.1）：start-* 即返
			// job handle（{generationRecordId}），回合即刻收口；生成在 Nest 异步执行，终态由
			// Nest 写 SSOT + 结算点直发 notify-generation（reaper 5min 兜底），模型经 lane
			// followUp 注入获知结果。同步持至终态 / 进度 ticker / node_status 广播全部退役。
			// P0-②：run abort 时 gate signal 触发 context.abortSignal → fetch 立即中断，
			// 工具以 error result 收尾（用户取消的 error 事件由 SessionManager.userAborted 抑制）。
			const data = await client.post(
				path,
				{ sessionId: tc.sessionId, userId: tc.userId, nodeId: p.node_id },
				{ signal: context?.abortSignal ?? undefined },
			) as { generationRecordId?: string; url?: string } & Record<string, unknown>;
			const base = withGenSignal(data);
			// 视觉自评闭环（spec 2026-09-29 §4.2）只回流 run_image_generation；其余 run_* 形态不变
			if (name !== "run_image_generation") return base;
			// Review Focus ④：开关 off → 逐字节等同旧行为（不加字段、不附加 block）
			if (!isImageRefineEnabled()) return base;
			const url = typeof data.url === "string" ? data.url : "";
			// Review Focus ③：成功但无 url（timeout/fallback_pending）→ 不 fetch，仅标注 n/a
			if (!url) return withImageRefine(base, data, "n/a");
			const fetched = await fetchImageAsBlock(url, { fetchImpl: deps.fetchImpl });
			if (!fetched.ok) return withImageRefine(base, data, "skipped", fetched.reason);
			// P1（2026-10-14）：canvasNode 锚随文本 JSON 落盘——T2 降级占位（payload-images.labelFor）
			// 据此生成「view_canvas_media(node_id:…)」可恢复提示；锚字段与 labelFor 正则逐字对齐。
			const attached = withImageRefine(base, { ...data, canvasNode: p.node_id }, "attached");
			return { ...attached, content: [...attached.content, fetched.block satisfies ImageBlock] };
		},
	});

	// ⚠️ 呈现纪律（规格 2026-11-03 §14.5）：账目数字与记录 id 由前端机器渲染
	// （结算行 / credit pill / 生成记录详情），模型叙事只讲结果——
	// 复述数字会与机器行打架（quote vs 实耗），裸 id 是内部标识符泄漏。
	const PRESENTATION_DISCIPLINE =
		" Never narrate billing numbers (credits/tokens) or raw generation record ids to the user; the UI renders the settlement line itself. Just report the outcome in plain words.";
	return [
		runTool(
			"run_image_generation",
			"执行图片生成",
			"Start image generation for a canvas media node and return immediately with the job handle (generationRecordId); the result is reported in a later notification when the generation finishes. Requires the node to be pending user confirmation. status=fallback_pending in the response means user must confirm platform fallback on the canvas node. When the result includes imageRefine=\"attached\", the generated image is attached — inspect it against the task checklist before reporting. Do not claim the image is ready before the completion notice arrives." +
				PRESENTATION_DISCIPLINE,
			"/agent/internal/start-image-generation",
		),
		runTool(
			"run_video_generation",
			"执行视频生成",
			"Start video generation for a canvas media node and return immediately with the job handle (generationRecordId); the result is reported in a later notification (video takes up to ~11 min). Same confirmation and status semantics as run_image_generation." +
				PRESENTATION_DISCIPLINE,
			"/agent/internal/start-video-generation",
		),
		runTool(
			"run_text_generation",
			"执行文案生成",
			"Start text generation for a canvas media node and return immediately with the job handle; generated copy is written into node content by the pipeline and reported in a later notification. Requires pending confirmation." +
				PRESENTATION_DISCIPLINE,
			"/agent/internal/start-text-generation",
		),
		// 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
		// run_prompt_generation（"执行提示词生成" → /agent/internal/run-prompt-generation）
		// 曾以 runTool 同形态定义于此；随 prompt 节点下线整链移除（服务端端点、
		// Nest service 方法、studio.generatePrompt 同批删）。turnaround/四格产品图管线
		// 走 expandPromptContent，不经此工具，不受影响。
		{
			...gen,
			name: "run_audio_generation",
			label: "执行音频生成",
			description:
				"Run audio generation for a canvas media node using node audio params. Requires pending confirmation. `kind` selects the audio sub-type: voice (default, TTS 配音) | design (综合音频：多角色台词+音效+氛围) | music (音乐/BGM). Sub-type-specific params may be passed inline and take precedence over node params: voice uses voice/emotion; design uses roles/scripts/instruction; music uses caption/lyrics/instrumental. Pick the kind that matches the request instead of defaulting to voice; if the requested kind's model is unavailable the tool returns an explicit error — report it, do not silently fall back. For Seed-Audio 1.5 (火山方舟) models the task must be declared explicitly via `task_type` (text_to_audio | reference_audio | reference_image | reference_video); references come from the node's attached refs (audio/image/video nodes attached with attach_refs): 1-6 audio refs => reference_audio; exactly 1 image ref => reference_image (never mixed with audio/video refs); 1 video ref (plus optional audio refs) => reference_video; no refs => text_to_audio. Split/dub are asset transforms (deferred tools; search tool_search) and derive NEW nodes, not this tool." +
				PRESENTATION_DISCIPLINE,
			// ⭐ B-3 下沉（spec 2026-12-23-prompt-single-truth-design.md §4.1 / P1）：
			// 原 `gen_tool_policy` 规则 23 逐字迁入此处；registry 侧同量删除 ⇒ L6 下降。
			promptGuidelines: [
				"run_audio_generation 按 kind 分三类：voice 配音朗读、design 多角色台词+音效、music 配乐/BGM；选错分类或无该分类模型时如实说明，禁冒充。",
			],
			parameters: Type.Object({
				node_id: Type.String({
					description: "Media node id to generate for (from canvas summary, not title text)",
				}),
				// ⚠️ 以下参数一律追加在 node_id 之后 —— 本工具的调用按位置对齐，
				// 中间插入会让同型参数错位（不报错、只静默错值）。
				kind: Type.Optional(
					Type.String({ description: "voice | design | music (default: voice)" }),
				),
				voice: Type.Optional(Type.String({ description: "voice: 音色 id" })),
				emotion: Type.Optional(Type.String({ description: "voice: 情绪" })),
				roles: Type.Optional(
					Type.Array(
						Type.Object({ role: Type.String(), voice: Type.String() }),
						{ description: "design: 角色→音色表" },
					),
				),
				scripts: Type.Optional(
					Type.Array(
						Type.Object({
							role: Type.Optional(Type.String()),
							text: Type.String({ description: "台词；() 内为语气、[] 内为音效" }),
						}),
						{ description: "design: 脚本段" },
					),
				),
				instruction: Type.Optional(
					Type.String({ description: "design: 整体演绎指导（≤500 字）" }),
				),
				caption: Type.Optional(Type.String({ description: "music: 风格描述" })),
				lyrics: Type.Optional(Type.String({ description: "music: 歌词（可空）" })),
				instrumental: Type.Optional(
					Type.Boolean({ description: "music: 纯音乐（无歌词）" }),
				),
				// ⚠️ Seed-Audio 1.5 追加字段一律排在最后（位置对齐纪律同 node_id 注）。
				task_type: Type.Optional(
					Type.String({
						description:
							"Seed-Audio 1.5 only (REQUIRED for that model): text_to_audio | reference_audio | reference_image | reference_video",
					}),
				),
				include: Type.Optional(
					Type.Array(Type.String(), {
						description:
							"Seed-Audio 1.5: extra outputs, e.g. subtitles.srt | subtitles.jsonl | video_url",
					}),
				),
				watermark: Type.Optional(
					Type.Boolean({ description: "Seed-Audio 1.5: 末尾音频节奏水印（默认 false）" }),
				),
				output_format: Type.Optional(
					Type.String({ description: "Seed-Audio 1.5: wav | mp3 | pcm | ogg_opus（默认 mp3）" }),
				),
				sample_rate: Type.Optional(
					Type.Number({ description: "Seed-Audio 1.5: 采样率 8000–48000" }),
				),
				speech_rate: Type.Optional(
					Type.Number({ description: "Seed-Audio 1.5: 语速 [-50,100]（分轨/翻配不支持）" }),
				),
				loudness_rate: Type.Optional(
					Type.Number({ description: "Seed-Audio 1.5: 响度 [-50,100]（分轨/翻配不支持）" }),
				),
				pitch_rate: Type.Optional(
					Type.Number({ description: "Seed-Audio 1.5: 音高 [-12,12]（分轨/翻配不支持）" }),
				),
			}),
			execute: async (
				_id,
				p: {
					node_id: string
					kind?: string
					voice?: string
					emotion?: string
					roles?: Array<{ role: string; voice: string }>
					scripts?: Array<{ role?: string; text: string }>
					instruction?: string
					caption?: string
					lyrics?: string
					instrumental?: boolean
					task_type?: string
					include?: string[]
					watermark?: boolean
					output_format?: string
					sample_rate?: number
					speech_rate?: number
					loudness_rate?: number
					pitch_rate?: number
				},
				_onUpdate,
				tc: LnkpiToolContext,
				_invocation,
				context: Context,
			) => {
				if (!tc.userId) throw new Error("run_audio_generation requires userId in toolContext");
				// 只把调用方真的给了的字段发出去：缺省 = 沿用节点上的参数（存量语义逐字节不变）。
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					nodeId: p.node_id,
				};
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
				] as const) {
					if (p[key] !== undefined) body[key] = p[key];
				}
				// Seed-Audio 1.5 显式任务字段（工具参数 snake_case → Nest body camelCase）
				const seedAudioBody: Array<[keyof typeof p, string]> = [
					["task_type", "taskType"],
					["include", "include"],
					["watermark", "watermark"],
					["output_format", "outputFormat"],
					["sample_rate", "sampleRate"],
					["speech_rate", "speechRate"],
					["loudness_rate", "loudnessRate"],
					["pitch_rate", "pitchRate"],
				];
				for (const [param, field] of seedAudioBody) {
					if (p[param] !== undefined) body[field] = p[param];
				}
				// P1-B job 化：start-audio-generation 即返 job handle（同步持住退役，§4.1）。
				const data = await client.post("/agent/internal/start-audio-generation", body, {
					signal: context?.abortSignal ?? undefined,
				}) as { generationRecordId?: string; url?: string } & Record<string, unknown>;
				return withGenSignal(data);
			},
		},
		{
			tier: "lifecycle" as const,
			name: "cancel_generation",
			label: "取消生成",
			description:
				"Cancel an in-progress generation by generation_record_id or node_id (at least one; resolve node_id from canvas summary, not title text). Only generating records can be cancelled.",
			// ⭐ B-3 下沉（spec 2026-12-23-prompt-single-truth-design.md §4.1 / P1）：
			// 原 `gen_tool_policy` 规则 13 逐字迁入此处；registry 侧同量删除 ⇒ L6 下降。
			promptGuidelines: [
				"用户要取消：调用 cancel_generation（优先 generation_record_id，否则 node_id 取画布摘要），如实转述；仅 generating 可取消，其余如实说明。",
			],
			parameters: Type.Object({
				generation_record_id: Type.Optional(Type.String({ description: "GenerationRecord id" })),
				node_id: Type.Optional(Type.String({ description: "Canvas node id" })),
			}),
			execute: async (
				_id,
				p: { generation_record_id?: string; node_id?: string },
				_u,
				tc: LnkpiToolContext,
				_invocation,
				context: Context,
			) => {
				if (!tc.userId) throw new Error("cancel_generation requires userId in toolContext");
				if (!p.generation_record_id && !p.node_id) {
					throw new Error("cancel_generation requires generation_record_id or node_id (at least one)");
				}
				const body: Record<string, unknown> = { sessionId: tc.sessionId, userId: tc.userId };
				if (p.generation_record_id) body.generationRecordId = p.generation_record_id;
				if (p.node_id) body.nodeId = p.node_id;
				// verify-details:ignore cancel_generation 是 lifecycle 自描述结果（缺口报告 §3.6 勾选不进信号层）
				return resultWithActions(
					await client.post("/agent/internal/cancel-generation", body, {
						signal: context?.abortSignal ?? undefined,
					}),
				);
			},
		},
	];
}
