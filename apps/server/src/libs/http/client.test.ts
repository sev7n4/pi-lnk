import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { httpGet, DEFAULT_HTTP_TIMEOUT_MS } from './client'

vi.mock('@lnkpi/agent', () => ({
  upstreamFetch: vi.fn(),
}))

import { upstreamFetch } from '@lnkpi/agent'

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === 'dist' || e === '.git') continue
    const p = join(dir, e)
    if (statSync(p).isDirectory()) walk(p, acc)
    else if (e.endsWith('.ts') && !e.endsWith('.test.ts')) acc.push(p)
  }
  return acc
}

describe('httpGet（统一出网端口）', () => {
  const ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy'] as const
  const savedEnv: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    vi.useFakeTimers()
    vi.clearAllMocks()
  })
  afterEach(() => {
    vi.useRealTimers()
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]
      else process.env[k] = savedEnv[k]
    }
  })

  it('成功：透传 upstreamFetch 的 Response', async () => {
    const fakeRes = {
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => null },
    } as unknown as Response
    ;(upstreamFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(fakeRes)
    const res = await httpGet('http://x/y.png')
    expect(upstreamFetch).toHaveBeenCalledWith('http://x/y.png')
    expect(res).toBe(fakeRes)
  })

  it('黑洞连接：在 timeoutMs 内 reject，不永久挂死', async () => {
    ;(upstreamFetch as unknown as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise<Response>(() => {}),
    )
    const p = httpGet('http://blackhole/z.png', { timeoutMs: 100 })
    const assertion = expect(p).rejects.toThrow(/超时/)
    await vi.advanceTimersByTimeAsync(100)
    await assertion
  })

  it('默认超时 = DEFAULT_HTTP_TIMEOUT_MS', async () => {
    ;(upstreamFetch as unknown as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise<Response>(() => {}),
    )
    const p = httpGet('http://blackhole/a.png')
    const assertion = expect(p).rejects.toThrow(/超时/)
    await vi.advanceTimersByTimeAsync(DEFAULT_HTTP_TIMEOUT_MS)
    await assertion
  })

  it('代理配置存在且目标不在 NO_PROXY 时优先直连 dispatcher（2026-12-31 生产取证）', async () => {
    process.env.HTTPS_PROXY = 'http://172.17.0.1:17891'
    const fakeRes = { ok: true, status: 200 } as unknown as Response
    ;(upstreamFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(fakeRes)
    const dispatcher = { __direct: true }
    const res = await httpGet('https://hima.auto/x.jpg', { directDispatcher: dispatcher })
    expect(res).toBe(fakeRes)
    expect(upstreamFetch).toHaveBeenCalledTimes(1)
    expect(upstreamFetch).toHaveBeenCalledWith('https://hima.auto/x.jpg', { dispatcher })
  })

  it('直连失败时回落默认出口（代理），不影响既有可用链路', async () => {
    process.env.HTTPS_PROXY = 'http://172.17.0.1:17891'
    const fakeRes = { ok: true, status: 200 } as unknown as Response
    ;(upstreamFetch as unknown as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('direct blocked'))
      .mockResolvedValueOnce(fakeRes)
    const res = await httpGet('https://hima.auto/x.jpg', { directDispatcher: { __direct: true } })
    expect(res).toBe(fakeRes)
    expect(upstreamFetch).toHaveBeenCalledTimes(2)
    expect(upstreamFetch).toHaveBeenNthCalledWith(2, 'https://hima.auto/x.jpg')
  })

  it('NO_PROXY 豁免的域名走默认出口，不注入直连 dispatcher', async () => {
    process.env.HTTPS_PROXY = 'http://172.17.0.1:17891'
    process.env.NO_PROXY = 'hima.auto'
    const fakeRes = { ok: true, status: 200 } as unknown as Response
    ;(upstreamFetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(fakeRes)
    const res = await httpGet('https://hima.auto/x.jpg', { directDispatcher: { __direct: true } })
    expect(res).toBe(fakeRes)
    expect(upstreamFetch).toHaveBeenCalledTimes(1)
    expect(upstreamFetch).toHaveBeenCalledWith('https://hima.auto/x.jpg')
  })

  it('R-IO-1 静态判据：upstreamFetch( 仅可出现在统一端口（client.ts）', () => {
    const srcRoot = join(__dirname, '..', '..')
    const files = walk(srcRoot)
    const violators = files.filter((f) => {
      if (!readFileSync(f, 'utf8').includes('upstreamFetch(')) return false
      return !f.endsWith('libs/http/client.ts') && !f.endsWith('http-timeout.util.ts')
    })
    expect(violators).toEqual([])
  })
})
