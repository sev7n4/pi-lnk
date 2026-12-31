/**
 * 网页内容抓取编排服务（规格 §8）：
 * URL 抽取/短链展开 → 适配器分派 → 校验（ffprobe / 上限）→ 转存平台存储 → 返回展示快照。
 *
 * 配额与并发（规格 §6.4 / §8.6）：每用户 10 次/小时（**成功计**滑窗）+ 进程内信号量 3；
 * 单实例 api 容器假设（横向扩容前迁共享计数，规格 §13 U-5）。
 * 临时目录：`<os tmp>/lnkpi-web-fetch-<random>`，`finally` 递归清理。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  extractShareUrl,
  isShortLinkHost,
  normalizeUrl,
  platformOfRoute,
  routeByHost,
  unsupportedErrorCodeForHost,
} from '@lnkpi/shared'
import type { PersistLocalFileInput } from '../../assets/persist-remote.service'
import {
  WebContentError,
  errorPayload,
  isErrorPayload,
  WEB_CONTENT_LIMITS,
  type FetchWebContentResult,
  type FetchedContentProbe,
  type FetchedContentSuccess,
  type WebContentKind,
  type WebContentKindInput,
  type WebContentQuality,
} from './web-content.types'
import {
  assertOutboundHttpUrl,
  resolveShortLink,
  sniffContentType,
} from './web-content-io'
import { probeMediaFile, type MediaProbeResult } from './probe-media'
import { BilibiliAdapter } from './adapters/bilibili.adapter'
import { DouyinAdapter } from './adapters/douyin.adapter'
import { FanqieAdapter } from './adapters/fanqie.adapter'
import { HtmlChapterAdapter } from './adapters/html-chapter.adapter'
import { DirectAdapter, mediaKindFromContentType } from './adapters/direct.adapter'
import type { AdapterOutcome, AdapterRunContext, WebContentAdapter } from './adapters/types'

export interface WebContentPersistPort {
  persistLocalFile(input: PersistLocalFileInput): Promise<{ persistedUrl: string; assetId: string }>
}

export interface WebContentServiceDeps {
  persist: WebContentPersistPort
  fetchImpl?: typeof fetch
  now?: () => number
  probeMedia?: (filePath: string) => Promise<MediaProbeResult>
  /** 每用户每小时成功次数上限（默认 10）。 */
  hourlyLimit?: number
  /** 全局并发上限（默认 3）。 */
  maxConcurrency?: number
  /** 配额滑窗（测试可缩短；默认 1 小时）。 */
  quotaWindowMs?: number
}

export interface FetchWebContentInput {
  userId: string
  url: string
  kind?: WebContentKindInput
  quality?: WebContentQuality
  dryRun?: boolean
  chapters?: number
  episode?: number
  title?: string
}

const HOUR_MS = 60 * 60 * 1000

function safeFilename(title: string): string {
  return title.replace(/[^\w\u4e00-\u9fff.-]+/g, '_').slice(0, 80) || 'content'
}

/**
 * 文本产物加入画布时的节点摘要（规格 §6.3）：节点只放书名/来源/字数/章节数/全文文档 URL，
 * **正文不整本进 `canvasData`**（全文永远在文档产物里可点开）。
 */
export function buildFetchedTextCanvasSummary(result: FetchedContentSuccess): string {
  const lines = [`# ${result.title}`, '']
  lines.push(`- 来源：${result.sourceUrl}`)
  lines.push(`- 平台：${result.platform}`)
  if (result.author) lines.push(`- 作者：${result.author}`)
  if (result.charCount !== undefined) lines.push(`- 字数：${result.charCount}`)
  if (result.chapterCount !== undefined) lines.push(`- 章节数：${result.chapterCount}`)
  lines.push(`- 全文文档：${result.url}`)
  if (result.note) lines.push('', result.note)
  return lines.join('\n')
}

export class WebContentService {
  private readonly persist: WebContentPersistPort
  private readonly fetchImpl?: typeof fetch
  private readonly now: () => number
  private readonly probeMedia: (filePath: string) => Promise<MediaProbeResult>
  private readonly hourlyLimit: number
  private readonly maxConcurrency: number
  private readonly quotaWindowMs: number
  /** userId → 成功抓取时间戳（滑窗）。 */
  private readonly quotaHits = new Map<string, number[]>()
  private active = 0

  constructor(deps: WebContentServiceDeps) {
    this.persist = deps.persist
    this.fetchImpl = deps.fetchImpl
    this.now = deps.now ?? (() => Date.now())
    this.probeMedia = deps.probeMedia ?? ((p) => probeMediaFile(p))
    this.hourlyLimit = deps.hourlyLimit ?? WEB_CONTENT_LIMITS.quotaPerHour
    this.maxConcurrency = deps.maxConcurrency ?? WEB_CONTENT_LIMITS.concurrency
    this.quotaWindowMs = deps.quotaWindowMs ?? HOUR_MS
  }

  /** 读取某用户在当前滑窗内的成功次数（测试/诊断用）。 */
  quotaUsed(userId: string): number {
    const nowMs = this.now()
    const hits = (this.quotaHits.get(userId) ?? []).filter((t) => nowMs - t < this.quotaWindowMs)
    this.quotaHits.set(userId, hits)
    return hits.length
  }

  async fetchWebContent(input: FetchWebContentInput): Promise<FetchWebContentResult> {
    const startedAt = this.now()
    try {
      const normalizedInput = this.normalizeInput(input)
      if (this.quotaUsed(input.userId) >= this.hourlyLimit) {
        throw new WebContentError(
          'quota_exceeded',
          `已达到每用户每小时上限 ${this.hourlyLimit} 次`,
          `请约 ${Math.max(1, Math.ceil((this.quotaWindowMs - (startedAt - (this.quotaHits.get(input.userId)?.[0] ?? startedAt))) / 60_000))} 分钟后再试。`,
        )
      }
      if (this.active >= this.maxConcurrency) {
        throw new WebContentError('quota_exceeded', `服务并发已满（${this.maxConcurrency} 路）`, '请稍后重试。')
      }
      this.active++
      try {
        const result = await this.runAdapterFlow(normalizedInput)
        if (!isErrorPayload(result) && result.probe === false) {
          const hits = this.quotaHits.get(input.userId) ?? []
          hits.push(this.now())
          this.quotaHits.set(input.userId, hits)
        }
        return result
      } finally {
        this.active--
      }
    } catch (err) {
      if (err instanceof WebContentError) {
        return errorPayload(err.code, err.message, err.hint)
      }
      const message = err instanceof Error ? err.message : String(err)
      if (/存储未启用|OBJECT_STORAGE_DRIVER/.test(message)) {
        return errorPayload('not_configured', '平台存储未启用（OBJECT_STORAGE_DRIVER=none），无法转存抓取产物')
      }
      return errorPayload('internal_error', `抓取失败：${message}`)
    }
  }

  private normalizeInput(input: FetchWebContentInput): FetchWebContentInput {
    return {
      ...input,
      kind: input.kind ?? 'auto',
      quality: input.quality ?? 'best',
      chapters: Math.min(Math.max(Math.floor(input.chapters ?? WEB_CONTENT_LIMITS.chaptersDefault) || 1, 1), WEB_CONTENT_LIMITS.chaptersMax),
      episode: Math.max(Math.floor(input.episode ?? 1) || 1, 1),
      dryRun: input.dryRun === true,
    }
  }

  private async runAdapterFlow(input: FetchWebContentInput): Promise<FetchWebContentResult> {
    const extracted = extractShareUrl(input.url) ?? normalizeUrl(input.url)
    if (!extracted) {
      throw new WebContentError(
        'invalid_url',
        '未能从输入中抽出合法的 http(s) 链接（分享口令里没有 URL 时不支持）',
      )
    }
    const asserted = assertOutboundHttpUrl(extracted).toString()
    let sourceUrl = normalizeUrl(asserted) ?? asserted
    let host = new URL(sourceUrl).hostname.toLowerCase()
    if (isShortLinkHost(host)) {
      const resolved = await resolveShortLink(sourceUrl, {
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      })
      sourceUrl = normalizeUrl(resolved) ?? resolved
      host = new URL(sourceUrl).hostname.toLowerCase()
    }
    let route = routeByHost(sourceUrl)
    if (route === 'unsupported') {
      throw new WebContentError(unsupportedErrorCodeForHost(host), `本版不支持该站点：${host}`)
    }
    if (route === 'hongguo') {
      throw new WebContentError(
        'unsupported_site',
        '红果短剧适配器未在本版开放（规格 §12 列为 P2；付费集不做）',
      )
    }
    const fetchImpl = this.fetchImpl
    let adapter: WebContentAdapter
    let extractor: string
    if (route === 'douyin') {
      adapter = new DouyinAdapter()
      extractor = 'douyin'
    } else if (route === 'bilibili') {
      adapter = new BilibiliAdapter()
      extractor = 'bilibili-public-api'
    } else if (route === 'fanqie') {
      adapter = new FanqieAdapter()
      extractor = 'fanqie-ssr'
    } else if (route === 'direct') {
      adapter = new DirectAdapter()
      extractor = 'direct'
    } else {
      const sniffed = await sniffContentType(sourceUrl, { ...(fetchImpl ? { fetchImpl } : {}) })
      const mediaKind = sniffed ? mediaKindFromContentType(sniffed.contentType) : null
      if (mediaKind) {
        adapter = new DirectAdapter()
        extractor = 'direct'
        route = 'direct'
      } else {
        adapter = new HtmlChapterAdapter()
        extractor = 'readability'
      }
    }

    const tmpDir = await mkdtemp(join(tmpdir(), 'lnkpi-web-fetch-'))
    try {
      const ctx: AdapterRunContext = {
        url: sourceUrl,
        tmpDir,
        kind: input.kind ?? 'auto',
        quality: input.quality ?? 'best',
        chapters: input.chapters ?? WEB_CONTENT_LIMITS.chaptersDefault,
        episode: input.episode ?? 1,
        dryRun: input.dryRun === true,
        now: this.now,
        ...(input.title ? { title: input.title } : {}),
        ...(fetchImpl ? { fetchImpl } : {}),
      }
      const outcome = await adapter.run(ctx)
      if (outcome.probe === true) {
        const probe = outcome as FetchedContentProbe & { sourceUrl?: string }
        return {
          ...probe,
          probe: true,
          sourceUrl: probe.sourceUrl ?? sourceUrl,
          platform: probe.platform || platformOfRoute(route),
        }
      }
      // 防御：dry_run 下适配器不得落库（漏判也不转存，fail-closed 在写入侧）
      if (input.dryRun === true) {
        const fallback = outcome as
          | { kind: WebContentKind; title: string; platform: string; sourceUrl?: string }
        return {
          probe: true,
          kind: fallback.kind,
          title: fallback.title,
          platform: fallback.platform || platformOfRoute(route),
          sourceUrl: fallback.sourceUrl ?? sourceUrl,
          note: 'dry_run：适配器未返回完整探测信息，已跳过转存。',
        }
      }
      if (outcome.kind === 'text') {
        return await this.persistText(input, outcome, {
          sourceUrl,
          extractor,
          tmpDir,
        })
      }
      return await this.persistMedia(input, outcome, { sourceUrl, extractor })
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private fetchedAt(): string {
    return new Date(this.now()).toISOString()
  }

  private async persistMedia(
    input: FetchWebContentInput,
    outcome: Extract<AdapterOutcome, { probe: false; file: unknown }>,
    meta: { sourceUrl: string; extractor: string },
  ): Promise<FetchedContentSuccess> {
    const kind = outcome.kind as Exclude<WebContentKind, 'text'>
    const probed = await this.probeMedia(outcome.file.path)
    const durationSec = outcome.durationSec ?? probed.durationSec
    const width = outcome.width ?? probed.width
    const height = outcome.height ?? probed.height
    if (durationSec !== undefined && durationSec > WEB_CONTENT_LIMITS.mediaMaxDurationSec) {
      throw new WebContentError(
        'too_large',
        `媒体时长 ${Math.round(durationSec)}s 超过上限 ${WEB_CONTENT_LIMITS.mediaMaxDurationSec / 60} 分钟`,
        '请换更短的视频，或降低清晰度以控制体积。',
      )
    }
    if (outcome.file.sizeBytes > WEB_CONTENT_LIMITS.mediaMaxBytes) {
      throw new WebContentError('too_large', `媒体体积超过上限 ${WEB_CONTENT_LIMITS.mediaMaxBytes} 字节`)
    }
    const fetchedAt = this.fetchedAt()
    const persisted = await this.persist.persistLocalFile({
      userId: input.userId,
      kind,
      filePath: outcome.file.path,
      ext: outcome.file.ext,
      contentType: outcome.file.contentType,
      label: outcome.title,
      metadata: {
        sourceUrl: meta.sourceUrl,
        platform: outcome.platform,
        extractor: meta.extractor,
        title: outcome.title,
        ...(outcome.author ? { author: outcome.author } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(outcome.stats ? { stats: outcome.stats } : {}),
        fetchedAt,
      },
    })
    return {
      probe: false,
      assetId: persisted.assetId,
      kind,
      title: outcome.title,
      platform: outcome.platform,
      sourceUrl: meta.sourceUrl,
      ...(outcome.author ? { author: outcome.author } : {}),
      url: persisted.persistedUrl,
      contentType: outcome.file.contentType,
      sizeBytes: outcome.file.sizeBytes,
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(outcome.stats ? { stats: outcome.stats } : {}),
    }
  }

  private async persistText(
    input: FetchWebContentInput,
    outcome: Extract<AdapterOutcome, { probe: false; kind: 'text' }>,
    meta: { sourceUrl: string; extractor: string; tmpDir: string },
  ): Promise<FetchedContentSuccess> {
    const sizeBytes = Buffer.byteLength(outcome.markdown, 'utf8')
    if (sizeBytes > WEB_CONTENT_LIMITS.textMaxBytes) {
      throw new WebContentError(
        'too_large',
        `文本体积 ${sizeBytes} 字节超过上限 ${WEB_CONTENT_LIMITS.textMaxBytes} 字节`,
        '请减少抓取章节数（chapters 上限 5）或换更短的页面。',
      )
    }
    const charCount = [...outcome.markdown].length
    const docPath = join(meta.tmpDir, `${safeFilename(outcome.title)}.md`)
    await writeFile(docPath, outcome.markdown, 'utf8')
    const fetchedAt = this.fetchedAt()
    const persisted = await this.persist.persistLocalFile({
      userId: input.userId,
      kind: 'text',
      filePath: docPath,
      ext: '.md',
      contentType: 'text/markdown; charset=utf-8',
      label: outcome.title,
      metadata: {
        sourceUrl: meta.sourceUrl,
        platform: outcome.platform,
        extractor: meta.extractor,
        title: outcome.title,
        ...(outcome.author ? { author: outcome.author } : {}),
        charCount,
        chapterCount: outcome.chapterCount,
        ...(outcome.catalogCount !== undefined ? { catalogCount: outcome.catalogCount } : {}),
        fetchedAt,
      },
    })
    return {
      probe: false,
      assetId: persisted.assetId,
      kind: 'text',
      title: outcome.title,
      platform: outcome.platform,
      sourceUrl: meta.sourceUrl,
      ...(outcome.author ? { author: outcome.author } : {}),
      url: persisted.persistedUrl,
      contentType: 'text/markdown',
      sizeBytes,
      charCount,
      chapterCount: outcome.chapterCount,
      format: 'markdown',
      ...(outcome.note ? { note: outcome.note } : {}),
    }
  }
}

