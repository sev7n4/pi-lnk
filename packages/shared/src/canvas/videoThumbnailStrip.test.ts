import { describe, expect, it } from 'vitest'
import {
  expectedSpriteWidthPx,
  planThumbnailStrip,
  THUMBNAIL_MAX_TILES,
  THUMBNAIL_MIN_TILES,
  THUMBNAIL_TILE_WIDTH_PX,
  thumbnailTileCountForWidth,
} from './videoThumbnailStrip'

describe('planThumbnailStrip（量化 + 夹取，spec §6.1 / AC6 / AC7）', () => {
  it('AC6：1s 网格量化 —— 逐帧微调的入出点落回同一计划', () => {
    const base = planThumbnailStrip({ sourceInSec: 3, sourceOutSec: 12, count: 6 })
    const microIn = planThumbnailStrip({ sourceInSec: 3.04, sourceOutSec: 12, count: 6 })
    const microOut = planThumbnailStrip({ sourceInSec: 3, sourceOutSec: 11.99, count: 6 })
    expect(base.ok).toBe(true)
    expect(microIn).toEqual(base)
    expect(microOut).toEqual(base)
    if (base.ok) {
      expect(base.plan.fromSec).toBe(3)
      expect(base.plan.toSec).toBe(12)
    }
  })

  it('from 向下、to 向上取整（覆盖被裁掉的临界帧）', () => {
    const r = planThumbnailStrip({ sourceInSec: 3.2, sourceOutSec: 3.8, count: 4 })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.plan.fromSec).toBe(3)
      expect(r.plan.toSec).toBe(4)
    }
  })

  it('AC7：count 夹到 1..12（0 / 负 / 99 / NaN 都被夹住，不报错）', () => {
    const low = planThumbnailStrip({ sourceInSec: 0, sourceOutSec: 5, count: 0 })
    const zero = planThumbnailStrip({ sourceInSec: 0, sourceOutSec: 5, count: -3 })
    const high = planThumbnailStrip({ sourceInSec: 0, sourceOutSec: 5, count: 99 })
    const nan = planThumbnailStrip({ sourceInSec: 0, sourceOutSec: 5, count: Number.NaN })
    for (const r of [low, zero, nan]) {
      expect(r.ok && r.plan.count).toBe(THUMBNAIL_MIN_TILES)
    }
    expect(high.ok && high.plan.count).toBe(THUMBNAIL_MAX_TILES)
  })

  it('非法区间：out <= in / 负数 / NaN ⇒ invalid_range', () => {
    for (const input of [
      { sourceInSec: 5, sourceOutSec: 5, count: 3 },
      { sourceInSec: 5, sourceOutSec: 4, count: 3 },
      { sourceInSec: -1, sourceOutSec: 4, count: 3 },
      { sourceInSec: Number.NaN, sourceOutSec: 4, count: 3 },
      { sourceInSec: 0, sourceOutSec: Number.POSITIVE_INFINITY, count: 3 },
    ]) {
      expect(planThumbnailStrip(input)).toEqual({ ok: false, error: 'invalid_range' })
    }
  })

  it('sourceDurationSec 给了就把越界区间夹回源时长（且仍满足 to > from）', () => {
    const r = planThumbnailStrip({ sourceInSec: 0, sourceOutSec: 30, count: 8, sourceDurationSec: 5.2 })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.plan.toSec).toBe(6) // ceil(5.2)
      expect(r.plan.fromSec).toBe(0)
    }
    const tail = planThumbnailStrip({ sourceInSec: 9, sourceOutSec: 30, count: 4, sourceDurationSec: 5.2 })
    expect(tail.ok).toBe(true)
    if (tail.ok) {
      expect(tail.plan.toSec).toBe(6)
      expect(tail.plan.fromSec).toBe(5) // 至少保 1s 区间
    }
  })

  it('tileWidthPx 恒等于 THUMBNAIL_TILE_WIDTH_PX（前端布局与产物校验同一常量）', () => {
    const r = planThumbnailStrip({ sourceInSec: 0, sourceOutSec: 5, count: 3 })
    expect(r.ok && r.plan.tileWidthPx).toBe(THUMBNAIL_TILE_WIDTH_PX)
  })
})

describe('thumbnailTileCountForWidth（联数按像素宽推算）', () => {
  it('每联约 96px，向上取整，夹到 1..12', () => {
    expect(thumbnailTileCountForWidth(0)).toBe(1)
    expect(thumbnailTileCountForWidth(-10)).toBe(1)
    expect(thumbnailTileCountForWidth(96)).toBe(1)
    expect(thumbnailTileCountForWidth(97)).toBe(2)
    expect(thumbnailTileCountForWidth(960)).toBe(10)
    expect(thumbnailTileCountForWidth(10_000)).toBe(THUMBNAIL_MAX_TILES)
    expect(thumbnailTileCountForWidth(Number.NaN)).toBe(1)
  })
})

describe('expectedSpriteWidthPx（产物硬校验期望宽）', () => {
  it('count × tileWidthPx', () => {
    expect(expectedSpriteWidthPx({ count: 6, tileWidthPx: 160 })).toBe(960)
  })
})
