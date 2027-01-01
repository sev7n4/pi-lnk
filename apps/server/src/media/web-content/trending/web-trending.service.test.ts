import { describe, expect, it, vi } from 'vitest'
import { mapBilibiliPopular, WebTrendingService } from './web-trending.service'

const NOW_MS = 1_790_000_000_000
const NOW_SEC = Math.floor(NOW_MS / 1000)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function htmlResponse(body: string) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
}

type Router = (url: string) => Response | undefined

function routerFetch(router: Router) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const res = router(url)
    if (res) return res
    return jsonResponse({ code: -352, ok: 0, status_code: 1 }, 412)
  }) as unknown as typeof fetch & { mock: { calls: unknown[][] } }
}

const FANQIE_PUA_HTML = `<html><script>window.__INITIAL_STATE__ = ${JSON.stringify({
  rank: { book_list: [{ bookId: '1', bookName: '探\ue000郎\ue001\ue002\ue003\ue004', readCount: 999 }] },
})}</script></html>`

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

describe('WebTrendingService · 无 query 多源热榜', () => {
  it('B 站 popular+ranking 去重、抖音/微博话题、番茄 PUA fail-closed、红果 degraded', async () => {
    const fetchImpl = routerFetch((url) => {
      if (url.includes('/x/web-interface/popular')) {
        return jsonResponse({
          code: 0,
          data: {
            list: [
              { bvid: 'BV1in', title: '今日热门', pubdate: NOW_SEC - 3600, stat: { view: 1000, like: 50 } },
              { bvid: 'BV1old', title: '上月旧视频', pubdate: NOW_SEC - 10 * 86400, stat: { view: 9999 } },
              { bvid: 'BV1unk', title: '时间未知', stat: { view: 2000 } },
            ],
          },
        })
      }
      if (url.includes('/x/web-interface/ranking/v2')) {
        return jsonResponse({
          code: 0,
          data: {
            list: [
              { bvid: 'BV1in', title: '今日热门', pubdate: NOW_SEC - 3600, stat: { view: 1000 } },
              { bvid: 'BV1rank', title: '排行新增', pubdate: NOW_SEC - 7200, stat: { view: 500 } },
            ],
          },
        })
      }
      if (url.includes('douyin.com/aweme/v1/web/hot/search/list')) {
        return jsonResponse({
          status_code: 0,
          data: { word_list: [{ word: '抖音热词', hot_value: 8_888_888, position: 1, event_time: NOW_SEC - 600 }] },
        })
      }
      if (url.includes('weibo.com/ajax/side/hotSearch')) {
        return jsonResponse({
          ok: 1,
          data: { realtime: [{ word: '微博热词', num: 7_777_777, realpos: 1 }], hotgovs: [{ word: '置顶政务' }] },
        })
      }
      if (url.includes('fanqienovel.com/rank')) return htmlResponse(FANQIE_PUA_HTML)
      return undefined
    })
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS, tavilyApiKey: '' })
    const res = await svc.trending({ window: 'week' })
    expect(res.window).toBe('week')
    expect(res.sourcesUsed).toEqual(
      expect.arrayContaining(['bilibili.popular', 'bilibili.ranking/v2', 'douyin.hot_list', 'weibo.hot_search']),
    )
    expect(res.sourcesUsed).not.toContain('fanqie.rank')
    expect(res.degraded.some((d) => d.includes('PUA 字体混淆'))).toBe(true)
    expect(res.degraded.some((d) => d.includes('hongguo'))).toBe(true)
    // 窗口外（10 天前）被剔除；popular 与 ranking 按 bvid 去重
    expect(res.items.filter((i) => i.url.includes('BV1in'))).toHaveLength(1)
    expect(res.items.map((i) => i.url)).not.toContain('https://www.bilibili.com/video/BV1old')
    expect(res.items.some((i) => i.url.includes('BV1rank'))).toBe(true)
    const unknown = res.items.find((i) => i.url.includes('BV1unk'))
    expect(unknown!.publishedAtUnknown).toBe(true)
    expect(unknown!.rankReason).toContain('发布时间未知')
    const topic = res.items.find((i) => i.platform === 'douyin')!
    expect(topic.resultKind).toBe('topic')
    expect(topic.url).toBe('https://www.douyin.com/search/' + encodeURIComponent('抖音热词'))
    expect(res.items.find((i) => i.platform === 'weibo')!.resultKind).toBe('topic')
    expect(res.items.find((i) => i.url.includes('BV1in'))!.resultKind).toBe('media')
    for (const item of res.items) expect(item.rankReason.length).toBeGreaterThan(0)
    expect(res.items.every((i) => i.rank > 0)).toBe(true)
  })

  it('platform=bilibili 只走 B 站源，不附加其它平台 degraded', async () => {
    const fetchImpl = routerFetch((url) => {
      if (url.includes('/x/web-interface/popular')) {
        return jsonResponse({
          code: 0,
          data: { list: [{ bvid: 'BV1x', title: 'x', pubdate: NOW_SEC - 60, stat: { view: 1 } }] },
        })
      }
      if (url.includes('/x/web-interface/ranking/v2')) return jsonResponse({ code: -352 })
      return undefined
    })
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS })
    const res = await svc.trending({ platform: 'bilibili', window: 'today' })
    expect(res.degraded.some((d) => d.startsWith('douyin'))).toBe(false)
    expect(res.degraded.some((d) => d.includes('ranking/v2'))).toBe(true)
    expect(res.items).toHaveLength(1)
  })

  it('单源失败互不影响：抖音主接口失败回落 iesdouyin；popular 风控回落 ranking/v2；微博 403 仅 degraded', async () => {
    const fetchImpl = routerFetch((url) => {
      if (url.includes('/x/web-interface/popular')) return jsonResponse({ code: -352 })
      if (url.includes('/x/web-interface/ranking/v2')) {
        return jsonResponse({
          code: 0,
          data: { list: [{ bvid: 'BVfallback', title: '排行兜底', pubdate: NOW_SEC - 60, stat: { view: 12 } }] },
        })
      }
      if (url.includes('douyin.com/aweme/v1/web/hot/search/list')) return jsonResponse({ status_code: 2483 }, 403)
      if (url.includes('iesdouyin.com/web/api/v2/hotsearch/billboard/word')) {
        return jsonResponse({ data: { word_list: [{ word: '备用热词', hot_value: 4321 }] } })
      }
      if (url.includes('weibo.com/ajax/side/hotSearch')) return jsonResponse({ ok: 0 }, 403)
      if (url.includes('fanqienovel.com/rank')) return htmlResponse(FANQIE_PUA_HTML)
      return undefined
    })
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS })
    const res = await svc.trending({ window: 'today' })
    expect(res.sourcesUsed).toEqual(
      expect.arrayContaining(['bilibili.ranking/v2', 'douyin.hot_list.backup']),
    )
    expect(res.sourcesUsed).not.toContain('bilibili.popular')
    expect(res.sourcesUsed).not.toContain('weibo.hot_search')
    expect(res.degraded.some((d) => d.startsWith('weibo:'))).toBe(true)
    expect(res.items.map((i) => i.url)).toContain('https://www.bilibili.com/video/BVfallback')
    expect(res.items.map((i) => i.url)).toContain('https://www.douyin.com/search/' + encodeURIComponent('备用热词'))
  })

  it('全源不可用 ⇒ message 提示不要编造榜单', async () => {
    const fetchImpl = routerFetch(() => undefined)
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS })
    const res = await svc.trending({ platform: 'douyin' })
    expect(res.items).toEqual([])
    expect(res.sourcesUsed).toEqual([])
    expect(res.message).toContain('不要凭印象编造榜单')
  })
})

describe('WebTrendingService · 有 query 站内搜索与 Tavily 同源消费', () => {
  const makeSearchFetch = () =>
    routerFetch((url) => {
      if (url.includes('/x/web-interface/wbi/search/type')) {
        // 模拟 S10 实证：order=click 返回全时段历史高播放存量，today 窗口过滤后零样本
        if (url.includes('order=click')) {
          return jsonResponse({
            code: 0,
            data: {
              result: [{ type: 'video', bvid: 'BVold', title: '2020年老高播放', pubdate: 1_577_836_800, play: 123_583_511 }],
            },
          })
        }
        return jsonResponse({
          code: 0,
          data: {
            result: [
              {
                type: 'video',
                bvid: 'BVold',
                title: '2020年老高播放',
                pubdate: 1_577_836_800,
                play: 123_583_511,
                like: 999_999,
              },
              {
                type: 'video',
                bvid: 'BVfresh',
                title: '<em class="keyword">AI</em> 短剧',
                pubdate: NOW_SEC - 3600,
                play: 5_000,
                like: 100,
                danmaku: 10,
              },
              { type: 'video', bvid: 'BVfresh2', title: '最新高播放', pubdate: NOW_SEC - 7200, play: 9_000 },
              { type: 'bili_user', bvid: 'BVuser', title: '用户卡片' },
            ],
          },
        })
      }
      return undefined
    })

  it('order=pubdate 取第 1 页；today 窗口剔除历史高播放存量，窗口内按 play 原值降序；HTML 高亮剥离', async () => {
    const fetchImpl = makeSearchFetch()
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS, tavilyApiKey: '' })
    const res = await svc.trending({
      query: 'AI 短剧',
      window: 'today',
      searchResults: [
        { title: '网页文章', url: 'https://site.example/a', published_date: new Date(NOW_MS - 3600_000).toISOString() },
      ],
    })
    const call = fetchImpl.mock.calls.find(([u]) => String(u).includes('wbi/search/type'))!
    expect(String(call[0])).toContain('order=pubdate')
    expect(String(call[0])).toContain('search_type=video')
    expect(String(call[0])).toContain('page=1')
    expect(res.sourcesUsed).toEqual(expect.arrayContaining(['bilibili.search', 'tavily.search']))
    const biliItems = res.items.filter((i) => i.platform === 'bilibili')
    expect(biliItems.map((i) => i.url)).toEqual([
      'https://www.bilibili.com/video/BVfresh2',
      'https://www.bilibili.com/video/BVfresh',
    ])
    expect(biliItems[0]!.rankReason).toContain('播放 9000')
    expect(biliItems[1]!.title).toBe('AI 短剧')
    expect(biliItems.every((i) => i.resultKind === 'media')).toBe(true)
    expect(res.degraded).toContain('bilibili.search: 仅取公开搜索第 1 页 20 条，非全站全量')
    expect(res.degraded.some((d) => d.includes('douyin.search: needs_login'))).toBe(true)
    expect(res.degraded.some((d) => d.includes('weibo.search'))).toBe(true)
    expect(res.degraded.some((d) => d.includes('fanqie.search'))).toBe(true)
    expect(res.degraded.some((d) => d.startsWith('tavily:') && d.includes('未附带平台播放'))).toBe(true)
  })

  it('⭐ 方案 B：runtime 传入 searchResults 时 api 零 TAVILY 凭据也可聚合（零 Tavily 外呼、不泄漏 api_key）', async () => {
    const fetchImpl = makeSearchFetch()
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
    expect(fetchImpl.mock.calls.some(([u]) => String(u).includes('api.tavily'))).toBe(false)
    expect(res.sourcesUsed).toEqual(expect.arrayContaining(['tavily.search', 'bilibili.search']))
    expect(res.items.map((i) => i.url)).toContain('https://site.example/a')
    expect(res.items.map((i) => i.url)).toContain('https://site.example/b')
    expect(res.degraded.some((d) => d.includes('未配置 TAVILY_API_KEY'))).toBe(false)
    expect(res.degraded.some((d) => d.includes('缺少发布时间'))).toBe(true)
    expect(JSON.stringify(res)).not.toContain('must-not-leak')
  })

  it('runtime 检索失败时 searchError 进 degraded；站内搜索失败也不编造榜单', async () => {
    const fetchImpl = routerFetch(() => undefined)
    const svc = new WebTrendingService({ fetchImpl, now: () => NOW_MS, tavilyApiKey: '' })
    const res = await svc.trending({ query: 'AI 视频', searchError: 'tavily: tavily http 432 usage limit' })
    expect(fetchImpl.mock.calls.some(([u]) => String(u).includes('api.tavily'))).toBe(false)
    expect(res.items).toEqual([])
    expect(res.sourcesUsed).toEqual([])
    expect(res.degraded).toContain('tavily: tavily http 432 usage limit')
    expect(res.message).toContain('不要凭印象编造榜单')
  })

  it('本地 Tavily 兜底路径（无 searchResults）仍接 time_range', async () => {
    const fetchImpl = routerFetch((url) => {
      if (url.includes('api.tavily.test')) {
        return jsonResponse({
          results: [{ title: '有日期', url: 'https://site.example/a', published_date: new Date(NOW_MS - 3600_000).toISOString() }],
        })
      }
      return undefined
    })
    const svc = new WebTrendingService({
      fetchImpl,
      now: () => NOW_MS,
      tavilyApiKey: 'test-key',
      tavilyEndpoint: 'https://api.tavily.test/search',
    })
    const res = await svc.trending({ query: '短剧 爆款', window: 'today', limit: 5 })
    expect(res.sourcesUsed).toContain('tavily.search')
    expect(res.items.map((i) => i.url)).toContain('https://site.example/a')
    const call = fetchImpl.mock.calls.find(([u]) => String(u).includes('api.tavily.test'))!
    const body = JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>
    expect(body.time_range).toBe('day')
    expect(body.query).toBe('短剧 爆款')
  })
})
