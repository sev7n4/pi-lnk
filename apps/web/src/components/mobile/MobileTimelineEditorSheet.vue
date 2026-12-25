<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { isVideoTimeline, type VideoTimeline } from '@lnkpi/shared'
import VideoTimelineCard from '@/components/canvas/VideoTimelineCard.vue'
import { requestTimelineRender } from '@/composables/useVideoTimelineEdit'
import { useCapabilities } from '@/composables/useCapabilities'

/**
 * 移动端时间线 1:1 编辑浮层（A+B+C 2026-12-24 拍板）。
 *
 * 画布 fitView 将全画布压到 ≈0.356× ⇒ 卡片在屏幕上仅 128×171px、图标 16px，
 * 无法编辑。本浮层让同一 VideoTimelineCard 脱离画布 transform 以 1:1 呈现，
 * DOM 与交互零分叉（compact 尺寸令牌 + expanded 容器态），由 MobileCanvasShell
 * 单一拥有打开/关闭与返回手势（移动端编排只有一个所有者）。
 */
const props = defineProps<{
  node: { id?: string; type?: string; data?: any }
}>()
const emit = defineEmits<{ close: [] }>()

const route = useRoute()
const sessionId = computed(() => route.params.sessionId as string | undefined)
const { videoTimelineRenderEnabled, videoTimelineRenderDisabledReason } = useCapabilities()

const timeline = computed<VideoTimeline | null>(() => {
  const raw = props.node?.data?.timeline
  return isVideoTimeline(raw) ? raw : null
})
const status = computed(() =>
  typeof props.node?.data?.status === 'string' ? props.node.data.status : undefined,
)
const finalVideoUrl = computed(() =>
  typeof props.node?.data?.url === 'string' ? props.node.data.url : undefined,
)
const aspectRatio = computed(() => {
  const r = (props.node?.data?.videoSettings as { aspectRatio?: unknown } | undefined)?.aspectRatio
  return typeof r === 'string' && /^\d+\s*:\s*\d+$/.test(r.trim()) ? r.trim() : undefined
})
const title = computed(() => {
  const label = props.node?.data?.label
  return typeof label === 'string' && label.trim() ? label : '编辑时间线'
})

async function onRequestRender() {
  if (!timeline.value || !sessionId.value || !props.node?.id) return
  if (!videoTimelineRenderEnabled.value) return
  if (status.value === 'queued' || status.value === 'rendering') return
  await requestTimelineRender(sessionId.value, props.node.id)
}
</script>

<template>
  <!-- P0 层序：必须 Teleport 到 body——画布壳层 `<main class="relative z-10">` 会创建
       堆叠上下文困住内部 z-index（对外等效 z-10），输给 Teleport 到 body 的
       MobileTopBar（z-index: var(--lnk-z-chrome)=40）⇒ 顶栏穿栏叠字并截获返回键。
       同 MobileNodeEditorSheet v2.1 / MobileSheet 惯例：fixed + Teleport body。 -->
  <Teleport to="body">
    <div class="vt-mobile-editor" data-vt-mobile-editor role="dialog" aria-modal="true" aria-label="时间线 1:1 编辑">
      <header class="vt-mobile-editor__bar" nodrag @pointerdown.stop>
        <button
          type="button"
          class="vt-mobile-editor__back"
          data-vt-mobile-editor-back
          title="返回画布"
          @click.stop="emit('close')"
        >
          <svg class="vt-mobile-editor__ic" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 5L8 12l7 7" />
          </svg>
        </button>
        <span class="vt-mobile-editor__title">{{ title }}</span>
      </header>
      <div class="vt-mobile-editor__body">
        <VideoTimelineCard
          v-if="timeline"
          :node-id="node.id ?? ''"
          :timeline="timeline"
          :status="status"
          :final-video-url="finalVideoUrl"
          :aspect-ratio="aspectRatio"
          :render-enabled="videoTimelineRenderEnabled"
          :render-disabled-reason="videoTimelineRenderDisabledReason"
          compact
          expanded
          @request-render="onRequestRender"
        />
        <div v-else class="vt-mobile-editor__empty">时间线数据不可用，请返回画布刷新节点。</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.vt-mobile-editor {
  position: fixed;
  inset: 0;
  /* Teleport 到 body 后直接参与 body 层排序：顶栏 40 < 本浮层 90 < 抽屉 95 */
  z-index: 90;
  display: flex;
  flex-direction: column;
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
}
.vt-mobile-editor__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  min-height: 56px;
  padding: 0 8px;
  border-bottom: 0.5px solid var(--lnk-border-subtle);
}
.vt-mobile-editor__back {
  width: var(--lnk-touch-target);
  height: var(--lnk-touch-target);
  min-width: var(--lnk-touch-target);
  min-height: var(--lnk-touch-target);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--lnk-text-primary);
  cursor: pointer;
}
.vt-mobile-editor__ic {
  width: 22px;
  height: 22px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vt-mobile-editor__title {
  font-size: var(--lnk-text-sm);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vt-mobile-editor__body {
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--lnk-space-2, 8px);
  overflow: hidden;
}
.vt-mobile-editor__empty {
  padding: 24px 16px;
  color: var(--lnk-text-muted);
  font-size: var(--lnk-text-sm);
  text-align: center;
}
</style>
