<script setup lang="ts">
import { computed } from 'vue'
import type { EditableFlowNode } from '@/composables/useSelectedNodeEditor'
import type { UpstreamNodeContext } from '@/composables/useUpstreamNodeContext'
import type { MentionOption } from '@/components/canvas/MentionInput.vue'
import TextDockPanel from '@/components/canvas/dock-studio/panels/TextDockPanel.vue'
import PromptDockPanel from '@/components/canvas/dock-studio/panels/PromptDockPanel.vue'
import ImageDockPanel from '@/components/canvas/dock-studio/panels/ImageDockPanel.vue'
import VideoDockPanel from '@/components/canvas/dock-studio/panels/VideoDockPanel.vue'
import AudioDockPanel from '@/components/canvas/dock-studio/panels/AudioDockPanel.vue'
import SeedAudioDockPanel from '@/components/canvas/dock-studio/panels/SeedAudioDockPanel.vue'
import LegacyDockPanel from '@/components/canvas/dock-studio/panels/LegacyDockPanel.vue'
import { isNodeGenerating } from '@/constants/dockStudio'
import {
  catalogModelKeyFromValue,
  getModelEntry,
  resolveGenerationModel,
} from '@/constants/studioModels'
import { isVideoTimeline } from '@lnkpi/shared'
import type { CompositionTrack } from '@/utils/compositionUpstream'
import type { NodeRef } from '@/composables/useNodeRefs'

const props = defineProps<{
  node: EditableFlowNode | null
  upstream: UpstreamNodeContext
  refs?: NodeRef[]
  compositionTracks?: CompositionTrack[]
  mentions?: MentionOption[]
  generating?: boolean
}>()

const emit = defineEmits<{
  patch: [patch: Record<string, unknown>]
  removeRef: [ref: NodeRef]
  generate: []
  close: []
  continueShot: []
  refine: []
  transformStarted: [anchorNodeId: string]
}>()

const nodeType = computed(() => String(props.node?.type ?? ''))
/** 时间线节点由单一工作台承载全部编辑，任何 dock 面板都不渲染。 */
const isTimelineNode = computed(() => isVideoTimeline(props.node?.data?.timeline))

const dockReadonly = computed(() => {
  if (props.generating) return true
  const status = props.node?.data?.status
  return isNodeGenerating(status) || status === 'uploading'
})

/**
 * AC-1：audio 面板按**目录能力声明**二选一（不按 modelKey 字符串判断）——
 * 当前模型条目声明了 `audioTasks`（Seed-Audio 1.5 六类任务）⇒ 专用面板；否则既有 AudioDockPanel。
 */
const isSeedAudioNode = computed(() => {
  if (!props.node || String(props.node.type) !== 'audio') return false
  const data = props.node.data ?? {}
  const model = resolveGenerationModel('audio', data.audioModel as string | undefined)
  const entry = getModelEntry(catalogModelKeyFromValue(model))
  return (entry?.audioTasks?.length ?? 0) > 0
})

const panelBindings = {
  patch: (patch: Record<string, unknown>) => emit('patch', patch),
  removeRef: (ref: NodeRef) => emit('removeRef', ref),
  generate: () => emit('generate'),
  close: () => emit('close'),
}
</script>

<template>
  <TextDockPanel
    v-if="node && nodeType === 'text'"
    :node="node"
    :upstream="upstream"
    :refs="refs"
    :mentions="mentions"
    :generating="generating"
    :readonly="dockReadonly"
    @patch="panelBindings.patch"
    @remove-ref="panelBindings.removeRef"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
  />
  <PromptDockPanel
    v-else-if="node && nodeType === 'prompt'"
    :node="node"
    :upstream="upstream"
    :refs="refs"
    :mentions="mentions"
    :generating="generating"
    @patch="panelBindings.patch"
    @remove-ref="panelBindings.removeRef"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
  />
  <ImageDockPanel
    v-else-if="node && nodeType === 'image'"
    :node="node"
    :upstream="upstream"
    :refs="refs"
    :mentions="mentions"
    :generating="generating"
    :readonly="dockReadonly"
    @patch="panelBindings.patch"
    @remove-ref="panelBindings.removeRef"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
  />
  <VideoDockPanel
    v-else-if="node && nodeType === 'video' && !isTimelineNode"
    :node="node"
    :upstream="upstream"
    :refs="refs"
    :mentions="mentions"
    :generating="generating"
    :readonly="dockReadonly"
    @patch="panelBindings.patch"
    @remove-ref="panelBindings.removeRef"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
    @continue-shot="emit('continueShot')"
  />
  <SeedAudioDockPanel
    v-else-if="node && nodeType === 'audio' && isSeedAudioNode"
    :node="node"
    :upstream="upstream"
    :refs="refs"
    :mentions="mentions"
    :generating="generating"
    @patch="panelBindings.patch"
    @remove-ref="panelBindings.removeRef"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
    @transform-started="emit('transformStarted', $event)"
  />
  <AudioDockPanel
    v-else-if="node && nodeType === 'audio'"
    :node="node"
    :upstream="upstream"
    :refs="refs"
    :mentions="mentions"
    :generating="generating"
    :readonly="dockReadonly"
    @patch="panelBindings.patch"
    @remove-ref="panelBindings.removeRef"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
  />
  <LegacyDockPanel
    v-else-if="node && !isTimelineNode"
    :node="node"
    :upstream="upstream"
    :mentions="mentions"
    :generating="generating"
    :readonly="dockReadonly"
    @patch="panelBindings.patch"
    @generate="panelBindings.generate"
    @close="panelBindings.close"
  />
</template>
