import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ChannelEgressError,
  fetchChannelModels,
  fetchMediaWithEgressFallback,
  isNoProxyHost,
  shouldFallbackDirect,
} from './outbound-fetch'

const URL_OPENAI = new URL('https://api.openai.com/v1/models')
const URL_DEEPSEEK = new URL('https://api.deepseek.com/models')
const ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy'] as const

function okResponse() {
  return { ok: true, status: 200, json: async () => ({ data: [{ id: 'm1' }] }) } as Response
}

function proxyAbortError() {
  return Object.assign(new TypeError('fetch failed'), {
    cause: new Error('Proxy CONNECT aborted'),
  })
}

describe('outbound-fetch（BYOK 出网有界超时 + 代理故障直连降级）', () => {
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k]
    process.env.HTTPS_PROXY = 'http://172.17.0.1:17891'
    delete process.env.https_proxy
    delete process.env.HTTP_PROXY
    delete process.env.http_proxy
    delete process.env.NO_PROXY
    delete process.env.no_proxy
  })
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  it('NO_PROXY 精确域名与后缀域名均视为直连豁免', () => {
    process.env.NO_PROXY = 'api.stepfun.com,.minimax.io,127.0.0.1'
    expect(isNoProxyHost('api.stepfun.com')).toBe(true)
    expect(isNoProxyHost('api.minimax.io')).toBe(true)
    expect(isNoProxyHost('api.deepseek.com')).toBe(false)
    expect(isNoProxyHost('evil-api.stepfun.com.attacker.test')).toBe(false)
  })

  it('代理楔死时超时有界，并按直连 dispatcher 重试成功', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(proxyAbortError())
      .mockResolvedValueOnce(okResponse())
    const directDispatcher = { __direct: true }

    const out = await fetchChannelModels(URL_DEEPSEEK, { Authorization: 'Bearer k' }, {
      fetchImpl,
      directDispatcher,
      timeoutMs: 500,
    })

    expect(out.route).toBe('direct')
    expect(out.response.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0][1]).toEqual(
      expect.objectContaining({ redirect: 'manual', signal: expect.anything() }),
    )
    expect(fetchImpl.mock.calls[1][1]).toEqual(
      expect.objectContaining({ dispatcher: directDispatcher }),
    )
  })

  it('不注入 dispatcher 时也能从服务端声明依赖加载 undici Agent 完成直连降级', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(proxyAbortError())
      .mockResolvedValueOnce(okResponse())

    const out = await fetchChannelModels(URL_DEEPSEEK, {}, { fetchImpl, timeoutMs: 500 })
    expect(out.route).toBe('direct')
    expect((fetchImpl.mock.calls[1][1] as { dispatcher?: unknown }).dispatcher).toBeDefined()
  })

  it('NO_PROXY 命中时不重复直连重试（首次已是直连）', async () => {
    process.env.NO_PROXY = 'api.stepfun.com'
    const proxyErr = proxyAbortError()
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(proxyErr)

    const err = await fetchChannelModels(new URL('https://api.stepfun.com/v1/models'), {}, {
      fetchImpl,
      directDispatcher: { __direct: true },
      timeoutMs: 500,
    }).catch((e: unknown) => e)
    expect(err).toBe(proxyErr)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('代理与直连均失败时抛 ChannelEgressError 并给出可操作诊断', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(proxyAbortError())

    const err = await fetchChannelModels(URL_DEEPSEEK, {}, {
      fetchImpl,
      directDispatcher: { __direct: true },
      timeoutMs: 500,
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ChannelEgressError)
    expect((err as ChannelEgressError).host).toBe('api.deepseek.com')
    expect((err as ChannelEgressError).message).toContain('出站代理不可用，直连重试仍失败')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('上游 401 原样返回，不触发直连重试', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => '{"error":{"message":"无效的令牌"}}',
    } as Response)

    const out = await fetchChannelModels(URL_OPENAI, {}, {
      fetchImpl,
      directDispatcher: { __direct: true },
      timeoutMs: 500,
    })
    expect(out.route).toBe('default')
    expect(out.response.status).toBe(401)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('永不自行返回的 fetch 被有界超时掐断（忠实模拟 fetch 响应 abort signal）', async () => {
    process.env.NO_PROXY = 'api.deepseek.com'
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
    )
    await expect(
      fetchChannelModels(URL_DEEPSEEK, {}, { fetchImpl, timeoutMs: 40 }),
    ).rejects.toThrow(/upstream timeout after 40ms/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('shouldFallbackDirect 只在配置了代理且未豁免时为真', () => {
    expect(shouldFallbackDirect(URL_DEEPSEEK, proxyAbortError())).toBe(true)
    delete process.env.HTTPS_PROXY
    expect(shouldFallbackDirect(URL_DEEPSEEK, proxyAbortError())).toBe(false)
  })
})

describe('fetchMediaWithEgressFallback（外链/媒体下载直连优先，2026-12-31 上线取证补丁）', () => {
  const ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy'] as const
  const saved: Record<string, string | undefined> = {}
  const MEDIA_URL = new URL('https://hima.auto/a.jpg')
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k]
    process.env.HTTPS_PROXY = 'http://172.17.0.1:17891'
    delete process.env.https_proxy
    delete process.env.HTTP_PROXY
    delete process.env.http_proxy
    delete process.env.NO_PROXY
    delete process.env.no_proxy
  })
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  it('代理存在且未豁免：直连 dispatcher 先行，成功即返回（不碰代理）', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(okResponse())
    const directDispatcher = { __direct: true }
    const res = await fetchMediaWithEgressFallback(MEDIA_URL, {}, { fetchImpl, directDispatcher, timeoutMs: 500 })
    expect(res.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][1]).toEqual(expect.objectContaining({ dispatcher: directDispatcher }))
  })

  it('直连失败（含直连首尝试超时）：回落默认出口（代理）', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
      .mockResolvedValueOnce(okResponse())
    const res = await fetchMediaWithEgressFallback(MEDIA_URL, {}, {
      fetchImpl,
      directDispatcher: { __direct: true },
      timeoutMs: 5000,
      directTimeoutMs: 20,
    })
    expect(res.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect((fetchImpl.mock.calls[1][1] as { dispatcher?: unknown }).dispatcher).toBeUndefined()
  })

  it('直连与默认出口都失败：抛默认出口错误，不静默吞掉', async () => {
    const proxyErr = new Error('proxy tunnel failed')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('direct blocked'))
      .mockRejectedValueOnce(proxyErr)
    const err = await fetchMediaWithEgressFallback(MEDIA_URL, {}, {
      fetchImpl,
      directDispatcher: { __direct: true },
      timeoutMs: 500,
    }).catch((e: unknown) => e)
    expect(err).toBe(proxyErr)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('NO_PROXY 豁免域名：只走默认出口一次，不注入 dispatcher', async () => {
    process.env.NO_PROXY = 'hima.auto'
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(okResponse())
    await fetchMediaWithEgressFallback(MEDIA_URL, {}, {
      fetchImpl,
      directDispatcher: { __direct: true },
      timeoutMs: 500,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect((fetchImpl.mock.calls[0][1] as { dispatcher?: unknown }).dispatcher).toBeUndefined()
  })
})
