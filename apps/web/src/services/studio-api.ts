import { api } from './api'
import type {
  GenerationDiagnostic,
  GenerationRefPayload,
  MediaInfo,
  MediaRefPreflight,
  ProbedMediaFile,
} from '@lnkpi/shared'

export type StudioRefPayload = GenerationRefPayload

export interface CanvasGenerationScope {
  sessionId?: string
  nodeId?: string
}

export interface GenerationRecord {
  id: string
  type: string
  prompt: string
  model?: string | null
  url?: string | null
  status: string
  metadata?: string | null
  sessionId?: string | null
  nodeId?: string | null
  createdAt: string
  mediaInfo?: MediaInfo
  refPreflight?: MediaRefPreflight
}

export interface AudioGenerateOptions {
  voice?: string
  emotion?: string
  language?: string
  speed?: number
  volume?: number
  pitch?: number
  model?: string
  /** 音频二阶分类；缺省视作 voice（存量节点不写此字段） */
  kind?: 'voice' | 'design' | 'music'
  /** design：角色→音色表 */
  roles?: Array<{ role: string; voice: string }>
  /** design：脚本段（`()` 语气、`[]` 音效） */
  scripts?: Array<{ role?: string; text: string }>
  instruction?: string
  /** music：风格描述 / 歌词 / 纯音乐 */
  caption?: string
  lyrics?: string
  instrumental?: boolean
  // ── Seed-Audio 1.5 显式任务参数（`buildSeedAudioGenerateOptions` 输出） ──
  /** 显式任务类：text_to_audio / reference_audio / reference_image / reference_video */
  taskType?: string
  /** 需要随结果一并返回的附加产物（如字幕） */
  include?: string[]
  /** 是否加水印；默认 false（仅 true 时输出） */
  watermark?: boolean
  /** 输出格式：mp3 / wav / pcm / ogg_opus */
  outputFormat?: string
  /** 采样率；ogg_opus 仅 48000 */
  sampleRate?: number
  /** 语速 [-50,100] */
  speechRate?: number
  /** 响度 [-50,100] */
  loudnessRate?: number
  /** 音高 [-12,12] */
  pitchRate?: number
}

export interface AudioTransformStartDto {
  sessionId: string
  sourceNodeId: string
  taskType: 'separate_audio' | 'dubbing_video'
  model?: string
  /** 仅分轨（拆分策略） */
  prompt?: string
  /** 仅翻配必填（30 语种短码） */
  targetLanguage?: string
  glossary?: Array<{ source: string; target?: string }>
  customSubtitleUrl?: string
  dialogueEnhancement?: 'off' | 'low' | 'medium' | 'high'
  loudnessMode?: 'fixed' | 'adaptive'
  /** 翻配是否同时输出成片视频；默认 true */
  includeVideo?: boolean
  outputFormat?: string
  sampleRate?: number
}

export interface AudioTransformStartResult {
  anchorNodeId: string
  status: 'generating'
}

export interface ImageSliceResult {
  urls: string[]
  cols: number
  rows: number
  width?: number
  height?: number
}

function scopeBody(scope?: CanvasGenerationScope) {
  if (!scope?.sessionId && !scope?.nodeId) return {}
  return {
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
    ...(scope.nodeId ? { nodeId: scope.nodeId } : {}),
  }
}

export const studioApi = {
  listGenerations: (opts?: { type?: string; sessionId?: string } | string) => {
    const params = typeof opts === 'string' ? { type: opts } : opts
    return api.get<{ data: GenerationRecord[] }>('/studio/generations', { params })
  },
  getGeneration: (id: string) =>
    api.get<{ data: GenerationRecord }>(`/studio/generations/${id}`),
  generateImage: (
    prompt: string,
    model?: string,
    aspectRatio?: string,
    refs?: StudioRefPayload[],
    mentionedKeys?: string[],
    resolution?: string,
    count?: number,
    signal?: AbortSignal,
    scope?: CanvasGenerationScope,
  ) =>
    api.post<{ data: GenerationRecord }>(
      '/studio/image/generate',
      { prompt, model, aspectRatio, refs, mentionedKeys, resolution, count, ...scopeBody(scope) },
      { timeout: 300_000, signal },
    ),
  generateImageVariation: (
    prompt: string,
    basePrompt?: string,
    model?: string,
    signal?: AbortSignal,
    scope?: CanvasGenerationScope,
  ) =>
    api.post<{ data: GenerationRecord }>(
      '/studio/image/variation',
      { prompt, basePrompt, model, ...scopeBody(scope) },
      { timeout: 300_000, signal },
    ),
  editImage: (
    body: {
      prompt: string
      imageUrl: string
      maskUrl: string
      /** 精修模型 key（白名单：IMAGE_EDIT_MODEL_KEYS），服务端校验，白名单外 400。 */
      model?: string
      /** 输出尺寸档位（白名单：IMAGE2_EDIT_SIZES），'auto' 跟随原图。 */
      size?: string
      /** 通道模式：inpaint 蒙版选区精修/局部重绘 / outpaint 扩图（服务端白名单校验）。 */
      mode?: 'inpaint' | 'outpaint'
      /** 替换参考图（元素编辑/重绘「+」上传）：追加进 image_urls 供模型做对象替换。 */
      referenceImageUrls?: string[]
      /** 扩图起止边（Task 7 接线）：原图尺寸 / 新画布尺寸，对象契约对齐服务端 DTO。 */
      outpaintFrom?: { width: number; height: number }
      outpaintTo?: { width: number; height: number }
      parentRecordId?: string
      parentVersionId?: string
    } & CanvasGenerationScope,
    signal?: AbortSignal,
  ) =>
    api.post<{ data: GenerationRecord }>(
      '/studio/image/edit',
      { ...body, ...scopeBody({ sessionId: body.sessionId, nodeId: body.nodeId }) },
      { timeout: 300_000, signal },
    ),
  segmentImage: (body: { imageUrl: string; x: number; y: number; label?: 0 | 1 }) =>
    api.post<{ data: { maskUrl: string } }>('/studio/image/segment', body),
  /** 元素编辑焦点识别：点/多点/框提示 → SAM 对象蒙版 + 识图命名（bbox 为原图像素）。 */
  recognizeElement: (
    body: {
      imageUrl: string
      x?: number
      y?: number
      label?: 0 | 1
      points?: { x: number; y: number; label?: 0 | 1 }[]
      box?: { x1: number; y1: number; x2: number; y2: number }
      dilate?: number
      model?: string
    },
    signal?: AbortSignal,
  ) =>
    api.post<{
      data: { name: string; maskUrl: string; bbox: { x: number; y: number; width: number; height: number } }
    }>('/studio/element-recognize', body, { timeout: 60_000, signal }),
  mattingImage: (body: { imageUrl: string }, signal?: AbortSignal) =>
    api.post<{ data: { url: string } }>('/studio/image/matting', body, { timeout: 45_000, signal }),
  imageSlice: async (
    body: { sourceUrl: string; cols: number; rows: number; sessionId: string },
    opts?: { timeout?: number },
  ): Promise<ImageSliceResult> => {
    const { data: res } = await api.post<{ data: ImageSliceResult }>(
      '/studio/image/slice',
      body,
      { timeout: opts?.timeout ?? 120_000 },
    )
    return res.data
  },
  generateText: (
    prompt: string,
    model?: string,
    refs?: StudioRefPayload[],
    mentionedKeys?: string[],
    signal?: AbortSignal,
    thinking?: boolean,
    thinkingEffort?: 'high' | 'max',
    scope?: CanvasGenerationScope,
  ) =>
    api.post<{ data: GenerationRecord }>(
      '/studio/text/generate',
      {
        prompt,
        model,
        refs,
        mentionedKeys,
        thinking,
        thinkingEffort,
        ...scopeBody(scope),
      },
      { timeout: thinking ? 300_000 : 180_000, signal },
    ),
  generateVideo: (
    prompt: string,
    model?: string,
    duration?: number,
    aspectRatio?: string,
    refs?: StudioRefPayload[],
    mentionedKeys?: string[],
    resolution?: string,
    crop?: string,
    referenceImageUrl?: string,
    signal?: AbortSignal,
    scope?: CanvasGenerationScope,
    videoMode?: string,
    generateAudio?: boolean,
  ) =>
    api.post<{ data: GenerationRecord }>(
      '/studio/video/generate',
      {
        prompt,
        model,
        duration,
        aspectRatio,
        refs,
        mentionedKeys,
        resolution,
        crop,
        referenceImageUrl,
        videoMode,
        generateAudio,
        ...scopeBody(scope),
      },
      { timeout: 60_000, signal },
    ),
  startVideoGeneration: (
    prompt: string,
    model?: string,
    duration?: number,
    aspectRatio?: string,
    refs?: StudioRefPayload[],
    mentionedKeys?: string[],
    resolution?: string,
    crop?: string,
    referenceImageUrl?: string,
    signal?: AbortSignal,
    scope?: CanvasGenerationScope,
    videoMode?: string,
    generateAudio?: boolean,
    seed?: number,
    negativePrompt?: string,
    videoTaskType?: string,
    draft?: boolean,
  ) =>
    api.post<{ data: GenerationRecord & { generationStartedAt?: string } }>(
      '/studio/video/start',
      {
        prompt,
        model,
        duration,
        aspectRatio,
        refs,
        mentionedKeys,
        resolution,
        crop,
        referenceImageUrl,
        videoMode,
        generateAudio,
        seed,
        negativePrompt,
        videoTaskType,
        draft,
        ...scopeBody(scope),
      },
      { timeout: 60_000, signal },
    ),
  generateAudio: (
    text: string,
    options?: AudioGenerateOptions,
    refs?: StudioRefPayload[],
    mentionedKeys?: string[],
    signal?: AbortSignal,
    scope?: CanvasGenerationScope,
  ) =>
    api.post<{ data: GenerationRecord & { url?: string } }>(
      '/studio/audio/generate',
      { text, ...options, refs, mentionedKeys, ...scopeBody(scope) },
      { timeout: 60_000, signal },
    ),
  /**
   * Seed-Audio 1.5 资产变换（分轨 / 翻配）用户态发起：服务端建任务锚点 + 自动连线，
   * detached worker 完成后派生音轨 / 翻配成片节点。返回体**不包络**（axios 不解包）。
   */
  startAudioTransform: (dto: AudioTransformStartDto) =>
    api.post<AudioTransformStartResult>('/audio-transform/start', dto, { timeout: 60_000 }),
  confirmPlatformFallback: (id: string) =>
    api.post<{ data: GenerationRecord }>(`/studio/generations/${id}/confirm-platform-fallback`, {}, {
      timeout: 120_000,
    }),
  cancelPlatformFallback: (id: string) =>
    api.post<{ data: GenerationRecord }>(`/studio/generations/${id}/cancel-platform-fallback`),
  cancelGeneration: (id: string) =>
    api.post<{ data: GenerationRecord }>(`/studio/generations/${id}/cancel`),
  getGenerationDiagnostic: (id: string) =>
    api
      .get<{ data: GenerationDiagnostic }>(`/studio/generations/${id}/diagnostic`)
      .then((r) => r.data.data),
  probeMedia: async (url: string): Promise<ProbedMediaFile> => {
    const { data: res } = await api.get<{ data: ProbedMediaFile }>('/studio/media-probe', {
      params: { url },
    })
    return res.data
  },
}
