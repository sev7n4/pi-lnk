<script setup lang="ts">
import NeoBaseNode from '@/components/canvas/NeoBaseNode.vue'
import NodePendingPrompt from '@/components/canvas/NodePendingPrompt.vue'
import NodeTaskCornerActions from '@/components/canvas/NodeTaskCornerActions.vue'
import NodeStatusInfoButton from '@/components/canvas/NodeStatusInfoButton.vue'
import VideoTimelineCard from '@/components/canvas/VideoTimelineCard.vue'
import { requestTimelineRender } from '@/composables/useVideoTimelineEdit'
import { isVideoTimeline } from '@lnkpi/shared'
import { resolveVideoNodeDisplaySize } from '@/components/canvas/mediaNodeDisplaySize'
import MediaInfoSummary from '@/components/media/MediaInfoSummary.vue'
import { useCanvasEditorStore } from '@/stores/canvasEditor'
import { useCapabilities } from '@/composables/useCapabilities'
import { isPartAnchoredNode } from '@/composables/useProposeAnchor'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { resolveMediaUrl } from '@/services/api-base'
import { useNodeMediaUpload } from '@/composables/useNodeMediaUpload'
import { useMediaInspector, type NodeMediaInfoSummary } from '@/composables/useMediaInspector'
import { useNodeMediaInfoFooter } from '@/composables/useNodeMediaInfoFooter'
import { downloadMediaFile, isUpstreamMediaUrl, mediaDownloadName, UPSTREAM_MEDIA_DOWNLOAD_HINT } from '@/composables/useCanvasMedia'
import { saveAssetToLibrary } from '@/composables/useAssetLibrary'
import { NODE_GENERATION_STATUS, NODE_PENDING_CONFIRM_STATUS } from '@/constants/dockStudio'
import { nodePlaceholderText } from '@/utils/incompleteNode'
import { resolveNodeDisplayLabel } from '@/components/canvas/neoNodeMeta'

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
    /** Seed-Audio 翻配成片：worker 派生时写 `seedAudioTaskType: 'dubbing_video'` */
    seedAudioTaskType?: string
    /** 翻配成片字幕（成片字幕 / 源字幕）下载入口 */
    subtitlesUrl?: string
    subtitlesSourceUrl?: string
    transformRecordId?: string
    transformSourceNodeId?: string
    transformAnchorNodeId?: string
  }
}>()

const editor = useCanvasEditorStore()
// P2（2026-12-31）：诊断入口统一读 label ?? title（agent 建节点只写 title），不再回退「未命名节点」。
const nodeDisplayLabel = computed(() =>
  resolveNodeDisplayLabel(props.data as Record<string, unknown>),
)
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
/** Seed-Audio 翻配成片角标（字段缺失 ⇒ 不显示，不影响播放）。 */
const isSeedDubbingOutput = computed(() => props.data.seedAudioTaskType === 'dubbing_video')
const subtitleLinks = computed(() => {
  const links: Array<{ key: string; label: string; url: string }> = []
  const main = typeof props.data.subtitlesUrl === 'string' ? props.data.subtitlesUrl.trim() : ''
  const source =
    typeof props.data.subtitlesSourceUrl === 'string' ? props.data.subtitlesSourceUrl.trim() : ''
  if (main) links.push({ key: 'subtitles', label: '字幕', url: main })
  if (source) links.push({ key: 'subtitles-source', label: '源字幕', url: source })
  return links
})

function downloadSubtitle(url: string, label: string) {
  const resolved = resolveMediaUrl(url)
  if (!resolved) return
  void downloadMediaFile(
    resolved,
    mediaDownloadName(resolved, 'subtitle', `翻配${label}`),
    { sessionId: sessionId.value },
  )
}
/** ADR-0011：待确认态（dock 已门控）⇒ 节点本体改渲染提示词摘要，不给上传入口 */
const isPendingConfirm = computed(() => props.data.status === NODE_PENDING_CONFIRM_STATUS)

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
const { videoTimelineRenderEnabled: renderEnabled } = useCapabilities()

/** 预览窗画面比例（声明比例字符串，非法不猜）。 */
const timelineAspectRatio = computed(() => {
  const ratio = (props.data.videoSettings as { aspectRatio?: unknown } | undefined)?.aspectRatio
  return typeof ratio === 'string' && /^\d+\s*:\s*\d+$/.test(ratio.trim()) ? ratio.trim() : undefined
})

async function onTimelineRenderRequest() {
  if (!timelineCard.value || !sessionId.value || !renderEnabled.value) return
  const busy = props.data.status === 'queued' || props.data.status === 'rendering'
  if (busy) return
  await requestTimelineRender(sessionId.value, props.id)
}
/**
 * 节点尺寸：时间线是完整工作台，脱离普通视频 320px 长边包络，固定工作尺寸；
 * 普通视频节点维持素材比例跟随（长边 320 包络，probe 真实比例优先）。
 */
const TIMELINE_WORK_SIZE = { width: 800, height: 520 }
const displaySize = computed(() => timelineCard.value
  ? TIMELINE_WORK_SIZE
  : resolveVideoNodeDisplaySize(props.data as Record<string, unknown>))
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
    nodeLabel: nodeDisplayLabel.value,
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
      :final-video-url="typeof data.url === 'string' ? data.url : undefined"
      :aspect-ratio="timelineAspectRatio"
      @request-render="onTimelineRenderRequest"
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
        <span
          v-if="isSeedDubbingOutput"
          class="neo-video-seed-dub-badge nodrag"
          data-testid="seed-audio-dubbing-badge"
        >
          翻配成片
        </span>
      </div>
      <div
        v-if="subtitleLinks.length"
        class="neo-video-seed-subtitles"
        data-testid="seed-audio-subtitle-links"
      >
        <button
          v-for="link in subtitleLinks"
          :key="link.key"
          type="button"
          class="neo-video-seed-subtitle-btn nodrag"
          :data-testid="`seed-audio-subtitle-${link.key}`"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="downloadSubtitle(link.url, link.label)"
        >
          下载{{ link.label }}
        </button>
      </div>
      <div
        v-if="!data.url"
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
            :node-label="nodeDisplayLabel"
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
        :node-label="nodeDisplayLabel"
        :session-id="sessionId"
        error-detail="status-icon"
      />
    </div>
  </NeoBaseNode>
</template>

<style scoped>
.neo-video-seed-dub-badge {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 2;
  border-radius: var(--lnk-radius-sm);
  padding: 1px 5px;
  font-size: 9px;
  font-weight: 600;
  background: color-mix(in srgb, var(--neo-text-primary) 72%, transparent);
  color: var(--neo-bg, var(--neo-text-primary));
}

.neo-video-seed-subtitles {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 6px;
}

.neo-video-seed-subtitle-btn {
  border: 1px solid var(--neo-border);
  border-radius: var(--lnk-radius-sm);
  padding: 2px 6px;
  font-size: 10px;
  background: transparent;
  color: var(--neo-text-secondary);
  cursor: pointer;
}

.neo-video-seed-subtitle-btn:hover {
  background: var(--neo-hover-bg);
  color: var(--neo-text-primary);
}
</style>
