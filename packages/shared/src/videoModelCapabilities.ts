import { isAgnesVideo25Family, resolveVideoModelProfile } from './videoModelProfiles'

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
  const supportsFirstLastFrame = isSeedance || isFalH3Max || isOfficialH3 || isAgnes25

  return {
    supportsFirstLastFrame,
    supportsKeyframes: isAgnes || isSeedance,
    supportsVideoRef: profile.maxVideoRefs > 0,
    supportsAudioRef: profile.maxAudioRefs > 0,
    supportsReferenceToVideo: (isOfficialH3 && profile.maxVideoRefs > 0) || isAgnes25,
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
  }
}
