<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useCanvasEditorStore } from '@/stores/canvasEditor'
import { useMediaInspector } from '@/composables/useMediaInspector'
import {
  downloadMediaFile,
  isUpstreamMediaUrl,
  mediaDownloadName,
  UPSTREAM_MEDIA_DOWNLOAD_HINT,
} from '@/composables/useCanvasMedia'
import { saveAssetToLibrary } from '@/composables/useAssetLibrary'

const editor = useCanvasEditorStore()
const { openInspector } = useMediaInspector()
const route = useRoute()
const sessionId = computed(() => route.params.sessionId as string | undefined)
const target = computed(() => editor.previewTarget)
const canOpenInspector = computed(() => {
  if (!target.value) return false
  return Boolean(
    target.value.generationRecordId ||
    target.value.assetMediaInfo?.output ||
    target.value.url,
  )
})
const downloadTitle = computed(() => {
  if (!target.value) return '下载'
  return isUpstreamMediaUrl(target.value.url) ? UPSTREAM_MEDIA_DOWNLOAD_HINT : '下载'
})

const canEdit = computed(() => target.value?.kind === 'image' && Boolean(target.value?.nodeId))

/**
 * 1:1 原始尺寸（2026-10-08 灯箱微调）：默认「适应窗口」，切到 1:1 时解除尺寸约束、
 * 遮罩层可滚动平移 —— 看细节像素（抠图边缘 / 文字）时不再被缩放糊掉。
 * 换一张图自动回到「适应」，避免上一张的放大状态残留。
 */
const actualSize = ref(false)
const canToggleActualSize = computed(() => target.value?.kind === 'image')
const actualSizeLabel = computed(() => (actualSize.value ? '适应' : '1:1'))

/** 视频加载态：元数据到达前 <video> 无固有宽高，需显式比例兜底；失败要显式报出。 */
const videoState = ref<'loading' | 'ready' | 'error'>('loading')

function toggleActualSize() {
  if (!canToggleActualSize.value) return
  actualSize.value = !actualSize.value
}

watch(target, () => {
  actualSize.value = false
  videoState.value = 'loading'
})

function openEditorFromPreview() {
  const t = target.value
  if (!t?.nodeId || t.kind !== 'image') return
  editor.closeMediaPreview()
  editor.openImageEditor({ nodeId: t.nodeId, url: t.url })
}

async function savePreviewToLibrary() {
  const t = target.value
  if (!t?.nodeId) return
  // 音频暂无资产库入库通道，落到 video/image 映射前提前返回
  if (t.kind === 'audio') return
  await saveAssetToLibrary({
    kind: t.kind === 'video' ? 'video' : 'image',
    url: t.url,
    label: t.label,
    sourceNodeId: t.nodeId,
    generationRecordId: t.generationRecordId,
    sessionId: sessionId.value,
  })
}

function close() {
  editor.closeMediaPreview()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && target.value) {
    event.stopPropagation()
    close()
  }
}

async function download() {
  if (!target.value) return
  await downloadMediaFile(
    target.value.url,
    mediaDownloadName(target.value.url, target.value.kind, target.value.label),
    { sessionId: sessionId.value },
  )
}

function openInspectorFromPreview() {
  const t = target.value
  if (!t) return
  void openInspector({
    generationRecordId: t.generationRecordId,
    nodeLabel: t.label,
    url: t.url,
    kind: t.kind === 'video' ? 'video' : 'image',
    assetMediaInfo: t.assetMediaInfo,
    assetMeta: t.assetMeta,
  })
}

onMounted(() => window.addEventListener('keydown', onKeydown, true))
onUnmounted(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <Teleport to="body">
    <Transition name="preview-fade">
      <div
        v-if="target"
        class="media-preview-mask fixed inset-0 z-[120] flex items-center justify-center"
        :class="{ 'is-actual': actualSize }"
        @click.self="close"
      >
        <!-- 顶部操作栏 -->
        <div class="absolute right-4 top-4 z-10 flex items-center gap-2">
          <button
            v-if="canEdit"
            type="button"
            class="preview-ctl preview-ctl-text preview-ctl-accent"
            @click.stop="openEditorFromPreview"
          >
            编辑
          </button>
          <button
            v-if="target?.nodeId"
            type="button"
            class="preview-ctl preview-ctl-text"
            @click.stop="savePreviewToLibrary"
          >
            存入资产库
          </button>
          <button
            v-if="canOpenInspector"
            type="button"
            class="preview-ctl preview-ctl-text"
            title="更多信息"
            @click.stop="openInspectorFromPreview"
          >
            更多信息
          </button>
          <button
            v-if="canToggleActualSize"
            type="button"
            class="preview-ctl preview-ctl-text"
            :title="actualSize ? '适应窗口（双击图片切换）' : '原始尺寸 1:1（双击图片切换）'"
            @click.stop="toggleActualSize"
          >
            {{ actualSizeLabel }}
          </button>
          <button
            type="button"
            class="preview-ctl"
            :title="downloadTitle"
            @click.stop="download"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>
          <button
            type="button"
            class="preview-ctl"
            title="关闭 (Esc)"
            @click.stop="close"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <!-- 媒体主体 -->
        <img
          v-if="target.kind === 'image'"
          :src="target.url"
          :alt="target.label ?? ''"
          class="preview-media neo-checkerboard select-none"
          :class="{ 'is-actual': actualSize }"
          draggable="false"
          title="双击切换原始尺寸"
          @dblclick.stop="toggleActualSize"
        >
        <video
          v-else-if="target.kind === 'video'"
          :src="target.url"
          controls
          autoplay
          class="preview-media preview-video"
          :class="{ 'is-loading': videoState !== 'ready' }"
          @loadedmetadata="videoState = 'ready'"
          @error="videoState = 'error'"
        />
        <div v-else class="preview-audio-card">
          <svg class="mx-auto mb-4 h-10 w-10 opacity-60" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
            <path stroke-linecap="round" stroke-linejoin="round" d="M9 19V6l12-3v13M9 19a3 3 0 11-6 0 3 3 0 016 0zm12-3a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <audio :src="target.url" controls autoplay class="w-[320px]" />
        </div>
        <div v-if="target.kind === 'video' && videoState === 'error'" class="preview-video-error">
          <span class="preview-ctl preview-ctl-text" role="alert">视频加载失败，请检查网络或稍后重试</span>
        </div>

      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.media-preview-mask {
  background: rgba(8, 8, 12, 0.82);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

/* 1:1 原始尺寸：解除居中约束，让遮罩层可滚动平移大图（顶部留出操作栏） */
.media-preview-mask.is-actual {
  align-items: flex-start;
  justify-content: center;
  overflow: auto;
  padding: 64px 24px 24px;
}

.preview-media {
  max-width: min(94vw, 1800px);
  max-height: 92vh;
  border-radius: 12px;
  box-shadow: var(--lnk-shadow-xl);
}

.preview-media.is-actual {
  max-width: none;
  max-height: none;
  margin: 0 auto;
  border-radius: 8px;
  box-shadow: none;
}

/* 元数据未到达前 <video> 无固有宽高 ⇒ 浏览器按默认 300×150 渲染成居中黑框；
   加载中/失败均用 16:9 容器比例兜底，loadedmetadata 后交还视频自身比例。 */
.preview-video {
  object-fit: contain;
}

.preview-video.is-loading {
  width: min(94vw, 1800px);
  max-height: 92vh;
  aspect-ratio: 16 / 9;
}

.preview-video-error {
  position: absolute;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
}

.preview-audio-card {
  padding: 32px 40px;
  border-radius: 20px;
  border: 1px solid rgb(var(--lnk-overlay-rgb) / 0.12);
  background: rgba(24, 24, 30, 0.9);
  color: rgba(255, 255, 255, 0.85);
  text-align: center;
}

.preview-ctl {
  display: inline-flex;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  border: 1px solid rgb(var(--lnk-overlay-rgb) / 0.16);
  border-radius: 12px;
  background: rgba(20, 20, 26, 0.72);
  color: rgba(255, 255, 255, 0.85);
  transition: background 0.15s ease, color 0.15s ease;
}

.preview-ctl:hover {
  background: rgba(45, 45, 55, 0.9);
  color: #fff;
}

.preview-ctl-text {
  width: auto;
  padding: 0 12px;
  font-size: 12px;
}

.preview-ctl-accent {
  color: #7cc4ff;
  font-weight: 500;
}

.preview-fade-enter-active,
.preview-fade-leave-active {
  transition: opacity 0.18s ease;
}

.preview-fade-enter-from,
.preview-fade-leave-to {
  opacity: 0;
}
</style>
