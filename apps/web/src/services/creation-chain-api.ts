import { api } from './api'

/**
 * 七步链 UI 视图契约（本地字面量类型，不 import @lnkpi/shared 的 chainPlanDigest——
 * 它依赖 node:crypto，见 Task 1 deferred minor）。
 *
 * ⚠️ 响应形状对齐 Task 4 `apps/server/src/agent/creation-chain.controller.ts`：
 * 该控制器直接返回裸对象（无 `{ code, message, data }` 信封），与 sessions/stories
 * 控制器的 `{ data }` 约定不同；前端类型按 controller 实装对齐，不做猜测性二次解包。
 */
export type CreationChainStageId = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7'
export type CreationChainStageStatus = 'pending' | 'running' | 'done' | 'stale' | 'failed'
export type CreationChainConfirmation = 'soft' | 'hard_freeze' | 'hard_execute' | 'none'
export type CreationChainExecutionState = 'running' | 'awaiting_user' | 'needs_repair' | 'completed' | 'cancelled'

/** 与 shared `ChainStageFact` 同形；P0 只消费 status / artifactNodeId。 */
export interface CreationChainStageView {
  stageId: CreationChainStageId
  status: CreationChainStageStatus
  artifactNodeId?: string
  artifactHash?: string
  autoRerunCount: number
  confirmed?: boolean
}

export interface CreationChainFactsView {
  planDigest: string
  state: CreationChainExecutionState
  stages: CreationChainStageView[]
  storyContentHash?: string
  storyLockedVersion?: number
  pendingScriptFreezeApproved: boolean
}

/** `GET /api/creation-chains/:sessionId` 的直返对象。 */
export interface CreationChainView {
  id: string
  sessionId: string
  storyId?: string | null
  format: 'drama_short' | 'drama_long'
  state: CreationChainExecutionState
  currentStage: CreationChainStageId
  planDigest: string
  plan?: unknown
  stages: CreationChainStageView[]
  facts: CreationChainFactsView
}

/** `POST /api/creation-chains/:chainId/impact` 直返的 `ChainImpact`。 */
export interface CreationChainImpactView {
  affectedStages: CreationChainStageId[]
  affectedNodeIds: string[]
  autoRerunStages: CreationChainStageId[]
  manualConfirmStages: CreationChainStageId[]
  requireReconfirm: boolean
}

export const creationChainApi = {
  /**
   * 默认无链时服务端按 compilePlan('drama_short') 建链（画布按需使用）；
   * 传 `{ create: false }` 走只读模式 `?create=false`：无链返回 `null` 且零写库
   * （故事列表等批量展示入口必须使用，浏览不得静默建链）。
   * 两种模式均需鉴权 + 会话属主校验（404/403）。
   */
  get: (sessionId: string, opts?: { create?: boolean }) =>
    api.get<CreationChainView | null>(
      `/creation-chains/${sessionId}${opts?.create === false ? '?create=false' : ''}`,
    ),
  /** 仅允许从 S1..S6 回溯（S7 为终态，传 S7 会被服务端 400 拒绝）。 */
  impact: (chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>) =>
    api.post<CreationChainImpactView>(`/creation-chains/${chainId}/impact`, { fromStage }),
}
