import { boundedFetch } from '@lnkpi/agent'

/**
 * BYOK 拉取模型出网层（架构止血 + 治本）。
 *
 * 生产事故（2026-12-26）：容器 `HTTP(S)_PROXY=http://172.17.0.1:17891` 指向
 * 宿主 socat → `127.0.0.1:17890` 的个人机 SSH 反向隧道；隧道楔死时 TCP 监听仍在、
 * `Proxy CONNECT aborted` / 连接超时。此前靠手工维护 `NO_PROXY` 白名单决定哪些
 * 域名直连：白名单外的 deepseek / 火山引擎 / apimart 全部挂死，且 `pullModels`
 * 用裸 fetch 无超时 ⇒ 只能等前端取消（nginx 499）。
 *
 * 本模块把「直连豁免」从**静态域名白名单**升级为**有界超时 + 运行时故障降级**：
 *   1. 所有 BYOK 拉取统一走 `boundedFetch` 有界超时，不再无限等待；
 *   2. 若目标域名经代理连接失败（隧道楔死/超时），自动用 undici `Agent`
 *      直连重试一次（SSRF 校验仍在调用方 `assertSafeOutboundUrl` 完成，不绕过）；
 *   3. 直连仍失败 ⇒ 抛结构化 `ChannelEgressError`，给出「代理/直连」明确诊断，
 *      不再把出口故障伪装成「Key 无效」或让用户干等。
 *
 * 等价物复用：`boundedFetch`（`packages/agent/src/tools/upstream-fetch.ts`）与
 * `upstream-probe.service.ts` 的动态 `import('undici')` dispatcher 模式，
 * 不新造超时机制、不把 undici 变成静态依赖。
 */

/** 单次拉取尝试上限（ms）。12s 足以覆盖正常 /models（实测 0.13~1.3s），又能快速失败。 */
export const CHANNEL_MODELS_FETCH_TIMEOUT_MS = 12_000

export type OutboundRoute = 'default' | 'direct'

export class ChannelEgressError extends Error {
  constructor(
    readonly host: string,
    readonly reason: string,
  ) {
    super(`无法连接渠道网关 ${host}（${reason}）`)
    this.name = 'ChannelEgressError'
  }
}

type BoundedFetchInit = Parameters<typeof boundedFetch>[2] & { dispatcher?: unknown }

export type OutboundFetchDeps = {
  fetchImpl?: typeof fetch
  directDispatcher?: unknown
  timeoutMs?: number
}

function splitEnvList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

/** 与 Node EnvHttpProxyAgent 的 NO_PROXY 语义对齐：精确域名或后缀域名豁免。 */
export function isNoProxyHost(host: string): boolean {
  const lower = host.toLowerCase()
  const entries = [
    ...splitEnvList(process.env.NO_PROXY),
    ...splitEnvList(process.env.no_proxy),
  ]
  return entries.some((entry) => {
    if (entry === '*') return true
    const clean = entry.startsWith('.') ? entry.slice(1) : entry
    const bare = clean.split(':')[0] ?? clean
    return lower === bare || lower.endsWith(`.${bare}`)
  })
}

export function isProxyConfigured(): boolean {
  return Boolean(
    process.env.HTTPS_PROXY
    || process.env.https_proxy
    || process.env.HTTP_PROXY
    || process.env.http_proxy,
  )
}

function errText(err: unknown): string {
  if (!(err instanceof Error)) return String(err ?? '')
  const cause = err.cause
  const causeText = cause instanceof Error ? `${cause.message} ${String((cause as { code?: string }).code ?? '')}` : ''
  return `${err.name} ${err.message} ${causeText}`
}

/** 判定是否为「出站代理链路」故障（而非上游业务错误）。 */
export function isProxyTunnelFailure(err: unknown): boolean {
  const text = errText(err)
  return (
    /Proxy CONNECT aborted/i.test(text)
    || /UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND/i.test(text)
    || /TimeoutError|AbortError|timed? ?out/i.test(text)
    || /socket hang up|proxy/i.test(text)
  )
}

export function shouldFallbackDirect(url: URL, err: unknown): boolean {
  return isProxyConfigured() && !isNoProxyHost(url.hostname) && isProxyTunnelFailure(err)
}

/** 动态加载 undici Agent（直连 dispatcher），避免 undici 成为静态依赖。 */
export async function loadDirectDispatcher(): Promise<unknown | undefined> {
  try {
    const specifier = 'undici'
    const mod = (await import(/* @vite-ignore */ specifier)) as { Agent?: new () => unknown }
    return mod.Agent ? new mod.Agent() : undefined
  } catch {
    return undefined
  }
}

/** 直连首尝试上限：fetch 只等到响应头，15s 足够覆盖正常 CDN；代理楔死时也不至于占死长超时。 */
export const MEDIA_DIRECT_FIRST_TIMEOUT_MS = 15_000

export type MediaEgressFetchDeps = OutboundFetchDeps & {
  /** 直连首尝试上限（ms），缺省 min(timeoutMs, 15s)。 */
  directTimeoutMs?: number
}

/**
 * 媒体/外链下载出网（2026-12-31 生产上线取证补丁）：
 * 生产 api 容器带 `HTTP(S)_PROXY=http://172.17.0.1:17891`（宿主 SSH 反向隧道，**楔死/限域**）
 * 且 `NODE_USE_ENV_PROXY=1` ⇒ 裸 `fetch` / `upstreamFetch` 对外域（hima.auto 等）经代理失败或挂到超时，
 * 而容器直连外域正常（实测 hima.auto 200/131ms）。
 * ⇒ 代理配置存在且目标不在 NO_PROXY 时，先用 undici `Agent` 直连尝试；直连失败再回落默认出口（代理）。
 * 复用既有 `loadDirectDispatcher` / `fetchChannelModels` 的降级模式，不新造超时机制。
 */
export async function fetchMediaWithEgressFallback(
  url: string | URL,
  init: RequestInit = {},
  deps: MediaEgressFetchDeps = {},
): Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const target = typeof url === 'string' ? new URL(url) : url
  const timeoutMs = deps.timeoutMs ?? CHANNEL_MODELS_FETCH_TIMEOUT_MS
  if (isProxyConfigured() && !isNoProxyHost(target.hostname)) {
    const dispatcher = deps.directDispatcher ?? (await loadDirectDispatcher())
    if (dispatcher) {
      try {
        return await boundedFetch(fetchImpl, target, {
          ...init,
          timeoutMs: deps.directTimeoutMs ?? Math.min(timeoutMs, MEDIA_DIRECT_FIRST_TIMEOUT_MS),
          dispatcher,
        })
      } catch {
        // 直连失败（无路由 / 超时 / 被拦）⇒ 回落默认出口（代理）；默认出口的结果/错误以它为准
      }
    }
  }
  return boundedFetch(fetchImpl, target, { ...init, timeoutMs })
}

/**
 * 拉取渠道模型列表：有界超时 + 代理故障时自动直连重试。
 * 返回 HTTP Response（含 401/404 等业务状态），仅网络/出口层失败才抛错。
 */
export async function fetchChannelModels(
  url: URL,
  headers: Record<string, string>,
  deps: OutboundFetchDeps = {},
): Promise<{ response: Response; route: OutboundRoute }> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const init: BoundedFetchInit = {
    method: 'GET',
    redirect: 'manual',
    headers,
    timeoutMs: deps.timeoutMs ?? CHANNEL_MODELS_FETCH_TIMEOUT_MS,
  }

  try {
    return { response: await boundedFetch(fetchImpl, url, init), route: 'default' }
  } catch (err) {
    if (!shouldFallbackDirect(url, err)) throw err

    const dispatcher = deps.directDispatcher ?? (await loadDirectDispatcher())
    if (!dispatcher) {
      throw new ChannelEgressError(
        url.hostname,
        '出站代理不可用且无法切换直连，请检查服务器出口配置',
      )
    }
    try {
      const response = await boundedFetch(fetchImpl, url, {
        ...init,
        dispatcher,
      })
      return { response, route: 'direct' }
    } catch {
      throw new ChannelEgressError(
        url.hostname,
        '出站代理不可用，直连重试仍失败；请稍后重试或联系运维恢复代理隧道',
      )
    }
  }
}
