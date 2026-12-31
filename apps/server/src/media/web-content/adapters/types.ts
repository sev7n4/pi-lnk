/**
 * 网页内容抓取适配器公共契约（规格 §8.2）。
 * 适配器只负责「解析 + 下载/抽取到临时目录/内存」，不碰存储、配额、画布。
 */
import type {
  FetchedContentProbe,
  WebContentKind,
  WebContentKindInput,
  WebContentQuality,
} from '../web-content.types'

export interface AdapterRunContext {
  /** 规范化后的来源 URL（短链已展开）。 */
  url: string
  /** 本次请求专属临时目录（调用方 finally 清理）。 */
  tmpDir: string
  kind: WebContentKindInput
  quality: WebContentQuality
  /** 需要抓取的章节数（仅 text；1..5）。 */
  chapters: number
  /** 分 P / 集数（仅 B 站等；默认 1）。 */
  episode: number
  /** 用户提供的标题（可选覆盖）。 */
  title?: string
  /** 只探测不下载（`fetch_web_content` 的 `dry_run`）。 */
  dryRun: boolean
  fetchImpl?: typeof fetch
  now: () => number
}

export interface AdapterMediaFile {
  path: string
  ext: string
  contentType: string
  sizeBytes: number
}

export interface AdapterMediaOutcome {
  probe: false
  kind: Exclude<WebContentKind, 'text'>
  title: string
  platform: string
  sourceUrl: string
  file: AdapterMediaFile
  durationSec?: number
  width?: number
  height?: number
  stats?: { viewCount?: number; likeCount?: number; metricsSource: string }
  author?: string
}

export interface AdapterTextOutcome {
  probe: false
  kind: 'text'
  title: string
  platform: string
  sourceUrl: string
  markdown: string
  author?: string
  chapterCount: number
  /** 目录条目数（番茄仅书页目录时给出）。 */
  catalogCount?: number
  note?: string
}

export type AdapterOutcome =
  | AdapterMediaOutcome
  | AdapterTextOutcome
  | (Omit<FetchedContentProbe, 'sourceUrl'> & { sourceUrl?: string })

export interface WebContentAdapter {
  run(ctx: AdapterRunContext): Promise<AdapterOutcome>
}
