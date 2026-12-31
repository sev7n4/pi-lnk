<script setup lang="ts">
/**
 * 字体大小设置面板（2026-12-31 用户字号偏好）。
 *
 * 复刻移动端「偏好设置 → 字体大小」二级页设计：
 *   顶栏（返回 / 标题 / 确认）→ 预览卡（用户气泡 + 示例正文）→ 控制卡（跟随系统开关 + 五档滑槽）。
 * - 移动端：由 ProfilePane 以全屏页承载；PC：由 SettingsPage 以弹层承载；
 * - 草稿态：滑槽/开关只改本地 draft，**点「确认」才写偏好 + 全局生效**；返回 = 放弃；
 * - 预览即时：预览卡用 `--preview-factor = 草稿倍率 / 已生效倍率` 乘现有令牌字号，
 *   无需先落盘即可看到真实相对大小（已生效的全局倍率可能不是 1）；
 * - 主题：所有颜色均消费 --lnk-* L2 语义令牌（深/浅成对），无字面量 hex / rgba。
 */
import { computed, ref } from 'vue'
import { usePreferences } from '@/composables/usePreferences'
import {
  FONT_SIZE_LEVELS,
  clampFontLevel,
  clampFontScale,
  levelScale,
  levelLabelForScale,
  nearestLevelIndex,
  readSystemFontScale,
  resolveFontScale,
  applyFontScale,
} from '@/utils/fontScale'

const emit = defineEmits<{
  /** 返回 / 取消：不写偏好（草稿丢弃） */
  close: []
  /** 确认：已写入偏好并应用全局字号 */
  confirmed: []
}>()

const prefs = usePreferences()

const draftLevel = ref(clampFontLevel(prefs.value.fontSizeLevel))
const draftFollow = ref(prefs.value.fontSizeFollowSystem === true)
const systemScale = ref(readSystemFontScale())

const previewScale = computed(() =>
  draftFollow.value ? clampFontScale(systemScale.value) : levelScale(draftLevel.value),
)
const committedScale = computed(() =>
  resolveFontScale(
    prefs.value.fontSizeLevel,
    prefs.value.fontSizeFollowSystem === true,
    readSystemFontScale(),
  ),
)
const previewFactor = computed(() => previewScale.value / committedScale.value)

/** 滑槽位置：跟随系统时落在最接近系统倍率的档位上（与标签同源）。 */
const displayLevel = computed(() =>
  draftFollow.value ? nearestLevelIndex(clampFontScale(systemScale.value)) : draftLevel.value,
)
const currentLabel = computed(() =>
  draftFollow.value
    ? levelLabelForScale(systemScale.value)
    : FONT_SIZE_LEVELS[draftLevel.value]!.label,
)
const levelPct = computed(() => (displayLevel.value / (FONT_SIZE_LEVELS.length - 1)) * 100)

function onToggleFollow() {
  draftFollow.value = !draftFollow.value
  if (draftFollow.value) {
    systemScale.value = readSystemFontScale()
    draftLevel.value = nearestLevelIndex(clampFontScale(systemScale.value))
  }
}

function onSlide(e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  draftLevel.value = clampFontLevel(v)
}

function onConfirm() {
  if (draftFollow.value) systemScale.value = readSystemFontScale()
  prefs.value.fontSizeLevel = clampFontLevel(draftLevel.value)
  prefs.value.fontSizeFollowSystem = draftFollow.value
  applyFontScale(resolveFontScale(draftLevel.value, draftFollow.value, systemScale.value))
  emit('confirmed')
}
</script>

<template>
  <section class="fs-panel" data-testid="font-size-panel">
    <header class="fs-header">
      <button
        type="button"
        class="fs-back"
        data-testid="font-size-back"
        aria-label="返回"
        @click="emit('close')"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <h2 class="fs-title">字体大小</h2>
      <button
        type="button"
        class="fs-confirm"
        data-testid="font-size-confirm"
        @click="onConfirm"
      >确认</button>
    </header>

    <div class="fs-body" :style="{ '--preview-factor': previewFactor }">
      <div class="fs-card fs-preview-card" data-testid="font-size-preview">
        <div class="fs-preview-bubble">帮我预览一下字号大小</div>
        <p class="fs-preview-text">
          你可以通过拖动下面的滑块来设置字号大小。设置后会改变全局的字号大小，如果在使用过程中遇到问题，可以向我们反馈。
        </p>
      </div>

      <div class="fs-card fs-controls-card">
        <div class="fs-follow-row">
          <div class="fs-follow-copy">
            <span class="fs-follow-label">跟随系统</span>
            <span class="fs-follow-sub">开启后字体大小将跟随系统设置</span>
          </div>
          <button
            type="button"
            class="fs-switch"
            role="switch"
            :aria-checked="draftFollow"
            aria-label="跟随系统"
            data-testid="font-size-follow-switch"
            @click="onToggleFollow"
          >
            <span class="fs-switch-knob" />
          </button>
        </div>

        <div class="fs-slider-block">
          <div class="fs-slider-row">
            <span class="fs-a fs-a--min" aria-hidden="true">A</span>
            <div class="fs-slider-main">
              <div class="fs-track-wrap">
                <div class="fs-ticks" aria-hidden="true">
                  <span
                    v-for="(lv, i) in FONT_SIZE_LEVELS"
                    :key="lv.label"
                    class="fs-tick"
                    :style="{ left: `${(i / (FONT_SIZE_LEVELS.length - 1)) * 100}%` }"
                  />
                </div>
                <input
                  class="fs-range"
                  type="range"
                  min="0"
                  :max="FONT_SIZE_LEVELS.length - 1"
                  step="1"
                  :value="displayLevel"
                  :disabled="draftFollow"
                  aria-label="字体大小"
                  :aria-valuetext="currentLabel"
                  data-testid="font-size-range"
                  @input="onSlide"
                />
              </div>
              <div class="fs-labels" aria-hidden="true">
                <span
                  class="fs-level-label"
                  data-testid="font-size-current-label"
                  :style="{ left: `${levelPct}%` }"
                >{{ currentLabel }}</span>
              </div>
            </div>
            <span class="fs-a fs-a--max" aria-hidden="true">A</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.fs-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  padding: 8px 16px 24px;
  background: var(--lnk-surface-canvas);
  color: var(--lnk-text-primary);
}

.fs-header {
  position: sticky;
  top: 0;
  z-index: 2;
  display: grid;
  grid-template-columns: 44px 1fr 76px;
  align-items: center;
  gap: 8px;
  padding: 8px 0 10px;
  background: var(--lnk-surface-canvas);
}

.fs-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: 50%;
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.fs-back:hover {
  background: var(--lnk-surface-raised);
}
.fs-back:focus-visible,
.fs-confirm:focus-visible,
.fs-switch:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 2px;
}
.fs-back svg {
  width: 20px;
  height: 20px;
  display: block;
}

.fs-title {
  margin: 0;
  font-size: var(--lnk-text-md);
  line-height: var(--lnk-lh-md);
  font-weight: var(--lnk-weight-semibold);
  text-align: center;
  color: var(--lnk-text-primary);
}

.fs-confirm {
  justify-self: end;
  height: 36px;
  padding: 0 16px;
  border: none;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-accent);
  color: var(--lnk-text-on-accent);
  font-size: var(--lnk-text-sm);
  font-weight: var(--lnk-weight-semibold);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.fs-confirm:hover {
  background: var(--lnk-accent-hover);
}
.fs-confirm:active {
  background: var(--lnk-accent-active);
}

.fs-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.fs-card {
  box-sizing: border-box;
  padding: 16px;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: 20px;
  background: var(--lnk-surface-base);
}

/* —— 预览卡：用户气泡右对齐 + 示例正文（字号按草稿倍率即时缩放） —— */
.fs-preview-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 200px;
}
.fs-preview-bubble {
  align-self: flex-end;
  max-width: 86%;
  padding: 8px 12px;
  border-radius: 14px;
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-primary);
  font-size: calc(var(--lnk-text-base) * var(--preview-factor, 1));
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.fs-preview-text {
  margin: 0;
  color: var(--lnk-text-primary);
  font-size: calc(var(--lnk-text-md) * var(--preview-factor, 1));
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* —— 控制卡：跟随系统开关 + 五档滑槽 —— */
.fs-follow-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--lnk-border-subtle);
}
.fs-follow-copy {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.fs-follow-label {
  font-size: var(--lnk-text-base);
  line-height: var(--lnk-lh-base);
  font-weight: var(--lnk-weight-medium);
  color: var(--lnk-text-primary);
}
.fs-follow-sub {
  font-size: var(--lnk-text-xs);
  line-height: var(--lnk-lh-xs);
  color: var(--lnk-text-muted);
}

/* 开关：与移动端「触感反馈」开关同规格（44×26 轨道 / 20px 旋钮 / translateX(18px)），
   仅消费 L2 令牌（ON = --lnk-accent）。 */
.fs-switch {
  position: relative;
  flex: none;
  width: 44px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--lnk-border-subtle);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.fs-switch[aria-checked='true'] {
  background: var(--lnk-accent);
}
.fs-switch-knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--lnk-text-on-accent);
  transition: transform var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.fs-switch[aria-checked='true'] .fs-switch-knob {
  transform: translateX(18px);
}

.fs-slider-block {
  padding-top: 18px;
}
.fs-slider-row {
  display: flex;
  align-items: flex-end;
  gap: 12px;
}
.fs-a {
  flex: none;
  color: var(--lnk-text-primary);
  line-height: 1;
}
.fs-a--min {
  font-size: var(--lnk-text-sm);
  padding-bottom: 3px;
}
.fs-a--max {
  font-size: var(--lnk-text-2xl);
  font-weight: var(--lnk-weight-semibold);
}

.fs-slider-main {
  flex: 1 1 auto;
  min-width: 0;
}

.fs-track-wrap {
  position: relative;
  height: 28px;
}
/* 轨道线：左右各缩进 12px（= 滑块半径）⇒ 刻度与拇指中心严格对齐 */
.fs-track-wrap::before {
  content: '';
  position: absolute;
  left: 12px;
  right: 12px;
  top: 50%;
  height: 2px;
  transform: translateY(-50%);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-border-default);
}
.fs-ticks {
  position: absolute;
  left: 12px;
  right: 12px;
  top: 0;
  bottom: 0;
  pointer-events: none;
}
.fs-tick {
  position: absolute;
  top: 50%;
  width: 2px;
  height: 8px;
  transform: translate(-50%, -50%);
  border-radius: 1px;
  background: var(--lnk-border-strong);
}

.fs-range {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 28px;
  margin: 0;
  padding: 0;
  background: transparent;
  -webkit-appearance: none;
  appearance: none;
  cursor: pointer;
  touch-action: pan-y;
}
.fs-range::-webkit-slider-runnable-track {
  height: 28px;
  background: transparent;
}
.fs-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 24px;
  height: 24px;
  margin-top: 2px;
  border: 1px solid var(--lnk-border-strong);
  border-radius: 50%;
  background: var(--lnk-surface-base);
  box-shadow: var(--lnk-shadow-sm);
  cursor: pointer;
}
.fs-range::-moz-range-track {
  height: 28px;
  background: transparent;
}
.fs-range::-moz-range-thumb {
  width: 24px;
  height: 24px;
  box-sizing: border-box;
  border: 1px solid var(--lnk-border-strong);
  border-radius: 50%;
  background: var(--lnk-surface-base);
  box-shadow: var(--lnk-shadow-sm);
  cursor: pointer;
}
.fs-range:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 4px;
  border-radius: var(--lnk-radius-md);
}
.fs-range:disabled {
  cursor: default;
  opacity: 0.5;
}

.fs-labels {
  position: relative;
  height: 20px;
  margin: 0 12px;
}
.fs-level-label {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  white-space: nowrap;
  font-size: var(--lnk-text-sm);
  line-height: var(--lnk-lh-sm);
  color: var(--lnk-text-secondary);
}
</style>
