import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ConnectorSummary } from '@lnkpi/shared'

/**
 * 连接器前端状态（mcp-connector Task 6）：消费服务端用户 API
 * `GET /api/connectors`、`POST|DELETE /api/connectors/:id/grant`（Task 2），
 * 供 ConnectorSheet 渲染与启用/停用。grant/revoke 成功后重拉清单，
 * 状态（available/ready/needs_auth/…）以服务端为单一真相源。
 */
export const useConnectorStore = defineStore('connectors', () => {
  const items = ref<ConnectorSummary[]>([])

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    })
    if (!res.ok) throw new Error(await res.text())
    return res.json() as Promise<T>
  }

  /** nest 包络解包（与 admin-api unwrap 同族约定）：GET /api/connectors 返回 {code,message,data}，
   *  2026-11-30 生产 CDP 实证：漏解包 ⇒ items 被赋成整个包络对象 ⇒ v-for 零行
   *  ⇒ 面板恒显「暂无可用连接器」（用户视角连接器入口全断）。 */
  function unwrapList(body: unknown): ConnectorSummary[] {
    if (Array.isArray(body)) return body
    const data = (body as { data?: unknown } | null)?.data
    return Array.isArray(data) ? data : []
  }

  async function load() {
    items.value = unwrapList(await request<unknown>('/connectors'))
  }

  async function grant(id: string, sessionId: string) {
    await request(`/connectors/${id}/grant`, { method: 'POST', body: JSON.stringify({ sessionId }) })
    await load()
  }

  async function revoke(id: string, sessionId: string) {
    await request(`/connectors/${id}/grant`, { method: 'DELETE', body: JSON.stringify({ sessionId }) })
    await load()
  }

  return { items, load, grant, revoke }
})
