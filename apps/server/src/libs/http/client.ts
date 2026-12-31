/**
 * 统一出网 HTTP client 端口（主线 B / 治本 R-IO-1）。
 *
 * 所有下行网络调用必须走这里，禁止在业务代码里直接 `upstreamFetch(url)` 或手写
 * `withTimeout(upstreamFetch(url), ...)`：超时护栏集中在端口内，单点连接被黑洞时
 * 最坏 timeoutMs 内 fail-soft，不再整轮挂死（agent.service.pi-runtime 识图用例曾在
 * CI 无网络环境触发 vitest 5s 超时；生产中是用户上传参考图后整轮无响应）。
 *
 * 上游 `upstreamFetch`（@lnkpi/agent）只传 url、不认 AbortSignal；本端口用
 * `withTimeout` 在调用方层强制截断（与下游是否认 signal 解耦）。默认 5000ms，
 * 调用方可按场景覆盖（如视频预检拒绝路径预算更紧，见 upstream-ref-downscale.ts 注释）。
 */
import { upstreamFetch } from '@lnkpi/agent'
import { withTimeout } from '../../http-timeout.util'
import { isNoProxyHost, isProxyConfigured, loadDirectDispatcher } from '../../provider/outbound-fetch'

export interface HttpGetOptions {
  /** 硬超时（ms）。默认 5000。黑洞连接下最坏该时长内 reject。 */
  timeoutMs?: number
  /** 测试注入缝：直连 dispatcher（生产由 undici Agent 动态加载）。 */
  directDispatcher?: unknown
}

export const DEFAULT_HTTP_TIMEOUT_MS = 5000

function parseUrl(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/**
 * 统一出网 GET 端口：封装 upstreamFetch + 硬超时护栏。
 *
 * 2026-12-31 生产取证：容器带 `HTTP(S)_PROXY` + `NODE_USE_ENV_PROXY=1`，代理隧道对外域不可用
 * （hima.auto 经代理超时 / 隧道断开），直连却 200/131ms ⇒ 代理配置存在且目标不在 NO_PROXY 时
 * 先试直连 dispatcher，失败再回落默认出口（代理）。复用 provider/outbound-fetch 的降级设施。
 */
export async function httpGet(url: string, opts: HttpGetOptions = {}): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS
  const label = `参考图下载 ${url}`
  const parsed = parseUrl(url)
  const proxyCandidate = parsed !== null && isProxyConfigured() && !isNoProxyHost(parsed.hostname)
  if (!proxyCandidate) {
    return withTimeout(upstreamFetch(url), timeoutMs, label)
  }
  const dispatcher = opts.directDispatcher ?? (await loadDirectDispatcher())
  if (!dispatcher) {
    return withTimeout(upstreamFetch(url), timeoutMs, label)
  }
  try {
    return await withTimeout(upstreamFetch(url, { dispatcher }), timeoutMs, label)
  } catch (directErr) {
    try {
      return await withTimeout(upstreamFetch(url), timeoutMs, label)
    } catch {
      throw directErr
    }
  }
}

/** 实例形态，便于注入/替换（测试可整体 mock 这一层）。 */
export const httpClient = { get: httpGet }
