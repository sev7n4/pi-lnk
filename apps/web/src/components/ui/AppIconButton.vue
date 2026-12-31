<script setup lang="ts">
/**
 * AppIconButton —— 圆形图标按钮（40，surface-base + 1px border-subtle）。
 *
 * 规格：docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md §3。
 * label 必填（aria-label）；data-testid 等 attrs 透传到根 <button>。
 */
withDefaults(
  defineProps<{
    label: string
    disabled?: boolean
  }>(),
  { disabled: false },
)
</script>

<template>
  <button
    type="button"
    class="app-icon-button"
    :aria-label="label"
    :disabled="disabled"
  >
    <slot />
  </button>
</template>

<style scoped>
.app-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--lnk-circle-control);
  height: var(--lnk-circle-control);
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
.app-icon-button:hover:not(:disabled) {
  background: var(--lnk-surface-raised);
}
.app-icon-button:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 2px;
}
.app-icon-button:disabled {
  cursor: not-allowed;
  color: var(--lnk-text-disabled);
}
.app-icon-button :deep(svg) {
  display: block;
  width: var(--lnk-icon-md);
  height: var(--lnk-icon-md);
}
</style>
