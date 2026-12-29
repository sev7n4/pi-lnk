import { api } from './api'

export interface Story {
  id: string
  title: string
  synopsis: string
  sessionId?: string | null
  status: string
  episodeCount: number
  coverUrl?: string | null
  createdAt: string
  updatedAt: string
}

export const storiesApi = {
  list: () => api.get<{ data: Story[] }>('/stories'),
  /**
   * 按 sessionId **过滤**列出故事（P3-M1 复审 F3：判据同源 + 避免全量拉取）。
   *
   * ⚠️ `GET /api/stories?sessionId=` 的服务端过滤条件与 web 的判定口径一致
   *    （服务端 `where = { userId, sessionId }` ⇒ 只看**本用户的**、归属该 session 的 Story）
   *    ⇒ 与建链门（服务端 `where = { sessionId, userId }`）**同源**。
   * ⚠️ `list()`（不带参数）行为**完全不变** ⇒ StoriesPage 零回归。
   */
  listBySession: (sessionId: string) =>
    api.get<{ data: Story[] }>(`/stories?sessionId=${encodeURIComponent(sessionId)}`),
  create: (data: { title: string; synopsis?: string; episodeCount?: number }) =>
    api.post<{ data: Story }>('/stories', data),
  get: (id: string) => api.get<{ data: Story }>(`/stories/${id}`),
}
