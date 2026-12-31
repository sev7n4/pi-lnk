/**
 * 网页内容抓取（`fetch_web_content`）的契约类型与错误码。
 * 规格：docs/superpowers/specs/2027-01-01-web-content-fetch-trending-design.md §3.1 / §8。
 */

export type WebContentKind = 'image' | 'video' | 'audio' | 'text'
export type WebContentKindInput = WebContentKind | 'auto'
export type WebContentQuality = 'best' | '<=1080p' | '<=720p'

export type WebContentErrorCode =
  | 'invalid_url'
  | 'unsupported_site'
  | 'needs_login'
  | 'drm_protected'
  | 'paid_chapter'
  | 'egress_blocked'
  | 'too_large'
  | 'timeout'
  | 'empty_content'
  | 'quota_exceeded'
  | 'not_configured'
  | 'internal_error'

/** 分类错误：适配器/服务内部抛出，由 service 统一转成 `{ errorCode, message, hint }` 返回给模型。 */
export class WebContentError extends Error {
  constructor(
    readonly code: WebContentErrorCode,
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'WebContentError'
  }
}

/** 各错误码的人话建议（规格 §3.1 错误码表；模型可直接转述给用户）。 */
export const WEB_CONTENT_ERROR_HINTS: Record<WebContentErrorCode, string> = {
  invalid_url: '请给出可打开的 https 链接或完整分享文本（能从中抽出一个 URL）。',
  unsupported_site: '本版不支持该站点，不要假装重试；可换直链或国内已支持的平台（B 站 / 番茄书页 / 通用可读章节页）。',
  needs_login: '上游要求登录态（如抖音需要新鲜 Cookies），本版不托管账号凭据；请改用直链或换平台。',
  drm_protected: '该内容受加密/DRM 保护，本版只抓公开免费内容，不做解密或绕过。',
  paid_chapter: '该章节为付费/锁章，本版只抓公开免费章；请换免费章节或先自行取得授权内容。',
  egress_blocked: '该站点在当前出口不可达（如 YouTube / TikTok 需海外出口），本版不做。',
  too_large: '内容超过上限（媒体 200MB / 30 分钟，文本 5MB）；可降低清晰度或抓更少章节。',
  timeout: '下载/转码超时，可稍后重试一次（不要连续自旋）。',
  empty_content: '未抽取到可用正文（反爬页/字体混淆/纯图页）；请换直链或让用户直接粘贴正文。',
  quota_exceeded: '超出每用户配额（10 次/小时）或全局并发已满，请稍后再试。',
  not_configured: '服务端依赖未配置（存储/搜索），需运维处理，不要引导用户重试。',
  internal_error: '服务端内部错误，可稍后重试一次。',
}

export interface WebContentMetricsSnapshot {
  viewCount?: number
  likeCount?: number
  metricsSource: string
}

/** 成功返回（`probe:false`）——兼作前端产物卡快照。 */
export interface FetchedContentSuccess {
  probe: false
  assetId: string
  kind: WebContentKind
  title: string
  platform: string
  sourceUrl: string
  /** 作者/UP 主（平台原值，缺字段省略）。 */
  author?: string
  url: string
  contentType: string
  sizeBytes: number
  durationSec?: number
  width?: number
  height?: number
  stats?: WebContentMetricsSnapshot
  charCount?: number
  chapterCount?: number
  format?: 'markdown'
  note?: string
  nodeId?: string
}

export interface ProbeChapter {
  index: number
  title: string
  locked: boolean
}

export interface ProbeEpisode {
  index: number
  title: string
  durationSec?: number
}

/** `dry_run:true` 返回（`probe:true`）——不含 assetId / url ⇒ 前端不建产物卡。 */
export interface FetchedContentProbe {
  probe: true
  kind: WebContentKind
  title: string
  platform: string
  sourceUrl: string
  durationSec?: number
  formats?: Array<{ quality: string; height: number }>
  episodes?: ProbeEpisode[]
  chapters?: ProbeChapter[]
  chapterCount?: number
  needsLogin?: true
  paywalled?: true
  note?: string
}

export interface WebContentErrorPayload {
  errorCode: WebContentErrorCode
  message: string
  hint: string
}

export type FetchWebContentResult =
  | FetchedContentSuccess
  | FetchedContentProbe
  | WebContentErrorPayload

export function isErrorPayload(result: FetchWebContentResult): result is WebContentErrorPayload {
  return (result as WebContentErrorPayload).errorCode !== undefined
}

export function errorPayload(
  code: WebContentErrorCode,
  message: string,
  hint?: string,
): WebContentErrorPayload {
  return { errorCode: code, message, hint: hint || WEB_CONTENT_ERROR_HINTS[code] }
}

export const QUALITY_HEIGHT: Record<WebContentQuality, number> = {
  best: 1080,
  '<=1080p': 1080,
  '<=720p': 720,
}

/** 上限（规格 §3.1 / §6.4 / §8.3）。 */
export const WEB_CONTENT_LIMITS = {
  mediaMaxBytes: 200 * 1024 * 1024,
  mediaMaxDurationSec: 30 * 60,
  textMaxBytes: 5 * 1024 * 1024,
  htmlMaxBytes: 2 * 1024 * 1024,
  chaptersDefault: 1,
  chaptersMax: 5,
  quotaPerHour: 10,
  concurrency: 3,
  probeTimeoutMs: 20_000,
  mediaDownloadTimeoutMs: 180_000,
  apiTimeoutMs: 15_000,
} as const
