<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { Work } from '@lnkpi/shared'
import { resolveMediaUrl } from '@/services/api-base'
import { worksApi } from '@/services/works-api'
import { useAuthStore } from '@/stores/auth'
import { copyTextToClipboard } from '@/utils/copyToClipboard'

const props = defineProps<{
  work: Work
}>()

defineEmits<{
  viewWork: [workId: string]
  viewWatch: [workId: string]
  viewProcess: [workId: string]
  viewAuthor: [authorId: string]
  viewShare: [workId: string]
}>()

const videoRef = ref<HTMLVideoElement | null>(null)
const likes = ref(props.work.likes)
const liking = ref(false)

watch(() => props.work.likes, (v) => { likes.value = v })

const isVideoPlayback = computed(
  () => props.work.playbackKind === 'video' && !!(props.work.playbackUrl || props.work.coverUrl),
)

const mediaSrc = computed(() =>
  resolveMediaUrl(props.work.playbackUrl || props.work.coverUrl || ''),
)

async function onHoverEnter() {
  const el = videoRef.value
  if (!el) return
  try {
    el.currentTime = 0
    await el.play()
  } catch {
    /* autoplay may be blocked */
  }
}

function onHoverLeave() {
  const el = videoRef.value
  if (!el) return
  el.pause()
  try {
    el.currentTime = 0
  } catch {
    /* ignore */
  }
}

async function onLike() {
  if (liking.value) return
  // 延迟取 store：列表卡片在无 Pinia 的宿主/单测环境下也能安全挂载
  const auth = useAuthStore()
  if (!auth.isLoggedIn) {
    auth.openLogin()
    return
  }
  liking.value = true
  try {
    const { data } = await worksApi.like(props.work.id)
    if (typeof data?.data?.likes === 'number') likes.value = data.data.likes
  } catch {
    ElMessage.error('点赞失败')
  } finally {
    liking.value = false
  }
}

async function onShare() {
  const url = `${window.location.origin}/share/${props.work.id}`
  try {
    await copyTextToClipboard(url)
    ElMessage.success('链接已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}
</script>

<template>
  <!-- 竞品全出血长方形卡片：无白底信息栏 / 无 hover 浮层按钮；
       hover 只驱动视频自动播放，常驻三要素（项目名 / 点赞 / 分享）淡出 -->
  <article
    class="work-tile group relative aspect-[10/7] cursor-pointer overflow-hidden rounded-2xl border border-overlay/8 bg-surface-sunken"
    @click="$emit('viewWork', work.id)"
    @mouseenter="onHoverEnter"
    @mouseleave="onHoverLeave"
  >
    <video
      v-if="isVideoPlayback"
      ref="videoRef"
      :src="mediaSrc"
      muted
      playsinline
      loop
      preload="metadata"
      class="h-full w-full object-cover"
    />
    <img
      v-else
      :src="resolveMediaUrl(work.coverUrl)"
      :alt="work.title"
      class="h-full w-full object-cover"
    />

    <div class="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-dim/80 via-dim/35 to-transparent" />

    <div
      data-testid="work-cover-caption"
      class="work-caption absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 px-3 pb-3 pt-8"
    >
      <h3
        :title="work.title"
        class="min-w-0 flex-1 truncate text-sm font-semibold leading-snug text-fg-on"
      >
        {{ work.title }}
      </h3>
      <div class="flex shrink-0 items-center gap-1">
        <button
          data-testid="work-like"
          type="button"
          class="inline-flex h-8 items-center gap-1 rounded-full px-2 text-xs text-fg-on transition hover:bg-dim/40"
          :aria-label="`点赞 ${work.title}`"
          @click.stop="onLike"
        >
          <!-- 实心红心：填色取状态令牌，不写裸 hex -->
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            class="h-4 w-4 text-danger"
            aria-hidden="true"
          >
            <path d="M12 20.4 4.6 13.3a4.7 4.7 0 0 1 6.6-6.6l.8.8.8-.8a4.7 4.7 0 0 1 6.6 6.6L12 20.4Z" />
          </svg>
          <span>{{ likes }}</span>
        </button>
        <button
          data-testid="work-share"
          type="button"
          class="inline-flex h-8 w-8 items-center justify-center rounded-full text-fg-on transition hover:bg-dim/40"
          :aria-label="`分享 ${work.title}`"
          @click.stop="onShare"
        >
          <!-- 24 网格 / 1.5px / currentColor -->
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            class="h-5 w-5"
            aria-hidden="true"
          >
            <path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" stroke-linecap="round" />
            <path d="M12 15V4m0 0L8 8m4-4 4 4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
.work-caption {
  transition: opacity var(--lnk-duration-fast) var(--lnk-ease-standard);
}

/* hover 仅发生在真指针设备；触屏端三项恒显，且不残留 :hover 态。
   焦点在点赞/分享按钮上时保持可见，保住键盘可达。 */
@media (hover: hover) and (pointer: fine) {
  .work-tile:hover .work-caption {
    opacity: 0;
    pointer-events: none;
  }

  .work-tile:focus-within .work-caption {
    opacity: 1;
    pointer-events: auto;
  }
}
</style>
