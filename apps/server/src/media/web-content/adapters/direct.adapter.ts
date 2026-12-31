/**
 * 直链媒体适配器（图片 / 视频 / 音频）。沿用 `assertSafeOutboundUrl`（https + 私网拒绝）
 * 与出网降级下载；**content-type 白名单**拒绝把 HTML 当媒体入库（上一轮已点名的缺陷形态）。
 */
import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { downloadToFile } from '../web-content-io'
import { WebContentError, WEB_CONTENT_LIMITS, type WebContentKind } from '../web-content.types'
import type { AdapterRunContext, AdapterOutcome, WebContentAdapter } from './types'

const MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'audio/opus': '.opus',
}

const EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
}

export function extForMime(mime: string): string | undefined {
  return MIME_EXT[mime.toLowerCase()]
}

export function mimeForExt(ext: string): string | undefined {
  return EXT_MIME[ext.toLowerCase()]
}

/** content-type → 产出 kind；非媒体返回 null（由调用方映射错误）。 */
export function mediaKindFromContentType(
  contentType: string,
): Exclude<WebContentKind, 'text'> | null {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return null
}

function urlExt(url: string): string {
  try {
    const name = basename(new URL(url).pathname)
    const dot = name.lastIndexOf('.')
    return dot >= 0 ? name.slice(dot).toLowerCase() : ''
  } catch {
    return ''
  }
}

export class DirectAdapter implements WebContentAdapter {
  async run(ctx: AdapterRunContext): Promise<AdapterOutcome> {
    const tmpPath = join(ctx.tmpDir, `direct-${randomUUID()}.bin`)
    const dl = await downloadToFile(ctx.url, tmpPath, ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {})
    if (dl.sizeBytes > WEB_CONTENT_LIMITS.mediaMaxBytes) {
      throw new WebContentError('too_large', `文件超过上限 ${WEB_CONTENT_LIMITS.mediaMaxBytes} 字节`)
    }
    const ctype = (dl.contentType || '').split(';')[0]?.trim().toLowerCase() ?? ''
    if (ctype === 'text/html' || ctype.startsWith('text/')) {
      throw new WebContentError(
        'empty_content',
        `链接返回的是 ${ctype} 网页而不是媒体文件`,
        '请给媒体文件直链（.mp4/.mp3/.jpg 等），或对网页使用通用章节抓取。',
      )
    }
    const extFromUrl = urlExt(ctx.url)
    const kind = mediaKindFromContentType(ctype)
    const ext = (kind ? extForMime(ctype) : undefined) || (EXT_MIME[extFromUrl] ? extFromUrl : '.bin')
    const mime = ctype && ctype !== 'application/octet-stream' ? ctype : mimeForExt(ext) || 'application/octet-stream'
    const finalKind: Exclude<WebContentKind, 'text'> | null =
      kind ?? mediaKindFromContentType(mime)
    if (!finalKind) {
      throw new WebContentError(
        'unsupported_site',
        `链接返回的是 ${ctype || '未知类型'}，不是可入库的图片/视频/音频`,
        '本版直链只接受 image/video/audio；网页请改走通用章节抓取或给出媒体直链。',
      )
    }
    if (ctx.kind === 'text') {
      throw new WebContentError('unsupported_site', `该链接是 ${finalKind} 媒体，不是文本。`)
    }
    if (ctx.kind !== 'auto' && ctx.kind !== finalKind) {
      throw new WebContentError(
        'unsupported_site',
        `链接实际是 ${finalKind}（content-type=${mime}），与 kind=${ctx.kind} 不符`,
      )
    }
    if (ctx.dryRun) {
      return {
        probe: true,
        kind: finalKind,
        title: ctx.title?.trim() || (extFromUrl ? basename(new URL(ctx.url).pathname) : '远程媒体'),
        platform: 'direct',
        note: `直链媒体（${mime}），未下载；置 dry_run=false 后实际下载并转存。`,
      }
    }
    let title = ctx.title?.trim()
    if (!title) {
      try {
        const name = basename(new URL(ctx.url).pathname)
        title = name && name !== '/' ? decodeURIComponent(name) : `远程${finalKind}`
      } catch {
        title = `远程${finalKind}`
      }
    }
    return {
      probe: false,
      kind: finalKind,
      title,
      platform: 'direct',
      sourceUrl: ctx.url,
      file: { path: dl.filePath, ext, contentType: mime, sizeBytes: dl.sizeBytes },
    }
  }
}
