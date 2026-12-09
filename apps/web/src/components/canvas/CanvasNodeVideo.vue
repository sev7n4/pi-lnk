<script setup lang="ts">
import NeoBaseNode from '@/components/canvas/NeoBaseNode.vue'
import NodePendingPrompt from '@/components/canvas/NodePendingPrompt.vue'
import NodeTaskCornerActions from '@/components/canvas/NodeTaskCornerActions.vue'
import NodeStatusInfoButton from '@/components/canvas/NodeStatusInfoButton.vue'
import VideoTimelineCard from '@/components/canvas/VideoTimelineCard.vue'
import VideoTimelineEditorOverlay from '@/components/canvas/VideoTimelineEditorOverlay.vue'
import { fetchTimelineSources, submitTimelineOps, type TimelineSource } from '@/composables/useVideoTimelineEdit'
import type { TimelineOp } from '@lnkpi/shared'
import { api } from '@/services/api'
import type { VideoTimeline } from '@lnkpi/shared'
import { resolveVideoNodeDisplaySize } from '@/components/canvas/mediaNodeDisplaySize'
import MediaInfoSummary from '@/components/media/MediaInfoSummary.vue'
import { useCanvasEditorStore } from '@/stores/canvasEditor'
import { useCapabilities } from '@/composables/useCapabilities'
import { isPartAnchoredNode } from '@/composables/useProposeAnchor'
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { resolveMediaUrl } from '@/services/api-base'
import { useNodeMediaUpload } from '@/composables/useNodeMediaUpload'
import { useMediaInspector, type NodeMediaInfoSummary } from '@/composables/useMediaInspector'
import { useNodeMediaInfoFooter } from '@/composables/useNodeMediaInfoFooter'
import { downloadMediaFile, isUpstreamMediaUrl, mediaDownloadName, UPSTREAM_MEDIA_DOWNLOAD_HINT } from '@/composables/useCanvasMedia'
import { saveAssetToLibrary } from '@/composables/useAssetLibrary'
import { NODE_GENERATION_STATUS, NODE_PENDING_CONFIRM_STATUS } from '@/constants/dockStudio'
import { nodePlaceholderText } from '@/utils/incompleteNode'

const props = defineProps<{
  id: string
  selected?: boolean
  data: {
    url?: string
    status: string
    uploadProgress?: number
    duration?: number
    /** ADR-0011：待确认态在节点本体渲染提示词摘要（此前 video 侧未声明，propose 会写入） */
    prompt?: string
    label?: string
    errorMessage?: string
    errorCode?: string
    /** 2026-11-10 历史失败分窗：historical / dismissed / 缺省=本次失败 */
    failureScope?: string
    generationStartedAt?: string
    generationRecordId?: string
    materialId?: string
    mediaInfo?: NodeMediaInfoSummary
    videoSettings?: { aspectRatio?: string }
    timeline?: unknown
    proposalKind?: string
  }
}>()

const editor = useCanvasEditorStore()
const route = useRoute()
// P0-2：等待期（proposal part 锚定）提议摘要强制可见（status 尚未到达，规格 2026-10-30 §4.3）。
const proposeWaiting = computed(() => isPartAnchoredNode(props.id))
const { openInspector } = useMediaInspector()
const sessionId = computed(() => route.params.sessionId as string | undefined)
const taskId = computed(
  () =>
    (typeof props.data.generationRecordId === 'string' && props.data.generationRecordId) ||
    (typeof props.data.materialId === 'string' && props.data.materialId) ||
    undefined,
)
const taskKind = computed(() =>
  typeof props.data.generationRecordId === 'string' && props.data.generationRecordId
    ? ('generation' as const)
    : typeof props.data.materialId === 'string' && props.data.materialId
      ? ('material' as const)
      : undefined,
)
const displayUrl = computed(() => resolveMediaUrl(String(props.data.url ?? '')))
const downloadTitle = computed(() =>
  isUpstreamMediaUrl(String(props.data.url ?? ''))
    ? UPSTREAM_MEDIA_DOWNLOAD_HINT
    : '下载视频',
)
const showMediaSummary = computed(() => Boolean(props.data.url && props.data.mediaInfo))
const showInspectorBtn = computed(() => Boolean(props.data.generationRecordId))
const isCompleted = computed(() => props.data.status === NODE_GENERATION_STATUS.completed)
/** ADR-0011：待确认态（dock 已门控）⇒ 节点本体改渲染提示词摘要，不给上传入口 */
const isPendingConfirm = computed(() => props.data.status === NODE_PENDING_CONFIRM_STATUS)

function isVideoTimeline(value: unknown): value is VideoTimeline {
  if (!value || typeof value !== 'object') return false
  const t = value as Partial<VideoTimeline>
  return t.version === 1 && Array.isArray(t.trackOrder) && Array.isArray(t.tracks) && !!t.export
}
const timelineCard = computed(() => (isVideoTimeline(props.data.timeline) ? props.data.timeline : null))
/**
 * 渲染能力（**服务端运行时能力位**，2026-12-09）。
 *
 * ⭐ 此前读构建期 `import.meta.env.VITE_VIDEO_TIMELINE_RENDER_ENABLED === 'true'`，
 * 生产 bundle 未注入该变量 ⇒ 后端已启用、渲染 worker 正常，但导出按钮恒灰
 * （"后端开、前端关"的假失败）。现改读 `/agent/capabilities/list` 的
 * `videoTimelineRenderEnabled` ⇒ 后端开关变化后**无需重建 web**。
 *
 * ⚠️ fail-closed：能力加载中 / 端点失败 / 字段缺失 ⇒ 一律禁用。
 */
const { videoTimelineRenderEnabled: renderEnabled, videoTimelineRenderDisabledReason: renderDisabledReason } =
  useCapabilities()
/** P1.4：就地浮层编辑态。 */
const timelineEditorOpen = ref(false)
const timelineSaveError = ref('')
/** P2.5：打开浮层前拉画布素材源，供 add_audio 等 op 校验真实节点。 */
const timelineSources = ref<TimelineSource[]>([])

/** P1.3：竖屏节点（h>w）让卡片时间线片段纵向堆叠，避免横线挤压。 */
const timelinePortrait = computed(() => displaySize.value.height > displaySize.value.width)

async function commitTimelineOps(ops: TimelineOp[]) {
  if (!sessionId.value || !timelineCard.value) return
  const res = await submitTimelineOps({ sessionId: sessionId.value, nodeId: props.id, ops })
  if (!res.ok) {
    timelineSaveError.value = res.error ?? '保存失败'
    return // 保留浮层编辑态，不静默丢弃
  }
  timelineSaveError.value = ''
  timelineEditorOpen.value = false // 服务端回读为准；画布经 WS 刷新节点
}

async function openTimelineEditor() {
  timelineSaveError.value = ''
  timelineSources.value = await fetchTimelineSources(sessionId.value ?? '')
  timelineEditorOpen.value = true
}

/** P1.3：播放取片段真实 url（create 时从上游复制），复用现有沉浸式预览壳，不造播放器。 */
function requestTimelinePlay(payload: { url: string; title: string; estimated: boolean }) {
  if (!payload.url) return
  editor.openMediaPreview({
    url: resolveMediaUrl(payload.url),
    kind: 'video',
    label: payload.title,
    nodeId: props.id,
  })
}

async function requestTimelineRender() {
  if (!timelineCard.value || !sessionId.value || !renderEnabled.value) return
  const busy = props.data.status === 'queued' || props.data.status === 'rendering'
  if (busy) return
  if (!window.confirm('确认按当前时间线渲染成片？')) return
  await api.post('/video-timeline/propose-render', { sessionId: sessionId.value, nodeId: props.id })
  await api.post('/video-timeline/render', { sessionId: sessionId.value, nodeId: props.id })
}
/** 节点尺寸跟随素材比例（长边 320 包络，probe 真实比例优先） */
const displaySize = computed(() => resolveVideoNodeDisplaySize(props.data as Record<string, unknown>))
useNodeMediaInfoFooter({
  nodeId: props.id,
  url: computed(() => props.data.url),
  kind: 'video',
  mediaInfo: computed(() => props.data.mediaInfo),
})
const {
  accept,
  dragOver,
  rejectFlash,
  fileInput,
  openPicker,
  onFileChange,
  onDragOver,
  onDragLeave,
  onDrop,
} = useNodeMediaUpload(props.id, 'video')

function download() {
  if (!displayUrl.value) return
  void downloadMediaFile(
    displayUrl.value,
    mediaDownloadName(displayUrl.value, 'video', props.data.label),
    { sessionId: sessionId.value },
  )
}

function saveToLibrary() {
  const url = String(props.data.url ?? '').trim()
  if (!url) return
  void saveAssetToLibrary({
    kind: 'video',
    url,
    label: props.data.label ?? '',
    sourceNodeId: props.id,
    sessionId: sessionId.value,
    generationRecordId: props.data.generationRecordId,
  })
}

/** 双击 / 播放按钮 → 沉浸式预览（单击仍弹 dock，2026-10-07 拍板） */
function openPreview() {
  if (!displayUrl.value) return
  editor.openMediaPreview({
    url: displayUrl.value,
    kind: 'video',
    label: props.data.label,
    generationRecordId: props.data.generationRecordId,
    nodeId: props.id,
  })
}

function openMediaInspector(e?: Event) {
  e?.stopPropagation()
  e?.preventDefault()
  const recordId = props.data.generationRecordId
  if (!recordId) return
  void openInspector({
    generationRecordId: recordId,
    nodeId: props.id,
    nodeLabel: props.data.label,
    url: props.data.url,
    kind: 'video',
  })
}
</script>

<template>
  <NeoBaseNode
    node-type="video"
    :selected="selected"
    :data="data"
    :status="data.status"
    :width="displaySize.width"
    :height="displaySize.height"
  >
    <template v-if="showMediaSummary && data.mediaInfo" #footer>
      <MediaInfoSummary v-bind="data.mediaInfo" />
    </template>
    <VideoTimelineCard
      v-if="timelineCard"
      :node-id="id"
      :timeline="timelineCard"
      :status="data.status"
      :render-enabled="renderEnabled"
      :render-disabled-reason="renderDisabledReason"
      :portrait="timelinePortrait"
      @request-render="requestTimelineRender"
      @request-edit="openTimelineEditor"
      @request-play="requestTimelinePlay"
    />
    <div
      v-if="!timelineCard"
      class="neo-gen-card neo-node-upload-target"
      :class="{
        'is-drag-over': dragOver,
        'is-reject': rejectFlash,
      }"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div v-if="data.url" class="neo-gen-preview" title="双击预览" @dblclick.stop="openPreview">
        <video
          :src="displayUrl"
          muted
          playsinline
          preload="metadata"
          class="neo-gen-video-poster"
        />
        <button
          type="button"
          class="neo-gen-video-play-btn nodrag"
          title="播放视频"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="openPreview"
        >
          <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
        <button
          v-if="!showInspectorBtn"
          type="button"
          class="neo-node-replace-btn nodrag"
          title="替换视频"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="openPicker"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        </button>
        <button
          v-if="!showInspectorBtn"
          type="button"
          class="neo-node-download-btn nodrag"
          :title="downloadTitle"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="download"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        </button>
        <button
          v-if="!showInspectorBtn"
          type="button"
          class="neo-node-save-btn nodrag"
          title="存入资产库"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="saveToLibrary"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
          </svg>
        </button>
        <button
          v-if="showInspectorBtn"
          type="button"
          class="neo-media-inspector-btn nodrag"
          :class="{ 'is-completed': isCompleted }"
          aria-label="媒体属性"
          title="媒体属性"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="openMediaInspector"
        >
          ⓘ
        </button>
      </div>
      <div
        v-else
        class="neo-node-placeholder"
        :class="{
          'is-generating': data.status === 'generating',
          'is-uploading': data.status === 'uploading',
          'is-failed': data.status === 'failed' || data.status === 'error',
        }"
      >
        <div class="neo-placeholder-content">
          <!-- ADR-0011 决定 1：待确认态渲染提示词摘要（dock 已对该态门控） -->
          <NodePendingPrompt :prompt="data.prompt" :label="data.label" :status="data.status" :propose-waiting="proposeWaiting" />
          <template v-if="!isPendingConfirm">
            <button
              v-if="data.status !== 'generating' && data.status !== 'uploading'"
              type="button"
              class="neo-node-upload-btn nodrag"
              title="上传视频"
              @pointerdown.stop
              @mousedown.stop
              @click.stop="openPicker"
            >
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.5">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </button>
            <span class="neo-placeholder-text">
              {{
                data.status === 'uploading'
                  ? `上传中 ${data.uploadProgress ?? 0}%`
                  : nodePlaceholderText(data.status, '视频生成中...', data.failureScope)
              }}
            </span>
          </template>
          <NodeStatusInfoButton
            v-if="showInspectorBtn"
            :status="data.status"
            :task-kind="taskKind"
            :task-id="taskId"
            :node-label="typeof data.label === 'string' ? data.label : undefined"
            @inspect="openMediaInspector()"
          />
          <div v-if="data.status === 'uploading'" class="neo-upload-progress">
            <div class="neo-upload-progress-bar" :style="{ width: `${data.uploadProgress ?? 0}%` }" />
          </div>
          <span v-if="data.duration" class="text-[11px] text-fg-3">{{ data.duration }}s</span>
        </div>
      </div>
      <input
        ref="fileInput"
        type="file"
        :accept="accept"
        class="nodrag hidden"
        @click.stop
        @change="onFileChange"
      >
      <NodeTaskCornerActions
        :status="data.status"
        :started-at="typeof data.generationStartedAt === 'string' ? data.generationStartedAt : undefined"
        :error-message="data.errorMessage as string | undefined"
        :error-code="data.errorCode as string | undefined"
        :failure-scope="data.failureScope"
        :task-kind="taskKind"
        :task-id="taskId"
        :node-label="typeof data.label === 'string' ? data.label : undefined"
        :session-id="sessionId"
        error-detail="status-icon"
      />
    </div>
  </NeoBaseNode>
  <VideoTimelineEditorOverlay
    v-if="timelineEditorOpen && timelineCard"
    :node-id="id"
    :timeline="timelineCard"
    :sources="timelineSources"
    :save-error="timelineSaveError"
    @close="timelineEditorOpen = false"
    @commit="commitTimelineOps"
    @preview="requestTimelinePlay"
  />
</template>
