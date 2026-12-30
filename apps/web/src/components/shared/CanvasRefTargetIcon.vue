<script setup lang="ts">
/**
 * 「加入 Agent 引用 / 加入对话」图标 — 对话气泡 + 加号（2026-12-31 用户裁定 B 方案）。
 *
 * 统一落点：画布节点右上、资产库 hover、多选工具栏、SSE 产物卡紫色动作钮，四处同一枚图形。
 * 走 currentColor（取代原双色 PNG 锚徽标）⇒ 幽灵态 / accent 实心盘 / 深色主题全部自动同源。
 * 默认 20px：与既有节点标题栏（24px 按钮内）、资产库（18px）和多选工具栏（22px）同尺度。
 */
withDefaults(
  defineProps<{
    /** 图标边长（px） */
    size?: number
  }>(),
  { size: 20 },
)
</script>

<template>
  <svg
    class="canvas-ref-anchor"
    :style="{ width: `${size}px`, height: `${size}px` }"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.9"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    data-testid="canvas-ref-target-icon"
  >
    <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H8l-4 2.5V15A7.5 7.5 0 1 1 20 11.5Z" />
    <path d="M12 8.5v5M9.5 11h5" />
  </svg>
</template>

<style scoped>
.canvas-ref-anchor {
  display: inline-block;
  flex-shrink: 0;
}
</style>
