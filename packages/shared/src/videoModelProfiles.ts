export type VideoRefWire =
  | 'none'
  | 'agnes_single_image'
  | 'agnes_keyframes'
  | 'apimart_multimodal'
  | 'apimart_first_last'
  | 'fal_h3_max'
  | 'minimax_h3_content'
  | 'legacy_prompt_tags'

export type VideoSizeWire = 'pixel_frames' | 'ratio_duration'
export type VideoResponseMode = 'agnes_poll' | 'async_task'
export type VideoResolutionTier = '480p' | '720p' | '768p' | '1080p' | '2k' | '4k'
export type SeedanceVariantTag = 'mini' | 'standard' | 'fast' | 'face' | 'flash'
/** Seedance 2.0 家族的 variant 子集（flash 只属于 2.5）。 */
export type Seedance20VariantTag = Exclude<SeedanceVariantTag, 'flash'>

export const SEEDANCE_20_GATEWAYS = {
  mini: 'doubao-seedance-2.0-mini',
  standard: 'doubao-seedance-2.0',
  fast: 'doubao-seedance-2.0-fast',
  face: 'doubao-seedance-2.0-face',
} as const

const GATEWAY_TO_VARIANT: Record<string, Seedance20VariantTag> = {
  [SEEDANCE_20_GATEWAYS.mini]: 'mini',
  [SEEDANCE_20_GATEWAYS.standard]: 'standard',
  [SEEDANCE_20_GATEWAYS.fast]: 'fast',
  [SEEDANCE_20_GATEWAYS.face]: 'face',
}

const RESOLUTION_RANK: Record<VideoResolutionTier, number> = {
  '480p': 1,
  '720p': 2,
  '768p': 3,
  '1080p': 4,
  '2k': 4,
  '4k': 5,
}

export interface VideoModelProfile {
  refWire: VideoRefWire
  sizeWire: VideoSizeWire
  responseMode: VideoResponseMode
  gatewayModelId: string
  maxImageRefs: number
  maxVideoRefs: number
  maxAudioRefs: number
  minDuration: number
  maxDuration: number
  /** 离散时长档位（如 cogvideox 仅 5/10s）；缺省 = min–max 连续滑轨 */
  allowedDurations?: number[]
  allowedAspectRatios: string[]
  allowedResolutions: string[]
  defaultGenerateAudio: boolean
  pollIntervalMs: number
  maxPollMs: number
  variantTag?: SeedanceVariantTag
  maxResolution?: VideoResolutionTier
  supportsAssetUrl?: boolean
}

function isAgnesVideoModel(modelKey: string, gatewayModelId: string): boolean {
  return /^agnes-video-/i.test(modelKey) || /^agnes-video-/i.test(gatewayModelId)
}

export function isAgnesVideo25FlashModel(modelKey: string, gatewayModelId = ''): boolean {
  return /agnes-video-2\.5-flash/i.test(modelKey) || /agnes-video-2\.5-flash/i.test(gatewayModelId)
}

export function isAgnesVideo25Family(modelKey: string, gatewayModelId = ''): boolean {
  return /agnes-video-2\.5/i.test(modelKey) || /agnes-video-2\.5/i.test(gatewayModelId)
}

/**
 * Agnes Video 2.5 的 mode × 参数兼容性（单一真相源）。
 *
 * 上游文档 https://www.agnes-ai.com/doc/agnes-video-25-flash 明确：
 * `aspect_ratio` 仅适用于 text / reference 模式；keyframe 模式的输出画幅跟随输入图片，
 * 传 `aspect_ratio` 会得到 400 `keyframe mode cannot set aspect_ratio; output follows the input image`
 * （`data.param:"aspect_ratio"`）。生产取证：2026-12-03 会话 cmx6a6uws01x8o801z4wksnh2
 * 连续 7 条同型失败。调用方应先判 2.5 family，再用本谓词决定是否 drop 该参数。
 */
export function videoModeForbidsAspectRatio(
  mode: 'text' | 'reference' | 'keyframe',
): boolean {
  return mode === 'keyframe'
}

/**
 * Agnes Video 2.5 的原生模式判据（单真相源，adapter / provider 共同消费）。
 *
 * 2026-12-03 生产缺陷根治：原实现在 provider 里用负向兜底
 * `useKeyframe = images>=2 && videoMode !== 'reference_to_video'`，把用户默认的
 * `image_to_video` + 2 图（S4 多图参考：身份锚点 + 定场）错塞进 `keyframe` 首尾帧通道
 * ——中间参考图被丢弃、画幅被强制跟随首帧。
 *
 * 判据优先级（显式意图 fail-closed，不被图数覆盖）：
 *   1. 显式 `first_last_frame` → keyframe（容量 2 由 UI 门禁，判据保留意图）
 *   2. 显式 `reference_to_video` → reference
 *   3. 无图 → text
 *   4. 有图（image_to_video 默认 / 未知模式）→ reference（1 图 count:single_image，
 *      ≥2 图 count:multi_image）
 *
 * `reason` 落 GenerationRecord.metadata.modeReason，让 agent 与用户可复算选模依据。
 */
export function resolveAgnesNativeMode(input: {
  videoMode?: 'text_to_video' | 'image_to_video' | 'first_last_frame' | 'reference_to_video'
  imageCount: number
}): { nativeMode: 'text' | 'reference' | 'keyframe'; reason: string } {
  if (input.videoMode === 'first_last_frame') {
    return { nativeMode: 'keyframe', reason: 'explicit:first_last_frame' }
  }
  if (input.videoMode === 'reference_to_video') {
    return { nativeMode: 'reference', reason: 'explicit:reference_to_video' }
  }
  if (input.imageCount <= 0) {
    return { nativeMode: 'text', reason: 'fallback:text' }
  }
  return {
    nativeMode: 'reference',
    reason: input.imageCount === 1 ? 'count:single_image' : 'count:multi_image',
  }
}

/**
 * 统一视频选模判据（A.4 五级，2026-12-03 第1刀）。
 *
 * 输入信号优先级（高→低，显式意图 fail-closed 不被降级）：
 *   1. 显式模式（UI chip / videoMode）：过能力门；不支持 → supported:false + 可操作 error
 *   2. role hints（first_frame/last_frame/reference_*）：首尾与参考互斥
 *   3. 语义 hints（对象引用段/一致性/过渡/音频参考）：过能力门
 *   4. 数量兜底：0→text；1 图按 capabilities.singleImageNativeMode；2+→reference
 *   5. 能力门：最终模式必须由 capabilities 支持
 *
 * agnes 2.5 家族委托 {@link resolveAgnesNativeMode}（单一真相源，#1054 已生产验证）；
 * 其余模型族由本函数按 capabilities 判定。输出 nativeMode 供 adapter 写 meta.effectiveNativeMode，
 * reason 写 meta.modeReason，让 agent 与用户可复算「为什么选了这个模式」。
 */
export type NativeVideoMode =
  | 'text'
  | 'i2v'
  | 'first_last'
  | 'keyframe'
  | 'reference'
  | 'audio_ref'
  | 'edit'
  | 'extend'

export interface NativeVideoModeDecision {
  nativeMode: NativeVideoMode
  reason: string
  supported: boolean
  error?: string
}

export interface NativeVideoModeCapabilities {
  supportsFirstLastFrame: boolean
  supportsVideoRef: boolean
  supportsAudioRef: boolean
  supportsReferenceToVideo: boolean
  supportsFirstFrame: boolean
  singleImageNativeMode: 'i2v' | 'reference'
  /** 支持的上游任务类型；缺省 = 不支持 edit/extend（fail-closed）。 */
  supportedTaskTypes?: string[]
}

/**
 * Seedance 2.5 任务类型前置条件（D3，fail-closed）：
 * - edit：必须 ≥1 条参考视频、ratio=adaptive、duration=-1
 * - extend：必须 ≥1 条参考视频、ratio=adaptive
 * 返回 null = 通过；否则返回中文可操作错误文案。
 */
export function videoTaskTypePreconditions(input: {
  taskType: string
  videos: number
  aspectRatio?: string
  duration?: number
}): string | null {
  const { taskType, videos } = input
  if (taskType !== 'edit' && taskType !== 'extend') return null
  const label = taskType === 'edit' ? '编辑' : '延长'
  if (videos < 1) return `${label}任务需要至少 1 条参考视频，请先接入参考视频节点`
  if ((input.aspectRatio ?? '').trim() !== 'adaptive') {
    return `${label}任务画幅须为自适应（adaptive），输出画幅跟随参考视频`
  }
  if (taskType === 'edit' && input.duration !== -1) {
    return '编辑任务时长须为 -1（跟随参考视频时长）'
  }
  return null
}

export function resolveNativeVideoMode(input: {
  capabilities: NativeVideoModeCapabilities
  explicitMode?: 'text_to_video' | 'image_to_video' | 'first_last_frame' | 'reference_to_video'
  roleHints?: { firstFrame?: boolean; lastFrame?: boolean; reference?: boolean }
  semanticHints?: { referenceConsistency?: boolean; transition?: boolean; audioReference?: boolean }
  counts: { images: number; videos: number; audios: number }
  /** 第3刀：显式任务类型（edit/extend 走能力门；auto/reference 交由后续判据）。 */
  taskType?: string
}): NativeVideoModeDecision {
  const { capabilities: cap, counts } = input
  const total = counts.images + counts.videos + counts.audios
  const ok = (nativeMode: NativeVideoMode, reason: string): NativeVideoModeDecision =>
    ({ nativeMode, reason, supported: true })
  const reject = (error: string, reason: string): NativeVideoModeDecision =>
    ({ nativeMode: 'text', reason, supported: false, error })

  // L0 任务类型能力门（第3刀，D2）：edit/extend 是最强显式意图，先于一切模式判据 fail-closed。
  if (input.taskType === 'edit' || input.taskType === 'extend') {
    const allowed = cap.supportedTaskTypes ?? []
    if (!allowed.includes(input.taskType)) {
      return reject('当前模型不支持编辑/延长任务类型（仅 Seedance 2.5 支持）', `task:${input.taskType}`)
    }
    return ok(input.taskType, `task:${input.taskType}`)
  }

  // agnes 2.5 家族：委托既有判据（保持 #1054 生产行为逐字段一致）。
  // 识别标志：singleImageNativeMode==='reference' 且 supportsFirstFrame（只有 agnes2.5 满足）。
  const isAgnes25Cap = cap.singleImageNativeMode === 'reference' && cap.supportsFirstFrame
  const hasExtraHints = Boolean(
    input.roleHints && Object.values(input.roleHints).some(Boolean)
    || input.semanticHints && Object.values(input.semanticHints).some(Boolean),
  )
  // 仅在无 role/semantic hints 时委托（#1054 已生产验证的 explicit/count 判据）；
  // 有 hints 时走统一 L2/L3 能力门，避免 fail-closed 被委托绕过。
  if (isAgnes25Cap && !hasExtraHints) {
    const explicit = input.explicitMode ?? (total === 0 ? 'text_to_video' : 'image_to_video')
    const delegated = resolveAgnesNativeMode({ videoMode: explicit, imageCount: counts.images })
    const mapped = delegated.nativeMode === 'keyframe' ? 'keyframe' as const
      : delegated.nativeMode === 'reference' ? 'reference' as const
        : 'text' as const
    return ok(mapped, delegated.reason)
  }

  // L1 显式模式
  if (input.explicitMode === 'text_to_video') return ok('text', 'explicit:text_to_video')
  if (input.explicitMode === 'first_last_frame') {
    if (!cap.supportsFirstLastFrame && !cap.supportsFirstFrame) {
      return reject('当前模型不支持首尾帧/关键帧模式', 'explicit:first_last_frame')
    }
    return ok(cap.supportsFirstLastFrame ? 'first_last' : 'i2v', 'explicit:first_last_frame')
  }
  if (input.explicitMode === 'reference_to_video') {
    if (!cap.supportsReferenceToVideo) {
      return reject('当前模型不支持参考生成模式', 'explicit:reference_to_video')
    }
    return ok('reference', 'explicit:reference_to_video')
  }

  // L2 role hints
  const roles = input.roleHints
  if (roles?.reference && (roles.firstFrame || roles.lastFrame)) {
    return reject('首帧/末帧角色与参考角色互斥，不能同时出现', 'role:conflict')
  }
  if (roles?.firstFrame && roles.lastFrame) {
    return ok(cap.supportsFirstLastFrame ? 'first_last' : 'i2v', 'role:first_last_frame')
  }
  if (roles?.reference) {
    if (!cap.supportsReferenceToVideo) {
      return reject('当前模型不支持参考生成模式', 'role:reference')
    }
    return ok('reference', 'role:reference')
  }
  if (roles?.firstFrame || roles?.lastFrame) {
    return ok(cap.supportsFirstFrame ? 'i2v' : 'text', 'role:single_frame')
  }

  // L3 语义 hints
  const hints = input.semanticHints
  if (hints?.audioReference) {
    if (!cap.supportsAudioRef) {
      return reject('当前模型不支持音频参考模式', 'semantic:audio_reference')
    }
    return ok('audio_ref', 'semantic:audio_reference')
  }
  if (hints?.referenceConsistency) {
    if (!cap.supportsReferenceToVideo) {
      return reject('参考图一致性语义需要模型的参考生成能力，当前模型不支持', 'semantic:reference_consistency')
    }
    return ok('reference', 'semantic:reference_consistency')
  }
  if (hints?.transition) {
    if (!cap.supportsFirstLastFrame && !cap.supportsFirstFrame) {
      return reject('过渡/定格语义需要首尾帧模式，当前模型不支持', 'semantic:transition')
    }
    return ok('first_last', 'semantic:transition')
  }

  // L4 数量兜底
  if (total === 0) return ok('text', 'count:empty')
  if (counts.images === 1 && counts.videos === 0 && counts.audios === 0) {
    return ok(cap.singleImageNativeMode === 'reference' ? 'reference' : 'i2v', 'count:single_image')
  }
  if (counts.videos > 0) {
    if (!cap.supportsVideoRef) return reject('当前模型不支持视频参考', 'count:video_ref')
    return ok('reference', 'count:video_ref')
  }
  if (counts.images >= 2) {
    if (cap.supportsReferenceToVideo) return ok('reference', 'count:multi_image')
    if (cap.supportsFirstLastFrame) return ok('first_last', 'count:multi_image')
    return ok('i2v', 'count:multi_image')
  }
  if (counts.audios > 0) {
    if (!cap.supportsAudioRef) return reject('当前模型不支持音频参考', 'count:audio_ref')
    return ok('audio_ref', 'count:audio_ref')
  }
  return ok('text', 'count:empty')
}

function isOfficialMiniMaxH3VideoModel(modelKey: string, gatewayModelId: string): boolean {
  return /^minimax-h3$/i.test(modelKey) || /^minimax-h3$/i.test(gatewayModelId)
}

/**
 * 智谱 CogVideoX：provider 只消费 model/prompt/duration(5|10)/image_url。
 * 比例与分辨率无上游参数（模型自动处理）→ 空集 = UI 整组置灰、值原样透传。
 */
function isZhipuCogVideoModel(modelKey: string, gatewayModelId: string): boolean {
  return /cogvideox/i.test(modelKey) || /cogvideox/i.test(gatewayModelId)
}

const ZHIPU_COGVIDEO_PROFILE: Omit<VideoModelProfile, 'gatewayModelId'> = {
  refWire: 'legacy_prompt_tags',
  sizeWire: 'ratio_duration',
  responseMode: 'async_task',
  maxImageRefs: 2,
  maxVideoRefs: 0,
  maxAudioRefs: 0,
  minDuration: 5,
  maxDuration: 10,
  allowedDurations: [5, 10],
  allowedAspectRatios: [],
  allowedResolutions: [],
  defaultGenerateAudio: false,
  pollIntervalMs: 5_000,
  maxPollMs: 600_000,
}

function isFalH3MaxVideoModel(modelKey: string, gatewayModelId: string): boolean {
  return /h3-max/i.test(modelKey) || /h3-max/i.test(gatewayModelId)
}

function resolveFalH3MaxGatewayModelId(modelKey: string, gatewayModelId: string): string {
  if (/^h3-max-turbo$/i.test(modelKey)) return 'minimax/h3-max-turbo'
  if (/^h3-max$/i.test(modelKey)) return 'minimax/h3-max'
  if (/h3-max/i.test(gatewayModelId)) return gatewayModelId
  return modelKey
}

export function isSeedance1x(gatewayModelId: string): boolean {
  return /^doubao-seedance-1[.-]/i.test(gatewayModelId)
}

/** BytePlus ModelArk ids use hyphens (2-0-260128); APIMart catalog uses dots (2.0-mini). */
function inferSeedance20VariantFromDoubaoGateway(gatewayModelId: string): Seedance20VariantTag | null {
  if (isSeedance1x(gatewayModelId)) return null
  if (!/^doubao-seedance-2[.-]0/i.test(gatewayModelId)) return null

  const lower = gatewayModelId.toLowerCase()
  const exact = Object.values(SEEDANCE_20_GATEWAYS).find((gw) => gw.toLowerCase() === lower)
  if (exact) return GATEWAY_TO_VARIANT[exact]

  if (/-fast(?:$|[-_])/i.test(lower)) return 'fast'
  if (/-face(?:$|[-_])/i.test(lower)) return 'face'
  if (/-mini(?:$|[-_])/i.test(lower)) return 'mini'
  if (/^doubao-seedance-2[.-]0$/i.test(gatewayModelId)) return 'standard'
  // e.g. doubao-seedance-2-0-260128 (BytePlus base 2.0)
  if (/^doubao-seedance-2-0-\d+$/i.test(gatewayModelId)) return 'mini'
  return 'mini'
}

export function resolveSeedance20Gateway(
  modelKey: string,
  gatewayModelId: string,
): string | null {
  const catalogGw = Object.values(SEEDANCE_20_GATEWAYS).find((gw) =>
    [modelKey, gatewayModelId].some((v) => v.toLowerCase() === gw.toLowerCase()),
  )
  if (catalogGw) return catalogGw
  if (/^seedance-2\.0-min$/i.test(modelKey)) return SEEDANCE_20_GATEWAYS.mini
  if (/^seedance-2\.0-fast$/i.test(modelKey)) return SEEDANCE_20_GATEWAYS.fast
  if (/^seedance-2\.0-face$/i.test(modelKey)) return SEEDANCE_20_GATEWAYS.face
  if (/^seedance-2\.0$/i.test(modelKey)) return SEEDANCE_20_GATEWAYS.standard
  if (isSeedance1x(gatewayModelId) || isSeedance1x(modelKey)) return null

  for (const id of [gatewayModelId, modelKey]) {
    const variant = inferSeedance20VariantFromDoubaoGateway(id)
    if (variant) return SEEDANCE_20_GATEWAYS[variant]
  }
  return null
}

export function resolveVideoGatewayModelId(modelKey: string, gatewayModelId: string): string {
  return (
    resolveSeedance25Gateway(modelKey, gatewayModelId)
    ?? resolveSeedance20Gateway(modelKey, gatewayModelId)
    ?? gatewayModelId
  )
}

export function buildSeedance20Profile(gatewayModelId: string): VideoModelProfile {
  const variantTag = GATEWAY_TO_VARIANT[gatewayModelId] ?? 'mini'
  const maxResolution: VideoResolutionTier =
    variantTag === 'standard' ? '4k' : variantTag === 'face' ? '1080p' : '720p'
  const allowedResolutions: string[] =
    variantTag === 'standard'
      ? ['480p', '720p', '1080p', '4k']
      : variantTag === 'face'
        ? ['480p', '720p', '1080p']
        : ['480p', '720p']

  return {
    refWire: 'apimart_multimodal',
    sizeWire: 'ratio_duration',
    responseMode: 'async_task',
    gatewayModelId,
    variantTag,
    maxResolution,
    supportsAssetUrl: variantTag === 'standard' || variantTag === 'fast',
    maxImageRefs: 9,
    maxVideoRefs: 3,
    maxAudioRefs: 3,
    minDuration: 4,
    maxDuration: 15,
    allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
    allowedResolutions,
    defaultGenerateAudio: true,
    pollIntervalMs: 8_000,
    maxPollMs: 600_000,
  }
}

/**
 * 第3刀：Seedance 2.5 家族（任务类型 edit/extend + draft + 大容量 30/10/10 + 30s/4K）。
 *
 * ⚠️ 值 = 拨号 wire id（resolveVideoGatewayModelId 的返回值直接进上游请求体
 * `model` 字段）。2026-12-07 按上游（APIMart）官方模型页修正：
 * - standard：`seedance-2.5`（带点写法；上游名称 doubao-seedance-2-5，APIMart
 *   调用必须用 seedance-2.5，带 doubao- 前缀的 id 不被接受）。
 * - flash：`seedance-2-5-flash`（**连字符写法**——上游文档明示带点的
 *   seedance-2.5-flash 不被接受）。
 * 旧 doubao- 前缀 id 的兼容判定保留在 resolveSeedance25Gateway 的正则分支
 * （/^doubao-seedance-2[.-]5/），历史渠道行/BytePlus hyphen id 不受影响。
 */
export const SEEDANCE_25_GATEWAYS = {
  standard: 'seedance-2.5',
  flash: 'seedance-2-5-flash',
} as const

export function isSeedance25Family(modelKey: string, gatewayModelId: string): boolean {
  return resolveSeedance25Gateway(modelKey, gatewayModelId) !== null
}

export function resolveSeedance25Gateway(modelKey: string, gatewayModelId: string): string | null {
  const lowerKey = modelKey.toLowerCase()
  const lowerGw = gatewayModelId.toLowerCase()
  for (const gw of Object.values(SEEDANCE_25_GATEWAYS)) {
    if (lowerKey === gw || lowerGw === gw) return gw
  }
  if (/^seedance-2\.5-flash$/i.test(lowerKey)) return SEEDANCE_25_GATEWAYS.flash
  if (/^seedance-2\.5$/i.test(lowerKey)) return SEEDANCE_25_GATEWAYS.standard
  // BytePlus hyphen ids / future dated variants, e.g. doubao-seedance-2-5-260128
  if (isSeedance1x(gatewayModelId) || isSeedance1x(modelKey)) return null
  if (/^doubao-seedance-2[.-]5/i.test(lowerGw)) {
    return /flash/i.test(lowerGw) ? SEEDANCE_25_GATEWAYS.flash : SEEDANCE_25_GATEWAYS.standard
  }
  return null
}

export function buildSeedance25Profile(gatewayModelId: string): VideoModelProfile {
  const isFlash = /flash/i.test(gatewayModelId)
  return {
    refWire: 'apimart_multimodal',
    sizeWire: 'ratio_duration',
    responseMode: 'async_task',
    gatewayModelId,
    variantTag: isFlash ? 'flash' : 'standard',
    maxResolution: isFlash ? '720p' : '4k',
    supportsAssetUrl: true,
    // 2026-12-07 对齐上游（APIMart）契约：flash 参考上限 10图/5视频/5音频
    //（standard 30图/10视频/10音频）；超限上游 400 拒——前置收紧属诚实刻画非造数。
    maxImageRefs: isFlash ? 10 : 30,
    maxVideoRefs: isFlash ? 5 : 10,
    maxAudioRefs: isFlash ? 5 : 10,
    minDuration: 4,
    maxDuration: 30,
    allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
    allowedResolutions: isFlash ? ['480p', '720p'] : ['480p', '720p', '1080p', '4k'],
    defaultGenerateAudio: true,
    pollIntervalMs: 8_000,
    maxPollMs: 600_000,
  }
}

const MINIMAX_H3_VIDEO_PROFILE: Omit<VideoModelProfile, 'gatewayModelId'> = {  refWire: 'minimax_h3_content',
  sizeWire: 'ratio_duration',
  responseMode: 'async_task',
  maxImageRefs: 9,
  maxVideoRefs: 3,
  maxAudioRefs: 3,
  minDuration: 4,
  maxDuration: 15,
  allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
  allowedResolutions: ['768p', '2k'],
  defaultGenerateAudio: true,
  pollIntervalMs: 10_000,
  maxPollMs: 1_200_000,
  maxResolution: '2k',
}

const FAL_H3_MAX_VIDEO_PROFILE: Omit<VideoModelProfile, 'gatewayModelId'> = {
  refWire: 'fal_h3_max',
  sizeWire: 'ratio_duration',
  responseMode: 'async_task',
  maxImageRefs: 2,
  maxVideoRefs: 0,
  maxAudioRefs: 0,
  minDuration: 5,
  maxDuration: 15,
  allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
  allowedResolutions: ['480p', '768p'],
  defaultGenerateAudio: true,
  pollIntervalMs: 2_000,
  maxPollMs: 600_000,
  maxResolution: '768p',
}

const APIMART_GENERIC_VIDEO_PROFILE: Omit<VideoModelProfile, 'gatewayModelId'> = {
  refWire: 'apimart_multimodal',
  sizeWire: 'ratio_duration',
  responseMode: 'async_task',
  maxImageRefs: 9,
  maxVideoRefs: 3,
  maxAudioRefs: 3,
  minDuration: 4,
  maxDuration: 15,
  allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
  allowedResolutions: ['480p', '720p', '1080p'],
  defaultGenerateAudio: true,
  pollIntervalMs: 8_000,
  maxPollMs: 600_000,
}

export function resolveVideoModelProfile(
  modelKey: string,
  gatewayModelId: string,
  opts?: { channelBaseUrl?: string },
): VideoModelProfile {
  if (isOfficialMiniMaxH3VideoModel(modelKey, gatewayModelId)) {
    return {
      ...MINIMAX_H3_VIDEO_PROFILE,
      gatewayModelId: 'MiniMax-H3',
    }
  }

  if (isFalH3MaxVideoModel(modelKey, gatewayModelId)) {
    return {
      ...FAL_H3_MAX_VIDEO_PROFILE,
      gatewayModelId: resolveFalH3MaxGatewayModelId(modelKey, gatewayModelId),
    }
  }

  const seedance25Gw = resolveSeedance25Gateway(modelKey, gatewayModelId)
  if (seedance25Gw) {
    const profile = buildSeedance25Profile(seedance25Gw)
    if (
      gatewayModelId.toLowerCase() !== seedance25Gw.toLowerCase() &&
      /^doubao-seedance-/i.test(gatewayModelId)
    ) {
      return { ...profile, gatewayModelId }
    }
    return profile
  }

  const seedanceGw = resolveSeedance20Gateway(modelKey, gatewayModelId)
  if (seedanceGw) {
    const profile = buildSeedance20Profile(seedanceGw)
    // BYOK channels may use upstream ids (e.g. doubao-seedance-2-0-260128) — keep for API calls.
    if (
      gatewayModelId.toLowerCase() !== seedanceGw.toLowerCase() &&
      /^doubao-seedance-/i.test(gatewayModelId)
    ) {
      return { ...profile, gatewayModelId }
    }
    return profile
  }

  if (isZhipuCogVideoModel(modelKey, gatewayModelId)) {
    return {
      ...ZHIPU_COGVIDEO_PROFILE,
      gatewayModelId: resolveVideoGatewayModelId(modelKey, gatewayModelId),
    }
  }

  const gw = resolveVideoGatewayModelId(modelKey, gatewayModelId)
  if (isAgnesVideo25FlashModel(modelKey, gw)) {
    return {
      refWire: 'agnes_single_image',
      sizeWire: 'ratio_duration',
      responseMode: 'agnes_poll',
      gatewayModelId: gw,
      maxImageRefs: 5,
      maxVideoRefs: 0,
      // 第4刀：官方 Flash reference 模式支持 audios≤3（body 键 audios，实证
      // {"mode":"reference",...,"audios":[…]}）；videos 上游不支持，保持 0。
      maxAudioRefs: 3,
      minDuration: 4,
      maxDuration: 12,
      allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
      allowedResolutions: ['720p'],
      defaultGenerateAudio: false,
      pollIntervalMs: 2_000,
      maxPollMs: 600_000,
      maxResolution: '720p',
    }
  }
  if (isAgnesVideo25Family(modelKey, gw)) {
    // 第4刀：2.5 非 Flash（agnes-video-2.5）。官方支持 videos≤1（对象数组
    // {url,start_seconds?,require_audio?}）与 audios≤3；此前均被 drop 为 metadata。
    return {
      refWire: 'agnes_single_image',
      sizeWire: 'pixel_frames',
      responseMode: 'agnes_poll',
      gatewayModelId: gw,
      maxImageRefs: 8,
      maxVideoRefs: 1,
      maxAudioRefs: 3,
      minDuration: 5,
      maxDuration: 15,
      allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
      allowedResolutions: ['480p', '720p', '1080p'],
      defaultGenerateAudio: false,
      pollIntervalMs: 5_000,
      maxPollMs: 600_000,
    }
  }
  if (isAgnesVideoModel(modelKey, gw)) {
    // 遗留 v2.0（agnes-video-v2.0）：无 videos/audios 参考，保持 0/0。
    return {
      refWire: 'agnes_single_image',
      sizeWire: 'pixel_frames',
      responseMode: 'agnes_poll',
      gatewayModelId: gw,
      maxImageRefs: 8,
      maxVideoRefs: 0,
      maxAudioRefs: 0,
      minDuration: 5,
      maxDuration: 15,
      allowedAspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
      allowedResolutions: ['480p', '720p', '1080p'],
      defaultGenerateAudio: false,
      pollIntervalMs: 5_000,
      maxPollMs: 600_000,
    }
  }
  if (opts?.channelBaseUrl?.includes('apimart.ai')) {
    return {
      ...APIMART_GENERIC_VIDEO_PROFILE,
      gatewayModelId: gw,
    }
  }
  return {
    refWire: 'legacy_prompt_tags',
    sizeWire: 'ratio_duration',
    responseMode: 'async_task',
    gatewayModelId: gw,
    maxImageRefs: 1,
    maxVideoRefs: 0,
    maxAudioRefs: 0,
    minDuration: 5,
    maxDuration: 15,
    allowedAspectRatios: ['16:9', '9:16', '1:1'],
    allowedResolutions: ['480p', '720p', '1080p'],
    defaultGenerateAudio: false,
    pollIntervalMs: 8_000,
    maxPollMs: 600_000,
  }
}

function nearestAllowedResolution(
  resolution: string,
  profile: VideoModelProfile,
): string {
  const currentRank = RESOLUTION_RANK[resolution as VideoResolutionTier] ?? 0
  let best = profile.allowedResolutions[0] ?? resolution
  let bestDist = Number.POSITIVE_INFINITY
  let bestRank = RESOLUTION_RANK[best as VideoResolutionTier] ?? 0
  for (const candidate of profile.allowedResolutions) {
    const rank = RESOLUTION_RANK[candidate as VideoResolutionTier] ?? 0
    const dist = Math.abs(rank - currentRank)
    if (dist < bestDist || (dist === bestDist && rank > bestRank)) {
      best = candidate
      bestDist = dist
      bestRank = rank
    }
  }
  return best
}

function nearestAllowedDuration(duration: number, tiers: number[]): number {
  let best = tiers[0] ?? duration
  let bestDist = Number.POSITIVE_INFINITY
  for (const candidate of tiers) {
    const dist = Math.abs(candidate - duration)
    // 距离并列时取更高档位（与分辨率就近规则一致）
    if (dist < bestDist || (dist === bestDist && candidate > best)) {
      best = candidate
      bestDist = dist
    }
  }
  return best
}

function clampResolution(
  resolution: string,
  profile: VideoModelProfile,
  droppedFields: Array<{ field: string; reason: string }>,
): string {
  // 空集 = 模型自动处理（如 cogvideox）：值原样透传，不记录回落
  if (profile.allowedResolutions.length === 0) return resolution
  const cap = profile.maxResolution ?? '1080p'
  const resolutionRank = RESOLUTION_RANK[resolution as VideoResolutionTier] ?? 0
  const capRank = RESOLUTION_RANK[cap] ?? 0
  if (resolutionRank > capRank) {
    droppedFields.push({
      field: 'resolution',
      reason: `${resolution} not on ${profile.variantTag ?? 'model'}; use ${cap}`,
    })
    return cap
  }
  if (!profile.allowedResolutions.includes(resolution)) {
    const nearest = nearestAllowedResolution(resolution, profile)
    droppedFields.push({
      field: 'resolution',
      reason: `${resolution} not on ${profile.variantTag ?? 'model'}; use ${nearest}`,
    })
    return nearest
  }
  return resolution
}

export function clampVideoGenerationInput(
  profile: VideoModelProfile,
  input: {
    duration?: number
    aspectRatio?: string
    resolution?: string
    referenceImages: string[]
    referenceVideos: string[]
    referenceAudios: string[]
  },
) {
  const droppedFields: Array<{ field: string; reason: string }> = []
  let duration = input.duration ?? 5
  let resolution = input.resolution ?? '720p'
  let aspectRatio = input.aspectRatio ?? '16:9'

  const rawDuration = duration
  duration = Math.min(profile.maxDuration, Math.max(profile.minDuration, Math.round(duration)))
  if (
    profile.allowedDurations
    && profile.allowedDurations.length > 0
    && !profile.allowedDurations.includes(duration)
  ) {
    duration = nearestAllowedDuration(duration, profile.allowedDurations)
  }
  if (duration !== rawDuration) {
    droppedFields.push({
      field: 'duration',
      reason: `${rawDuration}s not on ${profile.variantTag ?? 'model'}; use ${duration}s`,
    })
  }
  if (
    profile.allowedAspectRatios.length > 0
    && !profile.allowedAspectRatios.includes(aspectRatio)
  ) {
    droppedFields.push({ field: 'aspectRatio', reason: `fallback to 16:9` })
    aspectRatio = '16:9'
  }
  resolution = clampResolution(resolution, profile, droppedFields)

  const referenceImages = input.referenceImages.slice(0, profile.maxImageRefs)
  const referenceVideos = input.referenceVideos.slice(0, profile.maxVideoRefs)
  const referenceAudios = input.referenceAudios.slice(0, profile.maxAudioRefs)

  if (input.referenceImages.length > profile.maxImageRefs) {
    droppedFields.push({ field: 'referenceImages', reason: `truncated to ${profile.maxImageRefs}` })
  }

  return { duration, aspectRatio, resolution, referenceImages, referenceVideos, referenceAudios, droppedFields }
}
