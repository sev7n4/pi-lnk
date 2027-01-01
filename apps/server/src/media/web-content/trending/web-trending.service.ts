/**
 * 热度发现服务（`web_trending`，主规格 §7；热榜源与站内搜索规格 §4 / §5）。
 *
 * 口径纪律（不编造热度）：
 * - 无 query ⇒ 多源平台榜单（B 站 popular + ranking/v2 按 bvid 去重、抖音热榜主备互退、
 *   微博热榜、番茄榜 PUA fail-closed、红果无结构 degraded）；单源失败只写 degraded，不中断其余源；
 * - 有 query ⇒ B 站公开站内搜索（order=pubdate 取第 1 页）+ runtime 传入的 Tavily 时间窗候选；
 * - 排序一律走 shared 纯函数 `rankByPopularity`（窗口过滤 + 平台原值/原序 + 显式 rankReason），
 *   服务内零自写 sort；话题词（resultKind:'topic'）与具体媒体（'media'）严格区分。
 *
 * ⚠️ 风控随出口 IP 与时间波动：不把单次 200 写成永久承诺，所有源保留 degraded 兜底。
 */
import { rankByPopularity, type RankedTrendingItem, type TrendingCandidate, type TrendingWindow } from '@lnkpi/shared'
import { fetchJson, fetchText, BROWSER_UA } from '../web-content-io'
import { fetchMediaWithEgressFallback } from '../../../provider/outbound-fetch'
import { extractAssignedJson } from '../adapters/fanqie.adapter'
import { WebContentError } from '../web-content.types'
import {
  mapBilibiliPopular,
  mapBilibiliRanking,
  mapBilibiliSearch,
  mapDouyinHotList,
  mapFanqieRank,
  mapWeiboHotSearch,
} from './web-trending-sources'

export { mapBilibiliPopular } from './web-trending-sources'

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

interface BiliEnvelope {
  code?: number
  message?: string
  data?: {
    list?: unknown[]
    result?: unknown[]
  }
}

interface TavilyResult {
  title?: string
  url?: string
  content?: string
  published_date?: string
}

interface FetchOutcome<T> {
  payload?: T
  reason?: string
}

interface CollectContext {
  candidates: TrendingCandidate[]
  sourcesUsed: string[]
  degraded: string[]
  seen: Set<string>
  limit: number
  fetchOpt: { fetchImpl?: typeof fetch }
}

const BILI_POPULAR_URL = 'https://api.bilibili.com/x/web-interface/popular'
const BILI_RANKING_URL = 'https://api.bilibili.com/x/web-interface/ranking/v2'
const BILI_SEARCH_URL = 'https://api.bilibili.com/x/web-interface/wbi/search/type'
const DOUYIN_HOT_URL = 'https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383'
const DOUYIN_HOT_BACKUP_URL = 'https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/'
const WEIBO_HOT_URL = 'https://weibo.com/ajax/side/hotSearch'
const FANQIE_RANK_URL = 'https://fanqienovel.com/rank'
const TAVILY_DEFAULT_ENDPOINT = 'https://api.tavily.com/search'
const BILI_HEADERS = { 'user-agent': BROWSER_UA, referer: 'https://www.bilibili.com/' }
const DOUYIN_HEADERS = { 'user-agent': BROWSER_UA, referer: 'https://www.douyin.com/' }
const WEIBO_HEADERS = { 'user-agent': BROWSER_UA, referer: 'https://weibo.com/' }

function errReason(err: unknown): string {
  return err instanceof WebContentError || err instanceof Error ? err.message : String(err)
}

async function fetchJsonOutcome<T>(url: string, headers: Record<string, string>, fetchOpt: { fetchImpl?: typeof fetch }): Promise<FetchOutcome<T>> {
  try {
    return { payload: await fetchJson<T>(url, { headers, timeoutMs: 10_000, ...fetchOpt }) }
  } catch (err) {
    return { reason: errReason(err) }
  }
}

/** 按 URL 去重追加；返回新增条数（0 表示全部重复或为空）。 */
function appendUnique(ctx: CollectContext, incoming: TrendingCandidate[]): number {
  let added = 0
  for (const candidate of incoming) {
    if (!candidate.url || ctx.seen.has(candidate.url)) continue
    ctx.seen.add(candidate.url)
    ctx.candidates.push(candidate)
    added++
  }
  return added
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
    const ctx: CollectContext = {
      candidates,
      sourcesUsed,
      degraded,
      seen: new Set<string>(),
      limit,
      fetchOpt: this.fetchImpl ? { fetchImpl: this.fetchImpl } : {},
    }

    if (query) {
      // 有 query：B 站站内搜索在前（有真实播放原值），Tavily 候选在后；固定顺序合并保证可确定性。
      const tasks: Array<Promise<void>> = []
      let bili: TrendingCandidate[] = []
      let tavily: TrendingCandidate[] = []
      if (platform === 'all' || platform === 'bilibili') {
        tasks.push(
          this.collectBilibiliSearch(query, ctx).then((out) => {
            bili = out.candidates
            sourcesUsed.push(...out.sources)
            degraded.push(...out.degraded)
          }),
        )
      }
      tasks.push(
        this.loadTavily(query, window, input, limit).then((out) => {
          tavily = out.candidates
          sourcesUsed.push(...out.sources)
          degraded.push(...out.degraded)
        }),
      )
      await Promise.all(tasks)
      appendUnique(ctx, bili)
      appendUnique(ctx, tavily)
      this.pushQueryUnavailableDegraded(platform, degraded)
    } else {
      // 无 query：各热榜源独立 fail-soft，全部并发，单源失败不影响其它源。
      const tasks: Array<() => Promise<void>> = []
      if (platform === 'all' || platform === 'bilibili') tasks.push(() => this.collectBilibiliHot(ctx))
      if (platform === 'all' || platform === 'douyin') tasks.push(() => this.collectDouyinHot(ctx))
      if (platform === 'all' || platform === 'weibo') tasks.push(() => this.collectWeiboHot(ctx))
      if (platform === 'all' || platform === 'fanqie') tasks.push(() => this.collectFanqieRank(ctx))
      await Promise.all(tasks.map((run) => run()))
      if (platform === 'all') {
        degraded.push('hongguo: 首页无公开榜单结构化数据，首期不提供')
      }
    }

    const items = rankByPopularity(candidates, { window, nowMs: this.now(), limit })
    const result: WebTrendingResult = { window, items, sourcesUsed, degraded }
    if (items.length === 0 && sourcesUsed.length === 0) {
      result.message = '所有平台来源均不可用（见 degraded）；不要凭印象编造榜单。'
    }
    return result
  }

  private async collectBilibiliHot(ctx: CollectContext): Promise<void> {
    const ps = Math.min(Math.max(ctx.limit * 2, 10), 50)
    const [popular, ranking] = await Promise.all([
      fetchJsonOutcome<BiliEnvelope>(`${BILI_POPULAR_URL}?ps=${ps}&pn=1`, BILI_HEADERS, ctx.fetchOpt),
      fetchJsonOutcome<BiliEnvelope>(`${BILI_RANKING_URL}?rid=0&type=all`, BILI_HEADERS, ctx.fetchOpt),
    ])
    const popularOk = popular.payload?.code === 0
    const rankingOk = ranking.payload?.code === 0
    if (!popularOk) {
      const detail = popular.reason ?? `code=${popular.payload?.code}`
      ctx.degraded.push(`bilibili: popular 拉取失败（${detail}）`)
    }
    if (!rankingOk) {
      const detail = ranking.reason ?? `code=${ranking.payload?.code}`
      ctx.degraded.push(`bilibili.ranking/v2: 拉取失败（${detail}）`)
    }
    const popularAdded = popularOk ? appendUnique(ctx, mapBilibiliPopular(popular.payload?.data?.list)) : 0
    if (popularAdded > 0) ctx.sourcesUsed.push('bilibili.popular')
    const rankingAdded = rankingOk ? appendUnique(ctx, mapBilibiliRanking(ranking.payload)) : 0
    if (rankingAdded > 0) ctx.sourcesUsed.push('bilibili.ranking/v2')
    if (popularAdded === 0 && rankingAdded === 0 && popularOk && rankingOk) {
      ctx.degraded.push('bilibili: popular 与 ranking/v2 均返回空列表')
    }
  }

  private async collectDouyinHot(ctx: CollectContext): Promise<void> {
    const primary = await fetchJsonOutcome<unknown>(DOUYIN_HOT_URL, DOUYIN_HEADERS, ctx.fetchOpt)
    const mappedPrimary = mapDouyinHotList(primary.payload)
    if (mappedPrimary.length > 0) {
      if (appendUnique(ctx, mappedPrimary) > 0) ctx.sourcesUsed.push('douyin.hot_list')
      return
    }
    const backup = await fetchJsonOutcome<unknown>(DOUYIN_HOT_BACKUP_URL, { 'user-agent': BROWSER_UA }, ctx.fetchOpt)
    const mappedBackup = mapDouyinHotList(backup.payload)
    if (appendUnique(ctx, mappedBackup) > 0) {
      ctx.sourcesUsed.push('douyin.hot_list.backup')
      return
    }
    ctx.degraded.push(
      `douyin: 热榜主备均不可用（主：${primary.reason ?? '空列表或失败'}；备：${backup.reason ?? '空列表或失败'}），首期不提供榜单`,
    )
  }

  private async collectWeiboHot(ctx: CollectContext): Promise<void> {
    const outcome = await fetchJsonOutcome<unknown>(WEIBO_HOT_URL, WEIBO_HEADERS, ctx.fetchOpt)
    const mapped = mapWeiboHotSearch(outcome.payload)
    if (appendUnique(ctx, mapped) > 0) {
      ctx.sourcesUsed.push('weibo.hot_search')
      return
    }
    ctx.degraded.push(`weibo: 热榜接口不可用（${outcome.reason ?? 'ok!==1 或返回空列表'}），首期不提供榜单`)
  }

  private async collectFanqieRank(ctx: CollectContext): Promise<void> {
    try {
      const { text } = await fetchText(FANQIE_RANK_URL, { timeoutMs: 10_000, ...ctx.fetchOpt })
      const state = extractAssignedJson(text, 'window.__INITIAL_STATE__')
      const mapped = mapFanqieRank(state)
      if (appendUnique(ctx, mapped) > 0) {
        ctx.sourcesUsed.push('fanqie.rank')
        return
      }
    } catch (err) {
      ctx.degraded.push(`fanqie: 榜单拉取失败（${errReason(err)}）`)
      return
    }
    ctx.degraded.push('fanqie: 榜单书名字段 PUA 字体混淆，未做映射还原，不输出不可读榜单')
  }

  private async collectBilibiliSearch(
    query: string,
    ctx: CollectContext,
  ): Promise<{ candidates: TrendingCandidate[]; sources: string[]; degraded: string[] }> {
    const url = `${BILI_SEARCH_URL}?search_type=video&keyword=${encodeURIComponent(query)}&order=pubdate&page=1`
    const outcome = await fetchJsonOutcome<BiliEnvelope>(url, BILI_HEADERS, ctx.fetchOpt)
    const degraded: string[] = ['bilibili.search: 仅取公开搜索第 1 页 20 条，非全站全量']
    if (outcome.payload?.code !== 0) {
      degraded.push(`bilibili.search: 公开搜索失败（${outcome.reason ?? `code=${outcome.payload?.code}`}）`)
      return { candidates: [], sources: [], degraded }
    }
    const candidates = mapBilibiliSearch(outcome.payload)
    return {
      candidates,
      sources: candidates.length > 0 ? ['bilibili.search'] : [],
      degraded,
    }
  }

  private pushQueryUnavailableDegraded(platform: WebTrendingPlatform, degraded: string[]): void {
    if (platform === 'all' || platform === 'douyin') {
      degraded.push('douyin.search: needs_login（status_code=2483），首期不提供站内搜索')
    }
    if (platform === 'all' || platform === 'weibo') {
      degraded.push('weibo.search: 跳转登录访客页，首期不提供站内搜索')
    }
    if (platform === 'all' || platform === 'fanqie') {
      degraded.push('fanqie.search: 404，首期不提供站内搜索')
    }
  }

  private async loadTavily(
    query: string,
    window: TrendingWindow,
    input: WebTrendingInput,
    limit: number,
  ): Promise<{ candidates: TrendingCandidate[]; sources: string[]; degraded: string[] }> {
    const degraded: string[] = []
    const tavily =
      input.searchResults !== undefined || input.searchError !== undefined
        ? { results: sanitizeTavilyResults(input.searchResults ?? []), error: input.searchError }
        : await this.searchTavily(query, window, limit)
    if (tavily.error) {
      degraded.push(tavily.error)
      return { candidates: [], sources: [], degraded }
    }
    if (tavily.results.length === 0) {
      degraded.push('tavily: 未返回候选')
      return { candidates: [], sources: [], degraded }
    }
    const candidates = tavily.results.flatMap((r) => tavilyToCandidates(r))
    degraded.push('tavily: 检索候选未附带平台播放/点赞数 ⇒ 仅按来源顺序保留，不编造热度')
    if (tavily.results.some((r) => !r.published_date)) {
      degraded.push('部分检索候选缺少发布时间（publishedAtUnknown，未做时间窗过滤）')
    }
    return { candidates, sources: ['tavily.search'], degraded }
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
      return { results: [], error: `tavily: ${errReason(err)}` }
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
