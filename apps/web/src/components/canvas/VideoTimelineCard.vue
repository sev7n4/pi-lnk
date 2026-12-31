<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import {
  clipDurationSec,
  formatTimecode,
  thumbnailTileCountForWidth,
  visualDurationSec,
  type FrameCaptureMode,
  type TimelineOp,
  type VideoTimeline,
} from '@lnkpi/shared'
import { createEditSession, type VideoTimelineEditSession } from '@/composables/useVideoTimelineEditSession'
import { fetchTimelineSources, submitTimelineOps, type TimelineSource } from '@/composables/useVideoTimelineEdit'
import { captureVideoFrame, parseTimecodeInput } from '@/composables/useVideoFrameCapture'
import { fetchVideoThumbnailStrip } from '@/services/video-timeline-thumbnails'
import { useCapabilities } from '@/composables/useCapabilities'
import { useCanvasEditorStore } from '@/stores/canvasEditor'
import { useTimelineAxis } from '@/components/timeline/useTimelineAxis'
import TimelineRuler from '@/components/timeline/TimelineRuler.vue'
import TimelinePlayhead from '@/components/timeline/TimelinePlayhead.vue'
import TimelineClip from '@/components/timeline/TimelineClip.vue'
import TimelineAudioLane from '@/components/timeline/TimelineAudioLane.vue'
import { resolveMediaUrl } from '@/services/api-base'

/**
 * 单一视频时间线工作台（PC 与移动端共用同一个组件、同一套 DOM 与交互）。
 *
 * 设计裁决（2026-12-24 用户拍板）：
 * - 上沿整块只有预览窗：无独立顶栏、无片段属性面板；播放/时间码/进度/全屏叠在预览窗底部。
 * - 全部操作按钮图标化（内联 SVG + title 具体禁用原因），不出现「进入编辑模式」按钮。
 * - 以现有迷你时间线为基底叠加剪映式多轨：共享 useTimelineAxis 的 ruler / V1 / A1 / A2 / 贯穿播放头。
 * - 预览语义诚实（禁造数/禁自报）：已成片播 data.url；草稿按播放头切当前片段原 url 并标注
 *   「片段预览 · 非合成」。浏览器端无合成器，真合成预览不在本组件范围。
 * - compact 仅切换 CSS 尺寸令牌，不增删 DOM、不改交互、不做设备判定。
 */
const props = withDefaults(defineProps<{
  nodeId: string
  timeline: VideoTimeline
  status?: string
  /**
   * 可注入覆盖（默认读服务端能力位）；便于单测隔离。
   *
   * ⛔ 必须是 `boolean | null` 而非 `boolean`：Vue 对 Boolean 类型 prop 做**布尔转换**
   * （缺省 ⇒ `false`），若写成 `boolean` 则 `props.renderEnabled ?? 能力位` 永远取到
   * `false`（`false` 不是 nullish）⇒ 能力位形同虚设、按钮恒禁用。
   * 用 `null` 显式表达「未注入」即可解除转换。
   */
  renderEnabled?: boolean | null
  /** 具体禁用原因（缺省不得留空 tooltip）。 */
  renderDisabledReason?: string
  /** 成片 url（data.url）；存在时预览窗播成片，否则播片段。 */
  finalVideoUrl?: string
  /** 节点请求的画面比例（16:9 / 9:16 …），用于预览窗居中画面框。 */
  aspectRatio?: string
  /** 可注入素材源（缺省挂载时从服务端回读）。 */
  sources?: TimelineSource[]
  /** 仅尺寸差异：移动端紧凑尺寸，PC 常规尺寸。 */
  compact?: boolean
  /** 已脱离画布缩放、以 1:1 呈现（⤢ 恢复媒体全屏预览，播放头命中区恢复 14px）。 */
  expanded?: boolean
  /** 帧截取能力可注入覆盖（默认读服务端能力位）；便于单测隔离。类型同 `renderEnabled`（`boolean | null`，禁 Boolean 转换）。 */
  captureEnabled?: boolean | null
  /** 帧截取具体禁用原因（缺省不得留空 tooltip）。 */
  captureDisabledReason?: string
}>(), {
  // 显式 null 默认值：解除 Vue 对 Boolean prop 的缺省转换（见上）。
  renderEnabled: null,
  captureEnabled: null,
})

const emit = defineEmits<{
  'request-render': []
  'op': [op: TimelineOp]
  'expand': []
}>()

const route = useRoute()
const editor = useCanvasEditorStore()
const sessionId = computed(() => route.params.sessionId as string | undefined)
const capabilities = useCapabilities()
const { videoTimelineRenderEnabled, videoTimelineRenderDisabledReason } = capabilities
const renderEnabled = computed(() => props.renderEnabled ?? videoTimelineRenderEnabled.value)
const disabledReason = computed(() => props.renderDisabledReason ?? videoTimelineRenderDisabledReason.value)
// 可选链兼容既有单测的 useCapabilities 替身（仅 mock render 两字段时 fail-closed）。
const captureReady = computed(() => props.captureEnabled ?? capabilities.videoFrameCaptureEnabled?.value ?? false)
const captureDisabledReason = computed(() => props.captureDisabledReason ?? capabilities.videoFrameCaptureDisabledReason?.value ?? '服务端帧截取未启用')
const timelineStatus = computed(() => props.status ?? 'draft')

const session: VideoTimelineEditSession = createEditSession(props.timeline, props.sources)
watch(() => props.sources, (next) => session.setSources(next), { deep: true })
// 服务端回读/WS 刷新时同步基准；有未提交操作时绝不覆盖用户编辑态。
watch(() => props.timeline, (next) => {
  if (!session.canUndo.value) session.reset(next)
})

const previewTimeline = computed(() => session.preview.value.timeline ?? props.timeline)
const playheadSec = ref(0)
const selectedNodeId = ref<string | null>(null)
const saveError = ref('')
const audioSources = ref<TimelineSource[]>(props.sources ?? [])
watch(() => props.sources, (next) => { audioSources.value = next ?? [] }, { deep: true })
onMounted(() => {
  if (!props.sources) {
    void fetchTimelineSources(sessionId.value ?? '').then((list) => {
      audioSources.value = list
      session.setSources(list)
    })
  }
})

/** 缩略图条：每片段一条雪碧图（派生预览物，非权威；失败即退回色块）。 */
const thumbStripEnabled = computed(() => capabilities.videoThumbnailStripEnabled?.value === true)
const thumbByNode = reactive<Record<string, { url: string; key: string }>>({})
const inflightThumbs = new Set<string>()

const visualTracks = computed(() => {
  const t = previewTimeline.value
  const order = new Map(t.trackOrder.map((id, i) => [id, i]))
  return t.tracks
    .filter((x) => x.type === 'video' || x.type === 'image')
    .sort((a, b) => (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0))
})
const audioTracks = computed(() => previewTimeline.value.tracks.filter((x) => x.type === 'audio'))
const totalSec = computed(() => visualDurationSec(previewTimeline.value))
const axis = useTimelineAxis({
  totalSec: () => totalSec.value,
  viewportWidth: () => (props.compact ? 320 : 760),
})

/**
 * 懒加载缩略图：仅当能力位开启时按片段请求；同 key（节点+量化区间+联数）只发一次。
 * 失败（null）不写 thumbByNode ⇒ 模板退回色块（spec 图 3）。
 */
watchEffect(() => {
  if (!thumbStripEnabled.value) return
  const sid = sessionId.value
  if (!sid) return
  for (const track of visualTracks.value) {
    if (track.type !== 'video') continue
    const inSec = track.sourceInSec ?? 0
    const outSec = track.sourceOutSec ?? (inSec + clipDurationSec(track))
    const count = thumbnailTileCountForWidth(axis.secToPx(clipDurationSec(track)))
    const key = `${track.nodeId}|${Math.floor(inSec)}|${Math.ceil(outSec)}|${count}`
    if (thumbByNode[track.nodeId]?.key === key) continue
    if (inflightThumbs.has(key)) continue
    inflightThumbs.add(key)
    void fetchVideoThumbnailStrip({
      sessionId: sid,
      nodeId: track.nodeId,
      sourceInSec: inSec,
      sourceOutSec: outSec,
      count,
    })
      .then((res) => {
        if (res?.url) thumbByNode[track.nodeId] = { url: res.url, key }
      })
      .finally(() => inflightThumbs.delete(key))
  }
})

const visualStarts = computed(() => {
  const starts = new Map<string, number>()
  let acc = 0
  for (const t of visualTracks.value) {
    starts.set(t.nodeId, acc)
    acc += clipDurationSec(t)
  }
  return starts
})
const snapEdges = computed(() => {
  const edges = [0, totalSec.value]
  for (const t of visualTracks.value) {
    const start = visualStarts.value.get(t.nodeId) ?? 0
    edges.push(start, start + clipDurationSec(t))
  }
  for (const a of audioTracks.value) edges.push(a.startSec, a.startSec + a.durationSec)
  return edges
})

/** 坏数据防御：与服务端 validateTimeline 前后呼应，绝不渲染一片黑轨让用户误以为没素材。 */
const badData = computed(() =>
  !Number.isFinite(totalSec.value)
  || totalSec.value <= 0
  || visualTracks.value.some((t) => !Number.isFinite(t.durationSec) || t.durationSec <= 0),
)

/** 当前播放头所在的视觉片段（片段预览的取源依据）。 */
const activeVisual = computed(() => {
  const list = visualTracks.value
  if (!list.length) return undefined
  for (const t of list) {
    const start = visualStarts.value.get(t.nodeId) ?? 0
    if (playheadSec.value >= start && playheadSec.value < start + clipDurationSec(t)) {
      return { track: t, start }
    }
  }
  const last = list[list.length - 1]!
  return { track: last, start: visualStarts.value.get(last.nodeId) ?? 0 }
})
const isFinalPreview = computed(() => Boolean(props.finalVideoUrl))
const previewTrack = computed(() => {
  if (isFinalPreview.value) return undefined
  const a = activeVisual.value
  return a?.track.type === 'video' && a.track.url ? a.track : undefined
})
const previewUrl = computed(() =>
  isFinalPreview.value
    ? resolveMediaUrl(String(props.finalVideoUrl))
    : (previewTrack.value ? resolveMediaUrl(previewTrack.value.url) : ''),
)
const previewTitle = computed(() =>
  isFinalPreview.value ? (props.timeline.export.fileName || '成片') : (previewTrack.value?.title ?? ''),
)
const previewBadge = computed(() => (isFinalPreview.value ? '成片预览' : '片段预览 · 非合成'))
/** 当前源内的起播秒：成片直接等于播放头；片段 = sourceIn + 播放头相对片段起点的偏移。 */
const previewStartOffset = computed(() => {
  if (isFinalPreview.value) return Math.max(0, playheadSec.value)
  const a = activeVisual.value
  const t = a?.track
  if (!a || !t) return 0
  return Math.max(0, (t.sourceInSec ?? 0) + (playheadSec.value - a.start))
})

/**
 * 严格播放头命中：既有 activeVisual 为预览体验有「回退最后一段」兜底，
 * 但截帧绝不能用相邻片段顶替（spec §6.1 / AC9），故另算严格命中。
 */
const strictActiveVisual = computed(() => {
  for (const t of visualTracks.value) {
    const start = visualStarts.value.get(t.nodeId) ?? 0
    if (playheadSec.value >= start && playheadSec.value < start + clipDurationSec(t)) {
      return { track: t, start }
    }
  }
  return undefined
})
const captureSourceNodeId = computed(() =>
  isFinalPreview.value
    ? props.nodeId
    : (strictActiveVisual.value?.track.type === 'video' ? strictActiveVisual.value.track.nodeId : ''),
)
const isSwitchingSource = ref(false)
let switchTimer: ReturnType<typeof setTimeout> | undefined

const videoRef = ref<HTMLVideoElement | null>(null)
const isPlaying = ref(false)

function timecode(sec: number) {
  const fps = 25
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0)
  const totalFrames = Math.round(clamped * fps)
  const f = totalFrames % fps
  const totalWholeSec = Math.floor(totalFrames / fps)
  const s = totalWholeSec % 60
  const m = Math.floor(totalWholeSec / 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`
}
function syncVideoToPlayhead() {
  const video = videoRef.value
  if (!video || !previewUrl.value) return
  const offset = previewStartOffset.value
  try {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = Math.min(video.duration - 0.01, offset)
    } else {
      video.currentTime = offset
    }
  } catch {
    // jsdom / 未就绪时忽略；loadedmetadata 会再同步一次
  }
}
function seek(sec: number) {
  playheadSec.value = Math.min(totalSec.value, Math.max(0, sec))
  void nextTick(syncVideoToPlayhead)
}
async function togglePlay() {
  const video = videoRef.value
  if (!video || !previewUrl.value) return
  if (isPlaying.value) {
    video.pause?.()
    isPlaying.value = false
    return
  }
  syncVideoToPlayhead()
  try {
    await video.play?.()
    isPlaying.value = true
  } catch {
    isPlaying.value = false
  }
}
function onTimeUpdate() {
  const video = videoRef.value
  if (!video || !isPlaying.value) return
  if (isFinalPreview.value) {
    playheadSec.value = Math.min(totalSec.value, Math.max(0, video.currentTime))
    return
  }
  const a = activeVisual.value
  const t = a?.track
  if (!a || !t) return
  const local = Math.max(0, video.currentTime - (t.sourceInSec ?? 0))
  // 片段尾部：播放头推到下一段起点，watch 负责切源（不伪造帧）
  if (local + 0.05 >= clipDurationSec(t)) {
    const idx = visualTracks.value.findIndex((x) => x.nodeId === t.nodeId)
    const next = visualTracks.value[idx + 1]
    if (next) seek(visualStarts.value.get(next.nodeId) ?? 0)
    else pauseAtEnd()
    return
  }
  playheadSec.value = Math.min(totalSec.value, a.start + local)
}
function pauseAtEnd() {
  videoRef.value?.pause?.()
  isPlaying.value = false
  playheadSec.value = totalSec.value
}
watch(previewUrl, () => {
  // 切源期间禁止截帧：防止截到切源前的旧帧（spec §7.2 预览诚实性护栏）。
  isSwitchingSource.value = true
  if (switchTimer) clearTimeout(switchTimer)
  switchTimer = setTimeout(() => { isSwitchingSource.value = false }, 150)
  if (isPlaying.value) void nextTick(syncVideoToPlayhead)
})
onBeforeUnmount(() => { if (switchTimer) clearTimeout(switchTimer) })
/** 放大：画布缩放态的 compact 工作台先以 1:1 脱离画布容器；1:1/PC 态再放大媒体预览。 */
function requestFullscreen() {
  if (props.compact && !props.expanded) {
    emit('expand')
    return
  }
  const url = previewUrl.value
  if (!url) return
  editor.openMediaPreview({
    url,
    kind: 'video',
    label: previewTitle.value,
    nodeId: props.nodeId,
  })
}

/* ---- 编辑操作（全部落到已支持的 TimelineOp 白名单） ---- */
function apply(op: TimelineOp) {
  session.applyOp(op)
  emit('op', op)
}
function selectClip(nodeId: string) {
  selectedNodeId.value = nodeId
  const track = previewTimeline.value.tracks.find((x) => x.nodeId === nodeId)
  seek(track?.type === 'audio' ? track.startSec : (visualStarts.value.get(nodeId) ?? 0))
}
const selectedTrack = computed(() => previewTimeline.value.tracks.find((x) => x.nodeId === selectedNodeId.value))
const selectedIsAudio = computed(() => selectedTrack.value?.type === 'audio')
const selectedIsVideo = computed(() => selectedTrack.value?.type === 'video')

function splitSelected() {
  const id = selectedNodeId.value
  if (!id) return
  const track = previewTimeline.value.tracks.find((x) => x.nodeId === id)
  if (!track) return
  const inSec = track.sourceInSec ?? 0
  const globalStart = track.type === 'audio' ? track.startSec : (visualStarts.value.get(id) ?? 0)
  apply({ op: 'split', node_id: id, at_sec: inSec + (playheadSec.value - globalStart) })
}
function removeSelected() {
  if (!selectedNodeId.value) return
  apply({ op: 'remove', node_id: selectedNodeId.value })
  selectedNodeId.value = null
}
function moveSelected(to: number) {
  const id = selectedNodeId.value
  if (!id) return
  const from = previewTimeline.value.trackOrder.indexOf(id)
  if (from < 0 || to < 0 || to >= previewTimeline.value.trackOrder.length) return
  apply({ op: 'move_visual', from, to })
}
function onTrim(payload: { nodeId: string; edge: 'in' | 'out'; deltaSec: number }) {
  const track = previewTimeline.value.tracks.find((x) => x.nodeId === payload.nodeId)
  if (!track) return
  const inSec = track.sourceInSec ?? 0
  const outSec = track.sourceOutSec ?? track.durationSec
  if (payload.edge === 'in') {
    apply({ op: 'trim', node_id: payload.nodeId, source_in_sec: Math.max(0, inSec + payload.deltaSec), source_out_sec: outSec })
  } else {
    apply({ op: 'trim', node_id: payload.nodeId, source_in_sec: inSec, source_out_sec: Math.max(inSec + 0.1, outSec + payload.deltaSec) })
  }
}
function audioSourceCandidates() {
  const inTimeline = new Set(previewTimeline.value.tracks.map((t) => t.nodeId))
  return audioSources.value.filter((s) => s.type === 'audio' && s.url && !inTimeline.has(s.nodeId))
}
function addAudio() {
  const source = audioSourceCandidates()[0]
  if (!source) return
  apply({ op: 'add_audio', node_id: source.nodeId, audio_track_index: 0, start_sec: 0 })
  selectClip(source.nodeId)
}
function setSelectedAudioVolume(delta: number) {
  const id = selectedNodeId.value
  const track = selectedTrack.value
  if (!id || track?.type !== 'audio') return
  apply({ op: 'set_volume', node_id: id, volume: Math.min(2, Math.max(0, (track.volume ?? 1) + delta)) })
}
function toggleSelectedAudioMute() {
  const id = selectedNodeId.value
  const track = selectedTrack.value
  if (!id || track?.type !== 'audio') return
  apply({ op: 'set_volume', node_id: id, volume: track.volume ?? 1, muted: !track.muted })
}
function shiftSelectedAudioStart(delta: number) {
  const id = selectedNodeId.value
  const track = selectedTrack.value
  if (!id || track?.type !== 'audio') return
  const inSec = track.sourceInSec ?? 0
  const outSec = track.sourceOutSec ?? (inSec + track.durationSec)
  apply({ op: 'trim', node_id: id, source_in_sec: inSec, source_out_sec: outSec, duration_sec: Math.max(0.5, track.durationSec + delta) })
}
function discard() {
  session.reset(props.timeline)
  selectedNodeId.value = null
  saveError.value = ''
  seek(0)
}
async function commit() {
  if (!session.canUndo.value || !sessionId.value) return
  const res = await submitTimelineOps({ sessionId: sessionId.value, nodeId: props.nodeId, ops: session.commitOps() })
  if (!res.ok) {
    saveError.value = res.error ?? '保存失败'
    return // 保留编辑态，不静默丢弃
  }
  saveError.value = ''
  session.reset(res.timeline ?? props.timeline)
}
function exportTitle() {
  if (!renderEnabled.value) return disabledReason.value || '渲染未启用：需服务端开启渲染能力并扩容后使用'
  if (timelineStatus.value === 'queued' || timelineStatus.value === 'rendering') return '正在渲染，请稍候'
  return '导出成片'
}
function requestRender() {
  if (!renderEnabled.value || timelineStatus.value === 'queued' || timelineStatus.value === 'rendering') return
  emit('request-render')
}

function onPreviewLoaded() {
  isSwitchingSource.value = false
  syncVideoToPlayhead()
}

/* ---- 帧资产截取（服务端 FFmpeg 唯一权威，浏览器只传 mode / 时刻 / 节点 id） ---- */
const captureMenuOpen = ref(false)
const captureBusy = ref(false)
const captureError = ref('')
const captureReceipt = ref<{ title: string; nodeId: string; url: string; deduped: boolean } | null>(null)
const captureAtInput = ref('')

const captureBlockReason = computed(() => {
  if (!captureReady.value) return captureDisabledReason.value || '服务端帧截取未启用'
  if (badData.value) return '时间线数据异常，无法截帧'
  if (!sessionId.value) return '缺少画布上下文'
  if (isSwitchingSource.value) return '预览切源中，请稍候'
  if (!isFinalPreview.value) {
    // 非成片预览：播放头必须**落在视频片段上**才可截帧。
    // 落在图片片段或空隙都属「播放头不在视频片段上」——绝不拿相邻视频顶替（spec §6.1 / AC9）。
    const hit = strictActiveVisual.value
    if (!hit || hit.track.type !== 'video') return '播放头不在视频片段上（图片或空隙不可截帧）'
  }
  if (!captureSourceNodeId.value) return '当前预览不是视频画面'
  return ''
})
const titleCaptureCurrent = computed(() => captureBlockReason.value || '截取当前预览视频的对应帧 · 本地抽帧不消耗积分')
const titleCaptureMenu = computed(() => captureBlockReason.value || '从当前预览视频截取首帧 / 尾帧 / 指定时刻')
const titleCaptureAt = computed(() => {
  if (captureBlockReason.value) return captureBlockReason.value
  return parseTimecodeInput(captureAtInput.value) === null ? '输入时间码 mm:ss.ff（如 00:02.40）' : '按指定时刻截取'
})

async function captureFrame(mode: FrameCaptureMode, explicitAtSec?: number) {
  if (captureBlockReason.value || captureBusy.value) return
  const atSec = explicitAtSec ?? (mode === 'at' ? parseTimecodeInput(captureAtInput.value) : undefined)
  if (mode === 'at' && (atSec === null || atSec === undefined)) {
    captureError.value = '时间码格式不正确，应为 mm:ss.ff'
    return
  }
  // F12 教训：先 pause 再取值，避免播放中截到运动模糊帧。
  videoRef.value?.pause?.()
  isPlaying.value = false
  captureBusy.value = true
  captureError.value = ''
  try {
    const isFinal = isFinalPreview.value
    const res = await captureVideoFrame({
      sessionId: sessionId.value!,
      nodeId: captureSourceNodeId.value,
      mode,
      scope: isFinal ? 'source' : 'timeline',
      timelineNodeId: isFinal ? undefined : props.nodeId,
      playheadSec: isFinal || strictActiveVisual.value ? playheadSec.value : undefined,
      atSec: atSec ?? undefined,
    })
    if (!res.ok || !res.result) {
      captureError.value = res.error ?? '截帧失败'
      return
    }
    captureReceipt.value = {
      title: res.result.title,
      nodeId: res.result.nodeId,
      url: res.result.persistedUrl ?? '',
      deduped: res.result.deduped,
    }
    captureMenuOpen.value = false
    captureAtInput.value = ''
  } finally {
    captureBusy.value = false
  }
}

/** 回执「查看帧」入口：复用既有预览壳，绝不放无兑现的定位假按钮。 */
function openCapturedFrame() {
  const receipt = captureReceipt.value
  if (!receipt?.url) return
  editor.openMediaPreview({ url: resolveMediaUrl(receipt.url), kind: 'image', label: receipt.title, nodeId: receipt.nodeId })
}

/* ---- 帧级精修（零新 op：步进 / 时间码定位 / 裁到播放头 / 设为入点出点） ---- */
const FRAME_STEP_SEC = 1 / 25
const timecodeInput = ref('')
watch(playheadSec, (sec) => { timecodeInput.value = formatTimecode(sec) }, { immediate: true })
function stepFrame(delta: number) {
  seek(Math.min(totalSec.value, Math.max(0, playheadSec.value + delta)))
}
function jumpToTimecode() {
  const sec = parseTimecodeInput(timecodeInput.value)
  if (sec === null) return
  seek(Math.min(totalSec.value, sec))
}
/**
 * 裁到播放头（保留左/右）：表达为**单 trim op**，不分解为 split+remove。
 *
 * 实施期回代码核实（2026-12-31）：`applyTimelineOps` 的 split 片段 id 由
 * `ctx.nextId()` 动态生成——前端预览是 `vtseg_prev_N`、服务端是 `vtseg_<uuid>`，
 * 故「split + remove(新 id)」跨通道无法同构（服务端 remove 必报 unknown_track）。
 * trim 直接改 `source_in_sec / source_out_sec`，语义等价、单 op 原子、撤销一步还原。
 */
function cropToPlayhead(keep: 'left' | 'right') {
  const id = selectedNodeId.value
  const track = id ? previewTimeline.value.tracks.find((x) => x.nodeId === id) : undefined
  if (!id || !track || track.type !== 'video' || badData.value) return
  const inSec = track.sourceInSec ?? 0
  const globalStart = visualStarts.value.get(id) ?? 0
  const splitAt = inSec + (playheadSec.value - globalStart)
  const outSec = track.sourceOutSec ?? track.durationSec
  const frame = FRAME_STEP_SEC
  if (splitAt <= inSec + frame || splitAt >= outSec - frame) return
  apply(keep === 'left'
    ? { op: 'trim', node_id: id, source_in_sec: inSec, source_out_sec: splitAt }
    : { op: 'trim', node_id: id, source_in_sec: splitAt, source_out_sec: outSec })
}
/** 设为入点/出点：按帧量化后走既有 trim。 */
function setTrimPoint(edge: 'in' | 'out') {
  const id = selectedNodeId.value
  const track = id ? previewTimeline.value.tracks.find((x) => x.nodeId === id) : undefined
  if (!id || !track || track.type !== 'video' || badData.value) return
  const start = visualStarts.value.get(id) ?? 0
  const atRaw = (track.sourceInSec ?? 0) + (playheadSec.value - start)
  const quant = Math.round(atRaw / FRAME_STEP_SEC) * FRAME_STEP_SEC
  const inSec = track.sourceInSec ?? 0
  const outSec = track.sourceOutSec ?? track.durationSec
  if (edge === 'in') {
    if (quant < 0 || quant >= outSec - FRAME_STEP_SEC) return
    apply({ op: 'trim', node_id: id, source_in_sec: quant, source_out_sec: outSec })
  } else {
    if (quant <= inSec + FRAME_STEP_SEC) return
    apply({ op: 'trim', node_id: id, source_in_sec: inSec, source_out_sec: quant })
  }
}

/* ---- 图标化按钮的具体禁用原因（禁空白 tooltip） ---- */
const selectionHint = () => (selectedNodeId.value ? '' : '先选中一个片段')
const opSummary = computed(() => session.opCount.value ? `${session.opCount.value} 项待提交操作` : '暂无未提交操作')
const titleSplit = computed(() => selectionHint() || '分割选中片段（S）')
const titleRemove = computed(() => selectionHint() || '删除选中片段（Delete）')
const titleTrimIn = computed(() => selectionHint() || '裁入 0.5s')
const titleTrimOut = computed(() => selectionHint() || '裁出 0.5s')
const titleMoveLeft = computed(() => selectionHint() || '左移片段')
const titleMoveRight = computed(() => selectionHint() || '右移片段')
const titleUndo = computed(() => (session.canUndo.value ? '撤销（Ctrl/Cmd+Z）' : '没有可撤销的操作'))
const titleRedo = computed(() => (session.canRedo.value ? '重做（Ctrl/Cmd+Shift+Z）' : '没有可重做的操作'))
const titleDiscard = computed(() => (session.canUndo.value ? '放弃未提交编辑' : '暂无未提交编辑'))
const titleAudioAdd = computed(() => (audioSourceCandidates().length ? '从画布添加音频到 A1' : '画布上没有可添加的音频素材'))
const titleAudioOp = computed(() => (selectedIsAudio.value ? '' : '先选中 A1/A2 音频片段'))
const titleCommit = computed(() => (session.canUndo.value ? `保存编辑（${opSummary.value}）` : '暂无未提交编辑'))

function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return
  if (e.code === 'Space') {
    e.preventDefault()
    void togglePlay()
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    if (e.shiftKey) session.redo()
    else session.undo()
  } else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) {
    e.preventDefault()
    splitSelected()
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    removeSelected()
  }
}
onBeforeUnmount(() => { if (isPlaying.value) videoRef.value?.pause?.() })
</script>

<template>
  <section
    class="vt-workbench"
    :class="{ 'vt-workbench--compact': compact }"
    data-vt-workbench
    tabindex="0"
    @keydown="onKey"
    @click.stop
    @touchstart.stop
    @touchmove.stop
    @touchend.stop
    @touchcancel.stop
  >
    <!-- 预览窗：上沿整块，仅叠层控件，无独立顶栏 / 片段属性面板 -->
    <div class="vt-preview" data-vt-preview>
      <span class="vt-preview__badge" data-vt-preview-badge>{{ previewBadge }}</span>
      <div class="vt-preview__frame" data-vt-preview-frame>
        <video
          v-if="previewUrl"
          ref="videoRef"
          class="vt-preview__video"
          data-vt-preview-video
          :src="previewUrl"
          playsinline
          preload="metadata"
          @loadedmetadata="onPreviewLoaded"
          @timeupdate="onTimeUpdate"
          @ended="pauseAtEnd"
        />
        <span v-else class="vt-preview__empty">{{ aspectRatio || '16:9' }}</span>
      </div>
      <div class="vt-preview__controls nodrag" @pointerdown.stop>
        <button
          type="button"
          class="vt-icon vt-icon--play nodrag"
          data-vt-preview-play
          :disabled="!previewUrl"
          :title="isPlaying ? '暂停当前预览窗视频' : '播放当前预览窗视频（Space）'"
          @click.stop="togglePlay"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true">
            <path v-if="isPlaying" d="M9 6v12M15 6v12" />
            <path v-else d="M8 5.5v13l10-6.5z" fill="currentColor" stroke="none" />
          </svg>
        </button>
        <span class="vt-preview__time" data-vt-preview-time>{{ timecode(playheadSec) }} / {{ timecode(totalSec) }}</span>
        <button
          type="button"
          class="vt-icon nodrag"
          data-vt-step-back
          :disabled="badData || playheadSec <= 0"
          title="后退一帧（1/25s，Shift 为 1s）"
          @click.stop="stepFrame($event.shiftKey ? -1 : -FRAME_STEP_SEC)"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6M6 5v14" /></svg>
        </button>
        <button
          type="button"
          class="vt-icon nodrag"
          data-vt-step-forward
          :disabled="badData || playheadSec >= totalSec"
          title="前进一帧（1/25s，Shift 为 1s）"
          @click.stop="stepFrame($event.shiftKey ? 1 : FRAME_STEP_SEC)"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6M18 5v14" /></svg>
        </button>
        <input
          class="vt-timecode"
          data-vt-timecode-input
          type="text"
          :value="timecodeInput"
          :disabled="badData"
          title="输入时间码 mm:ss.ff 回车定位"
          @change="jumpToTimecode"
          @keydown.enter.stop.prevent="jumpToTimecode"
        />
        <button
          type="button"
          class="vt-icon nodrag"
          data-vt-capture-current
          :disabled="Boolean(captureBlockReason) || captureBusy"
          :title="titleCaptureCurrent"
          @click.stop="captureFrame('current')"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4M9 12h6M12 9v6" /></svg>
        </button>
        <input
          class="vt-preview__seek"
          data-vt-preview-seek
          type="range"
          min="0"
          :max="Math.max(1, totalSec)"
          step="0.04"
          :value="playheadSec"
          :disabled="badData"
          title="拖动定位播放头"
          @input="seek(Number(($event.target as HTMLInputElement).value))"
        />
        <button
          type="button"
          class="vt-icon nodrag"
          data-vt-preview-fullscreen
          :disabled="!previewUrl"
          :title="compact && !expanded ? '1:1 放大编辑时间线' : '全屏放大当前预览'"
          @click.stop="requestFullscreen"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          </svg>
        </button>
      </div>
    </div>

    <div v-if="badData" class="vt-bad-data" data-vt-bad-data role="alert">
      时间线数据异常（片段时长无效）· 请重新加载或恢复上次可用版本
    </div>

    <div v-if="captureReceipt" class="vt-capture-receipt" data-vt-capture-receipt>
      <span>{{ captureReceipt.deduped ? '已复用帧' : '已截取' }} · {{ captureReceipt.title }}</span>
      <button v-if="captureReceipt.url" type="button" data-vt-capture-view @click.stop="openCapturedFrame">查看帧</button>
      <button type="button" data-vt-capture-receipt-close title="关闭回执" @click.stop="captureReceipt = null">×</button>
    </div>
    <div v-if="captureError" class="vt-error" data-vt-capture-error role="alert">截帧失败：{{ captureError }}</div>

    <!-- 图标化工具条：无模式切换、无文字按钮（缩放倍率除外） -->
    <div class="vt-toolbar nodrag" data-vt-toolbar @pointerdown.stop>
      <div class="vt-toolbar__group">
        <button type="button" class="vt-icon" data-vt-split :disabled="!selectedNodeId || badData" :title="titleSplit" @click.stop="splitSelected">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M7 8l-3 4 3 4M17 8l3 4-3 4" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-remove :disabled="!selectedNodeId || badData" :title="titleRemove" @click.stop="removeSelected">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-trim-in :disabled="!selectedNodeId || badData" :title="titleTrimIn" @click.stop="onTrim({ nodeId: selectedNodeId!, edge: 'in', deltaSec: 0.5 })">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v16M10 8h10M10 16h10" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-trim-out :disabled="!selectedNodeId || badData" :title="titleTrimOut" @click.stop="onTrim({ nodeId: selectedNodeId!, edge: 'out', deltaSec: -0.5 })">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 4v16M4 8h10M4 16h10" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-move-left :disabled="!selectedNodeId || badData" :title="titleMoveLeft" @click.stop="moveSelected(Math.max(0, previewTimeline.trackOrder.indexOf(selectedNodeId!) - 1))">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6l-6 6 6 6" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-move-right :disabled="!selectedNodeId || badData" :title="titleMoveRight" @click.stop="moveSelected(Math.min(previewTimeline.trackOrder.length - 1, previewTimeline.trackOrder.indexOf(selectedNodeId!) + 1))">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6l6 6-6 6" /></svg>
        </button>
      </div>

      <div class="vt-toolbar__group">
        <button type="button" class="vt-icon" data-vt-crop-left :disabled="!selectedIsVideo || badData" title="裁到播放头，保留左侧" @click.stop="cropToPlayhead('left')">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5v14M8 7v10M12 9v6M16 11v2" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-crop-right :disabled="!selectedIsVideo || badData" title="裁到播放头，保留右侧" @click.stop="cropToPlayhead('right')">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 5v14M16 7v10M12 9v6M8 11v2" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-set-in :disabled="!selectedIsVideo || badData" title="将播放头所在帧设为选中片段入点" @click.stop="setTrimPoint('in')">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v16M10 6v12M14 12h6" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-set-out :disabled="!selectedIsVideo || badData" title="将播放头所在帧设为选中片段出点" @click.stop="setTrimPoint('out')">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 4v16M14 6v12M10 12H4" /></svg>
        </button>
      </div>

      <div class="vt-toolbar__group" style="position: relative">
        <button
          type="button"
          class="vt-icon vt-icon--accent"
          data-vt-capture-menu
          :disabled="Boolean(captureBlockReason) || captureBusy"
          :title="titleCaptureMenu"
          @click.stop="captureMenuOpen = !captureMenuOpen"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h18v12H3zM8 7l2-3h4l2 3M9 13h6M12 10v6" /></svg>
        </button>
        <div v-if="captureMenuOpen" class="vt-capture-menu nodrag" data-vt-capture-panel @pointerdown.stop @click.stop>
          <button type="button" data-vt-capture-first :disabled="Boolean(captureBlockReason) || captureBusy" :title="titleCaptureMenu" @click.stop="captureFrame('first')">截取首帧</button>
          <button type="button" data-vt-capture-last :disabled="Boolean(captureBlockReason) || captureBusy" :title="titleCaptureMenu" @click.stop="captureFrame('last')">截取尾帧</button>
          <div class="vt-capture-menu__row">
            <input
              v-model="captureAtInput"
              class="vt-timecode"
              data-vt-capture-at-input
              type="text"
              placeholder="00:02.40"
              title="指定时刻 mm:ss.ff"
              @keydown.enter.stop.prevent="captureFrame('at')"
            />
            <button type="button" data-vt-capture-at :disabled="Boolean(captureBlockReason) || captureBusy" :title="titleCaptureAt" @click.stop="captureFrame('at')">取帧</button>
          </div>
          <div class="vt-capture-menu__note">本地抽帧 · 不消耗积分</div>
        </div>
      </div>

      <div class="vt-toolbar__group">
        <button type="button" class="vt-icon" data-vt-undo :disabled="!session.canUndo.value" :title="titleUndo" @click.stop="session.undo()">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-redo :disabled="!session.canRedo.value" :title="titleRedo" @click.stop="session.redo()">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-discard :disabled="!session.canUndo.value" :title="titleDiscard" @click.stop="discard">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2M4 4v5h5" /></svg>
        </button>
      </div>

      <div class="vt-toolbar__group">
        <button type="button" class="vt-icon" data-vt-audio-add :disabled="!audioSourceCandidates().length || badData" :title="titleAudioAdd" @click.stop="addAudio">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM18 5v5M15.5 7.5h5" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-audio-trim :disabled="!selectedIsAudio || badData" :title="titleAudioOp || '音频裁剪 0.5s'" @click.stop="shiftSelectedAudioStart(0.5)">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5v14M8 8h12M8 16h12" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-audio-vol-up :disabled="!selectedIsAudio || badData" :title="titleAudioOp || '音量 +0.1'" @click.stop="setSelectedAudioVolume(0.1)">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6M8 6v12M12 3v18M16 8a5 5 0 0 1 0 8M19 5l3 3-3 3" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-audio-vol-down :disabled="!selectedIsAudio || badData" :title="titleAudioOp || '音量 -0.1'" @click.stop="setSelectedAudioVolume(-0.1)">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6M8 6v12M12 3v18M16 8a5 5 0 0 1 0 8M22 11h-6" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-audio-mute :disabled="!selectedIsAudio || badData" :title="titleAudioOp || '静音/取消静音'" @click.stop="toggleSelectedAudioMute">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6M8 6v12M12 3v18M17 9l5 6M22 9l-5 6" /></svg>
        </button>
      </div>

      <div class="vt-toolbar__spacer" />

      <div class="vt-toolbar__group">
        <button type="button" class="vt-icon vt-icon--accent" data-vt-commit :disabled="!session.canUndo.value" :title="titleCommit" @click.stop="commit">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l3 3v13H5zM8 4v6h7V4M8 20v-7h8v7" /></svg>
        </button>
        <button
          type="button"
          class="vt-icon vt-icon--accent"
          data-vt-export
          :disabled="!renderEnabled || timelineStatus === 'queued' || timelineStatus === 'rendering'"
          :title="exportTitle()"
          @click.stop="requestRender"
        >
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" /></svg>
        </button>
      </div>

      <div class="vt-toolbar__group">
        <button type="button" class="vt-icon" data-vt-fit title="适应屏幕" @click.stop="axis.fit()">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M9 12h6" /></svg>
        </button>
        <button type="button" class="vt-icon" data-vt-zoom-out title="缩小时间轴" @click.stop="axis.zoomOut()">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>
        </button>
        <span class="vt-zoom" data-vt-zoom>{{ axis.zoom.value.toFixed(1) }}×</span>
        <button type="button" class="vt-icon" data-vt-zoom-in title="放大时间轴" @click.stop="axis.zoomIn()">
          <svg class="vt-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
      </div>
    </div>

    <!-- 共享坐标系：左侧固定轨道头，右侧 ruler / V1 / A1 / A2 / 贯穿播放头同 x=0 原点；坏数据不渲染黑轨 -->
    <div v-if="!badData" class="vt-timeline" data-vt-timeline>
      <div class="vt-timeline-head" aria-hidden="true">
        <span class="vt-timeline-head__ruler" />
        <span class="vt-row__label" style="height: var(--vt-row-h)">V1</span>
        <span class="vt-row__label" style="height: var(--vt-audio-h)">A1</span>
        <span class="vt-row__label" style="height: var(--vt-audio-h)">A2</span>
      </div>
      <div class="vt-timeline-scroll nodrag" data-vt-timeline-scroll @pointerdown.stop>
        <div class="vt-timeline-content" data-vt-timeline-content :style="{ width: `${axis.contentWidth.value}px` }">
          <TimelineRuler :axis="axis" @seek="seek" />
          <div class="vt-row__lane" data-vt-visual-row style="height: var(--vt-row-h)">
            <TimelineClip
              v-for="(track, i) in visualTracks"
              :key="track.nodeId"
              :axis="axis"
              :track="track"
              :start-sec="visualStarts.get(track.nodeId) ?? 0"
              :index="i"
              :selected="selectedNodeId === track.nodeId"
              :thumb="thumbByNode[track.nodeId] ?? null"
              @select="selectClip"
              @trim="onTrim"
            />
          </div>
          <TimelineAudioLane
            v-for="idx in [0, 1] as const"
            :key="idx"
            :axis="axis"
            :index="idx"
            :tracks="audioTracks"
            :selected-node-id="selectedNodeId"
            :show-label="false"
            @select="selectClip"
          />
          <TimelinePlayhead
            :axis="axis"
            :sec="playheadSec"
            :snap-edges="snapEdges"
            :hit-width="compact && !expanded ? 36 : 14"
            @seek="seek"
          />
        </div>
      </div>
    </div>

    <div class="vt-status" data-vt-summary>{{ opSummary }} · {{ timeline.export.resolution }} · {{ timeline.export.format }}</div>
    <div v-if="saveError" class="vt-error" data-vt-error role="alert">保存失败：{{ saveError }}（编辑内容已保留，可重试）</div>
  </section>
</template>

<style scoped>
.vt-workbench {
  /* PC 常规尺寸令牌 */
  --vt-preview-min-h: 220px;
  --vt-icon-size: 32px;
  --vt-row-h: 52px;
  --vt-audio-h: 34px;
  --vt-gap: 8px;
  --vt-font: var(--lnk-text-xs);
  --vt-label-w: 24px;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: var(--vt-gap);
  /* 预览窗 + 工具栏 + 多轨时间线必须在节点高度内自洽，否则 .neo-node overflow:hidden
     会把 V1/A1/A2 轨道整段裁掉（PC 与移动端共用同一 flex 约束，仅尺寸令牌不同） */
  display: flex;
  flex-direction: column;
  /* 节点外壳已是唯一卡片：工作台自身不再叠 border / 圆角 / raised 底色 */
  color: var(--lnk-text-primary);
  font-size: var(--vt-font);
  cursor: grab;
  outline: none;
}
.vt-workbench:active { cursor: grabbing; }
.vt-workbench--compact {
  /* 移动端仅尺寸差异：DOM 与交互完全一致 */
  --vt-preview-min-h: 160px;
  --vt-icon-size: var(--lnk-touch-target);
  --vt-row-h: 44px;
  --vt-audio-h: 28px;
  --vt-gap: 6px;
  --vt-font: var(--lnk-text-2xs);
  --vt-label-w: 18px;
}
.vt-workbench--compact .vt-toolbar {
  /* 21 个图标单行横滑，不再折 5 行吞掉预览窗高度 */
  flex-wrap: nowrap;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  touch-action: pan-x;
  scrollbar-width: none;
}
.vt-workbench--compact .vt-toolbar::-webkit-scrollbar {
  display: none;
}
.vt-preview {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  min-height: var(--vt-preview-min-h);
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-sunken);
  overflow: hidden;
}
.vt-preview__badge {
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 2;
  padding: 2px 8px;
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-overlay);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-2xs);
}
/* 不再按遗留 videoSettings.aspectRatio 造内嵌卡片：视频按真实画幅 object-fit: contain 铺满预览窗 */
.vt-preview__frame {
  width: 100%;
  height: 100%;
  min-height: var(--vt-preview-min-h);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.vt-preview__video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.vt-preview__empty {
  color: var(--lnk-text-secondary);
  font-size: var(--lnk-text-xs);
}
.vt-preview__controls {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 6px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 6px;
}
.vt-preview__time {
  color: var(--lnk-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-size: var(--lnk-text-xs);
}
.vt-preview__seek {
  flex: 1;
  min-width: 24px;
  accent-color: var(--lnk-accent-text);
  cursor: pointer;
}
.vt-timecode {
  width: 74px;
  min-height: var(--vt-icon-size);
  padding: 0 4px;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-2xs);
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.vt-capture-menu {
  position: absolute;
  right: 0;
  bottom: calc(var(--vt-icon-size) + 6px);
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  min-width: 156px;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-overlay);
  box-shadow: var(--lnk-shadow-popover, none);
}
.vt-capture-menu > button,
.vt-capture-menu__row > button {
  min-height: var(--lnk-touch-target);
  padding: 0 8px;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  cursor: pointer;
  font-size: var(--lnk-text-xs);
}
.vt-capture-menu > button:hover:not(:disabled),
.vt-capture-menu__row > button:hover:not(:disabled) {
  border-color: var(--lnk-accent-border);
  color: var(--lnk-accent-text);
}
.vt-capture-menu > button:disabled,
.vt-capture-menu__row > button:disabled { opacity: 0.45; cursor: not-allowed; }
.vt-capture-menu__row { display: flex; align-items: center; gap: 4px; }
.vt-capture-menu__note { color: var(--lnk-text-secondary); font-size: var(--lnk-text-2xs); }
.vt-capture-receipt {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-2xs);
}
.vt-capture-receipt > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vt-capture-receipt > button {
  min-height: var(--vt-icon-size);
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-base);
  color: var(--lnk-accent-text);
  cursor: pointer;
}
.vt-toolbar {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: var(--vt-gap);
  margin: var(--vt-gap) 0;
}
.vt-toolbar__group { display: flex; align-items: center; gap: 4px; }
.vt-toolbar__spacer { flex: 1; min-width: 4px; }
.vt-icon {
  width: var(--vt-icon-size);
  height: var(--vt-icon-size);
  min-width: var(--vt-icon-size);
  min-height: var(--vt-icon-size);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  cursor: pointer;
}
.vt-icon:hover:not(:disabled) {
  border-color: var(--lnk-accent-border);
  color: var(--lnk-accent-text);
}
.vt-icon:disabled { opacity: 0.45; cursor: not-allowed; }
.vt-icon--accent { color: var(--lnk-accent-text); border-color: var(--lnk-accent-border); }
.vt-ic {
  width: var(--lnk-icon-md);
  height: var(--lnk-icon-md);
  fill: none;
  stroke: currentColor;
  stroke-width: var(--lnk-icon-stroke, 1.5px);
  stroke-linecap: round;
  stroke-linejoin: round;
}
.vt-zoom {
  min-width: 34px;
  text-align: center;
  color: var(--lnk-text-secondary);
  font-variant-numeric: tabular-nums;
}
.vt-timeline { display: flex; align-items: stretch; flex: 0 0 auto; gap: 6px; }
.vt-timeline-head {
  width: var(--vt-label-w);
  flex: none;
  display: flex;
  flex-direction: column;
}
.vt-timeline-head__ruler { display: block; height: 18px; flex: none; }
.vt-timeline-scroll {
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 4px;
}
.vt-timeline-content { position: relative; }
.vt-row__label {
  display: flex;
  align-items: center;
  flex: none;
  color: var(--lnk-text-secondary);
  font-size: var(--lnk-text-2xs);
}
.vt-row__lane {
  position: relative;
  height: 100%;
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-surface-sunken);
}
.vt-timeline-content :deep(.tl-audio-row) { height: var(--vt-audio-h); }
.vt-timeline-content :deep(.tl-audio-lane) {
  height: calc(var(--vt-audio-h) - 6px);
  background: var(--lnk-success-bg);
}
.vt-timeline-content :deep(.tl-audio-clip) {
  background: var(--lnk-success);
  opacity: 0.55;
}
.vt-status {
  flex: 0 0 auto;
  margin-top: 6px;
  color: var(--lnk-text-secondary);
  font-variant-numeric: tabular-nums;
  font-size: var(--lnk-text-2xs);
}
.vt-error { flex: 0 0 auto; margin-top: 4px; color: var(--lnk-error); }
.vt-bad-data {
  padding: 6px 8px;
  border: 1px solid var(--lnk-error-border);
  border-radius: var(--lnk-radius-sm, 6px);
  background: var(--lnk-error-bg);
  color: var(--lnk-text-primary);
}
</style>
