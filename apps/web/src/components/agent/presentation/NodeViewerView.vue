<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { sameOriginApiMediaUrl } from '@/services/media-url'
import { resolveTextNodeFormat, stripHtmlTags } from '@lnkpi/shared'
import HtmlNodePreview from '@/components/canvas/HtmlNodePreview.vue'
import AppSlider from '@/components/ui/AppSlider.vue'
import { composeAnnotatedImage, type AnnotateMark } from '@/components/mobile/annotate/composeAnnotatedImage'
import { mapMarksToImageSpace } from '@/components/mobile/annotate/mapMarksToImageSpace'
import { renderReviewBaseImage } from '@/components/mobile/annotate/renderReviewBaseImage'
import { useInkOverlay } from '@/components/mobile/annotate/useInkOverlay'
import { useTextToSpeech } from '@/composables/useTextToSpeech'
import { useNodeWaveform } from '@/composables/useNodeWaveform'
import { useCapabilities } from '@/composables/useCapabilities'
import { captureVideoFrame } from '@/composables/useVideoFrameCapture'
import { formatMediaDuration } from '@/utils/mediaInfoFormat'
import { claimAudioPlayback, releaseAudioPlayback } from '@/utils/audioPlayback'
import MobileNodeWaveform from '@/components/mobile/MobileNodeWaveform.vue'
import MobileAnnotationCapsule from '@/components/mobile/MobileAnnotationCapsule.vue'
import MobileViewerChrome, { type MobileViewerChromeAction } from '@/components/mobile/MobileViewerChrome.vue'

/**
 * 全屏查看器（D2 · 2026-10-25 规格 §6.2 / §4.1 P3）
 *
 * ⭐ **两条退出通道**（P3「全屏层必须可退」）：
 *   ① 右上角 **X**（内联 SVG，44px 触控目标）
 *   ② **下滑关闭**（下拉 > 100px；⭐ 2026-10-27 走查③加仲裁规则：
 *      只认下拉（上滑永不关闭——旧实现方向写反成上滑关）+
 *      滚动守卫（可滚动容器 scrollTop>0 时一律不触发））
 *   且**退出即停**——视频 `pause()`、音频 `pause()`、朗读停止。
 *
 * ⚠️ **D2 修订（2026-10-27 真机走查④）**：恢复 **audio** 分支——
 *   不是恢复死分支，而是**正经的音频波形查看器**（全屏波形 + 播放控制 +
 *   可拖进度 + 圈选标注，§4.3 音频底图 = 波形图）。原「音频永不进查看器」
 *   使 §4.3 的音频标注承诺没有全屏载体，真机实证后修订（§14 拍板 D）。
 *
 * ⚠️ **§4.11.5 图标纪律**：原左上 `‹` 是 U+2039 **文本字符**（细笔画、
 *   形态随字重不稳 ⇒ 识别失败）⇒ 改为内联 SVG（照抄 `MobileSheet.vue`
 *   的 `.m-sheet-close svg` 写法：24 网格 + `stroke-width:2` + 圆头）。
 */
const props = withDefaults(
  defineProps<{
    type: 'image' | 'video' | 'audio' | 'text'
    /**
     * 节点数据全量透传（§4.8 审核内容层：pending 时读 status / prompt /
     * imageModel / imageAspect / imageResolution 渲染提议内容层；
     * D2 修订：audio 分支读 url）。
     */
    data?: {
      url?: string
      poster?: string
      content?: string
      /** 文本节点产物格式（plain / markdown / html；与 isHtmlNode 判据同源） */
      format?: string
      status?: string
      prompt?: string
      imageModel?: string
      imageAspect?: string
      imageResolution?: string
      /** 受信级 CSP 分流判据（§5.2）：仅系统 digest 管道写入 'system-digest'。 */
      source?: string
    }
    /**
     * 底部主栏动作（§4.11.6 可达性：高频操作放下方拇指区，顶部只放低频退出类）。
     * ⭐ 如 confirmed 态的「编辑」—— ⛔ 不放右上角（那是低频区）。
     * `icon` 走苹果风内联 SVG（24 网格 + stroke 2 + 圆头），与全站图标纪律一致。
     */
    bottomActions?: Array<{
      key: string
      label: string
      variant?: 'primary' | 'danger'
      icon?: 'pencil' | 'speaker' | 'stop'
    }>
    /**
     * 规格 v1.5 §4.12.2（拍板项 O）：长按唤起的 Menu 是否打开中。
     * 打开时轻暂停媒体；关闭时恢复此前播放态（仅在播才恢复）。
     */
    menuOpen?: boolean
    /** SSE 文本产物「编辑」入口：打开阅读器时直接进入文本就地编辑态 */
    initialEdit?: boolean
    /** 帧截取上下文（由画布页/移动薄壳透传）；缺省时三帧入口禁用而非静默失效。 */
    nodeId?: string
    sessionId?: string
  }>(),
  { bottomActions: () => [], menuOpen: false, initialEdit: false },
)

const emit = defineEmits<{
  (e: 'close'): void
  /**
   * 标注完成（规格 §4.3 L1 + §17-③ v2）：产出「**一张带标记的整图**」+ 意见。
   * ⭐ `imageBlob` 缺省 = **降级**（取不到帧 / 跨域无 CORS ⇒ 只带文字，不静默失败）。
   * §17 v2：`text` = 胶囊意见框文字（拍板③：composer 正文预填；无字 = 纯图带回）。
   */
  (e: 'annotate', payload: { imageBlob?: Blob; degraded: boolean; text?: string }): void
  /** §17-④：编辑态保存（就地改字）⇒ 壳层覆盖磁贴提示词（拍板②：回画布再确认） */
  (e: 'edit-save', prompt: string): void
  /** 问题③ v2：confirmed 文本节点就地编辑保存 ⇒ 壳层 patchNodeData({content})（本地校正产物，不绕 agent） */
  (e: 'content-save', content: string): void
  /** 右上「⋯」= 操作全集（打开与长按同一个 Menu，§4.6 同源同容器） */
  (e: 'more'): void
  /** 底部主栏动作被点击（key 透传；音频 edit 携带 mediaTime——v1.5 Q at mm:ss 链路起点） */
  (e: 'bottom-action', key: string, meta?: { mediaTime?: number }): void
}>()

/** 文本阅读器朗读（规格 §6.2「可朗读、可停」）：朗读状态本地维护，退出即停 */
const tts = useTextToSpeech()
const ttsSpeaking = ref(false)

/** S5（§8 同源）：format:'html' 文本节点 ⇒ embedded 沙箱预览面（无浮层/第二关闭钮，
 *  退出仍归 viewer 自己的 X + 下滑）；朗读源改 strip 后纯文本（§8 节点卡摘要同源）。 */
const isHtmlNode = computed(() =>
  resolveTextNodeFormat((props.data as Record<string, unknown> | undefined)?.format) === 'html',
)

/** 朗读自然结束复位：SpeechSynthesis 在 utterance 结束时派发 'end' 事件
 * （onend 在实例上、不在 SpeechSynthesis 上）。用具名 handler 以便重复朗读时
 * 不累积监听器、卸载时移除。 */
let ttsEndHandler: (() => void) | null = null

function toggleReaderSpeak() {
  if (ttsSpeaking.value) {
    tts.stop()
    ttsSpeaking.value = false
    return
  }
  // ⭐ S5（§8 同源）：html 节点朗读 strip 后纯文本（非 raw html）；
  //   strip 为空（纯标签/脚本）⇒ 无内容可读，同「空文本不出朗读钮」。
  const raw = String((props.data as Record<string, unknown> | undefined)?.content ?? '')
  const text = isHtmlNode.value ? stripHtmlTags(raw) : raw
  if (!text.trim()) return
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined
  if (ttsEndHandler && synth) synth.removeEventListener('end', ttsEndHandler)
  ttsEndHandler = () => {
    ttsSpeaking.value = false
  }
  if (synth) synth.addEventListener('end', ttsEndHandler)
  ttsSpeaking.value = true
  tts.speak(text)
}

onBeforeUnmount(() => {
  if (ttsEndHandler && typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.removeEventListener('end', ttsEndHandler)
  }
  cancelLongPress()
})

/* ── 长按唤起同源 Menu（规格 v1.5 §4.12.2 拍板项 O / G-19）─────────────────
 * 「⋯」按钮退役：长按媒体任意处 = 与画布长按同一 Menu（同一浮层、同一门控，
 * 仅 context='viewer' 裁剪子集）。唤起时媒体轻暂停（pause 不复位），
 * Menu 关闭（menuOpen true→false）恢复此前播放态。
 * ⭐ 手势仲裁：标注态 / 编辑态 / 文本类型（长按留给拖选）/ 音频类型（§4.12.2：
 *   波形/进度拖动手势冲突且无内容类操作诉求）/ 多指 / 位移>10px
 *   一律取消；长按触发后本次触控不得再触发 chrome 点按切换（suppressNextTap）。 */
const LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_PX = 10
let lpTimer: number | null = null
let lpStart: { x: number; y: number } | null = null
const suppressNextTap = ref(false)
const wasPlayingBeforeMenu = ref(false)

function onBodyTouchStart(e: TouchEvent) {
  // 文本（长按留给拖选）/ 音频（§4.12.2：不挂 Menu，波形与进度拖动手势冲突）一律早退
  if (props.type === 'text' || props.type === 'audio') return
  if (annotating.value || editing.value || props.menuOpen) return
  // ⭐ 实施计划 v1.5「第二根手指取消长按」：双指按住缩放时若首指 500ms 内位移
  //    <10px，旧实现只 return 不清计时器 ⇒ 弹 Menu 叠在放大态上、搅乱后续触摸。
  if (e.touches.length !== 1) {
    cancelLongPress()
    return
  }
  const t = e.touches[0]!
  lpStart = { x: t.clientX, y: t.clientY }
  lpTimer = window.setTimeout(fireLongPress, LONG_PRESS_MS)
}

function fireLongPress() {
  lpTimer = null
  lpStart = null
  suppressNextTap.value = true
  if (props.type === 'video' && videoRef.value && !videoRef.value.paused) {
    videoRef.value.pause()
    wasPlayingBeforeMenu.value = true
  }
  emit('more')
}

function onBodyTouchMove(e: TouchEvent) {
  if (!lpTimer || !lpStart) return
  // 多指手势（捏合缩放）期间长按一律作废
  if (e.touches.length > 1) {
    cancelLongPress()
    return
  }
  const t = e.touches[0]
  if (!t) return
  if (Math.hypot(t.clientX - lpStart.x, t.clientY - lpStart.y) > LONG_PRESS_MOVE_PX) cancelLongPress()
}

function cancelLongPress() {
  if (lpTimer !== null) {
    window.clearTimeout(lpTimer)
    lpTimer = null
  }
  lpStart = null
}

function onBodyTouchEnd() {
  const firedLongPress = suppressNextTap.value
  const wasTap = lpTimer !== null && lpStart !== null && !firedLongPress
  cancelLongPress()
  if (firedLongPress) {
    suppressNextTap.value = false
    return
  }
  if (wasTap && !annotating.value && !editing.value) {
    chromeVisible.value = !chromeVisible.value
  }
}

watch(
  () => props.menuOpen,
  (open) => {
    if (open || !wasPlayingBeforeMenu.value) return
    wasPlayingBeforeMenu.value = false
    if (props.type === 'video') void videoRef.value?.play().catch(() => {})
    if (props.type === 'audio') void audioRef.value?.play().catch(() => {})
  },
)

/**
 * 查看器底部主栏动作：外部注入的 bottomActions + 文本节点的「朗读 / 停止」。
 * ⭐ TTS 状态在查看器内局部维护（按钮态切换 + 退出即停），不走页面层 handler。
 * pending 节点决策层优先，故朗读按钮让位（决策层见壳层 viewerBottomActions）。
 */
const nodeData = computed(() => (props.data ?? {}) as Record<string, unknown>)
const isPendingNode = computed(() =>
  ['pending_confirm', 'pending'].includes(String(nodeData.value.status ?? '')),
)
const hasProduct = computed(() => Boolean(String(nodeData.value.url ?? '').trim()))

/**
 * pending 审核内容层（规格 §4.8 修订，2026-10-26）：
 * propose_generation 的产物要**确认后**才生成 ⇒ pending 打开查看器时无 url 可看。
 * ⛔ 此时**禁止**渲染空媒体区（历史缺陷：满屏 `--lnk-surface-canvas` 黑底 +
 * 只剩底部决策按钮，R2-T2「空白全屏」在 pending 分支复活）。
 * ✅ 改为渲染「审核内容层」：提议提示词全文 + 参数只读摘要——
 * 磁贴放不下的长提示词在这里全量可读，确认 / 拒绝因此有据可依。
 */
const showReviewLayer = computed(() => isPendingNode.value && !hasProduct.value)
const reviewPrompt = computed(() => String(nodeData.value.prompt ?? '').trim())

/** 参数只读摘要：与磁贴 proposeParams 同源（缺省模型不猜、不显示占位） */
const reviewParams = computed(() => {
  const d = nodeData.value
  const model = d.imageModel ?? d.videoModel ?? d.textModel ?? d.audioModel
  const parts: string[] = []
  if (typeof model === 'string' && model.trim()) parts.push(model.trim())
  if (typeof d.imageAspect === 'string' && d.imageAspect.trim()) parts.push(d.imageAspect.trim())
  if (typeof d.imageResolution === 'string' && d.imageResolution.trim()) parts.push(d.imageResolution.trim())
  return parts.join(' · ')
})

/* ── chrome 三态（规格 v1.5 §4.12.4 拍板项 P / G-20）──────────────────────
 * 点按媒体 ⇒ X + 迷你操作条整体淡出（iOS Photos 范式）；再点淡入。
 * 隐藏态下滑/上滑关闭恒可用（手势在根容器，P3 不依赖 chrome）。
 * 标注态/编辑态为任务模式，不参与 chrome 切换。 */
const chromeVisible = ref(true)

/** 底栏动作 → chrome 迷你项（图标映射 §4.12.6；key 契约不变）。
 *  问题③：action 自带 icon（pencil/speaker/stop）优先生效——朗读停止态切 stop。 */
const chromeActions = computed<MobileViewerChromeAction[]>(() =>
  resolvedBottomActions.value.map((a) => ({
    key: a.key,
    label: a.label,
    icon:
      a.icon ??
      (a.key === 'annotate' ? 'marker' : a.key === 'tts' ? 'speaker' : 'pencil'),
  })),
)

function onChromeAction(key: string) {
  if (key === 'tts') {
    toggleReaderSpeak()
    return
  }
  onBottomAction(key)
}

const resolvedBottomActions = computed(() => {
  // 问题③ v2：编辑态底栏收敛为唯一动作【退出编辑】——对标圈选态【取消圈选】
  // （HIG：模态任务期只保留任务内动作；朗读同步退场，保存语义 = 退出即落盘）。
  if (contentEditing.value) {
    return [{ key: 'content-exit', label: '退出编辑', icon: 'pencil' as const }]
  }
  // §17-④：编辑态下底栏 = 取消/保存（就地改字，保存回画布覆盖磁贴——拍板②）
  if (editing.value) {
    return [
      { key: 'edit-cancel', label: '取消' },
      { key: 'edit-save', label: '保存', variant: 'primary' as const },
    ]
  }
  // ⭐ 标注聚焦模式（2026-10-28 真机反馈③）：圈选态下底栏收敛为**唯一动作**
  //   [取消圈选] —— 改词/朗读等全部退场（HIG：模态任务期只保留任务内动作；
  //   此前改词紫卡仍钉在底栏，圈选流程里出现改词流程 UI = 场景错位）。
  if (annotating.value) {
    return [{ key: 'annotate', label: '取消圈选' }]
  }
  const base = props.bottomActions ?? []
  // ⭐ 入口统一（真机反馈①）：非文本节点且壳层未带 annotate 动作时，
  //   注入 [圈选] 进工具栏（与改词同几何等宽胶囊；原浮动圆钮退役）。
  //   pending 节点壳层已带【批注】⇒ 不重复注入。
  //   v1.5 Q（§4.12.8）：音频不注入圈选——波形圈选判伪功能，改走 at mm:ss 时间戳。
  const hasAnnotate = base.some((a) => a.key === 'annotate')
  const needsAnnotate =
    props.type !== 'text' && props.type !== 'audio' && !showReviewLayer.value && !hasAnnotate
  const actions: Array<{
    key: string
    label: string
    variant?: 'primary' | 'danger'
    icon?: 'pencil' | 'speaker' | 'stop'
  }> = needsAnnotate
    ? [{ key: 'annotate', label: '圈选' }, ...base]
    : [...base]
  const isText = props.type === 'text'
  // ⭐ S5：hasText 判据与朗读源同源——html 节点用 strip 后文本（纯标签不出朗读钮）
  const rawContent = String(nodeData.value.content ?? '')
  const hasText = Boolean((isHtmlNode.value ? stripHtmlTags(rawContent) : rawContent).trim())
  if (isText && hasText && !isPendingNode.value) {
    actions.push({
      key: 'tts',
      label: ttsSpeaking.value ? '停止' : '朗读',
      icon: ttsSpeaking.value ? 'stop' : 'speaker',
    })
  }
  return actions
})

/**
 * 底部主栏动作分发（§17 v2）：`annotate` / pending 的 `edit` 在 viewer 内消化
 * （批注态 / 编辑态都沿用原 viewer，⛔ 不跳新页），其余照旧上抛壳层。
 */
function onBottomAction(key: string) {
  if (key === 'annotate') {
    editing.value = false
    contentEditing.value = false
    if (annotating.value) exitAnnotate()
    else enterAnnotate()
    return
  }
  // 问题③ v2：confirmed 文本节点【编辑】⇒ 就地进入编辑态（不弹 sheet、不关查看器；
  // 朗读即停；html 产物不裸编辑源码 ⇒ 照旧上抛壳层走 agent 改词流）。
  if (key === 'edit' && props.type === 'text' && !isPendingNode.value && !isHtmlNode.value) {
    if (annotating.value) exitAnnotate()
    if (ttsSpeaking.value) toggleReaderSpeak()
    contentDraft.value = String(nodeData.value.content ?? '')
    contentEditing.value = true
    return
  }
  if (contentEditing.value && key === 'content-exit') {
    contentEditing.value = false
    const next = contentDraft.value
    // 退出即保存：内容有变化才落盘（清空/未改不打扰），无独立保存按钮
    if (next && next !== String(nodeData.value.content ?? '')) emit('content-save', next)
    return
  }
  if (key === 'edit' && isPendingNode.value) {
    // §17-④：pending 提议 ⇒ 编辑态就地改字（改词 sheet 在提议卡场景退役）
    annotating.value = false
    capsuleVisible.value = false
    editText.value = reviewPrompt.value
    editing.value = true
    return
  }
  if (editing.value && key === 'edit-cancel') {
    editing.value = false
    return
  }
  if (editing.value && key === 'edit-save') {
    editing.value = false
    emit('edit-save', editText.value.trim())
    return
  }
  // v1.5 Q：音频 edit 携带 mediaTime（当前播放时刻）⇒ 页面层预填编辑器意见 at mm:ss
  const meta =
    key === 'edit' && props.type === 'audio' && Number.isFinite(audioRef.value?.currentTime ?? NaN)
      ? { mediaTime: audioRef.value!.currentTime }
      : undefined
  emit('bottom-action', key, meta)
}

/* ── 标注态（L1：只有一支笔 —— 手指自由圈选；共享 useInkOverlay）──────────
 *   ⭐ 2026-10-28 W-26/W-27 真机修复：此前此处与全文层各自实现画笔且同犯
 *   「bitmap 尺寸从未设置」bug（默认 300×150 被拉伸全屏 ⇒ 手指笔画大多落在
 *   bitmap 外不可见）——现收敛到共享组合式（DPR bitmap + Pointer Events +
 *   rAF 重绘 + 中点贝塞尔平滑），修一次两处生效。marks 坐标空间不变（CSS 像素），
 *   合成图（composeAnnotatedImage）零适配。 */
const annotating = ref(false)
/** 画笔实时预览用的覆盖层 canvas */
const inkCanvas = ref<HTMLCanvasElement | null>(null)
/** §17-③：胶囊意见框可见（**首笔落定即弹**，无「完成」步骤） */
const capsuleVisible = ref(false)
const ink = useInkOverlay({
  canvas: inkCanvas,
  active: annotating,
  // 首笔落定即弹胶囊（§17-③）：落定时 marks 已含该笔
  onStrokeEnd: () => {
    capsuleVisible.value = true
  },
})
/** §17-④：编辑态（就地改字，沿用原 viewer，⛔ 不弹 sheet） */
const editing = ref(false)
const editText = ref('')

/** 问题③ v2（2026-10-31 真机裁决）：confirmed 文本节点就地编辑态 ——
 *  完全沿用全屏阅读面版式（.viewer-reader 同款 textarea：无盒、无边框、无标题、
 *  无独立保存按钮——过度设计退役），只读 → 可编辑而已；
 *  底栏【编辑】⇄【退出编辑】透明胶囊切换（对标圈选态【取消圈选】）。 */
const contentEditing = ref(false)
const contentDraft = ref('')

/** SSE 文本产物「编辑」入口：阅读器挂载即进就地编辑态（与底栏【编辑】同一条分支）。 */
watch(
  () => [props.initialEdit, props.type, props.data] as const,
  ([initialEdit, type]) => {
    if (initialEdit && type === 'text' && !isPendingNode.value && !isHtmlNode.value) {
      contentDraft.value = String((props.data as Record<string, unknown> | undefined)?.content ?? '')
      contentEditing.value = true
    }
  },
  { immediate: true },
)

/** 进入标注态（§17-③：底栏【批注】1 步进入）。
 * v1.5 Q（G-23）：视频先暂停再记当前帧时刻 ⇒ 胶囊草稿自动前缀「第 m:ss 帧：」。 */
function enterAnnotate() {
  annotating.value = true
  ink.reset()
  capsuleVisible.value = false
  if (props.type === 'video' && videoRef.value) {
    videoRef.value.pause()
    annotateTime.value = videoRef.value.currentTime
  }
}

/** 视频标注时刻（圈选时的当前帧；非视频恒 0） */
const annotateTime = ref(0)
/** G-23：胶囊草稿自动前缀（仅视频；可删改）。 */
const capsuleDraftPrefix = computed(() =>
  props.type === 'video'
    ? `第 ${formatMediaDuration(annotateTime.value) ?? '0:00'} 帧：`
    : '',
)

/** 退出标注态（放弃：清标记收胶囊） */
function exitAnnotate() {
  annotating.value = false
  ink.reset()
  capsuleVisible.value = false
}

/**
 * 胶囊 ⚓ ⇒ 合成「带标记的整图」+ 意见一并上抛。
 * ⭐ 视频先 `pause()` 再取当前帧；⛔ 跨域无 CORS 头 / toBlob 失败 ⇒ **诚实降级**
 *   （只带文字，不静默失败）。拍板③：意见作为 composer 正文预填（图不烧字）。
 */
async function onCapsuleAnchor(payload: { text: string }) {
  capsuleVisible.value = false
  const allMarks = ink.marks.value
  annotating.value = false
  const text = payload.text.trim()
  if (!allMarks.length) {
    emit('annotate', { degraded: true, text })
    return
  }
  try {
    const base = await captureBaseImage()
    if (!base) {
      emit('annotate', { degraded: true, text })
      return
    }
    // ⭐ 坐标逆映射（2026-10-28 真机反馈②「标记漂移」）：marks 是屏幕空间，
    //   合成图是图像自然空间 —— 必须经 contain/zoom 逆映射，否则必然错位。
    //   映射不成立（元素缺失等）⇒ 诚实降级（⛔ 静默错位比没有截图更有害）。
    const mappedMarks = mapMarksForCompose()
    if (!mappedMarks) {
      emit('annotate', { degraded: true, text })
      return
    }
    const composed = composeAnnotatedImage(base.image, base.width, base.height, mappedMarks)
    const blob = await new Promise<Blob | null>((resolve) => composed.toBlob(resolve, 'image/png'))
    if (!blob) {
      emit('annotate', { degraded: true, text })
      return
    }
    emit('annotate', { imageBlob: blob, degraded: false, text })
  } catch {
    // 跨域污染 / toBlob 失败 ⇒ 诚实降级
    emit('annotate', { degraded: true, text })
  }
}

/**
 * marks（ink 画布空间）→ 底图空间（image/video = 自然尺寸；审核层 = 1:1 CSS）。
 * image/video：经 `mapMarksToImageSpace` 做 contain + W-5 zoom 逆映射；
 * 审核层：底图按 reviewRef 的 clientWidth/Height 重绘 ⇒ 与 ink 画布同为
 * viewer-body 尺寸，天然 1:1（历史上未漂移的真因）。
 * audio/text：无底图（v1.5 Q 音频不圈选；文本走文字引用）⇒ 返回 null（诚实降级）。
 */
function mapMarksForCompose(): AnnotateMark[] | null {
  if (showReviewLayer.value) {
    return ink.marks.value
  }
  const inkEl = inkCanvas.value
  const inkRect = inkEl?.getBoundingClientRect()
  if (!inkRect) return null
  const type = props.type
  if (type !== 'image' && type !== 'video') return null
  const el =
    type === 'image'
      ? (imgElRef.value as HTMLImageElement | null)
      : (videoRef.value as HTMLVideoElement | null)
  const r = el?.getBoundingClientRect()
  if (!el || !r) return null
  const nw = type === 'image' ? (el as HTMLImageElement).naturalWidth : (el as HTMLVideoElement).videoWidth
  const nh = type === 'image' ? (el as HTMLImageElement).naturalHeight : (el as HTMLVideoElement).videoHeight
  return mapMarksToImageSpace(ink.marks.value, {
    elRect: { left: r.left, top: r.top, width: r.width, height: r.height },
    elWidth: el.offsetWidth,
    elHeight: el.offsetHeight,
    naturalWidth: nw,
    naturalHeight: nh,
    inkRect: { left: inkRect.left, top: inkRect.top },
  })
}

/** 取底图（图片 = 同源化后的图；视频 = 暂停后的当前帧；⭐ pending 审核层 = 整屏重绘） */
async function captureBaseImage(): Promise<{ image: CanvasImageSource; width: number; height: number } | null> {
  // §17-③（§9 #49）：审核内容层的底图 =「屏幕」⇒ 分层重绘提示词 + 参数摘要，
  // 不依赖产物（此刻本就无产物）——视频/音频提议同样成立，无 CORS / 取帧问题。
  if (showReviewLayer.value) {
    const el = reviewRef.value
    const w = Math.max(320, el?.clientWidth || 390)
    const h = Math.max(480, el?.clientHeight || 640)
    const c = renderReviewBaseImage({
      prompt: reviewPrompt.value,
      paramsLine: reviewParams.value ? `参数：${reviewParams.value}` : '',
      width: w,
      height: h,
    })
    return { image: c, width: w, height: h }
  }
  const type = props.type
  if (type === 'video') {
    const video = videoRef.value
    if (!video) return null
    video.pause()
    const w = video.videoWidth || video.clientWidth
    const h = video.videoHeight || video.clientHeight
    if (!w || !h) return null
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(video, 0, 0, w, h)
    return { image: c, width: w, height: h }
  }
  // v1.5 Q（§4.12.8）：音频波形底图分支删除——音频不圈选（none），不会走到这里。
  // 图片：⛔ 必须**同源化**后再 drawImage（否则 canvas 被污染 ⇒ toBlob 抛错）
  const url = String((props.data as Record<string, unknown> | undefined)?.url ?? '')
  if (!url) return null
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = sameOriginApiMediaUrl(url)
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('底图加载失败'))
  })
  const w = img.naturalWidth
  const h = img.naturalHeight
  if (!w || !h) return null
  return { image: img, width: w, height: h }
}

/** 视频元素引用（退出即停用） */
const videoRef = ref<HTMLVideoElement | null>(null)

/* ── 三帧截取入口（spec 2026-12-31 §6.4：与工作台共用服务端 service，零客户端 toBlob 产物） ── */
const frameCaptureCapabilities = useCapabilities()
const frameCaptureBusy = ref(false)
const frameCaptureNotice = ref('')
const viewerCaptureBlockReason = computed(() => {
  if (!frameCaptureCapabilities.videoFrameCaptureEnabled?.value) {
    return frameCaptureCapabilities.videoFrameCaptureDisabledReason?.value || '服务端帧截取未启用'
  }
  if (!props.nodeId || !props.sessionId) return '缺少画布上下文'
  return ''
})
async function onViewerCapture(mode: 'first' | 'last' | 'current') {
  if (viewerCaptureBlockReason.value || frameCaptureBusy.value || !props.nodeId || !props.sessionId) return
  // F12 教训：先 pause 再取 currentTime，避免播放中取值漂移。
  videoRef.value?.pause()
  const atSec = mode === 'current' && Number.isFinite(videoRef.value?.currentTime)
    ? videoRef.value!.currentTime
    : undefined
  frameCaptureBusy.value = true
  frameCaptureNotice.value = ''
  try {
    const res = await captureVideoFrame({ sessionId: props.sessionId, nodeId: props.nodeId, mode, scope: 'source', atSec })
    frameCaptureNotice.value = res.ok
      ? `${res.result?.deduped ? '已复用帧' : '已截取'} · ${res.result?.title ?? ''}`
      : `截帧失败：${res.error ?? '未知错误'}`
  } finally {
    frameCaptureBusy.value = false
  }
}

/* ── 图片双指缩放（W-5 · 拍板 I1 隐含底线，2026-10-27 S2 批次）──────────────
 * 双指捏合 ⇒ scale 1..4；放大后单指 = 平移（不再参与关闭判定）；
 * 缩回 1 ⇒ 位移复位。⭐ 仲裁纪律：发生捏合/平移的本次触控一律**不触发关闭**
 * （gestureConsumed），与评审 C1「画笔手势不参与关闭」同型。 */
const imgScale = ref(1)
const imgTx = ref(0)
const imgTy = ref(0)
const pinchState = ref<{ initDist: number; initScale: number; initTx: number; initTy: number; initMidX: number; initMidY: number } | null>(null)
const panLast = ref<{ x: number; y: number } | null>(null)
/** 本次触控已消费（捏合/平移）⇒ touchend 不做关闭判定 */
const gestureConsumed = ref(false)
/** 缩放中的 img 元素引用（平移边界按其渲染尺寸折算） */
const imgElRef = ref<HTMLImageElement | null>(null)

const imgTransformStyle = computed(() =>
  props.type === 'image'
    ? {
        transform: `translate(${imgTx.value}px, ${imgTy.value}px) scale(${imgScale.value})`,
        willChange: 'transform' as const,
      }
    : undefined,
)

function pinchDistance(e: TouchEvent): number {
  const a = e.touches[0]!
  const b = e.touches[1]!
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function pinchMidpoint(e: TouchEvent): { x: number; y: number } {
  const a = e.touches[0]!
  const b = e.touches[1]!
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
}

/** 平移边界：放大后允许把图边缘拉进视口，但不许拖出白边（±(scale-1)·半尺寸） */
function clampPan(tx: number, ty: number): { x: number; y: number } {
  const el = imgElRef.value
  const hw = (el?.clientWidth ?? 320) / 2
  const hh = (el?.clientHeight ?? 480) / 2
  const limX = (imgScale.value - 1) * hw
  const limY = (imgScale.value - 1) * hh
  return { x: Math.max(-limX, Math.min(limX, tx)), y: Math.max(-limY, Math.min(limY, ty)) }
}

function resetImageZoom() {
  imgScale.value = 1
  imgTx.value = 0
  imgTy.value = 0
  pinchState.value = null
  panLast.value = null
}

// 节点切换（组件复用场景）⇒ 缩放态复位，不把上一张图的 zoom 带进下一张
watch(
  () => props.data?.url,
  () => {
    resetImageZoom()
    chromeVisible.value = true
  },
)

/* ── 音频波形查看器（D2 修订 2026-10-27，走查④）────────────────────── */
const audioRef = ref<HTMLAudioElement | null>(null)
const audioPlaying = ref(false)
const audioCurrent = ref(0)
const audioDuration = ref(0)
/** 波形真源与磁贴同一 composable（peaks 占位/真实 + 模块级 url 去重）。
 *  ⭐ 评审 I2：仅音频提供 url——图片/视频打开时不发起任何波形解码请求。 */
const { peaks: wavePeaks, source: waveSource, loading: waveLoading } = useNodeWaveform({
  nodeId: () => (props.type === 'audio' ? props.data?.url : undefined),
  url: () => (props.type === 'audio' ? props.data?.url : undefined),
})

/* ⭐ 2026-11-05：音频播放态 = 媒体事件驱动 + 乐观反馈 + 失败回滚。
 * 旧实现只有 @play/@pause（无 @ended），短音频自然播完后 audioPlaying 残留 true，
 * 下一次点击走 pause() 而非 play() ⇒ 真机「偶发点了没反应」；play() 被拒也不回滚。 */
function onAudioPlay() {
  audioPlaying.value = true
  claimAudioPlayback(audioRef.value)
}

function onAudioPause() {
  audioPlaying.value = false
  releaseAudioPlayback(audioRef.value)
}

function onAudioEnded() {
  audioPlaying.value = false
  audioCurrent.value = 0
  releaseAudioPlayback(audioRef.value)
}

function toggleAudioPlay() {
  const el = audioRef.value
  if (!el) return
  if (audioPlaying.value) {
    el.pause()
    return
  }
  audioPlaying.value = true
  try {
    const p = el.play() as Promise<void> | undefined
    if (p && typeof p.catch === 'function') {
      p.catch(() => { audioPlaying.value = false })
    }
  } catch {
    /* jsdom 无媒体实现：保留乐观态，真实浏览器由 @play/@pause 校正 */
  }
}

function onAudioTime() {
  audioCurrent.value = audioRef.value?.currentTime ?? 0
}

function onAudioMeta() {
  const d = audioRef.value?.duration
  if (d != null && Number.isFinite(d)) audioDuration.value = d
}

function onAudioSeek(v: number) {
  const el = audioRef.value
  if (el && Number.isFinite(v)) {
    el.currentTime = v
    audioCurrent.value = v
  }
}

const audioTimeLabel = computed(
  () => `${formatMediaDuration(audioCurrent.value) ?? '0:00'} / ${formatMediaDuration(audioDuration.value) ?? '--:--'}`,
)

/** 波形已播进度（iOS 语音备忘录范式：不靠颜色块表达播放态） */
const audioProgress = computed(() =>
  audioDuration.value > 0 ? Math.min(1, audioCurrent.value / audioDuration.value) : 0,
)

onBeforeUnmount(() => {
  // 直接卸载（非 close 路径）也要让出播放权，避免「viewer 关了但磁贴还在响」
  const el = audioRef.value
  if (el && !el.paused) {
    try { el.pause() } catch { /* 元素已卸载 */ }
  }
  releaseAudioPlayback(el)
})

/* ── 音频播放倍速（2026-11-06 收敛）────────────────────────────────────
 * `playbackRate` 是 HTMLMediaElement 的 JS API，audio/video 都有；但「原生控件条
 * 是否画出倍速菜单」由浏览器自绘、非标准保证：iOS Safari 的 <video controls>
 * 常带 1× 速率按钮，<audio controls> 的控件条一般没有。因此：
 * - 视频：完全交给原生 <video controls>（本项目 <video> 已挂 controls），删除
 *   自绘倍速按钮——它既与原生菜单重复（两套速率真源不同步），又钉在原生控件条
 *   左端压住播放键/进度滑竿。
 * - 音频：<audio> 无 controls，波形/播放/进度/倍速全部自绘，倍速是唯一速率入口。
 * ⛔ 旧注释「iOS 原生 <audio controls> 自带速率菜单」是错误陈述，勿再引用。 */
const PLAYBACK_RATES = [1, 1.5, 2, 0.5] as const
const rateIdx = ref(0)
const playbackRate = computed(() => PLAYBACK_RATES[rateIdx.value]!)
const rateLabel = computed(() => `${playbackRate.value}x`)

function cyclePlaybackRate() {
  rateIdx.value = (rateIdx.value + 1) % PLAYBACK_RATES.length
  const el = audioRef.value
  if (el) el.playbackRate = playbackRate.value
}

/** 可滚动内容容器（文本阅读器等）—— 滚动守卫的真源（§6.2 退出表仲裁规则） */
const readerRef = ref<HTMLElement | null>(null)
const reviewRef = ref<HTMLElement | null>(null)

/** 下滑手势：起始 Y 与当前 Y；起始时滚动容器的 scrollTop（守卫用） */
const touchStartY = ref(0)
const touchCurrentY = ref(0)
const touchStartScrollTop = ref(0)

/** 下滑关闭阈值（px）—— 超过即视为"往下滑关闭" */
const SWIPE_CLOSE_THRESHOLD = 100

/* ⭐ 2026-11-05 真机回归（双指放大后松手自动关闭）：
 * 旧状态机没有「本次手势是否真正结束」的概念。真机 pinch 会派发**两次** touchend
 * （touches 2→1→0）：第一次就把 gestureConsumed 清成 false、touchStartY 归零成
 * 非法起点 0；两次抬指之间残留的单指 touchmove 又把 touchCurrentY 写成绝对
 * clientY（几百 px）⇒ 第二次 touchend 算出 deltaY = 420 − 0 > 100 ⇒ requestClose()
 * ⇒ 缩放态连同 ink 笔画/圈选载体一起被卸载，无法驻留放大态。
 * 现引入 swipeArmed：只有「单指起始、未被缩放/多指消费、所有手指都已抬起」
 * 的手势才允许做关闭判定；其余一律只复位不关闭。 */
const swipeArmed = ref(false)

/** 所有手指抬起 / 系统接管时一次性复位；绝不留下「起点 0 + 绝对坐标」的组合 */
function resetTouchGesture() {
  pinchState.value = null
  panLast.value = null
  gestureConsumed.value = false
  swipeArmed.value = false
  touchStartY.value = 0
  touchCurrentY.value = 0
  touchStartScrollTop.value = 0
}

/** 统一退出入口：先停播放，再 emit close */
function requestClose() {
  // G-3 退出即停：媒体先停（守卫钉死 pause 距函数头 ≤200 字符）
  videoRef.value?.pause()
  audioRef.value?.pause()
  tts.stop()
  ttsSpeaking.value = false
  // 问题③ v2：编辑态直接关闭 ⇒ 先落盘再退（备忘录式自动保存，不留静默丢失）
  if (contentEditing.value) {
    contentEditing.value = false
    const next = contentDraft.value
    if (next && next !== String(nodeData.value.content ?? '')) emit('content-save', next)
  }
  emit('close')
}

function onTouchStart(e: TouchEvent) {
  // ⭐ 评审 C1：标注态画笔手势不参与关闭判定——任何 >100px 的圈选笔画
  // 都不得关掉查看器（否则收笔后异步合成还没 emit，节点已被清空，标注静默丢失）。
  if (annotating.value) return
  // ⭐ W-5：图片双指捏合进入缩放态——本次手势被消费，不参与关闭判定。
  if (props.type === 'image' && e.touches.length === 2) {
    const mid = pinchMidpoint(e)
    pinchState.value = {
      initDist: pinchDistance(e),
      initScale: imgScale.value,
      initTx: imgTx.value,
      initTy: imgTy.value,
      initMidX: mid.x,
      initMidY: mid.y,
    }
    gestureConsumed.value = true
    swipeArmed.value = false
    panLast.value = null
    return
  }
  // ⭐ W-5：放大态（scale>1）单指 = 平移——同样消费掉，不触发关闭。
  if (props.type === 'image' && imgScale.value > 1 && e.touches.length === 1) {
    panLast.value = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY }
    gestureConsumed.value = true
    swipeArmed.value = false
    return
  }
  // 非图片 / 未进 pinch 的多指手势同样不参与关闭判定（评审 I5）
  if (e.touches.length > 1) {
    gestureConsumed.value = true
    swipeArmed.value = false
    return
  }
  gestureConsumed.value = false
  swipeArmed.value = true
  const y = e.touches?.[0]?.clientY ?? 0
  touchStartY.value = y
  touchCurrentY.value = y
  // ⭐ 滚动守卫（2026-10-27 走查③）：touchstart 时记下滚动位置，
  // 只有从顶部（scrollTop ≤ 0）开始的手势才允许累计成「下滑关闭」；
  // 阅读器滚动途中一律不触发（长文误关根因之二）。
  touchStartScrollTop.value = (readerRef.value ?? reviewRef.value)?.scrollTop ?? 0
}

/**
 * 可滚动内容是否已到底（⭐ 回归⑤：上滑关闭的判据）。
 * - 媒体查看器（图/视频/音频）无可滚动内容 ⇒ 恒 true（上滑任意位置可关）；
 * - 文本阅读器 / 审核内容层 ⇒ 仅滚到底后才 true（滚动途中上滑 = 读下文，永不关）。
 */
function scrollContentAtBottom(): boolean {
  const el = readerRef.value ?? reviewRef.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 2
}

function onTouchMove(e: TouchEvent) {
  // ⭐ W-5：双指捏合 ⇒ 缩放 + 双指中点平移；缩回 1 时位移复位。
  if (pinchState.value && e.touches.length === 2) {
    const s = pinchState.value
    const scale = Math.max(1, Math.min(4, s.initScale * (pinchDistance(e) / s.initDist)))
    imgScale.value = scale
    const mid = pinchMidpoint(e)
    if (scale > 1) {
      const p = clampPan(s.initTx + (mid.x - s.initMidX), s.initTy + (mid.y - s.initMidY))
      imgTx.value = p.x
      imgTy.value = p.y
    } else {
      imgTx.value = 0
      imgTy.value = 0
    }
    return
  }
  // ⭐ W-5：放大态单指平移。
  if (panLast.value && e.touches.length === 1 && imgScale.value > 1) {
    const p = clampPan(
      imgTx.value + (e.touches[0]!.clientX - panLast.value.x),
      imgTy.value + (e.touches[0]!.clientY - panLast.value.y),
    )
    imgTx.value = p.x
    imgTy.value = p.y
    panLast.value = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY }
    return
  }
  // ⭐ 评审 I5：多点触控（捏合/换指）时 touches[0] 身份会跳变 ⇒ 位移不可信，
  // 冻结本次手势（当前点回拨到起点），并把本次手势标记为已消费。
  if (e.touches.length > 1) {
    gestureConsumed.value = true
    swipeArmed.value = false
    touchCurrentY.value = touchStartY.value
    return
  }
  // ⭐ 缩放/多指手势期间（含第一根手指抬起后的残留单指）绝不累计关闭位移：
  //    touchCurrentY 一旦写成绝对 clientY，配合已归零的起点就会被误判成几百 px 下滑。
  if (!swipeArmed.value || gestureConsumed.value) {
    touchCurrentY.value = touchStartY.value
    return
  }
  touchCurrentY.value = e.touches?.[0]?.clientY ?? touchCurrentY.value
}

/** 系统接管手势（来电/通知）⇒ 只复位，不触发关闭（评审 M6）；
 *  缩放态/消费标记一并清掉，避免残留状态污染下一次手势。 */
function onTouchCancel(e?: TouchEvent) {
  const remaining = e?.touches?.length ?? 0
  if (remaining > 0) {
    pinchState.value = null
    panLast.value = null
    return
  }
  resetTouchGesture()
}

function onTouchEnd(e?: TouchEvent) {
  // ⭐ 真机双指 pinch：每根手指各派发一次 touchend（touches 2→1→0）。
  //    还有手指在屏上 ⇒ 本次手势未结束：只收掉缩放态，绝不做关闭判定，
  //    也绝不能提前清掉 gestureConsumed（旧实现正是清在这里，导致第二次误关）。
  const remaining = e?.touches?.length ?? 0
  if (remaining > 0) {
    pinchState.value = null
    panLast.value = null
    return
  }
  // 消费掉的手势（捏合 / 平移 / 多指）：只复位，不关闭 ⇒ 放大态得以驻留
  if (gestureConsumed.value || pinchState.value) {
    resetTouchGesture()
    return
  }
  // ⭐ 评审 C1：标注态（含收笔后的异步合成期间）不触发关闭
  if (annotating.value) {
    resetTouchGesture()
    return
  }
  // 无 touchstart 起点（或系统已接管）⇒ 位移不可信，不做判定
  if (!swipeArmed.value) {
    resetTouchGesture()
    return
  }
  // ⭐ 方向判据（2026-10-27 走查③修）：currentY − startY > 0 才是「下拉」。
  // 旧实现 startY − currentY > 100 = **上滑**关闭（方向写反），长文上滑滚动
  // 正中判据 ⇒ 读几行就回到画布。上滑永不关闭（iOS Photos 惯例：下滑关）。
  const deltaY = touchCurrentY.value - touchStartY.value
  if (deltaY > SWIPE_CLOSE_THRESHOLD && touchStartScrollTop.value <= 0) {
    requestClose()
  } else if (-deltaY > SWIPE_CLOSE_THRESHOLD && scrollContentAtBottom()) {
    // ⭐ 回归⑤（真机二轮）：**双向关闭**。下拉在真机被浏览器下拉刷新/边缘回弹
    // 抢手势（passive 监听无法 preventDefault），体感「基本不可用」⇒ 恢复用户
    // 习惯的上滑关闭，但加**到底守卫**：媒体查看器（无可滚动内容）上滑任意位置
    // 可关；长文/审核层仅在滚到底后上滑才关——走查③「滚动途中永不关」不回退。
    requestClose()
  }
  resetTouchGesture()
}

defineExpose({ videoRef })
</script>

<template>
  <!-- ⛔ 必须 Teleport 到 body（规格 §13.2/B3）：viewer 渲染在 shell 内部时，
       祖先链上的 blur/transform 创建的 stacking context 会把 fixed 层困在局部
       context 内，被 body 层 z=--lnk-z-chrome 的顶栏盖住（viewer 按钮被挡事故）。 -->
  <Teleport to="body">
  <div
    class="mobile-node-viewer"
    :class="{ 'chrome-hidden': !chromeVisible }"
    role="dialog"
    aria-modal="true"
    data-testid="mobile-viewer"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="onTouchCancel"
  >
    <!--
      规格 v1.5 §4.12.2（拍板项 O）：「⋯」按钮退役——长按媒体唤起同源 Menu
      （CanvasPage.openMobileNodeMenuFromViewer → 与画布长按同一浮层，仅 context 裁剪）。
      右上仅 X 一枚（G-19）。
    -->
    <!--
      ⭐ 2026-10-27 真机回归③④结构性修复：媒体区收进 `.viewer-body`（flex:1 +
      position:relative），底部主栏改**文档流**（原 absolute bottom:0 把同位钉底的
      圈选 / 倍速 / 音频控制条全部盖住——音频播/停/拖/圈选与视频倍速「不可用」的根因）。
      圈选 / 倍速的 absolute 锚点随之变为 body 底部 ⇒ 恒在主栏上方，互不遮挡。
      v1.5：长按手势挂本容器（媒体区），测试锚 mobile-viewer-body。
    -->
    <div
      class="viewer-body"
      data-testid="mobile-viewer-body"
      @touchstart.passive="onBodyTouchStart"
      @touchmove.passive="onBodyTouchMove"
      @touchend="onBodyTouchEnd"
      @touchcancel="onBodyTouchEnd"
    >
    <!--
      标注入口（L1 · §4.3）：**显式进入**标注态（⛔ 不做隐式双击手势 ——
      单指拖动已是媒体滚动/缩放，隐式手势在移动端极易误触）。
      ⭐ 2026-10-28 真机反馈①：浮动圆钮与底栏【改词】是两套几何（圆形 pill vs
      通栏紫卡）⇒ **入口统一进底部工具栏**（resolvedBottomActions 注入
      `圈选`，与改词同几何等宽胶囊；HIG：同级动作同一组件形态）。
      本浮动键退役；pending 审核层依旧只走底栏【批注】键。
    -->

    <!-- 画笔覆盖层（标注态：单指不再滚动/缩放，touch-action:none；
         Pointer Events 采集 + bitmap 尺寸/DPR 由 useInkOverlay 负责——W-26/W-27 真机修复） -->
    <canvas
      v-show="annotating"
      ref="inkCanvas"
      class="viewer-ink"
      data-testid="mobile-viewer-ink"
      @pointerdown.stop="ink.onPointerDown"
      @pointermove.stop="ink.onPointerMove"
      @pointerup.stop="ink.onPointerUp"
      @pointercancel.stop="ink.onPointerCancel"
    />

    <!-- pending 无产物 ⇒ 审核内容层（提示词全文 + 参数只读），⛔ 禁空黑媒体区。
         §17-④：编辑态就地把提示词换 textarea（原 viewer 内切换，不弹 sheet）；
         §17-③：批注态锁滚动（touch-action:none，V-17a）。 -->
    <div
      v-if="showReviewLayer"
      ref="reviewRef"
      class="viewer-review"
      :class="{ 'is-annotating': annotating }"
      data-testid="mobile-viewer-review"
    >
      <p class="viewer-review-title" data-testid="mobile-viewer-review-title">待确认 · 提议内容</p>
      <textarea
        v-if="editing"
        v-model="editText"
        class="viewer-review-edit"
        data-testid="mobile-viewer-review-edit"
      />
      <p v-else-if="reviewPrompt" class="viewer-review-prompt" data-testid="mobile-viewer-review-prompt">{{ reviewPrompt }}</p>
      <p v-if="reviewParams" class="viewer-review-params" data-testid="mobile-viewer-review-params">{{ reviewParams }}</p>
    </div>
    <img
      v-else-if="type === 'image' && data?.url"
      ref="imgElRef"
      :src="data.url"
      class="viewer-media"
      :class="{ 'is-zoomed': imgScale > 1 }"
      :style="imgTransformStyle"
      alt=""
    />
    <video
      v-else-if="type === 'video' && data?.url"
      ref="videoRef"
      :src="data.url"
      controls
      class="viewer-media"
    />
    <div v-if="type === 'video' && data?.url" class="viewer-frame-capture" data-nv-frame-capture>
      <button type="button" data-nv-capture-first :disabled="Boolean(viewerCaptureBlockReason) || frameCaptureBusy" :title="viewerCaptureBlockReason || '截取视频首帧 · 本地抽帧不消耗积分'" @click.stop="onViewerCapture('first')">首帧</button>
      <button type="button" data-nv-capture-current :disabled="Boolean(viewerCaptureBlockReason) || frameCaptureBusy" :title="viewerCaptureBlockReason || '截取当前播放时刻的画面'" @click.stop="onViewerCapture('current')">当前帧</button>
      <button type="button" data-nv-capture-last :disabled="Boolean(viewerCaptureBlockReason) || frameCaptureBusy" :title="viewerCaptureBlockReason || '截取视频尾帧（出点减一帧）'" @click.stop="onViewerCapture('last')">尾帧</button>
      <span v-if="frameCaptureNotice" class="viewer-frame-capture__notice" data-nv-capture-notice>{{ frameCaptureNotice }}</span>
    </div>
    <!-- 音频波形查看器（D2 修订 2026-10-27，走查④）：全屏波形 + 播放控制 + 可拖进度 -->
    <div v-else-if="type === 'audio'" class="viewer-audio" data-testid="mobile-viewer-audio">
      <audio
        ref="audioRef"
        :src="data?.url"
        preload="metadata"
        @play="onAudioPlay"
        @pause="onAudioPause"
        @ended="onAudioEnded"
        @timeupdate="onAudioTime"
        @loadedmetadata="onAudioMeta"
      />
      <div class="viewer-audio-wave">
        <MobileNodeWaveform
          :peaks="wavePeaks"
          :source="waveSource"
          :loading="waveLoading"
          :progress="audioProgress"
        />
      </div>
      <div
        class="viewer-audio-controls"
        @touchstart.stop
        @touchmove.stop
        @touchend.stop
        @touchcancel.stop
      >
        <button
          class="viewer-audio-play"
          type="button"
          :aria-label="audioPlaying ? '暂停' : '播放'"
          data-testid="mobile-viewer-audio-play"
          @click="toggleAudioPlay"
        >
          <svg v-if="!audioPlaying" viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
            <path d="M8 5v14l11-7z" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
            <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
          </svg>
        </button>
        <div class="viewer-audio-seek">
          <AppSlider
            :model-value="audioCurrent"
            :min="0"
            :max="audioDuration || 0"
            :step="0.1"
            aria-label="播放进度"
            @update:model-value="onAudioSeek"
          />
        </div>
        <span class="viewer-audio-time">{{ audioTimeLabel }}</span>
        <!-- 倍速归位到底部播放控制条（2026-11-06）：<audio> 无 controls ⇒ 波形/播放/
             进度/倍速全部自绘，倍速是唯一速率入口。原钉在波形区右上，与右上 X
             （z-index:4）重叠 36×40px 被压住；移入控制条后随 chrome 整体显隐，
             沉浸态不留孤立的常驻第三类控件（§4.12.5 顶部只放退出类）。 -->
        <button
          class="viewer-speed viewer-audio-speed"
          :class="{ 'viewer-speed-hidden': !chromeVisible }"
          type="button"
          :aria-label="`倍速 ${rateLabel}`"
          data-testid="mobile-viewer-speed"
          @click="cyclePlaybackRate"
        >
          {{ rateLabel }}
        </button>
      </div>
    </div>
    <!-- S5：text 分支——format:'html' ⇒ embedded 沙箱预览面（HtmlNodePreview embedded
         自带 iframe 沙箱与 CSP；退出/触控/reduced-motion 契约全部归 viewer 本体）；
         无 format ⇒ 既有纯文本阅读器路径不变（G3）。扁平 v-else-if 链：不引入嵌套
         <template>（design-token 守卫按首个闭合标签切片，嵌套会截断 Teleport 校验）。 -->
    <HtmlNodePreview
      v-else-if="type === 'text' && isHtmlNode"
      class="viewer-reader viewer-reader--html"
      :content="String(data?.content ?? '')"
      :trusted="String(data?.source ?? '') === 'system-digest'"
      embedded
    />
    <!-- 问题③ v2：编辑态 = 同一阅读面版式的 textarea（无盒无边框无标题，
         只读 → 可编辑而已；数据流 contentDraft → 退出/关闭时 content-save） -->
    <textarea
      v-else-if="type === 'text' && contentEditing"
      v-model="contentDraft"
      class="viewer-reader viewer-reader-edit"
      data-testid="mobile-viewer-content-edit"
      aria-label="编辑文本内容"
    />
    <div v-else-if="type === 'text'" ref="readerRef" class="viewer-reader">{{ data?.content }}</div>

    <!-- §17-③ 胶囊意见框：首笔落定即弹（in-viewer 内联浮条，可继续补画）；
         v1.5 Q：视频标注草稿自动前缀「第 m:ss 帧：」（可删改）。
         ⭐ v-if 外提 = 弹出即新实例（text 以 draftPrefix 初始化）——
         规避 Teleport stub / fragment diff 下的多实例与 watch 时序坑。 -->
    <MobileAnnotationCapsule
      v-if="capsuleVisible"
      :visible="capsuleVisible"
      :draft-prefix="capsuleDraftPrefix"
      @anchor="onCapsuleAnchor"
      @dismiss="capsuleVisible = false"
    />

    <!-- ⭐ 2026-11-06：视频自绘倍速按钮退役。原生 <video controls> 自带播放/进度/
         时间/全屏，iOS Safari 与 Chrome 的控件条通常还带 1× 速率菜单；自绘胶囊既
         与原生菜单形成两套不同步的速率真源，又钉在 .viewer-body 左下正压住原生
         控件条左端。视频倍速一律交给原生控件，本项目不再提供第二套入口。 -->
    </div><!-- /viewer-body -->

    <!--
      查看 chrome（规格 v1.5 §4.12.4 P）：右上 X + 自隐迷你操作条。
      fragment 双根 ⇒ 条仍与 .viewer-body 同层（文档流兄弟，回归③④契约保持）。
    -->
    <MobileViewerChrome
      :visible="chromeVisible"
      :actions="chromeActions"
      @close="requestClose"
      @action="onChromeAction"
    />
  </div>
  </Teleport>
</template>

<style scoped>
/* 全屏查看器（D-B）：fixed 贴视口（2026-10-20 定位契约：fixed 而非 absolute 贴 100vh） */
.mobile-node-viewer {
  position: fixed;
  inset: 0;
  z-index: var(--lnk-z-overlay);
  display: flex;
  flex-direction: column;
  padding-top: env(safe-area-inset-top);
  background: var(--lnk-surface-canvas);
  box-sizing: border-box;
  /* 下滑手势：纵向滚动交由内部媒体处理，横向不拦 */
  touch-action: pan-y;
  /* ⭐ 回归⑤：压住浏览器下拉刷新 / 边缘回弹对手势的抢占（passive 监听无法
     preventDefault，浏览器层不退让则下拉关闭真机形同虚设） */
  overscroll-behavior: none;
}

/* ⭐ 回归③④：媒体区容器——flex:1 吃掉底部主栏以外的全部空间；
   position:relative 作为圈选 / 倍速 / 画布覆盖层的定位锚点（此前锚到
   容器 bottom 区，被底部主栏整体盖住）。 */
.viewer-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* ⭐ W-5：缩放变换不得溢出媒体区（盖住底栏/顶栏） */
  overflow: hidden;
}

/* 标注入口按钮（44px 触控目标，§4.11.6）—— 2026-10-28 浮动圆钮退役：
   入口统一进底部工具栏（真机反馈①两套几何并存），.viewer-annotate 样式随迁。 */

/* 音频倍速胶囊（2026-11-06 归位）：**文档流**内，属于底部播放控制条，
   不再是 .viewer-body 上的 absolute 浮层（原左下压住原生视频控件条、音频右上
   与 X 重叠）。视频已退役自绘倍速，本类只服务音频。 */
.viewer-speed {
  position: static;
  display: inline-flex;
  flex: none;
  min-width: var(--lnk-touch-target);
  height: var(--lnk-touch-target);
  align-items: center;
  justify-content: center;
  padding: 0 var(--lnk-space-2);
  border: none;
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-surface-overlay);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-sm);
  font-weight: var(--lnk-weight-medium);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: opacity var(--lnk-duration-base) var(--lnk-ease-decelerate);
}

/* 随 chrome 沉浸态整体淡出：与右上 X / 底部操作条同一显隐节奏。
   ⛔ 用 opacity 不用 display/visibility —— 控制条是 flex 行，移除节点会让
   进度滑竿突然变宽（跳变），沉浸态也要保持几何稳定。 */
.viewer-speed-hidden {
  opacity: 0;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .viewer-speed {
    transition: none;
  }
}

/* 画笔覆盖层：标注态独占手势（touch-action: none ⇒ 单指不滚动/缩放） */
.viewer-ink {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  touch-action: none;
}

/* 灯箱媒体：contain 整图可见（不裁切），撑满返回条之外的剩余空间 */
.viewer-media {
  flex: 1;
  min-height: 0;
  width: 100%;
  object-fit: contain;
}

.viewer-frame-capture {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--lnk-space-2);
  padding: var(--lnk-space-2);
}
.viewer-frame-capture > button {
  min-height: var(--lnk-touch-target);
  padding: 0 var(--lnk-space-3);
  border: 0.5px solid var(--lnk-glass-topline);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-surface-glass);
  color: var(--lnk-text-primary);
  cursor: pointer;
}
.viewer-frame-capture > button:disabled { opacity: 0.45; cursor: not-allowed; }
.viewer-frame-capture__notice {
  width: 100%;
  text-align: center;
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-xs);
}

/* 短文阅读器：可滚动 + 底部安全区留白 */
.viewer-reader {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--lnk-space-2) var(--lnk-space-4) calc(var(--lnk-space-4) + env(safe-area-inset-bottom));
  font-size: var(--lnk-text-base);
  line-height: var(--lnk-lh-base);
  color: var(--lnk-text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

/* 问题③ v2：编辑态 textarea 复用 .viewer-reader 全部版式（字体/行高/颜色/内边距），
   仅去掉输入控件默认皮肤——无盒、无边框、无标题，视觉与只读阅读面零差异。 */
.viewer-reader-edit {
  font: inherit;
  color: inherit;
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  width: 100%;
  caret-color: var(--lnk-accent);
  -webkit-appearance: none;
  appearance: none;
}

/* 音频波形查看器（D2 修订 2026-10-27）：波形居中 + 底部控制条 */
.viewer-audio {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: var(--lnk-space-4);
  padding: var(--lnk-space-4) var(--lnk-space-4) calc(var(--lnk-space-8) + env(safe-area-inset-bottom));
}

/* 音频倍速：控制条内的最后一枚控件（播放 → 进度 → 时间 → 倍速）。
   ⛔ 不再 absolute 锚波形区右上：那里是右上 X（z-index:4）的独占区，
   旧版 36×40px 重叠且倍速 z-index:3 被压住。 */

.viewer-audio-wave {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
}

.viewer-audio-controls {
  display: flex;
  align-items: center;
  gap: var(--lnk-space-3);
}

/* ⭐ 2026-11-05 真机反馈：退役实心品牌紫圆钮。它一度是 viewer 里唯一的大色块，
   与 MobileViewerChrome §4.12.5「⛔ 禁实心大色块」及 Apple HIG Deference/Clarity
   相悖；且前景误用签名面令牌 --lnk-accent-on-signature（浅紫压深紫，对比度不足）。
   改用与右上 X / 底部毛玻璃操作条同源的叠层材质 + 中性前景：同几何、同按压反馈。
   播放态由 play.fill / pause.fill 图标 + 波形已播进度表达（Never rely on color alone）。 */
.viewer-audio-play {
  display: inline-flex;
  width: var(--lnk-touch-target);
  height: var(--lnk-touch-target);
  align-items: center;
  justify-content: center;
  flex: none;
  border: 0.5px solid var(--lnk-glass-topline);
  border-radius: var(--lnk-radius-full);
  background: var(--lnk-surface-glass);
  -webkit-backdrop-filter: blur(var(--lnk-glass-blur)) saturate(160%);
  backdrop-filter: blur(var(--lnk-glass-blur)) saturate(160%);
  color: var(--lnk-text-primary);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: transform var(--lnk-duration-base) var(--lnk-ease-decelerate),
    background var(--lnk-duration-base) var(--lnk-ease-decelerate);
}

.viewer-audio-play:active {
  transform: scale(0.92);
  background: var(--lnk-pressed-overlay);
}

@media (prefers-reduced-motion: reduce) {
  .viewer-audio-play {
    transition: none;
  }

  .viewer-audio-play:active {
    transform: none;
  }
}

.viewer-audio-seek {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  min-height: var(--lnk-touch-target);
}

.viewer-audio-time {
  flex: none;
  font-size: var(--lnk-text-sm);
  color: var(--lnk-text-muted);
  font-variant-numeric: tabular-nums;
}

/* pending 审核内容层（§4.8 修订）：提示词全文 + 参数只读摘要，可滚动 */
.viewer-review {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--lnk-space-4) var(--lnk-space-4) calc(var(--lnk-space-5) + env(safe-area-inset-bottom));
}

/* §17-③（V-17a）：批注态下审核层锁滚动 —— 单指拖动 = 画笔，位移必须为 0 */
.viewer-review.is-annotating {
  touch-action: none;
  overflow: hidden;
  user-select: none;
}

/* §17-④：编辑态就地改字（沿用原 viewer，不弹 sheet） */
.viewer-review-edit {
  width: 100%;
  min-height: 40vh;
  box-sizing: border-box;
  padding: var(--lnk-space-3);
  border: 1px solid var(--lnk-accent);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-base);
  line-height: var(--lnk-lh-base);
  resize: none;
}

.viewer-review-title {
  margin-bottom: var(--lnk-space-2);
  font-size: var(--lnk-text-sm);
  line-height: var(--lnk-lh-sm);
  color: var(--lnk-text-secondary);
}

.viewer-review-prompt {
  font-size: var(--lnk-text-base);
  line-height: var(--lnk-lh-base);
  color: var(--lnk-text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.viewer-review-params {
  margin-top: var(--lnk-space-3);
  font-size: var(--lnk-text-sm);
  line-height: var(--lnk-lh-sm);
  color: var(--lnk-text-secondary);
}
</style>
