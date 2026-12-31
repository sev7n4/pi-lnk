<script setup lang="ts">
/**
 * SSE 对话「本轮产物」里的**产物长条卡**（2026-12-29 截图复刻；所有产物统一此 UI）。
 *
 * 基础态（截图紫色虚线框，即下方无按钮那张）：圆角长条矩形框 + 左侧 48px 类型图标盒
 * （HTML / T / 音频波形或音乐音符（缩至 18px 靠左，右下角另置播放三角）/ 图片缩略图 /
 * 视频首帧缩略图 + ▶ / 未知类型通用图标）+ 产物标题与副标题；右中常驻定位按钮（落在卡片内，行为不变）。
 * 显现态（截图橙色虚线框，即上方带按钮那张）：PC hover / 移动端长按后，在定位
 * 按钮左侧出现「编辑（铅笔）」与「对话气泡＋号」（加入 Agent 对话引用）。
 *
 * 2026-12-31 用户裁决：原「圆形＋号 = 复制产物新建画布节点」改为
 * 「气泡＋号 = 把该产物加入 composer 引用（@image#1 等）」，与画布节点右上
 * 同一枚 CanvasRefTargetIcon，不再造新画布节点。
 *
 * 单击语义不变：任何端都走父级既有的阅读器打开路径（open）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { stripHtmlTags } from '@lnkpi/shared'
import { audioKindOfModelValue } from '@/constants/dockAudio'
import CanvasRefTargetIcon from '@/components/shared/CanvasRefTargetIcon.vue'
import { resolveMediaUrl } from '@/services/api-base'
import { claimAudioPlayback, releaseAudioPlayback } from '@/utils/audioPlayback'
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

/** 抓取产物（无画布节点本体）：服务端回执的秒数 → 同口径 m:ss；非法/缺省返回空串（不造数）。 */
function durationLabelOfSec(sec: unknown): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return ''
  const totalSec = Math.round(sec)
  const min = Math.floor(totalSec / 60)
  const rest = totalSec % 60
  return `${min}:${String(rest).padStart(2, '0')}`
}

/** 平台来源角标文案（只用服务端回执里的 platform 标识符，未知值原样透出）。 */
const PLATFORM_LABELS: Record<string, string> = {
  bilibili: 'B 站',
  douyin: '抖音',
  fanqie: '番茄',
  hongguo: '红果',
  direct: '直链',
  web: '网页',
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
  addToAgentRef: []
}>()

const LONG_PRESS_MS = 420

const hovered = ref(false)
const longPressed = ref(false)
const suppressClick = ref(false)
let pressTimer: number | null = null

const actionsVisible = computed(() => hovered.value || longPressed.value)
const isAudio = computed(() => props.item.nodeType === 'audio')
/**
 * 音频图标二分类：only `music` 出音符，音色（voice）/ 综合音频（design）/ 存量缺省一律原波形图标。
 * 判据只走结构化数据面：节点 `data.audioKind` 优先，缺省时按既有模型目录分类派生
 * （`audioKindOfModelValue` 与服务端 `assertAudioKindMatchesModel` 同源，目录外视作 voice）；
 * ⛔ 不按标题 / prompt 嗅探，避免造数。
 */
const isMusicAudio = computed(() => {
  if (!isAudio.value) return false
  const data = props.node?.data
  const explicit = typeof data?.audioKind === 'string' ? data.audioKind : ''
  if (explicit) return explicit === 'music'
  const model = typeof data?.audioModel === 'string' ? data.audioModel : ''
  return Boolean(model) && audioKindOfModelValue(model) === 'music'
})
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
  if (isAudio.value) return durationLabelOf(data) || durationLabelOfSec(props.item.durationSec) || '音频'
  if (isVideo.value) return durationLabelOf(data) || durationLabelOfSec(props.item.durationSec) || '视频'
  if (isImage.value) {
    const resolution = typeof data?.imageResolution === 'string' ? data.imageResolution.trim() : ''
    return resolution || '图片'
  }
  if (props.item.nodeType === 'text') {
    const raw = typeof data?.content === 'string' ? data.content : ''
    if (!raw) {
      // 抓取产物（无画布节点本体）：用服务端回执已统计的 charCount，不按内容嗅探、不造数。
      const chars = props.item.charCount
      if (typeof chars === 'number' && Number.isFinite(chars) && chars > 0) {
        return `共 ${Math.floor(chars)} 字`
      }
      return isHtml.value ? 'HTML 文本' : '纯文本'
    }
    const count = isHtml.value ? stripHtmlTags(raw).length : raw.length
    return `共 ${count} 字`
  }
  return '产物'
})

/** 来源角标：仅当条目带平台标识（抓取产物）时渲染；画布生成物无 platform ⇒ 空串（零变化）。 */
const platformLabel = computed(() => {
  const raw = typeof props.item.platform === 'string' ? props.item.platform.trim() : ''
  if (!raw) return ''
  return PLATFORM_LABELS[raw] ?? raw
})

/** 缩略图：优先 part.url / resolveNodeUrl，其次节点本体 url，再回退条目自带 url（抓取产物）。 */
const thumbSrc = computed(() => {
  if (!isImage.value && !isVideo.value) return ''
  const fromPart = typeof props.thumbUrl === 'string' ? props.thumbUrl.trim() : ''
  const fromNode = typeof props.node?.data?.url === 'string' ? props.node.data.url.trim() : ''
  const fromItem = typeof props.item.url === 'string' ? props.item.url.trim() : ''
  return fromPart || fromNode || fromItem
})
const posterSrc = computed(() => {
  const poster = props.node?.data?.poster
  return typeof poster === 'string' && poster.trim() ? poster.trim() : undefined
})
const thumbFailed = ref(false)
watch(thumbSrc, () => { thumbFailed.value = false })
const hasThumb = computed(() => Boolean(thumbSrc.value) && !thumbFailed.value)

/**
 * 音频播放：在原有 48px 类型图标盒右下角叠加圆形 ▶，复用上游既有的
 * audioPlayback 互斥协调器，零新造数、零第二份播放状态机。
 * 无真实 url 时不渲染播放按钮（宁可少给按钮，也不给点了没反应的按钮）。
 */
const audioSrc = computed(() => {
  if (!isAudio.value) return ''
  const fromPart = typeof props.thumbUrl === 'string' ? props.thumbUrl.trim() : ''
  const fromNode = typeof props.node?.data?.url === 'string' ? props.node.data.url.trim() : ''
  const fromItem = typeof props.item.url === 'string' ? props.item.url.trim() : ''
  return resolveMediaUrl(fromPart || fromNode || fromItem)
})
const audioEl = ref<HTMLAudioElement | null>(null)
const audioPlaying = ref(false)

function onAudioPlay() {
  audioPlaying.value = true
  claimAudioPlayback(audioEl.value)
}
function onAudioPause() {
  audioPlaying.value = false
  releaseAudioPlayback(audioEl.value)
}
function onAudioEnded() {
  audioPlaying.value = false
  releaseAudioPlayback(audioEl.value)
}
function toggleAudioPlay() {
  // 长按后紧随的合成 click 必须吞掉：长按是「显现编辑/＋号」，不是「播放」
  if (suppressClick.value) {
    suppressClick.value = false
    return
  }
  const el = audioEl.value
  if (!el || !audioSrc.value) return
  if (audioPlaying.value) {
    el.pause()
    return
  }
  audioPlaying.value = true
  try {
    const p = el.play() as Promise<void> | undefined
    if (p && typeof p.catch === 'function') {
      p.catch(() => { audioPlaying.value = false })
    }
  } catch {
    /* jsdom 无媒体实现：保留乐观态，真实浏览器由 @play/@pause 校正 */
  }
}
function stopAudio() {
  const el = audioEl.value
  if (el && (!el.paused || audioPlaying.value)) {
    try { el.pause() } catch { /* 元素已卸载 */ }
  }
  releaseAudioPlayback(el)
  audioPlaying.value = false
}
watch(() => [props.item.key, audioSrc.value], () => stopAudio())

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

onBeforeUnmount(() => {
  clearPressTimer()
  stopAudio()
})
</script>

<template>
  <div
    class="delivery-text-card"
    :class="{ 'is-actions-visible': actionsVisible }"
    :data-test="'delivery-tile-' + item.key"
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
      :class="{ 'is-media-thumb': hasThumb, 'is-audio-type': isAudio }"
    >
      <!-- 图片产物：图片缩略图（与既有 tile 同源 url，加载失败回退图标） -->
      <img
        v-if="isImage && hasThumb"
        class="delivery-text-card__thumb"
        :src="thumbSrc"
        alt=""
        aria-hidden="true"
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
        aria-hidden="true"
        muted
        preload="metadata"
        data-testid="delivery-tile-thumb"
        @loadedmetadata="onVideoMeta"
        @error="thumbFailed = true"
      />
      <!-- 音乐产物（audioKind=music）：音符图标；保持与原波形图标同尺寸图标盒 -->
      <svg
        v-else-if="isAudio && isMusicAudio"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        data-testid="delivery-tile-icon-music"
      ><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></svg>
      <!-- 音色 / 综合音频 / 缺省：原有波形图标（尺寸、折角完全不变） -->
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
      <!-- HTML 产物：加粗 </> 代码徽记（SF Symbols `code` 造型，零外框） -->
      <svg
        v-else-if="item.nodeType === 'text' && isHtml"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        data-testid="delivery-tile-icon-html"
      ><path d="m9 7-5 5 5 5M15 7l5 5-5 5M13.5 5.5l-3 13" /></svg>
      <!-- 纯文本 / markdown：纯粗 T 字形（零外框，一眼识别文本类型） -->
      <svg
        v-else-if="item.nodeType === 'text'"
        class="delivery-text-card__icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.6"
        stroke-linecap="round"
        aria-hidden="true"
        data-testid="delivery-tile-icon-text"
      ><path d="M5 6.5h14M12 6.5V18" /></svg>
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
        aria-hidden="true"
        data-testid="delivery-tile-icon-unknown"
      ><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M8 12h8M12 8v8" /></svg>
      <!-- 视频恒显 ▶：首帧缩略图与图片同貌时唯一稳定区分器 -->
      <span
        v-if="isVideo"
        class="delivery-text-card__play"
        data-testid="delivery-tile-play"
      ><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg></span>
      <!-- 音频播放三角：按钮铺满 48px 图标盒（真实 48px 触控区，≥ --lnk-touch-target 44），
           三角用 flex 错放右下角，与靠左的类型图标零重叠；点击就地播放/暂停。
           ⚠️ 触摸事件不阻止冒泡：长按图标盒仍须能显现「编辑/＋号」（由 suppressClick 吞掉长按后的合成 click）。 -->
      <button
        v-else-if="isAudio && audioSrc"
        type="button"
        class="delivery-text-card__play delivery-text-card__play--button delivery-text-card__play--bare"
        data-testid="delivery-tile-play"
        :data-test="'delivery-audio-play-' + item.key"
        :aria-label="(audioPlaying ? '暂停音频 ' : '播放音频 ') + item.title"
        :title="audioPlaying ? '暂停音频' : '播放音频'"
        @click.stop="toggleAudioPlay"
      >
        <svg
          v-if="audioPlaying"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          data-testid="delivery-tile-pause-icon"
        ><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>
        <svg v-else viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
      </button>
    </span>
    <span class="delivery-text-card__body">
      <span class="delivery-text-card__title" data-testid="delivery-tile-name">{{ item.title }}</span>
      <span class="delivery-text-card__meta">
        <span
          v-if="platformLabel"
          class="delivery-text-card__platform"
          data-testid="delivery-tile-platform"
        >{{ platformLabel }}</span>
        <span class="delivery-text-card__subtitle">{{ subtitle }}</span>
      </span>
    </span>
    <audio
      v-if="isAudio && audioSrc"
      ref="audioEl"
      class="delivery-text-card__audio"
      :src="audioSrc"
      preload="none"
      data-testid="delivery-tile-audio"
      @play="onAudioPlay"
      @pause="onAudioPause"
      @ended="onAudioEnded"
    />
    <span class="delivery-text-card__actions" @click.stop>
      <!-- 无画布节点（抓取产物未加入画布/节点已删）⇒ 没有治理写目标，隐藏编辑/引用/定位（fail-closed） -->
      <span v-if="item.nodeId" class="delivery-text-card__hover-actions">
        <button
          type="button"
          class="delivery-text-card__edit"
          :data-test="'delivery-edit-' + item.key"
          :aria-label="'编辑' + entityLabel + ' ' + item.title"
          :title="'编辑' + entityLabel"
          @click.stop="emit('edit')"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
        </button>
        <button
          type="button"
          class="delivery-text-card__plus"
          :data-test="'delivery-add-' + item.key"
          :aria-label="'将' + entityLabel + '加入 Agent 引用：' + item.title"
          title="加入 Agent 引用"
          @click.stop="emit('addToAgentRef')"
        >
          <CanvasRefTargetIcon :size="18" />
        </button>
      </span>
      <!-- 定位常驻右中、落在卡片内；data-test / aria-label 与既有定位角标同源 -->
      <button
        v-if="item.nodeId"
        type="button"
        class="delivery-text-card__locate"
        :data-test="'delivery-locate-' + item.key"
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
.delivery-text-card__audio {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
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
.delivery-text-card__play--button {
  padding: 0;
  border: 0;
  cursor: pointer;
  appearance: none;
}
.delivery-text-card__play--button:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 1px;
}
/* 音频播放按钮（--bare）：透明铺满 48px 图标盒 ⇒ 真实触控目标 48×48（≥ --lnk-touch-target 44），
   播放三角用 flex 错放右下角，与类型图标（靠左）零重叠。
   ⛔ 禁用 backdrop-filter：它会把**兄弟元素**（波形/音符图标）一起采样并模糊，
   半透明底再压一层 ⇒ 类型图标又糊又脏（真机实证）。 */
.delivery-text-card__play--bare {
  inset: 0;
  margin: 0;
  width: 100%;
  height: 100%;
  align-items: flex-end;
  justify-content: flex-end;
  border: 0;
  background: transparent;
  color: var(--lnk-hi-bg);
}
.delivery-text-card__play--bare svg {
  width: 11px;
  height: 11px;
  margin: 8px;
}
/* 音频类型图标让位：缩到 20px 并靠左，给右下角播放三角腾出独立位置（零遮挡） */
.delivery-text-card__icon-box.is-audio-type {
  justify-content: flex-start;
  padding-left: 5px;
}
.delivery-text-card__icon-box.is-audio-type .delivery-text-card__icon {
  width: 20px;
  height: 20px;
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
  min-width: 0;
  font-size: var(--lnk-text-xs);
  line-height: var(--lnk-lh-xs);
  color: var(--lnk-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.delivery-text-card__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.delivery-text-card__platform {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-secondary);
  font-size: var(--lnk-text-xs);
  line-height: var(--lnk-lh-xs);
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
