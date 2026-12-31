import { BadRequestException } from '@nestjs/common'
import type { SeedAudioDubbingConfig } from '@lnkpi/agent'
import {
  SEED_AUDIO_OUTPUT_FORMATS,
  isSeedAudioDubbingLanguage,
  isSeedAudioSampleRateAllowed,
  type SeedAudioOutputFormatOption,
} from '@lnkpi/shared'

/**
 * Seed-Audio 1.5 资产变换（分轨 / 翻配）**发起参数共享校验**。
 *
 * 为什么抽出来：两条入口必须同口径 ——
 * - agent 路径：`AgentCanvasToolsService.startAudioTransform`（锚点已由 propose 确认）
 * - 用户路径：`AgentCanvasToolsService.startUserAudioTransform`（dock 点击即确认）
 * 若各写一份校验，文案/约束迟早漂移（skill 0.5.0 与 provider 契约是同一条口径）。
 *
 * 纯函数：只做「可判定即拒绝」的参数校验与派生参数组装，不读写 DB、不落库。
 * 上游能力兜底（时长 / 源语种等）仍由 provider / studio 负责。
 */
export interface AudioTransformLaunchInput {
  taskType: string
  /** 分轨拆分策略（翻配**禁传**）。 */
  prompt?: string
  /** agent 路径：锚点节点 data.prompt 回退（仅分轨用）。 */
  anchorPrompt?: string
  /** 翻配目标语种（30 语种短码，见 shared `SEED_AUDIO_DUBBING_LANGUAGES`）。 */
  targetLanguage?: string
  glossary?: Array<{ source: string; target?: string }>
  customSubtitleUrl?: string
  dialogueEnhancement?: string
  loudnessMode?: string
  /** 翻配是否同时输出成片视频；默认 true（缺省即派生并连线成片 video 节点）。 */
  includeVideo?: boolean
  outputFormat?: string
  sampleRate?: number
}

export interface AudioTransformLaunchPlan {
  taskType: 'separate_audio' | 'dubbing_video'
  prompt?: string
  targetLanguage?: string
  includeVideo: boolean
  /** 翻配 include 列表（分轨无 include）。 */
  include?: string[]
  dubbingConfig?: SeedAudioDubbingConfig
  outputFormat?: SeedAudioOutputFormatOption
  sampleRate?: number
}

const VALID_DIALOGUE_ENHANCEMENT = new Set(['off', 'low', 'medium', 'high'])
const VALID_LOUDNESS_MODE = new Set(['fixed', 'adaptive'])
const MAX_GLOSSARY_PAIRS = 20

export function buildAudioTransformLaunch(input: AudioTransformLaunchInput): AudioTransformLaunchPlan {
  const taskType = input.taskType
  if (taskType !== 'separate_audio' && taskType !== 'dubbing_video') {
    throw new BadRequestException('task_type 仅支持 separate_audio | dubbing_video')
  }

  const outputFormat = (input.outputFormat ?? '').trim() || undefined
  if (outputFormat && !(SEED_AUDIO_OUTPUT_FORMATS as readonly string[]).includes(outputFormat)) {
    throw new BadRequestException(
      `output_format 非法：${outputFormat}（可选 ${SEED_AUDIO_OUTPUT_FORMATS.join(' / ')}）`,
    )
  }
  if (
    input.sampleRate !== undefined &&
    !isSeedAudioSampleRateAllowed(outputFormat ?? 'mp3', input.sampleRate)
  ) {
    throw new BadRequestException(
      outputFormat === 'ogg_opus'
        ? 'ogg_opus 仅支持 sample_rate=48000'
        : `sample_rate 非法：${input.sampleRate}`,
    )
  }
  const common = {
    ...(outputFormat ? { outputFormat: outputFormat as SeedAudioOutputFormatOption } : {}),
    ...(input.sampleRate !== undefined ? { sampleRate: input.sampleRate } : {}),
  }

  if (taskType === 'separate_audio') {
    const prompt = (input.prompt ?? input.anchorPrompt ?? '').trim()
    if (!prompt) {
      throw new BadRequestException('音频分轨必须提供拆分策略 prompt')
    }
    return { taskType, prompt, includeVideo: false, ...common }
  }

  // ── dubbing_video ──
  if ((input.prompt ?? '').trim()) {
    throw new BadRequestException('视频翻配不接受提示词（prompt）：模型自动识别台词并翻译')
  }
  const targetLanguage = (input.targetLanguage ?? '').trim()
  if (!targetLanguage) {
    throw new BadRequestException('视频翻配必须提供 target_language')
  }
  if (!isSeedAudioDubbingLanguage(targetLanguage)) {
    throw new BadRequestException(
      `target_language 非法：${targetLanguage}（须为 Seed-Audio 1.5 支持的 30 个目标语种短码之一，如 ja / en / es-ES）`,
    )
  }
  const customSubtitleUrl = (input.customSubtitleUrl ?? '').trim()
  const glossary = Array.isArray(input.glossary)
    ? input.glossary.filter((g) => g && typeof g.source === 'string' && g.source.trim())
    : []
  if (customSubtitleUrl && glossary.length > 0) {
    throw new BadRequestException('术语表与外部字幕 URL 互斥（custom_subtitle 与 glossaries 不能同时传入）')
  }
  if (glossary.length > MAX_GLOSSARY_PAIRS) {
    throw new BadRequestException(`术语表最多 ${MAX_GLOSSARY_PAIRS} 个词对`)
  }
  const dialogueEnhancement = (input.dialogueEnhancement ?? '').trim()
  if (dialogueEnhancement && !VALID_DIALOGUE_ENHANCEMENT.has(dialogueEnhancement)) {
    throw new BadRequestException('dialogue_enhancement 非法：可选 off / low / medium / high')
  }
  const loudnessMode = (input.loudnessMode ?? '').trim()
  if (loudnessMode && !VALID_LOUDNESS_MODE.has(loudnessMode)) {
    throw new BadRequestException('loudness_mode 非法：可选 fixed / adaptive')
  }

  const includeVideo = input.includeVideo !== false
  const dubbingConfig: SeedAudioDubbingConfig = {
    targetLanguage,
    ...(customSubtitleUrl ? { customSubtitleUrl } : {}),
    ...(glossary.length ? { glossaries: glossary } : {}),
    ...(dialogueEnhancement
      ? { dialogueEnhancement: dialogueEnhancement as SeedAudioDubbingConfig['dialogueEnhancement'] }
      : {}),
    ...(loudnessMode ? { loudnessMode: loudnessMode as SeedAudioDubbingConfig['loudnessMode'] } : {}),
  }
  return {
    taskType,
    targetLanguage,
    includeVideo,
    include: ['subtitles.srt', 'subtitles_source.srt', ...(includeVideo ? ['video_url'] : [])],
    dubbingConfig,
    ...common,
  }
}
