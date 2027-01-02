<script setup lang="ts">
/**
 * 创作空间 · PC 网格卡墙（规格 §13.3/C1，≥768px）。
 * 形态：Finder 图库式竖版卡——大封面（上）+ 名称/创建时间（下），
 * `repeat(auto-fill, minmax(220px, 1fr))` 随容器宽度自适应列数，
 * 替代原「单列全宽长条」在 PC 上的低信息密度形态。
 * 交互契约与 ProjectList 完全一致：长按进入多选、`session-card-menu-anchor`、
 * 封面 `relative` 包裹（CanvasCoverFallback absolute inset-0 兜底，⛔ 缺它黑屏）、
 * 菜单弹层共享 ProjectCardMenu——两视图只许形态分叉，不许行为分叉。
 */
import { ref } from 'vue'
import { formatProjectCreatedAt } from '@lnkpi/shared'
import CanvasCoverFallback from '@/components/workflow/CanvasCoverFallback.vue'
import { displayCanvasTitle } from '@/utils/displayCanvasTitle'
import ProjectCardMenu from './ProjectCardMenu.vue'
import { relativeTime } from './relativeTime'
import type { ProjectManagerApi, ProjectRowVM } from './types'

defineProps<{
  rows: ProjectRowVM[]
  mgr: ProjectManagerApi
}>()

/** 死链图片回退平台默认图（C-4：避免 <img> 裂图） */
const brokenCoverIds = ref(new Set<string>())

/** hover 说明：完整创建时间 + 最近修改时间（可见区只放稳定创建时间） */
function timeHint(p: ProjectRowVM): string {
  const created = formatProjectCreatedAt(p.createdAt)
  const updated = relativeTime(p.updatedAt)
  return updated ? `创建：${created} · 最近修改：${updated}` : `创建：${created}`
}

defineEmits<{
  open: [p: ProjectRowVM]
  'press-start': [id: string]
  'press-cancel': []
  create: []
}>()
</script>

<template>
  <div class="project-grid">
    <!-- 新建卡：与项目卡同网格首格（顶栏 ＋ 删除后的 PC 唯一新建入口） -->
    <button
      v-if="!mgr.manageMode.value"
      type="button"
      data-testid="canvases-create-card"
      class="project-create-card flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed bg-surface-base hover:bg-hover"
      @click="$emit('create')"
    >
      <span class="project-create-card__disc flex items-center justify-center rounded-full">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
          <path stroke-linecap="round" d="M12 5v14M5 12h14" />
        </svg>
      </span>
      <span class="text-sm text-fg">新建项目</span>
    </button>
    <div
      v-for="p in rows"
      :key="p.id"
      class="session-card-menu-anchor group rounded-2xl border border-line bg-surface-base hover:bg-hover"
      :class="{ 'z-20': mgr.openMenuId.value === p.id }"
      @pointerdown="$emit('press-start', p.id)"
      @pointerup="$emit('press-cancel')"
      @pointerleave="$emit('press-cancel')"
      @pointercancel="$emit('press-cancel')"
    >
      <!-- 管理模式：选择框浮在封面左上 -->
      <button
        v-if="mgr.manageMode.value"
        data-testid="canvases-row-select"
        type="button"
        class="absolute left-2 top-2 z-10 flex h-5 w-5 items-center justify-center rounded border text-xs"
        :class="
          mgr.selectedIds.value.includes(p.id)
            ? 'border-transparent bg-accent-subtle text-fg-accent'
            : 'border-line bg-surface-base text-transparent hover:bg-hover'
        "
        :aria-pressed="mgr.selectedIds.value.includes(p.id)"
        @click="mgr.toggleSelect(p.id)"
      >
        ✓
      </button>

      <!-- 封面：coverUrl 三态。⛔ `relative` 不是装饰（同 ProjectList，黑屏教训） -->
      <button
        type="button"
        class="relative block aspect-[4/3] w-full overflow-hidden rounded-t-2xl bg-surface-sunken"
        @click="mgr.manageMode.value ? mgr.toggleSelect(p.id) : $emit('open', p)"
      >
        <img
          v-if="p.cover.type === 'image' && !brokenCoverIds.has(p.id)"
          :src="p.cover.value"
          class="h-full w-full object-cover group-hover:scale-[1.02]"
          alt=""
          @error="brokenCoverIds.add(p.id)"
        />
        <CanvasCoverFallback v-else :seed="p.id" />
      </button>

      <!-- 名称 + 稳定创建时间 + ⋯ -->
      <div class="flex items-center gap-2 px-3 py-2">
        <input
          v-if="mgr.editingId.value === p.id"
          v-model="mgr.editingTitle.value"
          type="text"
          data-testid="project-rename-input"
          class="project-rename-input min-w-0 flex-1 text-sm text-fg"
          aria-label="项目名称"
          @pointerdown.stop
          @click.stop
          @keydown.enter.prevent="mgr.commitRename()"
          @keydown.esc.prevent="mgr.cancelRename()"
          @blur="mgr.commitRename()"
        />
        <button
          v-else
          type="button"
          class="min-w-0 flex-1 truncate text-left text-sm text-fg"
          @click="mgr.manageMode.value ? mgr.toggleSelect(p.id) : $emit('open', p)"
        >
          {{ displayCanvasTitle(p.title) }}
        </button>
        <span class="shrink-0 text-xs text-fg-3" :title="timeHint(p)">{{ formatProjectCreatedAt(p.createdAt) }}</span>
        <div v-if="!mgr.manageMode.value" class="relative">
          <button
            data-testid="canvases-row-menu"
            type="button"
            class="project-card-menu-btn flex items-center justify-center rounded-lg text-fg-3 opacity-0 hover:bg-hover hover:text-fg group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100"
            :class="{ 'opacity-100': mgr.openMenuId.value === p.id }"
            aria-label="项目操作"
            @click.stop="mgr.toggleMenu(p.id)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <circle cx="5" cy="12" r="1.5" />
              <circle cx="12" cy="12" r="1.5" />
              <circle cx="19" cy="12" r="1.5" />
            </svg>
          </button>
          <ProjectCardMenu
            v-if="mgr.openMenuId.value === p.id"
            placement="top"
            @rename="mgr.startRename(p)"
            @set-cover="mgr.startSetCover(p)"
            @duplicate="mgr.duplicateProject(p.id)"
            @remove="mgr.removeProject(p)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* PC 卡墙：容器自适应列数（规格 §13.3/C1）。不用视口断点写死列数，
   侧栏开合 / 窗口半屏等容器宽度变化天然重排。 */
.project-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: var(--lnk-space-4);
}
.project-grid > * {
  position: relative;
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}

/* 首格新建卡：与画布 ＋ 同款圆形渐变徽章，虚线边界示"空位"（不用新令牌） */
.project-create-card {
  min-height: 208px;
  border-color: var(--lnk-accent-border);
}
.project-create-card__disc {
  width: var(--lnk-control-lg);
  height: var(--lnk-control-lg);
  background: var(--lnk-accent-gradient);
  color: var(--lnk-text-on-accent);
}
.project-create-card__disc svg {
  width: var(--lnk-icon-lg);
  height: var(--lnk-icon-lg);
}
.project-card-menu-btn {
  width: var(--lnk-control-sm);
  height: var(--lnk-control-sm);
  transition:
    background-color var(--lnk-duration-fast) var(--lnk-ease-standard),
    color var(--lnk-duration-fast) var(--lnk-ease-standard),
    opacity var(--lnk-duration-fast) var(--lnk-ease-standard);
}
.project-card-menu-btn svg {
  width: var(--lnk-icon-sm);
  height: var(--lnk-icon-sm);
}
/* 行内重命名：卡片名原地可编辑（不再弹 prompt 卡） */
.project-rename-input {
  width: 100%;
  padding: var(--lnk-space-1) var(--lnk-space-2);
  border: 1px solid var(--lnk-border-focus);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-raised);
  outline: none;
}
</style>
