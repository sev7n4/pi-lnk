import { readFile } from 'fs/promises'
import { extname, join } from 'path'
import {
  isUpstreamPassthroughHost,
  needsUpstreamRefInline,
  parseUploadRefPath,
} from '@lnkpi/shared'
import { httpGet } from '../libs/http/client'
import { assertSafeOutboundUrl } from '../provider/ssrf'

const UPLOADS_ROOT = join(process.cwd(), 'uploads')
const MAX_INLINE_BYTES = 15 * 1024 * 1024
const UPSTREAM_REF_FETCH_TIMEOUT_MS = 5000
/** 外域参考图（CDN / 用户外链）下载超时：比既有本地/私网路径宽，避免慢 CDN 误走 fail-open 透传。 */
const EXTERNAL_REF_FETCH_TIMEOUT_MS = 10_000

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function mimeFromFileName(fileName: string): string {
  switch (extname(fileName).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.png':
    default:
      return 'image/png'
  }
}

function toDataUrl(buffer: Buffer, mimeType: string): string {
  if (buffer.length > MAX_INLINE_BYTES) {
    throw new Error(`参考图过大（>${Math.floor(MAX_INLINE_BYTES / 1024 / 1024)}MB），无法内联传给上游`)
  }
  return `data:${mimeType};base64,${buffer.toString('base64')}`
}

/**
 * 需要服务端先取回再交给上游的参考图（2026-12-31 扩展）：
 * - `needsUpstreamRefInline` 既有口径：uploads / 私网·回环 / 非 80·443 端口；
 * - 外域 http(s)：除平台自有产物域外，一律由服务端下载内联 —— 上游不保证能拉到外域 URL
 *   （2026-12-31 生产取证：hima.auto 我方 CVM 200 / 上游 400 `media URL could not be downloaded`）。
 */
function shouldServerInlineRef(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed || /^(data:|blob:)/i.test(trimmed)) return false
  if (needsUpstreamRefInline(trimmed)) return true
  if (!/^https?:\/\//i.test(trimmed)) return false
  return !isUpstreamPassthroughHost(trimmed)
}

async function readUploadAsDataUrl(userId: string, fileName: string): Promise<string> {
  const absPath = join(UPLOADS_ROOT, userId, fileName)
  const buffer = await readFile(absPath)
  return toDataUrl(buffer, mimeFromFileName(fileName))
}

async function fetchAsDataUrl(
  url: string,
  timeoutMs = UPSTREAM_REF_FETCH_TIMEOUT_MS,
): Promise<string> {
  const res = await httpGet(url, { timeoutMs })
  if (!res.ok) {
    throw new Error(`参考图下载失败 (${res.status}): ${url}`)
  }
  const declaredLength = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declaredLength) && declaredLength > MAX_INLINE_BYTES) {
    throw new Error(`参考图过大（>${Math.floor(MAX_INLINE_BYTES / 1024 / 1024)}MB），无法内联传给上游`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
  return toDataUrl(buffer, mimeType)
}

async function inlineOne(url: string): Promise<string> {
  const upload = parseUploadRefPath(url)
  if (upload) {
    try {
      return await readUploadAsDataUrl(upload.userId, upload.fileName)
    } catch (err) {
      const msg = errMessage(err)
      throw new Error(`读取本地上传参考图失败 (${url}): ${msg}`)
    }
  }
  if (needsUpstreamRefInline(url)) {
    // 既有路径（非标端口 / 私网 / 回环）：保持原行为（失败直接抛，由调用方决定失败终态）。
    return fetchAsDataUrl(url)
  }
  // 2026-12-31 外域 http(s)：服务端下载内联；任何失败 fail-open 透传原 URL（= 旧行为，上游自拉）。
  // ⚠️ 不能因服务端内联失败把原本上游能拉的 URL 打挂（egress 限域 / 慢 CDN 超时 / 大图）。
  try {
    assertSafeOutboundUrl(url)
  } catch (err) {
    console.warn(
      `[upstream-ref-inline] 外域参考图未通过出网校验，回退透传上游自拉: ${url} — ${errMessage(err)}`,
    )
    return url
  }
  try {
    return await fetchAsDataUrl(url, EXTERNAL_REF_FETCH_TIMEOUT_MS)
  } catch (err) {
    console.warn(
      `[upstream-ref-inline] 外域参考图内联失败，回退透传上游自拉: ${url} — ${errMessage(err)}`,
    )
    return url
  }
}

/**
 * Inline refs that upstream image APIs cannot fetch reliably:
 * lnkpi uploads, private/loopback/non-standard ports, and (since 2026-12-31)
 * third-party http(s) URLs except the platform's own output hosts.
 */
export async function inlineUpstreamReferenceImages(urls: string[]): Promise<string[]> {
  return Promise.all(
    urls.map(async (url) => {
      const trimmed = url.trim()
      if (!trimmed || !shouldServerInlineRef(trimmed)) return trimmed
      return inlineOne(trimmed)
    }),
  )
}
