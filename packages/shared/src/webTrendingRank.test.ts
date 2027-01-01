import { describe, expect, it } from 'vitest'
import { rankByPopularity, type TrendingCandidate } from './webTrendingRank'

const NOW = Date.parse('2027-01-01T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000

function candidate(over: Partial<TrendingCandidate> & { url: string }): TrendingCandidate {
  return {
    title: over.title ?? over.url,
    platform: over.platform ?? 'bilibili',
    ...over,
  }
}

describe('rankByPopularity', () => {
  it('窗口内保留、窗口外剔除、窗口内按平台原序', () => {
    const items = [
      candidate({ url: 'https://b/2', publishedAt: new Date(NOW - 2 * DAY).toISOString(), order: 2 }),
      candidate({ url: 'https://b/1', publishedAt: new Date(NOW - 1 * DAY).toISOString(), order: 1 }),
      candidate({ url: 'https://b/old', publishedAt: new Date(NOW - 30 * DAY).toISOString(), order: 3 }),
    ]
    const out = rankByPopularity(items, { window: 'week', nowMs: NOW })
    expect(out.map((i) => i.url)).toEqual(['https://b/1', 'https://b/2'])
    expect(out.map((i) => i.rank)).toEqual([1, 2])
    expect(out[0].rankReason).toContain('平台榜单原序 #1')
  })

  it('today 窗口只留 24h 内', () => {
    const items = [
      candidate({ url: 'https://b/today', publishedAt: new Date(NOW - 3600_000).toISOString(), order: 1 }),
      candidate({ url: 'https://b/y2d', publishedAt: new Date(NOW - 2 * DAY).toISOString(), order: 0 }),
    ]
    const out = rankByPopularity(items, { window: 'today', nowMs: NOW })
    expect(out.map((i) => i.url)).toEqual(['https://b/today'])
  })

  it('缺失发布时间：保留、标记 publishedAtUnknown、排在带日期项之后', () => {
    const items = [
      candidate({ url: 'https://b/unknown', order: 1 }),
      candidate({ url: 'https://b/dated', publishedAt: new Date(NOW - DAY).toISOString(), order: 5 }),
    ]
    const out = rankByPopularity(items, { window: 'week', nowMs: NOW })
    expect(out.map((i) => i.url)).toEqual(['https://b/dated', 'https://b/unknown'])
    expect(out[1].publishedAtUnknown).toBe(true)
    expect(out[1].rankReason).toContain('发布时间未知')
  })

  it('全缺日期：全保留且都标 unknown', () => {
    const out = rankByPopularity(
      [candidate({ url: 'https://b/1' }), candidate({ url: 'https://b/2' })],
      { window: 'today', nowMs: NOW },
    )
    expect(out).toHaveLength(2)
    expect(out.every((i) => i.publishedAtUnknown)).toBe(true)
  })

  it('缺 metrics 不补 0；有指标者排在无指标者之前，指标按原值降序', () => {
    const items = [
      candidate({ url: 'https://b/none', publishedAt: new Date(NOW - DAY).toISOString() }),
      candidate({
        url: 'https://b/lo',
        publishedAt: new Date(NOW - DAY).toISOString(),
        metrics: [{ source: 'bilibili.stat.view', label: '播放', value: 10 }],
      }),
      candidate({
        url: 'https://b/hi',
        publishedAt: new Date(NOW - DAY).toISOString(),
        metrics: [{ source: 'bilibili.stat.view', label: '播放', value: 99 }],
      }),
    ]
    const out = rankByPopularity(items, { window: 'week', nowMs: NOW })
    expect(out.map((i) => i.url)).toEqual(['https://b/hi', 'https://b/lo', 'https://b/none'])
    expect(out[2].metrics).toEqual([])
    expect(JSON.stringify(out[2].metrics)).not.toContain('"value":0')
    expect(out[0].rankReason).toContain('播放 99')
  })

  it('同分按 url 字典序稳定；同输入幂等、不 mutate 入参', () => {
    const items = [
      candidate({
        url: 'https://b/z',
        publishedAt: new Date(NOW - DAY).toISOString(),
        metrics: [{ source: 's', label: '播放', value: 5 }],
      }),
      candidate({
        url: 'https://b/a',
        publishedAt: new Date(NOW - DAY).toISOString(),
        metrics: [{ source: 's', label: '播放', value: 5 }],
      }),
    ]
    const snapshot = JSON.stringify(items)
    const first = rankByPopularity(items, { window: 'week', nowMs: NOW })
    const second = rankByPopularity(items, { window: 'week', nowMs: NOW })
    expect(first.map((i) => i.url)).toEqual(['https://b/a', 'https://b/z'])
    expect(second).toEqual(first)
    expect(JSON.stringify(items)).toBe(snapshot)
  })

  it('空列表 ⇒ 空；limit 截断后 rank 连续从 1 开始', () => {
    expect(rankByPopularity([], { window: 'week', nowMs: NOW })).toEqual([])
    const items = [1, 2, 3].map((n) =>
      candidate({
        url: `https://b/${n}`,
        publishedAt: new Date(NOW - DAY).toISOString(),
        metrics: [{ source: 's', label: '播放', value: 100 - n }],
      }),
    )
    const out = rankByPopularity(items, { window: 'week', nowMs: NOW, limit: 2 })
    expect(out.map((i) => i.rank)).toEqual([1, 2])
  })

  it('每条 rankReason 非空', () => {
    const out = rankByPopularity(
      [
        candidate({ url: 'https://b/1', publishedAt: new Date(NOW - DAY).toISOString(), order: 1 }),
        candidate({ url: 'https://b/2' }),
      ],
      { window: 'week', nowMs: NOW },
    )
    expect(out.every((i) => i.rankReason.trim().length > 0)).toBe(true)
  })

  it('resultKind 透传：topic/media 与缺省保持兼容，不改变排序', () => {
    const out = rankByPopularity(
      [
        candidate({ url: 'https://d/topic', resultKind: 'topic', order: 1 }),
        candidate({ url: 'https://b/media', resultKind: 'media', order: 2 }),
        candidate({ url: 'https://w/legacy', order: 3 }),
      ],
      { window: 'week', nowMs: NOW },
    )
    expect(out.map((i) => i.resultKind)).toEqual(['topic', 'media', undefined])
    expect(out.map((i) => i.url)).toEqual(['https://d/topic', 'https://b/media', 'https://w/legacy'])
  })
})
