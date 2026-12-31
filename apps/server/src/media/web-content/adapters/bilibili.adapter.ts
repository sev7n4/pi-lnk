/**
 * B 站适配器（规格 §8.2；M0 实测裁剪后的承诺面）。
 *
 * M0 实测（2026-12-31，CVM / api 容器）：
 * - `api.bilibili.com/x/player/pagelist?bvid=` 200（cid / part / duration / dimension）；
 * - `api.bilibili.com/x/player/playurl?...&qn=80&fnval=1` 200（匿名自动降级到 720p；accept_quality [64,16]）；
 * - `api.bilibili.com/x/web-interface/view` **412 风控**、yt-dlp BiliBili extractor 亦 412
 *   ⇒ 标题取 pagelist 的 `part`（单 P 视频即视频标题；多 P 为分 P 名），统计字段缺失不补 0；
 * - CDN 下载需带 `Referer: https://www.bilibili.com/` 与浏览器 UA。
 * 因此本适配器只走公开 Web 接口（不依赖 yt-dlp / cookie / 登录），匿名最高 720p。
 */
import { join } from 'node:path'
import { downloadToFile, fetchJson, BROWSER_UA } from '../web-content-io'
import { WebContentError, WEB_CONTENT_LIMITS, type WebContentQuality } from '../web-content.types'
import type { AdapterRunContext, AdapterOutcome, WebContentAdapter } from './types'

const API = 'https://api.bilibili.com'
const REFERER = 'https://www.bilibili.com/'

interface PageListEntry {
  cid?: number
  page?: number
  part?: string
  duration?: number
  dimension?: { width?: number; height?: number }
}

interface BiliEnvelope<T> {
  code?: number
  message?: string
  data?: T
}

interface PlayUrlData {
  quality?: number
  accept_quality?: number[]
  format?: string
  durl?: Array<{ url?: string; backup_url?: string[]; size?: number }>
}

/** qn（清晰度编号）→ 高度。 */
export const BILI_QN_HEIGHT: Record<number, number> = {
  16: 360,
  32: 480,
  64: 720,
  80: 1080,
  112: 1080,
  116: 1080,
  120: 2160,
}

export function bilibiliQnForQuality(quality: WebContentQuality): number {
  return quality === '<=720p' ? 64 : 80
}

export function parseBilibiliBvid(url: string): string | null {
  const m = /\/video\/(BV[0-9A-Za-z]+)/i.exec(url)
  if (!m) return null
  return m[1]!.replace(/^bv/i, 'BV')
}

function mapBiliApiError(code: number | undefined, message: string | undefined, what: string): WebContentError {
  if (code === -404 || code === 62002 || code === 62004) {
    return new WebContentError('invalid_url', `${what}不存在或已下架（code=${code}）`)
  }
  // -352 / -412 / 412：平台风控（出口 IP 被限）
  if (code === -352 || code === -412 || code === 412) {
    return new WebContentError(
      'egress_blocked',
      `${what}被 B 站风控拦截（code=${code}），当前出口暂不可用`,
      '可稍后重试一次；持续被拦截时请换来源或改用直链。',
    )
  }
  return new WebContentError('unsupported_site', `${what}失败：${message || `code=${code ?? 'unknown'}`}`)
}

export class BilibiliAdapter implements WebContentAdapter {
  async run(ctx: AdapterRunContext): Promise<AdapterOutcome> {
    if (ctx.kind === 'text') {
      throw new WebContentError('unsupported_site', 'B 站链接产出的是视频，不是文本；请改 kind=video 或 auto。')
    }
    if (ctx.kind === 'audio' || ctx.kind === 'image') {
      throw new WebContentError(
        'unsupported_site',
        `B 站视频无法按 kind=${ctx.kind} 抽取（产出为含音轨的 mp4），请改 kind=video 或 auto。`,
      )
    }
    const bvid = parseBilibiliBvid(ctx.url)
    if (!bvid) {
      throw new WebContentError(
        'unsupported_site',
        '仅支持 B 站投稿视频链接（/video/BV…）；番剧/直播/专栏不在本版范围。',
      )
    }
    const headers = { 'user-agent': BROWSER_UA, referer: REFERER }
    const fetchOpt = ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}
    const pagesRes = await fetchJson<BiliEnvelope<PageListEntry[]>>(
      `${API}/x/player/pagelist?bvid=${encodeURIComponent(bvid)}`,
      { headers, ...fetchOpt },
    )
    if (pagesRes.code !== 0) throw mapBiliApiError(pagesRes.code, pagesRes.message, 'B 站视频信息')
    const pages = (pagesRes.data ?? []).filter((p) => typeof p.cid === 'number' && (p.cid as number) > 0)
    if (pages.length === 0) {
      throw new WebContentError('unsupported_site', '该链接不是可下载的 B 站投稿视频（无可用分 P）。')
    }
    const requestedPage = Math.min(Math.max(Math.floor(ctx.episode) || 1, 1), pages.length)
    const page = pages[requestedPage - 1]!
    const firstPartTitle = (pages[0]!.part ?? '').trim()
    const pageTitle = (page.part ?? '').trim()
    const title =
      ctx.title?.trim() ||
      (pages.length === 1
        ? firstPartTitle || bvid
        : `${firstPartTitle || bvid} · P${requestedPage} ${pageTitle}`.trim())

    const episodes = pages.map((p, idx) => ({
      index: typeof p.page === 'number' && p.page > 0 ? p.page : idx + 1,
      title: (p.part ?? '').trim() || `P${idx + 1}`,
      ...(typeof p.duration === 'number' && p.duration > 0 ? { durationSec: Math.round(p.duration) } : {}),
    }))

    const qn = bilibiliQnForQuality(ctx.quality)
    const playRes = await fetchJson<BiliEnvelope<PlayUrlData>>(
      `${API}/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${page.cid}&qn=${qn}&fnval=1&fourk=1`,
      { headers, ...fetchOpt },
    )
    if (playRes.code !== 0) throw mapBiliApiError(playRes.code, playRes.message, 'B 站播放地址')
    const play = playRes.data ?? {}
    const accept = Array.isArray(play.accept_quality) ? play.accept_quality : []
    const formats = accept
      .filter((q) => typeof BILI_QN_HEIGHT[q] === 'number')
      .map((q) => ({ quality: `qn${q}`, height: BILI_QN_HEIGHT[q]! }))
      .sort((a, b) => b.height - a.height)
    const maxAnonymousHeight = formats[0]?.height
    const durationSec =
      typeof page.duration === 'number' && page.duration > 0 ? Math.round(page.duration) : undefined
    const needsLogin = !accept.includes(80) && !accept.includes(112)

    if (ctx.dryRun) {
      return {
        probe: true,
        kind: 'video',
        title,
        platform: 'bilibili',
        ...(durationSec !== undefined ? { durationSec } : {}),
        formats,
        episodes,
        ...(needsLogin ? { needsLogin: true as const } : {}),
        note: needsLogin
          ? `匿名最高 ${maxAnonymousHeight ?? 720}p；1080p 需登录 Cookie（本版不托管凭据，不提供登录后清晰度）。`
          : `可用清晰度：${formats.map((f) => `${f.height}p`).join(' / ')}。`,
      }
    }

    if (durationSec !== undefined && durationSec > WEB_CONTENT_LIMITS.mediaMaxDurationSec) {
      throw new WebContentError(
        'too_large',
        `视频时长 ${durationSec}s 超过上限 ${WEB_CONTENT_LIMITS.mediaMaxDurationSec / 60} 分钟`,
        '请选择更短的视频或分 P。',
      )
    }

    const durl = (play.durl ?? []).filter((d) => typeof d.url === 'string' && d.url)
    if (durl.length === 0) {
      throw new WebContentError(
        'needs_login',
        'B 站未返回可匿名播放的地址（可能需要登录或视频受限）',
        '本版只下载匿名公开可播视频；请换视频或提供直链。',
      )
    }
    if (durl.length > 1) {
      throw new WebContentError(
        'unsupported_site',
        `该视频返回 ${durl.length} 个分段流，本版仅支持单段 mp4（常见于超长视频）`,
      )
    }
    const urls = [durl[0]!.url!, ...((durl[0]!.backup_url ?? []) as string[])].filter(
      (u): u is string => typeof u === 'string' && /^https:\/\//i.test(u),
    )
    const filePath = join(ctx.tmpDir, `bilibili-${page.cid}.mp4`)
    let lastErr: unknown
    for (const candidate of urls.slice(0, 3)) {
      try {
        const dl = await downloadToFile(candidate, filePath, { headers, ...fetchOpt })
        return {
          probe: false,
          kind: 'video',
          title,
          platform: 'bilibili',
          sourceUrl: ctx.url,
          file: {
            path: dl.filePath,
            ext: '.mp4',
            contentType: dl.contentType || 'video/mp4',
            sizeBytes: dl.sizeBytes,
          },
          ...(durationSec !== undefined ? { durationSec } : {}),
          ...(typeof page.dimension?.width === 'number' ? { width: page.dimension.width } : {}),
          ...(typeof page.dimension?.height === 'number' ? { height: page.dimension.height } : {}),
        }
      } catch (err) {
        lastErr = err
        if (err instanceof WebContentError && err.code === 'too_large') throw err
      }
    }
    if (lastErr instanceof WebContentError) throw lastErr
    throw new WebContentError(
      'egress_blocked',
      `B 站 CDN 下载失败：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
    )
  }
}
