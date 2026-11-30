<script setup lang="ts">
/**
 * 连接器面板（mcp-connector Task 6）：平台预置 connector 的启用/停用入口。
 * 数据与动作来自 useConnectorStore（服务端用户 API），status 为单一真相：
 * 非 ready 显示「启用」（grant），ready 显示「停用」（revoke）。
 * open=false 整体不渲染（PC 由 AgentSideRail 入口按钮驱动，移动端壳层以 MobileSheet 承载）。
 * grant/revoke 失败行内提示（fix round 1）：不再静默 / unhandled rejection；
 * 请求期间禁用对应按钮防双击。
 */
import { onMounted, ref } from 'vue'
import type { ConnectorSummary } from '@lnkpi/shared'
import { useConnectorStore } from '../../stores/connectors'

const props = defineProps<{ open: boolean; sessionId: string }>()
const emit = defineEmits<{ close: [] }>()
const store = useConnectorStore()
/** in-flight 行（防双击）：同一时刻只允许一个启用/停用请求 */
const busyId = ref<string | null>(null)
const errorText = ref('')
// M4：初次加载失败必须行内报错（复用 errorText 通道），不得伪装成空目录。
// #1046：load 带当前会话 id——grant/revoke 是会话级操作，状态展示必须同维度，
// 否则其它会话的 grant 会污染本会话面板（显示停用且无法启用）。
onMounted(async () => {
  try {
    await store.load(props.sessionId)
  } catch (err) {
    errorText.value = err instanceof Error && err.message ? err.message : '连接器列表加载失败，请稍后再试'
  }
})

async function onToggle(item: ConnectorSummary) {
  if (busyId.value) return
  busyId.value = item.id
  errorText.value = ''
  try {
    if (item.status !== 'ready') await store.grant(item.id, props.sessionId)
    else await store.revoke(item.id, props.sessionId)
  } catch (err) {
    errorText.value = err instanceof Error && err.message ? err.message : '操作失败，请稍后再试'
  } finally {
    busyId.value = null
  }
}
</script>

<template>
  <div v-if="open" class="connector-sheet" data-testid="connector-sheet">
    <header class="sheet-head">
      <h3 class="sheet-title">连接器</h3>
      <button type="button" class="sheet-close" data-testid="close-connector-sheet" aria-label="关闭" @click="emit('close')">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12" stroke-linecap="round" />
        </svg>
      </button>
    </header>
    <p v-if="errorText" class="sheet-error" data-testid="connector-action-error" role="alert">{{ errorText }}</p>
    <div v-if="!store.items.length" class="sheet-empty">暂无可用连接器</div>
    <div v-for="item in store.items" :key="item.id" class="connector-row">
      <div class="row-main">
        <span class="row-label font-medium">{{ item.label }}</span>
        <span class="row-desc text-xs opacity-60">{{ item.description }}</span>
      </div>
      <button
        v-if="item.status !== 'ready'"
        type="button"
        class="row-action"
        :data-testid="`grant-${item.id}`"
        :disabled="busyId === item.id"
        @click="onToggle(item)"
      >启用</button>
      <button
        v-else
        type="button"
        class="row-action is-active"
        :data-testid="`revoke-${item.id}`"
        :disabled="busyId === item.id"
        @click="onToggle(item)"
      >停用</button>
    </div>
  </div>
</template>

<style scoped>
.connector-sheet {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
}

.sheet-title {
  margin: 0;
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-base, 14px);
  font-weight: 600;
}

.sheet-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--lnk-text-muted);
  cursor: pointer;
}

.sheet-error {
  margin: 0 16px 4px;
  color: var(--lnk-error);
  font-size: var(--lnk-text-xs);
}

.sheet-empty {
  padding: 24px 16px;
  color: var(--lnk-text-muted);
  font-size: var(--lnk-text-sm);
  text-align: center;
}

.connector-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 12px;
  padding: 12px 4px;
  border-top: 1px solid var(--lnk-border-subtle);
}

.row-main {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
}

.row-label {
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-sm);
}

.row-desc {
  color: var(--lnk-text-muted);
}

.row-action {
  flex: 0 0 auto;
  border: none;
  border-radius: 999px;
  padding: 6px 14px;
  background: var(--lnk-accent);
  color: var(--lnk-text-on-accent);
  font-size: var(--lnk-text-xs);
  cursor: pointer;
}

.row-action.is-active {
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
}

.row-action:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
