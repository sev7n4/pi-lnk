<script setup lang="ts">
import { computed, inject, useAttrs } from 'vue'
import { useAgentMobileLayout } from '@/composables/useAgentMobileLayout'
import {
  MOBILE_NODE_OPEN_VIEWER_KEY,
  MOBILE_NODE_TOGGLE_SELECT_KEY,
  type MobileNodeToggleSelectFn,
  isViewableNodeType,
  MOBILE_NODE_OPEN_EDITOR_KEY,
  MOBILE_NODE_OPEN_PROMPT_REVIEW_KEY,
  CANVAS_NODE_RETRY_KEY,
  type MobileNodeOpenViewerFn,
  type MobileNodeOpenEditorFn,
  type MobileNodeOpenPromptReviewFn,
  type CanvasNodeRetryFn,
} from '@/composables/canvasNodeActions'
import { resolveMobileNodeTapIntent } from '@/composables/mobileNodeOpenPolicy'
import CanvasNodeImage from './CanvasNodeImage.vue'
import CanvasNodeVideo from './CanvasNodeVideo.vue'
import CanvasNodeAudio from './CanvasNodeAudio.vue'
import CanvasNodeText from './CanvasNodeText.vue'
import CanvasNodeCharacterCard from './CanvasNodeCharacterCard.vue'
import MobileNodeTile from '@/components/mobile/MobileNodeTile.vue'

const props = defineProps<{
  id: string
  type: 'image' | 'video' | 'audio' | 'text' | 'characterCard'
  data?: any
}>()

const attrs = useAttrs()
const { isMobileLayout } = useAgentMobileLayout()

const legacy: Record<string, any> = {
  image: CanvasNodeImage,
  video: CanvasNodeVideo,
  audio: CanvasNodeAudio,
  text: CanvasNodeText,
  /** ⭐ 角色卡复合节点（2026-12-30，推翻 D1「画布不做角色卡节点类型」） */
  characterCard: CanvasNodeCharacterCard,
}

// ⭐ 角色卡复合节点在移动端**沿用同一组件**（不做磁贴降级）：
//   它的核心是「三视图图 + 音色胶囊 + 版本徽标」，磁贴形态承载不了这套语义。
const Target = computed(() =>
  isMobileLayout.value && props.type !== 'characterCard' ? MobileNodeTile : (legacy[props.type] as any),
)

// 移动端 tap / open-reader → 打开全屏查看器（图灯箱/视频播放/文本阅读器）；
// 由 CanvasPage 经注入键承接，避免组件树深处的节点直接依赖画布壳层。
const openViewer = inject<MobileNodeOpenViewerFn>(MOBILE_NODE_OPEN_VIEWER_KEY, () => {})
// R2-T2：空节点 tap → 编辑 sheet（不再开空白全屏）。
const openEditor = inject<MobileNodeOpenEditorFn>(MOBILE_NODE_OPEN_EDITOR_KEY, () => {})
// G1（§4.7.1，2026-10-27 S1）：磁贴提示词 chips → 提示词全文审核层（独立载体，§4.8.1）。
const openPromptReview = inject<MobileNodeOpenPromptReviewFn>(
  MOBILE_NODE_OPEN_PROMPT_REVIEW_KEY,
  () => {},
)

/**
 * tap 意图由纯函数单一判定（审阅焦点 #2：策略不在三处各写一遍）。
 * - viewer：有产物节点（pending / confirmed / 失败但有旧产物）→ 全屏查看器
 *   （D2 修订 2026-10-27：含 audio 波形查看器）
 * - editor：编辑 sheet（编辑器入口改走长按 Menu；单击不进编辑器）
 * - none：空 / 生成中 / 失败且无旧产物 → 无 op（轻提示由磁贴给出，不开任何全屏层）
 *   （'inline' 已随 D2 修订退役——音频与其他类型同一状态门控）
 *
 * ⭐ D1/D3（2026-10-25 规格 §5.1 · 铁律 P1「单击 = 查看」）：'none' 必须
 *   **既不开 viewer 也不开 editor**——否则空节点又回到 R2 的「空白全屏」症状。
 */
function onTileOpen() {
  // ⭐ 角色卡复合节点：移动端**不参与** viewer/editor 意图
  //   （它不是「可查看的媒体类型」⇒ 不打开全屏查看器，也不进编辑 sheet）
  const type = props.type === 'characterCard' ? null : props.type
  if (!type) return
  const node = { id: props.id, type, data: props.data }
  const intent = resolveMobileNodeTapIntent(node)
  if (intent === 'viewer') {
    // D2 修订（2026-10-27）：audio 回归可查看（波形查看器）⇒ 守卫只拦未知类型
    if (isViewableNodeType(node.type)) {
      openViewer({ id: node.id, type: node.type, data: node.data })
    }
    return
  }
  if (intent === 'editor') {
    openEditor(node)
    return
  }
  // 'none'：无 op + 轻提示（提示由 MobileNodeTile 给出）——不开 viewer / editor
}

/**
 * R3-T3：失败态磁贴的「重试」→ 复用桌面同一注入键 `CANVAS_NODE_RETRY_KEY`
 * （桌面角标 `NodeTaskCornerActions` 走的也是它）⇒ ⛔ 不新建重试通路，
 * 移动端与桌面共用同一套重试语义（换模型重试等 overrides 也自动可用）。
 */
const retryNode = inject<CanvasNodeRetryFn | null>(CANVAS_NODE_RETRY_KEY, null)
function onTileRetry() {
  if (!retryNode) return
  void retryNode(props.id)
}

/**
 * D4 / H1（§4.9 选择模式）：磁贴在选择模式下轻点 = 切换选中（不开查看器）。
 * ⭐ 走注入键由 CanvasPage 承接（与 tap / retry 同款分层，⛔ 不让磁贴直接依赖壳层）。
 */
const toggleSelectNode = inject<MobileNodeToggleSelectFn>(MOBILE_NODE_TOGGLE_SELECT_KEY, () => {})
function onTileToggleSelect() {
  toggleSelectNode(props.id)
}

/**
 * G1（§4.7 / §4.7.1，2026-10-27 S1 批次）：磁贴提示词 chips 单击 ⇒ 打开
 * **提示词全文审核层**。与 tap 同款分层（注入键由 CanvasPage 承接），
 * ⛔ 不复用 openViewer——全文层是独立载体（§4.8.1 禁塞回 viewer）。
 */
function onTileOpenPromptReview() {
  // ⭐ 角色卡复合节点没有提示词 ⇒ 不进提示词全文审核层
  const type = props.type === 'characterCard' ? null : props.type
  if (!type) return
  openPromptReview({ id: props.id, type, data: props.data })
}
</script>

<template>
  <component
    :is="Target"
    v-bind="attrs"
    :id="id"
    :type="type"
    :data="data"
    @tap="onTileOpen"
    @open-reader="onTileOpen"
    @open-prompt-review="onTileOpenPromptReview"
    @retry="onTileRetry"
    @toggle-select="onTileToggleSelect"
  />
</template>
