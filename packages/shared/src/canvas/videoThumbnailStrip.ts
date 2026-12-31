/**
 * 时间线片段缩略图条（filmstrip）排布纯函数
 * 规格：docs/superpowers/specs/2026-12-31-video-timeline-thumbnail-strip-design.md §5.3 / §6.1 / §9
 *
 * 单一真相源：前端算联数、服务端做量化与夹取，两侧共用本文件（防止两处口径分叉）。
 * 纯函数、零 IO、不依赖 node 内置模块（web 与 server 都能 import）。
 */

/** 单联宽度（雪碧图中每一格像素宽）。 */
export const THUMBNAIL_TILE_WIDTH_PX = 160
/** 每联在界面上期望显示的宽度（决定联数）。 */
export const THUMBNAIL_TILE_TARGET_PX = 96
export const THUMBNAIL_MIN_TILES = 1
export const THUMBNAIL_MAX_TILES = 12
/** 缓存键量化网格（秒）。 */
export const THUMBNAIL_QUANTIZE_SEC = 1

export interface ThumbnailStripPlan {
  /** 源视频起点（秒，已向下量化到网格）。 */
  fromSec: number
  /** 源视频终点（秒，已向上量化到网格）。 */
  toSec: number
  /** 联数（1..12）。 */
  count: number
  tileWidthPx: number
}

export type ThumbnailStripPlanResult =
  | { ok: true; plan: ThumbnailStripPlan }
  | { ok: false; error: 'invalid_range' }

/** 片段在界面上的像素宽度 → 联数（每联约 96px，夹到 1..12）。 */
export function thumbnailTileCountForWidth(clipWidthPx: number): number {
  if (!Number.isFinite(clipWidthPx) || clipWidthPx <= 0) return THUMBNAIL_MIN_TILES
  const raw = Math.ceil(clipWidthPx / THUMBNAIL_TILE_TARGET_PX)
  return Math.min(THUMBNAIL_MAX_TILES, Math.max(THUMBNAIL_MIN_TILES, raw))
}

/**
 * 请求值 → 排布计划。
 *
 * ⭐ 量化到 `THUMBNAIL_QUANTIZE_SEC` 网格（from 向下、to 向上）是**缓存稳定性**的关键：
 * 逐帧微调入出点（1/25s 步进）必须落回同一个 key，否则每次微调都重新跑 ffmpeg。
 *
 * `sourceDurationSec` 只在服务端拿到探针结果后传入（用于把越界区间夹回源时长）；
 * 未传时按请求值量化，保证「命中缓存路径不需要 ffprobe」。
 */
export function planThumbnailStrip(input: {
  sourceInSec: number
  sourceOutSec: number
  count: number
  sourceDurationSec?: number
}): ThumbnailStripPlanResult {
  const { sourceInSec, sourceOutSec } = input
  if (
    !Number.isFinite(sourceInSec) ||
    !Number.isFinite(sourceOutSec) ||
    sourceInSec < 0 ||
    sourceOutSec <= sourceInSec
  ) {
    return { ok: false, error: 'invalid_range' }
  }

  let fromSec = Math.floor(sourceInSec / THUMBNAIL_QUANTIZE_SEC) * THUMBNAIL_QUANTIZE_SEC
  let toSec = Math.ceil(sourceOutSec / THUMBNAIL_QUANTIZE_SEC) * THUMBNAIL_QUANTIZE_SEC

  const dur = input.sourceDurationSec
  if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
    const maxSec = Math.ceil(dur / THUMBNAIL_QUANTIZE_SEC) * THUMBNAIL_QUANTIZE_SEC
    if (toSec > maxSec) toSec = maxSec
    if (fromSec > toSec - THUMBNAIL_QUANTIZE_SEC) {
      fromSec = Math.max(0, toSec - THUMBNAIL_QUANTIZE_SEC)
    }
  }

  if (!(toSec > fromSec)) return { ok: false, error: 'invalid_range' }

  const rawCount = Number.isFinite(input.count) ? Math.round(input.count) : THUMBNAIL_MIN_TILES
  const count = Math.min(THUMBNAIL_MAX_TILES, Math.max(THUMBNAIL_MIN_TILES, rawCount))

  return { ok: true, plan: { fromSec, toSec, count, tileWidthPx: THUMBNAIL_TILE_WIDTH_PX } }
}

/** 雪碧图应满足的像素宽（产物硬校验用：宽度必须恰好等于它）。 */
export function expectedSpriteWidthPx(plan: Pick<ThumbnailStripPlan, 'count' | 'tileWidthPx'>): number {
  return plan.count * plan.tileWidthPx
}
