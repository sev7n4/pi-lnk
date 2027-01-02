<script setup lang="ts">
import { computed } from 'vue'
import { brandPattern } from '@/components/account/brand-pattern'

/**
 * 画布无封面兜底 = 平台默认封面图（2026-10-21 立规；2027-01-01 内联 SVG；2027-01-02 去重升级）。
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
 * ⭐ 2027-01-02 去重：封面回归纯图语义，不再叠加项目标题角标（标题由卡片信息栏
 *   唯一承载，避免同一串文字出现两遍）。纯文本/无内容项目的区分度改由 seed 墨点
 *   纸纹（消费侧适度增强，仍只走 L2/L3 通道）+ 卡片底部创建时间 + 内容派生名承担。
 *
 * 墨点走 --lnk-overlay-rgb（深=白 / 浅=黑，随主题翻转）而非 dim 恒黑通道：
 * 本兜底的底是 surface-sunken（随主题翻转），dim 黑点压在深色底上会隐身。
 * 纸纹静态不漂移——列表里五张卡同时动是噪音， hero 的粒子已经承担「活」的表达。
 */
const props = defineProps<{ seed: string }>()

const dots = computed(() =>
  brandPattern(props.seed)
    .dots.map(
      (d) =>
        `radial-gradient(circle ${(d.r * 1.5).toFixed(1)}% at ${d.x}% ${d.y}%, rgb(var(--lnk-overlay-rgb) / ${Math.min(0.48, d.alpha * 1.6).toFixed(2)}) 0%, transparent 74%)`,
    )
    .join(', '),
)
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
      <!-- 右上点睛圆：与居中印章保持呼吸间距，避免圆方叠压 -->
      <circle cx="258" cy="56" r="42" fill="var(--lnk-accent-subtle)" />
      <circle cx="258" cy="56" r="42" fill="none" stroke="var(--lnk-accent-border)" stroke-width="1" />
    </svg>

    <!-- 墨点纸纹：同 seed 永远同图案，每块画布有自己的一份 -->
    <div
      class="lnk-canvas-ink-dots pointer-events-none absolute inset-0"
      :style="{ backgroundImage: dots }"
      aria-hidden="true"
    />

    <!-- 品牌印记：恒居中，尺寸走控件令牌，不随主题新增色值 -->
    <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span class="lnk-canvas-seal" aria-hidden="true">墨</span>
    </div>
  </div>
</template>

<style scoped>
.lnk-canvas-seal {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--lnk-control-md);
  height: var(--lnk-control-md);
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
