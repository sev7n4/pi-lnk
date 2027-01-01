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
  /** 停滞/失败精确原因（取自既有 `CreationChainStage.detail`，零迁移）；供侧栏/进度条展示可执行提示。 */
  detail?: string
}

export interface CreationChainFactsView {
  planDigest: string
  state: CreationChainExecutionState
  stages: CreationChainStageView[]
  storyContentHash?: string
  storyLockedVersion?: number
  pendingScriptFreezeApproved: boolean
}

/**
 * 计划契约里的阶段契约（`GET` 返回体的 `plan.stages[]`）。
 *
 * ⭐ P3-D16：**`stages[].artifactNodeId` 是多态字段** —— 服务端对 S2–S7 写的是**画布节点 id**，
 *   而 S1 的产出是 **Story 行**（不是画布节点）⇒ 服务端把该阶段的**产物类型名**
 *   （= 计划契约里的 `outputAnchor`）写进了同一个字段。
 *   ⇒ web 侧判「锚点是不是画布节点」必须读**服务端下发的计划契约**，
 *     禁硬编码 `'story_row'` 之类字面量（那是字面量凑合，不是语义判据）。
 */
export interface CreationChainPlanStageContractView {
  stageId: CreationChainStageId
  /** 该阶段的**产物类型名**（S1 = Story 行类型；S2 = 大纲文本类型……）。 */
  outputAnchor?: string
  /** 该阶段的**输入**产物类型名闭集。 */
  inputAnchor?: string[]
}

/** 链计划（服务端 `compileChainPlan` 的编译结果，controller 直返）。 */
export interface CreationChainPlanView {
  stages?: CreationChainPlanStageContractView[]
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
  plan?: CreationChainPlanView
  stages: CreationChainStageView[]
  facts: CreationChainFactsView
}

/**
 * 收集计划契约声明的**产物类型名**词表（各阶段的 `outputAnchor` + `inputAnchor`）。
 *
 * ⚠️ 词表来自**服务端下发的计划**（不是 web 自造常量、不是硬编码字面量）：
 * 服务端把产物类型名写进 `artifactNodeId` 时，写进去的必然是这份词表里的一个值。
 */
export function collectChainArtifactTypeIds(plan?: CreationChainPlanView | null): Set<string> {
  const ids = new Set<string>()
  const stages = plan?.stages
  if (!Array.isArray(stages)) return ids
  for (const stage of stages) {
    const output = stage?.outputAnchor
    if (typeof output === 'string' && output.length > 0) ids.add(output)
    const inputs = stage?.inputAnchor
    if (!Array.isArray(inputs)) continue
    for (const input of inputs) {
      if (typeof input === 'string' && input.length > 0) ids.add(input)
    }
  }
  return ids
}

/**
 * 锚点 id 是否是**真实画布节点 id**（决定能否渲染「定位产物」按钮）。
 *
 * 判据（语义级，不是字面量凑合）：
 * - 画布节点 id 由画布侧生成，**绝不会等于**计划契约声明的产物类型名；
 * - 反之，服务端把**产物类型名**写进 `artifactNodeId`（S1 = Story 行）时，
 *   该值必然命中类型名词表 ⇒ 判定为「非画布锚点」⇒ **不得**渲染定位按钮（否则是死链：
 *   点了定位不到任何节点）。
 *
 * ⚠️ **无计划契约时（老服务端 / 响应缺字段）保持既有行为**（视为画布节点 id）：
 *   S2–S7 的定位入口零回归（既有 S2/S3/S4 行为一字不改）；生产链路 GET 恒带 `plan`
 *   （controller 直返 `plan`）⇒ 生产上 S1 必然被正确识别为非画布锚点。
 */
export function isCanvasNodeAnchorId(plan: CreationChainPlanView | undefined | null, nodeId?: string): boolean {
  if (typeof nodeId !== 'string' || nodeId.length === 0) return false
  return !collectChainArtifactTypeIds(plan).has(nodeId)
}

/** `POST /api/creation-chains/:chainId/impact/preview|confirm` 直返的 `ChainImpact`。 */
export interface CreationChainImpactView {
  affectedStages: CreationChainStageId[]
  affectedNodeIds: string[]
  autoRerunStages: CreationChainStageId[]
  manualConfirmStages: CreationChainStageId[]
  requireReconfirm: boolean
  /** 集内作用域（P2-a spec §5.2/§5.6）：仅 episode 请求返回；downstreamUnscopedStages = 受影响但
   *  无法按集切割的整段下游（S5..S7），服务端不标 stale、只披露。 */
  episodeScoped?: { episode: number; downstreamUnscopedStages: CreationChainStageId[] }
}

/**
 * ⭐⭐ M4 生产取证（2026-12-29）：**空 body 必须归一为 null**。
 *
 * 平台语义：NestJS 对 controller 的 `return null` 发 **HTTP 200 + Content-Length: 0**
 * （**不是** JSON `null`）⇒ axios 的 `transformResponse` 因 `data &&` 短路而**原样返回空串 `''`**。
 * ⇒ 上游 `chainView.value = ''` ⇒ `hasChain = (chainView.value !== null)` 判成「**有链**」
 * ⇒ 画布发现分支里 `chainView.value?.stages.find(...)` 抛 TypeError ⇒ **渲染中断**
 * ⇒ 「启动剧情七步链路」入口**在生产真实 UI 上 100% 不可见**（M4 实测，见 ops 报告）。
 *
 * ⇒ 本函数是**唯一收口点**：把「无 body」解释成本端点文档声明的「无链 = null」语义。
 * ⚠️ **只归一 `''` / `undefined` / `null`**；**对象一律原样透传**（不得过度归一）。
 */
export function normalizeChainViewBody(body: unknown): CreationChainView | null {
	if (body === '' || body === undefined || body === null) return null
	return body as CreationChainView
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
	get: async (sessionId: string, opts?: { create?: boolean; format?: CreationChainFormat }) => {
		const params: string[] = []
		if (opts?.create === true) params.push('create=true')
		if (opts?.format) params.push(`format=${opts.format}`)
		const query = params.length ? `?${params.join('&')}` : ''
		const res = await api.get<CreationChainView | null>(`/creation-chains/${sessionId}${query}`)
		return { ...res, data: normalizeChainViewBody(res.data) }
	},
  /** 纯只读影响面预览（零写库）；仅允许从 S1..S6 回溯。`episode` 走集内作用域（P2-a，仅 S3/S4）。 */
  previewImpact: (chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>, episode?: number) =>
    api.post<CreationChainImpactView>(`/creation-chains/${chainId}/impact/preview`, {
      fromStage,
      ...(episode != null ? { episode } : {}),
    }),
  /** 用户显式确认后执行回溯（整段标 stale / 集内 episode_rerun）；`evidence` 仅在非 running 态恢复时携带。 */
  confirmImpact: (chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>, evidence?: string, episode?: number) =>
    api.post<CreationChainImpactView>(`/creation-chains/${chainId}/impact/confirm`, {
      fromStage,
      ...(evidence ? { evidence } : {}),
      ...(episode != null ? { episode } : {}),
    }),
  /** S4/S7 硬门显式确认恢复（S4 需冻结批准，S7 需执行确认）。 */
  confirmStage: (chainId: string, stageId: 'S4' | 'S7') =>
    api.post<{ stageId: 'S4' | 'S7'; state: 'running' }>(`/creation-chains/${chainId}/confirm`, { stageId }),
}
