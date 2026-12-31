<script setup lang="ts">
/**
 * 字体大小设置面板（2026-12-31 用户字号偏好）。
 *
 * 参考表面 · 黄金参考页（2026-12-31）：本组件是「设置 / 偏好 / 弹层卡片面」的视觉基准，
 * 只由 `@/components/ui` 原语拼装（AppCard / AppSwitch / AppSlider / AppPillButton / AppIconButton），
 * 不再保留形状字面量。规格：docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md
 *
 * 复刻移动端「偏好设置 → 字体大小」二级页设计：
 *   顶栏（返回 / 标题 / 确认）→ 预览卡（用户气泡 + 示例正文）→ 控制卡（跟随系统开关 + 五档滑槽）。
 * - 移动端：由 ProfilePane 以全屏页承载；PC：由 SettingsPage 以弹层承载；
 * - 草稿态：滑槽/开关只改本地 draft，**点「确认」才写偏好 + 全局生效**；返回 = 放弃；
 * - 预览即时：预览卡用 `--preview-factor = 草稿倍率 / 已生效倍率` 乘现有令牌字号；
 * - 主题：所有颜色均消费 --lnk-* L2 语义令牌（深/浅成对），无字面量 hex / rgba。
 */
import { computed, ref } from 'vue'
import { usePreferences } from '@/composables/usePreferences'
import {
  AppCard,
  AppIconButton,
  AppPillButton,
  AppSlider,
  AppSwitch,
} from '@/components/ui'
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

function onToggleFollow(next: boolean) {
  draftFollow.value = next
  if (next) {
    systemScale.value = readSystemFontScale()
    draftLevel.value = nearestLevelIndex(clampFontScale(systemScale.value))
  }
}

function onSlideLevel(v: number) {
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
      <AppIconButton label="返回" data-testid="font-size-back" @click="emit('close')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="m15 18-6-6 6-6" />
        </svg>
      </AppIconButton>
      <h2 class="fs-title">字体大小</h2>
      <AppPillButton data-testid="font-size-confirm" @click="onConfirm">确认</AppPillButton>
    </header>

    <div class="fs-body" :style="{ '--preview-factor': previewFactor }">
      <AppCard class="fs-preview-card" data-testid="font-size-preview">
        <div class="fs-preview-bubble">帮我预览一下字号大小</div>
        <p class="fs-preview-text">
          你可以通过拖动下面的滑块来设置字号大小。设置后会改变全局的字号大小，如果在使用过程中遇到问题，可以向我们反馈。
        </p>
      </AppCard>

      <AppCard class="fs-controls-card">
        <div class="fs-follow-row">
          <div class="fs-follow-copy">
            <span class="fs-follow-label">跟随系统</span>
            <span class="fs-follow-sub">开启后字体大小将跟随系统设置</span>
          </div>
          <AppSwitch
            :model-value="draftFollow"
            aria-label="跟随系统"
            data-testid="font-size-follow-switch"
            @update:model-value="onToggleFollow"
          />
        </div>

        <div class="fs-slider-block">
          <div class="fs-slider-row">
            <span class="fs-a fs-a--min" aria-hidden="true">A</span>
            <div class="fs-slider-main">
              <AppSlider
                :model-value="displayLevel"
                :min="0"
                :max="FONT_SIZE_LEVELS.length - 1"
                :step="1"
                :ticks="FONT_SIZE_LEVELS.length"
                :label="currentLabel"
                :disabled="draftFollow"
                aria-label="字体大小"
                :aria-valuetext="currentLabel"
                data-testid="font-size-range"
                label-test-id="font-size-current-label"
                @update:model-value="onSlideLevel"
              />
            </div>
            <span class="fs-a fs-a--max" aria-hidden="true">A</span>
          </div>
        </div>
      </AppCard>
    </div>
  </section>
</template>

<style scoped>
.fs-panel {
  display: flex;
  flex-direction: column;
  gap: var(--lnk-card-gap);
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

.fs-title {
  margin: 0;
  font-size: var(--lnk-text-md);
  line-height: var(--lnk-lh-md);
  font-weight: var(--lnk-weight-semibold);
  text-align: center;
  color: var(--lnk-text-primary);
}

.fs-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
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
  border-radius: var(--lnk-radius-bubble);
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
</style>
