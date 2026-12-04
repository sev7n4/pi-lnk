import {
  isAgnesVideo25Family,
  isSeedance25Family,
  resolveVideoModelProfile,
} from './videoModelProfiles'

export interface VideoModelCapabilities {
  supportsFirstLastFrame: boolean
  supportsKeyframes: boolean
  supportsVideoRef: boolean
  supportsAudioRef: boolean
  supportsReferenceToVideo: boolean
  supportsGenerateAudio: boolean
  supportsReturnLastFrame: boolean
  supports4K: boolean
  allowedAspectRatios: string[]
  allowedResolutions: string[]
  /** 离散时长档位（如 cogvideox [5,10]）；缺省 = minDuration–maxDuration 连续 */
  allowedDurations?: number[]
  minDuration: number
  maxDuration: number
  maxImageRefs: number
  maxVideoRefs: number
  maxAudioRefs: number
  firstLastFrameLabel: string
  keyframesLabel: string
  /** 单图能否锁定为 first_frame（Seedance/H3/agnes2.5=true；agnes2.0/fal 走 legacy wire）。 */
  supportsFirstFrame: boolean
  /** 单图 i2v 的原生模式：agnes2.5 单图仍走 reference，H3/Seedance 走 i2v。 */
  singleImageNativeMode: 'i2v' | 'reference'
  /** 上游任务类型能力（Seedance 2.5 独有）；空数组/缺省 = 不支持任何 taskType（fail-closed）。 */
  supportedTaskTypes?: string[]
  /** draft=true 样片两阶段（Seedance 2.5 独有）。 */
  supportsDraftPreview: boolean
}

export function resolveVideoModelCapabilities(
  modelKey: string,
  gatewayModelId?: string,
): VideoModelCapabilities {
  const profile = resolveVideoModelProfile(modelKey, gatewayModelId ?? modelKey)
  const isAgnes = profile.refWire === 'agnes_single_image' || profile.refWire === 'agnes_keyframes'
  const isSeedance =
    profile.refWire === 'apimart_multimodal' || profile.refWire === 'apimart_first_last'
  const isFalH3Max = profile.refWire === 'fal_h3_max'
  const isOfficialH3 = profile.refWire === 'minimax_h3_content'
  // 2026-12-03：agnes 2.5 原生 reference（≤5 图）与 keyframe（首尾）都要在 UI 可达；
  // v2.0 无 reference 能力，保持原样。
  const isAgnes25 = isAgnesVideo25Family(modelKey, gatewayModelId ?? modelKey)
  // 第3刀：Seedance 2.5 家族（任务类型 + draft + 大容量）
  const isSeedance25 = isSeedance25Family(modelKey, gatewayModelId ?? modelKey)
  const supportsFirstLastFrame = isSeedance || isFalH3Max || isOfficialH3 || isAgnes25
  const SEEDANCE_25_TASK_TYPES = ['auto', 'reference', 'edit', 'extend'] as const

  return {
    supportsFirstLastFrame,
    supportsKeyframes: isAgnes || isSeedance,
    supportsVideoRef: profile.maxVideoRefs > 0,
    supportsAudioRef: profile.maxAudioRefs > 0,
    // D5.5（第3刀）：上游文档证实 Seedance 2.0 支持 omni reference（reference_image≤9），
    // 修正错误声明（第1刀 fail-closed 门曾据此硬拒 reference_to_video）。
    supportsReferenceToVideo:
      (isOfficialH3 && profile.maxVideoRefs > 0) || isAgnes25 || isSeedance,
    supportsGenerateAudio: profile.defaultGenerateAudio,
    supportsReturnLastFrame: isSeedance,
    supports4K: profile.maxResolution === '4k',
    allowedAspectRatios: profile.allowedAspectRatios,
    allowedResolutions: profile.allowedResolutions,
    allowedDurations: profile.allowedDurations,
    minDuration: profile.minDuration,
    maxDuration: profile.maxDuration,
    maxImageRefs: profile.maxImageRefs,
    maxVideoRefs: profile.maxVideoRefs,
    maxAudioRefs: profile.maxAudioRefs,
    // agnes 2.5 只承诺「尽力保真」的关键帧过渡，不是 Seedance/H3 的严格首尾帧
    firstLastFrameLabel: isAgnes25
      ? '关键帧过渡'
      : supportsFirstLastFrame ? '严格首尾帧' : '关键帧过渡',
    keyframesLabel: isAgnes ? '关键帧过渡' : '多图参考',
    // 第1刀：单图首帧能力与单图原生模式语义（agnes2.5 reference vs 其余 i2v）。
    supportsFirstFrame: isSeedance || isOfficialH3 || isAgnes25,
    singleImageNativeMode: isAgnes25 ? 'reference' : 'i2v',
    // 第3刀：任务类型与 draft（仅 Seedance 2.5）。
    supportedTaskTypes: isSeedance25 ? [...SEEDANCE_25_TASK_TYPES] : [],
    supportsDraftPreview: isSeedance25,
  }
}
