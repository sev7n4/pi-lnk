import type { CharacterCardVersionInput } from '@lnkpi/shared'
import { api } from './api'

export interface CharacterCardVersionView {
  id: string
  versionNo: number
  digest: string
  turnaroundUrl: string
  turnaroundSource?: { source: 'generated' | 'upload'; sourceNodeId?: string; assetId?: string }
  anchorPhrase: string
  immutableTraits: Record<string, unknown>
  voiceProfileId: string
  voiceSource?: string
  voiceRefUrl?: string | null
  createdAt?: string
}

export interface CharacterCardView {
  id: string
  name: string
  alias: string
  status: string
  currentVersionId: string | null
  currentVersion?: CharacterCardVersionView | null
  digest?: string | null
  /** 管理台统计：该卡全部绑定数 / 钉住旧版本的绑定数 */
  bindingCount?: number
  staleBindingCount?: number
  versions?: CharacterCardVersionView[]
  impact?: string
  createdAt?: string
  updatedAt?: string
}

/**
 * 会话内角色卡绑定事实（锁定边 / 节点锁标记的数据源）。
 *
 * ⭐ `boundVersionNo` = 绑定钉住的版本；`currentVersionNo` = 角色卡当前版本；
 * 两者不等即「版本落后」⇒ 锁定边与节点锁标记转琥珀告警。
 */
export interface CharacterCardSessionBinding {
  id: string
  nodeId: string
  slot: string
  cardVersionId: string
  cardId: string | null
  cardName: string
  boundVersionNo: number | null
  currentVersionNo: number | null
  stale: boolean
  sourceNodeId: string | null
  edgeId: string | null
  status: string | null
}

export const characterCardsApi = {
  list: (status?: string) =>
    api.get<{ data: CharacterCardView[] }>(`/character-cards${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  get: (id: string) => api.get<{ data: CharacterCardView }>(`/character-cards/${id}`),
  impact: (id: string) => api.get<{ data: string }>(`/character-cards/impact/${id}`),
  nodeBindings: (sessionId: string, nodeId: string) =>
    api.get<{ data: Array<{ slot: string; cardVersionId: string; cardId: string | null; cardName: string; versionNo: number | null; status: string | null }> }>(
      `/character-cards/binding?sessionId=${encodeURIComponent(sessionId)}&nodeId=${encodeURIComponent(nodeId)}`,
    ),
  /** 会话内全部绑定（画布渲染锁定边 + 节点锁标记）。 */
  sessionBindings: (sessionId: string) =>
    api.get<{ data: CharacterCardSessionBinding[] }>(
      `/character-cards/session-bindings?sessionId=${encodeURIComponent(sessionId)}`,
    ),
  create: (data: { name: string; alias?: string; snapshot: CharacterCardVersionInput }) =>
    api.post<{ data: { cardId: string; versionId: string; versionNo: number } }>('/character-cards', data),
  update: (id: string, data: { name?: string; alias?: string; snapshot?: CharacterCardVersionInput }) =>
    api.post<{ data: Record<string, unknown> }>(`/character-cards/${id}/update`, data),
  remove: (id: string) =>
    api.post<{ data: { archived?: boolean; deleted?: boolean; impact?: string } }>(`/character-cards/${id}/delete`, {}),
  bind: (data: {
    action?: 'bind' | 'unbind'
    sessionId: string
    nodeId?: string
    slot?: string
    cardVersionId?: string
    /** 画布上角色卡复合节点的 id（乙方案：来源锚点） */
    sourceNodeId?: string
    /** 对应画布边 id（乙方案：边是绑定的视图） */
    edgeId?: string
  }) => api.post<{ data: Record<string, unknown> }>('/character-cards/bind', data),
}
