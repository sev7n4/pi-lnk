/**
 * Seed-Audio 1.5 资产变换工具（P1）：音频分轨 / 视频翻配。
 *
 * 为什么单开两个窄工具而不塞进 `run_audio_generation`：
 * - 入参锚点是**画布上已有的 audio/video 源节点**（资产变换），产出是**多件派生资产**
 *   （多条音轨 + 字幕 + 成品视频），与「新建/已有音频节点 + 生成参数 + 单 url」不是同一语义；
 * - 把分轨/翻配塞进四类互斥任务 schema 会长成 god-tool（违反 schema 预算与提示词三分类约束）。
 *
 * HITL：两工具 `tier: "gen"` 且进 `GATED_TOOLS`——`node_id` 指 `propose_generation` 挂上并
 * 经用户确认的锚点节点（pending_confirm），同轮自批被门禁拦下。`source_node_id` 是源资产节点。
 * 非阻塞：上游同步接口最长 10 分钟级 ⇒ 端点只返回 job handle（`status:'generating'`），
 * 终态由 Nest 后台 worker 写画布（派生新节点）+ 既有终态通报把结果告诉模型。
 */
import { Type } from "typebox";
import type { LnkpiTool, LnkpiToolContext } from "./types.js";
import type { NestClient } from "./nest-client.js";
import { resultWithActions } from "./result-with-actions.js";
import { signalFromUpstream, withSignal } from "./result-signal.js";

type Result = {
	content: [{ type: "text"; text: string }];
	details: {
		actions: Record<string, unknown>[];
		modelUsed: string;
		generationParams: Record<string, unknown>;
	};
};

function result(data: unknown): Result {
	const base = resultWithActions(data);
	return withSignal(
		{
			...base,
			details: { ...base.details, modelUsed: "unspecified", generationParams: {} },
		},
		signalFromUpstream(data),
	) as Result;
}

export function createAudioPostTools(client: NestClient): LnkpiTool[] {
	const gen = { tier: "gen" as const };
	const presentation =
		" The call returns a job handle immediately; derived result nodes appear on the canvas when the background task finishes and a later notification reports it. Never claim the tracks/video are ready before that notification.";

	return [
		{
			...gen,
			name: "separate_audio_tracks",
			label: "音频分轨",
			description:
				"Split an existing canvas audio node into up to 6 separate tracks using Seed-Audio 1.5 (BYOK ark channel only; requires an audio node as source). Requires pending user confirmation: FIRST call propose_generation on the anchor audio node (with the BYOK Seed-Audio 1.5 model selected and a clear title/prompt such as '音频分轨：<source title>') and wait for the user to confirm, THEN call this tool with node_id = that confirmed anchor node and source_node_id = the source audio node. `prompt` is the splitting strategy (music/dialogue/sfx/ambience); results are derived as NEW audio nodes next to the anchor, the source node is not modified." +
				presentation,
			summary: "把已有音频节点拆成多条音轨（派生新节点）",
			parameters: Type.Object({
				node_id: Type.String({
					description:
						"Confirmed anchor audio node id (created/confirmed via propose_generation; must be pending_confirm)",
				}),
				source_node_id: Type.String({
					description: "Existing canvas audio node id to split (must have url)",
				}),
				prompt: Type.Optional(
					Type.String({
						description:
							"Splitting strategy / target stems description (overrides anchor node prompt when given)",
					}),
				),
				output_format: Type.Optional(
					Type.String({ description: "wav | mp3 | pcm | ogg_opus (default mp3)" }),
				),
				sample_rate: Type.Optional(
					Type.Number({ description: "Sample rate: 8000/16000/24000/32000/44100/48000" }),
				),
			}),
			execute: async (
				_id,
				p: {
					node_id: string;
					source_node_id: string;
					prompt?: string;
					output_format?: string;
					sample_rate?: number;
				},
				_u,
				tc: LnkpiToolContext,
				_invocation,
				context,
			) => {
				if (!tc.userId) throw new Error("separate_audio_tracks requires userId in toolContext");
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					nodeId: p.node_id,
					taskType: "separate_audio",
					sourceNodeId: p.source_node_id,
				};
				if (p.prompt !== undefined) body.prompt = p.prompt;
				if (p.output_format !== undefined) body.outputFormat = p.output_format;
				if (p.sample_rate !== undefined) body.sampleRate = p.sample_rate;
				const data = await client.post("/agent/internal/start-audio-transform", body, {
					signal: context?.abortSignal ?? undefined,
				});
				return result(data);
			},
		},
		{
			...gen,
			name: "dub_video",
			label: "视频翻配",
			description:
				"Dub an existing canvas video node into a target language using Seed-Audio 1.5 (BYOK ark channel only; requires a video node as source). Requires pending user confirmation: FIRST call propose_generation on the anchor audio node (with the BYOK Seed-Audio 1.5 model selected and a clear title/prompt such as '视频翻配：<source title> → <language>') and wait for the user to confirm, THEN call this tool with node_id = that confirmed anchor node and source_node_id = the source video node. Produces a dubbed audio track, subtitles and (unless include_video=false) a final dubbed video as NEW derived nodes next to the anchor; the source video is not replaced. Do not pass prompt (dubbing forbids prompts); use target_language and optional glossary/custom_subtitle_url." +
				presentation,
			summary: "把已有视频节点翻配到目标语种（派生新节点）",
			parameters: Type.Object({
				node_id: Type.String({
					description:
						"Confirmed anchor audio node id (created/confirmed via propose_generation; must be pending_confirm)",
				}),
				source_node_id: Type.String({
					description: "Existing canvas video node id to dub (must have url)",
				}),
				target_language: Type.String({
					description: "Target language code (e.g. zh, en, ja, fr, es-MX, pt-BR, hi)",
				}),
				glossary: Type.Optional(
					Type.Array(
						Type.Object({ source: Type.String(), target: Type.Optional(Type.String()) }),
						{ description: "Up to 20 glossary pairs (mutually exclusive with custom_subtitle_url)" },
					),
				),
				custom_subtitle_url: Type.Optional(
					Type.String({ description: "External SRT subtitle URL (mutually exclusive with glossary)" }),
				),
				dialogue_enhancement: Type.Optional(
					Type.String({ description: "off | low | medium | high" }),
				),
				loudness_mode: Type.Optional(Type.String({ description: "fixed | adaptive" })),
				include_video: Type.Optional(
					Type.Boolean({ description: "Also render the final dubbed video (default true)" }),
				),
				output_format: Type.Optional(
					Type.String({ description: "wav | mp3 | pcm | ogg_opus (default mp3)" }),
				),
				sample_rate: Type.Optional(
					Type.Number({ description: "Sample rate: 8000/16000/24000/32000/44100/48000" }),
				),
			}),
			execute: async (
				_id,
				p: {
					node_id: string;
					source_node_id: string;
					target_language: string;
					glossary?: Array<{ source: string; target?: string }>;
					custom_subtitle_url?: string;
					dialogue_enhancement?: string;
					loudness_mode?: string;
					include_video?: boolean;
					output_format?: string;
					sample_rate?: number;
				},
				_u,
				tc: LnkpiToolContext,
				_invocation,
				context,
			) => {
				if (!tc.userId) throw new Error("dub_video requires userId in toolContext");
				const body: Record<string, unknown> = {
					sessionId: tc.sessionId,
					userId: tc.userId,
					nodeId: p.node_id,
					taskType: "dubbing_video",
					sourceNodeId: p.source_node_id,
					targetLanguage: p.target_language,
				};
				if (p.glossary !== undefined) body.glossary = p.glossary;
				if (p.custom_subtitle_url !== undefined) body.customSubtitleUrl = p.custom_subtitle_url;
				if (p.dialogue_enhancement !== undefined) body.dialogueEnhancement = p.dialogue_enhancement;
				if (p.loudness_mode !== undefined) body.loudnessMode = p.loudness_mode;
				if (p.include_video !== undefined) body.includeVideo = p.include_video;
				if (p.output_format !== undefined) body.outputFormat = p.output_format;
				if (p.sample_rate !== undefined) body.sampleRate = p.sample_rate;
				const data = await client.post("/agent/internal/start-audio-transform", body, {
					signal: context?.abortSignal ?? undefined,
				});
				return result(data);
			},
		},
	];
}
