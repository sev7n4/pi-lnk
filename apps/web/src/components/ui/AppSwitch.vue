<script setup lang="ts">
/**
 * AppSwitch —— 全站唯一开关原语（role="switch" + aria-checked）。
 *
 * 规格：轨道 44×26 / 旋钮 20 / 内缩 3 / 行程 18（全部来自 --lnk-switch-* 令牌）。
 * tone：accent（默认，主行动色）/ warning（「注意力态」：agent 正在替你行动，如授权自动生成）。
 * 旋钮色：accent → --lnk-text-on-accent；warning → --lnk-surface-canvas
 * （深色下轨道是亮琥珀，白旋钮对比不足）。
 * aria-label / data-testid 等 attrs 透传到根 <button>。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    disabled?: boolean
    tone?: 'accent' | 'warning'
  }>(),
  { disabled: false, tone: 'accent' },
)
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

function onToggle() {
  if (props.disabled) return
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="app-switch"
    :data-tone="tone"
    :aria-checked="modelValue"
    :disabled="disabled"
    @click="onToggle"
  >
    <span class="app-switch-knob" />
  </button>
</template>

<style scoped>
.app-switch {
  position: relative;
  flex: none;
  width: var(--lnk-switch-width);
  height: var(--lnk-switch-height);
  padding: 0;
  border: none;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-border-subtle);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.app-switch[aria-checked='true'] {
  background: var(--lnk-accent);
}
.app-switch[data-tone='warning'][aria-checked='true'] {
  background: var(--lnk-warning);
}
.app-switch:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 2px;
}
.app-switch:disabled {
  cursor: not-allowed;
  background: var(--lnk-border-subtle);
}
.app-switch-knob {
  position: absolute;
  top: var(--lnk-switch-inset);
  left: var(--lnk-switch-inset);
  width: var(--lnk-switch-knob);
  height: var(--lnk-switch-knob);
  border-radius: 50%;
  background: var(--lnk-text-on-accent);
  transition: transform var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.app-switch[data-tone='warning'] .app-switch-knob {
  background: var(--lnk-surface-canvas);
}
.app-switch[aria-checked='true'] .app-switch-knob {
  transform: translateX(var(--lnk-switch-travel));
}
.app-switch:disabled .app-switch-knob {
  background: var(--lnk-text-disabled);
}
/* 触控热区：44×26 视觉外形 / 命中面扩到 58×40（≥44 触摸目标）；不改变任何视觉尺寸。 */
.app-switch::after {
  content: '';
  position: absolute;
  inset: -7px;
}
</style>
