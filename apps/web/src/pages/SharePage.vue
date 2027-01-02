<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { Work } from '@lnkpi/shared'
import { worksApi } from '@/services/works-api'
import { useAuthStore } from '@/stores/auth'
import { resolveMediaUrl } from '@/services/api-base'
import { copyTextToClipboard } from '@/utils/copyToClipboard'

const route = useRoute()
const router = useRouter()
const work = ref<Work | null>(null)
const loading = ref(true)
const liking = ref(false)
const liked = ref(false)

const videoRef = ref<HTMLVideoElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const currentTime = ref(0)
const duration = ref(0)
const playing = ref(false)
const muted = ref(false)
const loopEnabled = ref(true)
const speedIndex = ref(0)
const SPEEDS = [1, 1.5, 2, 0.5] as const
const speed = computed(() => SPEEDS[speedIndex.value]!)

const mediaUrl = computed(() => resolveMediaUrl(work.value?.playbackUrl || work.value?.coverUrl || ''))
const isVideo = computed(() => work.value?.playbackKind === 'video' && !!mediaUrl.value)
const displayTitle = computed(() => {
  const t = work.value?.title?.trim() || ''
  return t.startsWith('《') ? t : `《${t}》`
})
const createdDate = computed(() => {
  const raw = work.value?.createdAt
  if (!raw) return ''
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10)
})

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function onLoadedMetadata() {
  duration.value = videoRef.value?.duration || 0
}

function onTimeUpdate() {
  currentTime.value = videoRef.value?.currentTime || 0
}

function onPlayStateChange() {
  playing.value = !!videoRef.value && !videoRef.value.paused
}

function togglePlay() {
  const el = videoRef.value
  if (!el) return
  if (el.paused) void el.play().catch(() => { /* autoplay may be blocked */ })
  else el.pause()
}

function onSeek(e: Event) {
  const el = videoRef.value
  const val = Number((e.target as HTMLInputElement).value)
  currentTime.value = val
  if (el) el.currentTime = val
}

function cycleSpeed() {
  speedIndex.value = (speedIndex.value + 1) % SPEEDS.length
  if (videoRef.value) videoRef.value.playbackRate = speed.value
}

function toggleMute() {
  muted.value = !muted.value
  if (videoRef.value) videoRef.value.muted = muted.value
}

function toggleLoop() {
  loopEnabled.value = !loopEnabled.value
}

async function playFromStart() {
  const el = videoRef.value
  if (el) {
    el.currentTime = 0
    currentTime.value = 0
    try {
      await el.play()
    } catch {
      /* autoplay may be blocked */
    }
  }
  const stage = stageRef.value
  if (stage?.requestFullscreen && !document.fullscreenElement) {
    await stage.requestFullscreen().catch(() => { /* fullscreen optional */ })
  }
}

function goBack() {
  if (window.history.length > 1) router.back?.()
  else router.push('/community')
}

function viewProcess() {
  if (work.value) router.push(`/share/${work.value.id}/process`)
}

function viewCreator() {
  if (work.value?.authorId) router.push(`/creator/${work.value.authorId}`)
}

async function handleLike() {
  if (!work.value || liking.value || liked.value) return
  const auth = useAuthStore()
  if (!auth.isLoggedIn) {
    auth.openLogin()
    return
  }
  liking.value = true
  try {
    const { data } = await worksApi.like(work.value.id)
    work.value = data.data
    liked.value = true
  } catch {
    ElMessage.error('点赞失败')
  } finally {
    liking.value = false
  }
}

async function handleShare() {
  try {
    await copyTextToClipboard(window.location.href)
    ElMessage.success('链接已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

onMounted(async () => {
  try {
    const { data } = await worksApi.get(route.params.id as string)
    work.value = data.data
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <!-- 沉浸式播放页：深底无外围白卡，播放器 + 底部信息/动作条，移动端 iOS 安全区适配 -->
  <div class="share-viewer">
    <header class="viewer-topbar">
      <button type="button" class="viewer-back" aria-label="返回" @click="goBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="h-5 w-5" aria-hidden="true">
          <path d="M15 5 8 12l7 7" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>返回</span>
      </button>
    </header>

    <div v-if="loading" class="viewer-frame animate-pulse">
      <div class="viewer-stage" />
    </div>

    <template v-else-if="work">
      <section ref="stageRef" class="viewer-frame" aria-label="作品播放器">
        <div class="viewer-stage">
          <video
            v-if="isVideo"
            ref="videoRef"
            :src="mediaUrl"
            :loop="loopEnabled"
            :muted="muted"
            playsinline
            preload="metadata"
            class="h-full w-full object-contain"
            @loadedmetadata="onLoadedMetadata"
            @timeupdate="onTimeUpdate"
            @play="onPlayStateChange"
            @pause="onPlayStateChange"
          />
          <img
            v-else-if="mediaUrl"
            :src="mediaUrl"
            :alt="work.title"
            class="h-full w-full object-contain"
          />
        </div>

        <div v-if="isVideo" class="viewer-controls">
          <button
            type="button"
            class="ctrl-btn is-primary"
            :aria-label="playing ? '暂停' : '播放'"
            @click="togglePlay"
          >
            <svg v-if="playing" viewBox="0 0 24 24" fill="currentColor" class="h-5 w-5" aria-hidden="true">
              <path d="M8 5h3v14H8V5Zm5 0h3v14h-3V5Z" />
            </svg>
            <svg v-else viewBox="0 0 24 24" fill="currentColor" class="h-5 w-5" aria-hidden="true">
              <path d="M8 5.5v13l10-6.5L8 5.5Z" />
            </svg>
          </button>
          <input
            type="range"
            min="0"
            :max="duration || 1"
            :value="currentTime"
            class="seek-bar"
            aria-label="播放进度"
            @input="onSeek"
          >
          <span class="time-label">{{ fmtTime(currentTime) }} / {{ fmtTime(duration) }}</span>
          <button type="button" class="ctrl-btn" aria-label="切换倍速" @click="cycleSpeed">
            {{ speed }}x
          </button>
          <button
            type="button"
            class="ctrl-btn"
            :aria-pressed="loopEnabled"
            aria-label="循环播放"
            @click="toggleLoop"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="h-5 w-5" aria-hidden="true">
              <path d="M17 4l3 3-3 3M20 7H7a3 3 0 0 0-3 3M7 20l-3-3 3-3M4 17h13a3 3 0 0 0 3-3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            class="ctrl-btn"
            :aria-pressed="muted"
            :aria-label="muted ? '取消静音' : '静音'"
            @click="toggleMute"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="h-5 w-5" aria-hidden="true">
              <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" stroke-linejoin="round" />
              <path v-if="muted" d="m16 9 5 6m0-6-5 6" stroke-linecap="round" />
              <path v-else d="M15 9a4 4 0 0 1 0 6m2.5-8.5a7.5 7.5 0 0 1 0 11" stroke-linecap="round" />
            </svg>
          </button>
          <button type="button" class="ctrl-btn" aria-label="全屏" @click="playFromStart">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="h-5 w-5" aria-hidden="true">
              <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </section>

      <section class="viewer-meta" aria-label="作品信息">
        <div class="meta-left">
          <h1 class="meta-title">{{ displayTitle }}</h1>
          <div class="meta-byline">
            <button type="button" class="author-btn" @click="viewCreator">
              <span v-if="work.authorAvatar" class="author-avatar">
                <img :src="work.authorAvatar" :alt="work.authorName" class="h-full w-full object-cover">
              </span>
              <span v-else class="author-avatar is-fallback">{{ work.authorName[0] }}</span>
              <span>@{{ work.authorName }}</span>
            </button>
            <template v-if="duration > 0">
              <span class="meta-dot">·</span>
              <span>{{ fmtTime(duration) }}</span>
            </template>
            <template v-if="createdDate">
              <span class="meta-dot">·</span>
              <span>{{ createdDate }}</span>
            </template>
          </div>
        </div>

        <div class="meta-actions">
          <button type="button" class="action-pill" @click="playFromStart">
            <svg viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4" aria-hidden="true">
              <path d="M8 5.5v13l10-6.5L8 5.5Z" />
            </svg>
            <span>立即观看</span>
          </button>
          <button v-if="work.sessionId" type="button" class="action-pill is-strong" @click="viewProcess">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="h-4 w-4" aria-hidden="true">
              <rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" />
              <rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" />
            </svg>
            <span>查看制作过程</span>
          </button>
          <button
            type="button"
            class="action-pill"
            :disabled="liking || liked"
            :aria-label="`点赞 ${work.title}`"
            @click="handleLike"
          >
            <svg viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4 text-danger" aria-hidden="true">
              <path d="M12 20.4 4.6 13.3a4.7 4.7 0 0 1 6.6-6.6l.8.8.8-.8a4.7 4.7 0 0 1 6.6 6.6L12 20.4Z" />
            </svg>
            <span>{{ work.likes }}</span>
          </button>
          <button type="button" class="action-pill is-icon" aria-label="分享作品" @click="handleShare">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" class="h-5 w-5" aria-hidden="true">
              <path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" stroke-linecap="round" />
              <path d="M12 15V4m0 0L8 8m4-4 4 4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </section>
    </template>

    <p v-else class="viewer-empty">作品不存在</p>
  </div>
</template>

<style scoped>
/* 签名恒深面：亮/暗主题下都维持参考图的沉浸深底，不随主题翻转 */
.share-viewer {
  display: flex;
  min-height: 100dvh;
  flex-direction: column;
  gap: var(--lnk-space-4);
  padding: calc(env(safe-area-inset-top, 0px) + var(--lnk-space-3)) var(--lnk-space-6)
    calc(env(safe-area-inset-bottom, 0px) + var(--lnk-space-6));
  --viewer-width: min(100%, calc((100dvh - 200px) * 16 / 9));
  background: var(--lnk-surface-signature);
  color: var(--lnk-text-on-signature);
}

.viewer-topbar {
  display: flex;
  width: var(--viewer-width);
  max-width: 1440px;
  align-items: center;
  margin: 0 auto;
}

.viewer-back {
  display: inline-flex;
  min-height: var(--lnk-control-md);
  align-items: center;
  gap: var(--lnk-space-2);
  border: 1px solid color-mix(in srgb, var(--lnk-text-on-signature) 16%, transparent);
  border-radius: var(--lnk-radius-full);
  padding: 0 var(--lnk-space-4);
  background: color-mix(in srgb, var(--lnk-text-on-signature) 8%, var(--lnk-surface-on-signature));
  color: var(--lnk-text-on-signature);
  font-size: var(--lnk-text-sm);
  cursor: pointer;
}

.viewer-frame {
  display: flex;
  width: var(--viewer-width);
  max-width: 1440px;
  flex-direction: column;
  overflow: hidden;
  margin: 0 auto;
  border: 1px solid color-mix(in srgb, var(--lnk-text-on-signature) 12%, transparent);
  border-radius: var(--lnk-radius-lg);
  background: var(--lnk-surface-on-signature);
}

.viewer-stage {
  display: flex;
  width: 100%;
  aspect-ratio: 16 / 9;
  align-items: center;
  justify-content: center;
  background: var(--lnk-surface-on-signature);
}

.viewer-controls {
  display: flex;
  min-height: var(--lnk-control-lg);
  align-items: center;
  gap: var(--lnk-space-3);
  padding: 0 var(--lnk-space-4);
  background: var(--lnk-surface-on-signature);
}

.ctrl-btn {
  display: inline-flex;
  min-width: var(--lnk-control-sm);
  height: var(--lnk-control-sm);
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--lnk-radius-md);
  background: transparent;
  color: var(--lnk-text-on-signature);
  font-size: var(--lnk-text-xs);
  cursor: pointer;
}

.ctrl-btn.is-primary {
  background: var(--lnk-stamp-face-on-signature);
  color: var(--lnk-stamp-ink-on-signature);
}

.seek-bar {
  flex: 1 1 auto;
  min-width: var(--lnk-space-10);
  accent-color: var(--lnk-text-on-signature);
  cursor: pointer;
}

.time-label {
  flex: 0 0 auto;
  color: var(--lnk-text-on-signature-muted);
  font-size: var(--lnk-text-xs);
  font-variant-numeric: tabular-nums;
}

.viewer-meta {
  display: flex;
  width: var(--viewer-width);
  max-width: 1440px;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--lnk-space-4);
  margin: 0 auto;
}

.meta-left {
  min-width: 0;
}

.meta-title {
  font-size: var(--lnk-text-2xl);
  font-weight: var(--lnk-weight-semibold);
  line-height: var(--lnk-lh-2xl);
}

.meta-byline {
  display: flex;
  align-items: center;
  gap: var(--lnk-space-2);
  margin-top: var(--lnk-space-2);
  color: var(--lnk-text-on-signature-muted);
  font-size: var(--lnk-text-sm);
}

.author-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--lnk-space-2);
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--lnk-text-on-signature-muted);
  font-size: inherit;
  cursor: pointer;
}

.author-avatar {
  display: inline-flex;
  width: var(--lnk-space-6);
  height: var(--lnk-space-6);
  overflow: hidden;
  align-items: center;
  justify-content: center;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-accent-strong);
  color: var(--lnk-text-on-accent);
  font-size: var(--lnk-text-xs);
}

.meta-dot {
  opacity: 0.6;
}

/* 参考图动作胶囊：深柔底 + 白底高对比「查看制作过程」；不含付费 / 能量按钮 */
.meta-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--lnk-space-3);
}

.action-pill {
  display: inline-flex;
  min-height: var(--lnk-control-md);
  align-items: center;
  justify-content: center;
  gap: var(--lnk-space-2);
  border: 1px solid color-mix(in srgb, var(--lnk-text-on-signature) 14%, transparent);
  border-radius: var(--lnk-radius-full);
  padding: 0 var(--lnk-space-4);
  background: color-mix(in srgb, var(--lnk-text-on-signature) 10%, var(--lnk-surface-on-signature));
  color: var(--lnk-text-on-signature);
  font-size: var(--lnk-text-sm);
  white-space: nowrap;
  cursor: pointer;
}

.action-pill.is-strong {
  border-color: transparent;
  background: var(--lnk-stamp-face-on-signature);
  color: var(--lnk-stamp-ink-on-signature);
}

.action-pill.is-icon {
  width: var(--lnk-control-md);
  padding: 0;
}

.action-pill:disabled {
  cursor: default;
}

.viewer-empty {
  padding: var(--lnk-space-16) 0;
  color: var(--lnk-text-on-signature-muted);
  text-align: center;
}

/* iOS 移动端：控制栏双行不挤压、动作胶囊横滑、触控目标 ≥44px */
@media (max-width: 767px) {
  .share-viewer {
    --viewer-width: 100%;
    gap: var(--lnk-space-3);
    padding: calc(env(safe-area-inset-top, 0px) + var(--lnk-space-2)) 0
      calc(env(safe-area-inset-bottom, 0px) + var(--lnk-space-4));
  }

  .viewer-topbar,
  .viewer-meta {
    padding-inline: var(--lnk-space-4);
  }

  .viewer-frame {
    border-right: 0;
    border-left: 0;
    border-radius: 0;
  }

  .viewer-controls {
    flex-wrap: wrap;
    padding: var(--lnk-space-2) var(--lnk-space-3);
    gap: var(--lnk-space-1);
  }

  .seek-bar {
    order: -1;
    flex-basis: 100%;
  }

  .ctrl-btn {
    min-width: var(--lnk-touch-target);
    height: var(--lnk-touch-target);
  }

  .viewer-meta {
    flex-direction: column;
    align-items: stretch;
    gap: var(--lnk-space-3);
  }

  .meta-title {
    font-size: var(--lnk-text-xl);
    line-height: var(--lnk-lh-xl);
  }

  .meta-actions {
    flex-wrap: nowrap;
    gap: var(--lnk-space-2);
    overflow-x: auto;
    padding-bottom: var(--lnk-space-1);
    scrollbar-width: none;
  }

  .meta-actions::-webkit-scrollbar {
    display: none;
  }

  .action-pill {
    min-height: var(--lnk-touch-target);
    flex: 0 0 auto;
    gap: var(--lnk-space-1);
    padding: 0 var(--lnk-space-3);
    font-size: var(--lnk-text-xs);
  }

  .action-pill.is-icon {
    width: var(--lnk-touch-target);
    padding: 0;
  }
}
</style>
