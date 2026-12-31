/**
 * 帧截取时刻解析纯函数（规格 `docs/superpowers/specs/2026-12-31-video-editing-frame-capture-design.md` §6.2）。
 *
 * 为什么下沉 shared：Web 工作台、视频查看器与 agent 工具必须产出完全相同的 `atSec`
 * 与 `frameIndex`，各自算一份必然语义分叉。本模块零 IO、可注入 fps / 时长 / 播放头，
 * 由服务端统一调用，前端只用同一函数做禁用态预判。
 *
 * 关键教训（2026-12-31 F0 容器内 spike 实证）：25fps / 3s 的 golden 视频，
 * 尾帧 `t=2.96`（第 74 帧）稳定产出 320x180 PNG；直接 seek 到 EOF `t=3.00`
 * 时 ffmpeg 返回 0 **却不产出任何文件**。因此尾帧一律 `出点 − 一帧时长`，
 * 且必须钳到合法帧区间。
 */

export type FrameCaptureMode = 'first' | 'last' | 'current' | 'at'
export type FrameCaptureScope = 'source' | 'timeline'

export interface FrameCaptureClip {
  sourceInSec: number
  sourceOutSec: number
  timelineStartSec: number
  type: 'video' | 'image'
}

export interface FrameCaptureVisualClip extends FrameCaptureClip {
  nodeId: string
  timelineEndSec: number
}

export interface FrameCaptureInput {
  mode: FrameCaptureMode
  /** 缺省 'source'；'timeline' 时按 playheadSec 在 visualClips 中定位命中片段。 */
  scope?: FrameCaptureScope
  /** ffprobe 实测源时长；必须 > 0。 */
  sourceDurationSec: number
  /** ffprobe 实测 r_frame_rate；缺失或非法 ⇒ 1/25 并标 frameRateEstimated。 */
  sourceFps?: number
  /** mode='at' 必填，绝对源时刻。 */
  atSec?: number
  clip?: FrameCaptureClip
  /** mode='current' 必填。 */
  playheadSec?: number
  /** scope='timeline' 时必填。 */
  visualClips?: FrameCaptureVisualClip[]
}

export type FrameCaptureErrorCode =
  | 'invalid_source_duration'
  | 'playhead_not_on_video'
  | 'clip_out_of_range'
  | 'invalid_at_sec'
  | 'missing_playhead'

export type FrameCapturePlan =
  | {
      ok: true
      atSec: number
      frameIndex: number
      frameDurationSec: number
      frameRateEstimated: boolean
    }
  | { ok: false; error: FrameCaptureErrorCode }

/** 浮点容差：2.96 / 0.04 在 IEEE-754 下为 73.99999999999999，必须容差后才能 floor 到第 74 帧。 */
const EPS = 1e-6
export const DEFAULT_FRAME_FPS = 25

export function resolveFrameDuration(sourceFps?: number): {
  frameDurationSec: number
  frameRateEstimated: boolean
} {
  if (typeof sourceFps === 'number' && Number.isFinite(sourceFps) && sourceFps > 0) {
    return { frameDurationSec: 1 / sourceFps, frameRateEstimated: false }
  }
  return { frameDurationSec: 1 / DEFAULT_FRAME_FPS, frameRateEstimated: true }
}

/** 时间码 mm:ss.ff（ff = 百分之一秒，与规格示例 `00:03.20` 一致）。 */
export function formatTimecode(atSec: number): string {
  const safe = Number.isFinite(atSec) && atSec >= 0 ? atSec : 0
  const totalCentis = Math.floor(safe * 100 + EPS)
  const centis = totalCentis % 100
  const totalSeconds = Math.floor(totalCentis / 100)
  const seconds = totalSeconds % 60
  const minutes = Math.floor(totalSeconds / 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`
}

export function frameNodeTitle(sourceTitle: string, mode: FrameCaptureMode, atSec: number): string {
  const base = (sourceTitle || '视频').trim().slice(0, 48) || '视频'
  const suffix =
    mode === 'first'
      ? '首帧'
      : mode === 'last'
        ? '尾帧'
        : `${formatTimecode(atSec)} 帧`
  const sep = ' · '
  return `${base.slice(0, Math.max(1, 48 - suffix.length - sep.length))}${sep}${suffix}`
}

/**
 * 帧时刻解析单一真相源。所有模式最终都量化到 `frameIndex * frameDurationSec`，
 * 保证 `sourceUrl + quantizedAt` 幂等键在双通道一致。
 */
export function planFrameCapture(input: FrameCaptureInput): FrameCapturePlan {
  const { sourceDurationSec, mode, scope = 'source' } = input
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0) {
    return { ok: false, error: 'invalid_source_duration' }
  }
  const { frameDurationSec, frameRateEstimated } = resolveFrameDuration(input.sourceFps)
  // 尾帧 = 出点 − 一帧时长（spec §6.2 规则 3），先减再 floor，避免 3/0.04=74.99999999999999 的浮点下溢。
  const maxSourceFrameIndex = Math.max(0, Math.floor((sourceDurationSec - frameDurationSec) / frameDurationSec + EPS))
  if (sourceDurationSec < frameDurationSec - EPS) return { ok: false, error: 'invalid_source_duration' }

  // scope='timeline' 时先按播放头定位片段，首/尾/当前帧一律作用于播放头命中的视频片段（不退回全源）。
  let resolvedClip = input.clip
  if (mode === 'current' && (typeof input.playheadSec !== 'number' || !Number.isFinite(input.playheadSec))) {
    return { ok: false, error: 'missing_playhead' }
  }
  if (scope === 'timeline') {
    const playheadSec = input.playheadSec
    const hit = typeof playheadSec === 'number' && Number.isFinite(playheadSec)
      ? (input.visualClips ?? []).find(
          (c) => c.type === 'video' && playheadSec >= c.timelineStartSec && playheadSec < c.timelineEndSec,
        )
      : undefined
    if (!hit) return { ok: false, error: 'playhead_not_on_video' }
    resolvedClip = hit
  }
  if (mode === 'current' && !resolvedClip) return { ok: false, error: 'playhead_not_on_video' }

  const inSec = resolvedClip ? resolvedClip.sourceInSec : 0
  const rawOut = resolvedClip ? resolvedClip.sourceOutSec : sourceDurationSec
  const outSec = Math.min(rawOut, sourceDurationSec)
  if (
    !Number.isFinite(inSec) ||
    !Number.isFinite(rawOut) ||
    inSec < 0 ||
    outSec <= inSec ||
    outSec < frameDurationSec
  ) {
    return { ok: false, error: 'clip_out_of_range' }
  }

  const minFrameIndex = Math.max(0, Math.ceil(inSec / frameDurationSec - EPS))
  const maxFrameIndex = Math.min(
    Math.max(0, Math.floor((outSec - frameDurationSec) / frameDurationSec + EPS)),
    maxSourceFrameIndex,
  )
  if (minFrameIndex > maxFrameIndex) return { ok: false, error: 'clip_out_of_range' }

  let frameIndex: number
  if (mode === 'first') {
    frameIndex = minFrameIndex
  } else if (mode === 'last') {
    // ⛔ 绝不使用 outSec 直接 seek：F0 spike 实证 EOF seek 返回 0 却无文件。
    frameIndex = maxFrameIndex
  } else if (mode === 'current') {
    const atRaw = resolvedClip!.sourceInSec + (input.playheadSec! - resolvedClip!.timelineStartSec)
    if (!Number.isFinite(atRaw) || atRaw < inSec - EPS || atRaw > outSec - frameDurationSec + EPS) {
      return { ok: false, error: 'clip_out_of_range' }
    }
    frameIndex = Math.min(
      maxFrameIndex,
      Math.max(minFrameIndex, Math.floor(atRaw / frameDurationSec + EPS)),
    )
  } else if (mode === 'at') {
    const atRaw = input.atSec
    if (
      typeof atRaw !== 'number' ||
      !Number.isFinite(atRaw) ||
      atRaw < inSec - EPS ||
      atRaw > outSec - frameDurationSec + EPS
    ) {
      return { ok: false, error: 'invalid_at_sec' }
    }
    frameIndex = Math.min(
      maxFrameIndex,
      Math.max(minFrameIndex, Math.floor(atRaw / frameDurationSec + EPS)),
    )
  } else {
    return { ok: false, error: 'invalid_at_sec' }
  }

  return {
    ok: true,
    atSec: Number((frameIndex * frameDurationSec).toFixed(6)),
    frameIndex,
    frameDurationSec,
    frameRateEstimated,
  }
}
