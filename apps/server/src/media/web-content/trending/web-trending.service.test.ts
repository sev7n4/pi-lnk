import { describe, expect, it, vi } from 'vitest'
import { mapBilibiliPopular, WebTrendingService } from './web-trending.service'

const NOW_MS = 1_790_000_000_000
const NOW_SEC = Math.floor(NOW_MS / 1000)

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('mapBilibiliPopular', () => {
  it('字段原值透出：缺 stat / 缺 pubdate 不补 0；非法条目跳过', () => {
    const out = mapBilibiliPopular([
      { bvid: 'BV1a', title: '甲', pubdate: NOW_SEC - 60, stat: { view: 100, like: 5, danmaku: 2 } },
      { bvid: 'BV1b', title: '乙', stat: {} },
      { title: '无 bvid' },
      null,
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      url: 'https://www.bilibili.com/video/BV1a',
      platform: 'bilibili',
      order: 1,
    })
    expect(out[0]!.publishedAt).toBe(new Date((NOW_SEC - 60) * 1000).toISOString())
    expect(out[0]!.metrics.map((m) => m.source)).toEqual([
      'bilibili.stat.view',
      'bilibili.stat.like',
      'bilibili.stat.danmaku',
    ])
    expect(out[1]!.publishedAt).toBeUndefined()
    expect(out[1]!.metrics).toEqual([])
  })

  it('非数组输入返回空数组', () => {
    expect(mapBilibiliPopular(undefined)).toEqual([])
    expect(mapBilibiliPopular({})).toEqual([])
  })
})

describe('WebTrendingService', () => {
  it('无 query → B 站 popular：窗口外剔除、缺时间保留并标记 publishedAtUnknown，degraded 明示未接入平台', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        code: 0,
        data: {
          list: [
            { bvid: 'BV1in', title: '今日热门', pubdate: NOW_SEC - 3600, stat: { view: 1000, like: 50 } },
            { bvid: 'BV1old', title: '上月旧视频', pubdate: NOW_SEC - 10 * 86400, stat: { view: 9999 } },
            { bvid: 'BV1unk', title: '时间未知', stat: { view: 2000 } },
          ],
        },
      }),
    ) as unknown as typeof fetch
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS, tavilyApiKey: '' })
    const res = await svc.trending({ window: 'week' })
    expect(res.window).toBe('week')
    expect(res.sourcesUsed).toEqual(['bilibili.popular'])
    expect(res.degraded.some((d) => d.includes('douyin'))).toBe(true)
    expect(res.degraded.some((d) => d.includes('fanqie'))).toBe(true)
    expect(res.degraded.some((d) => d.includes('weibo'))).toBe(true)
    expect(res.degraded.some((d) => d.includes('ranking/v2'))).toBe(true)
    // 窗口外（10 天前）被剔除
    expect(res.items.map((i) => i.url)).not.toContain('https://www.bilibili.com/video/BV1old')
    const unknown = res.items.find((i) => i.url.includes('BV1unk'))
    expect(unknown).toBeTruthy()
    expect(unknown!.publishedAtUnknown).toBe(true)
    expect(unknown!.rankReason).toContain('发布时间未知')
    for (const item of res.items) expect(item.rankReason.length).toBeGreaterThan(0)
    expect(res.items.every((i) => i.rank === i.rank && i.rank > 0)).toBe(true)
  })

  it('platform=bilibili 只走 popular，不附加其它平台 degraded', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        code: 0,
        data: { list: [{ bvid: 'BV1x', title: 'x', pubdate: NOW_SEC - 60, stat: { view: 1 } }] },
      }),
    ) as unknown as typeof fetch
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS })
    const res = await svc.trending({ platform: 'bilibili', window: 'today' })
    expect(res.degraded.some((d) => d.startsWith('douyin'))).toBe(false)
    expect(res.items).toHaveLength(1)
  })

  it('有 query：走 Tavily（带 time_range 接线），无 published_date 的候选标记 publishedAtUnknown', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        results: [
          { title: '有日期', url: 'https://site.example/a', published_date: new Date(NOW_MS - 3600_000).toISOString() },
          { title: '无日期', url: 'https://site.example/b' },
          { title: '非法 URL', url: 'not-a-url' },
        ],
      }),
    ) as unknown as typeof fetch
    const svc = new WebTrendingService({
      fetchImpl,
      now: () => NOW_MS,
      tavilyApiKey: 'test-key',
      tavilyEndpoint: 'https://api.tavily.test/search',
    })
    const res = await svc.trending({ query: '短剧 爆款', window: 'today', limit: 5 })
    expect(res.sourcesUsed).toEqual(['tavily.search'])
    expect(res.items.map((i) => i.url)).toEqual(['https://site.example/a', 'https://site.example/b'])
    const unknown = res.items.find((i) => i.url.endsWith('/b'))!
    expect(unknown.publishedAtUnknown).toBe(true)
    expect(res.degraded.some((d) => d.includes('缺少发布时间'))).toBe(true)
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    const init = call[1] as RequestInit
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body.time_range).toBe('day')
    expect(body.query).toBe('短剧 爆款')
  })

  it('⭐ 方案 B：runtime 传入 searchResults 时 api 零 TAVILY 凭据也可聚合（且零外呼）', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS, tavilyApiKey: '' })
    const res = await svc.trending({
      query: 'AI 视频',
      window: 'today',
      searchResults: [
        {
          title: '有日期',
          url: 'https://site.example/a',
          published_date: new Date(NOW_MS - 3600_000).toISOString(),
          api_key: 'must-not-leak',
        } as never,
        { title: '无日期', url: 'https://site.example/b' },
      ],
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(res.sourcesUsed).toEqual(['tavily.search'])
    expect(res.items.map((i) => i.url)).toEqual(['https://site.example/a', 'https://site.example/b'])
    expect(res.degraded.some((d) => d.includes('未配置 TAVILY_API_KEY'))).toBe(false)
    expect(res.degraded.some((d) => d.includes('缺少发布时间'))).toBe(true)
    expect(JSON.stringify(res)).not.toContain('must-not-leak')
  })

  it('runtime 检索失败时 searchError 进 degraded，不编造榜单', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS, tavilyApiKey: '' })
    const res = await svc.trending({ query: 'AI 视频', searchError: 'tavily: tavily http 432 usage limit' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(res.items).toEqual([])
    expect(res.sourcesUsed).toEqual([])
    expect(res.degraded).toContain('tavily: tavily http 432 usage limit')
    expect(res.message).toContain('不要凭印象编造榜单')
  })

  it('无 query 且未配 TAVILY 且仅查 douyin：无来源 → message 提示不要编造', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS })
    const res = await svc.trending({ platform: 'douyin' })
    expect(res.items).toEqual([])
    expect(res.sourcesUsed).toEqual([])
    expect(res.message).toContain('不要凭印象编造榜单')
  })
})
