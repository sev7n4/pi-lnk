import {
  VIDEO_PROMPT_AUTO,
  VIDEO_PROMPT_CAMERA_APERTURES,
  VIDEO_PROMPT_CAMERA_BODIES,
  VIDEO_PROMPT_CAMERA_FOCALS,
  VIDEO_PROMPT_CAMERA_LENSES,
  VIDEO_PROMPT_COLOR_LABELS,
  VIDEO_PROMPT_COMPOSITION_LABELS,
  VIDEO_PROMPT_RHYTHM_LABELS,
  VIDEO_PROMPT_STYLE_LABELS,
  getVideoPromptPresetByLabel,
  getVideoPromptPresetById,
  type VideoPromptPresetDimension,
  type VideoPromptPresetEntry,
} from './videoPromptPresetCatalog'

export type VideoPromptPresetReason =
  | 'invalid_prompt_preset'
  | 'missing_prompt_preset_marker'
  | 'invalid_time_segments'
  | 'incompatible_preset_combination'

export interface VideoPromptPresetSlot {
  id: string
  resolved: string
}

export interface VideoPromptPresetTimeSegment {
  startSec: number
  endSec: number
  action: string
}

export interface VideoPromptPresetData {
  style: VideoPromptPresetSlot
  color: VideoPromptPresetSlot
  composition: VideoPromptPresetSlot
  rhythm: VideoPromptPresetSlot
  camera: {
    body: string
    lens: string
    focal: string
    aperture: string
  }
  timeSegments?: VideoPromptPresetTimeSegment[]
  continuousTake?: boolean
}

export interface VideoPromptPresetVerdict {
  ok: boolean
  reason?: VideoPromptPresetReason
  message?: string
}

export interface ResolvedVideoPromptPreset {
  blocks: string[]
  markers: string[]
  warnings: string[]
}

const LABELS: Record<Exclude<VideoPromptPresetDimension, never>, readonly string[]> = {
  style: VIDEO_PROMPT_STYLE_LABELS,
  color: VIDEO_PROMPT_COLOR_LABELS,
  composition: VIDEO_PROMPT_COMPOSITION_LABELS,
  rhythm: VIDEO_PROMPT_RHYTHM_LABELS,
}

const CAMERA_VALUES = {
  body: VIDEO_PROMPT_CAMERA_BODIES,
  lens: VIDEO_PROMPT_CAMERA_LENSES,
  focal: VIDEO_PROMPT_CAMERA_FOCALS,
  aperture: VIDEO_PROMPT_CAMERA_APERTURES,
} as const

const CONFLICT_RHYTHM_LABELS = new Set(['蒙太奇快切', '交叉剪辑', '多景别交替', '正反交替'])

const SLOT_NAMES: Record<VideoPromptPresetDimension, string> = {
  style: '风格',
  color: '配色',
  composition: '构图',
  rhythm: '节奏',
}

const CAMERA_VISUAL_INTENT: Record<keyof VideoPromptPresetData['camera'], string> = {
  body: '稳定方式与整体动态范围',
  lens: '肤色过渡、边缘画质与焦外风格',
  focal: '透视压缩和空间畸变',
  aperture: '景深与主体分离',
}

function fail(reason: VideoPromptPresetReason, message: string): VideoPromptPresetVerdict {
  return { ok: false, reason, message }
}

function labelOf(dimension: VideoPromptPresetDimension, slot: VideoPromptPresetSlot): string {
  if (slot.id === VIDEO_PROMPT_AUTO) return slot.resolved
  return getVideoPromptPresetById(dimension, slot.id)?.label ?? slot.resolved
}

function entryForSlot(dimension: VideoPromptPresetDimension, slot: VideoPromptPresetSlot): VideoPromptPresetEntry | undefined {
  if (slot.id === VIDEO_PROMPT_AUTO) return getVideoPromptPresetByLabel(dimension, slot.resolved)
  return getVideoPromptPresetById(dimension, slot.id)
}

function slotMarker(dimension: VideoPromptPresetDimension, slot: VideoPromptPresetSlot): string {
  const value = slot.id === VIDEO_PROMPT_AUTO
    ? `${VIDEO_PROMPT_AUTO}→${slot.resolved}`
    : labelOf(dimension, slot)
  return `[${SLOT_NAMES[dimension]}=${value}]`
}

function allowedLabelsSuffix(dimension: VideoPromptPresetDimension): string {
  return `（合法 label：${LABELS[dimension].join('、')}）`
}

function validateSlot(
  dimension: VideoPromptPresetDimension,
  slot: VideoPromptPresetSlot | undefined,
): string | null {
  if (!slot || typeof slot.id !== 'string' || typeof slot.resolved !== 'string') {
    return `${SLOT_NAMES[dimension]} 模板缺失或格式错误${allowedLabelsSuffix(dimension)}`
  }

  if (slot.id === VIDEO_PROMPT_AUTO) {
    if (!slot.resolved || !LABELS[dimension].includes(slot.resolved)) {
      return `${SLOT_NAMES[dimension]} auto 必须解析为 catalog 中的具体值${allowedLabelsSuffix(dimension)}`
    }
    return null
  }

  const entry = getVideoPromptPresetById(dimension, slot.id)
  if (!entry) return `${SLOT_NAMES[dimension]} 模板 ID 不在 catalog 中${allowedLabelsSuffix(dimension)}`
  if (entry.label !== slot.resolved) {
    return `${SLOT_NAMES[dimension]} 模板 resolved 必须等于 catalog label${allowedLabelsSuffix(dimension)}`
  }
  return null
}

function concreteCameraValues(values: readonly string[]): string[] {
  return values.filter((value) => value !== VIDEO_PROMPT_AUTO)
}

function validateCameraValue(key: keyof VideoPromptPresetData['camera'], value: string | undefined): string | null {
  const allowedSuffix = `（合法值：${concreteCameraValues(CAMERA_VALUES[key]).join('|')}）`
  if (typeof value !== 'string' || value.length === 0) return `相机 ${key} 缺失${allowedSuffix}`
  const allowed = concreteCameraValues(CAMERA_VALUES[key])
  if (value === VIDEO_PROMPT_AUTO) return `相机 ${key} auto 必须写成 auto→具体值${allowedSuffix}`
  if (value.startsWith(`${VIDEO_PROMPT_AUTO}→`)) {
    const resolved = value.slice(`${VIDEO_PROMPT_AUTO}→`.length)
    if (!allowed.includes(resolved)) return `相机 ${key} auto 解析值不在 catalog 中${allowedSuffix}`
    return null
  }
  if (!allowed.includes(value)) return `相机 ${key} 值不在 catalog 中${allowedSuffix}`
  return null
}

/**
 * 区间连续、不重叠、从 0 起、末段覆盖 duration 的纯区间校验（单一真源）。
 * 供 preset 硬门与分镜表 Beat 时间轴契约共用；8s / continuousTake 策略不在此层。
 */
/** 时间边界浮点容差（支持 `2.5s-4.5s` 这类小数秒分段）。 */
const SEGMENT_EPSILON = 1e-6

export function validateTimeSegmentIntervals(
  segments: VideoPromptPresetTimeSegment[],
  duration?: number,
): string | null {
  let previousEnd: number | null = null
  for (const [index, segment] of segments.entries()) {
    if (!Number.isFinite(segment.startSec) || !Number.isFinite(segment.endSec)) {
      return `时间分段 ${index + 1} 的秒数必须是有限数字`
    }
    if (segment.endSec <= segment.startSec) {
      return `时间分段 ${index + 1} 的 endSec 必须大于 startSec`
    }
    if (!segment.action || segment.action.trim().length === 0) {
      return `时间分段 ${index + 1} 缺少动作描述`
    }
    if (index === 0) {
      if (Math.abs(segment.startSec - 0) > SEGMENT_EPSILON) return '第一个时间分段必须从 0 秒开始'
    } else if (Math.abs(segment.startSec - previousEnd!) > SEGMENT_EPSILON) {
      return `时间分段 ${index + 1} 与前一段不连续`
    }
    previousEnd = segment.endSec
  }

  if (duration !== undefined && Math.abs(previousEnd! - duration) > SEGMENT_EPSILON) {
    return '最后一个时间分段必须覆盖到声明的 duration'
  }
  return null
}

function validateTimeSegments(input: {
  segments: VideoPromptPresetTimeSegment[] | undefined
  duration: number | undefined
  continuousTake: boolean | undefined
}): string | null {
  const { segments, duration, continuousTake } = input
  const hasSegments = Array.isArray(segments) && segments.length > 0
  const needsSegments = duration !== undefined && duration >= 8 && continuousTake === true

  if (needsSegments && !hasSegments) {
    return 'duration>=8 且 continuousTake=true 时必须提供时间分段'
  }
  // 2026-12-31：原「duration<8 的短镜不得写时间分段」禁令已按
  // 2026-12-31-drama-storyboard-structured-script-form-design.md §12.3 Q4 删除——
  // 任何合法时长都允许逐段 timeSegments（连续/覆盖校验照跑），段密度由分镜脚本 warnings 提示。
  if (!hasSegments) return null
  return validateTimeSegmentIntervals(segments!, duration)
}

export function validateVideoPromptPreset(input: {
  preset?: VideoPromptPresetData | null
  duration?: number
}): VideoPromptPresetVerdict {
  const preset = input.preset
  if (!preset || typeof preset !== 'object') {
    return fail('invalid_prompt_preset', '视频节点缺少 videoPromptPreset，请先调用 set_video_prompt_preset')
  }

  for (const dimension of ['style', 'color', 'composition', 'rhythm'] as const) {
    const message = validateSlot(dimension, preset[dimension])
    if (message) return fail('invalid_prompt_preset', message)
  }

  for (const key of ['body', 'lens', 'focal', 'aperture'] as const) {
    const message = validateCameraValue(key, preset.camera?.[key])
    if (message) return fail('invalid_prompt_preset', message)
  }

  const duration = Number.isFinite(input.duration) ? input.duration : undefined
  const timeMessage = validateTimeSegments({
    segments: preset.timeSegments,
    duration,
    continuousTake: preset.continuousTake,
  })
  if (timeMessage) return fail('invalid_time_segments', timeMessage)

  const rhythmLabel = labelOf('rhythm', preset.rhythm)
  if (preset.continuousTake === true && CONFLICT_RHYTHM_LABELS.has(rhythmLabel)) {
    return fail(
      'incompatible_preset_combination',
      `节奏 ${rhythmLabel} 与 one continuous take 冲突，请拆镜或关闭 continuousTake`,
    )
  }

  return { ok: true }
}

export function expectedPresetMarkers(preset: VideoPromptPresetData): string[] {
  return [
    slotMarker('style', preset.style),
    slotMarker('color', preset.color),
    slotMarker('composition', preset.composition),
    slotMarker('rhythm', preset.rhythm),
    `[相机=${preset.camera.body}+${preset.camera.lens}+${preset.camera.focal}+${preset.camera.aperture}]`,
  ]
}

export function assertPromptHasPresetMarkers(input: {
  prompt: string
  preset: VideoPromptPresetData
}): VideoPromptPresetVerdict {
  const expected = expectedPresetMarkers(input.preset)
  for (const marker of expected) {
    const count = input.prompt.split(marker).length - 1
    if (count === 0) {
      return fail('missing_prompt_preset_marker', `prompt 缺少模板标记 ${marker}（期望 5 个模板标记逐行写入：${expected.join(' ')}）`)
    }
    if (count > 1) {
      return fail('missing_prompt_preset_marker', `prompt 中模板标记 ${marker} 重复`)
    }
  }
  return { ok: true }
}

export function resolveVideoPromptPreset(preset: VideoPromptPresetData): ResolvedVideoPromptPreset {
  const markers = expectedPresetMarkers(preset)
  const dimensions: VideoPromptPresetDimension[] = ['style', 'color', 'composition', 'rhythm']
  const blocks = dimensions.map((dimension, index) => {
    const label = labelOf(dimension, preset[dimension])
    const entry = entryForSlot(dimension, preset[dimension])
    const scaffold = entry?.promptScaffold ?? `${label}：保持视觉意图稳定，只写镜头内的变化。`
    return `${markers[index]} ${scaffold}`
  })

  const cameraNames: Array<keyof VideoPromptPresetData['camera']> = ['body', 'lens', 'focal', 'aperture']
  const cameraIntent = cameraNames
    .map((key) => `${key}=${preset.camera[key]}（${CAMERA_VISUAL_INTENT[key]}）`)
    .join('；')
  blocks.push(`${markers[4]} 相机只表达视觉意图：${cameraIntent}；不伪造真实拍摄元数据。`)

  const warnings: string[] = []
  for (const dimension of dimensions) {
    if (preset[dimension].id === VIDEO_PROMPT_AUTO) {
      warnings.push(`${SLOT_NAMES[dimension]} auto 已解析为 ${preset[dimension].resolved}`)
    }
  }
  for (const key of cameraNames) {
    if (preset.camera[key].startsWith(`${VIDEO_PROMPT_AUTO}→`)) {
      warnings.push(`相机 ${key} auto 已解析为具体值`)
    }
  }

  return { blocks, markers, warnings }
}
