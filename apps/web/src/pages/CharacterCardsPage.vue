<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { characterCardsApi, type CharacterCardView } from '@/services/character-cards-api'

const cards = ref<CharacterCardView[]>([])
const selected = ref<CharacterCardView | null>(null)
const impact = ref('')
const error = ref('')
const loading = ref(false)

// 新建/编辑表单：单张四格三视图合成图 URL + 一个音色 profileId
const form = ref({ name: '', turnaroundUrl: '', anchorPhrase: '', voiceProfileId: '' })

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

async function submit() {
  error.value = ''
  const snapshot = {
    turnaroundUrl: form.value.turnaroundUrl.trim(),
    anchorPhrase: form.value.anchorPhrase.trim(),
    immutableTraits: {},
    voiceProfileId: form.value.voiceProfileId.trim(),
  }
  try {
    if (selected.value && editingVersion.value) {
      await characterCardsApi.update(selected.value.id, { snapshot })
    } else {
      await characterCardsApi.create({ name: form.value.name.trim(), snapshot })
    }
    form.value = { name: '', turnaroundUrl: '', anchorPhrase: '', voiceProfileId: '' }
    editingVersion.value = false
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存角色卡失败'
  }
}

const editingVersion = ref(false)

function startVersionEdit(card: CharacterCardView) {
  selected.value = card
  editingVersion.value = true
  form.value = {
    name: card.name,
    turnaroundUrl: card.currentVersion?.turnaroundUrl ?? '',
    anchorPhrase: card.currentVersion?.anchorPhrase ?? '',
    voiceProfileId: card.currentVersion?.voiceProfileId ?? '',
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

onMounted(load)
</script>

<template>
  <main class="cc-page">
    <header class="cc-header">
      <h1>角色卡库</h1>
      <p class="cc-sub">一张四格三视图设定图 + 一个音色 = 一个可锁定角色身份。旧绑定永久保留原版本，不自动标记过期、不自动重跑付费生成。</p>
    </header>

    <section class="cc-form">
      <h2>{{ editingVersion ? '追加新版本' : '新建角色卡' }}</h2>
      <div class="cc-grid">
        <label>角色名<input v-model="form.name" :disabled="editingVersion" placeholder="如：林晚" /></label>
        <label>音色 profileId<input v-model="form.voiceProfileId" placeholder="VoiceStudio 已登记 profileId" /></label>
        <label>三视图设定图 URL<input v-model="form.turnaroundUrl" placeholder="https://… 单张四格横排图" /></label>
        <label>锚定短语（不少于 50 字，整串不可拆）
          <textarea v-model="form.anchorPhrase" rows="3" placeholder="完整描述发型、标志特征、服装与气质" />
        </label>
      </div>
      <div class="cc-actions">
        <button type="button" @click="submit">保存</button>
        <button v-if="editingVersion" type="button" @click="editingVersion = false; form = { name: '', turnaroundUrl: '', anchorPhrase: '', voiceProfileId: '' }">取消</button>
      </div>
      <p v-if="error" class="cc-error">{{ error }}</p>
    </section>

    <section class="cc-list">
      <p v-if="loading">加载中…</p>
      <p v-else-if="cards.length === 0">还没有角色卡。</p>
      <article v-for="card in cards" :key="card.id" class="cc-card">
        <img v-if="card.currentVersion?.turnaroundUrl" :src="card.currentVersion.turnaroundUrl" :alt="`${card.name} 三视图设定图`" class="cc-thumb" />
        <div class="cc-meta">
          <h3>{{ card.name }} <span class="cc-status">{{ card.status }}</span></h3>
          <p>当前版本：{{ card.currentVersion?.versionNo ?? '—' }} · 音色：{{ card.currentVersion?.voiceProfileId ?? '未绑定' }}</p>
          <p class="cc-anchor">{{ card.currentVersion?.anchorPhrase }}</p>
          <div class="cc-actions">
            <button type="button" @click="inspect(card)">版本与影响面</button>
            <button type="button" @click="startVersionEdit(card)">追加新版本</button>
            <button type="button" @click="remove(card)">归档/删除</button>
          </div>
        </div>
      </article>
      <p v-if="impact" class="cc-impact">{{ impact }}</p>
      <section v-if="selected?.versions?.length" class="cc-versions">
        <h2>{{ selected.name }} 的版本链</h2>
        <div v-for="v in selected.versions" :key="v.id" class="cc-version">
          <span>v{{ v.versionNo }} · {{ v.digest }}</span>
          <span>音色 {{ v.voiceProfileId }}</span>
        </div>
      </section>
    </section>
  </main>
</template>

<style scoped>
.cc-page { max-width: 1080px; margin: 0 auto; padding: 24px; color: var(--lnk-text-primary); }
.cc-header h1 { font-size: 24px; margin: 0 0 8px; }
.cc-sub { color: var(--lnk-text-secondary); margin: 0 0 24px; }
.cc-form, .cc-card, .cc-versions { background: var(--lnk-surface-raised); border: 1px solid var(--lnk-border-default); border-radius: 12px; padding: 16px; margin-bottom: 16px; }
.cc-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
.cc-grid label { display: flex; flex-direction: column; gap: 6px; color: var(--lnk-text-secondary); font-size: 13px; }
.cc-grid input, .cc-grid textarea { background: var(--lnk-surface-sunken); color: var(--lnk-text-primary); border: 1px solid var(--lnk-border-default); border-radius: 8px; padding: 8px; }
.cc-actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.cc-actions button { background: var(--lnk-accent); color: var(--lnk-text-on-accent); border: none; border-radius: 8px; padding: 8px 14px; cursor: pointer; }
.cc-error { color: var(--lnk-text-primary); background: var(--lnk-surface-sunken); padding: 8px; border-radius: 8px; }
.cc-card { display: flex; gap: 16px; align-items: flex-start; }
.cc-thumb { width: 240px; max-width: 100%; border-radius: 8px; border: 1px solid var(--lnk-border-subtle); }
.cc-meta { flex: 1; min-width: 0; }
.cc-meta h3 { margin: 0 0 6px; }
.cc-status { font-size: 12px; color: var(--lnk-text-muted); }
.cc-anchor { color: var(--lnk-text-muted); font-size: 12px; word-break: break-word; }
.cc-impact { background: var(--lnk-surface-sunken); border: 1px solid var(--lnk-border-default); border-radius: 8px; padding: 10px; color: var(--lnk-text-secondary); }
.cc-version { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid var(--lnk-border-subtle); color: var(--lnk-text-secondary); }
</style>
