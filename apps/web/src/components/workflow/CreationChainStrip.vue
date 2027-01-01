<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { CHAIN_REENTRY_PRECONDITIONS } from '@lnkpi/shared'
import { useCapabilities } from '@/composables/useCapabilities'
import {
  creationChainApi,
  isCanvasNodeAnchorId,
  type CreationChainConfirmation,
  type CreationChainExecutionState,
  type CreationChainImpactView,
  type CreationChainStageId,
  type CreationChainStageStatus,
  type CreationChainView,
} from '@/services/creation-chain-api'

/**
 * 七步创作链路进度条（P1/P2：S1–S7 全阶段真实状态 + 回溯影响面入口；P3-M1：入口硬分流）。
 *
 * 诚实性纪律：
 * - S1 标「立项确认（可跳过）」（软门，绝不暗示必经审批）；
 * - S4 标「剧本冻结硬门」（hard_freeze，冻结后才允许下游推进）；
 * - S7 标「降级交付：逐镜素材 + timeline 草稿 + 说明单」（hard_execute 且付费），
 *   渲染能力位关闭时明示「未出片」，绝不声称已出片。
 *
 * ⭐ 2026-12-29 用户裁决：**撤掉一切起步链路 UI**（篇幅下拉 + 启动按钮），画布零新增入口。
 *   链改由 skill 参数卡的 `format` 结构化回答在服务端自动建立；
 *   本组件**只在真的有链（或加载失败）时渲染**，只读 GET、绝不 create=true。
 *   ⇒ 画布只放产出物，不承载「启动链路」这种过程性控件。
 *
 * 移动端不自造 isMobileLayout 分支或 767px 补丁，编排归 MobileCanvasShell（AGENTS.md 移动端规则）；
 * 色值只消费 design-tokens.css 的 L2/L3 令牌（无裸色值、透明度字面量或深色专用类）。
 *
 * ⭐ P3-D16（S1 建链即完成）：「定位产物」按钮**只对真实画布节点 id 渲染**。
 *   S1 的产出是 **Story 行**（不是画布节点）⇒ 服务端把该阶段的**产物类型名**写进了
 *   `stages[].artifactNodeId` ⇒ 照单渲染就是**死链**（点了定位不到任何节点）。
 *   判据 = 服务端下发的**计划契约**（`plan.stages[].outputAnchor/inputAnchor` 组成的产物类型名词表），
 *   **不是**硬编码 `'story_row'` 字面量；S2–S7 的定位入口行为一字未改。
 */
const props = defineProps<{ chainId: string; sessionId: string }>()
const emit = defineEmits<{ 'locate-node': [nodeId: string]; 'edit-storyboard': [nodeId: string] }>()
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
/** 集内回溯模式（P2-a spec D8）：S3/S4 行可按集预览/确认；整段入口保持默认不变。 */
const episodeMode = ref(false)
const episodeInput = ref<number | null>(null)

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

const stageRows = computed(() => {
  // ⭐ P3-D16：「定位产物」只对**真实画布节点 id** 渲染。
  //   S1 的产出是 **Story 行**（不是画布节点）⇒ 服务端把该阶段的**产物类型名**写进了
  //   `artifactNodeId` ⇒ 若照单渲染就是一个指向不存在节点的**死链**（点了定位不到任何东西）。
  //   判据 = 服务端下发的**计划契约**（产物类型名词表）⇒ 不是硬编码字面量。
  const plan = chainView.value?.plan
  return STAGE_META.map((meta) => {
    const fact = chainView.value?.stages.find((s) => s.stageId === meta.stageId)
    return {
      ...meta,
      status: fact?.status ?? 'pending',
      artifactNodeId: isCanvasNodeAnchorId(plan, fact?.artifactNodeId) ? fact?.artifactNodeId : undefined,
      artifactNodeIds: (fact?.artifactNodeIds ?? []).filter((id) => isCanvasNodeAnchorId(plan, id)),
      isCurrent: chainView.value?.currentStage === meta.stageId,
      canPreviewImpact: meta.stageId !== 'S7',
    }
  })
})

/** 只在真的有链（或加载失败）时渲染：绝不在画布上渲染任何起步链路控件。 */
const stripVisible = computed(() => hasChain.value || loadError.value !== null)

/** 只读 GET：绝不传 create=true（建链由服务端参数卡回答自动触发）。 */
async function load() {
  if (!props.sessionId) {
    chainView.value = null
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
  } catch {
    chainView.value = null
    loadError.value = '链路状态加载失败'
  } finally {
    loading.value = false
  }
}

/** 当前阶段的精确原因（服务端下发的阶段 detail），避免用户只看到「需修复」三个字。 */
const stageReasonLabel = computed(() => {
  const stage = chainView.value?.stages.find((s) => s.stageId === chainView.value?.currentStage)
  const reason = stage?.detail
  if (!reason) return ''
  const REASON_TEXT: Record<string, string> = {
    stage_artifact_stalled: '等待产物超时已交回，产物到位后自动继续',
    stage_artifact_timeout: '等待产物超时（旧链），产物到位后自动继续',
    script_not_frozen: '剧本尚未冻结',
    script_modified_after_freeze: '剧本冻结后被改动',
    script_freeze_required: '需确认剧本冻结',
    script_finalize_pending: '已确认冻结，等待定稿逐集写入',
    episode_sequence_gap: '分集产物集号不连续（缺少中间集或未从 EP01 起）',
    episode_duplicate: '分集产物存在重复集号',
    episode_exceeds_expected: '分集产物集号超出设定集数',
    execution_confirm_required: '需确认执行交付',
    canvas_snapshot_unavailable: '画布快照暂不可用',
  }
  return REASON_TEXT[reason] ?? reason
})

/** 仅调用只读 preview，绝不写库；用户再显式点击「确认执行回溯」才调 confirmImpact。 */
async function previewImpact(stageId: Exclude<CreationChainStageId, 'S7'>) {
  if (isTerminal.value || !resolvedChainId.value) return
  impactBusy.value = true
  impactError.value = null
  episodeMode.value = false
  episodeInput.value = null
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

/** 逐集层阶段闭集来自 shared（S3/S4/S5——P2-b 扩 S5），不在此重写。 */
function isPerEpisodeStage(stageId: CreationChainStageId) {
  return stageId === 'S3' || stageId === 'S4' || stageId === 'S5'
}

/** 打开集内回溯面板（只选模式，不发请求；预览/确认都在面板里显式点击）。 */
function openEpisodeImpact(stageId: Exclude<CreationChainStageId, 'S7'>) {
  if (isTerminal.value || !resolvedChainId.value) return
  impactFromStage.value = stageId
  impactPreview.value = null
  impactError.value = null
  episodeMode.value = true
  episodeInput.value = null
}

/** 集内只读预览：只列该集节点 + 下游整段披露；确认仍需用户显式点击。 */
async function previewEpisodeImpact() {
  const stageId = impactFromStage.value
  const episode = episodeInput.value
  if (!stageId || !resolvedChainId.value || impactBusy.value || episode == null || episode < 1) return
  impactBusy.value = true
  impactError.value = null
  try {
    const { data } = await creationChainApi.previewImpact(resolvedChainId.value, stageId, episode)
    impactPreview.value = data
  } catch {
    impactPreview.value = null
    impactError.value = '按集影响面预览失败（检查集号是否在 1..总集数、该集是否已产出）'
  } finally {
    impactBusy.value = false
  }
}

async function confirmImpact() {
  if (!impactFromStage.value || !resolvedChainId.value || impactBusy.value) return
  const episode = episodeMode.value ? (episodeInput.value ?? undefined) : undefined
  impactBusy.value = true
  impactError.value = null
  try {
    // 重入证据键 = **前置条件名**（D-R1），不是动作 kind；取值来自 shared 闭集。
    // `awaiting_user` 与 `needs_repair` 两种状态都带证据（needs_repair 必须有重入路径）。
    const state = chainView.value?.state
    const evidence = state === 'awaiting_user' || state === 'needs_repair'
      ? CHAIN_REENTRY_PRECONDITIONS[0]
      : undefined
    await creationChainApi.confirmImpact(resolvedChainId.value, impactFromStage.value, evidence, episode)
    impactPreview.value = null
    impactFromStage.value = null
    episodeMode.value = false
    episodeInput.value = null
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
  void load()
})
</script>

<template>
  <!-- ⭐ P3-M1 复审 F6：非剧情项目（且无链）⇒ 整条 strip 不渲染（商业画布无「创作链路」视觉噪音）。 -->
  <section
    v-if="stripVisible"
    class="creation-chain-strip"
    data-testid="creation-chain-strip"
    aria-label="七步创作链路进度"
  >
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
      <span v-else-if="loading" class="creation-chain-strip__muted">加载中…</span>
    </header>

    <p v-if="stageReasonLabel" class="creation-chain-strip__muted" data-testid="creation-chain-stage-reason">
      {{ stageReasonLabel }}
    </p>

    <p v-if="needsGateConfirm" class="creation-chain-strip__preview" data-testid="creation-chain-gate-confirm">
      {{ chainView?.currentStage === 'S4' ? '剧本冻结硬门需确认（S4）' : '执行/渲染硬门需确认（S7）' }}
      <button
        type="button"
        class="creation-chain-strip__link"
        :disabled="impactBusy"
        @click="confirmHardGate"
      >确认硬门</button>
    </p>

    <!-- ⭐ 阶段列表只在**真的有链**时渲染：无链时 7 个「待开始」阶段是编造的视觉噪音（且会让人误以为存在链路）。 -->
    <ol v-if="hasChain" class="creation-chain-strip__steps">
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
        <!-- S5 产物（分镜脚本节点）的编辑入口（spec §9.1 / 2027-01-01 规格 §2 A）：
             常驻渲染（有无 artifactNodeId 均渲染）——表单是 data.storyboard 的唯一写者，
             若入口反过来依赖「已发现 data.storyboard 产物」就是死锁。无锚点时 emit ''，
             页面以「新建 S5 节点」模式打开表单（保存时 add_node）。 -->
        <button
          v-if="stage.stageId === 'S5'"
          type="button"
          class="creation-chain-strip__link"
          data-testid="edit-storyboard"
          :data-edit-storyboard-node-id="stage.artifactNodeId ?? ''"
          @click="emit('edit-storyboard', stage.artifactNodeId ?? '')"
        >编辑分镜脚本</button>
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
        <button
          v-if="isPerEpisodeStage(stage.stageId) && stage.canPreviewImpact && resolvedChainId"
          type="button"
          class="creation-chain-strip__link"
          :disabled="impactBusy || isTerminal"
          :data-impact-episode-from="stage.stageId"
          @click="openEpisodeImpact(stage.stageId as Exclude<CreationChainStageId, 'S7'>)"
        >按集回溯</button>
      </li>
    </ol>

    <p v-if="impactError" class="creation-chain-strip__error" role="alert">{{ impactError }}</p>
    <div v-if="episodeMode && !impactPreview" class="creation-chain-strip__preview" data-testid="creation-chain-impact-episode">
      <p>按集回溯（仅作用于所选一集，不整段重跑）：</p>
      <label>
        集号
        <input
          v-model.number="episodeInput"
          type="number"
          min="1"
          step="1"
          data-testid="creation-chain-impact-episode-input"
        >
      </label>
      <button
        type="button"
        class="creation-chain-strip__link"
        data-testid="creation-chain-impact-episode-preview"
        :disabled="impactBusy || !episodeInput || episodeInput < 1"
        @click="previewEpisodeImpact"
      >预览该集影响面</button>
    </div>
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
      <p v-if="impactPreview.episodeScoped" data-testid="creation-chain-impact-episode-scoped">
        仅第 {{ impactPreview.episodeScoped.episode }} 集：重跑执行者是该集重写 + 下一轮自动推进，不整段标过期。
      </p>
      <p
        v-if="impactPreview.episodeScoped && impactPreview.episodeScoped.downstreamUnscopedStages.length"
        data-testid="creation-chain-impact-episode-disclosure"
      >
        注意：下游整段阶段（{{ impactPreview.episodeScoped.downstreamUnscopedStages.join('、') }}）未按集重算；
        待该集重写并重新冻结后，如需更新下游可对对应阶段做整段回溯。
      </p>
      <button
        type="button"
        class="creation-chain-strip__link"
        data-testid="creation-chain-impact-confirm"
        :disabled="impactBusy"
        @click="confirmImpact"
      >{{ impactPreview.episodeScoped ? `确认仅重写第 ${impactPreview.episodeScoped.episode} 集` : '确认执行回溯' }}</button>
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
