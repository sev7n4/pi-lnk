<script setup lang="ts">
/**
 * AppCard —— 参考表面卡片（设置 / 偏好 / 弹层卡片面）。
 *
 * 规格：docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md
 * 只消费 --lnk-* 令牌；形状（圆角 / 内边距 / 边色 / 表面）全部来自令牌，禁止调用方覆写。
 * padding：none（列表行容器，内部自行控制）/ md（默认 16）/ lg（宽松 24）。
 */
withDefaults(
  defineProps<{
    padding?: 'none' | 'md' | 'lg'
  }>(),
  { padding: 'md' },
)
</script>

<template>
  <div class="app-card" :data-padding="padding">
    <slot />
  </div>
</template>

<style scoped>
.app-card {
  box-sizing: border-box;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-card);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
}
.app-card[data-padding='none'] {
  padding: 0;
}
.app-card[data-padding='md'] {
  padding: var(--lnk-card-pad);
}
.app-card[data-padding='lg'] {
  padding: var(--lnk-space-6);
}
</style>
