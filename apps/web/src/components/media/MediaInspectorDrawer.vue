<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { modelOptionName, seedAudioDubbingLanguageLabel } from '@lnkpi/shared'
import type { GenerationDiagnostic, MediaInfo, ProbedMediaFile } from '@lnkpi/shared'
import MediaRefList from '@/components/media/MediaRefList.vue'
import CanvasLocatePinIcon from '@/components/shared/CanvasLocatePinIcon.vue'
import { useMediaInspector } from '@/composables/useMediaInspector'
import { CANVAS_NODE_RETRY_KEY, CANVAS_AGENT_DIAGNOSE_KEY } from '@/composables/canvasNodeActions'
import { useProviderBootstrap } from '@/composables/useProviderBootstrap'
import { useModelHealth } from '@/composables/useModelHealth'
import {
  downloadMediaFile,
  isUpstreamMediaUrl,
  mediaDownloadName,
  UPSTREAM_MEDIA_DOWNLOAD_HINT,
} from '@/composables/useCanvasMedia'
import { resolveMediaUrl } from '@/services/api-base'
import { studioApi } from '@/services/studio-api'
import { saveAssetToLibrary } from '@/composables/useAssetLibrary'
import { NODE_GENERATION_STATUS } from '@/constants/dockStudio'
import { copyTextToClipboard } from '@/utils/copyToClipboard'
import {
  buildCopyForNode,
  buildFallbackDiagnostic,
  isFailedGenerationStatus,
  sharedDiagnosticCache,
} from '@/utils/generationDiagnostic'
import {
  buildRetryRecommendation,
  recordTypeToModality,
  type RetryRecommendationView,
} from '@/utils/retryRecommendation'
import {
  formatMediaBytes,
  formatMediaDimensions,
  truncateUrl,
} from '@/utils/mediaInfoFormat'
import { parseSeedAudioTransformReceipt } from '@/constants/seedAudio'

const route = useRoute()
const sessionId = computed(() => route.params.sessionId as string | undefined)

// S2-3 一键换模型重试：候选数据源（bootstrap 渠道镜像 + 健康投影）与重试注入
const { allChannels } = useProviderBootstrap()
const healthSummary = useModelHealth()
const retryNode = inject(CANVAS_NODE_RETRY_KEY, null)
// PR1「让 Agent 诊断」：诊断抽屉按钮 → provide 写入 composer 预填（见 CanvasPage）
const agentDiagnose = inject(CANVAS_AGENT_DIAGNOSE_KEY, null)

const {
  open,
  loading,
  error,
  target,
  record,
  locateNodeHandler,
  closeInspector,
  probeMedia,
  locateCanvasNode,
  locateCanvasNodes,
  invalidateRecordCache,
} = useMediaInspector()

const lazyOutput = ref<ProbedMediaFile | undefined>()
const lazyLoading = ref(false)
const activeTab = ref<'info' | 'diagnostic'>('info')
const diagnostic = ref<GenerationDiagnostic | null>(null)
const diagnosticLoading = ref(false)
const diagnosticCopyLabel = ref('复制诊断')
const fallbackConfirming = ref<false | 'confirm' | 'cancel'>(false)
const drawerSize = computed(() =>
  typeof window !== 'undefined' && window.innerWidth < 640 ? '100%' : '320px',
)

watch(
  () => open.value,
  (isOpen) => {
    if (!isOpen) {
      activeTab.value = 'info'
      diagnostic.value = null
      diagnosticLoading.value = false
      diagnosticCopyLabel.value = '复制诊断'
      fallbackConfirming.value = false
      return
    }
    // 异常态入口（红/黄节点图标）直落「诊断」tab
    activeTab.value = target.value?.initialTab ?? 'info'
  },
)

watch(
  () =>
    [
      open.value,
      record.value?.id,
      record.value?.mediaInfo?.output,
      target.value?.assetMediaInfo?.output,
      target.value?.url,
    ] as const,
  async ([isOpen, , output, assetOutput]) => {
    lazyOutput.value = undefined
    if (!isOpen) return
    if (output?.probeStatus === 'ok') {
      lazyOutput.value = output
      return
    }
    if (assetOutput?.probeStatus === 'ok') {
      lazyOutput.value = assetOutput
      return
    }
    const url = record.value?.url || target.value?.url
    if (!url || url.startsWith('data:')) return
    lazyLoading.value = true
    try {
      lazyOutput.value = await probeMedia(url)
    } catch {
      lazyOutput.value = {
        url,
        probeStatus: 'failed',
        probeError: '未能读取文件属性',
      }
    } finally {
      lazyLoading.value = false
    }
  },
  { immediate: true },
)

const parsedMeta = computed(() => {
  const raw = record.value?.metadata
  if (raw) {
    try {
      return JSON.parse(raw) as Record<string, unknown>
    } catch {
      return {} as Record<string, unknown>
    }
  }
  return { ...(target.value?.assetMeta ?? {}) }
})

/**
 * Seed-Audio 变换回执（锚点节点）：`target.assetMeta.seedAudioTransform` 优先
 * （锚点已有生成记录时 `parsedMeta` 走 record.metadata，不含回执）；无回执 ⇒ null。
 */
const seedTransformReceipt = computed(() => {
  const assetMeta = target.value?.assetMeta as Record<string, unknown> | undefined
  const fromAsset = parseSeedAudioTransformReceipt(assetMeta?.seedAudioTransform)
  if (fromAsset) return fromAsset
  return parseSeedAudioTransformReceipt(
    (parsedMeta.value as Record<string, unknown>).seedAudioTransform,
  )
})
const seedTransformTaskLabel = computed(() => {
  const r = seedTransformReceipt.value
  if (!r) return ''
  return r.taskType === 'separate_audio' ? '音频分轨' : '视频翻配'
})
const seedTransformLanguage = computed(() => {
  const assetMeta = target.value?.assetMeta as Record<string, unknown> | undefined
  const raw =
    assetMeta?.audioTransform ??
    (parsedMeta.value as Record<string, unknown>).audioTransform
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ''
  const code = (raw as Record<string, unknown>).targetLanguage
  return typeof code === 'string' && code.trim() ? seedAudioDubbingLanguageLabel(code.trim()) : ''
})
const seedUsageText = computed(() => {
  const u = seedTransformReceipt.value?.usage
  if (!u) return ''
  const ms = typeof u.finalDurationMs === 'number' ? u.finalDurationMs : u.durationMs
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
  return `${(ms / 1000).toFixed(1)} 秒`
})

async function locateSeedDerived() {
  const ids = seedTransformReceipt.value?.derivedNodeIds ?? []
  if (!ids.length) return
  await locateCanvasNodes(ids)
  closeInspector()
}

async function downloadReceiptFile(url: string, name: string) {
  const resolved = resolveMediaUrl(url)
  if (!resolved) return
  await downloadMediaFile(resolved, mediaDownloadName(url, 'subtitle', name), {
    sessionId: sessionId.value,
  })
}

const mediaInfo = computed<MediaInfo | undefined>(() => {
  const fromRecord = record.value?.mediaInfo
  if (fromRecord?.output || fromRecord?.references?.length) return fromRecord
  const fromAsset = target.value?.assetMediaInfo
  if (fromAsset?.output || fromAsset?.references?.length) return fromAsset
  if (lazyOutput.value) {
    return { output: lazyOutput.value, probedAt: new Date().toISOString() }
  }
  return fromRecord ?? fromAsset
})

const previewUrl = computed(() => {
  const url = record.value?.url || target.value?.url || mediaInfo.value?.output?.url
  return url ? resolveMediaUrl(url) : ''
})

const previewKind = computed(() => {
  if (target.value?.kind) return target.value.kind
  return record.value?.type === 'video' ? 'video' : 'image'
})

const title = computed(() => {
  // 标题只取节点名；无名称时给短语义标签，**永不落入 prompt 全文**——
  // 历史缺陷：曾把整条 prompt 当标题且头部无截断，长提示词把诊断三段式
  // 整体压出抽屉视口（2026-10-12 用户口径：提示词全文的归属是「任务」菜单，
  // 本抽屉的职责是诊断失败原因；需要上下文时走「技术详情」折叠区）。
  const label = target.value?.nodeLabel?.trim()
  if (label) return label
  const rawKind = record.value?.type ?? target.value?.kind
  const kindText = rawKind === 'video' ? '视频' : rawKind === 'audio' ? '音频' : '图片'
  const ts = record.value?.createdAt
  const d = ts ? new Date(ts) : null
  const timeText = d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  return timeText ? `${kindText}任务 · ${timeText}` : `${kindText}任务`
})

const createdAtText = computed(() => {
  const ts = record.value?.createdAt
  if (!ts) return null
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleString()
})

const outputFile = computed(() => mediaInfo.value?.output ?? lazyOutput.value)

const refPreflight = computed(() => record.value?.refPreflight)

const showDiagnosticTab = computed(() =>
  Boolean(record.value && isFailedGenerationStatus(record.value.status)),
)

const diagnosticMessage = computed(() => {
  if (diagnosticLoading.value) return '加载中…'
  return diagnostic.value?.userMessage || '暂无诊断信息'
})

const diagnosticHint = computed(() => {
  if (diagnosticLoading.value) return undefined
  return diagnostic.value?.hint
})

// ===== 诊断 tab 三段式（2026-10-08 与用户拍板：结论 → 动作 → 技术详情） =====

const DIAGNOSTIC_CODE_LABELS: Record<string, string> = {
  insufficient_points: '积分不足',
  upstream_timeout: '上游超时',
  interrupted: '生成中断',
  upstream_error: '上游错误',
  rate_limited: '上游限流',
  cancelled: '已取消',
  invalid_input: '参数有误',
  model_unavailable: '模型不可用',
  upload_required: '缺少参考图',
  fallback_pending: '平台回退待确认',
  unknown: '未知错误',
}

const diagnosticChips = computed(() => {
  const chips: string[] = []
  if (diagnostic.value) {
    chips.push(DIAGNOSTIC_CODE_LABELS[diagnostic.value.code] ?? diagnostic.value.code)
    if (diagnostic.value.httpStatus != null) chips.push(`HTTP ${diagnostic.value.httpStatus}`)
  }
  return chips
})

const diagnosticOccurredAt = computed(() => {
  const ts = diagnostic.value?.occurredAt
  if (!ts) return null
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString()
})

const isFallbackPendingRecord = computed(
  () => record.value?.status === NODE_GENERATION_STATUS.fallback_pending,
)

const technicalRows = computed(() => {
  const d = diagnostic.value
  if (!d) return []
  const rows: Array<{ label: string; value: string; copy?: string; multiline?: boolean }> = []
  if (d.model) rows.push({ label: '模型', value: d.model, copy: d.model })
  if (d.channelId) rows.push({ label: '渠道', value: d.channelId })
  if (d.apiFormat) rows.push({ label: 'API 格式', value: d.apiFormat })
  if (d.httpStatus != null) rows.push({ label: 'HTTP', value: String(d.httpStatus) })
  if (d.taskId) rows.push({ label: '任务 ID', value: d.taskId, copy: d.taskId })
  if (d.occurredAt) rows.push({ label: '发生时间', value: diagnosticOccurredAt.value ?? d.occurredAt })
  // Prompt 上下文只进「技术详情」折叠区（默认收起，不参与首屏高度），限高滚动可复制；
  // 全文与「任务」菜单同源，不在标题/首屏出现（2026-10-12 用户口径）。
  const promptText =
    record.value?.prompt?.trim() ||
    (typeof parsedMeta.value.prompt === 'string' && parsedMeta.value.prompt.trim()) ||
    (typeof parsedMeta.value.promptPreview === 'string' ? parsedMeta.value.promptPreview.trim() : '')
  if (promptText) rows.push({ label: 'Prompt', value: promptText, copy: promptText, multiline: true })
  return rows
})

/** 原始报错（providerSnippet）：受限高、可断行、可滚动，从结构上保证撑不破界面 */
const providerSnippet = computed(() => diagnostic.value?.providerSnippet?.trim() || '')

/** 按错误码给「怎么解决」段落的引导文案（欠费类不给重试主按钮，避免无效重试） */
const remedyGuides = computed(() => {
  if (diagnosticLoading.value) return []
  const code = diagnostic.value?.code
  const guides: string[] = []
  if (code === 'insufficient_points') {
    guides.push('积分不足无法重试，请先充值或切换 BYOK 模型后重试。')
  } else if (isFallbackPendingRecord.value) {
    guides.push('已为你申请平台额度回退：确认后用平台额度继续本次生成，取消则结束本次任务。')
  } else if (code === 'model_unavailable') {
    guides.push('该模型暂不可用，请在模型选择中切换其他模型后重试。')
  } else if (code === 'invalid_input' || code === 'upload_required') {
    guides.push('请检查输入内容或补齐参考图后重试。')
  } else if (diagnostic.value?.hint) {
    guides.push(diagnostic.value.hint)
  }
  return guides
})

// ===== S2-3 退款透明化 + 一键换模型重试 =====

/** 退款提示（refundedPoints>0 时渲染；缺字段/0 不渲染——只透传不重算）。 */
const refundNotice = computed(() => {
  const refunded = diagnostic.value?.refundedPoints
  if (typeof refunded !== 'number' || refunded <= 0) return null
  return `已自动退还 ${refunded} 积分`
})

/** 无可重试语义的错误码：不渲染换模型重试区（spec §3.4 显式留白）。 */
const NON_RETRYABLE_ERROR_CODES = new Set(['cancelled', 'invalid_input', 'upload_required'])

const retryRecommendation = computed<RetryRecommendationView | null>(() => {
  if (diagnosticLoading.value) return null
  const code = diagnostic.value?.code
  if (code && NON_RETRYABLE_ERROR_CODES.has(code)) return null
  const modality = recordTypeToModality(record.value?.type)
  if (!modality || !retryNode) return null
  const meta = parsedMeta.value
  const failedModel =
    (typeof meta.modelKey === 'string' && meta.modelKey.trim()) ||
    (typeof meta.originalModel === 'string' && meta.originalModel.trim()) ||
    diagnostic.value?.model ||
    record.value?.model ||
    ''
  return buildRetryRecommendation({
    failedModel,
    modality,
    channels: allChannels.value,
    healthRows: healthSummary.value?.rows,
  })
})

function retryWithRecommendedModel() {
  const rec = retryRecommendation.value
  const nodeId = target.value?.nodeId ?? record.value?.nodeId
  if (!rec || !nodeId || !retryNode) return
  void retryNode(nodeId, { modelKey: rec.modelKey })
  closeInspector()
}

async function refreshRecordAfterFallback(id: string) {
  invalidateRecordCache(id)
  try {
    const { data: res } = await studioApi.getGeneration(id)
    record.value = res.data
  } catch {
    // 刷新失败不阻塞：节点状态由轮询兜底
  }
}

async function confirmPlatformFallback() {
  const id = record.value?.id
  if (!id || fallbackConfirming.value) return
  fallbackConfirming.value = 'confirm'
  try {
    await studioApi.confirmPlatformFallback(id)
    await refreshRecordAfterFallback(id)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '确认平台回退失败'
  } finally {
    fallbackConfirming.value = false
  }
}

async function cancelPlatformFallback() {
  const id = record.value?.id
  if (!id || fallbackConfirming.value) return
  fallbackConfirming.value = 'cancel'
  try {
    await studioApi.cancelPlatformFallback(id)
    await refreshRecordAfterFallback(id)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '取消平台回退失败'
  } finally {
    fallbackConfirming.value = false
  }
}

const modelLabel = computed(() => {
  const model =
    record.value?.model ||
    String(parsedMeta.value.originalModel ?? parsedMeta.value.model ?? '')
  if (!model) return null
  return modelOptionName(model) || model
})

const channelLabel = computed(() => {
  const source = parsedMeta.value.providerSource
  if (source === 'user') return 'BYOK'
  if (source === 'platform') return '平台'
  return null
})

const generationParams = computed(() => {
  const rows: Array<{ label: string; value: string }> = []
  if (modelLabel.value) rows.push({ label: '模型', value: modelLabel.value })
  if (channelLabel.value) rows.push({ label: '渠道', value: channelLabel.value })
  const aspectRatio = parsedMeta.value.aspectRatio
  if (typeof aspectRatio === 'string' && aspectRatio) {
    rows.push({ label: '比例', value: aspectRatio })
  }
  const resolution = parsedMeta.value.resolution
  if (typeof resolution === 'string' && resolution) {
    rows.push({ label: '分辨率', value: resolution })
  }
  const duration = parsedMeta.value.duration
  if (typeof duration === 'number' && Number.isFinite(duration)) {
    rows.push({ label: '时长', value: `${duration}s` })
  }
  const videoMode = parsedMeta.value.videoMode
  if (typeof videoMode === 'string' && videoMode) {
    rows.push({ label: '视频模式', value: videoMode })
  }
  const points = parsedMeta.value.pointsCharged ?? parsedMeta.value.cost
  if (typeof points === 'number' && Number.isFinite(points)) {
    rows.push({ label: '积分', value: String(points) })
  }
  return rows
})

const fileInfoRows = computed(() => {
  const file = outputFile.value
  if (!file) return []
  const rows: Array<{ label: string; value: string; copy?: string }> = []
  const dims = formatMediaDimensions(file.width, file.height)
  if (dims) rows.push({ label: '尺寸', value: dims })
  const size = formatMediaBytes(file.bytes)
  if (size) rows.push({ label: '体积', value: size })
  if (file.mimeType) rows.push({ label: '格式', value: file.mimeType })
  if (file.durationSec != null) rows.push({ label: '时长', value: `${file.durationSec}s` })
  if (file.url) {
    rows.push({
      label: 'URL',
      value: truncateUrl(file.url),
      copy: file.url,
    })
  }
  return rows
})

const referenceItems = computed(() => {
  const refs = mediaInfo.value?.references
  if (refs?.length) return refs
  if (refPreflight.value?.refs?.length) return refPreflight.value.refs
  return []
})

function formatMetaValue(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

const l2Rows = computed(() => {
  const meta = parsedMeta.value
  const rows: Array<{ label: string; value: string; multiline?: boolean }> = []
  const add = (label: string, raw: unknown, multiline = false) => {
    const value = formatMetaValue(raw)
    if (value) rows.push({ label, value, multiline })
  }
  add('Prompt', record.value?.prompt || parsedMeta.value.prompt || parsedMeta.value.promptPreview, true)
  add('Seed', meta.seed)
  add('Negative', meta.negativePrompt, true)
  add('Generate audio', meta.generateAudio)
  add('refWire', meta.refWire)
  add('gatewayModelId', meta.gatewayModelId)
  add('scenario', meta.scenario)
  add('mergedText', meta.mergedText, true)
  return rows
})

const nativeParamsJson = computed(() => {
  const nativeParams = parsedMeta.value.nativeParams
  if (nativeParams === undefined || nativeParams === null) return null
  return formatMetaValue(nativeParams)
})

const hasL2 = computed(() => l2Rows.value.length > 0 || Boolean(nativeParamsJson.value))

const canLocate = computed(() =>
  Boolean(locateNodeHandler.value && (record.value?.id || target.value?.generationRecordId)),
)

const downloadTitle = computed(() => {
  const url = record.value?.url || target.value?.url || outputFile.value?.url || ''
  return isUpstreamMediaUrl(String(url)) ? UPSTREAM_MEDIA_DOWNLOAD_HINT : '下载'
})

const taskIdCopyLabel = ref('复制任务 ID')

async function loadDiagnostic() {
  const rec = record.value
  if (!rec) return
  diagnosticLoading.value = true
  diagnosticCopyLabel.value = '复制诊断'
  try {
    diagnostic.value = await sharedDiagnosticCache.get('generation', rec.id, () =>
      studioApi.getGenerationDiagnostic(rec.id),
    )
  } catch {
    diagnostic.value = buildFallbackDiagnostic(rec)
  } finally {
    diagnosticLoading.value = false
  }
}

async function switchToDiagnosticTab() {
  activeTab.value = 'diagnostic'
  if (!diagnostic.value && !diagnosticLoading.value) {
    await loadDiagnostic()
  }
}

watch(
  () => [open.value, record.value?.id, record.value?.status] as const,
  async ([isOpen, , status]) => {
    diagnostic.value = null
    fallbackConfirming.value = false
    if (!isOpen || !record.value || !status) return
    if (!isFailedGenerationStatus(status)) {
      // 直落「诊断」但记录实际不是失败态（缓存竞态）⇒ 退回属性 tab，避免出现无 tab 头的孤儿内容
      if (activeTab.value === 'diagnostic') activeTab.value = 'info'
      return
    }
    if (activeTab.value === 'diagnostic') {
      await loadDiagnostic()
    }
  },
)

async function copyTaskId() {
  const id = record.value?.id || target.value?.generationRecordId
  if (!id) return
  try {
    await copyTextToClipboard(id)
    taskIdCopyLabel.value = '已复制'
    setTimeout(() => {
      taskIdCopyLabel.value = '复制任务 ID'
    }, 1500)
  } catch {
    taskIdCopyLabel.value = '复制失败'
  }
}

async function copyDiagnostic() {
  const rec = record.value
  if (!rec) return
  const payload = diagnostic.value || buildFallbackDiagnostic(rec)
  const text = buildCopyForNode(payload, {
    nodeId: target.value?.nodeId ?? rec.nodeId ?? undefined,
    nodeLabel: target.value?.nodeLabel,
    sessionId: sessionId.value,
  })
  try {
    await copyTextToClipboard(text)
    diagnosticCopyLabel.value = '已复制'
    setTimeout(() => {
      diagnosticCopyLabel.value = '复制诊断'
    }, 1500)
  } catch {
    diagnosticCopyLabel.value = '复制失败'
  }
}

async function downloadOutput() {
  const url = record.value?.url || target.value?.url || outputFile.value?.url
  if (!url) return
  const kind = previewKind.value === 'video' ? 'video' : previewKind.value === 'audio' ? 'audio' : 'image'
  await downloadMediaFile(
    resolveMediaUrl(url),
    mediaDownloadName(url, kind, title.value),
    { sessionId: sessionId.value },
  )
}

/**
 * 存入资产库（2026-10-12 hover 收敛配套）：节点 hover 图标收敛为只留 ⓘ 后，
 * 下载/存资产库统一收进本抽屉动作区。数据源与 downloadOutput 同路
 * （record → target 兜底），kind 覆盖 audio（target.kind / record.type 双路）。
 */
const saveLabel = ref('存入资产库')
async function saveOutputToLibrary() {
  const url = record.value?.url || target.value?.url
  if (!url) return
  const type = record.value?.type
  const kind = target.value?.kind ?? (type === 'video' ? 'video' : type === 'audio' ? 'audio' : 'image')
  const ok = await saveAssetToLibrary({
    kind,
    url: resolveMediaUrl(url),
    label: target.value?.nodeLabel ?? title.value,
    prompt: record.value?.prompt || undefined,
    sourceNodeId: target.value?.nodeId,
    sessionId: sessionId.value,
    generationRecordId: record.value?.id || target.value?.generationRecordId,
  })
  if (ok) {
    saveLabel.value = '已存入'
    setTimeout(() => {
      saveLabel.value = '存入资产库'
    }, 1500)
  }
}

async function copyValue(text: string) {
  try {
    await copyTextToClipboard(text)
  } catch {
    // ignore
  }
}
</script>

<template>
  <ElDrawer
    :model-value="open"
    direction="rtl"
    :size="drawerSize"
    :with-header="false"
    append-to-body
    class="media-inspector-drawer"
    @update:model-value="(v: boolean) => { if (!v) closeInspector() }"
  >
    <div class="media-inspector">
      <header class="media-inspector-header">
        <div class="media-inspector-heading">
          <h3 class="media-inspector-title">{{ title }}</h3>
          <p v-if="createdAtText" class="media-inspector-subtitle">{{ createdAtText }}</p>
        </div>
        <button type="button" class="media-inspector-close" aria-label="关闭" @click="closeInspector">
          ×
        </button>
      </header>

      <div v-if="showDiagnosticTab" class="media-inspector-tabs">
        <button
          type="button"
          class="media-inspector-tab"
          :class="{ 'is-active': activeTab === 'info' }"
          @click="activeTab = 'info'"
        >
          属性
        </button>
        <button
          type="button"
          class="media-inspector-tab"
          :class="{ 'is-active': activeTab === 'diagnostic' }"
          @click="switchToDiagnosticTab"
        >
          诊断
        </button>
      </div>

      <div v-if="loading" class="media-inspector-loading">加载中…</div>
      <div v-else-if="error" class="media-inspector-error">{{ error }}</div>
      <div v-else-if="activeTab === 'diagnostic'" class="media-inspector-body">
        <section class="media-inspector-section media-inspector-diagnostic">
          <!-- ① 发生了什么 -->
          <h4 class="media-inspector-section-title">发生了什么</h4>
          <div class="media-inspector-diag-chips" v-if="diagnosticChips.length || diagnosticLoading">
            <span v-for="chip in diagnosticChips" :key="chip" class="media-inspector-diag-chip">
              {{ chip }}
            </span>
          </div>
          <p class="media-inspector-diag-msg">{{ diagnosticMessage }}</p>
          <p v-if="refundNotice" class="media-inspector-diag-remedy">{{ refundNotice }}</p>
          <p v-if="diagnosticHint" class="media-inspector-diag-hint">{{ diagnosticHint }}</p>

          <!-- ② 怎么解决 -->
          <template v-if="remedyGuides.length || isFallbackPendingRecord || retryRecommendation">
            <h4 class="media-inspector-section-title media-inspector-diag-gap">怎么解决</h4>
            <p
              v-for="guide in remedyGuides"
              :key="guide"
              class="media-inspector-diag-remedy"
            >
              {{ guide }}
            </p>
            <div v-if="retryRecommendation" class="media-inspector-diag-actions">
              <button
                type="button"
                class="media-inspector-action media-inspector-action-primary"
                @click="retryWithRecommendedModel"
              >
                换 {{ retryRecommendation.displayName }} 重试
              </button>
              <p class="media-inspector-diag-hint">{{ retryRecommendation.reason }}</p>
            </div>
            <div v-if="isFallbackPendingRecord" class="media-inspector-diag-actions">
              <button
                type="button"
                class="media-inspector-action media-inspector-action-primary"
                :disabled="Boolean(fallbackConfirming)"
                @click="confirmPlatformFallback"
              >
                {{ fallbackConfirming === 'confirm' ? '确认中…' : '用平台额度继续' }}
              </button>
              <button
                type="button"
                class="media-inspector-action media-inspector-action-danger"
                :disabled="Boolean(fallbackConfirming)"
                @click="cancelPlatformFallback"
              >
                {{ fallbackConfirming === 'cancel' ? '取消中…' : '取消本次生成' }}
              </button>
            </div>
          </template>

          <!-- ②½ 让 Agent 诊断：预填 composer（不自动发送，等用户显式发送表达意图） -->
          <div v-if="agentDiagnose && diagnostic" class="media-inspector-diag-actions">
            <button
              type="button"
              class="media-inspector-action"
              @click="agentDiagnose({
                nodeId: target?.nodeId ?? record?.nodeId ?? '',
                title: target?.nodeLabel ?? '未命名节点',
                userMessage: diagnosticMessage,
                errorCode: diagnostic?.code,
                providerSnippet: providerSnippet || null,
              })"
            >
              让 Agent 诊断
            </button>
          </div>

          <!-- ③ 技术详情（默认折叠） -->
          <details
            v-if="technicalRows.length || providerSnippet"
            class="media-inspector-diag-tech"
          >
            <summary class="media-inspector-section-title">技术详情</summary>
            <dl v-if="technicalRows.length" class="media-inspector-dl media-inspector-diag-tech-rows">
              <template v-for="row in technicalRows" :key="row.label">
                <dt>{{ row.label }}</dt>
                <dd :class="{ 'is-multiline': row.multiline }">
                  <span>{{ row.value }}</span>
                  <button
                    v-if="row.copy"
                    type="button"
                    class="media-inspector-copy-inline"
                    @click="copyValue(row.copy)"
                  >
                    复制
                  </button>
                </dd>
              </template>
            </dl>
            <div v-if="providerSnippet" class="media-inspector-diag-snippet-wrap">
              <p class="media-inspector-diag-snippet-label">原始报错</p>
              <pre class="media-inspector-diag-snippet">{{ providerSnippet }}</pre>
            </div>
          </details>

          <button
            type="button"
            class="media-inspector-action"
            :disabled="diagnosticLoading"
            @click="copyDiagnostic"
          >
            {{ diagnosticCopyLabel }}
          </button>
        </section>
      </div>
      <div v-else class="media-inspector-body">
        <section v-if="previewUrl" class="media-inspector-section">
          <div class="media-inspector-preview">
            <img v-if="previewKind === 'image'" :src="previewUrl" alt="" class="media-inspector-media">
            <video
              v-else-if="previewKind === 'video'"
              :src="previewUrl"
              controls
              playsinline
              preload="metadata"
              class="media-inspector-media"
            />
            <audio
              v-else
              :src="previewUrl"
              controls
              preload="metadata"
              class="media-inspector-media"
            />
          </div>
        </section>

        <ElAlert
          v-if="refPreflight && refPreflight.level !== 'none'"
          :type="refPreflight.level === 'error' ? 'error' : 'warning'"
          :closable="false"
          show-icon
          class="media-inspector-alert"
          :title="refPreflight.message"
        />

        <section class="media-inspector-section">
          <h4 class="media-inspector-section-title">文件信息</h4>
          <p v-if="lazyLoading" class="media-inspector-muted">正在读取文件属性…</p>
          <p
            v-else-if="outputFile?.probeStatus === 'failed'"
            class="media-inspector-muted"
          >
            未能读取文件属性
          </p>
          <dl v-else-if="fileInfoRows.length" class="media-inspector-dl">
            <template v-for="row in fileInfoRows" :key="row.label">
              <dt>{{ row.label }}</dt>
              <dd>
                <span>{{ row.value }}</span>
                <button
                  v-if="row.copy"
                  type="button"
                  class="media-inspector-copy-inline"
                  @click="copyValue(row.copy)"
                >
                  复制
                </button>
              </dd>
            </template>
          </dl>
          <p v-else class="media-inspector-muted">暂无文件属性</p>
        </section>

        <section v-if="generationParams.length" class="media-inspector-section">
          <h4 class="media-inspector-section-title">生成参数</h4>
          <dl class="media-inspector-dl">
            <template v-for="row in generationParams" :key="row.label">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="referenceItems.length" class="media-inspector-section">
          <h4 class="media-inspector-section-title">参考媒体</h4>
          <MediaRefList :refs="referenceItems" />
        </section>

        <section v-if="hasL2" class="media-inspector-section">
          <details class="media-inspector-l2">
            <summary class="media-inspector-section-title media-inspector-l2-summary">高级参数</summary>
            <dl v-if="l2Rows.length" class="media-inspector-dl media-inspector-l2-dl">
              <template v-for="row in l2Rows" :key="row.label">
                <dt>{{ row.label }}</dt>
                <dd :class="{ 'is-multiline': row.multiline }">
                  <span>{{ row.value }}</span>
                  <button
                    type="button"
                    class="media-inspector-copy-inline"
                    @click="copyValue(row.value)"
                  >
                    复制
                  </button>
                </dd>
              </template>
            </dl>
            <details v-if="nativeParamsJson" class="media-inspector-native">
              <summary>nativeParams</summary>
              <pre class="media-inspector-pre">{{ nativeParamsJson }}</pre>
            </details>
          </details>
        </section>

        <section
          v-if="seedTransformReceipt"
          class="media-inspector-section"
          data-testid="seed-audio-inspector-section"
        >
          <h4 class="media-inspector-section-title">Seed-Audio 变换</h4>
          <dl class="media-inspector-dl">
            <dt>任务类型</dt>
            <dd>{{ seedTransformTaskLabel }}</dd>
            <template v-if="seedTransformLanguage">
              <dt>目标语种</dt>
              <dd>{{ seedTransformLanguage }}</dd>
            </template>
            <template v-if="seedTransformReceipt.recordId">
              <dt>记录 ID</dt>
              <dd>
                <span>{{ seedTransformReceipt.recordId }}</span>
                <button
                  type="button"
                  class="media-inspector-copy-inline"
                  @click="copyValue(seedTransformReceipt.recordId)"
                >
                  复制
                </button>
              </dd>
            </template>
            <template v-if="seedUsageText">
              <dt>用量时长</dt>
              <dd>{{ seedUsageText }}</dd>
            </template>
          </dl>
          <div
            v-if="seedTransformReceipt.tracks.length"
            class="media-inspector-seed-list"
          >
            <div
              v-for="track in seedTransformReceipt.tracks"
              :key="track.index"
              class="media-inspector-seed-row"
            >
              <span>
                轨 {{ track.index }}<template v-if="track.type"> · {{ track.type }}</template><template v-if="track.description"> · {{ track.description }}</template>
              </span>
              <button
                type="button"
                class="media-inspector-copy-inline"
                @click="downloadReceiptFile(track.url, `音轨${track.index}`)"
              >
                下载
              </button>
            </div>
          </div>
          <div
            v-if="seedTransformReceipt.subtitles.length || seedTransformReceipt.subtitlesSource.length"
            class="media-inspector-seed-list"
          >
            <button
              v-for="(sub, i) in seedTransformReceipt.subtitles"
              :key="`sub-${i}`"
              type="button"
              class="media-inspector-copy-inline"
              @click="downloadReceiptFile(sub.url, '成片字幕')"
            >
              下载成片字幕
            </button>
            <button
              v-for="(sub, i) in seedTransformReceipt.subtitlesSource"
              :key="`src-${i}`"
              type="button"
              class="media-inspector-copy-inline"
              @click="downloadReceiptFile(sub.url, '源字幕')"
            >
              下载源字幕
            </button>
          </div>
          <button
            v-if="seedTransformReceipt.derivedNodeIds.length"
            type="button"
            class="media-inspector-action media-inspector-action-locate"
            data-testid="seed-audio-inspector-locate"
            @click="locateSeedDerived"
          >
            <CanvasLocatePinIcon :size="14" />
            定位派生节点
          </button>
        </section>

        <section class="media-inspector-section media-inspector-actions">
          <button
            v-if="canLocate"
            type="button"
            class="media-inspector-action media-inspector-action-locate"
            @click="locateCanvasNode"
          >
            <CanvasLocatePinIcon :size="14" />
            定位画布节点
          </button>
          <button type="button" class="media-inspector-action" @click="copyTaskId">
            {{ taskIdCopyLabel }}
          </button>
          <button
            v-if="previewUrl"
            type="button"
            class="media-inspector-action"
            :title="downloadTitle"
            @click="downloadOutput"
          >
            下载
          </button>
          <button
            v-if="previewUrl"
            type="button"
            class="media-inspector-action"
            @click="saveOutputToLibrary"
          >
            {{ saveLabel }}
          </button>
        </section>
      </div>
    </div>
  </ElDrawer>
</template>

<style scoped>
.media-inspector {
  display: flex;
  flex-direction: column;
  height: 100%;
  color: var(--neo-text-primary);
}

.media-inspector-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 16px 16px 12px;
  border-bottom: 1px solid var(--neo-border);
}

.media-inspector-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.35;
  /* 结构兜底：任何来源的标题（含长节点名）最多 2 行，撑不破头部
     —— 历史缺陷：prompt 全文当标题 + 无截断，把诊断内容压出视口 */
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.media-inspector-subtitle {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--neo-text-secondary);
}

.media-inspector-close {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--neo-text-secondary);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.media-inspector-close:hover {
  background: rgb(var(--lnk-overlay-rgb) / 0.06);
  color: var(--neo-text-primary);
}

.media-inspector-tabs {
  display: flex;
  gap: 6px;
  padding: 10px 16px 0;
}

.media-inspector-tab {
  flex: 1;
  border: 1px solid var(--neo-border);
  border-radius: 8px;
  padding: 7px 10px;
  background: transparent;
  color: var(--neo-text-secondary);
  font-size: 12px;
  cursor: pointer;
}

.media-inspector-tab.is-active {
  background: rgba(167, 139, 250, 0.12);
  border-color: rgba(167, 139, 250, 0.35);
  color: #ddd6fe;
}

.media-inspector-loading,
.media-inspector-error {
  padding: 16px;
  font-size: 13px;
}

.media-inspector-error {
  color: #fca5a5;
}

.media-inspector-body {
  flex: 1;
  overflow: auto;
  padding: 0 16px 16px;
}

.media-inspector-section {
  padding-top: 14px;
}

.media-inspector-section-title {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 700;
  color: var(--neo-text-secondary);
}

.media-inspector-preview {
  overflow: hidden;
  border-radius: var(--lnk-radius-card);
  border: 1px solid var(--neo-border);
  background: rgba(0, 0, 0, 0.25);
}

.media-inspector-media {
  display: block;
  width: 100%;
  max-height: 180px;
  object-fit: contain;
  background: #000;
}

.media-inspector-alert {
  margin-top: 12px;
}

.media-inspector-dl {
  display: grid;
  grid-template-columns: 72px 1fr;
  gap: 6px 8px;
  margin: 0;
}

.media-inspector-dl dt {
  margin: 0;
  font-size: 11px;
  color: var(--neo-text-secondary);
}

.media-inspector-dl dd {
  margin: 0;
  font-size: 12px;
  word-break: break-all;
}

.media-inspector-dl dd.is-multiline {
  white-space: pre-wrap;
  line-height: 1.45;
}

/* 技术详情里的多行值（Prompt）：限高滚动，展开后也撑不破抽屉 */
.media-inspector-diag-tech-rows dd.is-multiline span {
  display: block;
  max-height: 120px;
  overflow-y: auto;
  white-space: pre-wrap;
  line-height: 1.45;
}

.media-inspector-copy-inline {
  margin-left: 6px;
  border: none;
  background: none;
  color: #a78bfa;
  font-size: 11px;
  cursor: pointer;
  padding: 0;
}

.media-inspector-muted {
  margin: 0;
  font-size: 12px;
  color: var(--neo-text-secondary);
}

.media-inspector-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.media-inspector-action {
  width: 100%;
  border: 1px solid var(--neo-border);
  border-radius: 10px;
  padding: 9px 12px;
  background: rgb(var(--lnk-overlay-rgb) / 0.03);
  color: var(--neo-text-primary);
  font-size: 12px;
  cursor: pointer;
}

.media-inspector-action:hover {
  background: rgb(var(--lnk-overlay-rgb) / 0.06);
}

.media-inspector-action:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.media-inspector-action-locate {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.media-inspector-l2 {
  border: 1px solid var(--neo-border);
  border-radius: var(--lnk-radius-card);
  padding: 8px 10px;
}

.media-inspector-l2-summary {
  cursor: pointer;
  list-style: none;
  margin-bottom: 0;
}

.media-inspector-l2-summary::-webkit-details-marker {
  display: none;
}

.media-inspector-l2-dl {
  margin-top: 10px;
}

.media-inspector-native {
  margin-top: 10px;
}

.media-inspector-native summary {
  cursor: pointer;
  font-size: 11px;
  color: var(--neo-text-secondary);
}

.media-inspector-pre {
  margin: 8px 0 0;
  padding: 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.25);
  font-size: 10px;
  line-height: 1.4;
  overflow: auto;
  max-height: 160px;
  white-space: pre-wrap;
  word-break: break-all;
}

.media-inspector-diagnostic {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.media-inspector-diag-gap {
  margin-top: 6px;
}

.media-inspector-diag-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.media-inspector-diag-chip {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--lnk-error-border);
  background: var(--lnk-error-bg);
  color: #fca5a5;
  font-size: 10.5px;
  line-height: 1.5;
}

.media-inspector-diag-remedy {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--neo-text-primary);
}

.media-inspector-diag-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.media-inspector-action-primary {
  border-color: rgba(167, 139, 250, 0.45);
  background: rgba(167, 139, 250, 0.16);
  color: #ddd6fe;
}

.media-inspector-action-primary:hover {
  background: rgba(167, 139, 250, 0.26);
}

.media-inspector-action-danger {
  color: #fca5a5;
}

.media-inspector-diag-tech {
  border: 1px solid var(--neo-border);
  border-radius: var(--lnk-radius-card);
  padding: 8px 10px;
}

.media-inspector-diag-tech > summary {
  cursor: pointer;
  list-style: none;
  margin-bottom: 0;
}

.media-inspector-diag-tech > summary::-webkit-details-marker {
  display: none;
}

.media-inspector-diag-tech[open] > summary {
  margin-bottom: 10px;
}

.media-inspector-diag-tech-rows {
  margin-bottom: 8px;
}

.media-inspector-diag-snippet-wrap {
  margin-top: 4px;
}

.media-inspector-diag-snippet-label {
  margin: 0 0 4px;
  font-size: 11px;
  color: var(--neo-text-secondary);
}

.media-inspector-diag-snippet {
  margin: 0;
  padding: 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.25);
  font-size: 10px;
  line-height: 1.45;
  color: var(--neo-text-secondary);
  overflow: auto;
  max-height: 160px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.media-inspector-diag-msg {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.media-inspector-diag-hint {
  margin: 0;
  font-size: 11px;
  color: var(--neo-text-secondary);
  line-height: 1.45;
}
</style>

<style>
.media-inspector-drawer .el-drawer__body {
  padding: 0;
  background: var(--neo-popover-bg, #14141a);
}

.media-inspector-seed-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 6px;
}

.media-inspector-seed-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--neo-text-secondary);
}
</style>

