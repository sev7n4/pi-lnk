/**
 * 热榜与站内搜索的纯映射函数（规格 2027-01-01-trending-sources-and-in-site-search-design.md §4.1 / §5.1）。
 *
 * 纪律：只透出平台原值（metrics）与榜单原序（order），缺字段不补 0、不估算、不编造；
 * 全部映射零 IO，风控/网络不确定性留在 WebTrendingService 的采集层。
 * `resultKind:'topic'` 是话题词搜索入口，不是可被 fetch_web_content 下载的媒体 URL；
 * `resultKind:'media'` 才是具体媒体 URL。
 */
import type { TrendingCandidate, TrendingMetric } from '@lnkpi/shared'
import { FANQIE_PUA_THRESHOLD, puaRatio } from '../adapters/fanqie.adapter'

function finiteNonNegative(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
}

function isoFromEpochSeconds(v: unknown): string | undefined {
  const sec = finiteNonNegative(v)
  return sec && sec > 0 ? new Date(sec * 1000).toISOString() : undefined
}

function biliMetrics(stat: Record<string, number | undefined> | undefined): TrendingMetric[] {
  if (!stat) return []
  const out: TrendingMetric[] = []
  const view = finiteNonNegative(stat.view)
  if (view !== undefined) out.push({ source: 'bilibili.stat.view', label: '播放', value: view })
  const like = finiteNonNegative(stat.like)
  if (like !== undefined) out.push({ source: 'bilibili.stat.like', label: '点赞', value: like })
  const danmaku = finiteNonNegative(stat.danmaku)
  if (danmaku !== undefined) out.push({ source: 'bilibili.stat.danmaku', label: '弹幕', value: danmaku })
  return out
}

/** 纯函数：B 站 popular list → 候选（字段原值透出，缺字段不补 0）。 */
export function mapBilibiliPopular(list: unknown): TrendingCandidate[] {
  if (!Array.isArray(list)) return []
  const out: TrendingCandidate[] = []
  list.forEach((raw, idx) => {
    const item = asObject(raw)
    if (!item || typeof item.bvid !== 'string' || !item.bvid) return
    const pubdate = finiteNonNegative(item.pubdate)
    out.push({
      title: (typeof item.title === 'string' ? item.title : '').trim() || item.bvid,
      url: `https://www.bilibili.com/video/${item.bvid}`,
      platform: 'bilibili',
      ...(pubdate !== undefined && pubdate > 0 ? { publishedAt: new Date(pubdate * 1000).toISOString() } : {}),
      metrics: biliMetrics(item.stat as Record<string, number | undefined> | undefined),
      order: idx + 1,
      resultKind: 'media',
    })
  })
  return out
}

/** 抖音热榜（S3 主接口 / S4 iesdouyin 备用接口同口径）→ 话题候选。 */
export function mapDouyinHotList(payload: unknown): TrendingCandidate[] {
  const data = asObject(asObject(payload)?.data)
  const list = data?.word_list
  if (!Array.isArray(list)) return []
  const out: TrendingCandidate[] = []
  list.forEach((raw, idx) => {
    const item = asObject(raw)
    const word = typeof item?.word === 'string' ? item.word.trim() : ''
    const hotValue = finiteNonNegative(item?.hot_value)
    if (!word || hotValue === undefined) return
    const position = finiteNonNegative(item?.position)
    const publishedAt = isoFromEpochSeconds(item?.event_time ?? item?.active_time)
    out.push({
      title: word,
      url: `https://www.douyin.com/search/${encodeURIComponent(word)}`,
      platform: 'douyin',
      resultKind: 'topic',
      metrics: [{ source: 'douyin.hot_list.hot_value', label: '热度值', value: hotValue }],
      order: position && position > 0 ? Math.floor(position) : idx + 1,
      ...(publishedAt ? { publishedAt } : {}),
    })
  })
  return out
}

/** 微博热榜（S5 ajax/side/hotSearch，ok 必须为 1）→ 话题候选；hotgovs 置顶政务不入候选。 */
export function mapWeiboHotSearch(payload: unknown): TrendingCandidate[] {
  const root = asObject(payload)
  if (root?.ok !== 1) return []
  const list = asObject(root.data)?.realtime
  if (!Array.isArray(list)) return []
  const out: TrendingCandidate[] = []
  list.forEach((raw, idx) => {
    const item = asObject(raw)
    const word = typeof item?.word === 'string' ? item.word.trim() : ''
    const num = finiteNonNegative(item?.num)
    if (!word || num === undefined) return
    const query = typeof item?.word_scheme === 'string' && item.word_scheme.trim() ? item.word_scheme.trim() : word
    const realpos = finiteNonNegative(item?.realpos) ?? finiteNonNegative(item?.rank)
    out.push({
      title: word,
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(query)}`,
      platform: 'weibo',
      resultKind: 'topic',
      metrics: [{ source: 'weibo.hot_search.num', label: '热度值', value: num }],
      order: realpos && realpos > 0 ? Math.floor(realpos) : idx + 1,
    })
  })
  return out
}

/** B 站 ranking/v2：与 popular 同口径，额外标 resultKind:'media'。 */
export function mapBilibiliRanking(payload: unknown): TrendingCandidate[] {
  const root = asObject(payload)
  if (root?.code !== 0) return []
  const list = asObject(root.data)?.list
  return mapBilibiliPopular(list).map((item) => ({ ...item, resultKind: 'media' as const }))
}

/** 剥 HTML 高亮标签并解码常见实体；禁止把 `<em class="keyword">` 原样交给模型。 */
export function stripHtmlHighlight(raw: string): string {
  const withoutTags = raw.replace(/<[^>]*>/g, '')
  return withoutTags
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** B 站站内搜索（wbi/search/type）→ 具体媒体候选；不设 order，让 rankByPopularity 按 play 原值排序。 */
export function mapBilibiliSearch(payload: unknown): TrendingCandidate[] {
  const root = asObject(payload)
  if (root?.code !== 0) return []
  const list = asObject(root.data)?.result
  if (!Array.isArray(list)) return []
  const out: TrendingCandidate[] = []
  for (const raw of list) {
    const item = asObject(raw)
    if (item?.type !== 'video') continue
    const bvid = typeof item.bvid === 'string' ? item.bvid.trim() : ''
    if (!bvid) continue
    const title = stripHtmlHighlight(typeof item.title === 'string' ? item.title : '')
    const metrics: TrendingMetric[] = []
    for (const [field, source, label] of [
      ['play', 'bilibili.search.play', '播放'],
      ['like', 'bilibili.search.like', '点赞'],
      ['danmaku', 'bilibili.search.danmaku', '弹幕'],
      ['favorites', 'bilibili.search.favorites', '收藏'],
    ] as const) {
      const value = finiteNonNegative(item[field])
      if (value !== undefined) metrics.push({ source, label, value })
    }
    out.push({
      title: title || bvid,
      url: `https://www.bilibili.com/video/${bvid}`,
      platform: 'bilibili',
      resultKind: 'media',
      ...(isoFromEpochSeconds(item.pubdate) ? { publishedAt: isoFromEpochSeconds(item.pubdate) } : {}),
      metrics,
    })
  }
  return out
}

/** 番茄榜单状态对象：任一书名字段 PUA 字体混淆即整榜 fail-closed 返回空（不输出不可读榜单）。 */
export function mapFanqieRank(state: unknown): TrendingCandidate[] {
  const list = asObject(asObject(state)?.rank)?.book_list
  if (!Array.isArray(list)) return []
  const rows = list.map(asObject).filter((r): r is Record<string, unknown> => !!r)
  if (rows.some((r) => puaRatio(typeof r.bookName === 'string' ? r.bookName : '') > FANQIE_PUA_THRESHOLD)) {
    return []
  }
  const out: TrendingCandidate[] = []
  rows.forEach((item, idx) => {
    const bookName = typeof item.bookName === 'string' ? item.bookName.trim() : ''
    const bookId = typeof item.bookId === 'string' ? item.bookId.trim() : ''
    if (!bookName || !bookId) return
    const metrics: TrendingMetric[] = []
    const readCount = finiteNonNegative(item.readCount)
    if (readCount !== undefined) metrics.push({ source: 'fanqie.rank.readCount', label: '在读', value: readCount })
    const wordNumber = finiteNonNegative(item.wordNumber)
    if (wordNumber !== undefined) metrics.push({ source: 'fanqie.rank.wordNumber', label: '字数', value: wordNumber })
    out.push({
      title: bookName,
      url: `https://fanqienovel.com/page/${bookId}`,
      platform: 'fanqie',
      resultKind: 'media',
      order: idx + 1,
      metrics,
    })
  })
  return out
}
