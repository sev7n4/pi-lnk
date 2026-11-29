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

  async function load() {
    items.value = await request<ConnectorSummary[]>('/connectors')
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
