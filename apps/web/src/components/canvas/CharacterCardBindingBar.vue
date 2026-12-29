<script setup lang="ts">
import { ref, watch } from 'vue'
import { characterCardsApi, type CharacterCardView } from '@/services/character-cards-api'

const props = defineProps<{ sessionId: string; nodeId?: string }>()

interface BindingFact {
  slot: string
  cardVersionId: string
  cardId: string | null
  cardName: string
  versionNo: number | null
  status: string | null
}

const bindings = ref<BindingFact[]>([])
const cards = ref<CharacterCardView[]>([])
const error = ref('')
const picking = ref(false)

async function refresh() {
  if (!props.sessionId || !props.nodeId) {
    bindings.value = []
    return
  }
  try {
    const [bRes, cRes] = await Promise.all([
      characterCardsApi.nodeBindings(props.sessionId, props.nodeId),
      characterCardsApi.list('active'),
    ])
    bindings.value = bRes.data.data ?? []
    cards.value = cRes.data.data ?? []
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取角色卡绑定失败'
  }
}

async function bind(card: CharacterCardView) {
  if (!props.nodeId || !card.currentVersionId) return
  error.value = ''
  try {
    await characterCardsApi.bind({
      action: 'bind',
      sessionId: props.sessionId,
      nodeId: props.nodeId,
      slot: 'primary',
      cardVersionId: card.currentVersionId,
    })
    picking.value = false
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '绑定角色卡失败'
  }
}

async function unbind(slot: string) {
  if (!props.nodeId) return
  error.value = ''
  try {
    await characterCardsApi.bind({
      action: 'unbind',
      sessionId: props.sessionId,
      nodeId: props.nodeId,
      slot,
    })
    await refresh()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '解锁角色卡失败'
  }
}

watch(() => [props.sessionId, props.nodeId], refresh, { immediate: true })
</script>

<template>
  <div v-if="nodeId" class="ccb-bar">
    <div v-for="b in bindings" :key="b.slot" class="ccb-fact" :data-card-version-id="b.cardVersionId">
      <span>已锁定：{{ b.cardName }} v{{ b.versionNo }} · 三视图设定图 1 张 · 音色已绑定</span>
      <button type="button" @click="picking = true">换卡</button>
      <button type="button" @click="unbind(b.slot)">解锁</button>
    </div>
    <div v-if="bindings.length === 0" class="ccb-empty">
      <span>未锁定角色卡</span>
      <button type="button" @click="picking = true">挂角色卡</button>
    </div>
    <div v-if="picking" class="ccb-picker">
      <p v-for="card in cards" :key="card.id">
        <button type="button" @click="bind(card)">{{ card.name }} · v{{ card.currentVersion?.versionNo ?? '—' }}</button>
      </p>
      <button type="button" @click="picking = false">取消</button>
    </div>
    <p v-if="error" class="ccb-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.ccb-bar { padding: 8px 12px; background: var(--lnk-surface-raised); border: 1px solid var(--lnk-border-default); border-radius: 10px; color: var(--lnk-text-primary); font-size: 13px; }
.ccb-fact, .ccb-empty { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ccb-bar button { background: var(--lnk-accent); color: var(--lnk-text-on-accent); border: none; border-radius: 6px; padding: 4px 10px; cursor: pointer; }
.ccb-picker { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--lnk-border-subtle); }
.ccb-picker p { margin: 4px 0; }
.ccb-error { color: var(--lnk-text-primary); margin: 6px 0 0; }
</style>
