/**
 * 热度排序纯函数（规格 docs/superpowers/specs/2027-01-01-web-content-fetch-trending-design.md §7）。
 *
 * 硬约束（AGENTS.md「禁造数」）：
 * - 只使用**平台原值**（metrics）与**平台榜单原序**（order）；缺字段不补 0、不估算；
 * - 缺发布时间（或非法）的条目**保留**但标 `publishedAtUnknown: true`，排在有日期项之后，
 *   不得被说成「符合时间窗」；发布时间落在窗口外的条目剔除；
 * - 零 `Date.now()`（`nowMs` 由调用方注入）⇒ 同输入同输出、幂等；
 * - `rankReason` 非空，说明为什么排在这里（可验收）。
 */

export type TrendingWindow = 'today' | 'week'

export interface TrendingMetric {
  /** 指标来源（如 `bilibili.stat.view`）。 */
  source: string
  /** 展示名（如「播放」）。 */
  label: string
  /** 平台原值（非负有限数）。 */
  value: number
}

export type TrendingResultKind = 'media' | 'topic'

export interface TrendingCandidate {
  title: string
  url: string
  platform: string
  /** ISO 时间串；平台未提供则缺省。 */
  publishedAt?: string
  /** 平台原生计数字段（缺则空数组，不补 0）。 */
  metrics?: TrendingMetric[]
  /** 平台榜单原序（1 起；无榜单原始顺序则缺省）。 */
  order?: number
  /** media = 具体媒体 URL；topic = 话题词与搜索入口（非可下载媒体）。 */
  resultKind?: TrendingResultKind
}

export interface RankedTrendingItem {
  rank: number
  title: string
  url: string
  platform: string
  publishedAt?: string
  publishedAtUnknown: boolean
  metrics: TrendingMetric[]
  rankReason: string
  resultKind?: TrendingResultKind
}

export interface RankByPopularityOptions {
  window: TrendingWindow
  /** 当前时刻（ms），由调用方注入。 */
  nowMs: number
  /** 返回条数上限（1..20）。 */
  limit?: number
}

const HOUR_MS = 60 * 60 * 1000
/** `today` = 近 24 小时；`week` = 近 7 天（滚动窗口，确定性只依赖 nowMs）。 */
export function windowMsOf(window: TrendingWindow): number {
  return window === 'today' ? 24 * HOUR_MS : 7 * 24 * HOUR_MS
}

function sanitizeMetrics(raw: TrendingMetric[] | undefined): TrendingMetric[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (m): m is TrendingMetric =>
        !!m &&
        typeof m.source === 'string' &&
        typeof m.label === 'string' &&
        typeof m.value === 'number' &&
        Number.isFinite(m.value) &&
        m.value >= 0,
    )
    .map((m) => ({ source: m.source, label: m.label, value: m.value }))
}

function primaryMetric(metrics: TrendingMetric[]): TrendingMetric | undefined {
  return metrics[0]
}

function parsePublishedAt(raw: string | undefined): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const ts = Date.parse(raw)
  return Number.isFinite(ts) ? ts : null
}

function compareKnown(
  a: { order?: number; metrics: TrendingMetric[]; url: string; title: string },
  b: { order?: number; metrics: TrendingMetric[]; url: string; title: string },
): number {
  const aOrder = typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : null
  const bOrder = typeof b.order === 'number' && Number.isFinite(b.order) ? b.order : null
  if (aOrder !== null && bOrder !== null && aOrder !== bOrder) return aOrder - bOrder
  const aPrimary = primaryMetric(a.metrics)
  const bPrimary = primaryMetric(b.metrics)
  if (aOrder === null && bOrder === null) {
    if (aPrimary && bPrimary && aPrimary.value !== bPrimary.value) return bPrimary.value - aPrimary.value
    // 有指标者排在无指标者前（不是给缺值补 0，而是「信息完整性」排序）
    if (aPrimary && !bPrimary) return -1
    if (!aPrimary && bPrimary) return 1
  } else if (aOrder !== null && bOrder === null) {
    return -1
  } else if (aOrder === null && bOrder !== null) {
    return 1
  }
  if (a.url !== b.url) return a.url < b.url ? -1 : 1
  if (a.title !== b.title) return a.title < b.title ? -1 : 1
  return 0
}

function reasonOf(item: {
  order?: number
  metrics: TrendingMetric[]
  publishedAtUnknown: boolean
}): string {
  let base: string
  const order = typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : null
  const primary = primaryMetric(item.metrics)
  if (order !== null) base = `平台榜单原序 #${order}`
  else if (primary) base = `${primary.label} ${primary.value}（${primary.source}）`
  else base = '平台未提供热度字段，按来源顺序保留'
  if (item.publishedAtUnknown) base += '；发布时间未知（未做时间窗过滤）'
  return base
}

/**
 * 时间窗过滤 + 平台口径排序 + 显式 `rankReason`。
 * 输入不被修改；同输入同输出（幂等）。
 */
export function rankByPopularity(
  items: readonly TrendingCandidate[],
  opts: RankByPopularityOptions,
): RankedTrendingItem[] {
  const cutoff = opts.nowMs - windowMsOf(opts.window)
  const known: Array<{
    item: TrendingCandidate
    metrics: TrendingMetric[]
    order?: number
    publishedAt: string
  }> = []
  const unknown: Array<{
    item: TrendingCandidate
    metrics: TrendingMetric[]
    order?: number
  }> = []

  for (const item of items) {
    if (!item || typeof item.url !== 'string' || !item.url) continue
    const ts = parsePublishedAt(item.publishedAt)
    const metrics = sanitizeMetrics(item.metrics)
    const hasOrder = typeof item.order === 'number' && Number.isFinite(item.order)
    if (ts === null) {
      unknown.push({ item, metrics, ...(hasOrder ? { order: item.order } : {}) })
      continue
    }
    if (ts < cutoff) continue // 发布时间在窗口外 ⇒ 剔除
    known.push({
      item,
      metrics,
      ...(hasOrder ? { order: item.order } : {}),
      publishedAt: item.publishedAt as string,
    })
  }

  known.sort((a, b) =>
    compareKnown(
      { ...(a.order !== undefined ? { order: a.order } : {}), metrics: a.metrics, url: a.item.url, title: a.item.title },
      { ...(b.order !== undefined ? { order: b.order } : {}), metrics: b.metrics, url: b.item.url, title: b.item.title },
    ),
  )
  unknown.sort((a, b) =>
    compareKnown(
      { ...(a.order !== undefined ? { order: a.order } : {}), metrics: a.metrics, url: a.item.url, title: a.item.title },
      { ...(b.order !== undefined ? { order: b.order } : {}), metrics: b.metrics, url: b.item.url, title: b.item.title },
    ),
  )

  const limit = opts.limit === undefined ? undefined : Math.min(Math.max(Math.floor(opts.limit) || 1, 1), 20)
  const rows: RankedTrendingItem[] = [
    ...known.map((k) => ({
      rank: 0,
      title: k.item.title,
      url: k.item.url,
      platform: k.item.platform,
      publishedAt: k.publishedAt,
      publishedAtUnknown: false,
      metrics: k.metrics,
      rankReason: reasonOf({ ...(k.order !== undefined ? { order: k.order } : {}), metrics: k.metrics, publishedAtUnknown: false }),
      ...(k.item.resultKind ? { resultKind: k.item.resultKind } : {}),
    })),
    ...unknown.map((u) => ({
      rank: 0,
      title: u.item.title,
      url: u.item.url,
      platform: u.item.platform,
      publishedAtUnknown: true,
      metrics: u.metrics,
      rankReason: reasonOf({ ...(u.order !== undefined ? { order: u.order } : {}), metrics: u.metrics, publishedAtUnknown: true }),
      ...(u.item.resultKind ? { resultKind: u.item.resultKind } : {}),
    })),
  ]
  const sliced = limit === undefined ? rows : rows.slice(0, limit)
  return sliced.map((row, idx) => ({ ...row, rank: idx + 1 }))
}
