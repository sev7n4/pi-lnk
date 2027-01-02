import { api } from './api'
import { getCanvasClientId } from '@/utils/canvasClientId'
import type { AxiosRequestConfig } from 'axios'
import type { GenerationDiagnostic } from '@lnkpi/shared'

export const canvasApi = {
  /** config 仅在项目抽屉调用处带 15s 超时（弱网兜底，见 AgentSideRail.loadProjects） */
  list: (config?: AxiosRequestConfig) => api.get('/agent/canvas/list', config),
  /** config 可带客户端超时（新建通道收敛后由 CanvasesPage 传 20s，见 useProjectWorkspace.create） */
  create: (title?: string, config?: AxiosRequestConfig) =>
    api.post('/agent/canvas/create', { title }, config),
  update: (id: string, data: { title?: string; canvasData?: unknown }) =>
    api.put('/agent/canvas/update', { id, ...data }),
  /** 自定义项目封面（null = 恢复自动）；只写 Session.pinnedCoverNodeId 指针。 */
  setCover: (id: string, coverNodeId: string | null) =>
    api.patch('/agent/canvas/cover', { id, coverNodeId }),
  /** 上传本地图片作为项目封面：落盘 + 治理写图片节点 + 置顶指针。 */
  uploadCover: (id: string, file: File) => {
    const form = new FormData()
    form.append('id', id)
    form.append('file', file)
    return api.post<{ data: { coverUrl: string; coverNodeId: string; pinnedCoverNodeId: string } }>(
      '/agent/canvas/cover/upload',
      form,
    )
  },
  /**
   * P1-C C1b（规格 2026-11-02 §3.2）：ops 级画布写主通道。
   * 载荷 ops 由 canvasDiff 产出（服务端白名单再收敛一次）；空 diff 由调用方拦下（零请求）。
   */
  patchCanvas: (id: string, ops: unknown[]) =>
    api.patch<{ data: { applied: number } }>(`/sessions/${id}/canvas`, { ops }, {
      headers: { 'x-lnkpi-canvas-client': getCanvasClientId() },
    }),
  /**
   * SP-D（ADR-0014）：手拉边落库走服务端统一校验通道（端点存在/禁自环/禁成环 fail-closed），
   * 与 agent connect_nodes 同一服务方法；硬非法 ⇒ 400，message 逐条点名 `source -> target (reason)`。
   */
  connectNodes: (sessionId: string, edges: Array<{ source: string; target: string }>) =>
    api.post('/agent/canvas/connect-nodes', { sessionId, edges }),
  optimizePrompt: (prompt: string, style?: string) =>
    api.post<{ data: { optimized: string } }>('/agent/chat/optimize-prompt', { prompt, style }),
  confirmMaterialPlatformFallback: (id: string) =>
    api.post(`/agent/canvas/material/${id}/confirm-platform-fallback`, {}, { timeout: 120_000 }),
  cancelMaterialPlatformFallback: (id: string) =>
    api.post(`/agent/canvas/material/${id}/cancel-platform-fallback`),
  cancelMaterial: (id: string) => api.post(`/agent/canvas/material/${id}/cancel`),
  getMaterialDiagnostic: (id: string) =>
    api
      .get<{ data: GenerationDiagnostic }>(`/agent/canvas/material/${id}/diagnostic`)
      .then((r) => r.data.data),
  /** Phase 2c.1: Nest Jwt clear pending_confirm → draft (browser path). */
  clearProposeGeneration: (sessionId: string, nodeId: string) =>
    api.post<{ data: { nodeId: string; status: 'draft' } }>('/agent/clear-propose', {
      sessionId,
      nodeId,
    }),
  /**
   * A2-3：用户在交回卡片上点选修复项 ⇒ 事务重新武装（`awaiting_user → running`）。
   *
   * ⭐ **只允许零付费重试动作**（与服务端 DTO 白名单同款）⇒ 前端侧也不存在付费入口。
   * ⚠️ 失败响应体带 `data.reason`（`option_not_executable` / `option_not_in_handoff` / …）
   * ⇒ 调用方可给出**精确**提示，而不是一律「操作失败」（用户点了没反应）。
   */
  rearmDeliveryExecution: (sessionId: string, nodeId: string, choiceKind: string) =>
    api.post('/agent/delivery-execution/rearm', { sessionId, nodeId, choiceKind }),
  /**
   * G-1b：「替换素材」（零付费）—— 用户上传新素材替换某个 clip 的素材，
   * 服务端完成「素材回写 → 轨道素材刷新 → 事务重新武装」整条链。
   *
   * ⚠️ **只接受已上传素材的地址**（不接受任何生成指令）⇒ 协议层就不可能触发付费生成。
   * ⚠️ **目标是否可替换由服务端判定**（交回件的 `replaceableNodeIds`）⇒ 客户端无法自造替换目标。
   * ⚠️ 失败响应体带 `data.reason`（`node_not_replaceable` / `material_write_skipped` / …）
   * ⇒ 调用方可给出**精确**提示，而不是一律「操作失败」。
   */
  replaceDeliveryMaterial: (
    sessionId: string,
    nodeId: string,
    replaceNodeId: string,
    url: string,
  ) =>
    api.post('/agent/delivery-execution/replace-material', {
      sessionId,
      nodeId,
      replaceNodeId,
      url,
    }),
}
