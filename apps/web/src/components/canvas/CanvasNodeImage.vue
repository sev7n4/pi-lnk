<script setup lang="ts">
import NeoBaseNode from '@/components/canvas/NeoBaseNode.vue'
import NodePendingPrompt from '@/components/canvas/NodePendingPrompt.vue'
import NodeTaskCornerActions from '@/components/canvas/NodeTaskCornerActions.vue'
import NodeStatusInfoButton from '@/components/canvas/NodeStatusInfoButton.vue'
import { resolveImageNodeDisplaySize } from '@/components/canvas/mediaNodeDisplaySize'
import MediaInfoSummary from '@/components/media/MediaInfoSummary.vue'
import { useCanvasEditorStore } from '@/stores/canvasEditor'
import { isPartAnchoredNode } from '@/composables/useProposeAnchor'
import { resolveMediaUrl } from '@/services/api-base'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useNodeMediaUpload } from '@/composables/useNodeMediaUpload'
import { useMediaInspector, type NodeMediaInfoSummary } from '@/composables/useMediaInspector'
import { useNodeMediaInfoFooter } from '@/composables/useNodeMediaInfoFooter'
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
    /** T9：扩图应用链路写入的节点卡显示尺寸（优先级最高）；缺省按 imageAspect / mediaInfo 比例推导 */
    nodeSize?: { width: number; height: number }
  }
}>()

// P0-2：等待期（proposal part 锚定）提议摘要强制可见（status 尚未到达，规格 2026-10-30 §4.3）。
const proposeWaiting = computed(() => isPartAnchoredNode(props.id))
const editor = useCanvasEditorStore()
const route = useRoute()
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
// P2（2026-12-31）：诊断入口统一读 label ?? title（agent 建节点只写 title），不再回退「未命名节点」。
const nodeDisplayLabel = computed(() =>
  resolveNodeDisplayLabel(props.data as Record<string, unknown>),
)
const showMediaSummary = computed(() => Boolean(props.data.url && props.data.mediaInfo))
const showInspectorBtn = computed(() => Boolean(props.data.generationRecordId))
const isCompleted = computed(() => props.data.status === NODE_GENERATION_STATUS.completed)
/** ADR-0011：待确认态（dock 已门控）⇒ 节点本体改渲染提示词摘要，不给上传入口 */
const isPendingConfirm = computed(() => props.data.status === NODE_PENDING_CONFIRM_STATUS)
/** 节点尺寸跟随素材比例（长边 280 包络；nodeSize 扩图链路优先，probe 真实比例次之） */
const displaySize = computed(() => resolveImageNodeDisplaySize(props.data as Record<string, unknown>))
useNodeMediaInfoFooter({
  nodeId: props.id,
  url: computed(() => props.data.url),
  kind: 'image',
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
} = useNodeMediaUpload(props.id, 'image')

function openPreview() {
  if (!displayUrl.value) return
  editor.openMediaPreview({
    url: displayUrl.value,
    kind: 'image',
    label: props.data.label ?? props.data.prompt,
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
    kind: 'image',
  })
}
</script>

<template>
  <NeoBaseNode
    node-type="image"
    :selected="selected"
    :data="data"
    :status="data.status"
    :width="displaySize.width"
    :height="displaySize.height"
  >
    <template v-if="showMediaSummary && data.mediaInfo" #footer>
      <MediaInfoSummary v-bind="data.mediaInfo" />
    </template>
    <div
      class="neo-gen-card neo-node-upload-target"
      :class="{
        'is-drag-over': dragOver,
        'is-reject': rejectFlash,
      }"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div
        v-if="data.url"
        class="neo-gen-preview neo-checkerboard"
        title="双击预览大图"
        @dblclick.stop="openPreview"
      >
        <img :src="displayUrl" alt="" class="pointer-events-none" draggable="false">
        <button
          v-if="!showInspectorBtn"
          type="button"
          class="neo-node-preview-btn nodrag"
          title="预览大图"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="openPreview"
        >
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
        <button
          v-if="!showInspectorBtn"
          type="button"
          class="neo-node-replace-btn nodrag"
          title="替换图片"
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
          <!-- ADR-0011 决定 1：待确认态渲染提示词摘要（dock 已对该态门控，摘要必须回到节点本体）。
               其余状态维持「上传 / 等待生成」占位。 -->
          <NodePendingPrompt :prompt="data.prompt" :label="data.label" :status="data.status" :propose-waiting="proposeWaiting" />
          <template v-if="!isPendingConfirm">
            <button
              v-if="data.status !== 'generating' && data.status !== 'uploading'"
              type="button"
              class="neo-node-upload-btn nodrag"
              title="上传图片"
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
                  : nodePlaceholderText(data.status, undefined, data.failureScope)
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
