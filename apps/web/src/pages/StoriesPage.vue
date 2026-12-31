<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { storiesApi, type Story } from '@/services/stories-api'
import {
  creationChainApi,
  type CreationChainExecutionState,
  type CreationChainStageId,
} from '@/services/creation-chain-api'
import { useAuthStore } from '@/stores/auth'
import AppSlider from '@/components/ui/AppSlider.vue'

const router = useRouter()
const auth = useAuthStore()
const stories = ref<Story[]>([])
const loading = ref(false)
const showCreate = ref(false)
const title = ref('')
const synopsis = ref('')
const episodes = ref(1)

interface ChainStatusChip {
  state: CreationChainExecutionState
  currentStage: CreationChainStageId
  doneInP0: number
}

/** 链路终态也不暗示已出片：P0 仅 S1–S4 可见，S7 为降级交付。 */
const CHAIN_STATE_LABEL: Record<CreationChainExecutionState, string> = {
  running: '创作链路进行中',
  awaiting_user: '等待确认',
  needs_repair: '需修复',
  completed: '链路已结束（不代表已出片）',
  cancelled: '链路已取消',
}

const chainStatusBySession = ref<Record<string, ChainStatusChip>>({})

function chainStatusText(story: Story): string | null {
  const chip = story.sessionId ? chainStatusBySession.value[story.sessionId] : undefined
  if (!chip) return null
  return `链路 ${chip.currentStage} · ${CHAIN_STATE_LABEL[chip.state]} · S1–S4 ${chip.doneInP0}/4`
}

async function loadChainStatuses(list: Story[]) {
  const targets = list.filter((s) => s.sessionId)
  if (!targets.length) return
  // 只读模式 ?create=false：打开故事页绝不静默建链；单项目失败也不拖垮整页
  // （Promise.allSettled 逐项降级，无链返回 null 的项目不显示链路状态）
  const results = await Promise.allSettled(
    targets.map((s) => creationChainApi.get(s.sessionId!, { create: false })),
  )
  const next: Record<string, ChainStatusChip> = {}
  results.forEach((r) => {
    if (r.status !== 'fulfilled') return
    const view = r.value.data
    if (!view) return
    next[view.sessionId] = {
      state: view.state,
      currentStage: view.currentStage,
      doneInP0: view.stages.filter(
        (s) => ['S1', 'S2', 'S3', 'S4'].includes(s.stageId) && s.status === 'done',
      ).length,
    }
  })
  chainStatusBySession.value = next
}

async function load() {
  if (!auth.isLoggedIn) return
  loading.value = true
  try {
    const { data } = await storiesApi.list()
    stories.value = data.data
    // 链路状态是卡片上的渐进增强：只读查询不阻塞列表渲染，也不产生任何建链写库
    void loadChainStatuses(stories.value)
  } finally {
    loading.value = false
  }
}

async function createStory() {
  if (!title.value.trim()) return
  if (!auth.isLoggedIn) { auth.openLogin(); return }
  const { data } = await storiesApi.create({
    title: title.value,
    synopsis: synopsis.value,
    episodeCount: episodes.value,
  })
  showCreate.value = false
  router.push(`/workflow/${data.data.sessionId}`)
}

function openStory(story: Story) {
  if (story.sessionId) router.push(`/workflow/${story.sessionId}`)
}

onMounted(load)
</script>

<template>
  <div class="mx-auto max-w-7xl px-6 py-10">
    <div class="mb-8 flex items-center justify-between">
      <div>
        <h1 class="text-2xl font-semibold">我的短片 / 漫剧</h1>
        <p class="mt-1 text-sm text-fg-3">故事模式 — 创建多集漫剧项目并进入画布创作</p>
      </div>
      <button class="btn-primary" @click="auth.isLoggedIn ? (showCreate = true) : auth.openLogin()">
        + 新建故事
      </button>
    </div>

    <div v-if="loading" class="grid grid-cols-3 gap-4">
      <div v-for="i in 3" :key="i" class="aspect-[3/4] animate-pulse rounded-2xl bg-surface-base" />
    </div>

    <div v-else class="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <button
        v-for="story in stories"
        :key="story.id"
        type="button"
        class="overflow-hidden rounded-2xl border border-overlay/8 bg-surface-base text-left transition hover:border-accent"
        @click="openStory(story)"
      >
        <div class="aspect-[4/3] overflow-hidden bg-surface-elevated">
          <img v-if="story.coverUrl" :src="story.coverUrl" class="h-full w-full object-cover" alt="" />
        </div>
        <div class="p-4">
          <h3 class="font-medium">{{ story.title }}</h3>
          <p class="mt-1 line-clamp-2 text-xs text-fg-3">{{ story.synopsis || '暂无简介' }}</p>
          <p class="mt-2 text-[10px] text-fg-3">{{ story.episodeCount }} 集 · {{ story.status }}</p>
          <p
            v-if="chainStatusText(story)"
            class="mt-2 text-[10px]"
            style="color: var(--lnk-text-secondary)"
            data-testid="story-chain-status"
          >{{ chainStatusText(story) }}</p>
        </div>
      </button>
    </div>

    <p v-if="!loading && !stories.length" class="py-20 text-center text-fg-3">
      登录后创建你的第一个漫剧故事
    </p>

    <el-dialog v-model="showCreate" title="新建漫剧故事" width="480px" class="story-dialog">
      <div class="space-y-4">
        <div>
          <label class="mb-1 block text-xs text-fg-3">故事标题</label>
          <el-input v-model="title" placeholder="例：末日乐园" />
        </div>
        <div>
          <label class="mb-1 block text-xs text-fg-3">故事简介</label>
          <el-input v-model="synopsis" type="textarea" :rows="3" placeholder="简述世界观与主线..." />
        </div>
        <div>
          <label class="mb-1 block text-xs text-fg-3">计划集数 {{ episodes }}</label>
          <AppSlider v-model="episodes" :min="1" :max="12" aria-label="计划集数" />
        </div>
        <div class="flex justify-end gap-2">
          <el-button @click="showCreate = false">取消</el-button>
          <el-button type="primary" @click="createStory">创建并进入画布</el-button>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<style>
/* Element Plus 把 class 透传到 .el-dialog 自身，须用复合选择器 */
.story-dialog.el-dialog {
  background: var(--lnk-surface-overlay);
  border: 1px solid rgb(var(--lnk-overlay-rgb) / 0.08);
}
.story-dialog .el-dialog__title { color: var(--lnk-text-primary); }
</style>
