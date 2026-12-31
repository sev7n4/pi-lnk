import { ref, type Ref } from 'vue'
import {
  audioKindOf,
  type AudioKind,
  type VideoSettings,
} from '@lnkpi/shared'
import type { EditableFlowNode } from '@/composables/useSelectedNodeEditor'
import { NODE_GENERATION_STATUS, isDockGenerateBusy, isNodeGenerating } from '@/constants/dockStudio'
import {
  shouldApplyGenerationPoll,
  settleDeadlineExceeded,
  DEFAULT_SETTLE_TIMEOUT_MS,
} from '@/utils/generationPollGate'
import { DEFAULT_AUDIO_VOICE } from '@/constants/dockAudio'
import {
  mergeReferenceImageUrl,
  resolveUpstreamContext,
  type CanvasEdgeLike,
} from '@/composables/useUpstreamNodeContext'
import { resolveNodeRefs, type LocalRefBinding } from '@/composables/useNodeRefs'
import {
  parseRecordText,
  parseRecordUrl,
  parseRecordUrls,
  parseRecordLastFrameUrl,
  type GenerationPollTask,
} from '@/composables/useGenerationPolling'
import { parseRefMentions } from '@/composables/useRefMentions'
import { notifyGenerationSaveLocalHint } from '@/composables/useCanvasMedia'
import { buildNodeMediaInfoSummary } from '@/composables/useMediaInspector'
import { canvasApi } from '@/services/canvas-api'
import { studioApi, type CanvasGenerationScope, type GenerationRecord, type StudioRefPayload } from '@/services/studio-api'
import {
  catalogModelKeyFromValue,
  getModelEntry,
  resolveGenerationModel,
  type StudioModality,
} from '@/constants/studioModels'
import { buildSeedAudioGenerateOptions } from '@/constants/seedAudio'
import {
  extractRefundedPointsFromError,
  formatCancelledMessage,
} from '@/utils/generationPointsMessage'
import {
  buildPollingFailurePatch,
  parseShortGenerationError,
} from '@/utils/generationDiagnostic'
import { useAuthStore } from '@/stores/auth'
export type FallbackConfirmDecision = 'confirm' | 'cancel'

export interface FallbackPendingRequest {
  kind: 'studio' | 'material'
  id: string
  nodeId: string
  message?: string
}

export interface NodeGenerationDeps {
  nodes: Ref<EditableFlowNode[]>
  edges: Ref<CanvasEdgeLike[]>
  sessionId: Ref<string>
  patchNodeData: (id: string, patch: Record<string, unknown>) => void
  addNode: (type: string, data: Record<string, unknown>, opts?: { id?: string; position?: { x: number; y: number } }) => string
  addEdge: (edge: CanvasEdgeLike & { id: string; style?: Record<string, string | number> }) => void
  saveCanvas: () => Promise<void>
  requireLogin: () => boolean
  startGenerationPolling: (tasks: GenerationPollTask[]) => void
  stopGenerationPolling?: (nodeId: string) => void
  resolveProviderModels: () => { image: string; video: string; text: string }
  requestFallbackConfirm?: (req: FallbackPendingRequest) => Promise<FallbackConfirmDecision>
  isModelSelectable?: (modality: StudioModality, model: string) => boolean
  onInsufficientPoints?: () => void
}

/** Node still accepts poll / resolve writes (not cancelled to draft). */
function acceptsGenerationWrite(status: unknown): boolean {
  return isNodeGenerating(status) || status === 'pending'
}

function localPrompt(data: Record<string, unknown>): string {
  return String(data.prompt ?? data.content ?? '').trim()
}

function startedAtPatch(): Record<string, unknown> {
  return { generationStartedAt: new Date().toISOString() }
}

function normalizeEdges(edges: CanvasEdgeLike[]) {
  return edges.map((edge) => ({
    id: edge.id ?? `${edge.source}->${edge.target}`,
    source: edge.source,
    target: edge.target,
  }))
}

function resolveStudioRefs(
  node: EditableFlowNode,
  nodes: EditableFlowNode[],
  edges: CanvasEdgeLike[],
): StudioRefPayload[] {
  const data = node.data ?? {}
  return resolveNodeRefs({
    targetNodeId: node.id,
    targetType: String(node.type),
    nodes,
    edges: normalizeEdges(edges),
    localRefs: (data.localRefs as LocalRefBinding[]) ?? [],
    refOrder: (data.refOrder as string[]) ?? [],
  })
    .filter((r) => !r.stale)
    .map((r) => ({
      refKey: r.refKey,
      mediaType: r.mediaType,
      label: r.label,
      text: r.payload.text,
      url: r.payload.url,
    }))
}

function firstImageRefUrl(refs: StudioRefPayload[]): string {
  for (const ref of refs) {
    if (ref.mediaType === 'image' && ref.url?.trim()) return ref.url.trim()
  }
  return ''
}

/** 找出仍是 blob 本地地址（未持久化上传）的引用，返回可读的错误消息；无问题时返回 null */
function blobReferenceError(refs: StudioRefPayload[], data: Record<string, unknown>): string | null {
  const direct = String(data.referenceImageUrl ?? '').trim()
  if (direct.startsWith('blob:')) return '参考图尚未上传，请先上传后再生成'
  for (const ref of refs) {
    if (ref.url?.trim().startsWith('blob:')) {
      const label = ref.label ? `（${ref.label}）` : ''
      return `参考图 @${ref.refKey}${label}未上传成功，请在来源节点重新上传后再生成`
    }
  }
  return null
}

const AUDIO_ONLY_VIDEO_REF_ERROR = '需要 Seedance 且至少一张参考图'

/** S7：仅音频 ref、无 image/video（含 legacy referenceImageUrl）时返回错误文案 */
function audioOnlyVideoRefError(refs: StudioRefPayload[], refImage: string): string | null {
  let hasAudio = false
  let hasImageOrVideo = Boolean(refImage.trim())
  for (const ref of refs) {
    if (ref.mediaType === 'audio') hasAudio = true
    if (ref.mediaType === 'image' || ref.mediaType === 'video') hasImageOrVideo = true
  }
  if (hasAudio && !hasImageOrVideo) return AUDIO_ONLY_VIDEO_REF_ERROR
  return null
}

// ─────────────────────────────────────────────────────────────────
// v3 SB-§4.5 SSOT 暴露：useSelectionGenerate 复用
// 行为不变；新增 export 不修改函数体。如修改函数体，先确认 selectionBatchGenerate 单测仍绿（drift 监测）。
// ─────────────────────────────────────────────────────────────────

export function findNodeById(nodes: EditableFlowNode[], id: string) {
  for (const node of nodes) {
    if (node.id === id) return node
  }
  return null
}

function parseConfirmMessage(metadata?: string | null): string | undefined {
  if (!metadata) return undefined
  try {
    const meta = JSON.parse(metadata) as { confirmMessage?: string }
    return typeof meta.confirmMessage === 'string' ? meta.confirmMessage : undefined
  } catch {
    return undefined
  }
}

/** 节点类型 → 生成模态（S2-3 换模型重试复用，勿在调用方重写判定）。 */
export function modalityForNodeType(nodeType: string): StudioModality | null {
  if (nodeType === 'image') return 'image'
  if (nodeType === 'video') return 'video'
  if (nodeType === 'audio') return 'audio'
  if (nodeType === 'text' || nodeType === 'prompt') return 'text'
  return null
}

/** 模态 → 节点数据上的模型字段名（与生成路径读取同源，SSOT）。 */
export function modelFieldForModality(modality: StudioModality): string {
  if (modality === 'image') return 'imageModel'
  if (modality === 'video') return 'videoModel'
  if (modality === 'audio') return 'audioModel'
  return 'textModel'
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: string; name?: string; message?: string }
  return e.code === 'ERR_CANCELED' || e.name === 'CanceledError' || e.name === 'AbortError'
}

export function useNodeGeneration(deps: NodeGenerationDeps) {
  const auth = useAuthStore()
  const busyNodeIds = ref(new Set<string>())
  const abortByNodeId = new Map<string, AbortController>()

  function refreshPointsAfterGeneration() {
    void auth.refreshPoints()
  }

  function patchGenerationError(
    nodeId: string,
    err: unknown,
    signal?: AbortSignal,
    previousRecordId?: string | null,
  ) {
    const refundedPoints = extractRefundedPointsFromError(err)
    if (signal?.aborted) {
      if (refundedPoints) {
        deps.patchNodeData(nodeId, { errorMessage: formatCancelledMessage(refundedPoints) })
      }
      return
    }
    if (isAbortError(err)) return
    const short = parseShortGenerationError(err)
    if (short.userMessage.includes('积分不足')) deps.onInsufficientPoints?.()
    if (!nodeAcceptsWrite(nodeId)) return
    const patch: Record<string, unknown> = {
      status: NODE_GENERATION_STATUS.error,
      errorMessage: short.userMessage,
    }
    if (short.errorCode) patch.errorCode = short.errorCode
    if (short.taskKind === 'generation' && short.taskId) {
      patch.generationRecordId = short.taskId
    } else if (previousRecordId) {
      // D2 意图窗口收尾：尝试在拿到新记录前死亡 ⇒ 恢复上一条绑定。
      // 仅在节点当前确实无绑定时恢复——若 resolveStudioRecord 已绑上新记录后
      // 才抛错（如 saveCanvas 失败），不得用旧 id 覆盖新绑定。
      const cur = findNodeById(deps.nodes.value, nodeId)
      const curBinding = (cur?.data as Record<string, unknown> | undefined)?.generationRecordId
      if (curBinding == null || curBinding === '') patch.generationRecordId = previousRecordId
    }
    if (short.taskKind === 'material' && short.taskId) patch.materialId = short.taskId
    deps.patchNodeData(nodeId, patch)
  }

  function isNodeBusy(nodeId: string): boolean {
    return busyNodeIds.value.has(nodeId)
  }

  function markBusy(nodeId: string) {
    const next = new Set(busyNodeIds.value)
    next.add(nodeId)
    busyNodeIds.value = next
  }

  function markIdle(nodeId: string) {
    if (!busyNodeIds.value.has(nodeId)) return
    const next = new Set(busyNodeIds.value)
    next.delete(nodeId)
    busyNodeIds.value = next
  }

  /** True when any node is mid-request (legacy aggregate; prefer isNodeBusy). */
  const generating = ref(false)
  function syncGeneratingFlag() {
    generating.value = busyNodeIds.value.size > 0
  }

  function nodeAcceptsWrite(nodeId: string): boolean {
    const current = findNodeById(deps.nodes.value, nodeId)
    return acceptsGenerationWrite(current?.data?.status)
  }

function resolveMaterialId(node: EditableFlowNode | undefined): string | undefined {
  if (!node) return undefined
  const data = node.data ?? {}
  if (typeof data.materialId === 'string' && data.materialId.trim()) {
    return data.materialId.trim()
  }
  return undefined
}

function collectCancelTargets(nodeId: string): {
  recordIds: string[]
  materialIds: string[]
} {
  const recordIds = new Set<string>()
  const materialIds = new Set<string>()
  const node = findNodeById(deps.nodes.value, nodeId)
  if (!node) return { recordIds: [], materialIds: [] }

  const recordId = node.data?.generationRecordId
  if (typeof recordId === 'string' && recordId.trim()) recordIds.add(recordId.trim())

  const materialId = resolveMaterialId(node)
  if (materialId) materialIds.add(materialId)

  return { recordIds: [...recordIds], materialIds: [...materialIds] }
}

async function cancelRemoteGeneration(
  nodeId: string,
  excludedRecordIds = new Set<string>(),
  excludedMaterialIds = new Set<string>(),
) {
  const { recordIds, materialIds } = collectCancelTargets(nodeId)
  const cancellableRecordIds = recordIds.filter((id) => !excludedRecordIds.has(id))
  const cancellableMaterialIds = materialIds.filter((id) => !excludedMaterialIds.has(id))
  if (!cancellableRecordIds.length && !cancellableMaterialIds.length) return
  await Promise.all([
    ...cancellableRecordIds.map((id) => studioApi.cancelGeneration(id).catch(() => undefined)),
    ...cancellableMaterialIds.map((id) => canvasApi.cancelMaterial(id).catch(() => undefined)),
  ])
  await refreshPointsAfterGeneration()
}

  async function cancelFallbackPendingNodes(nodes: EditableFlowNode[]) {
    const targets = new Map<string, {
      kind: 'studio' | 'material'
      id: string
      nodes: Array<{
        nodeId: string
        status: unknown
        generationRecordId?: string
        materialId?: string
      }>
    }>()

    for (const node of nodes) {
      const recordId = node.data?.generationRecordId
      const materialId = resolveMaterialId(node)
      const generationRecordId =
        typeof recordId === 'string' && recordId.trim() ? recordId.trim() : undefined
      const kind = generationRecordId ? 'studio' : 'material'
      const id = kind === 'studio' ? generationRecordId : materialId
      if (!id) {
        if (node.data?.status === NODE_GENERATION_STATUS.fallback_pending) {
          deps.patchNodeData(node.id, {
            status: NODE_GENERATION_STATUS.error,
            errorMessage: '无法取消平台回退：缺少任务标识',
          })
        }
        continue
      }
      const snapshot = {
        nodeId: node.id,
        status: node.data?.status,
        generationRecordId,
        materialId,
      }
      const key = `${kind}:${id}`
      const target = targets.get(key)
      if (target) target.nodes.push(snapshot)
      else targets.set(key, { kind, id, nodes: [snapshot] })
    }

    function stillMatchesPendingTask(
      target: { kind: 'studio' | 'material'; id: string },
      snapshot: {
        nodeId: string
        status: unknown
        generationRecordId?: string
        materialId?: string
      },
    ): boolean {
      if (snapshot.status !== NODE_GENERATION_STATUS.fallback_pending) return false
      const current = findNodeById(deps.nodes.value, snapshot.nodeId)
      if (current?.data?.status !== NODE_GENERATION_STATUS.fallback_pending) return false
      const currentRecordId =
        typeof current.data?.generationRecordId === 'string'
          ? current.data.generationRecordId.trim() || undefined
          : undefined
      const currentMaterialId = resolveMaterialId(current)
      return target.kind === 'studio'
        ? currentRecordId === target.id && currentRecordId === snapshot.generationRecordId
        : currentMaterialId === target.id && currentMaterialId === snapshot.materialId
    }

    await Promise.all([...targets.values()].map(async (target) => {
      try {
        if (target.kind === 'studio') {
          await studioApi.cancelPlatformFallback(target.id)
        } else {
          await canvasApi.cancelMaterialPlatformFallback(target.id)
        }
        for (const snapshot of target.nodes) {
          if (!stillMatchesPendingTask(target, snapshot)) continue
          deps.patchNodeData(snapshot.nodeId, {
            status: NODE_GENERATION_STATUS.error,
            errorMessage: '已取消平台回退',
          })
        }
      } catch (err) {
        const short = parseShortGenerationError(err)
        for (const snapshot of target.nodes) {
          if (!stillMatchesPendingTask(target, snapshot)) continue
          const patch: Record<string, unknown> = {
            status: NODE_GENERATION_STATUS.error,
            errorMessage: short.userMessage || '平台回退取消失败',
          }
          if (short.errorCode) patch.errorCode = short.errorCode
          deps.patchNodeData(snapshot.nodeId, patch)
        }
      }
    }))
    refreshPointsAfterGeneration()
    await deps.saveCanvas().catch(() => undefined)
  }

  async function cancelPendingFallbackBeforeGenerate(node: EditableFlowNode) {
    if (node.data?.status !== NODE_GENERATION_STATUS.fallback_pending) return
    const recordId = node.data?.generationRecordId
    const materialId = resolveMaterialId(node)
    const cancellations: Array<() => Promise<unknown>> = []
    if (typeof recordId === 'string' && recordId.trim()) {
      cancellations.push(() => studioApi.cancelPlatformFallback(recordId.trim()))
    }
    if (materialId) {
      cancellations.push(() => canvasApi.cancelMaterialPlatformFallback(materialId))
    }
    // Best effort: a new generation must still be allowed to replace old tasks.
    await Promise.allSettled(cancellations.map((cancel) => Promise.resolve().then(cancel)))
    refreshPointsAfterGeneration()
  }

  function cancelGeneration(nodeId: string) {
    const ac = abortByNodeId.get(nodeId)
    if (ac) {
      ac.abort()
      abortByNodeId.delete(nodeId)
    }
    deps.stopGenerationPolling?.(nodeId)
    const node = findNodeById(deps.nodes.value, nodeId)
    const fallbackPendingNodes: EditableFlowNode[] = []
    if (node?.data?.status === NODE_GENERATION_STATUS.fallback_pending) {
      fallbackPendingNodes.push(node)
    }
    markIdle(nodeId)
    syncGeneratingFlag()
    if (node?.data?.status !== NODE_GENERATION_STATUS.fallback_pending) {
      deps.patchNodeData(nodeId, {
        status: NODE_GENERATION_STATUS.draft,
        errorMessage: formatCancelledMessage(),
      })
    }
    refreshPointsAfterGeneration()
    const excludedRecordIds = new Set<string>()
    const excludedMaterialIds = new Set<string>()
    for (const pendingNode of fallbackPendingNodes) {
      const recordId = pendingNode.data?.generationRecordId
      if (typeof recordId === 'string' && recordId.trim()) {
        excludedRecordIds.add(recordId.trim())
      }
      const materialId = resolveMaterialId(pendingNode)
      if (materialId) excludedMaterialIds.add(materialId)
    }
    if (fallbackPendingNodes.length) {
      void cancelFallbackPendingNodes(fallbackPendingNodes)
    }
    void cancelRemoteGeneration(nodeId, excludedRecordIds, excludedMaterialIds)
  }

  function beginNodeWork(nodeId: string): AbortSignal {
    const existing = abortByNodeId.get(nodeId)
    if (existing) existing.abort()
    const ac = new AbortController()
    abortByNodeId.set(nodeId, ac)
    markBusy(nodeId)
    syncGeneratingFlag()
    return ac.signal
  }

  function endNodeWork(nodeId: string, signal?: AbortSignal) {
    const ac = abortByNodeId.get(nodeId)
    if (ac && (!signal || ac.signal === signal)) {
      abortByNodeId.delete(nodeId)
    }
    markIdle(nodeId)
    syncGeneratingFlag()
  }

  async function handleStudioFallback(nodeId: string, record: GenerationRecord): Promise<boolean> {
    if (record.status !== NODE_GENERATION_STATUS.fallback_pending) return false
    const decision = deps.requestFallbackConfirm
      ? await deps.requestFallbackConfirm({
          kind: 'studio',
          id: record.id,
          nodeId,
          message: parseConfirmMessage(record.metadata),
        })
      : 'cancel'

    if (decision === 'confirm') {
      const { data: res } = await studioApi.confirmPlatformFallback(record.id)
      return applyStudioRecord(nodeId, res.data)
    }

    await studioApi.cancelPlatformFallback(record.id)
    if (!nodeAcceptsWrite(nodeId)) return false
    deps.patchNodeData(nodeId, {
      status: NODE_GENERATION_STATUS.error,
      errorMessage: '已取消平台回退',
      generationRecordId: record.id,
    })
    return true
  }

  function applyStudioRecord(nodeId: string, record: GenerationRecord): boolean {
    const current = findNodeById(deps.nodes.value, nodeId)
    if (
      !shouldApplyGenerationPoll({
        nodeStatus: current?.data?.status,
        nodeRecordId: current?.data?.generationRecordId,
        incomingRecordId: record.id,
        incomingStatus: record.status,
      })
    ) {
      return false
    }
    if (record.status === NODE_GENERATION_STATUS.fallback_pending) {
      return false
    }
    if (record.status === NODE_GENERATION_STATUS.completed) {
      const wasGenerating = current?.data?.status === NODE_GENERATION_STATUS.generating
      const urls = parseRecordUrls(record)
      // ⭐ U6 判定已收归 Nest（B2，spec §4.3）：completed 无产物在 complete*/run-audio
      // 结算点翻 error（complete* 走失败链 / run-audio 写节点 error）。此处纯投影
      // record.status——不再有本地 U6 无产物判定（守卫钉死，勿回填符号名）。
      const patch: Record<string, unknown> = {
        status: NODE_GENERATION_STATUS.completed,
        errorMessage: null,
        generationRecordId: record.id,
      }
      if (record.type === 'text') {
        const content = parseRecordText(record)
        patch.content = content
        // Keep dock prompt intact — result lives on the node card via `content`.
      } else {
        patch.url = urls[0] ?? parseRecordUrl(record)
        if (urls.length) patch.images = urls
        if (record.type === 'video') {
          const lastFrameUrl = parseRecordLastFrameUrl(record)
          if (lastFrameUrl) patch.lastFrameUrl = lastFrameUrl
        }
      }
      const mediaSummary = buildNodeMediaInfoSummary(record)
      if (mediaSummary) patch.mediaInfo = mediaSummary
      deps.patchNodeData(nodeId, patch)
      if (
        wasGenerating &&
        (record.type === 'image' || record.type === 'video') &&
        (patch.url || urls.length)
      ) {
        notifyGenerationSaveLocalHint()
      }
      return true
    }
    if (
      record.status === NODE_GENERATION_STATUS.generating ||
      record.status === 'pending'
    ) {
      deps.patchNodeData(nodeId, {
        status: NODE_GENERATION_STATUS.generating,
        generationRecordId: record.id,
      })
      deps.startGenerationPolling([{ recordId: record.id, nodeId }])
      return true
    }
    deps.patchNodeData(
      nodeId,
      buildPollingFailurePatch({
        metadata: record.metadata,
        generationRecordId: record.id,
      }),
    )
    return true
  }

  async function resolveStudioRecord(nodeId: string, record: GenerationRecord) {
    const current = findNodeById(deps.nodes.value, nodeId)
    if (
      !shouldApplyGenerationPoll({
        nodeStatus: current?.data?.status,
        nodeRecordId: current?.data?.generationRecordId,
        incomingRecordId: record.id,
        incomingStatus: record.status,
      })
    ) {
      return
    }
    if (record.status === NODE_GENERATION_STATUS.fallback_pending) {
      const handled = await handleStudioFallback(nodeId, record)
      if (!handled) {
        if (!nodeAcceptsWrite(nodeId)) return
        deps.patchNodeData(nodeId, {
          status: NODE_GENERATION_STATUS.error,
          errorMessage: '平台回退仍待确认',
          generationRecordId: record.id,
        })
      }
      await deps.saveCanvas()
      return
    }
    applyStudioRecord(nodeId, record)
    await deps.saveCanvas()
  }

  function assertModelSelectable(node: EditableFlowNode, modality: StudioModality, model: string): boolean {
    if (!deps.isModelSelectable || deps.isModelSelectable(modality, model)) return true
    deps.patchNodeData(node.id, {
      status: NODE_GENERATION_STATUS.error,
      errorMessage: '当前模型已停用，请重新选择模型后再生成',
    })
    return false
  }

  function canvasScope(nodeId: string): CanvasGenerationScope {
    return { sessionId: deps.sessionId.value, nodeId }
  }

  function isRunGroupFailureStatus(status: unknown): boolean {
    return (
      status === NODE_GENERATION_STATUS.error ||
      status === NODE_GENERATION_STATUS.failed
    )
  }

  function runGroupMemberHasUsableOutput(node: EditableFlowNode | null | undefined): boolean {
    if (!node || node.data?.status !== NODE_GENERATION_STATUS.completed) return false
    const type = String(node.type)
    if (type === 'image' || type === 'video') {
      const url = String(node.data?.url ?? '').trim()
      const images = node.data?.images
      return Boolean(url) || (Array.isArray(images) && images.some((item) => String(item ?? '').trim()))
    }
    if (type === 'text' || type === 'prompt') {
      return Boolean(String(node.data?.content ?? node.data?.prompt ?? '').trim())
    }
    return true
  }

  /**
   * @param timeoutMsOverride 仅供测试注入短墙钟。生产不传⇒ 用 DEFAULT_SETTLE_TIMEOUT_MS。
   *   （22 分钟的墙钟无法在单测里等待，故必须可注入。）
   */
  async function waitForRunGroupMemberSettled(
    nodeId: string,
    timeoutMsOverride?: number,
  ): Promise<'ok' | 'failed'> {
    const settleTimeoutMs = timeoutMsOverride ?? DEFAULT_SETTLE_TIMEOUT_MS
    // ⚠️ 2026-10-04（U6）：此前是 `for (;;)` **无墙钟** —— 若 `getGeneration`
    // 持续失败且节点状态始终停在 `generating`/`pending`，循环永不退出，
    // 单次生成可永久挂住 UI（`CanvasPage.vue` 以 `waitForNodeSettled` 消费它）。
    // 墙钟取 DEFAULT_SETTLE_TIMEOUT_MS，必须 ≥ 服务端真实最坏生成耗时（MiniMax H3
    // 的 DEFAULT_MAX_POLL_MS=1_200_000）+ V6 创建重试最坏上界（139_500ms）+ 缓冲，
    // 否则服务端还在跑、客户端已放弃 ⇒ 用户看到假失败。公式见 generationPollGate.ts。
    const startedAt = Date.now()
    for (;;) {
      if (
        settleDeadlineExceeded({
          startedAt,
          timeoutMs: settleTimeoutMs,
        })
      ) {
        deps.patchNodeData(nodeId, {
          status: NODE_GENERATION_STATUS.error,
          errorMessage: '等待生成结果超时，请刷新后查看任务历史',
        })
        console.warn(
          `[useNodeGeneration] waitForRunGroupMemberSettled(${nodeId}) exceeded wall clock ${settleTimeoutMs}ms`,
        )
        return 'failed'
      }
      const node = findNodeById(deps.nodes.value, nodeId)
      const status = node?.data?.status
      if (isRunGroupFailureStatus(status)) return 'failed'
      if (runGroupMemberHasUsableOutput(node)) return 'ok'

      const inFlight =
        isNodeBusy(nodeId) ||
        isDockGenerateBusy(status) ||
        status === NODE_GENERATION_STATUS.fallback_pending ||
        status === 'pending'
      if (!inFlight) return 'failed'

      const recordId =
        typeof node?.data?.generationRecordId === 'string' && node.data.generationRecordId.trim()
          ? node.data.generationRecordId.trim()
          : ''
      if (recordId) {
        try {
          const { data } = await studioApi.getGeneration(recordId)
          await resolveStudioRecord(nodeId, data.data)
        } catch {
          // retry until terminal status
        }
        const after = findNodeById(deps.nodes.value, nodeId)
        if (isRunGroupFailureStatus(after?.data?.status)) return 'failed'
        if (runGroupMemberHasUsableOutput(after)) return 'ok'
      }

      await new Promise<void>((resolve) => setTimeout(resolve, 150))
    }
  }

  async function generateForNode(
    node: EditableFlowNode,
    opts?: { asRunGroupMember?: boolean },
  ) {
    if (!opts?.asRunGroupMember) {
      if (isNodeBusy(node.id)) {
        cancelGeneration(node.id)
        return
      }
      if (
        isDockGenerateBusy(node.data?.status)
        && node.data?.status !== NODE_GENERATION_STATUS.fallback_pending
      ) {
        cancelGeneration(node.id)
        return
      }
    }

    const data = node.data ?? {}
    const nodeType = String(node.type)
    const upstream = resolveUpstreamContext(node.id, deps.nodes.value, deps.edges.value)
    const local = localPrompt(data)
    const refs = resolveStudioRefs(node, deps.nodes.value, deps.edges.value)
    const mentionedKeys = parseRefMentions(local)
    if (!deps.requireLogin()) return
    if (!local && !refs.length) {
      const hasTextP = nodeType === 'video' && deps.nodes.value.some((n) => n.id === 'text-p')
      if (!hasTextP) return
    }

    const blobError = blobReferenceError(refs, data)
    if (blobError) {
      deps.patchNodeData(node.id, {
        status: NODE_GENERATION_STATUS.error,
        errorMessage: blobError,
        errorCode: 'upload_required',
      })
      return
    }

    const modality = modalityForNodeType(nodeType)
    if (modality) {
      const field = modelFieldForModality(modality)
      const model = resolveGenerationModel(modality, data[field] as string | undefined)
      if (!assertModelSelectable(node, modality, model)) return
    }

    const signal = beginNodeWork(node.id)
    // D2：解绑前先记住旧绑定（try 外声明——catch 的恢复路径需要读到它）。
    let previousRecordId: string | null = null

    try {
      await cancelPendingFallbackBeforeGenerate(node)
      if (signal.aborted) return

      // Phase 2c.1: dock / confirm generate start clears pending_confirm SSOT.
      if (String(data.status ?? '') === 'pending_confirm') {
        deps.patchNodeData(node.id, { status: NODE_GENERATION_STATUS.draft })
      }

      // D2（spec 2026-11-29-node-generation-projection-rca-and-fix-design.md）：
      // 发起即解绑旧记录（intent window）。重试/再生成若保留旧 generationRecordId，
      // resolveStudioRecord 的 stale 守卫会把服务端新记录当旧数据拒收 ⇒ 新 id 不写回、
      // 新任务不挂轮询，节点被旧失败记录的轮询瞬间打回失败（生产会话
      // cmx05m9d200a6pb01n0dxfvd7 取证）。解绑后新记录由既有 gate 的
      // generating-放行分支采纳绑定；旧失败诊断（errorCode/errorMessage）同批清掉，
      // 不得泄漏进新尝试。此 patch 单一出处，先于 text/audio/image/video 全分支。
      // ⚠️ 解绑是意图窗口语义而非销毁：若本次尝试在拿到新记录前死亡（HTTP 4xx /
      // 网络错），patchGenerationError 会恢复 previousRecordId——再生成失败不得
      // 抹掉上一条记录的绑定（诊断连贯性保护，useNodeGeneration.test.ts 契约）。
      previousRecordId =
        typeof data.generationRecordId === 'string' && data.generationRecordId
          ? data.generationRecordId
          : null
      deps.patchNodeData(node.id, {
        generationRecordId: null,
        errorCode: null,
        errorMessage: null,
      })

      if (nodeType === 'text') {
        deps.patchNodeData(node.id, {
          ...startedAtPatch(),
          status: NODE_GENERATION_STATUS.generating,
          prompt: local,
        })
        const thinking = data.textThinking === true
        const thinkingEffort = data.textThinkingEffort === 'max' ? 'max' : 'high'
        const { data: res } = await studioApi.generateText(
          local,
          resolveGenerationModel('text', data.textModel as string | undefined),
          refs,
          mentionedKeys,
          signal,
          thinking,
          thinking ? thinkingEffort : undefined,
          canvasScope(node.id),
        )
        if (signal.aborted) return
        deps.patchNodeData(node.id, { generationRecordId: res.data.id })
        await resolveStudioRecord(node.id, res.data)
        return
      }

      if (nodeType === 'audio') {
        deps.patchNodeData(node.id, {
          ...startedAtPatch(),
          status: NODE_GENERATION_STATUS.generating,
          prompt: local,
        })
        // 🔴 `kind` 必须与模型分类一致（服务端 `assertAudioKindMatchesModel` 对错配显式 400），
        // 所以前端下拉按 kind 过滤；缺省视作 voice（存量节点无 `audioKind`，判据走 `audioKindOf`）。
        const kind: AudioKind = audioKindOf({
          modality: 'audio',
          audioKind: data.audioKind as AudioKind | undefined,
        })
        const audioModelKey = resolveGenerationModel('audio', data.audioModel as string | undefined)
        // Seed-Audio 1.5（声明 audioTasks 的 design 模型）：按任务互斥字段组装，不再发
        // 旧 design 的 roles/scripts/instruction（`buildSeedAudioGenerateOptions` 单一出口）。
        // 残缺/未选任务返回 null ⇒ 仅带 model+kind，由服务端 `assertSeedAudioTaskDeclared` 显式 400。
        const seedDesign =
          kind === 'design' &&
          (getModelEntry(catalogModelKeyFromValue(audioModelKey))?.audioTasks?.length ?? 0) > 0
        const seedOptions = seedDesign ? buildSeedAudioGenerateOptions(data) : null
        const { data: res } = await studioApi.generateAudio(local, {
          model: audioModelKey,
          kind,
          ...(seedDesign
            ? (seedOptions ?? {})
            : kind === 'design'
              ? {
                  roles: data.audioRoles as Array<{ role: string; voice: string }>,
                  scripts: data.audioScripts as Array<{ role?: string; text: string }>,
                  instruction: data.audioInstruction as string | undefined,
                }
              : {}),
          ...(kind === 'music'
            ? {
                caption: local,
                lyrics: data.audioLyrics as string | undefined,
                instrumental: Boolean(data.audioInstrumental),
              }
            : {}),
          // ⚠️ 判据是 `kind === 'voice'` 而不是 brief 片段里的「非 music 即 voice」：
          // 后者会让 design 同时带上 voice/emotion/... ，与「参数区按 kind 互斥」矛盾。
          ...(kind === 'voice'
            ? {
                voice: String(data.audioVoice ?? DEFAULT_AUDIO_VOICE),
                emotion: String(data.audioEmotion ?? 'neutral'),
                language: String(data.audioLanguage ?? 'zh'),
                speed: typeof data.audioSpeed === 'number' ? data.audioSpeed : 1,
                volume: typeof data.audioVolume === 'number' ? data.audioVolume : 1,
                pitch: typeof data.audioPitch === 'number' ? data.audioPitch : 0,
              }
            : {}),
        }, refs, mentionedKeys, signal, canvasScope(node.id))
        if (signal.aborted) return
        deps.patchNodeData(node.id, { generationRecordId: res.data.id })
        await resolveStudioRecord(node.id, res.data)
        return
      }

      if (nodeType === 'image' || nodeType === 'video') {
        await generateImageOrVideo(node, local, data, upstream, refs, mentionedKeys, signal)
        return
      }
    } catch (err) {
      if (signal.aborted) {
        patchGenerationError(node.id, err, signal)
        return
      }
      if (isAbortError(err)) return
      console.error('[NodeGeneration]', nodeType, err)
      patchGenerationError(node.id, err, signal, previousRecordId)
    } finally {
      endNodeWork(node.id, signal)
      refreshPointsAfterGeneration()
    }
  }

  async function generateImageOrVideo(
    node: EditableFlowNode,
    prompt: string,
    data: Record<string, unknown>,
    upstream: ReturnType<typeof resolveUpstreamContext>,
    refs: StudioRefPayload[],
    mentionedKeys: string[],
    signal?: AbortSignal,
  ) {
    const nodeType = String(node.type)
    const refImage = firstImageRefUrl(refs) || mergeReferenceImageUrl(data, upstream)

    if (nodeType === 'video') {
      const audioOnlyError = audioOnlyVideoRefError(refs, refImage)
      if (audioOnlyError) {
        deps.patchNodeData(node.id, {
          status: NODE_GENERATION_STATUS.error,
          errorMessage: audioOnlyError,
        })
        return
      }
    }

    deps.patchNodeData(node.id, {
      ...startedAtPatch(),
      status: NODE_GENERATION_STATUS.generating,
      prompt,
    })

    if (nodeType === 'image') {
      const aspectRatio = String(data.imageAspect ?? '16:9')
      const resolution = String(data.imageResolution ?? '1K')
      const count = Number(data.imageCount ?? 1)
      const { data: res } = await studioApi.generateImage(
        prompt,
        resolveGenerationModel('image', data.imageModel as string | undefined),
        aspectRatio,
        refs,
        mentionedKeys,
        resolution,
        count,
        signal,
        canvasScope(node.id),
      )
      if (signal?.aborted) return
      deps.patchNodeData(node.id, {
        referenceImageUrl: refImage || undefined,
        imageResolution: resolution,
        imageCount: count,
        generationRecordId: res.data.id,
      })
      await resolveStudioRecord(node.id, res.data)
      return
    }

    const settings = data.videoSettings as VideoSettings | undefined
    const videoMode = data.videoMode as string | undefined
    const seedRaw = data.seed
    const seed =
      typeof seedRaw === 'number' && Number.isFinite(seedRaw) ? Math.trunc(seedRaw) : undefined
    const negativePrompt = String(data.negativePrompt ?? '').trim() || undefined
    const videoTaskType = (data.videoTaskType as string | undefined)?.trim() || undefined
    const draft = data.draft === true
    const { data: res } = await studioApi.startVideoGeneration(
      prompt,
      resolveGenerationModel('video', data.videoModel as string | undefined),
      settings?.duration,
      settings?.aspectRatio,
      refs,
      mentionedKeys,
      settings?.resolution,
      settings?.crop,
      undefined,
      signal,
      canvasScope(node.id),
      videoMode,
      settings?.generateAudio,
      seed,
      negativePrompt,
      videoTaskType,
      draft,
    )
    if (signal?.aborted) return
    const startedAt =
      typeof res.data.generationStartedAt === 'string'
        ? res.data.generationStartedAt
        : startedAtPatch().generationStartedAt
    deps.patchNodeData(node.id, {
      generationRecordId: res.data.id,
      generationStartedAt: startedAt,
    })
    await resolveStudioRecord(node.id, res.data)
  }

  async function handleMaterialFallback(nodeId: string, materialId: string, message?: string) {
    const decision = deps.requestFallbackConfirm
      ? await deps.requestFallbackConfirm({
          kind: 'material',
          id: materialId,
          nodeId,
          message,
        })
      : 'cancel'

    if (decision === 'confirm') {
      await canvasApi.confirmMaterialPlatformFallback(materialId)
      if (!nodeAcceptsWrite(nodeId)) return
      deps.patchNodeData(nodeId, { status: NODE_GENERATION_STATUS.generating })
      return
    }

    await canvasApi.cancelMaterialPlatformFallback(materialId)
    if (!nodeAcceptsWrite(nodeId)) return
    deps.patchNodeData(nodeId, {
      status: NODE_GENERATION_STATUS.error,
      errorMessage: '已取消平台回退',
    })
  }

  /** Exposed for CanvasPage generation polling when status becomes fallback_pending */
  async function onFallbackPending(
    kind: 'studio' | 'material',
    id: string,
    nodeId: string,
    message?: string,
  ) {
    try {
      if (kind === 'studio') {
        await handleStudioFallback(nodeId, {
          id,
          type: 'video',
          prompt: '',
          status: NODE_GENERATION_STATUS.fallback_pending,
          metadata: message ? JSON.stringify({ confirmMessage: message }) : null,
          createdAt: new Date().toISOString(),
        })
      } else {
        await handleMaterialFallback(nodeId, id, message)
      }
      await deps.saveCanvas()
    } catch (err) {
      const current = findNodeById(deps.nodes.value, nodeId)
      if (current && !acceptsGenerationWrite(current.data?.status)) return
      deps.patchNodeData(nodeId, {
        status: NODE_GENERATION_STATUS.error,
        errorMessage: err instanceof Error ? err.message : '平台回退处理失败',
      })
      await deps.saveCanvas()
    }
  }

  return {
    generating,
    isNodeBusy,
    cancelGeneration,
    generateForNode,
    waitForRunGroupMemberSettled,
    // ⚠️ 仅供测试断言 U6 接线点②（「completed 但无产物」应判 error）。
    // 生产代码不消费它—— 与 `waitForRunGroupMemberSettled` 一样是既有导出。
    applyStudioRecordForTest: applyStudioRecord,
    onFallbackPending,
  }
}
