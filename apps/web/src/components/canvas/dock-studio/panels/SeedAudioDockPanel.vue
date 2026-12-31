<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { AudioTaskType } from '@lnkpi/shared'
import {
  SEED_AUDIO_DUBBING_LANGUAGES,
  SEED_AUDIO_OUTPUT_FORMATS,
  SEED_AUDIO_SAMPLE_RATES,
} from '@lnkpi/shared'
import type { EditableFlowNode } from '@/composables/useSelectedNodeEditor'
import type { UpstreamNodeContext } from '@/composables/useUpstreamNodeContext'
import type { MentionOption } from '@/components/canvas/MentionInput.vue'
import UniversalModelSelector from '@/components/canvas/UniversalModelSelector.vue'
import VoiceModelSelector from '@/components/canvas/VoiceModelSelector.vue'
import DockToolbarShell from '@/components/canvas/dock-studio/shared/DockToolbarShell.vue'
import DockPromptSection from '@/components/canvas/dock-studio/shared/DockPromptSection.vue'
import DockGenerateButton from '@/components/canvas/dock-studio/shared/DockGenerateButton.vue'
import DockRefStrip from '@/components/canvas/dock-studio/shared/DockRefStrip.vue'
import { useDockLocalMediaUpload } from '@/components/canvas/dock-studio/shared/useDockLocalImageUpload'
import type { LocalRefBinding, NodeRef } from '@/composables/useNodeRefs'
import {
  catalogModelKeyFromValue,
  getModelEntry,
  resolveGenerationModel,
} from '@/constants/studioModels'
import { useModelProviderSettings } from '@/composables/useModelProviderSettings'
import { isNodeGenerating } from '@/constants/dockStudio'
import { studioApi, type AudioTransformStartDto } from '@/services/studio-api'
import {
  SEED_AUDIO_DIALOGUE_ENHANCEMENT_OPTIONS,
  SEED_AUDIO_LOUDNESS_MODE_OPTIONS,
  SEED_AUDIO_MAX_GLOSSARY_PAIRS,
  SEED_AUDIO_PROMPT_MAX_CHARS,
  SEED_AUDIO_PROMPT_PLACEHOLDERS,
  SEED_AUDIO_TASK_OPTIONS,
  SEED_AUDIO_TASK_RULES,
  isSeedAudioTask,
  isSeedAudioTransformTask,
  validateSeedAudioTaskInput,
} from '@/constants/seedAudio'

const route = useRoute()
const sessionId = computed(() => {
  const raw = route.params?.sessionId
  return typeof raw === 'string' ? raw : ''
})

const { getConfig } = useModelProviderSettings()

const props = defineProps<{
  node: EditableFlowNode
  upstream: UpstreamNodeContext
  refs?: NodeRef[]
  mentions?: MentionOption[]
  generating?: boolean
}>()

const emit = defineEmits<{
  patch: [patch: Record<string, unknown>]
  generate: []
  close: []
  removeRef: [ref: NodeRef]
  transformStarted: [anchorNodeId: string]
}>()

const readonly = computed(() => isNodeGenerating(props.node.data?.status) || !!props.generating)

// ── data 持久化字段（syncFromNode 回读；每次 patch 后父级更新 node 不丢） ──
const prompt = ref('')
const task = ref<AudioTaskType | null>(null)
const audioModel = ref(getConfig('audio').model)
const audioVoice = ref('')
const outputFormat = ref('mp3')
const sampleRate = ref<number | null>(null)
const speechRate = ref<number | null>(null)
const loudnessRate = ref<number | null>(null)
const pitchRate = ref<number | null>(null)
const watermark = ref(false)

/** 变换态表单字段（仅本地状态，不写节点 data；提交时进 POST body）。 */
const localTransform = reactive({
  sourceNodeId: '',
  separatePrompt: '',
  targetLanguage: '',
  includeVideo: true,
  dialogueEnhancement: '',
  loudnessMode: '',
  glossary: [] as Array<{ source: string; target: string }>,
  customSubtitleUrl: '',
})

const busy = ref(false)
const transformNotice = ref('')
const transformError = ref('')
const paramsOpen = ref(false)

const isTransform = computed(() => isSeedAudioTransformTask(task.value))
const generateTaskCount = SEED_AUDIO_TASK_OPTIONS.filter((o) => o.group === 'generate').length
const rule = computed(() => (task.value ? SEED_AUDIO_TASK_RULES[task.value] : null))
const modelVoices = computed(() => getModelEntry(catalogModelKeyFromValue(audioModel.value))?.voices)

function syncVoiceToCatalog(emitPatch: boolean) {
  if (!rule.value?.showVoice) return
  const voices = modelVoices.value
  if (!voices?.length) return
  if (!audioVoice.value || !voices.some((v) => v.id === audioVoice.value)) {
    audioVoice.value = voices[0].id
    if (emitPatch) emit('patch', { audioVoice: voices[0].id })
  }
}

function syncFromNode() {
  const data = props.node.data ?? {}
  prompt.value = String(data.prompt ?? data.content ?? '')
  task.value = isSeedAudioTask(data.audioTaskType) ? data.audioTaskType : null
  audioModel.value = resolveGenerationModel('audio', data.audioModel as string | undefined)
  audioVoice.value = typeof data.audioVoice === 'string' ? data.audioVoice : ''
  outputFormat.value =
    typeof data.audioOutputFormat === 'string' && data.audioOutputFormat
      ? data.audioOutputFormat
      : 'mp3'
  sampleRate.value = typeof data.audioSampleRate === 'number' ? data.audioSampleRate : null
  speechRate.value = typeof data.audioSpeechRate === 'number' ? data.audioSpeechRate : null
  loudnessRate.value =
    typeof data.audioLoudnessRate === 'number' ? data.audioLoudnessRate : null
  pitchRate.value = typeof data.audioPitchRate === 'number' ? data.audioPitchRate : null
  watermark.value = data.audioWatermark === true
  syncVoiceToCatalog(true)
}

watch(() => props.node, syncFromNode, { immediate: true, deep: true })

watch(audioModel, () => syncVoiceToCatalog(true))

// ── 参考条 / mention ──
const allRefs = computed<NodeRef[]>(() => props.refs ?? [])
const audioRefs = computed(() => allRefs.value.filter((r) => r.mediaType === 'audio'))

/** 音频芯片角标「音频N」（N = 该 ref 在 audio refs 中的序号）。 */
const audioRoleLabels = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {}
  audioRefs.value.forEach((r, i) => {
    map[r.refId] = `音频${i + 1}`
  })
  return map
})

/** Seed 面板只提供音频 ref 的 `@音频N` mention（图片/视频不提供）。 */
const seedMentions = computed<MentionOption[]>(() =>
  audioRefs.value.map((_, i) => ({
    id: `音频${i + 1}`,
    label: `音频${i + 1}`,
    type: 'audio',
  })),
)

const uploadTitle = computed(() => {
  const accept = rule.value?.acceptsUpload
  if (accept === 'audio/*') return '上传参考音频'
  if (accept === 'video/*') return '上传参考视频'
  if (accept === 'image/*') return '上传参考图片'
  return '上传参考素材'
})

const {
  inputRef: refInput,
  uploading: refUploading,
  uploadError: refUploadError,
  pick: pickReferenceMedia,
  onFileChange: onRefFileChange,
} = useDockLocalMediaUpload({
  getMediaType: () => {
    const accept = rule.value?.acceptsUpload
    if (accept === 'audio/*') return 'audio'
    if (accept === 'video/*') return 'video'
    return 'image'
  },
  getExistingLocalRefs: () => (props.node.data?.localRefs as LocalRefBinding[]) ?? [],
  onPatch: (patch) => emit('patch', patch),
})

function onRefReorder(refIds: string[]) {
  emit('patch', { refOrder: refIds })
}

function onRefRemove(ref: NodeRef) {
  emit('removeRef', ref)
}

const promptSectionRef = ref<InstanceType<typeof DockPromptSection> | null>(null)

function onRefMention(refKey: string) {
  const refItem = allRefs.value.find((r) => r.refKey === refKey)
  if (!refItem || refItem.mediaType !== 'audio') return
  const idx = audioRefs.value.findIndex((r) => r.refId === refItem.refId)
  if (idx < 0) return
  promptSectionRef.value?.insertRefMention(`音频${idx + 1}`)
}

// ── 变换态源候选（分轨 = 当前 audio 节点 + audio refs；翻配 = video refs） ──
interface SourceCandidate {
  id: string
  type: 'audio' | 'video'
  title: string
}

const sourceCandidates = computed<SourceCandidate[]>(() => {
  if (!isTransform.value) return []
  const want: 'audio' | 'video' = task.value === 'separate_audio' ? 'audio' : 'video'
  const out: SourceCandidate[] = []
  const seen = new Set<string>()
  const push = (id: string, type: string, title: string) => {
    if (type !== want || !id || seen.has(id)) return
    seen.add(id)
    out.push({ id, type: want, title })
  }
  const nodeData = props.node.data ?? {}
  if (
    want === 'audio' &&
    String(props.node.type) === 'audio' &&
    typeof nodeData.url === 'string' &&
    nodeData.url.trim()
  ) {
    push(
      props.node.id,
      'audio',
      String(nodeData.title || nodeData.label || '当前音频'),
    )
  }
  for (const r of allRefs.value) {
    if (r.stale) continue
    if (!r.payload?.url?.trim()) continue
    push(r.sourceNodeId || r.refId, r.mediaType, r.label || r.refKey)
  }
  return out
})

const selectedSource = computed(() =>
  sourceCandidates.value.find((c) => c.id === localTransform.sourceNodeId),
)

watch(
  [task, sourceCandidates],
  () => {
    if (!sourceCandidates.value.some((c) => c.id === localTransform.sourceNodeId)) {
      localTransform.sourceNodeId = sourceCandidates.value[0]?.id ?? ''
    }
  },
  { immediate: true },
)

// ── 校验 ──
const validation = computed(() =>
  validateSeedAudioTaskInput({
    task: task.value,
    prompt: isTransform.value
      ? task.value === 'separate_audio'
        ? localTransform.separatePrompt
        : ''
      : prompt.value,
    refs: allRefs.value,
    voice: rule.value?.showVoice ? audioVoice.value : '',
    sourceNodeId: localTransform.sourceNodeId,
    sourceNodeType: selectedSource.value?.type,
    targetLanguage: localTransform.targetLanguage,
    glossary: localTransform.glossary,
    customSubtitleUrl: localTransform.customSubtitleUrl,
  }),
)

const glossaryFilled = computed(
  () => localTransform.glossary.some((g) => g.source.trim().length > 0),
)
const subtitleUrlFilled = computed(() => localTransform.customSubtitleUrl.trim().length > 0)

const filledGlossary = computed(() =>
  localTransform.glossary
    .filter((g) => g.source.trim())
    .map((g) => ({
      source: g.source.trim(),
      ...(g.target.trim() ? { target: g.target.trim() } : {}),
    })),
)

const sampleRateOptions = computed<readonly number[]>(() =>
  outputFormat.value === 'ogg_opus' ? [48000] : SEED_AUDIO_SAMPLE_RATES,
)

const promptLength = computed(() => prompt.value.length)

// ── 任务切换 / 字段写入 ──
function setTask(next: AudioTaskType) {
  if (readonly.value || task.value === next) return
  task.value = next
  const patch: Record<string, unknown> = { audioTaskType: next, audioKind: 'design' }
  emit('patch', patch)
  syncVoiceToCatalog(true)
}

function onPromptInput(value: string) {
  prompt.value = value
  emit('patch', { prompt: value })
}

function onModelChange(value: string) {
  audioModel.value = value
  emit('patch', { audioModel: value, audioKind: 'design' })
}

function onVoiceChange(value: string) {
  audioVoice.value = value
  emit('patch', { audioVoice: value })
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

function onOutputFormatChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  outputFormat.value = value
  const patch: Record<string, unknown> = { audioOutputFormat: value }
  if (value === 'ogg_opus' && sampleRate.value !== 48000) {
    sampleRate.value = 48000
    patch.audioSampleRate = 48000
  }
  emit('patch', patch)
}

function onSampleRateChange(event: Event) {
  const n = parseOptionalNumber((event.target as HTMLSelectElement).value)
  sampleRate.value = n
  emit('patch', { audioSampleRate: n })
}

function onRateInput(
  field: 'speechRate' | 'loudnessRate' | 'pitchRate',
  event: Event,
) {
  const n = parseOptionalNumber((event.target as HTMLInputElement).value)
  if (field === 'speechRate') {
    speechRate.value = n
    emit('patch', { audioSpeechRate: n })
  } else if (field === 'loudnessRate') {
    loudnessRate.value = n
    emit('patch', { audioLoudnessRate: n })
  } else {
    pitchRate.value = n
    emit('patch', { audioPitchRate: n })
  }
}

function onWatermarkChange(event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  watermark.value = checked
  emit('patch', { audioWatermark: checked })
}

function addGlossaryRow() {
  if (readonly.value || subtitleUrlFilled.value) return
  if (localTransform.glossary.length >= SEED_AUDIO_MAX_GLOSSARY_PAIRS) return
  localTransform.glossary.push({ source: '', target: '' })
}

function removeGlossaryRow(index: number) {
  if (readonly.value) return
  localTransform.glossary.splice(index, 1)
}

function onGenerate() {
  if (readonly.value || !validation.value.ok || !task.value) return
  const showVoice = !!rule.value?.showVoice
  emit('patch', {
    prompt: prompt.value,
    audioTaskType: task.value,
    audioKind: 'design',
    audioModel: audioModel.value,
    audioVoice: showVoice ? audioVoice.value : '',
    audioOutputFormat: outputFormat.value,
    audioSampleRate: sampleRate.value,
    audioSpeechRate: speechRate.value,
    audioLoudnessRate: loudnessRate.value,
    audioPitchRate: pitchRate.value,
    audioWatermark: watermark.value,
  })
  emit('generate')
}

function extractApiError(err: unknown): string {
  const anyErr = err as {
    response?: { data?: { message?: unknown } }
    message?: string
  }
  const msg = anyErr?.response?.data?.message
  if (typeof msg === 'string' && msg.trim()) return msg
  if (Array.isArray(msg) && typeof msg[0] === 'string') return msg[0]
  return anyErr?.message?.trim() || '发起失败，请重试'
}

async function onStartTransform() {
  if (readonly.value || busy.value || !validation.value.ok) return
  const currentTask = task.value
  if (currentTask !== 'separate_audio' && currentTask !== 'dubbing_video') return
  const src = selectedSource.value
  if (!src) return
  const sid = sessionId.value
  if (!sid) {
    transformError.value = '缺少会话上下文，无法发起变换'
    return
  }
  busy.value = true
  transformError.value = ''
  transformNotice.value = ''
  try {
    const dto: AudioTransformStartDto = {
      sessionId: sid,
      sourceNodeId: src.id,
      taskType: currentTask,
      model: audioModel.value,
      outputFormat: outputFormat.value,
      ...(sampleRate.value !== null ? { sampleRate: sampleRate.value } : {}),
      ...(currentTask === 'separate_audio'
        ? { prompt: localTransform.separatePrompt.trim() }
        : {
            targetLanguage: localTransform.targetLanguage,
            includeVideo: localTransform.includeVideo,
            ...(localTransform.dialogueEnhancement
              ? {
                  dialogueEnhancement: localTransform.dialogueEnhancement as
                    | 'off'
                    | 'low'
                    | 'medium'
                    | 'high',
                }
              : {}),
            ...(localTransform.loudnessMode
              ? { loudnessMode: localTransform.loudnessMode as 'fixed' | 'adaptive' }
              : {}),
            ...(localTransform.customSubtitleUrl.trim()
              ? { customSubtitleUrl: localTransform.customSubtitleUrl.trim() }
              : {}),
            ...(filledGlossary.value.length ? { glossary: filledGlossary.value } : {}),
          }),
    }
    const res = await studioApi.startAudioTransform(dto)
    const anchorNodeId = res.data?.anchorNodeId
    transformNotice.value = '已创建任务节点，结果将派生到右侧'
    if (anchorNodeId) emit('transformStarted', anchorNodeId)
  } catch (err) {
    transformError.value = extractApiError(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <DockToolbarShell type="audio" title="音频 · Seed-Audio 1.5" @close="emit('close')">
    <!-- 参考素材条：仅生成态显示 -->
    <template v-if="!isTransform">
      <DockRefStrip
        :refs="refs ?? []"
        :show-add-upload="!!rule?.acceptsUpload"
        :add-upload-disabled="readonly"
        :add-upload-busy="refUploading"
        :role-label-overrides="audioRoleLabels"
        :is-mentionable="(r: NodeRef) => r.mediaType === 'audio'"
        :add-upload-title="uploadTitle"
        :add-upload-aria-label="uploadTitle"
        @reorder="onRefReorder"
        @remove="onRefRemove"
        @mention="onRefMention"
        @add-upload="pickReferenceMedia"
      />
      <input
        ref="refInput"
        type="file"
        :accept="rule?.acceptsUpload ?? undefined"
        class="hidden"
        @change="onRefFileChange"
      >
      <p v-if="refUploadError" class="mx-3 mb-1 text-[10px] text-danger">{{ refUploadError }}</p>
    </template>

    <!-- 任务 chip 组：生成四类 ｜ 变换两类 -->
    <div class="dock-audio-kind-chips seed-audio-task-chips">
      <template v-for="(opt, idx) in SEED_AUDIO_TASK_OPTIONS" :key="opt.value">
        <span
          v-if="idx === generateTaskCount"
          class="seed-audio-task-divider"
          aria-hidden="true"
        />
        <button
          type="button"
          class="neo-chip rounded-md px-2 py-1 text-[10px]"
          :class="{ 'is-on': task === opt.value }"
          :data-task="opt.value"
          :disabled="readonly"
          @click="setTask(opt.value)"
        >
          {{ opt.label }}
        </button>
      </template>
    </div>

    <!-- 生成态表单 -->
    <template v-if="!isTransform && task">
      <DockPromptSection
        ref="promptSectionRef"
        :model-value="prompt"
        :mentions="seedMentions"
        :placeholder="SEED_AUDIO_PROMPT_PLACEHOLDERS[task]"
        @update:model-value="onPromptInput"
        @submit="onGenerate"
      />
      <div v-if="rule?.showVoice" class="dock-audio-kind-params-row seed-audio-inline">
        <span class="dock-audio-kind-params-label">音色</span>
        <VoiceModelSelector
          v-model="audioVoice"
          :voices="modelVoices"
          @update:model-value="onVoiceChange"
        />
        <span class="seed-audio-hint">可选；占 1 个参考音频名额</span>
      </div>
      <p class="seed-audio-hint seed-audio-hint--block">
        台词写进引号内；时间码 [起:止] 行尾加 &lt;end_of_timestamp&gt;；{{ promptLength }}/{{ SEED_AUDIO_PROMPT_MAX_CHARS }}
      </p>
    </template>

    <!-- 变换态表单 -->
    <div v-else-if="isTransform && task" class="dock-audio-kind-params">
      <div class="dock-audio-kind-params-row">
        <span class="dock-audio-kind-params-label">
          源{{ task === 'separate_audio' ? '音频' : '视频' }}
        </span>
        <select
          v-model="localTransform.sourceNodeId"
          class="neo-ctl min-w-0 flex-1 rounded-md px-2 py-1 text-[11px]"
          :disabled="readonly || sourceCandidates.length === 0"
        >
          <option v-if="sourceCandidates.length === 0" value="">
            画布上还没有可用的{{ task === 'separate_audio' ? '音频' : '视频' }}节点
          </option>
          <option v-for="c in sourceCandidates" :key="c.id" :value="c.id">
            {{ c.title }}
          </option>
        </select>
      </div>

      <template v-if="task === 'separate_audio'">
        <div class="dock-audio-kind-params-row">
          <span class="dock-audio-kind-params-label">拆分策略</span>
          <textarea
            v-model="localTransform.separatePrompt"
            rows="2"
            class="neo-ctl min-w-0 flex-1 rounded-md px-2 py-1 text-[11px]"
            :placeholder="SEED_AUDIO_PROMPT_PLACEHOLDERS.separate_audio"
            :disabled="readonly"
          />
        </div>
      </template>

      <template v-else>
        <div class="dock-audio-kind-params-row">
          <span class="dock-audio-kind-params-label">目标语种</span>
          <select
            v-model="localTransform.targetLanguage"
            class="neo-ctl min-w-0 flex-1 rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly"
            data-testid="seed-audio-target-language"
          >
            <option value="">请选择目标语种</option>
            <option v-for="lang in SEED_AUDIO_DUBBING_LANGUAGES" :key="lang.code" :value="lang.code">
              {{ lang.label }}（{{ lang.code }}）
            </option>
          </select>
        </div>
        <p class="seed-audio-hint seed-audio-hint--block">
          翻配不传提示词：自动识别台词并翻译；源语音仅支持中文 / 英语视频
        </p>
        <label class="seed-audio-inline seed-audio-check">
          <input
            v-model="localTransform.includeVideo"
            type="checkbox"
            :disabled="readonly"
            data-testid="seed-audio-include-video"
          >
          <span>同时输出成片视频（默认开：完成后自动派生并连线成片视频节点）</span>
        </label>
        <div class="dock-audio-kind-params-row">
          <span class="dock-audio-kind-params-label">人声增强</span>
          <select
            v-model="localTransform.dialogueEnhancement"
            class="neo-ctl rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly"
          >
            <option
              v-for="o in SEED_AUDIO_DIALOGUE_ENHANCEMENT_OPTIONS"
              :key="o.value"
              :value="o.value"
            >
              {{ o.label }}
            </option>
          </select>
          <span class="dock-audio-kind-params-label">响度模式</span>
          <select
            v-model="localTransform.loudnessMode"
            class="neo-ctl rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly"
          >
            <option v-for="o in SEED_AUDIO_LOUDNESS_MODE_OPTIONS" :key="o.value" :value="o.value">
              {{ o.label }}
            </option>
          </select>
        </div>
        <div class="dock-audio-kind-params-row">
          <span class="dock-audio-kind-params-label">外部字幕</span>
          <input
            v-model="localTransform.customSubtitleUrl"
            type="text"
            class="neo-ctl min-w-0 flex-1 rounded-md px-2 py-1 text-[11px]"
            placeholder="srt 字幕文件 URL（与术语表互斥）"
            :disabled="readonly || glossaryFilled"
            data-testid="seed-audio-subtitle-url"
          >
        </div>
        <div class="dock-audio-kind-params-row">
          <span class="dock-audio-kind-params-label">术语表</span>
          <span class="seed-audio-hint">最多 {{ SEED_AUDIO_MAX_GLOSSARY_PAIRS }} 对；与外部字幕 URL 互斥</span>
        </div>
        <div
          v-for="(row, i) in localTransform.glossary"
          :key="i"
          class="dock-audio-kind-params-line"
        >
          <input
            v-model="row.source"
            type="text"
            placeholder="原词"
            class="neo-ctl min-w-0 flex-1 rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly || subtitleUrlFilled"
          >
          <input
            v-model="row.target"
            type="text"
            placeholder="译词（可空）"
            class="neo-ctl min-w-0 flex-1 rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly || subtitleUrlFilled"
          >
          <button
            type="button"
            class="neo-chip rounded-md px-2 py-1 text-[10px]"
            :disabled="readonly"
            @click="removeGlossaryRow(i)"
          >
            删
          </button>
        </div>
        <button
          type="button"
          class="neo-chip rounded-md px-2 py-1 text-[10px] seed-audio-glossary-add"
          :disabled="
            readonly ||
            subtitleUrlFilled ||
            localTransform.glossary.length >= SEED_AUDIO_MAX_GLOSSARY_PAIRS
          "
          @click="addGlossaryRow"
        >
          加词对
        </button>
      </template>
    </div>

    <!-- 参数抽屉：默认折叠只显示 输出格式 / 采样率 -->
    <div class="dock-audio-kind-params">
      <div class="dock-audio-kind-params-row">
        <span class="dock-audio-kind-params-label">输出格式</span>
        <select
          :value="outputFormat"
          class="neo-ctl rounded-md px-2 py-1 text-[11px]"
          :disabled="readonly"
          data-testid="seed-audio-output-format"
          @change="onOutputFormatChange"
        >
          <option v-for="f in SEED_AUDIO_OUTPUT_FORMATS" :key="f" :value="f">{{ f }}</option>
        </select>
        <span class="dock-audio-kind-params-label">采样率</span>
        <select
          :value="sampleRate ?? ''"
          class="neo-ctl rounded-md px-2 py-1 text-[11px]"
          :disabled="readonly"
          data-testid="seed-audio-sample-rate"
          @change="onSampleRateChange"
        >
          <option value="">不传（默认）</option>
          <option v-for="r in sampleRateOptions" :key="r" :value="r">{{ r }} Hz</option>
        </select>
        <button
          type="button"
          class="neo-chip rounded-md px-2 py-1 text-[10px]"
          data-testid="seed-audio-params-toggle"
          @click="paramsOpen = !paramsOpen"
        >
          {{ paramsOpen ? '收起参数' : '更多参数' }}
        </button>
      </div>

      <template v-if="paramsOpen && !isTransform">
        <div class="dock-audio-kind-params-row">
          <span class="dock-audio-kind-params-label">语速</span>
          <input
            type="number"
            min="-50"
            max="100"
            :value="speechRate ?? ''"
            class="neo-ctl w-16 rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly"
            @input="onRateInput('speechRate', $event)"
          >
          <span class="dock-audio-kind-params-label">响度</span>
          <input
            type="number"
            min="-50"
            max="100"
            :value="loudnessRate ?? ''"
            class="neo-ctl w-16 rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly"
            @input="onRateInput('loudnessRate', $event)"
          >
          <span class="dock-audio-kind-params-label">音高</span>
          <input
            type="number"
            min="-12"
            max="12"
            :value="pitchRate ?? ''"
            class="neo-ctl w-16 rounded-md px-2 py-1 text-[11px]"
            :disabled="readonly"
            @input="onRateInput('pitchRate', $event)"
          >
        </div>
        <label class="seed-audio-inline seed-audio-check">
          <input
            type="checkbox"
            :checked="watermark"
            :disabled="readonly"
            data-testid="seed-audio-watermark"
            @change="onWatermarkChange"
          >
          <span>添加水印（默认关）</span>
        </label>
      </template>
    </div>

    <!-- 校验提示条 -->
    <ul
      v-if="!validation.ok"
      class="seed-audio-reasons"
      data-testid="seed-audio-reasons"
    >
      <li v-for="(reason, i) in validation.reasons" :key="i">{{ reason }}</li>
    </ul>
    <p v-if="transformNotice" class="seed-audio-notice" data-testid="seed-audio-notice">
      {{ transformNotice }}
    </p>
    <p v-if="transformError" class="seed-audio-error" data-testid="seed-audio-error">
      {{ transformError }}
    </p>

    <!-- 底部动作条：与既有 AudioDockPanel 同构（不渲染积分 / BYOK 徽标） -->
    <div class="bottom-toolbar-actions flex-wrap">
      <UniversalModelSelector
        v-model="audioModel"
        type="text"
        modality="audio"
        audio-kind="design"
        @update:model-value="onModelChange"
      />
      <div class="ml-auto flex items-center gap-2">
        <DockGenerateButton
          v-if="!isTransform"
          :generating="generating"
          :disabled="!generating && (!validation.ok || !task)"
          :title="generating ? undefined : validation.ok ? undefined : validation.reasons[0]"
          @generate="onGenerate"
        />
        <button
          v-else
          type="button"
          class="seed-audio-transform-btn"
          data-testid="seed-audio-transform-start"
          :disabled="readonly || busy || !validation.ok"
          :title="validation.ok ? undefined : validation.reasons[0]"
          @click="onStartTransform"
        >
          {{
            busy
              ? '提交中…'
              : task === 'separate_audio'
                ? '开始分轨（派生新节点）'
                : '开始翻配（派生新节点）'
          }}
        </button>
      </div>
    </div>
  </DockToolbarShell>
</template>

<style scoped>
.dock-audio-kind-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0 8px 6px;
}

.seed-audio-task-divider {
  display: inline-block;
  width: 1px;
  height: 14px;
  background: var(--neo-border);
}

.dock-audio-kind-params {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 8px 6px;
}

.dock-audio-kind-params-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.dock-audio-kind-params-line {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
}

.dock-audio-kind-params-label {
  flex-shrink: 0;
  min-width: 44px;
  font-size: 10px;
  color: var(--neo-text-muted);
}

.seed-audio-inline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin: 0 8px 4px;
  font-size: 10px;
  color: var(--neo-text-secondary);
}

.seed-audio-check {
  gap: 6px;
  cursor: pointer;
}

.seed-audio-hint {
  font-size: 10px;
  color: var(--neo-text-muted);
}

.seed-audio-hint--block {
  margin: 0 10px 4px;
}

.seed-audio-glossary-add {
  align-self: flex-start;
}

.seed-audio-reasons {
  margin: 0 10px 4px;
  padding-left: 14px;
  list-style: disc;
  font-size: 10px;
  color: var(--lnk-error);
}

.seed-audio-notice {
  margin: 0 10px 4px;
  font-size: 10px;
  color: var(--neo-text-secondary);
}

.seed-audio-error {
  margin: 0 10px 4px;
  font-size: 10px;
  color: var(--lnk-error);
}

.seed-audio-transform-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--lnk-radius-md);
  padding: 6px 10px;
  font-size: 11px;
  font-weight: 600;
  background: var(--lnk-hi-bg);
  color: var(--lnk-hi-text);
  cursor: pointer;
  transition: opacity 0.15s ease, filter 0.15s ease;
}

.seed-audio-transform-btn:hover:not(:disabled) {
  filter: brightness(1.06);
}

.seed-audio-transform-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
</style>
