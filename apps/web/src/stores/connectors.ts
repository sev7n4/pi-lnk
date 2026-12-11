import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ConnectorSummary } from '@lnkpi/shared'
import { api } from '../services/api'

/**
 * 连接器前端状态（mcp-connector Task 6）：消费服务端用户 API
 * `GET /api/connectors`、`POST|DELETE /api/connectors/:id/grant`（Task 2），
 * 供 ConnectorSheet 渲染与启用/停用。grant/revoke 成功后重拉清单，
 * 状态（available/ready/needs_auth/…）以服务端为单一真相源。
 *
 * 2026-11-30 生产 CDP 实证两处回归修复：
 * ① 鉴权必须走统一 `api` 实例（自动注入 `Authorization: Bearer <localStorage.token>`）；
 *    原裸 fetch 无头 ⇒ 401 ⇒ 面板行内报错。
 * ② 响应必须解包 nest 包络：原把 `{code,message,data}` 整个赋给 items ⇒
 *    v-for 零行 ⇒ 恒显「暂无可用连接器」（#1038 同族，消费侧）。
 */
export const useConnectorStore = defineStore('connectors', () => {
  const items = ref<ConnectorSummary[]>([])

  function unwrapList(body: unknown): ConnectorSummary[] {
    if (Array.isArray(body)) return body
    const data = (body as { data?: unknown } | null)?.data
    return Array.isArray(data) ? data : []
  }

  async function load(sessionId?: string) {
    // 2026-11-30 生产实证（#1046）：grant/revoke 是 (user, session, connector) 三元组，
    // 状态查询必须带 sessionId 会话级过滤——不带时服务端回退用户级聚合，其它会话的
    // 陈旧 grant 会让本会话面板误显「停用」且 grant 按钮不渲染 ⇒ 新会话无法启用连接器。
    const res = await api.get<unknown>(sessionId ? `/connectors?sessionId=${encodeURIComponent(sessionId)}` : '/connectors')
    items.value = unwrapList(res.data)
  }

  async function grant(id: string, sessionId: string) {
    await api.post(`/connectors/${id}/grant`, { sessionId })
    await load(sessionId)
  }

  async function revoke(id: string, sessionId: string) {
    await api.delete(`/connectors/${id}/grant`, { data: { sessionId } })
    await load(sessionId)
  }

  return { items, load, grant, revoke }
})
