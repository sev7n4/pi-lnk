/**
 * 热度发现服务（`web_trending`，规格 §7）。
 *
 * 口径纪律（不编造热度）：
 * - 无 query ⇒ 平台当前榜单（今日实测可用：B 站 `popular`，带浏览器 UA + Referer；
 *   `ranking/v2` 实测 -352 风控、微博 403、抖音需登录、番茄榜单未过实測 ⇒ 全部进 `degraded` 明示，不冒充有数据）；
 * - 有 query ⇒ Tavily 主题检索（接线供应方原生 `time_range`，有 `published_date` 才写时间）；
 * - 排序一律走 shared 纯函数 `rankByPopularity`（窗口过滤 + 平台原值/原序 + 显式 rankReason）。
 */
import { rankByPopularity, type RankedTrendingItem, type TrendingCandidate, type TrendingMetric, type TrendingWindow } from '@lnkpi/shared'
import { fetchJson, BROWSER_UA } from '../web-content-io'
import { fetchMediaWithEgressFallback } from '../../../provider/outbound-fetch'
import { WebContentError } from '../web-content.types'

export type WebTrendingPlatform = 'all' | 'bilibili' | 'douyin' | 'fanqie' | 'weibo'

export interface TavilySearchResult {
  title?: string
  url?: string
  content?: string
  published_date?: string
}

export interface WebTrendingInput {
  query?: string
  window?: TrendingWindow
  platform?: WebTrendingPlatform
  limit?: number
  /**
   * 方案 B：runtime 持有 Tavily 凭据并负责外部检索，把结果随请求带入；
   * 提供该字段时 api 侧只做确定性聚合排序，不读 api 的 TAVILY_API_KEY。
   * 缺省（本地开发/单测）保留自检索路径。
   */
  searchResults?: TavilySearchResult[]
  /** runtime 检索失败文案（进 degraded，照实说明，不编造榜单）。 */
  searchError?: string
}

export interface WebTrendingResult {
  window: TrendingWindow
  items: RankedTrendingItem[]
  sourcesUsed: string[]
  degraded: string[]
  /** 请求失败时的结构化错误（与 fetch_web_content 同风格；无错误不出现）。 */
  errorCode?: string
  message?: string
}

export interface WebTrendingServiceDeps {
  fetchImpl?: typeof fetch
  now?: () => number
  /** 测试注入；缺省读 `process.env.TAVILY_API_KEY`。 */
  tavilyApiKey?: string
  tavilyEndpoint?: string
}

interface BiliPopularEnvelope {
  code?: number
  message?: string
  data?: {
    list?: Array<{
      bvid?: string
      title?: string
      pubdate?: number
      stat?: Record<string, number | undefined>
    }>
  }
}

interface TavilyResult {
  title?: string
  url?: string
  content?: string
  published_date?: string
}

const BILI_POPULAR_URL = 'https://api.bilibili.com/x/web-interface/popular'
const TAVILY_DEFAULT_ENDPOINT = 'https://api.tavily.com/search'
const BILI_HEADERS = { 'user-agent': BROWSER_UA, referer: 'https://www.bilibili.com/' }

function finiteNonNegative(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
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
    const item = raw as { bvid?: string; title?: string; pubdate?: number; stat?: Record<string, number | undefined> }
    if (!item || typeof item.bvid !== 'string' || !item.bvid) return
    const pubdate = finiteNonNegative(item.pubdate)
    out.push({
      title: (item.title ?? '').trim() || item.bvid,
      url: `https://www.bilibili.com/video/${item.bvid}`,
      platform: 'bilibili',
      ...(pubdate !== undefined && pubdate > 0 ? { publishedAt: new Date(pubdate * 1000).toISOString() } : {}),
      metrics: biliMetrics(item.stat),
      order: idx + 1,
    })
  })
  return out
}

export class WebTrendingService {
  private readonly fetchImpl?: typeof fetch
  private readonly now: () => number
  private readonly tavilyApiKey: string
  private readonly tavilyEndpoint: string

  constructor(deps: WebTrendingServiceDeps = {}) {
    this.fetchImpl = deps.fetchImpl
    this.now = deps.now ?? (() => Date.now())
    this.tavilyApiKey =
      deps.tavilyApiKey ?? (process.env.TAVILY_API_KEY && process.env.TAVILY_API_KEY !== 'REPLACE_ME' ? process.env.TAVILY_API_KEY : '')
    this.tavilyEndpoint = deps.tavilyEndpoint ?? TAVILY_DEFAULT_ENDPOINT
  }

  async trending(input: WebTrendingInput): Promise<WebTrendingResult> {
    const window: TrendingWindow = input.window === 'today' ? 'today' : 'week'
    const platform: WebTrendingPlatform = input.platform ?? 'all'
    const limit = Math.min(Math.max(Math.floor(input.limit ?? 10) || 10, 1), 20)
    const query = (input.query ?? '').trim()
    const degraded: string[] = []
    const sourcesUsed: string[] = []
    const candidates: TrendingCandidate[] = []
    const fetchOpt = this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}

    if (platform === 'all' || platform === 'bilibili') {
      if (query) {
        const tavily =
          input.searchResults !== undefined || input.searchError !== undefined
            ? { results: sanitizeTavilyResults(input.searchResults ?? []), error: input.searchError }
            : await this.searchTavily(query, window, limit)
        if (tavily.error) degraded.push(tavily.error)
        else if (tavily.results.length > 0) {
          sourcesUsed.push('tavily.search')
          for (const r of tavily.results) candidates.push(...tavilyToCandidates(r))
          if (tavily.results.some((r) => !r.published_date)) {
            degraded.push('部分检索候选缺少发布时间（publishedAtUnknown，未做时间窗过滤）')
          }
          degraded.push('检索候选未附带平台播放/点赞数（B 站 view 接口 412 风控）⇒ 仅按来源顺序保留，不编造热度')
        } else {
          degraded.push('tavily: 未返回候选')
        }
      } else {
        await this.collectBilibiliPopular(candidates, sourcesUsed, degraded, limit, fetchOpt)
      }
    }

    // 未通过 M0 实测的平台：显式 degraded，不静默冒充有数据
    if (platform === 'all' || platform === 'douyin') {
      degraded.push('douyin: 未通过实测（页面需要新鲜 Cookies，needs_login），首期不提供榜单')
    }
    if (platform === 'all' || platform === 'fanqie') {
      degraded.push('fanqie: 榜单接口未过实测，首期不提供')
    }
    if (platform === 'all' || platform === 'weibo') {
      degraded.push('weibo: 热榜接口 403 风控，首期不提供')
    }

    const items = rankByPopularity(candidates, { window, nowMs: this.now(), limit })
    const result: WebTrendingResult = { window, items, sourcesUsed, degraded }
    if (items.length === 0 && sourcesUsed.length === 0) {
      result.message = '所有平台来源均不可用（见 degraded）；不要凭印象编造榜单。'
    }
    return result
  }

  private async collectBilibiliPopular(
    candidates: TrendingCandidate[],
    sourcesUsed: string[],
    degraded: string[],
    limit: number,
    fetchOpt: { fetchImpl?: typeof fetch },
  ): Promise<void> {
    const ps = Math.min(Math.max(limit * 2, 10), 50)
    try {
      const res = await fetchJson<BiliPopularEnvelope>(`${BILI_POPULAR_URL}?ps=${ps}&pn=1`, {
        headers: BILI_HEADERS,
        timeoutMs: 10_000,
        ...fetchOpt,
      })
      if (res.code !== 0) {
        const code = res.code === -352 || res.code === -412 ? '出口被风控' : `code=${res.code}`
        degraded.push(`bilibili: popular 接口失败（${code}）`)
        return
      }
      const mapped = mapBilibiliPopular(res.data?.list)
      if (mapped.length === 0) {
        degraded.push('bilibili: popular 返回空列表')
        return
      }
      candidates.push(...mapped)
      sourcesUsed.push('bilibili.popular')
      degraded.push('bilibili.ranking/v2: 实测 -352 风控未接入（仅 popular 榜单）')
    } catch (err) {
      if (err instanceof WebContentError) {
        degraded.push(`bilibili: popular 拉取失败（${err.message}）`)
      } else {
        degraded.push(`bilibili: popular 拉取失败（${err instanceof Error ? err.message : String(err)}）`)
      }
    }
  }

  private async searchTavily(
    query: string,
    window: TrendingWindow,
    limit: number,
  ): Promise<{ results: TavilyResult[]; error?: string }> {
    if (!this.tavilyApiKey) return { results: [], error: 'tavily: 未配置 TAVILY_API_KEY（运维处理）' }
    const body: Record<string, unknown> = {
      api_key: this.tavilyApiKey,
      query,
      max_results: Math.min(limit * 2, 20),
      search_depth: 'basic',
      include_raw_content: false,
      topic: 'general',
      // 接线供应方原生时间窗（day / week），不自己按发布时间猜
      time_range: window === 'today' ? 'day' : 'week',
    }
    try {
      const res = await fetchMediaWithEgressFallback(
        this.tavilyEndpoint,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
        { timeoutMs: 10_000, ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}) },
      )
      if (!res.ok) return { results: [], error: `tavily: HTTP ${res.status}` }
      const payload = (await res.json()) as { results?: TavilyResult[] }
      return { results: Array.isArray(payload.results) ? payload.results : [] }
    } catch (err) {
      return { results: [], error: `tavily: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
}


/** 清洗 runtime 传入的检索结果：只保留展示所需四个字符串字段与长度上限，不放大内部 HTTP 载荷。 */
function sanitizeTavilyResults(results: readonly TavilySearchResult[]): TavilyResult[] {
  if (!Array.isArray(results)) return []
  return results.slice(0, 20).filter((r): r is TavilySearchResult => !!r && typeof r === 'object').map((r) => ({
    ...(typeof r.title === 'string' ? { title: r.title.slice(0, 300) } : {}),
    ...(typeof r.url === 'string' ? { url: r.url.slice(0, 2048) } : {}),
    ...(typeof r.content === 'string' ? { content: r.content.slice(0, 1000) } : {}),
    ...(typeof r.published_date === 'string' ? { published_date: r.published_date.slice(0, 64) } : {}),
  }))
}

function tavilyToCandidates(r: TavilyResult): TrendingCandidate[] {
  if (!r || typeof r.url !== 'string' || !/^https?:\/\//i.test(r.url)) return []
  const published = typeof r.published_date === 'string' && r.published_date.trim() ? r.published_date.trim() : undefined
  return [
    {
      title: (r.title ?? '').trim() || r.url,
      url: r.url,
      platform: 'web',
      ...(published ? { publishedAt: published } : {}),
      metrics: [],
    },
  ]
}
