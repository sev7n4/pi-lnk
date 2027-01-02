<script setup lang="ts">
import { computed } from 'vue'
import { brandPattern } from '@/components/account/brand-pattern'

/**
 * 画布无封面兜底 = 平台默认封面图（2026-10-21 立规；2027-01-01 升级为内联 SVG 默认图）。
 *
 * 此前的兜底是 BrandPatternAvatar（紫底 + 标题首字母）——那是**用户头像位**的
 * 语言，借用到画布封面上会被读成「一个没加载出头像的用户」，且 smoke 测试画布
 * 的首字母是 "l"，信息量为零。画布位与头像位是两套语义：
 *   头像位  回答「这是谁」  → BrandPatternAvatar（契约见 avatarSlotContract.test.ts）
 *   默认封面回答「这是一块墨流画布」→ 本组件：墨点纸纹 + 墨流底图 + 品牌印记
 *
 * ⭐ 为什么用内联 SVG 而不是 `public/brand/*.svg` 静态图：外部 SVG 作为 <img src>
 *   加载时是独立文档，**无法继承宿主 CSS 变量** ⇒ 主题不能随 L2/L3 翻转，或被迫
 *   写死 hex（违反 AGENTS.md 设计体系硬约束）。内联 SVG 直接消费 L2/L3 令牌。
 *
 * 墨点走 --lnk-overlay-rgb（深=白 / 浅=黑，随主题翻转）而非 dim 恒黑通道：
 * 本兜底的底是 surface-sunken（随主题翻转），dim 黑点压在深色底上会隐身。
 * 纸纹静态不漂移——列表里五张卡同时动是噪音， hero 的粒子已经承担「活」的表达。
 */
const props = withDefaults(
  defineProps<{
    seed: string
    /** 项目展示标题（有文字时叠加引文角标，保留项目间区分度） */
    title?: string
    /** 首个文本节点首行（标题为空时退到它） */
    excerpt?: string
    /** 移动端行卡仅 40px 高，不叠文字角标 */
    compact?: boolean
  }>(),
  { compact: false },
)

const dots = computed(() =>
  brandPattern(props.seed)
    .dots.map(
      (d) =>
        `radial-gradient(circle ${d.r}% at ${d.x}% ${d.y}%, rgb(var(--lnk-overlay-rgb) / ${d.alpha}) 0%, transparent 70%)`,
    )
    .join(', '),
)

const caption = computed(() => (props.title || props.excerpt || '').trim())
const showCaption = computed(() => !props.compact && Boolean(caption.value))
</script>

<template>
  <div class="absolute inset-0 overflow-hidden bg-surface-sunken" data-testid="canvas-cover-fallback">
    <!-- 平台默认图：墨流纸纹 + 山形/墨迹内联 SVG，一律消费 L2/L3 令牌 -->
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full"
      viewBox="0 0 320 240"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <path
        d="M-10 196 C 55 168, 96 204, 152 172 S 254 128, 330 162 L 330 250 L -10 250 Z"
        fill="rgb(var(--lnk-overlay-rgb) / 0.06)"
      />
      <path
        d="M-10 222 C 70 188, 124 220, 184 196 S 266 168, 330 192"
        fill="none"
        stroke="rgb(var(--lnk-overlay-rgb) / 0.14)"
        stroke-width="1.5"
      />
      <circle cx="246" cy="66" r="46" fill="var(--lnk-accent-subtle)" />
      <circle cx="246" cy="66" r="46" fill="none" stroke="var(--lnk-accent-border)" stroke-width="1" />
    </svg>

    <!-- 墨点纸纹：同 seed 永远同图案，每块画布有自己的一份 -->
    <div
      class="lnk-canvas-ink-dots pointer-events-none absolute inset-0"
      :style="{ backgroundImage: dots }"
      aria-hidden="true"
    />

    <!-- 品牌印记：有角标时缩为右上角标，无角标时居中 -->
    <div
      class="pointer-events-none absolute"
      :class="showCaption ? 'right-3 top-3' : 'inset-0 flex items-center justify-center'"
    >
      <span class="lnk-canvas-seal" aria-hidden="true">墨</span>
    </div>

    <!-- 引文角标：项目展示标题或首行文本，保留项目间区分度 -->
    <div
      v-if="showCaption"
      class="absolute bottom-3 left-3 right-3 rounded-lg border border-line bg-surface-base px-3 py-2"
      data-testid="canvas-cover-fallback-caption"
    >
      <p class="line-clamp-2 text-xs leading-snug text-fg">{{ caption }}</p>
    </div>
  </div>
</template>

<style scoped>
.lnk-canvas-seal {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-accent-subtle);
  border: 1px solid var(--lnk-accent-border);
  color: var(--lnk-accent-text);
  font-family: var(--lnk-font-display);
  font-size: var(--lnk-text-md);
  font-weight: var(--lnk-weight-semibold);
  line-height: 1;
  /* 印记随卡片 hover 一起被 scrim 压住时仍保持可读：不加动画，只吃继承的过渡 */
  user-select: none;
}
</style>
