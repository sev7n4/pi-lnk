<script setup lang="ts">
/**
 * AppSlider —— 全站唯一滑槽原语（type="range"）。
 *
 * 规格：轨道 2px / 刻度 2×8 / 拇指 24 白实心（--lnk-text-on-accent + --lnk-slider-thumb-border + shadow-sm）。
 * ticks：均匀刻度数量（≥2 时渲染）；label：跟随拇指的当前值标签（可选）。
 * aria-* 与 data-testid 等 attrs 透传到内部 <input type="range">（inheritAttrs:false）。
 */
import { computed } from 'vue'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    modelValue: number
    min?: number
    max?: number
    step?: number
    ticks?: number
    label?: string
    labelTestId?: string
    disabled?: boolean
  }>(),
  { min: 0, max: 100, step: 1, ticks: 0, label: '', labelTestId: undefined, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: number] }>()

const percent = computed(() => {
  const span = props.max - props.min
  if (span <= 0) return 0
  return Math.min(100, Math.max(0, ((props.modelValue - props.min) / span) * 100))
})

const tickOffsets = computed(() => {
  if (props.ticks < 2) return []
  return Array.from({ length: props.ticks }, (_, i) => (i / (props.ticks - 1)) * 100)
})

function onInput(e: Event) {
  emit('update:modelValue', Number((e.target as HTMLInputElement).value))
}
</script>

<template>
  <div class="app-slider">
    <div class="app-slider-track-wrap">
      <div v-if="tickOffsets.length" class="app-slider-ticks" aria-hidden="true">
        <span
          v-for="(left, i) in tickOffsets"
          :key="i"
          class="app-slider-tick"
          :style="{ left: `${left}%` }"
        />
      </div>
      <input
        v-bind="$attrs"
        class="app-slider-range"
        type="range"
        :min="min"
        :max="max"
        :step="step"
        :value="modelValue"
        :disabled="disabled"
        @input="onInput"
      />
    </div>
    <div v-if="label" class="app-slider-labels" aria-hidden="true">
      <span
        class="app-slider-level-label"
        :data-testid="labelTestId"
        :style="{ left: `${percent}%` }"
      >{{ label }}</span>
    </div>
  </div>
</template>

<style scoped>
.app-slider {
  width: 100%;
  min-width: 0;
}
.app-slider-track-wrap {
  position: relative;
  height: 28px;
}
/* 轨道线：左右各缩进半个拇指半径（= 12px）⇒ 刻度与拇指中心严格对齐 */
.app-slider-track-wrap::before {
  content: '';
  position: absolute;
  left: calc(var(--lnk-slider-thumb) / 2);
  right: calc(var(--lnk-slider-thumb) / 2);
  top: 50%;
  height: var(--lnk-slider-track);
  transform: translateY(-50%);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-border-default);
}
.app-slider-ticks {
  position: absolute;
  left: calc(var(--lnk-slider-thumb) / 2);
  right: calc(var(--lnk-slider-thumb) / 2);
  top: 0;
  bottom: 0;
  pointer-events: none;
}
.app-slider-tick {
  position: absolute;
  top: 50%;
  width: var(--lnk-slider-tick-w);
  height: var(--lnk-slider-tick-h);
  transform: translate(-50%, -50%);
  border-radius: 1px;
  background: var(--lnk-border-strong);
}
.app-slider-range {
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
.app-slider-range::-webkit-slider-runnable-track {
  height: 28px;
  background: transparent;
}
.app-slider-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: var(--lnk-slider-thumb);
  height: var(--lnk-slider-thumb);
  margin-top: 2px;
  border: 1px solid var(--lnk-slider-thumb-border);
  border-radius: 50%;
  background: var(--lnk-text-on-accent);
  box-shadow: var(--lnk-shadow-sm);
  cursor: pointer;
}
.app-slider-range::-moz-range-track {
  height: 28px;
  background: transparent;
}
.app-slider-range::-moz-range-thumb {
  width: var(--lnk-slider-thumb);
  height: var(--lnk-slider-thumb);
  box-sizing: border-box;
  border: 1px solid var(--lnk-slider-thumb-border);
  border-radius: 50%;
  background: var(--lnk-text-on-accent);
  box-shadow: var(--lnk-shadow-sm);
  cursor: pointer;
}
.app-slider-range:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 4px;
  border-radius: var(--lnk-radius-md);
}
.app-slider-range:disabled {
  cursor: default;
  opacity: 0.5;
}
.app-slider-labels {
  position: relative;
  height: 20px;
  margin: 0 calc(var(--lnk-slider-thumb) / 2);
}
.app-slider-level-label {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  white-space: nowrap;
  font-size: var(--lnk-text-sm);
  line-height: var(--lnk-lh-sm);
  color: var(--lnk-text-secondary);
}
</style>
