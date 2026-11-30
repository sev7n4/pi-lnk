import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// 2026-11-30 生产 CDP 实证回归（两处）：
// ① 鉴权：必须走统一 `api` 实例（自动注入 Bearer）——原裸 fetch 无头 ⇒ 401 ⇒ 面板报错；
// ② 解包：GET /api/connectors 返回 nest 包络 {code,message,data}，原把整个包络赋给
//    items ⇒ v-for 零行 ⇒ 恒显「暂无可用连接器」。本文件把两条契约同时钉死。
vi.mock('../services/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

import { useConnectorStore } from './connectors'
import { api } from '../services/api'

const mockedApi = vi.mocked(api, true)
const envelope = (list: unknown) => ({ data: { code: 0, message: 'ok', data: list } })

describe('useConnectorStore 包络解包与统一鉴权实例（生产实证回归）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })
  afterEach(() => vi.restoreAllMocks())

  it('load() 走 api.get 并把包络 data 解包为 items 数组', async () => {
    mockedApi.get.mockResolvedValue(envelope([
      { id: 'filesystem-demo', label: 'Filesystem（示例）', description: 'd', status: 'available', toolCount: 11, authRequired: false },
    ]) as never)
    const store = useConnectorStore()
    await store.load()
    expect(mockedApi.get).toHaveBeenCalledWith('/connectors')
    expect(Array.isArray(store.items)).toBe(true)
    expect(store.items).toHaveLength(1)
    expect(store.items[0].id).toBe('filesystem-demo')
  })

  it('load(sessionId) 带 sessionId 查询参数（#1046：状态与会话级 grant/revoke 同维度）', async () => {
    mockedApi.get.mockResolvedValue(envelope([]) as never)
    const store = useConnectorStore()
    await store.load('sess-1')
    expect(mockedApi.get).toHaveBeenCalledWith('/connectors?sessionId=sess-1')
  })

  it('grant/revoke 后的重拉同样带 sessionId（#1046：刷新不得回退用户级聚合）', async () => {
    mockedApi.post.mockResolvedValue(envelope({}) as never)
    mockedApi.delete.mockResolvedValue(envelope({}) as never)
    mockedApi.get.mockResolvedValue(envelope([]) as never)
    const store = useConnectorStore()
    await store.grant('filesystem-demo', 's1')
    await store.revoke('filesystem-demo', 's1')
    expect(mockedApi.get).toHaveBeenNthCalledWith(1, '/connectors?sessionId=s1')
    expect(mockedApi.get).toHaveBeenNthCalledWith(2, '/connectors?sessionId=s1')
  })

  it('grant 走 api.post 后重拉清单并解包（状态翻转为 ready）', async () => {
    let status = 'available'
    mockedApi.post.mockResolvedValue(envelope({}) as never)
    mockedApi.get.mockImplementation(async () => envelope([
      { id: 'filesystem-demo', label: 'F', description: 'd', status, toolCount: 11, authRequired: false },
    ]) as never)
    const store = useConnectorStore()
    const p = store.grant('filesystem-demo', 's1')
    status = 'ready'
    await p
    expect(mockedApi.post).toHaveBeenCalledWith('/connectors/filesystem-demo/grant', { sessionId: 's1' })
    expect(store.items[0].status).toBe('ready')
  })

  it('revoke 走 api.delete（data 传 sessionId）后重拉（状态回 available）', async () => {
    let status = 'ready'
    mockedApi.delete.mockResolvedValue(envelope({}) as never)
    mockedApi.get.mockImplementation(async () => envelope([
      { id: 'filesystem-demo', label: 'F', description: 'd', status, toolCount: 11, authRequired: false },
    ]) as never)
    const store = useConnectorStore()
    const p = store.revoke('filesystem-demo', 's1')
    status = 'available'
    await p
    expect(mockedApi.delete).toHaveBeenCalledWith('/connectors/filesystem-demo/grant', { data: { sessionId: 's1' } })
    expect(store.items[0].status).toBe('available')
  })

  it('畸形响应（data 缺失/非数组）⇒ items 回退为空数组而非包络对象', async () => {
    mockedApi.get.mockResolvedValue({ data: { code: 0, message: 'ok' } } as never)
    const store = useConnectorStore()
    await store.load()
    expect(Array.isArray(store.items)).toBe(true)
    expect(store.items).toHaveLength(0)
  })
})
