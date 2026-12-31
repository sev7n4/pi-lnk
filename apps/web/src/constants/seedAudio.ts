import type { AudioTaskType } from '@lnkpi/shared'
import { isSeedAudioDubbingLanguage, seedAudioDubbingLanguageLabel } from '@lnkpi/shared'
import type { AudioGenerateOptions } from '@/services/studio-api'

/**
 * Seed-Audio 1.5 专用 dock 面板的前端常量与纯函数：
 * - 六类任务选项（生成四类 / 变换两类）与逐任务规则表（§7 任务约束表）；
 * - `validateSeedAudioTaskInput`：§7 全表客户端可判定面的纯校验器（阻断原因列表）；
 * - `buildSeedAudioGenerateOptions`：从节点 data 组装互斥的 `AudioGenerateOptions`。
 *
 * 语种码表 / 输出格式 / 采样率枚举的唯一真源在 `@lnkpi/shared`（`seedAudio.ts`），
 * 本文件不另抄一份。
 */
export type SeedAudioTaskGroup = 'generate' | 'transform'

export interface SeedAudioTaskOption {
  value: AudioTaskType
  label: string
  group: SeedAudioTaskGroup
}

export const SEED_AUDIO_TASK_OPTIONS: readonly SeedAudioTaskOption[] = [
  { value: 'text_to_audio', label: '文生音频', group: 'generate' },
  { value: 'reference_audio', label: '参考音频', group: 'generate' },
  { value: 'reference_image', label: '参考图片', group: 'generate' },
  { value: 'reference_video', label: '参考视频', group: 'generate' },
  { value: 'separate_audio', label: '音频分轨', group: 'transform' },
  { value: 'dubbing_video', label: '视频翻配', group: 'transform' },
]

export const SEED_AUDIO_GENERATE_TASKS: readonly AudioTaskType[] = SEED_AUDIO_TASK_OPTIONS.filter(
  (o) => o.group === 'generate',
).map((o) => o.value)

export const SEED_AUDIO_TRANSFORM_TASKS: readonly AudioTaskType[] = SEED_AUDIO_TASK_OPTIONS.filter(
  (o) => o.group === 'transform',
).map((o) => o.value)

export function isSeedAudioTask(value: unknown): value is AudioTaskType {
  return (
    typeof value === 'string' && SEED_AUDIO_TASK_OPTIONS.some((o) => o.value === value)
  )
}

export function isSeedAudioTransformTask(
  value: unknown,
): value is 'separate_audio' | 'dubbing_video' {
  return value === 'separate_audio' || value === 'dubbing_video'
}

export function isSeedAudioGenerateTask(value: unknown): value is AudioTaskType {
  return isSeedAudioTask(value) && !isSeedAudioTransformTask(value)
}

/** 提示词上限（与 `packages/agent/src/tools/seed-audio-provider.ts` 同值）。 */
export const SEED_AUDIO_PROMPT_MAX_CHARS = 10000

/** 参考音频（含音色）上限（与 provider `SEED_AUDIO_MAX_REFERENCE_AUDIOS` 同值）。 */
export const SEED_AUDIO_MAX_REFERENCE_AUDIOS = 6

/** 术语表词对上限（与 provider / server `buildAudioTransformLaunch` 同值）。 */
export const SEED_AUDIO_MAX_GLOSSARY_PAIRS = 20

export interface SeedAudioTaskRule {
  /** 参考条 `+` 本地上传的 accept；`null` 表示隐藏上传按钮。 */
  acceptsUpload: 'audio/*' | 'image/*' | 'video/*' | null
  /** 是否显示音色选择器（并计入 ≤6 名额）。 */
  showVoice: boolean
  /** 提示词是否必填。 */
  promptRequired: boolean
  /** 提示词是否禁止（翻配：模型自动识别台词并翻译）。 */
  promptForbidden: boolean
}

/** §7 任务约束表（校验与置灰依据；与 skill 0.5.0 对齐）。 */
export const SEED_AUDIO_TASK_RULES: Readonly<Record<AudioTaskType, SeedAudioTaskRule>> = {
  text_to_audio: {
    acceptsUpload: null,
    showVoice: false,
    promptRequired: true,
    promptForbidden: false,
  },
  reference_audio: {
    acceptsUpload: 'audio/*',
    showVoice: true,
    promptRequired: true,
    promptForbidden: false,
  },
  reference_image: {
    acceptsUpload: 'image/*',
    showVoice: false,
    promptRequired: true,
    promptForbidden: false,
  },
  reference_video: {
    acceptsUpload: 'video/*',
    showVoice: true,
    promptRequired: true,
    promptForbidden: false,
  },
  separate_audio: {
    acceptsUpload: null,
    showVoice: false,
    promptRequired: true,
    promptForbidden: false,
  },
  dubbing_video: {
    acceptsUpload: null,
    showVoice: false,
    promptRequired: false,
    promptForbidden: true,
  },
}

export const SEED_AUDIO_PROMPT_PLACEHOLDERS: Readonly<Record<AudioTaskType, string>> = {
  text_to_audio: '描述要生成的音频内容、情绪与场景；台词写进引号内，时间码 [起:止] 行尾加 <end_of_timestamp>...',
  reference_audio: '描述要生成的音频；用 @音频1 引用参考音频（台词写进引号内）...',
  reference_image: '描述要生成的音频；结合参考图片（台词写进引号内）...',
  reference_video: '描述要生成的音频；用 @音频1 引用参考视频里的音频（台词写进引号内）...',
  separate_audio: '描述声源特征，如：人声（女主、普通话、中音）、钢琴伴奏、环境雨声',
  dubbing_video: '翻配不传提示词：自动识别台词并翻译',
}

/** 翻配「人声增强」下拉选项；空串 = 不传（由服务端默认）。 */
export const SEED_AUDIO_DIALOGUE_ENHANCEMENT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '默认（不传）' },
  { value: 'off', label: '关' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
]

/** 翻配「响度模式」下拉选项；空串 = 不传。 */
export const SEED_AUDIO_LOUDNESS_MODE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '默认（不传）' },
  { value: 'fixed', label: '固定' },
  { value: 'adaptive', label: '自适应' },
]

export interface SeedAudioValidationRef {
  mediaType: string
  stale?: boolean
}

export interface SeedAudioValidationInput {
  task: string | null | undefined
  prompt?: string
  refs?: SeedAudioValidationRef[]
  /** 选中的预置音色（占 1 个参考音频名额）。 */
  voice?: string
  /** 变换态：选中的源节点 id / 类型（面板按候选列表计算）。 */
  sourceNodeId?: string
  sourceNodeType?: string
  /** 翻配：目标语种码。 */
  targetLanguage?: string
  /** 翻配：术语表（只统计 source 非空的行）。 */
  glossary?: Array<{ source: string; target?: string }>
  /** 翻配：外部字幕 URL。 */
  customSubtitleUrl?: string
}

export interface SeedAudioValidationResult {
  ok: boolean
  reasons: string[]
}

function countMediaRefs(refs: SeedAudioValidationRef[] | undefined) {
  const active = (refs ?? []).filter((r) => !r.stale)
  const count = (mediaType: string) => active.filter((r) => r.mediaType === mediaType).length
  return {
    image: count('image'),
    video: count('video'),
    audio: count('audio'),
  }
}

/**
 * §7 全表客户端校验：返回中文阻断原因列表（`ok === false` ⇒ 主按钮置灰并展示原因）。
 *
 * 口径：
 * - **文本 ref 不阻断**：`resolveMergedPrompt` 会把文本 ref 并入提示词（既有机制）；
 *   只对**媒体 ref（image/video/audio）**做「已挂但不属于当前任务 ⇒ 阻断」。
 * - 已挂载但当前任务不需要的媒体 ref 一律阻断（不静默忽略——避免「以为挂上去了其实没传」）。
 * - 只做客户端可判定的面；时长、上游能力限制由服务端/上游兜底并如实报错。
 */
export function validateSeedAudioTaskInput(
  input: SeedAudioValidationInput,
): SeedAudioValidationResult {
  const reasons: string[] = []
  const task = input.task
  if (!isSeedAudioTask(task)) {
    return { ok: false, reasons: ['请选择任务类型'] }
  }
  const prompt = (input.prompt ?? '').trim()

  if (task === 'separate_audio' || task === 'dubbing_video') {
    if (!input.sourceNodeId) {
      reasons.push(task === 'separate_audio' ? '请选择要分轨的音频节点' : '请选择要翻配的视频节点')
    } else {
      const expected = task === 'separate_audio' ? 'audio' : 'video'
      if (input.sourceNodeType && input.sourceNodeType !== expected) {
        reasons.push(
          task === 'separate_audio'
            ? '音频分轨的源节点必须是音频节点'
            : '视频翻配的源节点必须是视频节点',
        )
      }
    }
    if (task === 'separate_audio') {
      if (!prompt) reasons.push('请填写拆分策略（描述声源特征）')
      else if (prompt.length > SEED_AUDIO_PROMPT_MAX_CHARS) {
        reasons.push(`拆分策略不能超过 ${SEED_AUDIO_PROMPT_MAX_CHARS} 字符`)
      }
      return { ok: reasons.length === 0, reasons }
    }
    // dubbing_video
    if (prompt) reasons.push('视频翻配不接受提示词（模型自动识别台词并翻译）')
    const lang = (input.targetLanguage ?? '').trim()
    if (!lang) reasons.push('请选择目标语种')
    else if (!isSeedAudioDubbingLanguage(lang)) reasons.push('目标语种不在支持列表内')
    const glossaryRows = (input.glossary ?? []).filter(
      (g) => g && typeof g.source === 'string' && g.source.trim(),
    )
    if (glossaryRows.length > SEED_AUDIO_MAX_GLOSSARY_PAIRS) {
      reasons.push(`术语表最多 ${SEED_AUDIO_MAX_GLOSSARY_PAIRS} 个词对`)
    }
    if (glossaryRows.length > 0 && (input.customSubtitleUrl ?? '').trim()) {
      reasons.push('术语表与外部字幕 URL 互斥（二选一）')
    }
    return { ok: reasons.length === 0, reasons }
  }

  // ── 生成四类 ──
  const counts = countMediaRefs(input.refs)
  const voiceCount = input.voice ? 1 : 0

  if (!prompt) reasons.push('请输入提示词')
  else if (prompt.length > SEED_AUDIO_PROMPT_MAX_CHARS) {
    reasons.push(`提示词不能超过 ${SEED_AUDIO_PROMPT_MAX_CHARS} 字符`)
  }

  if (task === 'text_to_audio') {
    if (counts.image + counts.video + counts.audio > 0) {
      reasons.push('文生音频不需要参考素材：请移除已挂载的图片/视频/音频引用')
    }
    return { ok: reasons.length === 0, reasons }
  }

  if (task === 'reference_audio') {
    if (counts.image > 0 || counts.video > 0) {
      reasons.push('参考音频任务不支持图片/视频引用：请移除或切换任务')
    }
    const total = counts.audio + voiceCount
    if (total === 0) reasons.push('参考音频任务需要至少 1 个参考音频或选择 1 个音色')
    else if (total > SEED_AUDIO_MAX_REFERENCE_AUDIOS) {
      reasons.push(`参考音频与音色合计最多 ${SEED_AUDIO_MAX_REFERENCE_AUDIOS} 个（当前 ${total} 个）`)
    }
    return { ok: reasons.length === 0, reasons }
  }

  if (task === 'reference_image') {
    if (counts.audio > 0 || counts.video > 0) {
      reasons.push('参考图片任务不支持音频/视频引用：请移除或切换任务')
    }
    if (counts.image !== 1) {
      reasons.push(`参考图片任务需要恰好 1 张参考图片（当前 ${counts.image} 张）`)
    }
    return { ok: reasons.length === 0, reasons }
  }

  // reference_video
  if (counts.image > 0) {
    reasons.push('参考视频任务不支持图片引用：请移除或切换任务')
  }
  if (counts.video !== 1) {
    reasons.push(`参考视频任务需要恰好 1 个参考视频（当前 ${counts.video} 个）`)
  }
  const total = counts.audio + voiceCount
  if (total > SEED_AUDIO_MAX_REFERENCE_AUDIOS) {
    reasons.push(`参考音频与音色合计最多 ${SEED_AUDIO_MAX_REFERENCE_AUDIOS} 个（当前 ${total} 个）`)
  }
  return { ok: reasons.length === 0, reasons }
}

/**
 * 从节点 data 组装生成类 `AudioGenerateOptions`（§5.3）：
 * - `taskType` 必带；非法/未选/变换类 ⇒ 返回 `null`；
 * - 音色仅 `reference_audio` / `reference_video` 输出（且 `data.audioVoice` 非空）；
 * - 韵律参数（speechRate/loudnessRate/pitchRate）仅生成四类输出（本函数即生成类专用）；
 * - `watermark` 默认 false 且**仅在 true 时输出**（不把 `watermark: false` 发给上游）；
 * - 输出格式默认 mp3：`audioOutputFormat` 缺省不输出（服务端默认 mp3），有值才带。
 */
export function buildSeedAudioGenerateOptions(
  data: Record<string, unknown> | undefined | null,
): AudioGenerateOptions | null {
  const rawTask = data?.audioTaskType
  if (!isSeedAudioGenerateTask(rawTask)) return null
  const task = rawTask
  const rule = SEED_AUDIO_TASK_RULES[task]
  const options: AudioGenerateOptions = { taskType: task }

  if (rule.showVoice && typeof data?.audioVoice === 'string' && data.audioVoice.trim()) {
    options.voice = data.audioVoice.trim()
  }
  if (typeof data?.audioOutputFormat === 'string' && data.audioOutputFormat.trim()) {
    options.outputFormat = data.audioOutputFormat.trim()
  }
  if (typeof data?.audioSampleRate === 'number' && Number.isFinite(data.audioSampleRate)) {
    options.sampleRate = data.audioSampleRate
  }
  if (typeof data?.audioSpeechRate === 'number' && Number.isFinite(data.audioSpeechRate)) {
    options.speechRate = data.audioSpeechRate
  }
  if (typeof data?.audioLoudnessRate === 'number' && Number.isFinite(data.audioLoudnessRate)) {
    options.loudnessRate = data.audioLoudnessRate
  }
  if (typeof data?.audioPitchRate === 'number' && Number.isFinite(data.audioPitchRate)) {
    options.pitchRate = data.audioPitchRate
  }
  if (data?.audioWatermark === true) {
    options.watermark = true
  }
  if (Array.isArray(data?.audioInclude)) {
    const include = data.audioInclude.filter((v): v is string => typeof v === 'string' && !!v)
    if (include.length) options.include = include
  }
  return options
}

/**
 * 面板音色/参数写回 data 时使用：把当前任务无关的旧字段清成中性值，
 * 避免切任务后残留上一任务的参数被 `buildSeedAudioGenerateOptions` 带走。
 */
export function seedAudioTaskPatch(
  task: AudioTaskType,
): Record<string, unknown> {
  const rule = SEED_AUDIO_TASK_RULES[task]
  if (isSeedAudioTransformTask(task)) {
    return { audioTaskType: task }
  }
  return {
    audioTaskType: task,
    ...(rule.showVoice ? {} : { audioVoice: '' }),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// `seedAudioTransform` 回执（锚点节点 data.seedAudioTransform，worker 写入）
// ─────────────────────────────────────────────────────────────────────────────

export interface SeedAudioTransformTrack {
  index: number
  url: string
  type?: string
  description?: string
}

export interface SeedAudioSubtitleFile {
  format?: string
  url: string
}

export interface SeedAudioTransformReceipt {
  taskType: 'separate_audio' | 'dubbing_video'
  recordId?: string
  sourceNodeId?: string
  tracks: SeedAudioTransformTrack[]
  subtitles: SeedAudioSubtitleFile[]
  subtitlesSource: SeedAudioSubtitleFile[]
  videoUrl?: string
  usage?: { durationMs?: number; finalDurationMs?: number }
  derivedNodeIds: string[]
  videoNodeId?: string
  mainUrl?: string
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseSubtitleFiles(raw: unknown): SeedAudioSubtitleFile[] {
  if (!Array.isArray(raw)) return []
  const out: SeedAudioSubtitleFile[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const url = asNonEmptyString(obj.url)
    if (!url) continue
    const format = asNonEmptyString(obj.format)
    out.push({ url, ...(format ? { format } : {}) })
  }
  return out
}

/**
 * 解析锚点节点上的 `seedAudioTransform` 回执；结构不合法（缺 taskType / 非对象）⇒ null。
 * 容错：缺字段给空数组/undefined，不抛错（渲染层降级为不显示对应行）。
 */
export function parseSeedAudioTransformReceipt(raw: unknown): SeedAudioTransformReceipt | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (obj.taskType !== 'separate_audio' && obj.taskType !== 'dubbing_video') return null
  const tracks: SeedAudioTransformTrack[] = []
  if (Array.isArray(obj.tracks)) {
    obj.tracks.forEach((item, i) => {
      if (!item || typeof item !== 'object') return
      const t = item as Record<string, unknown>
      const url = asNonEmptyString(t.url)
      if (!url) return
      const type = asNonEmptyString(t.type)
      const description = asNonEmptyString(t.description)
      tracks.push({
        index: typeof t.index === 'number' && Number.isFinite(t.index) ? t.index : i + 1,
        url,
        ...(type ? { type } : {}),
        ...(description ? { description } : {}),
      })
    })
  }
  const usageRaw = obj.usage
  let usage: SeedAudioTransformReceipt['usage']
  if (usageRaw && typeof usageRaw === 'object' && !Array.isArray(usageRaw)) {
    const u = usageRaw as Record<string, unknown>
    usage = {
      ...(typeof u.durationMs === 'number' ? { durationMs: u.durationMs } : {}),
      ...(typeof u.finalDurationMs === 'number' ? { finalDurationMs: u.finalDurationMs } : {}),
    }
  }
  const derivedNodeIds = Array.isArray(obj.derivedNodeIds)
    ? obj.derivedNodeIds.filter((id): id is string => typeof id === 'string' && !!id)
    : []
  const recordId = asNonEmptyString(obj.recordId)
  const sourceNodeId = asNonEmptyString(obj.sourceNodeId)
  const videoUrl = asNonEmptyString(obj.videoUrl)
  const videoNodeId = asNonEmptyString(obj.videoNodeId)
  const mainUrl = asNonEmptyString(obj.mainUrl)
  return {
    taskType: obj.taskType,
    tracks,
    subtitles: parseSubtitleFiles(obj.subtitles),
    subtitlesSource: parseSubtitleFiles(obj.subtitlesSource),
    derivedNodeIds,
    ...(recordId ? { recordId } : {}),
    ...(sourceNodeId ? { sourceNodeId } : {}),
    ...(videoUrl ? { videoUrl } : {}),
    ...(videoNodeId ? { videoNodeId } : {}),
    ...(mainUrl ? { mainUrl } : {}),
    ...(usage ? { usage } : {}),
  }
}

/**
 * 锚点卡摘要文案：`分轨 · 3 轨` / `翻配 · 日语 · 成片 + 2 轨`。
 * 无回执 / 回执不合法 ⇒ null（调用方据此整行不渲染）。
 * 语种取自锚点 `data.audioTransform.targetLanguage`（worker 回执本身不含语种）。
 */
export function seedAudioTransformSummary(
  data: Record<string, unknown> | undefined | null,
): string | null {
  const receipt = parseSeedAudioTransformReceipt(data?.seedAudioTransform)
  if (!receipt) return null
  const trackCount = receipt.tracks.length
  if (receipt.taskType === 'separate_audio') return `分轨 · ${trackCount} 轨`
  const transformRaw = data?.audioTransform
  const transform =
    transformRaw && typeof transformRaw === 'object' && !Array.isArray(transformRaw)
      ? (transformRaw as Record<string, unknown>)
      : {}
  const langCode = asNonEmptyString(transform.targetLanguage)
  const langLabel = langCode ? seedAudioDubbingLanguageLabel(langCode) : ''
  const hasVideo = Boolean(receipt.videoNodeId || receipt.videoUrl)
  const parts: string[] = ['翻配']
  if (langLabel) parts.push(langLabel)
  const tail: string[] = []
  if (hasVideo) tail.push('成片')
  if (trackCount > 0) tail.push(`${trackCount} 轨`)
  if (tail.length) parts.push(tail.join(' + '))
  return parts.join(' · ')
}

/** 派生音轨节点角标：`轨 1 · 人声`（缺 trackIndex ⇒ null 不显示）。 */
export function seedAudioTrackBadge(data: Record<string, unknown> | undefined | null): string | null {
  const idx = data?.trackIndex
  if (typeof idx !== 'number' || !Number.isFinite(idx)) return null
  const type = asNonEmptyString(data?.trackType)
  return `轨 ${idx}${type ? ` · ${type}` : ''}`
}
