<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { CHAIN_REENTRY_PRECONDITIONS } from '@lnkpi/shared'
import { useCapabilities } from '@/composables/useCapabilities'
import {
  creationChainApi,
  type CreationChainConfirmation,
  type CreationChainExecutionState,
  type CreationChainFormat,
  type CreationChainImpactView,
  type CreationChainStageId,
  type CreationChainStageStatus,
  type CreationChainView,
} from '@/services/creation-chain-api'
import { storiesApi } from '@/services/stories-api'

/**
 * 七步创作链路进度条（P1/P2：S1–S7 全阶段真实状态 + 回溯影响面入口；P3-M1：入口硬分流）。
 *
 * 诚实性纪律：
 * - S1 标「立项确认（可跳过）」（软门，绝不暗示必经审批）；
 * - S4 标「剧本冻结硬门」（hard_freeze，冻结后才允许下游推进）；
 * - S7 标「降级交付：逐镜素材 + timeline 草稿 + 说明单」（hard_execute 且付费），
 *   渲染能力位关闭时明示「未出片」，绝不声称已出片。
 *
 * ⭐ P3-M1 入口硬分流（spec D3/D4/D8）：**无剧情项目（Story）就不给「启动」入口**。
 *   判据 = 「该 session 归属某个 Story 项目」（结构性归属，不是关键词猜测）；
 *   服务端仍是唯一防线，UI 只是不给无效入口。
 *   ⚠️ 门控的是**「启动」按钮 + 篇幅选择器**，不是整条 strip（已有链是剧情链，进度条照常显示）。
 *
 * 移动端不自造 isMobileLayout 分支或 767px 补丁，编排归 MobileCanvasShell（AGENTS.md 移动端规则）；
 * 色值只消费 design-tokens.css 的 L2/L3 令牌（无裸色值、透明度字面量或深色专用类）。
 */
const props = defineProps<{ chainId: string; sessionId: string }>()
const emit = defineEmits<{ 'locate-node': [nodeId: string] }>()
const { videoTimelineRenderEnabled } = useCapabilities()

interface StageMeta {
  stageId: CreationChainStageId
  label: string
  confirmation: CreationChainConfirmation
}

const STAGE_META: readonly StageMeta[] = [
  { stageId: 'S1', label: '立项确认（可跳过）', confirmation: 'soft' },
  { stageId: 'S2', label: '大纲', confirmation: 'none' },
  { stageId: 'S3', label: '分集梗概', confirmation: 'none' },
  { stageId: 'S4', label: '剧本冻结硬门', confirmation: 'hard_freeze' },
  { stageId: 'S5', label: '分镜表（机检）', confirmation: 'none' },
  { stageId: 'S6', label: '交付计划（确定性切片）', confirmation: 'none' },
  { stageId: 'S7', label: '降级交付：逐镜素材 + timeline 草稿 + 说明单', confirmation: 'hard_execute' },
]

const STATUS_LABEL: Record<CreationChainStageStatus, string> = {
  pending: '待开始',
  running: '进行中',
  done: '已完成',
  stale: '需回溯',
  failed: '失败',
}

const STATE_LABEL: Record<CreationChainExecutionState, string> = {
  running: '链路进行中',
  awaiting_user: '等待确认',
  needs_repair: '需修复',
  completed: '链路已结束',
  cancelled: '链路已取消',
}

const chainView = ref<CreationChainView | null>(null)
const loading = ref(false)
const loadError = ref<string | null>(null)
const impactBusy = ref(false)
const impactError = ref<string | null>(null)
const impactPreview = ref<CreationChainImpactView | null>(null)
const impactFromStage = ref<Exclude<CreationChainStageId, 'S7'> | null>(null)

/** 篇幅参数（P3-M1 C5）：闭集二选一，缺省短剧。 */
const selectedFormat = ref<CreationChainFormat>('drama_short')

/**
 * 剧情项目归属判定（P3-M1 C4）：该 session 是否归属某个 Story 项目。
 * - `loading`：判定中（不给入口）；
 * - `ready`：判定完成（`hasStoryProject` 决定是否给入口）；
 * - `error`：判定失败 ⇒ **fail-closed 不给入口**（服务端仍是最终防线）。
 */
type StoryProjectState = 'loading' | 'ready' | 'error'
const storyProjectState = ref<StoryProjectState>('loading')
const hasStoryProject = ref(false)

/** chainId 为空时由 GET 响应给出权威 id；非空时优先用服务端 id。 */
const resolvedChainId = computed(() => chainView.value?.id || props.chainId)
const isTerminal = computed(
  () => chainView.value?.state === 'completed' || chainView.value?.state === 'cancelled',
)
const hasChain = computed(() => chainView.value !== null)
const stateLabel = computed(() => (chainView.value ? STATE_LABEL[chainView.value.state] : '未启动'))
const doneCount = computed(
  () => chainView.value?.stages.filter((s) => s.status === 'done').length ?? 0,
)
const needsGateConfirm = computed(
  () => chainView.value?.state === 'awaiting_user'
    && (chainView.value.currentStage === 'S4' || chainView.value.currentStage === 'S7'),
)

/** 渲染能力位（服务端单一来源 `isVideoTimelineRenderEnabled` 下发）：关闭 ⇒ 不得暗示已出片。 */
const renderEnabled = computed(() => videoTimelineRenderEnabled.value)
const s7DeliveryHint = computed(() =>
  renderEnabled.value
    ? '渲染已启用 · 确认后可交付成片节点'
    : '渲染开关未启用 · 仅交付逐镜素材 + timeline 草稿 + 说明单（未出片）',
)

const stageRows = computed(() =>
  STAGE_META.map((meta) => {
    const fact = chainView.value?.stages.find((s) => s.stageId === meta.stageId)
    return {
      ...meta,
      status: fact?.status ?? 'pending',
      artifactNodeId: fact?.artifactNodeId,
      artifactNodeIds: fact?.artifactNodeIds ?? [],
      isCurrent: chainView.value?.currentStage === meta.stageId,
      canPreviewImpact: meta.stageId !== 'S7',
    }
  }),
)

/**
 * 「启动」入口的门控（P3-M1 C4）：**只有归属剧情项目（Story）的画布**才给启动入口与篇幅选择器。
 * fail-closed：判定未完成或失败都不给入口（服务端仍是唯一防线）。
 */
const canStart = computed(() => storyProjectState.value === 'ready' && hasStoryProject.value)

/** 默认只读：无链时不建链，由用户显式点击「启动剧情七步链路」才传 create=true。 */
async function load() {
  if (!props.sessionId) {
    // 无会话 ⇒ 无入口（**不谎报「加载中」**，也不给无效按钮）。
    chainView.value = null
    storyProjectState.value = 'ready'
    hasStoryProject.value = false
    return
  }
  loading.value = true
  loadError.value = null
  try {
    const { data } = await creationChainApi.get(props.sessionId)
    chainView.value = data
    impactPreview.value = null
    impactFromStage.value = null
    impactError.value = null
    // 只有「准备给启动入口」时才需要判定剧情项目归属 ⇒ 有链时不发这轮查询。
    if (!data) await loadStoryProject()
  } catch {
    chainView.value = null
    loadError.value = '链路状态加载失败'
  } finally {
    loading.value = false
  }
}

/**
 * 判定当前 session 是否归属某个剧情项目（P3-M1 C4 的机器判据）。
 *
 * ⚠️ 复用既有只读端点 `storiesApi.list()`（= `GET /api/stories`），按 `sessionId` 匹配：
 *   本仓**没有** session→story 的现成映射（`useProjectWorkspace` 管的是画布项目，不是 Story）；
 *   `GET /api/stories/:id` 又要先知道 storyId ⇒ 列表端点是唯一零新增后端接口的读法。
 */
async function loadStoryProject() {
  storyProjectState.value = 'loading'
  try {
    const { data } = await storiesApi.list()
    const list = data?.data ?? []
    hasStoryProject.value = list.some((s) => s.sessionId === props.sessionId)
    storyProjectState.value = 'ready'
  } catch {
    // fail-closed：判定失败时不给无效入口（服务端仍会拒绝建链）。
    hasStoryProject.value = false
    storyProjectState.value = 'error'
  }
}

async function startChain() {
  if (!props.sessionId || loading.value) return
  loading.value = true
  loadError.value = null
  try {
    const { data } = await creationChainApi.get(props.sessionId, {
      create: true,
      format: selectedFormat.value,
    })
    chainView.value = data
    impactPreview.value = null
    impactError.value = null
  } catch {
    chainView.value = null
    loadError.value = '启动剧情七步链路失败'
  } finally {
    loading.value = false
  }
}

/** 仅调用只读 preview，绝不写库；用户再显式点击「确认执行回溯」才调 confirmImpact。 */
async function previewImpact(stageId: Exclude<CreationChainStageId, 'S7'>) {
  if (isTerminal.value || !resolvedChainId.value) return
  impactBusy.value = true
  impactError.value = null
  try {
    const { data } = await creationChainApi.previewImpact(resolvedChainId.value, stageId)
    impactFromStage.value = stageId
    impactPreview.value = data
  } catch {
    impactPreview.value = null
    impactFromStage.value = null
    impactError.value = '回溯影响面预览失败'
  } finally {
    impactBusy.value = false
  }
}

async function confirmImpact() {
  if (!impactFromStage.value || !resolvedChainId.value || impactBusy.value) return
  impactBusy.value = true
  impactError.value = null
  try {
    // 重入证据键 = **前置条件名**（D-R1），不是动作 kind；取值来自 shared 闭集。
    // `awaiting_user` 与 `needs_repair` 两种状态都带证据（needs_repair 必须有重入路径）。
    const state = chainView.value?.state
    const evidence = state === 'awaiting_user' || state === 'needs_repair'
      ? CHAIN_REENTRY_PRECONDITIONS[0]
      : undefined
    await creationChainApi.confirmImpact(resolvedChainId.value, impactFromStage.value, evidence)
    impactPreview.value = null
    impactFromStage.value = null
    await load()
  } catch {
    impactError.value = '确认执行回溯失败'
  } finally {
    impactBusy.value = false
  }
}

async function confirmHardGate() {
  if (!resolvedChainId.value || !chainView.value) return
  const stageId = chainView.value.currentStage
  if (stageId !== 'S4' && stageId !== 'S7') return
  impactBusy.value = true
  impactError.value = null
  try {
    await creationChainApi.confirmStage(resolvedChainId.value, stageId)
    await load()
  } catch {
    impactError.value = stageId === 'S4' ? '剧本冻结尚未批准，无法确认' : '执行确认失败'
  } finally {
    impactBusy.value = false
  }
}

function locate(nodeId?: string) {
  if (!nodeId) return
  emit('locate-node', nodeId)
}

onMounted(() => {
  void load()
})

watch(() => props.sessionId, () => {
  // 换会话 ⇒ 剧情项目归属判定作废重来（fail-closed：先关掉入口）。
  storyProjectState.value = 'loading'
  hasStoryProject.value = false
  void load()
})
</script>

<template>
  <section class="creation-chain-strip" data-testid="creation-chain-strip" aria-label="七步创作链路进度">
    <header class="creation-chain-strip__head">
      <span class="creation-chain-strip__brand">创作链路</span>
      <span v-if="chainView" class="creation-chain-strip__state" data-testid="creation-chain-state">
        {{ stateLabel }} · 当前 {{ chainView.currentStage }} · 已完成 {{ doneCount }}/7
      </span>
      <button
        v-if="loadError"
        type="button"
        class="creation-chain-strip__link"
        @click="load"
      >{{ loadError }}，重试</button>
      <span v-else-if="loading || (!hasChain && storyProjectState === 'loading')" class="creation-chain-strip__muted">加载中…</span>
      <template v-else-if="!hasChain">
        <!-- P3-M1 C5：篇幅参数二选一（闭集，缺省短剧）；仅剧情项目可见（C4）。 -->
        <label v-if="canStart" class="creation-chain-strip__format">
          <span class="creation-chain-strip__muted">篇幅</span>
          <select
            v-model="selectedFormat"
            class="creation-chain-strip__select"
            data-testid="creation-chain-format"
          >
            <option value="drama_short">短剧</option>
            <option value="drama_long">长剧集</option>
          </select>
        </label>
        <!-- P3-M1 C4：无剧情项目 ⇒ 不渲染启动入口（服务端仍是最终防线）。 -->
        <button
          v-if="canStart"
          type="button"
          class="creation-chain-strip__link"
          data-testid="creation-chain-start"
          @click="startChain"
        >启动剧情七步链路</button>
        <button
          v-else-if="storyProjectState === 'error'"
          type="button"
          class="creation-chain-strip__link"
          data-testid="creation-chain-story-retry"
          @click="loadStoryProject"
        >剧情项目状态加载失败，重试</button>
        <span
          v-else
          class="creation-chain-strip__muted"
          data-testid="creation-chain-no-story"
        >仅剧情项目可启动七步链路</span>
      </template>
    </header>

    <p v-if="needsGateConfirm" class="creation-chain-strip__preview" data-testid="creation-chain-gate-confirm">
      {{ chainView?.currentStage === 'S4' ? '剧本冻结硬门需确认（S4）' : '执行/渲染硬门需确认（S7）' }}
      <button
        type="button"
        class="creation-chain-strip__link"
        :disabled="impactBusy"
        @click="confirmHardGate"
      >确认硬门</button>
    </p>

    <ol class="creation-chain-strip__steps">
      <li
        v-for="stage in stageRows"
        :key="stage.stageId"
        class="creation-chain-strip__step"
        :class="{
          'is-current': stage.isCurrent,
          'is-done': stage.status === 'done',
          'is-stale': stage.status === 'stale',
          'is-failed': stage.status === 'failed',
        }"
        :data-stage-id="stage.stageId"
        :data-status="stage.status"
        :data-confirmation="stage.confirmation"
        data-testid="creation-chain-step"
      >
        <span class="creation-chain-strip__stage-id">{{ stage.stageId }}</span>
        <span class="creation-chain-strip__label">{{ stage.label }}</span>
        <span class="creation-chain-strip__status">
          {{ STATUS_LABEL[stage.status] }}
        </span>
        <span
          v-if="stage.stageId === 'S7'"
          class="creation-chain-strip__status"
          data-testid="creation-chain-s7-hint"
        >{{ s7DeliveryHint }}</span>
        <button
          v-if="stage.artifactNodeId"
          type="button"
          class="creation-chain-strip__link"
          :data-locate-node-id="stage.artifactNodeId"
          @click="locate(stage.artifactNodeId)"
        >定位产物</button>
        <button
          v-for="nodeId in stage.artifactNodeIds"
          :key="nodeId"
          type="button"
          class="creation-chain-strip__link"
          :data-locate-node-id="nodeId"
          @click="locate(nodeId)"
        >定位产物 {{ nodeId }}</button>
        <button
          v-if="stage.canPreviewImpact && resolvedChainId"
          type="button"
          class="creation-chain-strip__link"
          :disabled="impactBusy || isTerminal"
          :data-impact-from="stage.stageId"
          @click="previewImpact(stage.stageId as Exclude<CreationChainStageId, 'S7'>)"
        >回溯影响面</button>
      </li>
    </ol>

    <p v-if="impactError" class="creation-chain-strip__error" role="alert">{{ impactError }}</p>
    <div v-if="impactPreview" class="creation-chain-strip__preview" data-testid="creation-chain-impact-preview">
      <p>
        回溯影响面：受影响阶段 {{ impactPreview.affectedStages.join('、') || '无' }}
        ｜ 自动重跑 {{ impactPreview.autoRerunStages.join('、') || '无' }}
        ｜ 需人工确认 {{ impactPreview.manualConfirmStages.join('、') || '无' }}
        ｜ {{ impactPreview.requireReconfirm ? '需重新确认冻结/交付' : '无需重新确认' }}
      </p>
      <p v-if="impactPreview.affectedNodeIds.length">
        受影响产物节点：{{ impactPreview.affectedNodeIds.join('、') }}
      </p>
      <button
        type="button"
        class="creation-chain-strip__link"
        data-testid="creation-chain-impact-confirm"
        :disabled="impactBusy"
        @click="confirmImpact"
      >确认执行回溯</button>
    </div>
  </section>
</template>

<style scoped>
.creation-chain-strip {
  position: relative;
  z-index: var(--lnk-z-canvas-ui);
  margin: var(--lnk-space-2) var(--lnk-space-4);
  padding: var(--lnk-space-2) var(--lnk-space-3);
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-lg);
  background: var(--lnk-surface-raised);
  box-shadow: var(--lnk-shadow-sm);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-xs);
  line-height: var(--lnk-lh-xs);
}

.creation-chain-strip__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lnk-space-2);
  margin-bottom: var(--lnk-space-2);
}

.creation-chain-strip__brand {
  font-weight: var(--lnk-weight-semibold);
  color: var(--lnk-text-primary);
}

.creation-chain-strip__state {
  color: var(--lnk-text-secondary);
}

.creation-chain-strip__muted {
  color: var(--lnk-text-muted);
}

/* P3-M1：篇幅参数二选一（篇幅 = 闭集参数，不是题材策略）。 */
.creation-chain-strip__format {
  display: inline-flex;
  align-items: center;
  gap: var(--lnk-space-1);
  font-size: var(--lnk-text-2xs);
  line-height: var(--lnk-lh-2xs);
}

.creation-chain-strip__select {
  min-height: var(--lnk-control-sm);
  padding: 0 var(--lnk-space-1);
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-sm);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-2xs);
  line-height: var(--lnk-lh-2xs);
  cursor: pointer;
}

.creation-chain-strip__steps {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lnk-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.creation-chain-strip__step {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lnk-space-1);
  min-height: var(--lnk-control-sm);
  padding: var(--lnk-space-1) var(--lnk-space-2);
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-base);
}

.creation-chain-strip__step.is-current {
  border-color: var(--lnk-accent-border);
  background: var(--lnk-accent-subtle);
}

.creation-chain-strip__step.is-done {
  border-color: var(--lnk-success-border);
  background: var(--lnk-success-bg);
}

.creation-chain-strip__step.is-stale {
  border-color: var(--lnk-warning-border);
  background: var(--lnk-warning-bg);
}

.creation-chain-strip__step.is-failed {
  border-color: var(--lnk-error-border);
  background: var(--lnk-error-bg);
}

.creation-chain-strip__stage-id {
  color: var(--lnk-accent-text);
  font-weight: var(--lnk-weight-semibold);
  font-family: var(--lnk-font-mono);
}

.creation-chain-strip__label {
  color: var(--lnk-text-primary);
}

.creation-chain-strip__status {
  color: var(--lnk-text-secondary);
  font-size: var(--lnk-text-2xs);
  line-height: var(--lnk-lh-2xs);
}

.creation-chain-strip__link {
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-sm);
  padding: 0 var(--lnk-space-1);
  min-height: var(--lnk-control-sm);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-accent-text);
  font-size: var(--lnk-text-2xs);
  line-height: var(--lnk-lh-2xs);
  cursor: pointer;
}

.creation-chain-strip__link:hover:not(:disabled) {
  background: var(--lnk-hover-overlay);
}

.creation-chain-strip__link:disabled {
  color: var(--lnk-text-disabled);
  cursor: not-allowed;
}

.creation-chain-strip__link:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 2px;
}

.creation-chain-strip__error {
  margin: var(--lnk-space-2) 0 0;
  color: var(--lnk-error);
}

.creation-chain-strip__preview {
  margin: var(--lnk-space-2) 0 0;
  color: var(--lnk-text-secondary);
}

.creation-chain-strip__preview p {
  margin: 0 0 var(--lnk-space-1);
}
</style>
