<script setup lang="ts">
/**
 * SSE 对话流角色卡产物卡 B′ · 分栏精简版（2026-12-31）。
 *
 * 定稿稿面：docs/superpowers/specs/assets/character-card-ux/v2/B2-sse-desktop.html
 *          / B2-sse-mobile.html / README.md §0.0
 *
 * 规格要点（与画布角色卡节点 CanvasNodeCharacterCard.vue 同一套尺寸语言）：
 * - PC：440 × 188 = 分栏区 144 + 底条 44；左图 288 × 144（2:1 原比例 contain 零裁切）；
 *   右栏 152（内边距 12 → 内容 128），只保留类型徽标 + vN + 角色名 + 音色胶囊；
 *   底条 🔒 锁定面 / 🕐 版本历史（纯图标 + tooltip）+ 唯一主 CTA「锁定到节点」。
 * - 移动端（或窄侧栏）：图上 100% × 183（2:1 整张）+ 紧凑信息条，卡 ≈285px。
 * - 波形 18 根（useNodeWaveform({ count: 18 })），与画布节点同口径，绝不溢出压住时长。
 * - 令牌全用 --lnk-*，零裸 hex / rgba；音源不可用时禁用播放，不造时长。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useNodeWaveform } from '@/composables/useNodeWaveform'
import { useLongPress } from '@/composables/useLongPress'
import { resolveMediaUrl } from '@/services/api-base'
import { claimAudioPlayback, releaseAudioPlayback } from '@/utils/audioPlayback'
import type { CharacterCardPartData } from '@/components/agent/turnTimeline'

const props = defineProps<{
  card: CharacterCardPartData
}>()

const emit = defineEmits<{
  /** 主 CTA：把该角色卡投影成画布角色卡节点，随后由用户拖线完成锁定 */
  lockToNode: [cardId: string]
  /** 编辑态两个独立子入口（PC hover / 移动端长按显现） */
  editTurnaround: [cardId: string]
  editVoice: [cardId: string]
}>()

const cardId = computed(() => props.card.cardId)
const status = computed(() => props.card.status ?? 'ready')
const isGenerating = computed(() => status.value === 'generating')
const isFailed = computed(() => status.value === 'failed')
const isArchived = computed(() => status.value === 'archived')
const hasContent = computed(() => !isGenerating.value && !isFailed.value)

/** 编辑态显现（常态零额外按钮，保住 B′ 唯一主 CTA 契约） */
const hovered = ref(false)
const longPressed = ref(false)
const editVisible = computed(() => hasContent.value && (hovered.value || longPressed.value))
const { bindings: longPressBindings } = useLongPress(() => {
  longPressed.value = true
})
const cardName = computed(() => props.card.name || '角色卡')
const versionNo = computed(() => props.card.versionNo)
const turnaroundSrc = computed(() =>
  props.card.turnaroundUrl ? resolveMediaUrl(props.card.turnaroundUrl) : '',
)
const voiceUrl = computed(() =>
  props.card.voiceRefUrl ? resolveMediaUrl(props.card.voiceRefUrl) : '',
)
const lockedCount = computed(() =>
  typeof props.card.lockedCount === 'number' ? props.card.lockedCount : 0,
)
const versionCount = computed(() =>
  typeof props.card.historyVersionCount === 'number'
    ? Math.max(props.card.historyVersionCount, versionNo.value ?? 1)
    : (versionNo.value ?? 1),
)

const { peaks } = useNodeWaveform({
  nodeId: () => cardId.value,
  url: () => (voiceUrl.value ? voiceUrl.value : undefined),
  count: 18,
})

const duration = ref('')
const playing = ref(false)
const audioEl = ref<HTMLAudioElement | null>(null)
const imgFailed = ref(false)
watch(turnaroundSrc, () => { imgFailed.value = false })

function onLoadedMetadata(e: Event) {
  const el = e.target as HTMLAudioElement
  if (!Number.isFinite(el.duration)) return
  const total = Math.max(0, Math.round(el.duration))
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  duration.value = `${mm}:${ss}`
}

async function togglePlay() {
  const el = audioEl.value
  if (!el || !voiceUrl.value) return
  if (playing.value) {
    el.pause()
    playing.value = false
    return
  }
  try {
    await el.play()
    playing.value = true
  } catch {
    playing.value = false
  }
}

function onAudioPlay() {
  playing.value = true
  claimAudioPlayback(audioEl.value)
}
function onAudioPause() {
  playing.value = false
  releaseAudioPlayback(audioEl.value)
}
function onAudioEnded() {
  playing.value = false
  releaseAudioPlayback(audioEl.value)
}
watch(voiceUrl, () => {
  const el = audioEl.value
  if (el) {
    try { el.pause() } catch { /* 元素已卸载 */ }
  }
  releaseAudioPlayback(el)
  playing.value = false
  duration.value = ''
})

onBeforeUnmount(() => {
  const el = audioEl.value
  if (el) {
    try { el.pause() } catch { /* 元素已卸载 */ }
  }
  releaseAudioPlayback(el)
})

const lockTitle = computed(() =>
  lockedCount.value > 0
    ? `已锁定 ${lockedCount.value} 个镜头`
    : '尚未锁定到节点 · 可用「锁定到节点」投影到画布后连线',
)
const historyTitle = computed(() =>
  versionCount.value > 1
    ? `版本历史 · 共 ${versionCount.value} 版，当前 v${versionNo.value ?? versionCount.value}`
    : `版本历史 · 当前 v${versionNo.value ?? 1}，尚无历史版本`,
)
</script>

<template>
  <div
    class="sse-cc-b2"
    :class="{
      'is-generating': isGenerating,
      'is-failed': isFailed,
      'is-archived': isArchived,
    }"
    :data-status="status"
    data-testid="sse-character-card-b2"
    :data-card-id="cardId"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    v-on="longPressBindings"
  >
    <!-- 分栏区：PC 144 高（左 288×144 + 右 152）；窄栏/移动端切上下结构 -->
    <div class="sse-cc-b2__split">
      <!-- 左：三视图整张 2:1 原比例 contain，零裁切零留白；画面区零浮层胶囊 -->
      <div class="sse-cc-b2__media" data-testid="sse-cc-media">
        <template v-if="hasContent">
          <img
            v-if="turnaroundSrc && !imgFailed"
            :src="turnaroundSrc"
            :alt="`${cardName} 三视图合成图`"
            loading="lazy"
            data-testid="sse-cc-turnaround"
            @error="imgFailed = true"
          >
          <div v-else class="sse-cc-b2__media-empty">暂无三视图</div>
        </template>
        <div v-else class="sse-cc-b2__media-placeholder" data-testid="sse-cc-state-placeholder">
          {{ isGenerating ? '生成中…' : '生成失败' }}
        </div>
      </div>

      <!-- 右：只保留类型徽标 / 当前版本 / 角色名 / 音色胶囊 -->
      <div class="sse-cc-b2__info">
        <div class="sse-cc-b2__row1">
          <span class="sse-cc-b2__kind">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <circle cx="8.5" cy="9" r="1.8" />
              <path d="M21 15.5l-4.5-4.5L6 21" />
            </svg>
            角色卡
          </span>
          <span class="sse-cc-b2__spacer" />
          <span v-if="isArchived" class="sse-cc-b2__state-tag" data-testid="sse-cc-archived-tag">已归档</span>
          <span v-else-if="versionNo !== null" class="sse-cc-b2__ver" data-testid="sse-cc-version">v{{ versionNo }}</span>
        </div>

        <div class="sse-cc-b2__name" data-testid="sse-cc-name" :title="cardName">{{ cardName }}</div>
        <p v-if="isFailed" class="sse-cc-b2__err" data-testid="sse-cc-error">{{ props.card.errorText || '角色卡生成失败' }}</p>

        <!-- 音色胶囊：播放键 + 18 根波形 + 真实时长（在信息栏内，不压图面） -->
        <div v-if="hasContent" class="sse-cc-b2__voice" data-testid="sse-cc-voice-capsule">
          <button
            type="button"
            class="sse-cc-b2__play"
            :disabled="!voiceUrl"
            :aria-label="playing ? '停止试听音色' : '试听音色'"
            :title="voiceUrl ? (playing ? '停止试听' : '试听音色') : '该音色无试听音频'"
            data-testid="sse-cc-voice-play"
            @click.stop="togglePlay"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="!playing" d="M8 5v14l11-7z" />
              <path v-else d="M7 6h4v12H7zM13 6h4v12h-4z" />
            </svg>
          </button>
          <span class="sse-cc-b2__wave" aria-hidden="true" data-testid="sse-cc-wave">
            <i v-for="(p, i) in peaks" :key="i" :style="{ height: `${Math.max(2, Math.round(p * 16))}px` }" />
          </span>
          <span class="sse-cc-b2__duration">{{ duration || '00:00' }}</span>
          <audio
            v-if="voiceUrl"
            ref="audioEl"
            :src="voiceUrl"
            preload="metadata"
            @play="onAudioPlay"
            @pause="onAudioPause"
            @ended="onAudioEnded"
            @loadedmetadata="onLoadedMetadata"
          />
        </div>
      </div>
    </div>

    <!-- 底条：🔒 锁定面 / 🕐 版本历史（纯图标 + tooltip）+ 唯一主 CTA -->
    <div class="sse-cc-b2__foot">
      <span
        v-if="hasContent"
        class="sse-cc-b2__ibtn"
        :class="{ 'is-on': lockedCount > 0 }"
        :title="lockTitle"
        :aria-label="lockTitle"
        data-testid="sse-cc-lock-icon"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <rect x="4" y="10" width="16" height="11" rx="2" />
          <path d="M8 10V7a4 4 0 118 0v3" />
        </svg>
        <span v-if="lockedCount > 0" class="sse-cc-b2__cnt">{{ lockedCount > 9 ? '9+' : lockedCount }}</span>
      </span>
      <span
        v-if="hasContent"
        class="sse-cc-b2__ibtn"
        :title="historyTitle"
        :aria-label="historyTitle"
        data-testid="sse-cc-history-icon"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3.5 2" />
        </svg>
      </span>
      <span class="sse-cc-b2__spacer" />
      <template v-if="editVisible">
        <button
          type="button"
          class="sse-cc-b2__edit"
          data-testid="sse-cc-edit-turnaround"
          @click.stop="longPressed = false; emit('editTurnaround', cardId)"
        >编辑三视图</button>
        <button
          type="button"
          class="sse-cc-b2__edit"
          data-testid="sse-cc-edit-voice"
          @click.stop="longPressed = false; emit('editVoice', cardId)"
        >更换音色</button>
      </template>
      <button
        type="button"
        class="sse-cc-b2__cta"
        :disabled="status !== 'ready'"
        :title="status === 'ready' ? '在画布上创建角色卡节点，拖线到目标节点即可锁定' : '当前状态不可锁定到节点'"
        data-testid="sse-cc-lock-to-node"
        @click.stop="emit('lockToNode', cardId)"
      >锁定到节点</button>
    </div>
  </div>
</template>

<style scoped>
/* 令牌一律 --lnk-*，零裸 hex / rgba，深浅主题同源 */
.sse-cc-b2 {
  container-type: inline-size;
  width: 440px;
  max-width: 100%;
  overflow: hidden;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-lg);
  background: var(--lnk-surface-raised);
  color: var(--lnk-text-primary);
}
.sse-cc-b2__split {
  display: flex;
  flex-wrap: nowrap;
  height: 144px;
}
.sse-cc-b2__media {
  width: 288px;
  flex: 0 0 288px;
  height: 144px;
  background: var(--lnk-surface-sunken);
  border-right: 1px solid var(--lnk-border-subtle);
  overflow: hidden;
}
.sse-cc-b2__media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.sse-cc-b2__media-empty {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  font-size: var(--lnk-text-2xs);
  color: var(--lnk-text-muted);
}
.sse-cc-b2__info {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 152px;
  flex: 0 0 152px;
  height: 144px;
  padding: 12px;
  overflow: hidden;
}
.sse-cc-b2__row1 {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sse-cc-b2__spacer {
  flex: 1;
}
.sse-cc-b2__kind {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border: 1px solid var(--lnk-accent-border);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
  font-size: var(--lnk-text-2xs);
  line-height: 1.2;
  white-space: nowrap;
}
.sse-cc-b2__kind svg {
  width: 11px;
  height: 11px;
}
.sse-cc-b2__ver {
  padding: 1px 6px;
  border: 1px solid var(--lnk-success-border);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-success-bg);
  color: var(--lnk-success);
  font-family: var(--lnk-font-mono);
  font-size: var(--lnk-text-2xs);
  line-height: 1.4;
}
.sse-cc-b2__name {
  font-size: 17px;
  line-height: 1.15;
  font-weight: var(--lnk-weight-semibold);
  color: var(--lnk-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sse-cc-b2__voice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  max-width: 100%;
  height: 34px;
  padding: 0 9px 0 4px;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-surface-base);
  box-shadow: none;
}
.sse-cc-b2__play {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  padding: 0;
  border: none;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
  cursor: pointer;
}
.sse-cc-b2__play:disabled {
  opacity: 0.45;
  cursor: default;
}
.sse-cc-b2__play svg {
  width: 12px;
  height: 12px;
  fill: currentColor;
}
.sse-cc-b2__wave {
  display: flex;
  align-items: center;
  gap: 1.5px;
  width: 44px;
  height: 18px;
  min-width: 0;
  overflow: hidden;
}
.sse-cc-b2__wave i {
  display: block;
  flex: 1 1 0;
  min-width: 1px;
  border-radius: 1px;
  background: var(--lnk-text-muted);
}
.sse-cc-b2__duration {
  flex: 0 0 auto;
  white-space: nowrap;
  font-family: var(--lnk-font-mono);
  font-size: var(--lnk-text-2xs);
  color: var(--lnk-text-muted);
}
.sse-cc-b2__voice audio {
  display: none;
}
.sse-cc-b2__foot {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 44px;
  padding: 0 12px;
  border-top: 1px solid var(--lnk-border-subtle);
  background: var(--lnk-surface-base);
}
.sse-cc-b2__ibtn {
  position: relative;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border: 1px solid transparent;
  border-radius: var(--lnk-radius-sm);
  background: transparent;
  color: var(--lnk-text-secondary);
}
.sse-cc-b2__ibtn.is-on {
  border-color: var(--lnk-border-default);
  background: var(--lnk-surface-raised);
  color: var(--lnk-text-primary);
}
.sse-cc-b2__ibtn svg {
  width: 15px;
  height: 15px;
}
.sse-cc-b2__cnt {
  position: absolute;
  top: -3px;
  right: -4px;
  min-width: 13px;
  height: 13px;
  padding: 0 3px;
  border: 1px solid var(--lnk-surface-base);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
  font-family: var(--lnk-font-mono);
  font-size: 9px;
  line-height: 11px;
  text-align: center;
}
.sse-cc-b2__cta {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--lnk-accent);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-accent);
  color: var(--lnk-text-on-accent);
  font-size: var(--lnk-text-2xs);
  cursor: pointer;
}

/* SSE 状态变体：生成中 / 失败 / 已归档 —— 一律 --lnk-* 令牌，零裸色值 */
.sse-cc-b2__media-placeholder {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  font-size: var(--lnk-text-xs);
  color: var(--lnk-text-muted);
}
.sse-cc-b2.is-generating .sse-cc-b2__media-placeholder {
  animation: sse-cc-b2-pulse 1.4s ease-in-out infinite;
}
.sse-cc-b2.is-failed .sse-cc-b2__media-placeholder {
  color: var(--lnk-error);
}
.sse-cc-b2__err {
  margin: 0;
  font-size: var(--lnk-text-2xs);
  line-height: 1.4;
  color: var(--lnk-error);
  word-break: break-word;
}
.sse-cc-b2__state-tag {
  padding: 1px 6px;
  border-radius: var(--lnk-radius-full);
  border: 1px solid var(--lnk-warning-border);
  background: var(--lnk-warning-bg);
  color: var(--lnk-warning);
  font-size: var(--lnk-text-2xs);
}
.sse-cc-b2.is-archived {
  opacity: 0.72;
}
.sse-cc-b2__cta:disabled {
  opacity: 0.45;
  cursor: default;
}
.sse-cc-b2__edit {
  padding: 0 8px;
  height: 26px;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-secondary);
  font-size: var(--lnk-text-2xs);
  cursor: pointer;
}
@keyframes sse-cc-b2-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

/* 窄侧栏 / 移动端：全宽 2:1 三视图 + 紧凑信息条（366 宽下分栏会把三视图压到 95px 高） */
@container (max-width: 420px) {
  .sse-cc-b2__split {
    flex-direction: column;
    height: auto;
  }
  .sse-cc-b2__media {
    width: 100%;
    flex: 0 0 auto;
    height: auto;
    aspect-ratio: 2 / 1;
    border-right: 0;
    border-bottom: 1px solid var(--lnk-border-subtle);
  }
  .sse-cc-b2__info {
    width: 100%;
    flex: 0 0 auto;
    height: auto;
    gap: 8px;
    padding: 10px 12px 12px;
  }
  .sse-cc-b2__foot {
    padding: 0 12px;
  }
  .sse-cc-b2__ibtn {
    width: 32px;
    height: 32px;
    flex-basis: 32px;
  }
  .sse-cc-b2__cta {
    height: 34px;
    padding: 0 14px;
    font-size: var(--lnk-text-xs);
  }
}
</style>
