<script setup lang="ts">
/**
 * 角色卡管理台（spec 2026-12-31-character-card-edit-state-and-governance-design.md §5.4）。
 *
 * 视觉稿：assets/character-card-ux/S5-角色卡管理台.png（表格化、版本链与影响面批量审计）。
 * ⭐ 不提供「一键把旧镜头升级到新版本」——旧镜头永久锁旧版，重跑必须付费生成。
 */
import { computed, onMounted, ref } from 'vue'
import type { CharacterCardVersionInput } from '@lnkpi/shared'
import { characterCardsApi, type CharacterCardView } from '@/services/character-cards-api'
import CharacterCardEditDialog from '@/components/canvas/CharacterCardEditDialog.vue'

const cards = ref<CharacterCardView[]>([])
const selected = ref<CharacterCardView | null>(null)
const impact = ref('')
const error = ref('')
const loading = ref(false)
const keyword = ref('')

const dialogOpen = ref(false)
const dialogMode = ref<'create' | 'append'>('create')
const dialogCard = ref<CharacterCardView | null>(null)
const initialTurnaroundUrl = ref('')

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return cards.value
  return cards.value.filter((c) =>
    `${c.name} ${c.alias ?? ''}`.toLowerCase().includes(q),
  )
})

const stats = computed(() => ({
  total: cards.value.length,
  stale: cards.value.reduce((n, c) => n + (c.staleBindingCount ?? 0), 0),
  archived: cards.value.filter((c) => c.status === 'archived').length,
}))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await characterCardsApi.list()
    cards.value = res.data.data ?? []
  } catch (e) {
    error.value = e instanceof Error ? e.message : '加载角色卡库失败'
  } finally {
    loading.value = false
  }
}

async function inspect(card: CharacterCardView) {
  selected.value = card
  impact.value = ''
  try {
    const res = await characterCardsApi.get(card.id)
    selected.value = res.data.data ?? card
    impact.value = selected.value?.impact ?? ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取角色卡详情失败'
  }
}

function openCreate() {
  dialogMode.value = 'create'
  dialogCard.value = null
  initialTurnaroundUrl.value = ''
  dialogOpen.value = true
}

function openAppend(card: CharacterCardView) {
  dialogMode.value = 'append'
  dialogCard.value = card
  initialTurnaroundUrl.value = ''
  dialogOpen.value = true
}

async function onEditSubmit(payload: { name?: string; snapshot: CharacterCardVersionInput }) {
  error.value = ''
  try {
    if (dialogMode.value === 'append' && dialogCard.value) {
      await characterCardsApi.update(dialogCard.value.id, { snapshot: payload.snapshot })
    } else if (payload.name) {
      await characterCardsApi.create({ name: payload.name, snapshot: payload.snapshot })
    }
    dialogOpen.value = false
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存角色卡失败'
  }
}

async function remove(card: CharacterCardView) {
  error.value = ''
  try {
    const impactRes = await characterCardsApi.impact(card.id)
    impact.value = impactRes.data.data ?? ''
    const res = await characterCardsApi.remove(card.id)
    if (res.data.data?.impact) impact.value = res.data.data.impact
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '归档/删除角色卡失败'
  }
}

function exportCsv() {
  const header = ['角色卡', '当前版本', '音色', '在用镜头', '旧版在用', '状态']
  const rows = filtered.value.map((c) => [
    c.name,
    `v${c.currentVersion?.versionNo ?? '—'}`,
    c.currentVersion?.voiceProfileId ?? '',
    String(c.bindingCount ?? 0),
    String(c.staleBindingCount ?? 0),
    c.status,
  ])
  const csv = [header, ...rows]
    .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n')
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'character-cards.csv'
  a.click()
  URL.revokeObjectURL(url)
}

onMounted(load)
</script>

<template>
  <main class="cc-page" data-testid="character-cards-page">
    <header class="cc-header">
      <div>
        <h1>角色卡管理台</h1>
        <p class="cc-sub">
          共 {{ stats.total }} 张角色卡 · {{ stats.stale }} 处旧版在用 · {{ stats.archived }} 张已归档。
          管理台用于版本链与影响面的批量审计。
        </p>
      </div>
      <div class="cc-header-actions">
        <button type="button" class="cc-btn" data-testid="cc-export" @click="exportCsv">导出清单</button>
        <button type="button" class="cc-btn cc-btn--primary" data-testid="cc-create" @click="openCreate">+ 新建角色卡</button>
      </div>
    </header>

    <div class="cc-toolbar">
      <input
        v-model="keyword"
        type="search"
        class="cc-search"
        data-testid="cc-search"
        placeholder="搜索角色卡名"
      >
    </div>

    <p v-if="loading">加载中…</p>
    <p v-else-if="error" class="cc-error">{{ error }}</p>

    <table class="cc-table" data-testid="cc-table">
      <thead>
        <tr>
          <th>角色卡</th>
          <th>当前版本</th>
          <th>音色</th>
          <th>在用镜头</th>
          <th>旧版在用</th>
          <th>状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="card in filtered" :key="card.id" :data-card-id="card.id">
          <td>
            <span class="cc-avatar">{{ (card.name || '?').slice(0, 1) }}</span>
            <span class="cc-name">{{ card.name }}</span>
            <img
              v-if="card.currentVersion?.turnaroundUrl"
              :src="card.currentVersion.turnaroundUrl"
              :alt="`${card.name} 三视图设定图`"
              class="cc-thumb"
            >
          </td>
          <td class="cc-mono">v{{ card.currentVersion?.versionNo ?? '—' }}</td>
          <td class="cc-mono">{{ card.currentVersion?.voiceProfileId ?? '未绑定' }}</td>
          <td class="cc-mono">{{ card.bindingCount ?? 0 }}</td>
          <td class="cc-mono" :class="{ 'cc-warn': (card.staleBindingCount ?? 0) > 0 }">
            {{ (card.staleBindingCount ?? 0) > 0 ? card.staleBindingCount : '—' }}
          </td>
          <td>
            <span class="cc-status" :class="card.status === 'archived' ? 'is-archived' : 'is-active'">
              {{ card.status === 'archived' ? '已归档' : '生效中' }}
            </span>
          </td>
          <td>
            <div class="cc-row-actions">
              <button type="button" @click="inspect(card)">详情</button>
              <button type="button" @click="openAppend(card)">追加版本</button>
              <button type="button" @click="remove(card)">归档</button>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="!loading && filtered.length === 0" class="cc-empty">没有匹配的角色卡。</p>

    <div class="cc-notice" data-testid="cc-batch-notice">
      <span>批量操作：不提供「一键把旧镜头升级到新版本」——旧镜头永久锁旧版，重跑必须付费生成。</span>
    </div>

    <p v-if="impact" class="cc-impact" data-testid="cc-impact">{{ impact }}</p>

    <section v-if="selected?.versions?.length" class="cc-versions" data-testid="cc-versions">
      <h2>{{ selected.name }} 的版本链</h2>
      <div v-for="v in selected.versions" :key="v.id" class="cc-version">
        <span class="cc-mono">v{{ v.versionNo }} · {{ v.digest }}</span>
        <span class="cc-mono">音色 {{ v.voiceProfileId }}</span>
      </div>
    </section>

    <CharacterCardEditDialog
      :open="dialogOpen"
      :mode="dialogMode"
      :card-name="dialogCard?.name"
      :current-version="dialogCard?.currentVersion"
      :initial-turnaround-url="initialTurnaroundUrl"
      @submit="onEditSubmit"
      @close="dialogOpen = false"
      @open-image-studio="() => {}"
    />
  </main>
</template>

<style scoped>
.cc-page { max-width: 1180px; margin: 0 auto; padding: 24px; color: var(--lnk-text-primary); }
.cc-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.cc-header h1 { font-size: 24px; margin: 0 0 8px; }
.cc-sub { color: var(--lnk-text-secondary); margin: 0; font-size: var(--lnk-text-xs); }
.cc-header-actions { display: flex; gap: 8px; flex-shrink: 0; }
.cc-btn {
  padding: 8px 14px; border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md); background: var(--lnk-surface-raised);
  color: var(--lnk-text-primary); font-size: var(--lnk-text-xs); cursor: pointer;
}
.cc-btn--primary { border-color: var(--lnk-accent); background: var(--lnk-accent); color: var(--lnk-text-on-accent); }
.cc-toolbar { margin: 20px 0 12px; }
.cc-search {
  width: 280px; max-width: 100%; padding: 8px 12px;
  background: var(--lnk-surface-sunken); color: var(--lnk-text-primary);
  border: 1px solid var(--lnk-border-default); border-radius: var(--lnk-radius-md);
}
.cc-table {
  width: 100%; border-collapse: collapse;
  background: var(--lnk-surface-raised); border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-lg); font-size: var(--lnk-text-xs);
}
.cc-table th, .cc-table td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--lnk-border-subtle); }
.cc-table th { color: var(--lnk-text-muted); font-weight: var(--lnk-weight-medium); }
.cc-table tr:last-child td { border-bottom: none; }
.cc-avatar {
  display: inline-grid; place-items: center; width: 26px; height: 26px; margin-right: 8px;
  border-radius: var(--lnk-radius-full); background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text); font-weight: var(--lnk-weight-semibold);
}
.cc-name { font-weight: var(--lnk-weight-medium); }
.cc-thumb { width: 48px; height: 24px; object-fit: contain; margin-left: 10px; vertical-align: middle; border-radius: 4px; }
.cc-mono { font-family: var(--lnk-font-mono); color: var(--lnk-text-secondary); }
.cc-warn { color: var(--lnk-warning); }
.cc-status { padding: 2px 8px; border-radius: var(--lnk-radius-full); font-size: var(--lnk-text-2xs); }
.cc-status.is-active { background: var(--lnk-accent-subtle); color: var(--lnk-accent-text); }
.cc-status.is-archived { background: var(--lnk-warning-bg); color: var(--lnk-warning); }
.cc-row-actions { display: flex; gap: 6px; }
.cc-row-actions button {
  padding: 5px 10px; border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md); background: var(--lnk-surface-base);
  color: var(--lnk-text-primary); cursor: pointer; font-size: var(--lnk-text-2xs);
}
.cc-notice {
  display: flex; justify-content: space-between; align-items: center;
  margin-top: 14px; padding: 10px 14px;
  border: 1px solid var(--lnk-border-default); border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-sunken); color: var(--lnk-text-secondary);
  font-size: var(--lnk-text-2xs);
}
.cc-empty { color: var(--lnk-text-muted); font-size: var(--lnk-text-xs); }
.cc-error { color: var(--lnk-error); font-size: var(--lnk-text-xs); }
.cc-impact {
  margin-top: 14px; padding: 10px 14px;
  background: var(--lnk-surface-sunken); border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md); color: var(--lnk-text-secondary); font-size: var(--lnk-text-xs);
}
.cc-versions { margin-top: 16px; padding: 16px; background: var(--lnk-surface-raised); border: 1px solid var(--lnk-border-default); border-radius: var(--lnk-radius-lg); }
.cc-versions h2 { margin: 0 0 10px; font-size: 15px; }
.cc-version { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid var(--lnk-border-subtle); color: var(--lnk-text-secondary); }
</style>
