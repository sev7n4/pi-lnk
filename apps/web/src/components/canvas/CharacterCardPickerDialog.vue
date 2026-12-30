<script setup lang="ts">
/**
 * 角色卡选择器（画布「添加节点 → 角色卡」用）。
 *
 * ⭐ 角色卡是 **user 级资产**，复合节点只是它��画布上的投影：
 * 节点创建时**定格**当时的版本（`characterCardVersionId`）⇒ 之后角色卡更新
 * 不会让既有节点漂移。见 spec 2026-12-30-character-card-canvas-lock-edge-design.md §2.3。
 */
import { ref, watch } from 'vue'
import { characterCardsApi, type CharacterCardView } from '@/services/character-cards-api'
import { resolveMediaUrl } from '@/services/api-base'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  pick: [card: CharacterCardView]
}>()

const cards = ref<CharacterCardView[]>([])
const loading = ref(false)
const error = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await characterCardsApi.list('active')
    cards.value = res.data.data ?? []
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取角色卡失败'
    cards.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) void load()
  },
  { immediate: true },
)

function close() {
  emit('update:modelValue', false)
}

function pick(card: CharacterCardView) {
  emit('pick', card)
  close()
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    title="选择角色卡"
    width="520px"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <p v-if="loading" class="ccp-hint">正在读取角色卡…</p>
    <p v-else-if="error" class="ccp-hint ccp-error">{{ error }}</p>
    <p v-else-if="cards.length === 0" class="ccp-hint">
      还没有可用角色卡。可先在「角色卡」管理页创建，或让 Agent 帮你生成一张。
    </p>
    <ul v-else class="ccp-list">
      <li v-for="card in cards" :key="card.id">
        <button type="button" class="ccp-item" @click="pick(card)">
          <span class="ccp-thumb">
            <img
              v-if="card.currentVersion?.turnaroundUrl"
              :src="resolveMediaUrl(card.currentVersion.turnaroundUrl)"
              alt=""
            >
          </span>
          <span class="ccp-meta">
            <span class="ccp-name">{{ card.name }}</span>
            <span class="ccp-sub">
              v{{ card.currentVersion?.versionNo ?? '—' }}
              <template v-if="card.alias"> · {{ card.alias }}</template>
            </span>
          </span>
        </button>
      </li>
    </ul>
    <template #footer>
      <button type="button" class="ccp-cancel" @click="close">取消</button>
    </template>
  </ElDialog>
</template>

<style scoped>
.ccp-hint {
  margin: 0;
  padding: 12px 0;
  font-size: 13px;
  color: var(--lnk-text-secondary);
}
.ccp-error {
  color: var(--lnk-danger-text, var(--lnk-text-primary));
}
.ccp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 420px;
  overflow-y: auto;
}
.ccp-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 6px;
  border-radius: var(--lnk-radius-md);
  border: 1px solid var(--lnk-border-default);
  background: var(--lnk-surface-base);
  cursor: pointer;
  text-align: left;
}
.ccp-item:hover {
  border-color: var(--lnk-accent-border);
  background: var(--lnk-accent-subtle);
}
.ccp-thumb {
  width: 64px;
  height: 32px;
  flex: 0 0 64px;
  border-radius: var(--lnk-radius-sm);
  overflow: hidden;
  background: var(--lnk-surface-sunken);
}
.ccp-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.ccp-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ccp-name {
  font-size: 13px;
  color: var(--lnk-text-primary);
}
.ccp-sub {
  font-size: 11px;
  color: var(--lnk-text-muted);
}
.ccp-cancel {
  height: 30px;
  padding: 0 14px;
  border-radius: var(--lnk-radius-sm);
  border: 1px solid var(--lnk-border-default);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  cursor: pointer;
}
</style>
