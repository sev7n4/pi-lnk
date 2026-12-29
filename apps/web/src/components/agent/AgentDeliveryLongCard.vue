<script setup lang="ts">
/**
 * SSE 对话「本轮产物」里的**产物长条卡**（2026-12-29 截图复刻；所有产物统一此 UI）。
 *
 * 基础态（截图紫色虚线框，即下方无按钮那张）：圆角长条矩形框 + 左侧类型图标盒
 * （HTML / T / 音频波形 / 图片缩略图 / 视频首帧缩略图 + ▶ / 未知类型通用图标）
 * + 产物标题与副标题；右中常驻定位按钮（落在卡片内，行为不变）。
 * 显现态（截图橙色虚线框，即上方带按钮那张）：PC hover / 移动端长按后，在定位
 * 按钮左侧出现「编辑（铅笔）」与「圆形＋号」。
 *
 * 单击语义不变：任何端都走父级既有的阅读器打开路径（open）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { stripHtmlTags } from '@lnkpi/shared'
import type { DeliveryItem } from '@/components/agent/deliverySummary'

/** 与既有 deliveryDurationLabel 同口径：节点实况 durationMs → m:ss，缺省返回空串。 */
function durationLabelOf(data?: Record<string, unknown> | null): string {
  const ms = data?.durationMs
  if (typeof ms !== 'number' || ms <= 0) return ''
  const totalSec = Math.round(ms / 1000)
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  return `${min}:${String(sec).padStart(2, '0')}`
}

const props = defineProps<{
  item: DeliveryItem
  /** 画布节点本体（与画布同源，提供正文与 format） */
  node?: { id: string; type: string; data?: Record<string, unknown> | null } | null
  /** 产物缩略图地址：与既有 tile 同源，优先 part.url、resolveNodeUrl 兜底 */
  thumbUrl?: string
}>()

const emit = defineEmits<{
  open: []
  locate: []
  edit: []
  addToCanvas: []
}>()

const LONG_PRESS_MS = 420

const hovered = ref(false)
const longPressed = ref(false)
const suppressClick = ref(false)
let pressTimer: number | null = null

const actionsVisible = computed(() => hovered.value || longPressed.value)
const isAudio = computed(() => props.item.nodeType === 'audio')
const isImage = computed(() => props.item.nodeType === 'image')
const isVideo = computed(() => props.item.nodeType === 'video')
const isHtml = computed(() => props.item.format === 'html')
/** 动作文案实体名（按钮 aria/title 用）。 */
const entityLabel = computed(() => {
  if (isAudio.value) return '音频'
  if (isImage.value) return '图片'
  if (isVideo.value) return '视频'
  if (props.item.nodeType === 'text') return '文本'
  return '产物'
})
/** 可及性/气泡类型名（未知类型一律「产物」，不暴露内部 nodeType）。 */
const typeLabel = computed(() => {
  if (props.item.nodeType !== 'text') return entityLabel.value
  return isHtml.value ? 'HTML 文本' : '文本'
})

/** 副标题：媒体取节点实况元数据（时长 / 分辨率），文本取可见字数；未知类型不造数。 */
const subtitle = computed(() => {
  const data = props.node?.data
  if (isAudio.value) return durationLabelOf(data) || '音频'
  if (isVideo.value) return durationLabelOf(data) || '视频'
  if (isImage.value) {
    const resolution = typeof data?.imageResolution === 'string' ? data.imageResolution.trim() : ''
    return resolution || '图片'
  }
  if (props.item.nodeType === 'text') {
    const raw = typeof data?.content === 'string' ? data.content : ''
    if (!raw) return isHtml.value ? 'HTML 文本' : '纯文本'
    const count = isHtml.value ? stripHtmlTags(raw).length : raw.length
    return `共 ${count} 字`
  }
  return '产物'
})

/** 缩略图：优先 part.url / resolveNodeUrl，其次节点本体 url；图片加载失败回退类型图标。 */
const thumbSrc = computed(() => {
  if (!isImage.value && !isVideo.value) return ''
  const fromPart = typeof props.thumbUrl === 'string' ? props.thumbUrl.trim() : ''
  const fromNode = typeof props.node?.data?.url === 'string' ? props.node.data.url.trim() : ''
  return fromPart || fromNode
})
const posterSrc = computed(() => {
  const poster = props.node?.data?.poster
  return typeof poster === 'string' && poster.trim() ? poster.trim() : undefined
})
const thumbFailed = ref(false)
watch(thumbSrc, () => { thumbFailed.value = false })
const hasThumb = computed(() => Boolean(thumbSrc.value) && !thumbFailed.value)

/** 与 NodeTileView 同口径：无海报时主动取首帧（preload=metadata 已解码首帧），避免纯黑框。 */
const videoThumbRef = ref<HTMLVideoElement | null>(null)
function onVideoMeta() {
  if (!videoThumbRef.value) return
  try {
    videoThumbRef.value.currentTime = 0.1
  } catch {
    /* 个别浏览器 metadata 阶段不允许 seek，忽略即可 */
  }
}

function clearPressTimer() {
  if (pressTimer !== null) {
    window.clearTimeout(pressTimer)
    pressTimer = null
  }
}

function onPointerEnter(e: PointerEvent) {
  if (e.pointerType === 'mouse') hovered.value = true
}

function onPointerLeave() {
  hovered.value = false
  longPressed.value = false
  clearPressTimer()
}

function onTouchStart() {
  clearPressTimer()
  suppressClick.value = false
  pressTimer = window.setTimeout(() => {
    longPressed.value = true
    // 长按后紧随的合成 click 必须吞掉，否则直接把阅读器弹出来（移动端长按铁律）
    suppressClick.value = true
    pressTimer = null
  }, LONG_PRESS_MS)
}

function onTouchEnd() {
  clearPressTimer()
}

function onTouchCancel() {
  clearPressTimer()
  longPressed.value = false
}

function onCardClick() {
  if (suppressClick.value) {
    suppressClick.value = false
    longPressed.value = false
    return
  }
  emit('open')
}

function onCardKeydown(e: KeyboardEvent) {
  if (e.target !== e.currentTarget) return
  onCardClick()
}

onBeforeUnmount(clearPressTimer)
</script>

<template>
  <div
    class="delivery-text-card"
    :class="{ 'is-actions-visible': actionsVisible }"
    :data-test="'delivery-tile-' + item.nodeId"
    :aria-label="typeLabel + ' ' + item.title"
    :title="typeLabel + ' · ' + item.title"
    role="button"
    tabindex="0"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
    @touchcancel="onTouchCancel"
    @click.stop="onCardClick"
    @keydown.enter.prevent="onCardKeydown"
    @keydown.space.prevent="onCardKeydown"
  >
    <span
      class="delivery-text-card__icon-box"
      :class="{ 'is-media-thumb': hasThumb }"
      aria-hidden="true"
    >
      <!-- 图片产物：图片缩略图（与既有 tile 同源 url，加载失败回退图标） -->
      <img
        v-if="isImage && hasThumb"
        class="delivery-text-card__thumb"
        :src="thumbSrc"
        :alt="item.title"
        loading="lazy"
        data-testid="delivery-tile-thumb"
        @error="thumbFailed = true"
      />
      <!-- 视频产物：首帧缩略图（poster 优先，否则 metadata 阶段 seek 0.1s） -->
      <video
        v-else-if="isVideo && hasThumb"
        ref="videoThumbRef"
        class="delivery-text-card__thumb"
        :src="thumbSrc"
        :poster="posterSrc"
        muted
        preload="metadata"
        data-testid="delivery-tile-thumb"
        @loadedmetadata="onVideoMeta"
        @error="thumbFailed = true"
      />
      <!-- 音频产物：与既有媒体磁贴同源的波形图标 -->
      <svg
        v-else-if="isAudio"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
        data-testid="delivery-tile-icon-audio"
      ><path d="M4 12v0M8 8v8M12 5v14M16 9v6M20 11v2" /></svg>
      <!-- 图片无缩略图时的图标回退 -->
      <svg
        v-else-if="isImage"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
        data-testid="delivery-tile-icon-image"
      ><rect x="2.5" y="3" width="19" height="18" rx="3" /><circle cx="8" cy="9" r="2" /><path d="M21.5 15.5l-5-5L4 21" /></svg>
      <!-- 视频无首帧时的摄像机图标回退 -->
      <svg
        v-else-if="isVideo"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
        data-testid="delivery-tile-icon-video"
      ><polygon points="23 7 16 12 23 17 23 7" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" /></svg>
      <!-- HTML 产物：代码图标（与既有 delivery-tile-icon-html 同源） -->
      <svg
        v-else-if="item.nodeType === 'text' && isHtml"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        data-testid="delivery-tile-icon-html"
      ><path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14" /></svg>
      <!-- 纯文本 / markdown：文档 + T 字形 -->
      <svg
        v-else-if="item.nodeType === 'text'"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      ><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /><path d="M8.5 12h7M12 12v6" /></svg>
      <!-- 未知类型：通用产物图标（与已知类型同一张长条卡，零 96px 兜底样式） -->
      <svg
        v-else
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        data-testid="delivery-tile-icon-unknown"
      ><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M8 12h8M12 8v8" /></svg>
      <!-- 视频恒显 ▶：首帧缩略图与图片同貌时唯一稳定区分器 -->
      <span
        v-if="isVideo"
        class="delivery-text-card__play"
        data-testid="delivery-tile-play"
      ><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg></span>
    </span>
    <span class="delivery-text-card__body">
      <span class="delivery-text-card__title" data-testid="delivery-tile-name">{{ item.title }}</span>
      <span class="delivery-text-card__subtitle">{{ subtitle }}</span>
    </span>
    <span class="delivery-text-card__actions" @click.stop>
      <span class="delivery-text-card__hover-actions">
        <button
          type="button"
          class="delivery-text-card__edit"
          :data-test="'delivery-edit-' + item.nodeId"
          :aria-label="'编辑' + entityLabel + ' ' + item.title"
          :title="'编辑' + entityLabel"
          @click.stop="emit('edit')"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
        </button>
        <button
          type="button"
          class="delivery-text-card__plus"
          :data-test="'delivery-add-' + item.nodeId"
          :aria-label="'添加' + entityLabel + '节点到画布：' + item.title"
          :title="'添加' + entityLabel + '节点到当前画布'"
          @click.stop="emit('addToCanvas')"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
      </span>
      <!-- 定位常驻右中、落在卡片内；data-test / aria-label 与既有定位角标同源 -->
      <button
        type="button"
        class="delivery-text-card__locate"
        :data-test="'delivery-locate-' + item.nodeId"
        :aria-label="'在画布中定位 ' + item.title"
        :title="'在画布中定位 ' + item.title"
        @click.stop="emit('locate')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>
      </button>
    </span>
  </div>
</template>

<style scoped>
/* 令牌一律 --lnk-*，零裸 hex / rgba，深浅主题同源 */
.delivery-text-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 68px;
  padding: 8px 10px;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-xl);
  background: var(--lnk-surface-raised);
  color: var(--lnk-text-primary);
  cursor: pointer;
  outline: none;
  transition: border-color var(--lnk-duration-fast) var(--lnk-ease-decelerate);
}
.delivery-text-card:hover,
.delivery-text-card:focus-visible,
.delivery-text-card.is-actions-visible {
  border-color: var(--lnk-border-strong);
}
.delivery-text-card__icon-box {
  position: relative;
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  overflow: hidden;
  border: 1px solid var(--lnk-border-strong);
  border-radius: var(--lnk-radius-lg);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-secondary);
}
/* 截图右上角折角（文档感）：只用于文档/音频图标盒，缩略图盒不折角 */
.delivery-text-card__icon-box:not(.is-media-thumb)::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  border-top: 10px solid var(--lnk-border-strong);
  border-left: 10px solid transparent;
}
.delivery-text-card__icon {
  width: 22px;
  height: 22px;
}
.delivery-text-card__thumb {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.delivery-text-card__play {
  position: absolute;
  inset: 0;
  margin: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-hi-bg);
  color: var(--lnk-hi-text);
}
.delivery-text-card__play svg {
  width: 11px;
  height: 11px;
}
.delivery-text-card__body {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
  padding-right: 4px;
}
.delivery-text-card__title {
  overflow: hidden;
  font-size: var(--lnk-text-base);
  font-weight: var(--lnk-weight-semibold);
  line-height: var(--lnk-lh-base);
  color: var(--lnk-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.delivery-text-card__subtitle {
  overflow: hidden;
  font-size: var(--lnk-text-xs);
  line-height: var(--lnk-lh-xs);
  color: var(--lnk-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.delivery-text-card__actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  align-self: center;
}
.delivery-text-card__hover-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity var(--lnk-duration-fast) var(--lnk-ease-decelerate);
}
.delivery-text-card.is-actions-visible .delivery-text-card__hover-actions,
.delivery-text-card:focus-within .delivery-text-card__hover-actions {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}
.delivery-text-card__edit,
.delivery-text-card__plus,
.delivery-text-card__locate {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  padding: 0;
  border-radius: var(--lnk-radius-full);
  cursor: pointer;
}
.delivery-text-card__edit {
  width: 32px;
  height: 32px;
  border: 1px solid var(--lnk-border-strong);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-primary);
}
.delivery-text-card__plus {
  width: 32px;
  height: 32px;
  border: 1px solid transparent;
  background: var(--lnk-accent);
  color: var(--lnk-text-on-accent);
}
.delivery-text-card__edit svg,
.delivery-text-card__plus svg {
  width: 16px;
  height: 16px;
}
.delivery-text-card__locate {
  width: 28px;
  height: 28px;
  border: 1px solid var(--lnk-border-default);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-muted);
}
.delivery-text-card__locate:hover {
  color: var(--lnk-accent-text);
  border-color: var(--lnk-border-strong);
}
.delivery-text-card__locate svg {
  width: 14px;
  height: 14px;
}
@media (prefers-reduced-motion: reduce) {
  .delivery-text-card,
  .delivery-text-card__hover-actions {
    transition: none;
  }
}
</style>
