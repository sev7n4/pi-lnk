/**
 * 网页内容抓取的出网原语（HTML/JSON 文本拉取 + 媒体流式落盘）。
 *
 * 出网一律走既有 `fetchMediaWithEgressFallback`（直连优先、失败回落默认出口，
 * 见 spec 2026-12-31 出网降级补丁，生产数据面实证）——不新造超时/代理降级机制。
 * 本文件额外提供两件它不覆盖的事：
 *   1. **响应体读取也有界**（boundedFetch 只包到响应头）：自带 AbortController 覆盖整个 body 读取；
 *   2. **字节上限 fail-closed**：超过 maxBytes 立即 abort 并抛 `WebContentError('too_large')`。
 */
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { fetchMediaWithEgressFallback } from '../../provider/outbound-fetch'
import { assertSafeOutboundUrl } from '../../provider/ssrf'
import { WebContentError, WEB_CONTENT_LIMITS, type WebContentErrorCode } from './web-content.types'

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export interface OutboundTextOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  maxBytes?: number
  fetchImpl?: typeof fetch
  /** 自定义错误码映射（如网页 412 风控按调用方语义归类）。 */
  codeOnHttpError?: (status: number) => { code: WebContentErrorCode; message: string } | null
}

/** 校验并返回 URL（仅 https；私网/回环拒绝）。失败抛 `invalid_url`。 */
export function assertOutboundHttpUrl(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new WebContentError('invalid_url', `不是合法 URL：${raw}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new WebContentError(
      'invalid_url',
      `仅支持 https 链接（收到 ${parsed.protocol}）`,
      '请给出 https 开头的页面或分享链接（当前出口只放行 https）。',
    )
  }
  try {
    return assertSafeOutboundUrl(parsed.toString())
  } catch (err) {
    throw new WebContentError(
      'invalid_url',
      `拒绝访问该地址：${err instanceof Error ? err.message : String(err)}`,
      '该地址指向内网/本机或不允许的协议，请给公网 https 链接。',
    )
  }
}

async function readLimited(
  res: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    controller.abort()
    throw new WebContentError('too_large', `响应体 ${declared} 字节超过上限 ${maxBytes} 字节`)
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new WebContentError('too_large', `响应体超过上限 ${maxBytes} 字节`)
    return buf
  }
  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          controller.abort()
          throw new WebContentError('too_large', `响应体超过上限 ${maxBytes} 字节`)
        }
        chunks.push(Buffer.from(value))
      }
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* 已结束/已中止 */
    }
  }
  return Buffer.concat(chunks)
}

/**
 * 拉取文本（HTML/JSON），带整体超时与字节上限。
 * 网络/超时错误映射为 `timeout` / `egress_blocked`。
 */
export async function fetchText(
  url: string,
  opts: OutboundTextOptions = {},
): Promise<{ status: number; text: string; contentType: string; finalUrl: string }> {
  const parsed = assertOutboundHttpUrl(url)
  const timeoutMs = opts.timeoutMs ?? WEB_CONTENT_LIMITS.apiTimeoutMs
  const maxBytes = opts.maxBytes ?? WEB_CONTENT_LIMITS.htmlMaxBytes
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const res = await fetchMediaWithEgressFallback(
      parsed,
      {
        method: 'GET',
        headers: { 'user-agent': BROWSER_UA, ...(opts.headers ?? {}) },
        signal: controller.signal,
        redirect: 'follow',
      },
      { timeoutMs: Math.min(timeoutMs, WEB_CONTENT_LIMITS.apiTimeoutMs), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) },
    )
    if (!res.ok) {
      const mapped = opts.codeOnHttpError?.(res.status)
      if (mapped) throw new WebContentError(mapped.code, mapped.message)
      throw new WebContentError(
        res.status === 408 || res.status === 504 ? 'timeout' : 'unsupported_site',
        `请求失败：HTTP ${res.status}`,
      )
    }
    const buf = await readLimited(res, maxBytes, controller)
    return {
      status: res.status,
      text: new TextDecoder('utf-8').decode(buf),
      contentType: res.headers.get('content-type') ?? '',
      finalUrl: res.url || parsed.toString(),
    }
  } catch (err) {
    if (err instanceof WebContentError) throw err
    if (timedOut || (err instanceof Error && /timeout|abort/i.test(err.name + ' ' + err.message))) {
      throw new WebContentError('timeout', `请求超时（${timeoutMs}ms）：${parsed.hostname}`)
    }
    throw new WebContentError(
      'egress_blocked',
      `出网失败：${err instanceof Error ? err.message : String(err)}`,
      '当前出口到该站点不可达，可稍后重试或换来源。',
    )
  } finally {
    clearTimeout(timer)
  }
}

/** 拉取 JSON（B 站公开接口）。HTTP 非 2xx 映射 `unsupported_site`；超时映射 `timeout`。 */
export async function fetchJson<T = unknown>(url: string, opts: OutboundTextOptions = {}): Promise<T> {
  const { text } = await fetchText(url, opts)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new WebContentError('empty_content', `上游返回的不是合法 JSON：${new URL(url).hostname}`)
  }
}

export interface DownloadToFileOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  maxBytes?: number
  fetchImpl?: typeof fetch
}

export interface DownloadToFileResult {
  filePath: string
  contentType: string
  sizeBytes: number
}

/**
 * 流式下载到本地文件：整体超时 + 字节上限，落盘失败/中断时删除半成品。
 */
export async function downloadToFile(
  url: string,
  filePath: string,
  opts: DownloadToFileOptions = {},
): Promise<DownloadToFileResult> {
  const parsed = assertOutboundHttpUrl(url)
  const timeoutMs = opts.timeoutMs ?? WEB_CONTENT_LIMITS.mediaDownloadTimeoutMs
  const maxBytes = opts.maxBytes ?? WEB_CONTENT_LIMITS.mediaMaxBytes
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  let out: ReturnType<typeof createWriteStream> | null = null
  try {
    const res = await fetchMediaWithEgressFallback(
      parsed,
      {
        method: 'GET',
        headers: { 'user-agent': BROWSER_UA, ...(opts.headers ?? {}) },
        signal: controller.signal,
        redirect: 'follow',
      },
      { timeoutMs: Math.min(timeoutMs, WEB_CONTENT_LIMITS.apiTimeoutMs), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) },
    )
    if (!res.ok) {
      const mappedCode = res.status === 412 || res.status === 403 ? 'needs_login' : 'egress_blocked'
      throw new WebContentError(mappedCode, `下载失败：HTTP ${res.status}`)
    }
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    const declared = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > maxBytes) {
      controller.abort()
      throw new WebContentError('too_large', `文件 ${declared} 字节超过上限 ${maxBytes} 字节`)
    }
    if (!res.body) {
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.byteLength > maxBytes) throw new WebContentError('too_large', `文件超过上限 ${maxBytes} 字节`)
      const { writeFile } = await import('node:fs/promises')
      await writeFile(filePath, buf)
      return { filePath, contentType, sizeBytes: buf.byteLength }
    }
    out = createWriteStream(filePath)
    const closed = once(out, 'close')
    const reader = res.body.getReader()
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          total += value.byteLength
          if (total > maxBytes) {
            controller.abort()
            try {
              await reader.cancel()
            } catch {
              /* ignore */
            }
            throw new WebContentError('too_large', `文件超过上限 ${maxBytes} 字节`)
          }
          if (!out.write(Buffer.from(value))) {
            await once(out, 'drain')
          }
        }
      }
    } finally {
      out.end()
      await closed
    }
    return { filePath, contentType, sizeBytes: total }
  } catch (err) {
    if (out) {
      try {
        out.destroy()
      } catch {
        /* ignore */
      }
    }
    try {
      const { rm } = await import('node:fs/promises')
      await rm(filePath, { force: true })
    } catch {
      /* ignore */
    }
    if (err instanceof WebContentError) throw err
    if (timedOut || (err instanceof Error && /timeout|abort/i.test(err.name + ' ' + err.message))) {
      throw new WebContentError('timeout', `下载超时（${timeoutMs}ms）：${parsed.hostname}`)
    }
    throw new WebContentError(
      'egress_blocked',
      `下载失败：${err instanceof Error ? err.message : String(err)}`,
    )
  } finally {
    clearTimeout(timer)
  }
}

export interface ResolveShortLinkOptions {
  fetchImpl?: typeof fetch
  maxHops?: number
  timeoutMs?: number
}

/**
 * 跟随短链重定向（最多 5 跳），每跳重新做 https + SSRF 校验。
 * 用 `redirect:'manual'` 自己跟，避免 fetch 自动跳转绕过私网校验（与 web_fetch 同款守卫）。
 */
export async function resolveShortLink(
  url: string,
  opts: ResolveShortLinkOptions = {},
): Promise<string> {
  const maxHops = opts.maxHops ?? 5
  const timeoutMs = opts.timeoutMs ?? WEB_CONTENT_LIMITS.apiTimeoutMs
  let current = assertOutboundHttpUrl(url).toString()
  for (let hop = 0; hop <= maxHops; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchMediaWithEgressFallback(
        current,
        {
          method: 'GET',
          headers: { 'user-agent': BROWSER_UA },
          signal: controller.signal,
          redirect: 'manual',
        },
        { timeoutMs, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) },
      )
      // 只需要重定向目标；丢弃 body（避免占用连接/流量）
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        if (!loc) return current
        const next = new URL(loc, current)
        current = assertOutboundHttpUrl(next.toString()).toString()
        continue
      }
      return current
    } catch (err) {
      if (err instanceof WebContentError) throw err
      throw new WebContentError(
        'egress_blocked',
        `短链展开失败：${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      clearTimeout(timer)
    }
  }
  throw new WebContentError('invalid_url', `短链重定向层数超过 ${maxHops} 跳`)
}

/**
 * 只为判定 content-type 的轻量 GET（读响应头后立即取消 body）。
 * 用于通用 URL 在「媒体直链 / 可读网页」之间分派；失败返回 null 交由调用方走 HTML 分支。
 */
export async function sniffContentType(
  url: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ contentType: string; finalUrl: string } | null> {
  let parsed: URL
  try {
    parsed = assertOutboundHttpUrl(url)
  } catch {
    return null
  }
  const timeoutMs = opts.timeoutMs ?? 10_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchMediaWithEgressFallback(
      parsed,
      { method: 'GET', headers: { 'user-agent': BROWSER_UA }, signal: controller.signal, redirect: 'follow' },
      { timeoutMs: Math.min(timeoutMs, 10_000), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) },
    )
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    const finalUrl = res.url || parsed.toString()
    try {
      await res.body?.cancel()
    } catch {
      /* ignore */
    }
    return { contentType, finalUrl }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
