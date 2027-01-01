<script setup lang="ts">
/**
 * 短剧分镜脚本结构化表单（spec 2026-12-31-drama-storyboard-structured-script-form-design.md §9）。
 *
 * 结构：一行 = 一个分镜（= 一个视频节点）；分镜内部按时间线拆「分镜镜头」（beats），
 * 七个内容通道（剧情描述 / 光影氛围 / 运镜 / 台词旁白 / 音乐音效）全部挂在同一条主时间轴上。
 *  - 主时间轴只有一处编辑源：分镜镜头首格的时间区间输入（其余列按同一区间渲染）；
 *  - 底栏只显示「分镜数：N」（Q2 二次裁决：⛔ 不显示差额、不做 Σ=单集时长 校验）；
 *  - `＋ 补镜头` 在序列末尾追加一个分镜（续号，补拍/补漏语义）；
 *  - 未选目标视频模型或校验不通过 ⇒ 「保存分镜脚本」禁用；
 *  - 保存只走既有 `PATCH /sessions/:id/canvas`（update_node），不写 server-owned 键；
 *  - 不做「下一步：资产管理」资产逻辑（H-2 另立规格，不放点了没反应的假按钮）。
 *
 * 样式只消费 design-tokens.css 的 L2/L3 令牌（无裸色值、无 767px 补丁、无移动端分支）。
 */
import { computed, ref } from 'vue'
import { CHAIN_LENGTH_PROFILES, type StoryboardDialogueLine, type StoryboardSoundKind } from '@lnkpi/shared'
import { listModels } from '@/constants/studioModels'
import {
  appendStoryboardUnit,
  initStoryboardScript,
  isPristineStoryboardScript,
  useStoryboardScript,
  type CanvasPatchFn,
  type StoryboardMetaLike,
} from '@/composables/useStoryboardScript'

const props = defineProps<{
  sessionId: string
  /** 缺省 / 空串 = 新建模式（保存时 add_node，2027-01-01 规格 §2 A） */
  nodeId?: string
  meta?: StoryboardMetaLike | null
  modelKey?: string
  gatewayModelId?: string
  episode?: number
  recommendedDurationSec?: number
  patch?: CanvasPatchFn
}>()

const emit = defineEmits<{
  saved: [payload: { content: string; storyboard: StoryboardMetaLike; nodeId?: string; created?: boolean }]
  close: []
}>()

// 2027-01-01 规格 §2 C：目标视频模型可选（选项 = 与 /provider/bootstrap、list_model_options 同一目录真源）。
const modelKeyRef = ref(props.modelKey ?? props.meta?.modelKey ?? '')
const gatewayRef = ref<string | undefined>(props.gatewayModelId ?? props.meta?.gatewayModelId)

const modelOptions = computed(() => {
  const entries = listModels('video').map((m) => ({ modelKey: m.modelKey, displayName: m.displayName }))
  if (modelKeyRef.value && !entries.some((e) => e.modelKey === modelKeyRef.value)) {
    entries.unshift({ modelKey: modelKeyRef.value, displayName: modelKeyRef.value })
  }
  return entries
})

const { script, capabilities, validation, canSave, saving, save } = useStoryboardScript({
  sessionId: props.sessionId,
  nodeId: props.nodeId ?? null,
  meta: props.meta,
  modelKey: modelKeyRef,
  gatewayModelId: gatewayRef,
  episode: props.episode,
  recommendedDurationSec: props.recommendedDurationSec,
  patch: props.patch,
})

/**
 * 模型切换：更新 modelKey / gatewayModelId（能力与校验随 ref 重算）。
 * 从「未选模型」切到具体模型时，若表单仍是空壳（无任何编辑），按新模型能力重排默认分镜方案；
 * ⛔ 只要用户已编辑过任何内容就不重排（不覆盖用户输入）。
 */
function onModelChange(raw: string) {
  const entry = listModels('video').find((m) => m.modelKey === raw)
  modelKeyRef.value = entry?.modelKey ?? raw
  gatewayRef.value = entry?.gatewayModelId ?? undefined
  if (isPristineStoryboardScript(script.value)) {
    script.value = initStoryboardScript({
      storyboard: props.meta,
      episode: props.episode,
      recommendedDurationSec: props.recommendedDurationSec,
      modelKey: modelKeyRef.value,
      gatewayModelId: gatewayRef.value,
    })
  }
}

const recommended = computed(() => CHAIN_LENGTH_PROFILES.drama_short?.episodeDurationSec ?? null)
const durationHint = computed(() => {
  const range = recommended.value
  const d = script.value.durationSec
  if (!range || !Number.isFinite(d)) return ''
  return d < range.min || d > range.max
    ? `超出短剧推荐区间 ${range.min}–${range.max}s（仅提示，不阻断）`
    : ''
})

const aspectOptions = computed(() => {
  const list = capabilities.value?.allowedAspectRatios ?? []
  return list.includes(script.value.aspectRatio) ? list : [script.value.aspectRatio, ...list]
})

const errorItems = computed(() => validation.value?.errors ?? [])
const warningItems = computed(() => validation.value?.warnings ?? [])

function locateText(issue: { unitId?: string; beatIndex?: number }): string {
  const parts: string[] = []
  if (issue.unitId) parts.push(`分镜${issue.unitId}`)
  if (issue.beatIndex !== undefined) parts.push(`第 ${issue.beatIndex + 1} 段`)
  return parts.length ? `${parts.join(' · ')}：` : ''
}

function addBeat(unitIndex: number) {
  const unit = script.value.units[unitIndex]
  if (!unit) return
  const last = unit.beats[unit.beats.length - 1]
  const start = last ? last.endSec : 0
  const end = Number.isFinite(unit.durationSec) && unit.durationSec > start ? unit.durationSec : start + 1
  unit.beats.push({ startSec: start, endSec: end, action: '', lighting: '', camera: '', dialogue: [], sound: [] })
}

function removeBeat(unitIndex: number, beatIndex: number) {
  const unit = script.value.units[unitIndex]
  if (!unit || unit.beats.length <= 1) return
  unit.beats.splice(beatIndex, 1)
}

function addLine(unitIndex: number, beatIndex: number) {
  const beat = script.value.units[unitIndex]?.beats[beatIndex]
  if (!beat) return
  beat.dialogue.push({ kind: 'dialogue', speaker: '', addressee: '', speakerPosition: '', text: '' })
}

function removeLine(unitIndex: number, beatIndex: number, lineIndex: number) {
  script.value.units[unitIndex]?.beats[beatIndex]?.dialogue.splice(lineIndex, 1)
}

function onInnerChange(line: StoryboardDialogueLine, raw: string) {
  line.inner = raw === '' ? undefined : raw === 'true'
}

function addCue(unitIndex: number, beatIndex: number) {
  const beat = script.value.units[unitIndex]?.beats[beatIndex]
  if (!beat) return
  beat.sound.push({ kind: 'sfx', description: '' })
}

function removeCue(unitIndex: number, beatIndex: number, cueIndex: number) {
  script.value.units[unitIndex]?.beats[beatIndex]?.sound.splice(cueIndex, 1)
}

function onCueKindChange(unitIndex: number, beatIndex: number, cueIndex: number, kind: string) {
  const cue = script.value.units[unitIndex]?.beats[beatIndex]?.sound[cueIndex]
  if (!cue) return
  cue.kind = kind as StoryboardSoundKind
}

function addUnit() {
  appendStoryboardUnit(script.value, capabilities.value)
}

const saveMessage = computed(() => {
  if (!capabilities.value) return '先选目标视频模型'
  if (!(validation.value?.ok ?? false)) return '分镜脚本校验未通过，先修正以下问题'
  return ''
})

/** Q7：保存后提示「已保存，资产拆分由资产管理继续」（资产派发另立规格，本表单不放点不动按钮）。 */
const savedNotice = ref('')
const saveError = ref('')

async function onSave() {
  saveError.value = ''
  savedNotice.value = ''
  const result = await save()
  if (result.ok) {
    savedNotice.value = '已保存，资产拆分由资产管理继续'
    emit('saved', {
      content: result.content ?? '',
      storyboard: result.storyboard ?? {},
      nodeId: result.nodeId,
      created: result.created,
    })
  } else {
    saveError.value = result.message ?? '保存失败'
  }
}
</script>

<template>
  <section class="storyboard-editor" data-testid="storyboard-editor">
    <header class="storyboard-editor__head">
      <h2 class="storyboard-editor__title">分镜脚本 · EP{{ String(script.episode).padStart(2, '0') }}</h2>
      <button type="button" class="storyboard-editor__btn" data-testid="storyboard-close" @click="emit('close')">
        关闭
      </button>
    </header>

    <div class="storyboard-editor__meta">
      <label class="storyboard-editor__field">
        <span>单集时长（秒）</span>
        <input v-model.number="script.durationSec" type="number" min="1" data-testid="episode-duration" />
      </label>
      <label class="storyboard-editor__field">
        <span>画面风格</span>
        <input v-model="script.visualStyle" type="text" data-testid="visual-style" />
      </label>
      <label class="storyboard-editor__field">
        <span>画面比例</span>
        <select v-model="script.aspectRatio" data-testid="aspect-ratio">
          <option v-for="option in aspectOptions" :key="option" :value="option">{{ option }}</option>
        </select>
      </label>
      <label class="storyboard-editor__field">
        <span>音乐风格</span>
        <input v-model="script.musicStyle" type="text" data-testid="music-style" />
      </label>
      <label class="storyboard-editor__field">
        <span>目标视频模型</span>
        <select
          :value="modelKeyRef"
          data-testid="target-model"
          @change="onModelChange(($event.target as HTMLSelectElement).value)"
        >
          <option value="">选择视频模型…</option>
          <option v-for="option in modelOptions" :key="option.modelKey" :value="option.modelKey">
            {{ option.displayName }}
          </option>
        </select>
      </label>
      <p class="storyboard-editor__model" data-testid="model-hint">
        <template v-if="capabilities">
          目标模型：{{ modelKeyRef }} · 单镜最长 {{ capabilities.maxDuration }}s
        </template>
        <template v-else>未选目标视频模型（保存已禁用）</template>
      </p>
      <p v-if="durationHint" class="storyboard-editor__hint" data-testid="duration-hint">{{ durationHint }}</p>
    </div>

    <ul v-if="errorItems.length" class="storyboard-editor__errors" data-testid="storyboard-errors">
      <li v-for="(issue, i) in errorItems" :key="`e-${i}`">
        {{ locateText(issue) }}{{ issue.message }}（{{ issue.code }}）
      </li>
    </ul>
    <ul v-if="warningItems.length" class="storyboard-editor__warnings" data-testid="storyboard-warnings">
      <li v-for="(issue, i) in warningItems" :key="`w-${i}`">
        {{ locateText(issue) }}{{ issue.message }}（{{ issue.code }}）
      </li>
    </ul>

    <div v-for="(unit, unitIndex) in script.units" :key="unit.unitId" class="storyboard-editor__unit">
      <table class="storyboard-editor__table">
        <thead>
          <tr>
            <th>分镜号</th>
            <th>时长</th>
            <th>剧情描述</th>
            <th>光影氛围</th>
            <th>运镜</th>
            <th>台词/旁白</th>
            <th>音乐音效</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(beat, beatIndex) in unit.beats" :key="`${unit.unitId}-${beatIndex}`">
            <td v-if="beatIndex === 0" :rowspan="unit.beats.length" class="storyboard-editor__unit-id">
              <input v-model="unit.unitId" type="text" data-testid="unit-id" />
            </td>
            <td v-if="beatIndex === 0" :rowspan="unit.beats.length" class="storyboard-editor__unit-duration">
              <input v-model.number="unit.durationSec" type="number" min="1" data-testid="unit-duration" />
            </td>
            <td class="storyboard-editor__cell">
              <div class="storyboard-editor__time">
                <input
                  v-model.number="beat.startSec"
                  type="number"
                  step="0.1"
                  min="0"
                  data-role="beat-start"
                  aria-label="分镜镜头起点（秒）"
                />
                <span>-</span>
                <input
                  v-model.number="beat.endSec"
                  type="number"
                  step="0.1"
                  min="0"
                  data-role="beat-end"
                  aria-label="分镜镜头终点（秒）"
                />
                <span>s</span>
              </div>
              <textarea v-model="beat.action" rows="2" data-role="beat-action" placeholder="这段的剧情动作" />
              <div class="storyboard-editor__mini-actions">
                <button type="button" data-role="add-beat" @click="addBeat(unitIndex)">＋ 添加分镜镜头</button>
                <button
                  v-if="unit.beats.length > 1"
                  type="button"
                  data-role="remove-beat"
                  @click="removeBeat(unitIndex, beatIndex)"
                >
                  删除本段
                </button>
              </div>
            </td>
            <td class="storyboard-editor__cell">
              <textarea v-model="beat.lighting" rows="2" data-role="beat-lighting" placeholder="光源/色温/情绪" />
            </td>
            <td class="storyboard-editor__cell">
              <textarea v-model="beat.camera" rows="2" data-role="beat-camera" placeholder="景别/角度/运动" />
            </td>
            <td class="storyboard-editor__cell">
              <div
                v-for="(line, lineIndex) in beat.dialogue"
                :key="`d-${beatIndex}-${lineIndex}`"
                class="storyboard-editor__line"
                data-role="dialogue-line"
              >
                <select v-model="line.kind" data-role="dialogue-kind">
                  <option value="dialogue">对白</option>
                  <option value="monologue">独白</option>
                  <option value="narration">旁白</option>
                </select>
                <input v-model="line.speaker" type="text" data-role="dialogue-speaker" placeholder="说话人" />
                <template v-if="line.kind === 'dialogue'">
                  <input v-model="line.addressee" type="text" data-role="dialogue-addressee" placeholder="对话对象" />
                </template>
                <select
                  v-if="line.kind === 'monologue'"
                  :value="line.inner === undefined ? '' : String(line.inner)"
                  data-role="dialogue-inner"
                  @change="onInnerChange(line, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">内心 / 出声？</option>
                  <option value="true">内心独白（口型不动）</option>
                  <option value="false">出声自语</option>
                </select>
                <input
                  v-model="line.speakerPosition"
                  type="text"
                  data-role="dialogue-position"
                  placeholder="站位（多条对白必填），例：画面左侧，背对镜头"
                />
                <input v-model="line.text" type="text" data-role="dialogue-text" placeholder="台词/旁白文本" />
                <button type="button" data-role="remove-line" @click="removeLine(unitIndex, beatIndex, lineIndex)">
                  移除
                </button>
              </div>
              <button type="button" data-role="add-line" @click="addLine(unitIndex, beatIndex)">＋ 台词/旁白</button>
            </td>
            <td class="storyboard-editor__cell">
              <div
                v-for="(cue, cueIndex) in beat.sound"
                :key="`s-${beatIndex}-${cueIndex}`"
                class="storyboard-editor__line"
                data-role="sound-cue"
              >
                <select
                  :value="cue.kind"
                  data-role="sound-kind"
                  @change="onCueKindChange(unitIndex, beatIndex, cueIndex, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="sfx">动效</option>
                  <option value="bgm">配乐</option>
                  <option value="ambience">环境</option>
                  <option value="silence">静默（主动留白）</option>
                </select>
                <input
                  v-if="cue.kind !== 'silence'"
                  v-model="cue.description"
                  type="text"
                  data-role="sound-description"
                  placeholder="音效描述"
                />
                <button type="button" data-role="remove-cue" @click="removeCue(unitIndex, beatIndex, cueIndex)">
                  移除
                </button>
              </div>
              <button type="button" data-role="add-cue" @click="addCue(unitIndex, beatIndex)">＋ 音效</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="storyboard-editor__foot">
      <button type="button" data-testid="append-unit" @click="addUnit">＋ 补镜头</button>
      <span class="storyboard-editor__count" data-testid="foot-count">分镜数：{{ script.units.length }}</span>
      <span v-if="saveMessage" class="storyboard-editor__hint" data-testid="save-hint">{{ saveMessage }}</span>
      <span v-if="savedNotice" class="storyboard-editor__hint" data-testid="save-notice">{{ savedNotice }}</span>
      <span v-if="saveError" class="storyboard-editor__hint" data-testid="save-error">{{ saveError }}</span>
      <button
        type="button"
        class="storyboard-editor__btn storyboard-editor__btn--primary"
        data-testid="save-storyboard"
        :disabled="!canSave || saving"
        @click="onSave"
      >
        保存分镜脚本
      </button>
    </footer>
  </section>
</template>

<style scoped>
.storyboard-editor {
  display: flex;
  flex-direction: column;
  gap: var(--lnk-gap-stack);
  padding: var(--lnk-pad-panel);
  background: var(--lnk-surface-raised);
  color: var(--lnk-text-primary);
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-lg);
  max-height: 80vh;
  overflow: auto;
}

.storyboard-editor__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--lnk-gap-inline);
}

.storyboard-editor__title {
  margin: 0;
  font-size: var(--lnk-text-lg);
  font-weight: var(--lnk-weight-semibold);
  color: var(--lnk-text-primary);
}

.storyboard-editor__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--lnk-gap-stack);
}

.storyboard-editor__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--lnk-text-xs);
  color: var(--lnk-text-secondary);
}

.storyboard-editor input,
.storyboard-editor select,
.storyboard-editor textarea {
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-primary);
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-sm);
  padding: 4px 6px;
  font-size: var(--lnk-text-xs);
  font-family: inherit;
}

.storyboard-editor input:focus-visible,
.storyboard-editor select:focus-visible,
.storyboard-editor textarea:focus-visible {
  outline: 2px solid var(--lnk-border-focus);
  outline-offset: 1px;
}

.storyboard-editor__model,
.storyboard-editor__hint {
  margin: 0;
  font-size: var(--lnk-text-xs);
  color: var(--lnk-text-muted);
}

.storyboard-editor__errors,
.storyboard-editor__warnings {
  margin: 0;
  padding: var(--lnk-gap-inline) var(--lnk-pad-card);
  border-radius: var(--lnk-radius-sm);
  font-size: var(--lnk-text-xs);
}

.storyboard-editor__errors {
  background: var(--lnk-error-bg);
  color: var(--lnk-error);
  border: 1px solid var(--lnk-error-border);
}

.storyboard-editor__warnings {
  background: var(--lnk-warning-bg);
  color: var(--lnk-warning);
  border: 1px solid var(--lnk-warning-border);
}

.storyboard-editor__unit {
  overflow-x: auto;
}

.storyboard-editor__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--lnk-text-xs);
}

.storyboard-editor__table th,
.storyboard-editor__table td {
  border: 1px solid var(--lnk-border-subtle);
  padding: 4px;
  vertical-align: top;
  text-align: left;
  color: var(--lnk-text-primary);
}

.storyboard-editor__table th {
  color: var(--lnk-text-secondary);
  font-weight: var(--lnk-weight-medium);
  white-space: nowrap;
}

.storyboard-editor__unit-id input,
.storyboard-editor__unit-duration input {
  width: 56px;
}

.storyboard-editor__cell {
  min-width: 140px;
}

.storyboard-editor__time {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 4px;
}

.storyboard-editor__time input {
  width: 56px;
}

.storyboard-editor__cell textarea {
  width: 100%;
  resize: vertical;
}

.storyboard-editor__line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 4px;
}

.storyboard-editor__mini-actions {
  display: flex;
  gap: 4px;
  margin-top: 4px;
}

.storyboard-editor__foot {
  display: flex;
  align-items: center;
  gap: var(--lnk-gap-stack);
}

.storyboard-editor__count {
  font-size: var(--lnk-text-sm);
  color: var(--lnk-text-secondary);
}

.storyboard-editor__btn {
  background: var(--lnk-surface-overlay);
  color: var(--lnk-text-primary);
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-sm);
  padding: 4px 10px;
  font-size: var(--lnk-text-xs);
  cursor: pointer;
}

.storyboard-editor__btn--primary {
  background: var(--lnk-accent-strong);
  color: var(--lnk-text-on-accent);
  border-color: var(--lnk-accent-border);
  margin-left: auto;
}

.storyboard-editor__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
