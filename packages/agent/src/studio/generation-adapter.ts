import {
  assertMiniMaxH3ReferenceLimits,
  clampImageGenerationInput,
  clampVideoGenerationInput,
  formatImageResolutionForProvider,
  resolveImageGatewayModelId,
  resolveImageModelProfile,
  resolveVideoModelProfile,
  isAgnesVideo25Family,
  resolveAgnesNativeMode,
  resolveNativeVideoMode,
  videoTaskTypePreconditions,
  resolveVideoModelCapabilities,
  videoModeForbidsAspectRatio,
  usesNativeImageRefs,
  isApimartBackedImageModel,
  SUPPORTED_ASPECT_RATIOS,
  type ImageRefWire,
  type ImageResolutionTier,
  type ImageResponseMode,
  type VideoRefWire,
  type VideoResponseMode,
  type SeedanceVariantTag,
  resolveModelKeyFromRows,
  resolveImageSize,
  STUDIO_MODEL_CATALOG,
  type StudioModelEntry,
  type StudioModality,
  isSeedance1x,
} from '@lnkpi/shared'
import {
  buildVideoReferenceBundle,
  inferVideoScenario,
  type FrameRoles,
  type VideoMode,
  type VideoReferenceBundle,
  type VideoScenario,
} from './video-refs'

export interface AdapterMeta {
  modelKey: string
  gatewayModelId: string
  nativeParams: Record<string, unknown>
  promptPrefixApplied?: string
  droppedFields: Array<{ field: string; reason: string }>
  refImageMode?: 'native' | 'primary_image' | 'prompt_url_tags' | 'none'
  referenceImageCount?: number
  responseMode?: ImageResponseMode | VideoResponseMode
  refWire?: ImageRefWire | VideoRefWire
  /** P2：本请求实际赋过的帧角色（authority 生产者单一出处，见 video-refs.deriveFrameAuthority）。 */
  frameRoles?: FrameRoles
  scenario?: VideoScenario
  refVideoMode?: 'native' | 'metadata_only' | 'none'
  refAudioMode?: 'native' | 'metadata_only' | 'none'
  referenceVideoCount?: number
  referenceAudioCount?: number
  /** 上游原生模式（text/reference/keyframe…），供 agent 与用户复算选模依据。 */
  effectiveNativeMode?: string
  /** 命中哪一级选模判据（显式/语义/数量/兜底）。 */
  modeReason?: string
  modelFallback?: boolean
  variantTag?: SeedanceVariantTag
}

export interface BuiltAudioRequest {
  text: string
  options: {
    model: string
    voice?: string
    speed?: number
    volume?: number
    pitch?: number
    emotion?: string
    /** StepFun 的自然语言指导（`instruction`）：不进入朗读内容，仅控制演绎。 */
    instruction?: string
  }
  meta: AdapterMeta
}

const LANGUAGE_LABELS: Record<string, string> = {
  zh: '中文',
  en: 'English',
  ja: '日语',
  ko: '韩语',
}

/**
 * `emotion` → StepFun `instruction` 的措辞表。
 *
 * ⚠️ **只映射非中性情绪**：`neutral` 命中时返回 undefined ⇒ 不发 instruction。
 * 上游默认就是中性表达，硬塞一句「语气自然」反而多一次无意义的覆盖。
 * 措辞里**禁止出现要朗读的正文内容** —— instruction 是导演提示，不是台词。
 */
const EMOTION_INSTRUCTIONS: Record<string, string> = {
  happy: '语气明快欢快，节奏轻快，带一点笑意',
  sad: '语气低沉悲伤，语速偏慢，停顿略长',
  serious: '语气严肃郑重，咬字清晰，不带笑意',
}

function resolveVoice(
  entry: StudioModelEntry,
  voice?: string,
): { voice?: string; droppedFields: AdapterMeta['droppedFields'] } {
  const defaultVoice =
    (entry.defaults?.voice as string | undefined) ?? entry.voices?.[0]?.id

  if (!voice) {
    return { voice: defaultVoice, droppedFields: [] }
  }

  const valid = entry.voices?.some((v) => v.id === voice)
  if (valid) {
    return { voice, droppedFields: [] }
  }

  return {
    voice: defaultVoice,
    droppedFields: [
      {
        field: 'voice',
        reason: `invalid voice "${voice}", replaced with "${defaultVoice}"`,
      },
    ],
  }
}

function buildPromptPrefix(
  entry: StudioModelEntry,
  fields: Record<string, string | number | undefined>,
): string | undefined {
  const parts: string[] = []

  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined || value === '') continue
    const disposition = entry.params[field] ?? 'metadataOnly'
    if (disposition !== 'promptPrefix') continue

    if (field === 'language') {
      parts.push(`语言=${LANGUAGE_LABELS[String(value)] ?? value}`)
    } else if (field === 'emotion') {
      parts.push(`情绪=${value}`)
    } else {
      parts.push(`${field}=${value}`)
    }
  }

  if (parts.length === 0) return undefined
  return `【朗读设定】${parts.join('；')}\n`
}

/**
 * 模型目录解析（B2 S2-1c）：优先用**调用方注入的 DB 目录 rows**，
 * 缺省回落种子常量 `STUDIO_MODEL_CATALOG`（与非 server 宿主下的既有行为逐字节一致）。
 *
 * server 宿主下，后台 admin 新增的模型只存在于 `ModelCatalogEntry`（DB 是唯一真源），
 * 常量目录查不到 ⇒ 旧实现会静默回落默认模型并计费。server 调用点把
 * `model-catalog-store.currentCatalogEntries()`（5s TTL 缓存）作为 `catalogRows`
 * 传入后，resolve 命中 DB 条目；解析语义复用 shared 纯函数 `resolveModelKeyFromRows`，
 * 不在此重写第二份逻辑。
 */
function resolveFromCatalog(
  modality: StudioModality,
  requested?: string | null,
  catalogRows?: StudioModelEntry[],
): { modelKey: string; entry: StudioModelEntry; fallback: boolean } {
  return resolveModelKeyFromRows(catalogRows ?? STUDIO_MODEL_CATALOG, modality, requested)
}

export function buildAudioRequest(input: {
  mergedText: string
  modelKey?: string
  voice?: string
  emotion?: string
  language?: string
  speed?: number
  volume?: number
  pitch?: number
  /** server 宿主注入的 DB 目录 rows（缺省回落种子常量）。 */
  catalogRows?: StudioModelEntry[]
}): BuiltAudioRequest {
  const { mergedText, modelKey, voice, emotion, language, speed, volume, pitch, catalogRows } = input
  const { modelKey: resolvedKey, entry, fallback } = resolveFromCatalog('audio', modelKey, catalogRows)

  const droppedFields: AdapterMeta['droppedFields'] = []
  const nativeParams: Record<string, unknown> = {}
  const options: BuiltAudioRequest['options'] = { model: entry.gatewayModelId }
  nativeParams.model = entry.gatewayModelId

  const voiceResult = resolveVoice(entry, voice)
  if (voiceResult.voice) {
    options.voice = voiceResult.voice
    nativeParams.voice = voiceResult.voice
  }
  droppedFields.push(...voiceResult.droppedFields)

  const paramValues: Record<string, string | number | undefined> = {
    speed,
    volume,
    pitch,
    emotion,
  }

  for (const [field, value] of Object.entries(paramValues)) {
    if (value === undefined) continue
    const disposition = entry.params[field] ?? 'metadataOnly'

    if (disposition === 'native') {
      ;(options as Record<string, unknown>)[field] = value
      nativeParams[field] = value
    } else if (disposition === 'instruction') {
      // StepFun：情感走自然语言指导字段，**不进朗读正文**。
      // 未知情绪值不猜措辞 —— 显式丢弃，让调用方在 droppedFields 里看到。
      const instruction = EMOTION_INSTRUCTIONS[String(value)]
      if (instruction) {
        options.instruction = instruction
        nativeParams.instruction = instruction
      } else {
        droppedFields.push({
          field,
          reason: `no instruction mapping for emotion "${value}" on ${entry.modelKey}`,
        })
      }
    } else if (disposition === 'metadataOnly') {
      droppedFields.push({
        field,
        reason: `${field} not supported natively by ${entry.modelKey}`,
      })
    }
  }

  const promptPrefixApplied = buildPromptPrefix(entry, { emotion, language })
  const text = promptPrefixApplied ? `${promptPrefixApplied}${mergedText}` : mergedText

  return {
    text,
    options,
    meta: {
      modelKey: resolvedKey,
      gatewayModelId: entry.gatewayModelId,
      nativeParams,
      promptPrefixApplied,
      droppedFields,
      ...(fallback ? { modelFallback: true } : {}),
    },
  }
}

function normalizeAspectRatio(aspectRatio?: string): string {
  const ratio = aspectRatio?.trim() || '16:9'
  return SUPPORTED_ASPECT_RATIOS.has(ratio) ? ratio : '16:9'
}

function appendRefImageTag(prompt: string, refImageUrl: string): string {
  const trimmed = prompt.trim()
  const ref = refImageUrl.trim()
  if (!ref) return trimmed
  return `${trimmed} [ref-image:${ref}]`
}

/** Remove legacy prompt URL tags before native img2img provider calls (e.g. platform fallback). */
export function stripRefImagePromptTags(prompt: string): string {
  return prompt.replace(/\s*\[ref-image:[^\]]+\]/g, '').trim()
}

export interface ImageRefDescriptor {
  refKey: string
  label: string
}

export function imageRefDescriptorsFromRefs(
  refs: Array<{ refKey: string; label?: string; mediaType: string; url?: string }> | undefined,
): ImageRefDescriptor[] {
  return (refs ?? [])
    .filter((r) => r.mediaType === 'image' && r.url?.trim())
    .map((r) => ({ refKey: r.refKey, label: r.label?.trim() || r.refKey }))
}

const ORDINAL_ZH = ['第一张', '第二张', '第三张', '第四张', '第五张', '第六张']

function formatImageRefName(ref: ImageRefDescriptor): string {
  return ref.label !== ref.refKey ? `${ref.refKey}（${ref.label}）` : ref.refKey
}

/** Deterministic preserve/consistency instructions appended when image refs are present. */
export function buildImageRefConsistencyBlock(imageRefs: ImageRefDescriptor[]): string {
  if (imageRefs.length === 0) return ''

  if (imageRefs.length === 1) {
    const name = formatImageRefName(imageRefs[0])
    return (
      `【参考图一致性】以参考图 ${name} 为主参考，严格保留其主体形态、关键细节与构图布局；` +
      '仅按上方提示词要求调整背景、风格或局部元素，不要改变主体品类、识别特征与核心结构。'
    )
  }

  const roleLines = imageRefs
    .map((ref, i) => {
      const ord = ORDINAL_ZH[i] ?? `第${i + 1}张`
      const name = formatImageRefName(ref)
      if (i === 0) {
        return `- ${ord}参考图 ${name}：主参考，严格保留主体形态、关键细节与构图`
      }
      return `- ${ord}参考图 ${name}：辅助参考，按提示词融合其风格/元素，但不覆盖主参考的主体识别`
    })
    .join('\n')

  return (
    `【参考图一致性】\n${roleLines}\n` +
    '生成结果须与各参考图在主体身份、关键特征上保持一致；仅允许按提示词调整背景、风格或局部元素。'
  )
}

export function buildEffectiveImagePrompt(
  mergedText: string,
  built: Pick<
    ReturnType<typeof buildImageProviderOptions>,
    'referenceImages' | 'effectivePromptSuffix' | 'meta'
  >,
  imageRefs?: ImageRefDescriptor[],
): string {
  let base: string
  if (built.meta.refImageMode === 'native' && built.referenceImages.length > 0) {
    base = mergedText.trim()
  } else {
    const primaryRef = built.referenceImages[0]
    base = primaryRef ? appendRefImageTag(mergedText, primaryRef) : mergedText.trim()
    base = [base, built.effectivePromptSuffix].filter(Boolean).join('\n')
  }

  const refs =
    imageRefs ??
    built.referenceImages.map((_, i) => ({
      refKey: `I${i + 1}`,
      label: `I${i + 1}`,
    }))
  const consistency = buildImageRefConsistencyBlock(refs)
  if (!consistency) return base
  return `${base}\n\n${consistency}`
}

export function providerReferenceImages(
  built: Pick<ReturnType<typeof buildImageProviderOptions>, 'referenceImages' | 'meta'>,
): string[] | undefined {
  if (built.meta.refImageMode === 'native' && built.referenceImages.length > 0) {
    return built.referenceImages
  }
  return undefined
}

export interface ImageProviderGenerateOptions {
  modelId?: string
  size?: string
  resolution?: string
  n?: number
  quality?: string
  referenceImages?: string[]
  refWire?: ImageRefWire
  responseMode?: ImageResponseMode
  pollIntervalMs?: number
  maxPollMs?: number
}

export function buildImageProviderGenerateOptions(
  built: ReturnType<typeof buildImageProviderOptions>,
): ImageProviderGenerateOptions {
  const profileResolution =
    typeof built.meta.nativeParams.resolution === 'string'
      ? built.meta.nativeParams.resolution
      : undefined
  return {
    modelId: built.modelId,
    size: built.size,
    resolution: profileResolution,
    n: built.n,
    quality:
      typeof built.meta.nativeParams.quality === 'string'
        ? built.meta.nativeParams.quality
        : undefined,
    referenceImages: providerReferenceImages(built),
    refWire: built.meta.refWire as ImageRefWire | undefined,
    responseMode: built.meta.responseMode as ImageResponseMode | undefined,
    pollIntervalMs:
      typeof built.meta.nativeParams.pollIntervalMs === 'number'
        ? built.meta.nativeParams.pollIntervalMs
        : undefined,
    maxPollMs:
      typeof built.meta.nativeParams.maxPollMs === 'number'
        ? built.meta.nativeParams.maxPollMs
        : undefined,
  }
}

export function buildImageProviderOptions(input: {
  modelKey?: string
  aspectRatio?: string
  resolution?: ImageResolutionTier
  pixelSize?: string
  n: number
  referenceImages: string[]
  /** BYOK: keep upstream gateway id; never fall back to platform catalog default. */
  byok?: boolean
  channelBaseUrl?: string
  /** server 宿主注入的 DB 目录 rows（缺省回落种子常量）。 */
  catalogRows?: StudioModelEntry[]
}): {
  modelId: string
  size: string
  n: number
  referenceImages: string[]
  effectivePromptSuffix?: string
  meta: AdapterMeta
} {
  const {
    modelKey,
    aspectRatio = '16:9',
    resolution = '1K',
    pixelSize,
    n,
    referenceImages,
    byok = false,
    channelBaseUrl,
    catalogRows,
  } = input
  const catalog = resolveFromCatalog('image', modelKey, catalogRows)
  let resolvedKey = catalog.modelKey
  let catalogGateway = catalog.entry.gatewayModelId
  let catalogFallback = catalog.fallback
  if (modelKey && isApimartBackedImageModel(modelKey)) {
    resolvedKey = modelKey
    catalogGateway = resolveImageGatewayModelId(modelKey, modelKey)
    catalogFallback = false
  } else if (modelKey && byok && catalog.fallback) {
    resolvedKey = modelKey
    catalogGateway = modelKey
    catalogFallback = false
  }
  const profile = resolveImageModelProfile(resolvedKey, catalogGateway, { channelBaseUrl })
  const gatewayModelId = resolveImageGatewayModelId(resolvedKey, catalogGateway)
  const clamped = clampImageGenerationInput(profile, {
    n,
    resolution,
    referenceImages,
  })

  const refCount = clamped.referenceImages.length
  const result: {
    modelId: string
    size: string
    n: number
    referenceImages: string[]
    effectivePromptSuffix?: string
  } = {
    modelId: gatewayModelId,
    size: pixelSize ?? resolveImageSize(aspectRatio, resolution),
    n: clamped.n,
    referenceImages: [],
  }

  let refImageMode: AdapterMeta['refImageMode'] = 'none'
  const nativeParams: Record<string, unknown> = {
    model: gatewayModelId,
    n: clamped.n,
    pollIntervalMs: profile.pollIntervalMs,
    maxPollMs: profile.maxPollMs,
  }
  const droppedFields: AdapterMeta['droppedFields'] = [...clamped.droppedFields]

  if (profile.sizeWire === 'ratio_resolution') {
    result.size = normalizeAspectRatio(aspectRatio)
    nativeParams.size = result.size
    nativeParams.resolution = formatImageResolutionForProvider(profile, clamped.resolution)
  } else {
    result.size = pixelSize ?? resolveImageSize(aspectRatio, clamped.resolution)
    nativeParams.size = result.size
  }

  if (profile.defaultQuality) {
    nativeParams.quality = profile.defaultQuality
  }

  if (refCount > 0 && usesNativeImageRefs(profile)) {
    result.referenceImages = [...clamped.referenceImages]
    refImageMode = 'native'
    if (profile.refWire === 'agnes_extra_body') {
      nativeParams.image = [...clamped.referenceImages]
    } else if (profile.refWire === 'apimart_image_urls') {
      nativeParams.image_urls = [...clamped.referenceImages]
    }
  } else if (refCount === 1) {
    result.referenceImages = [clamped.referenceImages[0]]
    refImageMode = 'primary_image'
  } else if (refCount > 1) {
    result.referenceImages = [clamped.referenceImages[0]]
    result.effectivePromptSuffix = clamped.referenceImages
      .slice(1)
      .map((url) => `[ref-image:${url}]`)
      .join(' ')
    refImageMode = 'primary_image'
  }

  return {
    ...result,
    meta: {
      modelKey: resolvedKey,
      gatewayModelId,
      nativeParams,
      droppedFields,
      refImageMode: refImageMode ?? 'none',
      referenceImageCount: refCount,
      responseMode: profile.responseMode,
      refWire: refCount > 0 ? profile.refWire : 'none',
      ...(catalogFallback ? { modelFallback: true } : {}),
    },
  }
}

const SEEDANCE_IMAGE_TAG_RE = /@(?:Image|图片)(\d+)\b/g
const SEEDANCE_VIDEO_TAG_RE = /@Video(\d+)\b/g
const SEEDANCE_AUDIO_TAG_RE = /@Audio(\d+)\b/g

function stripSeedanceRefTags(prompt: string): string {
  return prompt
    .replace(SEEDANCE_IMAGE_TAG_RE, '')
    .replace(SEEDANCE_VIDEO_TAG_RE, '')
    .replace(SEEDANCE_AUDIO_TAG_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function hasSeedanceImageTag(prompt: string, index: number): boolean {
  return new RegExp(`@(?:Image|图片)${index}\\b`).test(prompt)
}

function hasSeedanceVideoTag(prompt: string, index: number): boolean {
  return new RegExp(`@Video${index}\\b`).test(prompt)
}

function hasSeedanceAudioTag(prompt: string, index: number): boolean {
  return new RegExp(`@Audio${index}\\b`).test(prompt)
}

function stripOutOfRangeSeedanceTags(
  prompt: string,
  bundle: VideoReferenceBundle,
): string {
  let out = prompt.replace(SEEDANCE_IMAGE_TAG_RE, (match, numStr) => {
    const num = Number.parseInt(numStr, 10)
    return num >= 1 && num <= bundle.images.length ? match : ''
  })
  out = out.replace(SEEDANCE_VIDEO_TAG_RE, (match, numStr) => {
    const num = Number.parseInt(numStr, 10)
    return num >= 1 && num <= bundle.videos.length ? match : ''
  })
  out = out.replace(SEEDANCE_AUDIO_TAG_RE, (match, numStr) => {
    const num = Number.parseInt(numStr, 10)
    return num >= 1 && num <= bundle.audios.length ? match : ''
  })
  return out.replace(/\s{2,}/g, ' ')
}

export function ensureSeedanceRefTags(
  prompt: string,
  bundle: VideoReferenceBundle,
): string {
  let out = stripOutOfRangeSeedanceTags(prompt, bundle)
  bundle.images.forEach((_, i) => {
    const tag = `@Image${i + 1}`
    if (!hasSeedanceImageTag(out, i + 1)) out += ` ${tag}`
  })
  bundle.videos.forEach((_, i) => {
    const tag = `@Video${i + 1}`
    if (!hasSeedanceVideoTag(out, i + 1)) out += ` ${tag}`
  })
  bundle.audios.forEach((_, i) => {
    const tag = `@Audio${i + 1}`
    if (!hasSeedanceAudioTag(out, i + 1)) out += ` ${tag}`
  })
  return out.replace(/\s{2,}/g, ' ').trim()
}

export function buildVideoRefConsistencyBlock(bundle: VideoReferenceBundle): string {
  if (bundle.images.length === 0) return ''
  if (bundle.images.length === 1) {
    const ref = bundle.images[0]
    return (
      `【参考图一致性】以 @Image1 / 参考图 ${ref.refKey}（${ref.label}）为主，` +
      '严格保留主体外形、关键细节与构图。'
    )
  }

  const roles = bundle.images
    .map((ref, index) =>
      index === 0
        ? `- @Image1 / ${ref.refKey}（${ref.label}）：主参考，保持主体身份与关键特征`
        : `- @Image${index + 1} / ${ref.refKey}（${ref.label}）：辅助参考，融合场景、服装或风格`,
    )
    .join('\n')
  return `【参考图一致性】\n${roles}\n保持 @Image1 的主体身份一致，不得被辅助参考覆盖。`
}

/**
 * 第4刀：agnes 官方占位符注入（reference 语境）。官方占位符 <Picture N>/<Audio N>/<Video N>
 * 按类型独立编号、从 1 起；已有（任意空白变体）不重复追加。keyframe/text 语境不注入
 * （官方 keyframe 不使用占位符）。
 */
export function ensureAgnesRefTags(prompt: string, bundle: VideoReferenceBundle): string {
  let out = prompt
  const appendTags = (
    items: VideoReferenceBundle['images'],
    tag: (n: number) => string,
    pattern: RegExp,
  ) => {
    let next = out
    items.forEach((_, i) => {
      const n = i + 1
      if (!pattern.test(next)) next += ` ${tag(n)}`
    })
    out = next
  }
  appendTags(bundle.images, (n) => `<Picture ${n}>`, /<Picture\s*\d+>/)
  appendTags(bundle.audios, (n) => `<Audio ${n}>`, /<Audio\s*\d+>/)
  appendTags(bundle.videos, (n) => `<Video ${n}>`, /<Video\s*\d+>/)
  return out.replace(/\s{2,}/g, ' ').trim()
}

/**
 * 第4刀：agnes 一致性块（官方占位符措辞）。现用通用块 @Image1 为 seedance 官方措辞，
 * agnes 上游不识别 ⇒ 影响指令遵循；本块对齐官方 reference 语义。
 */
export function buildAgnesRefConsistencyBlock(bundle: VideoReferenceBundle): string {
  if (bundle.images.length === 0) return ''
  const lines: string[] = []
  bundle.images.forEach((ref, i) => {
    const n = i + 1
    lines.push(
      i === 0
        ? `- <Picture ${n}> / ${ref.refKey}（${ref.label ?? '参考图'}）：主参考，保持主体身份与关键特征`
        : `- <Picture ${n}> / ${ref.refKey}（${ref.label ?? '参考图'}）：辅助参考，融合场景、服装或风格`,
    )
  })
  bundle.videos.forEach((ref, i) => {
    lines.push(`- <Video ${i + 1}> / ${ref.refKey}（${ref.label ?? '参考视频'}）：运镜/风格参考`)
  })
  bundle.audios.forEach((ref, i) => {
    lines.push(`- <Audio ${i + 1}> / ${ref.refKey}（${ref.label ?? '参考音频'}）：节奏/音色参考`)
  })
  return `【参考媒体一致性】\n${lines.join('\n')}\n保持 <Picture 1> 的主体身份一致，不得被辅助参考覆盖。`
}

function buildFirstLastFrameConsistencyBlock(bundle: VideoReferenceBundle): string {
  const [first, last] = bundle.images
  if (!first || !last) return ''
  return (
    `【首尾帧约束】首帧参考 ${first.refKey}（${first.label}），` +
    `末帧参考 ${last.refKey}（${last.label}）；在两帧间自然过渡并保持构图连续。`
  )
}

export interface VideoProviderGenerateOptions {
  model?: string
  duration?: number
  aspectRatio?: string
  resolution?: string
  crop?: string
  image?: string
  generateAudio?: boolean
  seed?: number
  negativePrompt?: string
  referenceImages?: string[]
  referenceVideos?: string[]
  referenceAudios?: string[]
  imageWithRoles?: Array<{ url: string; role: string }>
  videoMode?: VideoMode
  /** 统一选模判据结果（第1刀）：provider 优先消费，消除 refWire 未传的隐性双通道。 */
  effectiveNativeMode?: string
  /** 第3刀：Seedance 2.5 上游任务类型（omni_reference_task_type）。 */
  omniReferenceTaskType?: string
  /** 第3刀：样片两阶段（draft=true）。 */
  draftPreview?: boolean
  returnLastFrame?: boolean
  pollIntervalMs?: number
  maxPollMs?: number
}

export interface BuiltVideoProviderOptions {
  model: string
  duration?: number
  aspectRatio?: string
  resolution?: string
  crop?: string
  image?: string
  effectivePromptSuffix?: string
  effectiveReferenceBundle: VideoReferenceBundle
  providerOptions: VideoProviderGenerateOptions
  meta: AdapterMeta
}

export class Seedance1xUnsupportedError extends Error {
  constructor(gatewayModelId: string) {
    super(`不支持 Seedance 1.x 视频模型（${gatewayModelId}），请改用 Seedance 2.0`)
    this.name = 'Seedance1xUnsupportedError'
  }
}

/**
 * 视频生成门禁域错误（D-H2 热修）：统一判据拒绝 / taskType 前置条件 / draft 能力门等
 * 「用户输入类 fail-closed」拒绝。宿主应映射为业务拒绝（HTTP 400），而非裸 Error 落 500。
 */
export class VideoGenerationGateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VideoGenerationGateError'
  }
}

export function buildEffectiveVideoPrompt(
  mergedText: string,
  built: Pick<
    BuiltVideoProviderOptions,
    'effectivePromptSuffix' | 'effectiveReferenceBundle' | 'meta'
  >,
): string {
  const bundle = built.effectiveReferenceBundle
  let prompt = [mergedText.trim(), built.effectivePromptSuffix].filter(Boolean).join('\n')
  const isAgnesWire =
    built.meta.refWire === 'agnes_single_image' || built.meta.refWire === 'agnes_keyframes'
  if (built.meta.refWire === 'apimart_first_last') {
    prompt = stripSeedanceRefTags(prompt)
  } else if (built.meta.refWire === 'apimart_multimodal') {
    prompt = ensureSeedanceRefTags(prompt, bundle)
  } else if (isAgnesWire) {
    // 第4刀：官方占位符对齐——仅 reference 语境注入（keyframe 官方不用占位符）。
    if (built.meta.effectiveNativeMode === 'reference') {
      prompt = ensureAgnesRefTags(prompt, bundle)
    }
  }
  const consistency =
    built.meta.refWire === 'apimart_first_last'
      ? buildFirstLastFrameConsistencyBlock(bundle)
      : isAgnesWire
        ? built.meta.effectiveNativeMode === 'reference'
          ? buildAgnesRefConsistencyBlock(bundle)
          : built.meta.effectiveNativeMode === 'keyframe'
            ? buildFirstLastFrameConsistencyBlock(bundle)
            : ''
        : buildVideoRefConsistencyBlock(bundle)
  return consistency ? `${prompt}\n\n${consistency}` : prompt
}

export function buildVideoProviderGenerateOptions(
  built: BuiltVideoProviderOptions,
): VideoProviderGenerateOptions {
  return { ...built.providerOptions }
}

export function buildVideoProviderOptions(input: {
  modelKey?: string
  duration?: number
  aspectRatio?: string
  resolution?: string
  crop?: string
  referenceBundle?: VideoReferenceBundle
  /** @deprecated Pass referenceBundle instead. */
  referenceImages?: string[]
  videoMode?: VideoMode
  scenario?: VideoScenario
  /** BYOK: upstream gateway id for profile resolution when catalog misses. */
  gatewayModelHint?: string
  channelBaseUrl?: string
  generateAudio?: boolean
  seed?: number
  negativePrompt?: string
  /** server 宿主注入的 DB 目录 rows（缺省回落种子常量）。 */
  catalogRows?: StudioModelEntry[]
  /** 第3刀：显式任务类型（Seedance 2.5 edit/extend；其余模型 fail-closed）。 */
  taskType?: string
  /** 第3刀：样片两阶段（仅 Seedance 2.5）。 */
  draft?: boolean
}): BuiltVideoProviderOptions {
  const {
    modelKey,
    duration,
    aspectRatio,
    resolution,
    crop,
    videoMode,
    gatewayModelHint,
    channelBaseUrl,
    generateAudio,
    seed,
    negativePrompt,
    catalogRows,
  } = input
  if (gatewayModelHint && isSeedance1x(gatewayModelHint)) {
    throw new Seedance1xUnsupportedError(gatewayModelHint)
  }
  const catalog = resolveFromCatalog('video', modelKey, catalogRows)
  let resolvedKey = catalog.modelKey
  let catalogGateway = catalog.entry.gatewayModelId
  let catalogFallback = catalog.fallback
  if (gatewayModelHint && catalog.fallback) {
    resolvedKey = gatewayModelHint
    catalogGateway = gatewayModelHint
    catalogFallback = false
  }
  const profile = resolveVideoModelProfile(resolvedKey, catalogGateway, {
    channelBaseUrl,
  })
  const sourceBundle =
    input.referenceBundle ??
    buildVideoReferenceBundle(
      (input.referenceImages ?? []).map((url, index) => ({
        refKey: `I${index + 1}`,
        mediaType: 'image',
        url,
      })),
    )
  if (profile.refWire === 'minimax_h3_content' && videoMode === 'reference_to_video') {
    assertMiniMaxH3ReferenceLimits({
      imageCount: sourceBundle.images.length,
      videoCount: sourceBundle.videos.length,
      audioCount: sourceBundle.audios.length,
      promptLength: 0,
    })
  }
  const clamped = clampVideoGenerationInput(profile, {
    duration,
    aspectRatio,
    resolution,
    referenceImages: sourceBundle.images.map((ref) => ref.url),
    referenceVideos: sourceBundle.videos.map((ref) => ref.url),
    referenceAudios: sourceBundle.audios.map((ref) => ref.url),
  })
  // 第3刀：edit 任务的上游 duration=-1（跟随参考视频时长）必须原样透传，
  // clamp 的「负值→最小档」与对应 droppedFields 记录在此语境下不成立。
  if (input.taskType === 'edit' && input.duration === -1) {
    clamped.duration = -1
    clamped.droppedFields = clamped.droppedFields.filter((d) => d.field !== 'duration')
  }
  const clampedBundle: VideoReferenceBundle = {
    images: sourceBundle.images.slice(0, clamped.referenceImages.length),
    videos: sourceBundle.videos.slice(0, clamped.referenceVideos.length),
    audios: sourceBundle.audios.slice(0, clamped.referenceAudios.length),
  }
  const useFirstLast =
    profile.refWire === 'apimart_multimodal' &&
    videoMode === 'first_last_frame' &&
    clampedBundle.images.length === 2
  const bundle: VideoReferenceBundle = useFirstLast
    ? { images: clampedBundle.images, videos: [], audios: [] }
    : clampedBundle
  const scenario = input.scenario ?? inferVideoScenario(bundle, videoMode)
  const droppedFields: AdapterMeta['droppedFields'] = [...clamped.droppedFields]
  const nativeParams: Record<string, unknown> = {
    model: profile.gatewayModelId,
    duration: clamped.duration,
    resolution: clamped.resolution,
  }
  const providerOptions: VideoProviderGenerateOptions = {
    model: profile.gatewayModelId,
    duration: clamped.duration,
    aspectRatio: clamped.aspectRatio,
    resolution: clamped.resolution,
    pollIntervalMs: profile.pollIntervalMs,
    maxPollMs: profile.maxPollMs,
  }
  if (
    profile.refWire === 'apimart_multimodal' &&
    (scenario === 'S2' || scenario === 'S3' || scenario === 'S8')
  ) {
    providerOptions.returnLastFrame = true
    nativeParams.return_last_frame = true
  }
  if (crop !== undefined) {
    if (catalog.entry.params.crop === 'native') {
      providerOptions.crop = crop
      nativeParams.crop = crop
    } else {
      droppedFields.push({
        field: 'crop',
        reason: `crop not supported natively by ${catalog.entry.modelKey}`,
      })
    }
  }
  if (generateAudio !== undefined) {
    if (catalog.entry.params.generateAudio === 'native') {
      providerOptions.generateAudio = generateAudio
      nativeParams.generate_audio = generateAudio
    } else {
      droppedFields.push({
        field: 'generateAudio',
        reason: `generateAudio not supported natively by ${catalog.entry.modelKey}`,
      })
    }
  }
  if (seed !== undefined) {
    if (catalog.entry.params.seed === 'native') {
      providerOptions.seed = seed
      nativeParams.seed = seed
    } else {
      droppedFields.push({
        field: 'seed',
        reason: `seed not supported natively by ${catalog.entry.modelKey}`,
      })
    }
  }
  if (negativePrompt !== undefined && negativePrompt.trim()) {
    if (catalog.entry.params.negativePrompt === 'native') {
      providerOptions.negativePrompt = negativePrompt.trim()
      nativeParams.negative_prompt = negativePrompt.trim()
    } else {
      droppedFields.push({
        field: 'negativePrompt',
        reason: `negativePrompt not supported natively by ${catalog.entry.modelKey}`,
      })
    }
  }

  if (profile.sizeWire === 'ratio_duration') {
    nativeParams.size = clamped.aspectRatio
  } else {
    nativeParams.aspectRatio = clamped.aspectRatio
  }

  const imageCount = bundle.images.length
  const videoCount = bundle.videos.length
  const audioCount = bundle.audios.length
  const hasRefs = imageCount + videoCount + audioCount > 0
  let refWire: VideoRefWire = hasRefs ? profile.refWire : 'none'
  let refImageMode: AdapterMeta['refImageMode'] = 'none'
  let refVideoMode: AdapterMeta['refVideoMode'] = 'none'
  // P2：帧角色实际赋值投影（authority 生产者的单一出处；见 video-refs.deriveFrameAuthority）。
  let frameRoles: FrameRoles | undefined
  let refAudioMode: AdapterMeta['refAudioMode'] = 'none'
  let image: string | undefined
  let effectivePromptSuffix: string | undefined
  // 2026-12-03 根治：agnes 2.5 的原生模式由 shared 单一判据决定，落 meta 供复算。
  const isAgnes25ForMode = isAgnesVideo25Family(resolvedKey, catalogGateway)
  const resolvedMode = isAgnes25ForMode
    ? resolveAgnesNativeMode({ videoMode, imageCount })
    : undefined

  // 第1刀：统一选模判据（A.4 五级 + fail-closed）。agnes2.5 仍以既有判据为准（#1054 生产行为不变），
  // 统一判据负责：① 显式不支持模式 fail-closed；② 给 provider 透传 effectiveNativeMode。
  const capabilities = resolveVideoModelCapabilities(resolvedKey, catalogGateway)
  const unifiedMode = resolveNativeVideoMode({
    capabilities,
    explicitMode: videoMode,
    counts: { images: imageCount, videos: videoCount, audios: audioCount },
    taskType: input.taskType,
  })
  if (!unifiedMode.supported) {
    throw new VideoGenerationGateError(
      unifiedMode.error ?? `当前模型不支持所选视频模式（${videoMode ?? '未指定'}）`,
    )
  }
  // 第3刀（D3）：任务类型前置条件 fail-closed（edit/extend 需参考视频 + adaptive，edit 还需 -1）。
  if (input.taskType && profile.refWire === 'apimart_multimodal') {
    const preconditionError = videoTaskTypePreconditions({
      taskType: input.taskType,
      videos: sourceBundle.videos.length,
      aspectRatio,
      duration: input.duration,
    })
    if (preconditionError) throw new VideoGenerationGateError(preconditionError)
  }
  // 第3刀（D4）：draft 是成本/质量开关，能力门 fail-closed。
  if (input.draft && !capabilities.supportsDraftPreview) {
    throw new VideoGenerationGateError('当前模型不支持样片模式（draft，仅 Seedance 2.5 支持）')
  }
  // agnes2.5 用既有判据值（保持 #1054 reason 口径），其余用统一判据结果。
  const effectiveNativeMode: string = resolvedMode?.nativeMode ?? unifiedMode.nativeMode
  providerOptions.effectiveNativeMode = effectiveNativeMode

  if (profile.refWire === 'agnes_single_image') {
    // v2.0 无 reference 能力，保留「图数≥2 → keyframes」旧 wire。
    if (isAgnes25ForMode && resolvedMode) {
      // 所有图都通过 referenceImages 送达 provider（provider 的 reference 分支最多取 5 张）。
      // 仅显式 first_last_frame 才切 keyframes wire。
      providerOptions.videoMode = videoMode
      if (resolvedMode.nativeMode === 'keyframe') {
        refWire = 'agnes_keyframes'
        providerOptions.referenceImages = clamped.referenceImages
        nativeParams.image = clamped.referenceImages
        nativeParams.mode = 'keyframes'
        // P2 遗留③：keyframes wire 真实锚定首尾帧（provider: first_frame=images[0]/last_frame=images[末]），
        // 投影 frameRoles 供 authority 派生（deriveFrameAuthority 单一消费）。
        frameRoles = 'first_last'
      } else if (resolvedMode.nativeMode === 'reference') {
        providerOptions.referenceImages = clamped.referenceImages
        nativeParams.image = clamped.referenceImages
        nativeParams.mode = 'reference'
      }
      if (imageCount > 0) refImageMode = 'native'
    } else if (imageCount >= 2) {
      // agnes v2.0 legacy：无 reference 能力，图数≥2 仍走 keyframes
      refWire = 'agnes_keyframes'
      providerOptions.referenceImages = clamped.referenceImages
      nativeParams.image = clamped.referenceImages
      nativeParams.mode = 'keyframes'
      // P2 遗留③：legacy keyframes wire 同为真实首尾帧锚定，同规则投影。
      frameRoles = 'first_last'
      refImageMode = 'native'
    } else if (imageCount === 1) {
      image = clamped.referenceImages[0]
      providerOptions.image = image
      nativeParams.image = image
      refImageMode = 'native'
    }
    // 第4刀：agnes 参考媒体扩展。音频/视频参考仅在 reference 模式（有图）生效；
    // keyframe/text 或无图 fail-closed drop（provider body 层再兜底）。
    // 能力位单一来源 = capabilities（derive 自 profile.maxVideoRefs/maxAudioRefs）。
    if (sourceBundle.videos.length) {
      if (capabilities.supportsVideoRef && effectiveNativeMode === 'reference' && imageCount > 0) {
        refVideoMode = 'native'
        providerOptions.referenceVideos = clamped.referenceVideos
        nativeParams.video_urls = providerOptions.referenceVideos
      } else {
        refVideoMode = 'metadata_only'
        droppedFields.push({
          field: 'referenceVideos',
          reason: !capabilities.supportsVideoRef
            ? `referenceVideos not supported natively by ${catalog.entry.modelKey}`
            : effectiveNativeMode === 'reference'
              ? 'agnes reference requires at least one image reference'
              : `referenceVideos omitted in ${effectiveNativeMode} mode`,
        })
      }
    }
    if (sourceBundle.audios.length) {
      if (capabilities.supportsAudioRef && effectiveNativeMode === 'reference' && imageCount > 0) {
        refAudioMode = 'native'
        providerOptions.referenceAudios = clamped.referenceAudios
        nativeParams.audio_urls = providerOptions.referenceAudios
      } else {
        refAudioMode = 'metadata_only'
        droppedFields.push({
          field: 'referenceAudios',
          reason: !capabilities.supportsAudioRef
            ? `referenceAudios not supported natively by ${catalog.entry.modelKey}`
            : effectiveNativeMode === 'reference'
              ? 'agnes reference requires at least one image reference'
              : `referenceAudios omitted in ${effectiveNativeMode} mode`,
        })
      }
    }
  } else if (profile.refWire === 'apimart_multimodal') {
    // 第3刀：Seedance 2.5 任务类型与样片开关透传（可观测落 nativeParams）。
    if (input.taskType) {
      providerOptions.omniReferenceTaskType = input.taskType
      nativeParams.omni_reference_task_type = input.taskType
    }
    if (input.draft) {
      providerOptions.draftPreview = true
      nativeParams.draft = true
    }
    if (useFirstLast) {
      refWire = 'apimart_first_last'
      providerOptions.imageWithRoles = [
        { url: bundle.images[0].url, role: 'first_frame' },
        { url: bundle.images[1].url, role: 'last_frame' },
      ]
      frameRoles = 'first_last'
      nativeParams.image_with_roles = providerOptions.imageWithRoles
      refImageMode = 'native'
      if (clampedBundle.videos.length) {
        droppedFields.push({
          field: 'referenceVideos',
          reason: 'referenceVideos omitted in first_last_frame mode',
        })
      }
      if (clampedBundle.audios.length) {
        droppedFields.push({
          field: 'referenceAudios',
          reason: 'referenceAudios omitted in first_last_frame mode',
        })
      }
      refVideoMode = clampedBundle.videos.length ? 'metadata_only' : 'none'
      refAudioMode = clampedBundle.audios.length ? 'metadata_only' : 'none'
    } else {
      // 第1刀：Seedance 单图 i2v 走 first_frame role（官方语义：单图 i2v 应锁定首帧）。
      // 仅「单图 + image_to_video + 模型支持首帧 + 判据判为 i2v」时启用，多图参考/视频/音频路径不变。
      const seedanceSingleI2v =
        imageCount === 1 && videoCount === 0 && audioCount === 0
        && videoMode === 'image_to_video'
        && capabilities.supportsFirstFrame
        && effectiveNativeMode === 'i2v'
      if (imageCount) {
        // referenceImages 保持既有契约（server 层与既有测试依赖它），
        // provider 端 imageWithRoles 优先消费 → first_frame 语义生效且向后兼容。
        providerOptions.referenceImages = bundle.images.map((ref) => ref.url)
        nativeParams.image_urls = providerOptions.referenceImages
        refImageMode = 'native'
      }
      if (seedanceSingleI2v) {
        providerOptions.imageWithRoles = [{ url: bundle.images[0].url, role: 'first_frame' }]
        frameRoles = 'first'
        nativeParams.image_with_roles = providerOptions.imageWithRoles
      }
      if (videoCount) {
        providerOptions.referenceVideos = bundle.videos.map((ref) => ref.url)
        nativeParams.video_urls = providerOptions.referenceVideos
        refVideoMode = 'native'
      }
      if (audioCount) {
        providerOptions.referenceAudios = bundle.audios.map((ref) => ref.url)
        nativeParams.audio_urls = providerOptions.referenceAudios
        refAudioMode = 'native'
      }
    }
  } else if (profile.refWire === 'fal_h3_max') {
    if (imageCount) {
      const imageUrls = clamped.referenceImages.slice(0, 2)
      image = imageUrls[0]
      providerOptions.image = image
      providerOptions.referenceImages = imageUrls
      nativeParams.image = image
      nativeParams.reference_images = imageUrls
      refImageMode = 'native'
      if (imageUrls.length === 2) {
        providerOptions.imageWithRoles = [
          { url: imageUrls[0], role: 'first_frame' },
          { url: imageUrls[1], role: 'last_frame' },
        ]
        frameRoles = 'first_last'
        nativeParams.image_with_roles = providerOptions.imageWithRoles
      } else {
        // fal 单图起帧锚定（provider 以 options.image 作 i2v 首帧）
        frameRoles = 'first'
      }
    }
    if (sourceBundle.videos.length) {
      refVideoMode = 'metadata_only'
      droppedFields.push({
        field: 'referenceVideos',
        reason: `referenceVideos not supported natively by ${catalog.entry.modelKey}`,
      })
    }
    if (sourceBundle.audios.length) {
      refAudioMode = 'metadata_only'
      droppedFields.push({
        field: 'referenceAudios',
        reason: `referenceAudios not supported natively by ${catalog.entry.modelKey}`,
      })
    }
  } else if (profile.refWire === 'minimax_h3_content') {
    providerOptions.videoMode = videoMode
    const dropVideoAudioAsMetadata = (reasonKind: 'first_last_frame' | 'unsupported') => {
      const videoReason =
        reasonKind === 'first_last_frame'
          ? 'referenceVideos omitted in first_last_frame mode'
          : `referenceVideos not supported natively by ${catalog.entry.modelKey}`
      const audioReason =
        reasonKind === 'first_last_frame'
          ? 'referenceAudios omitted in first_last_frame mode'
          : `referenceAudios not supported natively by ${catalog.entry.modelKey}`
      if (sourceBundle.videos.length) {
        refVideoMode = 'metadata_only'
        droppedFields.push({
          field: 'referenceVideos',
          reason: videoReason,
        })
      }
      if (sourceBundle.audios.length) {
        refAudioMode = 'metadata_only'
        droppedFields.push({
          field: 'referenceAudios',
          reason: audioReason,
        })
      }
    }
    if (videoMode === 'reference_to_video') {
      if (imageCount) {
        providerOptions.referenceImages = bundle.images.map((ref) => ref.url)
        nativeParams.reference_images = providerOptions.referenceImages
        refImageMode = 'native'
      }
      if (videoCount) {
        providerOptions.referenceVideos = bundle.videos.map((ref) => ref.url)
        nativeParams.reference_videos = providerOptions.referenceVideos
        refVideoMode = 'native'
      }
      if (audioCount) {
        providerOptions.referenceAudios = bundle.audios.map((ref) => ref.url)
        nativeParams.reference_audios = providerOptions.referenceAudios
        refAudioMode = 'native'
      }
    } else if (videoMode === 'first_last_frame' && imageCount >= 2) {
      const imageUrls = clamped.referenceImages.slice(0, 2)
      image = imageUrls[0]
      providerOptions.image = image
      providerOptions.referenceImages = imageUrls
      providerOptions.imageWithRoles = [
        { url: imageUrls[0], role: 'first_frame' },
        { url: imageUrls[1], role: 'last_frame' },
      ]
      nativeParams.image_with_roles = providerOptions.imageWithRoles
      refImageMode = 'native'
      frameRoles = 'first_last'
      dropVideoAudioAsMetadata('first_last_frame')
    } else if (imageCount) {
      image = clamped.referenceImages[0]
      providerOptions.image = image
      providerOptions.referenceImages = [image]
      providerOptions.imageWithRoles = [{ url: image, role: 'first_frame' }]
      nativeParams.image = image
      refImageMode = 'native'
      frameRoles = 'first'
      dropVideoAudioAsMetadata('unsupported')
    } else {
      dropVideoAudioAsMetadata('unsupported')
    }
  } else if (imageCount) {
    image = clamped.referenceImages[0]
    providerOptions.image = image
    nativeParams.image = image
    refImageMode = 'primary_image'
    if (sourceBundle.images.length > 1) {
      effectivePromptSuffix = sourceBundle.images
        .slice(1)
        .map((ref) => `[ref-image:${ref.url}]`)
        .join(' ')
    }
  }

  // 2026-12-03 生产取证：agnes-video-2.5 关键帧模式禁止 aspect_ratio
  //（400 keyframe mode cannot set aspect_ratio; output follows the input image）。
  // 在 provider 之前 drop 并写入 droppedFields，保持 GenerationRecord.metadata 可观测；
  // 与 2026-11-28 生图 n=1 的 clamp + droppedFields 降级范式一致。
  // v2.0 的 extra_body keyframes wire 不受影响（无此上游约束）。
  if (
    isAgnesVideo25Family(resolvedKey, catalogGateway)
    && refWire === 'agnes_keyframes'
    && videoModeForbidsAspectRatio('keyframe')
    && providerOptions.aspectRatio !== undefined
  ) {
    providerOptions.aspectRatio = undefined
    delete nativeParams.aspectRatio
    delete nativeParams.size
    droppedFields.push({
      field: 'aspectRatio',
      reason: 'not allowed in keyframe mode (output follows input image)',
    })
  }

  return {
    model: profile.gatewayModelId,
    duration: clamped.duration,
    aspectRatio: clamped.aspectRatio,
    resolution: clamped.resolution,
    ...(providerOptions.crop ? { crop: providerOptions.crop } : {}),
    image,
    effectivePromptSuffix,
    effectiveReferenceBundle: bundle,
    providerOptions,
    meta: {
      modelKey: resolvedKey,
      gatewayModelId: profile.gatewayModelId,
      nativeParams,
      droppedFields,
      refImageMode,
      refVideoMode,
      refAudioMode,
      ...(frameRoles ? { frameRoles } : {}),
      referenceImageCount: imageCount,
      referenceVideoCount: videoCount,
      referenceAudioCount: audioCount,
      refWire,
      responseMode: profile.responseMode,
      scenario,
      ...(resolvedMode
        ? { effectiveNativeMode: resolvedMode.nativeMode, modeReason: resolvedMode.reason }
        : { effectiveNativeMode: unifiedMode.nativeMode, modeReason: unifiedMode.reason }),
      ...(profile.variantTag ? { variantTag: profile.variantTag } : {}),
      ...(catalogFallback ? { modelFallback: true } : {}),
    },
  }
}
