/**
 * 火山方舟 **Seed-Audio 1.5**（`doubao-seed-audio-1-5-261128`）适配器。
 *
 * 协议与既有三个音频 provider 都不同（2026-12-31 一手核实官方
 * `generate-audio-api.md`）：
 * - `POST {base}/contents/generations`，`Authorization: Bearer $ARK_API_KEY`；
 * - **同步返回、非流式**：一次请求直接回全部产物 URL（音频/字幕/成品视频）；
 * - 四类任务互斥，靠 `content[].role` 判别（`reference_audio` / `reference_image` /
 *   `reference_video` / `separate_audio` / `dubbing_video`），**无默认值**；
 * - 产物 URL **只存 24h / 最多下载 100 次** ⇒ 调用方必须立即转存自有存储
 *   （`transloadSeedAudioArtifacts`），上游 URL 绝不落库、不下发画布；
 * - 单次输出 ≤6 分钟；视频翻配官方标注 **10 分钟级** ⇒ `boundedFetch` 必须给
 *   独立的长超时预算（不得沿用 45s 默认，也不得裸 fetch —— 砂蓝老虎挂死事故同族）。
 *
 * ⚠️ 本文件只做「构造请求 / 校验响应 / 转存产物」三件事；**不**做计费、**不**做
 * 记录与画布写入（那是 server 的 `studio.service` 与 agent 工具的职责）。
 * 参数合法性在此**前置拒绝**（结构化显式声明：`task_type` 必填、互斥即报错），
 * 避免把非法组合发给上游换一个不可判读的 4xx。
 */
import type { AudioTaskType } from '@lnkpi/shared'
import { boundedFetch } from './upstream-fetch'

/** 官方 Model ID（Catalog `gatewayModelId` 与本值同源）。 */
export const SEED_AUDIO_MODEL_ID = 'doubao-seed-audio-1-5-261128'

/** Content Generation 端点路径（拼接在 baseUrl 之后）。 */
export const SEED_AUDIO_GENERATE_PATH = '/contents/generations'

/** 方舟默认 baseUrl（BYOK 渠道 baseUrl 缺省值）。 */
export const SEED_AUDIO_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'

/**
 * 生成/参考/分轨的超时上界：单次输出 ≤6min，模型生成可能更慢 ⇒ 给 10 分钟。
 * 记录先行 + 后台 worker 承接，不会阻塞请求线程。
 */
export const SEED_AUDIO_GENERATION_TIMEOUT_MS = 600_000

/** 视频翻配官方标注 10 分钟级 ⇒ 给 15 分钟上界（最慢一档，独立预算）。 */
export const SEED_AUDIO_DUBBING_TIMEOUT_MS = 900_000

/** 产物转存（下载上游 24h URL）单次超时。 */
export const SEED_AUDIO_TRANSLOAD_TIMEOUT_MS = 120_000

/** 提示词字符上限（官方 ≤10000，超出上游自动截断）。 */
export const SEED_AUDIO_PROMPT_MAX_CHARS = 10_000

/** 参考音频数量上限（每段 [2,30]s、合计 ≤180s、≤15MB/段）。 */
export const SEED_AUDIO_MAX_REFERENCE_AUDIOS = 6

/** 生成任务类（T2A / 参考生音频）——`run_audio_generation` 承载。 */
export const SEED_AUDIO_GENERATION_TASKS: readonly AudioTaskType[] = [
  'text_to_audio',
  'reference_audio',
  'reference_image',
  'reference_video',
]

/** 资产变换类任务——分轨/翻配（P1 专用窄工具承载）。 */
export const SEED_AUDIO_TRANSFORM_TASKS: readonly AudioTaskType[] = ['separate_audio', 'dubbing_video']

export type SeedAudioOutputFormat = 'wav' | 'mp3' | 'pcm' | 'ogg_opus'

export type SeedAudioIncludeItem =
  | 'video_url'
  | 'subtitles.srt'
  | 'subtitles.jsonl'
  | 'subtitles_source.srt'
  | 'subtitles_source.jsonl'

export interface SeedAudioAudioConfig {
  /** 采样率：wav/mp3/pcm 8000/16000/24000/32000/44100/48000，ogg_opus 仅 48000。 */
  sampleRate?: number
  /** [-50,100]；分轨/翻配传入报错；输出成品视频时禁传。 */
  speechRate?: number
  /** [-50,100]；分轨/翻配不支持。 */
  loudnessRate?: number
  /** [-12,12]；分轨/翻配不支持。 */
  pitchRate?: number
}

export interface SeedAudioGlossaryItem {
  source: string
  target?: string
}

export interface SeedAudioDubbingConfig {
  /** 目标语种（30 语种代码，如 zh / en / ja / fr / es-MX / pt-BR / hi）。 */
  targetLanguage: string
  /** 外部 SRT 字幕 URL；与 glossaries 互斥。 */
  customSubtitleUrl?: string
  /** ≤20 词对；source≠target 术语词、source=target 热词；与 customSubtitleUrl 互斥。 */
  glossaries?: SeedAudioGlossaryItem[]
  /** 人声增强四档（无额外计费）。 */
  dialogueEnhancement?: 'off' | 'low' | 'medium' | 'high'
  /** 响度模式。 */
  loudnessMode?: 'fixed' | 'adaptive'
}

export interface SeedAudioRequest {
  model?: string
  taskType: AudioTaskType
  /** 生成/参考/分轨必填（≤10000 字符）；翻配**禁止**传入。 */
  prompt?: string
  /** reference_audio（≤6）/ separate_audio（恰好 1）。支持 HTTP(S) URL、Base64、speaker://、file://。 */
  audioUrls?: string[]
  /** reference_image（恰好 1，≤10MB，不能与音频/视频同传）。 */
  imageUrl?: string
  /** reference_video / dubbing_video（恰好 1）。 */
  videoUrl?: string
  audioConfig?: SeedAudioAudioConfig
  dubbingConfig?: SeedAudioDubbingConfig
  include?: SeedAudioIncludeItem[]
  outputFormat?: SeedAudioOutputFormat
  /** 默认 false；true 在音频末尾加音频节奏标识。 */
  watermark?: boolean
}

export interface SeedAudioResult {
  requestId: string
  model?: string
  audios: Array<{ url: string; type?: string; description?: string }>
  subtitles: Array<{ format?: string; url: string }>
  subtitlesSource: Array<{ format?: string; url: string }>
  videoUrl?: string
  usage: { durationMs: number; finalDurationMs?: number }
  outputFormat?: string
}

/** 契约错（参数组合非法）——调用方应把它当 400 处理，不重试。 */
export class SeedAudioContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SeedAudioContractError'
  }
}

const VALID_INCLUDES: ReadonlySet<string> = new Set([
  'video_url',
  'subtitles.srt',
  'subtitles.jsonl',
  'subtitles_source.srt',
  'subtitles_source.jsonl',
])

const VALID_SAMPLE_RATES: ReadonlySet<number> = new Set([8000, 16000, 24000, 32000, 44100, 48000])
const VALID_DIALOGUE_ENHANCEMENT: ReadonlySet<string> = new Set(['off', 'low', 'medium', 'high'])
const VALID_LOUDNESS_MODE: ReadonlySet<string> = new Set(['fixed', 'adaptive'])
const VALID_OUTPUT_FORMATS: ReadonlySet<string> = new Set(['wav', 'mp3', 'pcm', 'ogg_opus'])

function inRange(v: number | undefined, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}

/**
 * 构造并**校验**请求体（纯函数）。任何互斥/范围违规一律抛
 * {@link SeedAudioContractError}——不静默丢弃、不猜测默认任务。
 */
export function buildSeedAudioRequestBody(req: SeedAudioRequest): Record<string, unknown> {
  const task = req.taskType
  if (!task) throw new SeedAudioContractError('task_type 必填：Seed-Audio 1.5 四类任务互斥、无默认值')

  const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : ''
  if (prompt.length > SEED_AUDIO_PROMPT_MAX_CHARS) {
    throw new SeedAudioContractError(
      `提示词超长：${prompt.length} 字符，上限 ${SEED_AUDIO_PROMPT_MAX_CHARS}`,
    )
  }

  const audioUrls = (req.audioUrls ?? []).map((u) => String(u ?? '').trim()).filter(Boolean)
  const imageUrl = (req.imageUrl ?? '').trim()
  const videoUrl = (req.videoUrl ?? '').trim()

  if (audioUrls.length > SEED_AUDIO_MAX_REFERENCE_AUDIOS && task !== 'separate_audio') {
    throw new SeedAudioContractError(
      `参考音频超过上限：最多 ${SEED_AUDIO_MAX_REFERENCE_AUDIOS} 段，当前 ${audioUrls.length} 段`,
    )
  }

  // 图片/音频/视频 互斥（官方：reference_image 不能与音频/视频同时传入）
  if (imageUrl && (audioUrls.length > 0 || videoUrl)) {
    throw new SeedAudioContractError('reference_image 不能与音频或视频参考同时传入（官方互斥）')
  }

  const content: Array<Record<string, unknown>> = []

  if (task === 'dubbing_video') {
    if (prompt) throw new SeedAudioContractError('视频翻配（dubbing_video）禁止传提示词')
    if (!videoUrl) throw new SeedAudioContractError('视频翻配（dubbing_video）必须传 1 段视频')
    if (audioUrls.length > 0 || imageUrl) {
      throw new SeedAudioContractError('视频翻配（dubbing_video）禁止传音频/图片参考')
    }
    if (!req.dubbingConfig?.targetLanguage) {
      throw new SeedAudioContractError('视频翻配（dubbing_video）必须传 dubbing_config.target_language')
    }
    content.push({ type: 'video_url', video_url: { url: videoUrl }, role: 'dubbing_video' })
  } else {
    if (!prompt) throw new SeedAudioContractError(`任务 ${task} 必须传提示词（prompt）`)
    content.push({ type: 'text', text: prompt })

    if (task === 'text_to_audio') {
      if (audioUrls.length > 0 || imageUrl || videoUrl) {
        throw new SeedAudioContractError('文生音频（text_to_audio）不接受任何参考素材')
      }
    } else if (task === 'reference_audio') {
      if (audioUrls.length === 0) throw new SeedAudioContractError('reference_audio 至少需要 1 段参考音频')
      if (imageUrl || videoUrl) throw new SeedAudioContractError('reference_audio 不能同时传图片/视频参考')
      for (const url of audioUrls) content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })
    } else if (task === 'reference_image') {
      if (!imageUrl) throw new SeedAudioContractError('reference_image 必须传 1 张图片')
      if (audioUrls.length > 0 || videoUrl) throw new SeedAudioContractError('reference_image 不能同时传音频/视频')
      content.push({ type: 'image_url', image_url: { url: imageUrl }, role: 'reference_image' })
    } else if (task === 'reference_video') {
      if (!videoUrl) throw new SeedAudioContractError('reference_video 必须传 1 段视频')
      content.push({ type: 'video_url', video_url: { url: videoUrl }, role: 'reference_video' })
      for (const url of audioUrls) content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })
    } else if (task === 'separate_audio') {
      if (audioUrls.length !== 1) {
        throw new SeedAudioContractError('音频分轨（separate_audio）必须恰好传 1 段音频')
      }
      if (imageUrl || videoUrl) throw new SeedAudioContractError('音频分轨（separate_audio）不接受图片/视频')
      content.push({ type: 'audio_url', audio_url: { url: audioUrls[0] }, role: 'separate_audio' })
    } else {
      throw new SeedAudioContractError(`未知任务类型：${String(task)}`)
    }
  }

  // audio_config：分轨/翻配禁传 speech_rate/loudness_rate/pitch_rate（官方明确报错）
  const body: Record<string, unknown> = {
    model: req.model ?? SEED_AUDIO_MODEL_ID,
    content,
  }
  const ac = req.audioConfig ?? {}
  const allowProsody = task !== 'separate_audio' && task !== 'dubbing_video'
  const allowAudioConfig = task !== 'dubbing_video'
  if (allowAudioConfig) {
    const audioConfig: Record<string, unknown> = {}
    if (ac.sampleRate !== undefined) {
      if (!VALID_SAMPLE_RATES.has(ac.sampleRate)) {
        throw new SeedAudioContractError(`audio_config.sample_rate 非法：${ac.sampleRate}`)
      }
      audioConfig.sample_rate = ac.sampleRate
    }
    if (allowProsody) {
      if (ac.speechRate !== undefined) {
        if (!inRange(ac.speechRate, -50, 100)) {
          throw new SeedAudioContractError('audio_config.speech_rate 超出范围 [-50,100]')
        }
        audioConfig.speech_rate = ac.speechRate
      }
      if (ac.loudnessRate !== undefined) {
        if (!inRange(ac.loudnessRate, -50, 100)) {
          throw new SeedAudioContractError('audio_config.loudness_rate 超出范围 [-50,100]')
        }
        audioConfig.loudness_rate = ac.loudnessRate
      }
      if (ac.pitchRate !== undefined) {
        if (!inRange(ac.pitchRate, -12, 12)) {
          throw new SeedAudioContractError('audio_config.pitch_rate 超出范围 [-12,12]')
        }
        audioConfig.pitch_rate = ac.pitchRate
      }
    } else if (ac.speechRate !== undefined || ac.loudnessRate !== undefined || ac.pitchRate !== undefined) {
      throw new SeedAudioContractError(
        `${task} 不支持 speech_rate/loudness_rate/pitch_rate（官方传入即报错）`,
      )
    }
    if (Object.keys(audioConfig).length > 0) body.audio_config = audioConfig
  }

  // dubbing_config（仅翻配）
  if (req.dubbingConfig) {
    if (task !== 'dubbing_video') {
      throw new SeedAudioContractError('dubbing_config 只适用于 dubbing_video 任务')
    }
    const dc = req.dubbingConfig
    if (dc.customSubtitleUrl && dc.glossaries && dc.glossaries.length > 0) {
      throw new SeedAudioContractError('dubbing_config.custom_subtitle 与 glossaries 互斥（官方）')
    }
    if (dc.glossaries && dc.glossaries.length > 20) {
      throw new SeedAudioContractError('glossaries 最多 20 个词对')
    }
    if (dc.dialogueEnhancement && !VALID_DIALOGUE_ENHANCEMENT.has(dc.dialogueEnhancement)) {
      throw new SeedAudioContractError(`dialogue_enhancement 非法：${dc.dialogueEnhancement}`)
    }
    if (dc.loudnessMode && !VALID_LOUDNESS_MODE.has(dc.loudnessMode)) {
      throw new SeedAudioContractError(`loudness_mode 非法：${dc.loudnessMode}`)
    }
    const out: Record<string, unknown> = { target_language: dc.targetLanguage }
    if (dc.customSubtitleUrl) out.custom_subtitle = { format: 'srt', url: dc.customSubtitleUrl }
    if (dc.glossaries?.length) {
      out.glossaries = dc.glossaries.map((g) => ({
        source: g.source,
        ...(g.target !== undefined ? { target: g.target } : {}),
      }))
    }
    if (dc.dialogueEnhancement) out.dialogue_enhancement = dc.dialogueEnhancement
    if (dc.loudnessMode) out.loudness_mode = dc.loudnessMode
    body.dubbing_config = out
  }

  // include
  if (req.include?.length) {
    for (const item of req.include) {
      if (!VALID_INCLUDES.has(item)) throw new SeedAudioContractError(`include 非法项：${item}`)
    }
    if (req.include.includes('video_url') && task !== 'reference_video' && task !== 'dubbing_video') {
      throw new SeedAudioContractError('include.video_url 仅 TV2A/TAV2A/翻配任务可用')
    }
    if (
      (req.include.includes('subtitles_source.srt') || req.include.includes('subtitles_source.jsonl')) &&
      task !== 'dubbing_video'
    ) {
      throw new SeedAudioContractError('include.subtitles_source.* 仅视频翻配任务可用')
    }
    body.include = req.include
  }

  if (req.outputFormat !== undefined) {
    if (!VALID_OUTPUT_FORMATS.has(req.outputFormat)) {
      throw new SeedAudioContractError(`output_format 非法：${req.outputFormat}`)
    }
    body.output_format = req.outputFormat
  }
  if (req.watermark !== undefined) body.watermark = req.watermark

  return body
}

/** 严格解析响应（缺 `usage.duration_ms` 或产物 URL ⇒ 显式失败，不返回半成品）。 */
export function parseSeedAudioResponse(input: unknown): SeedAudioResult {
  if (!input || typeof input !== 'object') throw new Error('Seed-Audio 响应为空或非对象')
  const json = input as Record<string, unknown>
  const err = json.error
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; message?: unknown }
    throw new Error(`Seed-Audio API error: ${String(e.code ?? '')} ${String(e.message ?? '')}`.trim())
  }
  const content = json.content
  if (!content || typeof content !== 'object') {
    throw new Error(`Seed-Audio 响应缺少 content：${JSON.stringify(json).slice(0, 200)}`)
  }
  const c = content as Record<string, unknown>
  const rawAudios = c.audios
  if (!Array.isArray(rawAudios) || rawAudios.length === 0) {
    throw new Error('Seed-Audio 响应未返回任何音频产物')
  }
  const audios = rawAudios.map((item) => {
    const it = (item ?? {}) as Record<string, unknown>
    const url = typeof it.url === 'string' ? it.url.trim() : ''
    if (!url) throw new Error('Seed-Audio 音频产物缺少 url')
    return {
      url,
      ...(typeof it.type === 'string' ? { type: it.type } : {}),
      ...(typeof it.description === 'string' ? { description: it.description } : {}),
    }
  })
  const withFormat = (raw: unknown): Array<{ format?: string; url: string }> =>
    (Array.isArray(raw) ? raw : []).map((item) => {
      const it = (item ?? {}) as Record<string, unknown>
      const url = typeof it.url === 'string' ? it.url.trim() : ''
      if (!url) throw new Error('Seed-Audio 字幕产物缺少 url')
      return { ...(typeof it.format === 'string' ? { format: it.format } : {}), url }
    })
  const subtitles = withFormat(c.subtitles)
  const subtitlesSource = withFormat(c.subtitles_source ?? c.subtitlesSource)
  const videoUrl = typeof c.video_url === 'string' && c.video_url.trim() ? c.video_url.trim() : undefined
  const usageRaw = (json.usage ?? {}) as Record<string, unknown>
  const durationMs = typeof usageRaw.duration_ms === 'number' ? usageRaw.duration_ms : NaN
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    throw new Error('Seed-Audio 响应缺少 usage.duration_ms（无法核验时长与计费依据）')
  }
  const finalDurationMs =
    typeof usageRaw.final_duration_ms === 'number' && Number.isFinite(usageRaw.final_duration_ms)
      ? usageRaw.final_duration_ms
      : undefined
  return {
    requestId: typeof json.id === 'string' ? json.id : '',
    ...(typeof json.model === 'string' ? { model: json.model } : {}),
    audios,
    subtitles,
    subtitlesSource,
    ...(videoUrl ? { videoUrl } : {}),
    usage: { durationMs, ...(finalDurationMs !== undefined ? { finalDurationMs } : {}) },
    ...(typeof json.output_format === 'string' ? { outputFormat: json.output_format } : {}),
  }
}

export class SeedAudioProvider {
  constructor(
    private apiKey: string,
    private baseUrl: string = SEED_AUDIO_DEFAULT_BASE_URL,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async generate(req: SeedAudioRequest): Promise<SeedAudioResult> {
    const body = buildSeedAudioRequestBody(req)
    const timeoutMs =
      req.taskType === 'dubbing_video' ? SEED_AUDIO_DUBBING_TIMEOUT_MS : SEED_AUDIO_GENERATION_TIMEOUT_MS
    const base = this.baseUrl.replace(/\/+$/, '')
    const res = await boundedFetch(this.fetchImpl, `${base}${SEED_AUDIO_GENERATE_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      timeoutMs,
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`Seed-Audio API ${res.status}: ${text.slice(0, 300)}`)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(`Seed-Audio API 返回非 JSON：${text.slice(0, 200)}`)
    }
    return parseSeedAudioResponse(parsed)
  }
}

/** 产物转存口（server 侧注入 `upload.saveUserFile`）。 */
export interface SeedAudioArtifactSink {
  save(input: { buffer: Buffer; fileName: string; mimeType: string }): Promise<{ url: string }>
}

function extOf(url: string, fallback: string): string {
  try {
    const p = new URL(url).pathname
    const m = /\.[a-zA-Z0-9]{1,5}$/.exec(p)
    if (m) return m[0].toLowerCase()
  } catch {
    /* 非法 URL ⇒ 用 fallback */
  }
  return fallback
}

const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pcm': 'audio/pcm',
  '.opus': 'audio/opus',
  '.ogg': 'audio/ogg',
}
const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
}
const SUBTITLE_MIME: Record<string, string> = {
  '.srt': 'application/x-subrip',
  '.jsonl': 'application/jsonl',
}

/**
 * 把方舟返回的 **24h 临时 URL 全部转存到自有存储**（`sink`），返回全部 URL 已被替换的
 * 新结果。任何一件转存失败 ⇒ 整单失败（抛错）：绝不把「一半自有、一半上游临时 URL」
 * 的结果落库 —— 上游 URL 过期后就是一条看起来成功、实际打不开的记录。
 */
export async function transloadSeedAudioArtifacts(
  result: SeedAudioResult,
  sink: SeedAudioArtifactSink,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<SeedAudioResult> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const timeoutMs = opts.timeoutMs ?? SEED_AUDIO_TRANSLOAD_TIMEOUT_MS
  const pull = async (url: string, fileName: string, mimeType: string): Promise<string> => {
    const res = await boundedFetch(fetchImpl, url, { timeoutMs })
    if (!res.ok) throw new Error(`Seed-Audio 产物转存失败 ${res.status}: ${url.slice(0, 120)}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length === 0) throw new Error(`Seed-Audio 产物为空：${url.slice(0, 120)}`)
    const saved = await sink.save({ buffer, fileName, mimeType })
    return saved.url
  }

  const audios: SeedAudioResult['audios'] = []
  for (let i = 0; i < result.audios.length; i++) {
    const a = result.audios[i]!
    const ext = extOf(a.url, '.mp3')
    const url = await pull(a.url, `seed-audio-${i + 1}${ext}`, AUDIO_MIME[ext] ?? 'audio/mpeg')
    audios.push({ ...a, url })
  }
  const subtitles: SeedAudioResult['subtitles'] = []
  for (let i = 0; i < result.subtitles.length; i++) {
    const s = result.subtitles[i]!
    const ext = extOf(s.url, s.format && s.format.includes('jsonl') ? '.jsonl' : '.srt')
    const url = await pull(s.url, `seed-audio-subtitle-${i + 1}${ext}`, SUBTITLE_MIME[ext] ?? 'text/plain')
    subtitles.push({ ...s, url })
  }
  const subtitlesSource: SeedAudioResult['subtitlesSource'] = []
  for (let i = 0; i < result.subtitlesSource.length; i++) {
    const s = result.subtitlesSource[i]!
    const ext = extOf(s.url, s.format && s.format.includes('jsonl') ? '.jsonl' : '.srt')
    const url = await pull(s.url, `seed-audio-source-subtitle-${i + 1}${ext}`, SUBTITLE_MIME[ext] ?? 'text/plain')
    subtitlesSource.push({ ...s, url })
  }
  let videoUrl: string | undefined
  if (result.videoUrl) {
    const ext = extOf(result.videoUrl, '.mp4')
    videoUrl = await pull(result.videoUrl, `seed-audio-video${ext}`, VIDEO_MIME[ext] ?? 'video/mp4')
  }
  return { ...result, audios, subtitles, subtitlesSource, ...(videoUrl ? { videoUrl } : {}) }
}
