import { api } from './api'

/**
 * 七步链 UI 视图契约（本地字面量类型，不 import @lnkpi/shared 的 chainPlanDigest——
 * 它依赖 node:crypto，见 Task 1 deferred minor）。
 *
 * ⚠️ 响应形状对齐 `apps/server/src/agent/creation-chain.controller.ts`：
 * 该控制器直接返回裸对象（无 `{ code, message, data }` 信封），与 sessions/stories
 * 控制器的 `{ data }` 约定不同；前端类型按 controller 实装对齐，不做猜测性二次解包。
 */
export type CreationChainStageId = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7'
export type CreationChainStageStatus = 'pending' | 'running' | 'done' | 'stale' | 'failed'
export type CreationChainConfirmation = 'soft' | 'hard_freeze' | 'hard_execute' | 'none'
export type CreationChainExecutionState = 'running' | 'awaiting_user' | 'needs_repair' | 'completed' | 'cancelled'

/**
 * 建链篇幅参数闭集（P3 spec D4）：**不是题材策略**，只有短剧 / 长剧集两档。
 * ⛔ 本地字面量类型（不 import @lnkpi/shared —— 见文件头约定）。
 */
export type CreationChainFormat = 'drama_short' | 'drama_long'

/** 与 shared `ChainStageFact` 同形；P0 消费 status / artifactNodeId(s)。 */
export interface CreationChainStageView {
  stageId: CreationChainStageId
  status: CreationChainStageStatus
  artifactNodeId?: string
  artifactNodeIds?: string[]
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
  format: CreationChainFormat
  state: CreationChainExecutionState
  currentStage: CreationChainStageId
  planDigest: string
  plan?: unknown
  stages: CreationChainStageView[]
  facts: CreationChainFactsView
}

/** `POST /api/creation-chains/:chainId/impact/preview|confirm` 直返的 `ChainImpact`。 */
export interface CreationChainImpactView {
  affectedStages: CreationChainStageId[]
  affectedNodeIds: string[]
  autoRerunStages: CreationChainStageId[]
  manualConfirmStages: CreationChainStageId[]
  requireReconfirm: boolean
}

export const creationChainApi = {
	/**
	 * 默认只读：无链返回 `null` 且零写库（商业/纯生成画布不会静默建链，AC-9）；
	 * 仅显式传 `{ create: true }` 才发 `?create=true` 由服务端事务建链。
	 * 两种模式均需鉴权 + 会话属主校验（404/403）。
	 *
	 * ⭐ P3-M1：`?format=` 是**闭集篇幅参数**（`drama_short` / `drama_long`），
	 *    随建链请求下发 ⇒ 服务端按它编译计划；缺省 = 服务端 `drama_short`。
	 *    ⚠️ 已存在的链**忽略**该参数（链内 format 不可切换 ⇒ 以库里的值为准）。
	 */
	get: (sessionId: string, opts?: { create?: boolean; format?: CreationChainFormat }) => {
		const params: string[] = []
		if (opts?.create === true) params.push('create=true')
		if (opts?.format) params.push(`format=${opts.format}`)
		const query = params.length ? `?${params.join('&')}` : ''
		return api.get<CreationChainView | null>(`/creation-chains/${sessionId}${query}`)
	},
  /** 纯只读影响面预览（零写库）；仅允许从 S1..S6 回溯。 */
  previewImpact: (chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>) =>
    api.post<CreationChainImpactView>(`/creation-chains/${chainId}/impact/preview`, { fromStage }),
  /** 用户显式确认后执行回溯标 stale；`evidence` 仅在非 running 态恢复时携带。 */
  confirmImpact: (chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>, evidence?: string) =>
    api.post<CreationChainImpactView>(`/creation-chains/${chainId}/impact/confirm`, {
      fromStage,
      ...(evidence ? { evidence } : {}),
    }),
  /** S4/S7 硬门显式确认恢复（S4 需冻结批准，S7 需执行确认）。 */
  confirmStage: (chainId: string, stageId: 'S4' | 'S7') =>
    api.post<{ stageId: 'S4' | 'S7'; state: 'running' }>(`/creation-chains/${chainId}/confirm`, { stageId }),
}
