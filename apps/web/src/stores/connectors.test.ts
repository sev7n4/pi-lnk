import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useConnectorStore } from './connectors'

/**
 * 2026-11-30 生产 CDP 实证回归：GET /api/connectors 返回 nest 包络 {code,message,data}，
 * store.load() 漏解包 ⇒ items 被赋成整个包络对象 ⇒ ConnectorSheet v-for 零行
 * ⇒ 面板恒显「暂无可用连接器」（用户视角连接器入口全断）。
 * 本文件把「items 必须是 data 数组」钉死。
 */

const envelope = (list: unknown) => ({
  ok: true,
  json: async () => ({ code: 0, message: 'ok', data: list }),
})

function stubFetch(list: unknown, calls: string[] = []) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${String(input)}`)
    if (String(input).includes('/connectors') && (init?.method ?? 'GET') === 'GET') {
      return envelope(list) as unknown as Response
    }
    return envelope({}) as unknown as Response
  })
}

describe('useConnectorStore 包络解包（生产实证回归）', () => {
  beforeEach(() => setActivePinia(createPinia()))
  const prevFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = prevFetch; vi.restoreAllMocks() })

  it('load() 把包络 data 解包为 items 数组（而不是整个包络对象）', async () => {
    const calls: string[] = []
    globalThis.fetch = stubFetch([
      { id: 'filesystem-demo', label: 'Filesystem（示例）', description: 'd', status: 'available', toolCount: 11, authRequired: false },
    ], calls) as typeof fetch
    const store = useConnectorStore()
    await store.load()
    expect(Array.isArray(store.items)).toBe(true)
    expect(store.items).toHaveLength(1)
    expect(store.items[0].id).toBe('filesystem-demo')
    expect(calls.some((c) => c === 'GET /api/connectors')).toBe(true)
  })

  it('grant 成功后重拉清单并解包（状态翻转为 ready）', async () => {
    let list: Array<Record<string, unknown>> = [
      { id: 'filesystem-demo', label: 'F', description: 'd', status: 'available', toolCount: 11, authRequired: false },
    ]
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const path = String(input)
      if (path.includes('/grant') && method === 'POST') {
        list = [{ ...list[0], status: 'ready' }]
        return envelope({}) as unknown as Response
      }
      return envelope(list) as unknown as Response
    }) as typeof fetch
    const store = useConnectorStore()
    await store.grant('filesystem-demo', 's1')
    expect((store.items[0] as { status: string }).status).toBe('ready')
  })

  it('畸形响应（data 缺失/非数组）⇒ items 回退为空数组而非包络对象', async () => {
    globalThis.fetch = stubFetch({ evil: true }) as typeof fetch
    const store = useConnectorStore()
    await store.load()
    expect(Array.isArray(store.items)).toBe(true)
    expect(store.items).toHaveLength(0)
  })
})
