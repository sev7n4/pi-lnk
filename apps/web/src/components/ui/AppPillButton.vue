<script setup lang="ts">
/**
 * AppPillButton —— 参考表面 pill 按钮原语。
 *
 * tone="accent"（默认）：主操作，高 36，单屏最多一个。
 * tone="plain"：次级操作（浅底 + accent 描边 + accent 文字），承接原
 *   `el-button type="primary" plain` 形制，不新增颜色令牌。
 * size="sm"：24px 高，对齐同排 `el-button size="small"`。
 * loading 时禁用交互（aria-busy）并保留标签；@click 等 attrs 透传到根 <button>。
 */
withDefaults(
  defineProps<{
    loading?: boolean
    disabled?: boolean
    type?: 'button' | 'submit'
    tone?: 'accent' | 'plain'
    size?: 'md' | 'sm'
  }>(),
  { loading: false, disabled: false, type: 'button', tone: 'accent', size: 'md' },
)
</script>

<template>
  <button
    :type="type"
    class="app-pill-button"
    :data-tone="tone"
    :data-size="size"
    :disabled="disabled || loading"
    :aria-busy="loading ? 'true' : undefined"
  >
    <span v-if="loading" class="app-pill-spinner" aria-hidden="true" />
    <slot />
  </button>
</template>

<style scoped>
.app-pill-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--lnk-space-1);
  flex: none;
  height: var(--lnk-pill-height);
  padding: 0 var(--lnk-pill-pad-x);
  border: none;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-accent);
  color: var(--lnk-text-on-accent);
  font-family: inherit;
  font-size: var(--lnk-text-sm);
  line-height: var(--lnk-lh-sm);
  font-weight: var(--lnk-weight-semibold);
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.app-pill-button:hover:not(:disabled) {
  background: var(--lnk-accent-hover);
}
.app-pill-button:active:not(:disabled) {
  background: var(--lnk-accent-active);
}
.app-pill-button:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 2px;
}
.app-pill-button:disabled {
  cursor: not-allowed;
  background: var(--lnk-accent-subtle);
  color: var(--lnk-text-disabled);
}
.app-pill-button[data-size='sm'] {
  height: var(--lnk-pill-height-sm);
  padding: 0 var(--lnk-pill-pad-x-sm);
  font-size: var(--lnk-text-xs);
  line-height: var(--lnk-lh-xs);
}
.app-pill-button[data-tone='plain'] {
  border: 1px solid var(--lnk-accent-border);
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
}
.app-pill-button[data-tone='plain']:hover:not(:disabled) {
  border-color: var(--lnk-accent-hover);
}
.app-pill-button[data-tone='plain']:active:not(:disabled) {
  background: var(--lnk-accent-border);
}
.app-pill-button[data-tone='plain']:disabled {
  border-color: var(--lnk-border-subtle);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-disabled);
}
.app-pill-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: app-pill-spin 0.7s linear infinite;
}
@keyframes app-pill-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .app-pill-spinner {
    animation: none;
  }
}
</style>
