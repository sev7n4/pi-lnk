<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TimelineAxis } from './useTimelineAxis'

/**
 * 贯穿刻度/视频/音轨的播放头竖线（P2.2，剪映范式）。
 * 定位在内容坐标系（left = sec * pxPerSec），与轨道共享滚动容器 ⇒ 横滑不错位。
 * pointerdown/move/up 拖动，6px 内吸附可选边缘（片段边界/剪辑点）。
 */
const props = defineProps<{
  axis: TimelineAxis
  sec: number
  /** 吸附候选（秒）：由宿主传入片段起止点；不传则不吸附。 */
  snapEdges?: number[]
  /** 竖线覆盖的总高度（px），由宿主按轨道区高度传入。 */
  height?: number
  /** 不可见命中区宽度（px）：画布缩放态下可由宿主反向补偿，视觉 2px 细线不变。 */
  hitWidth?: number
}>()
const emit = defineEmits<{ seek: [sec: number] }>()

const dragging = ref(false)
const leftPx = computed(() => `${props.axis.secToPx(props.sec)}px`)

function commitClientX(clientX: number, target: HTMLElement) {
  const rect = target.getBoundingClientRect()
  // 播放头挂在内容层；target 是内容层容器时 rect.left 已含滚动偏移。
  const raw = props.axis.pxToSec(clientX - rect.left)
  const clamped = Math.min(props.axis.totalSec.value, Math.max(0, raw))
  emit('seek', props.snapEdges?.length ? props.axis.snapSec(clamped, props.snapEdges) : clamped)
}

/**
 * 指针捕获必须落在播放头自身：按 Pointer Events 规范，捕获后该 pointerId 的
 * 后续 pointermove/pointerup 会直接 retarget 到捕获元素。若捕获在父内容层，
 * 事件不会再经过子元素 .tl-playhead，onPointerMove 永不触发（表现为「拖不动」）。
 */
function onPointerDown(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  const layer = el.parentElement!
  dragging.value = true
  el.setPointerCapture?.(e.pointerId)
  commitClientX(e.clientX, layer)
}
function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return
  const layer = (e.currentTarget as HTMLElement).parentElement!
  commitClientX(e.clientX, layer)
}
function onPointerUp(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  dragging.value = false
  if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
}
</script>

<template>
  <div
    class="tl-playhead"
    data-tl-playhead
    :class="{ 'is-dragging': dragging }"
    :style="{
      left: leftPx,
      height: `${height ?? 100}%`,
      '--tl-playhead-hit-width': `${props.hitWidth ?? 14}px`,
    }"
    role="slider"
    :aria-valuenow="sec"
    aria-valuemin="0"
    :aria-valuemax="axis.totalSec.value"
    aria-label="播放头"
    tabindex="0"
    @pointerdown.stop="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <span class="tl-playhead-handle" aria-hidden="true" />
  </div>
</template>

<style scoped>
.tl-playhead {
  position: absolute;
  top: 0;
  width: 2px;
  z-index: 6;
  background: var(--lnk-accent-text);
  cursor: ew-resize;
  touch-action: none;
}
.tl-playhead.is-dragging { width: 3px; }
/* 只扩大触控/鼠标命中区，保持视觉 2px 细线与刻度/片段对齐 */
.tl-playhead::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(1px - var(--tl-playhead-hit-width, 14px) / 2);
  width: var(--tl-playhead-hit-width, 14px);
}
.tl-playhead-handle {
  position: absolute;
  top: -2px;
  left: calc(1px - var(--tl-playhead-hit-width, 14px) / 2);
  width: var(--tl-playhead-hit-width, 14px);
  height: 12px;
  background: var(--lnk-accent-text);
  clip-path: polygon(0 0, 100% 0, 50% 100%);
}
</style>
