/**
 * 短剧分镜脚本结构化契约（spec 2026-12-31-drama-storyboard-structured-script-form-design.md）。
 *
 * 边界（第一原则）：
 *  - 纯函数、零 IO、零 DB、零 Date.now()/随机：同输入必得同输出（digest 稳定）；
 *  - 复用既有 `validateTimeSegmentIntervals`（区间连续性单一真源）与 `VideoPromptPresetTimeSegment` 字段名；
 *  - 序列化产物喂既有 `validateStoryboardTable` / `storyboardToClips`（S5/S6 零改动）；
 *  - 禁双真值：不存「分镜数 / 总时长 / shotId」派生字段，不收 `episode_duration_mismatch`（Q2 二次裁决）。
 */

import {
  validateTimeSegmentIntervals,
  type VideoPromptPresetTimeSegment,
} from './videoPromptPresetContract'
import type { AudioKind } from './studioModelCatalog'

export const STORYBOARD_SCRIPT_VERSION = 1 as const

/** 台词三型（Q6 裁决）：对白 / 独白 / 旁白。 */
export type StoryboardSpeechKind = 'dialogue' | 'monologue' | 'narration'

export interface StoryboardDialogueLine {
  /** 必须显式区分 对白 / 独白 / 旁白。 */
  kind: StoryboardSpeechKind
  /** 说话人：dialogue / monologue 必填；narration 可省（缺省即「旁白」）。 */
  speaker?: string
  /** 对话对象（仅 dialogue 必填，非空）。 */
  addressee?: string
  /** 站位与朝向：同一分镜镜头内 ≥2 条非旁白时每条必填。 */
  speakerPosition?: string
  /** 仅 monologue 必填（boolean，禁留空暗示）：true = 内心独白（口型不动）；false = 出声自语。 */
  inner?: boolean
  text: string
}

export type StoryboardSoundKind = 'sfx' | 'bgm' | 'ambience' | 'silence'

export interface StoryboardSoundCue {
  kind: StoryboardSoundKind
  /** silence 允许空串（设计性静默）；其余 kind 必填非空。 */
  description: string
}

/** 一个分镜镜头：结构上兼容 VideoPromptPresetTimeSegment（{startSec,endSec,action}）。 */
export interface StoryboardBeat extends VideoPromptPresetTimeSegment {
  /** 剧情描述 → VideoPromptPresetTimeSegment.action */
  action: string
  /** 光影氛围（必填） */
  lighting: string
  /** 运镜（必填） */
  camera: string
  /** 台词/旁白；空数组 = 本段无对白/旁白 */
  dialogue: StoryboardDialogueLine[]
  /** 音乐音效；空数组 = 本段无音效 */
  sound: StoryboardSoundCue[]
}

/** 一个分镜 = 一个视频节点 = 表单一行。 */
export interface StoryboardUnit {
  /** 分镜号：两位（或三位）数字字符串，如 '01'；每集从 01 起编 */
  unitId: string
  /** 分镜时长 = 该视频节点生成参数时长；= Σ(beat 时长) */
  durationSec: number
  /** 分镜镜头（≥1），覆盖 [0, durationSec] */
  beats: StoryboardBeat[]
}

export interface StoryboardScript {
  version: typeof STORYBOARD_SCRIPT_VERSION
  /** 集号 1..99 */
  episode: number
  /** 单集时长（规划目标）：默认方案按它切分；**不要求** = Σ unit.durationSec（Q2 二次裁决） */
  durationSec: number
  visualStyle?: string
  aspectRatio: string
  musicStyle?: string
  units: StoryboardUnit[]
}

export interface EpisodeUnitCapabilities {
  minDuration: number
  maxDuration: number
  /** 离散时长档位；缺省 = [minDuration..maxDuration] 连续整数 */
  allowedDurations?: readonly number[]
}

export interface StoryboardValidationCapabilities extends EpisodeUnitCapabilities {
  allowedAspectRatios: readonly string[]
}

export interface StoryboardIssue {
  code: string
  unitId?: string
  beatIndex?: number
  message: string
}

export interface StoryboardValidationResult {
  ok: boolean
  errors: StoryboardIssue[]
  warnings: StoryboardIssue[]
}

// ---------------------------------------------------------------------------
// 时长档位与切分算法
// ---------------------------------------------------------------------------

/** 合法时长集合（整数秒，升序去重）。 */
function allowedDurationList(caps: EpisodeUnitCapabilities): number[] {
  const min = Math.ceil(caps.minDuration)
  const max = Math.floor(caps.maxDuration)
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return []
  if (caps.allowedDurations && caps.allowedDurations.length > 0) {
    const set = new Set<number>()
    for (const d of caps.allowedDurations) {
      if (Number.isInteger(d) && d >= min && d <= max) set.add(d)
    }
    return [...set].sort((a, b) => a - b)
  }
  const out: number[] = []
  for (let d = min; d <= max; d++) out.push(d)
  return out
}

/** 有界背包可行性：rem 能否表示为 k 个 L 中元素之和（记忆化）。 */
function makeFeasible(rem: number, k: number, list: readonly number[], memo: Map<string, boolean>): boolean {
  if (k === 0) return rem === 0
  const smallest = list[0]!
  const largest = list[list.length - 1]!
  if (rem < k * smallest || rem > k * largest) return false
  const key = `${k}:${rem}`
  const cached = memo.get(key)
  if (cached !== undefined) return cached
  let ok = false
  for (const d of list) {
    if (d > rem) break
    if (makeFeasible(rem - d, k - 1, list, memo)) {
      ok = true
      break
    }
  }
  memo.set(key, ok)
  return ok
}

/** 贪心构造具体序列：每步取「不超过剩余可表示上界的最大合法值」（尽量长分镜、末段收余数）。 */
function constructSequence(total: number, count: number, list: readonly number[]): number[] | null {
  const memo = new Map<string, boolean>()
  if (!makeFeasible(total, count, list, memo)) return null
  const out: number[] = []
  let rem = total
  for (let i = 0; i < count; i++) {
    const left = count - i - 1
    let picked = false
    for (let j = list.length - 1; j >= 0; j--) {
      const d = list[j]!
      if (d > rem) continue
      if (makeFeasible(rem - d, left, list, memo)) {
        out.push(d)
        rem -= d
        picked = true
        break
      }
    }
    if (!picked) return null
  }
  return rem === 0 && out.length === count ? out : null
}

export type PlanEpisodeUnitsResult =
  | { ok: true; units: Array<{ unitId: string; durationSec: number }> }
  | { ok: false; reason: 'episode_duration_out_of_range' | 'episode_duration_unrepresentable' }

/**
 * 默认分镜切分方案（AC-4）：按单集时长与模型时长能力给出最小分镜数 N 与各分镜时长。
 * 不引用 `CHAIN_LENGTH_PROFILES`（profile 只作 UI 推荐区间）。
 */
export function planEpisodeUnits(input: {
  episodeDurationSec: number
  capabilities: EpisodeUnitCapabilities
}): PlanEpisodeUnitsResult {
  const total = input.episodeDurationSec
  if (!Number.isInteger(total) || total <= 0) return { ok: false, reason: 'episode_duration_out_of_range' }
  const list = allowedDurationList(input.capabilities)
  if (list.length === 0) return { ok: false, reason: 'episode_duration_out_of_range' }
  const smallest = list[0]!
  const largest = list[list.length - 1]!
  if (total < smallest) return { ok: false, reason: 'episode_duration_out_of_range' }

  const start = Math.max(1, Math.ceil(total / largest))
  const upper = Math.ceil(total / smallest) + 1
  for (let count = start; count <= upper; count++) {
    const seq = constructSequence(total, count, list)
    if (seq) {
      return {
        ok: true,
        units: seq.map((durationSec, index) => ({
          unitId: String(index + 1).padStart(2, '0'),
          durationSec,
        })),
      }
    }
  }
  return { ok: false, reason: 'episode_duration_unrepresentable' }
}

// ---------------------------------------------------------------------------
// 规则机检（AC-2 / AC-3）
// ---------------------------------------------------------------------------

const SPEECH_KINDS: readonly StoryboardSpeechKind[] = ['dialogue', 'monologue', 'narration']
const SOUND_KINDS: readonly StoryboardSoundKind[] = ['sfx', 'bgm', 'ambience', 'silence']
const UNIT_ID_PATTERN = /^\d{2,3}$/

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * 分镜脚本规则机检：errors fail-closed 阻断；warnings 仅提示（`beat_density_high`）。
 * 不校验「Σunit = 单集时长」（Q2 二次裁决已删除该等值约束）。
 */
export function validateStoryboardScript(
  script: StoryboardScript,
  caps: StoryboardValidationCapabilities,
): StoryboardValidationResult {
  const errors: StoryboardIssue[] = []
  const warnings: StoryboardIssue[] = []
  const fail = (code: string, message: string, loc?: { unitId?: string; beatIndex?: number }) => {
    errors.push({ code, ...loc, message })
  }

  if (!script || typeof script !== 'object') {
    fail('invalid_script', '分镜脚本缺失或不是对象')
    return { ok: false, errors, warnings }
  }
  if (script.version !== STORYBOARD_SCRIPT_VERSION) {
    fail('invalid_script', `分镜脚本 version 必须为 ${STORYBOARD_SCRIPT_VERSION}`)
  }
  if (!Number.isInteger(script.episode) || script.episode < 1 || script.episode > 99) {
    fail('invalid_script', 'episode 必须为 1..99 的整数')
  }
  const aspectRatio = typeof script.aspectRatio === 'string' ? script.aspectRatio.trim() : ''
  if (!aspectRatio || !caps.allowedAspectRatios.includes(aspectRatio)) {
    fail('invalid_script', `aspectRatio 非法（模型允许：${caps.allowedAspectRatios.join(' / ') || '无'}）`)
  }
  if (!Number.isInteger(script.durationSec) || script.durationSec < 1 || script.durationSec > 3600) {
    fail('invalid_episode_duration', '单集时长必须为 1..3600 的整数秒（不按 profile 推荐区间卡）')
  }

  if (!Array.isArray(script.units)) {
    fail('invalid_script', 'units 必须是数组')
    return { ok: false, errors, warnings }
  }
  if (script.units.length === 0) {
    fail('empty_units', '至少需要 1 个分镜（分镜数 = 视频节点数）')
    return { ok: false, errors, warnings }
  }

  const allowedDurations = new Set(allowedDurationList(caps))
  const seenUnitIds = new Set<string>()

  for (const unit of script.units) {
    if (!unit || typeof unit !== 'object') {
      fail('invalid_script', '分镜条目必须是对象')
      continue
    }
    const unitId = typeof unit.unitId === 'string' ? unit.unitId : ''
    const unitLoc = unitId ? { unitId } : undefined

    if (!UNIT_ID_PATTERN.test(unitId)) {
      fail('invalid_unit_id', `分镜号 "${String(unit.unitId)}" 非法（应为两位或三位数字，如 01）`, unitLoc)
    } else if (seenUnitIds.has(unitId)) {
      fail('duplicate_unit_id', `分镜号 ${unitId} 重复`, unitLoc)
    } else {
      seenUnitIds.add(unitId)
    }

    const duration = unit.durationSec
    const durationValid =
      typeof duration === 'number' &&
      Number.isFinite(duration) &&
      Number.isInteger(duration) &&
      duration > 0 &&
      allowedDurations.has(duration)
    if (!durationValid) {
      fail(
        'invalid_unit_duration',
        `分镜 ${unitId || '?'} 时长 ${String(duration)}s 不是模型合法时长档位`,
        unitLoc,
      )
    }

    const beats = Array.isArray(unit.beats) ? unit.beats : []
    if (beats.length === 0) {
      fail('empty_beats', `分镜 ${unitId || '?'} 至少需要 1 个分镜镜头`, unitLoc)
      continue
    }

    const intervalInput: VideoPromptPresetTimeSegment[] = []
    for (const [beatIndex, beat] of beats.entries()) {
      const loc = { unitId, beatIndex }
      if (!beat || typeof beat !== 'object') {
        fail('invalid_script', `分镜 ${unitId} 第 ${beatIndex + 1} 段格式非法`, loc)
        continue
      }
      if (!isNonEmptyString(beat.action)) fail('missing_beat_field', '剧情描述（action）不能为空', loc)
      if (!isNonEmptyString(beat.lighting)) fail('missing_beat_field', '光影氛围（lighting）不能为空', loc)
      if (!isNonEmptyString(beat.camera)) fail('missing_beat_field', '运镜（camera）不能为空', loc)

      // 区间校验用占位 action 兜底：动作空已单独报 missing_beat_field，不让它遮住后续连续性检查。
      intervalInput.push({
        startSec: beat.startSec,
        endSec: beat.endSec,
        action: isNonEmptyString(beat.action) ? beat.action : '·',
      })

      // --- 台词/旁白（③） ---
      if (!Array.isArray(beat.dialogue)) {
        fail('invalid_script', 'dialogue 字段缺失或不是数组（无台词写空数组）', loc)
      } else {
        const nonNarration = beat.dialogue.filter((line) => line && line.kind !== 'narration').length
        for (const line of beat.dialogue) {
          if (!line || typeof line !== 'object') {
            fail('invalid_script', '台词条目格式非法', loc)
            continue
          }
          if (!SPEECH_KINDS.includes(line.kind)) {
            fail('dialogue_invalid_kind', `台词类型 "${String(line.kind)}" 非法（对白/独白/旁白）`, loc)
          }
          if (line.kind === 'dialogue' || line.kind === 'monologue') {
            if (!isNonEmptyString(line.speaker)) {
              fail('dialogue_missing_speaker', '对白/独白缺少说话人（speaker）', loc)
            }
          }
          if (line.kind === 'dialogue' && !isNonEmptyString(line.addressee)) {
            fail('dialogue_missing_addressee', '对白缺少对话对象（addressee）', loc)
          }
          if (line.kind === 'monologue' && typeof line.inner !== 'boolean') {
            fail('dialogue_missing_inner', '独白必须声明 inner（true=内心独白 / false=出声自语）', loc)
          }
          if (!isNonEmptyString(line.text)) {
            fail('dialogue_empty_text', '台词文本不能为空', loc)
          }
          if (nonNarration >= 2 && !isNonEmptyString(line.speakerPosition)) {
            fail('dialogue_missing_position', '同一分镜镜头内多条对白/独白必须各自写明站位（speakerPosition）', loc)
          }
        }
      }

      // --- 音乐音效（④） ---
      if (!Array.isArray(beat.sound)) {
        fail('invalid_script', 'sound 字段缺失或不是数组（无音效写空数组）', loc)
      } else {
        for (const cue of beat.sound) {
          if (!cue || typeof cue !== 'object') {
            fail('invalid_script', '音效条目格式非法', loc)
            continue
          }
          if (!SOUND_KINDS.includes(cue.kind)) {
            fail('sound_invalid_kind', `音效类型 "${String(cue.kind)}" 非法（sfx/bgm/ambience/silence）`, loc)
          }
          if (cue.kind !== 'silence' && !isNonEmptyString(cue.description)) {
            fail('sound_missing_description', `音效 ${String(cue.kind)} 缺少描述（description）`, loc)
          }
        }
        const hasSilence = beat.sound.some((cue) => cue && cue.kind === 'silence')
        if (hasSilence && beat.sound.length > 1) {
          fail('sound_silence_conflict', 'silence 表示主动留白，不得与其它音效同段并存', loc)
        }
      }
    }

    // --- ② 时间线连续性/覆盖（复用单一真源） ---
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
      const intervalError = validateTimeSegmentIntervals(intervalInput, duration)
      if (intervalError) {
        fail('invalid_beat_interval', intervalError, unitLoc)
      }
      // 段密度软建议（Q4 二次裁决）：平均每段 <1s 仅提示，不阻断。
      if (duration / beats.length < 1) {
        warnings.push({
          code: 'beat_density_high',
          unitId,
          message: `分镜 ${unitId || '?'} 平均每段 ${(duration / beats.length).toFixed(2)}s < 1s，段过密模型可能丢段（建议 4-5s 用 2-3 段、8-10s 用 3-5 段）`,
        })
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings }
}

// ---------------------------------------------------------------------------
// 确定性序列化（AC-1）
// ---------------------------------------------------------------------------

const TABLE_HEADER =
  '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |'
const TABLE_SEPARATOR = '|---|---|---|---|---|---|---|---|---|---|---|'

/** 秒数文本：去尾零（2 → '2'，2.5 → '2.5'）。 */
function formatSeconds(value: number): string {
  return String(Number(value.toFixed(3)))
}

/** 表格单元格安全化：管道符换全角、换行压成空格。 */
function tableCell(text: string): string {
  return String(text ?? '')
    .replace(/\|/g, '｜')
    .replace(/\s*\r?\n\s*/g, ' ')
    .trim()
}

function dialogueToCell(line: StoryboardDialogueLine): string {
  const speaker = typeof line.speaker === 'string' ? line.speaker.trim() : ''
  const text = typeof line.text === 'string' ? line.text.trim() : ''
  if (line.kind === 'narration') return `旁白 · ${speaker || '旁白'}：${text}`
  if (line.kind === 'monologue') return `独白 · ${speaker}${line.inner === true ? '（内心）' : ''}：${text}`
  return `台词 · ${speaker}：${text}`
}

function audioCells(beat: StoryboardBeat): string {
  const parts: string[] = []
  const dialogue = Array.isArray(beat.dialogue) ? beat.dialogue : []
  const sound = Array.isArray(beat.sound) ? beat.sound : []
  for (const line of dialogue) parts.push(dialogueToCell(line))
  const onlySilence = sound.length > 0 && sound.every((cue) => cue.kind === 'silence')
  if (onlySilence && parts.length === 0) {
    parts.push('静默')
  } else {
    for (const cue of sound) {
      if (cue.kind === 'silence') continue
      parts.push(`${cue.kind}：${(cue.description ?? '').trim()}`)
    }
  }
  return parts.length > 0 ? parts.join('；') : '—'
}

/**
 * 结构化脚本 → 既有 11 列镜头表（一分镜镜头一行 `V{unitId}·S{i+1}`；行内 Beat 用局部偏移 `[0-Δs]`）。
 * 结果恒可通过 `validateStoryboardTable(table, { maxDuration })`（当脚本本身合法时）。
 */
export function serializeStoryboardScriptToTable(script: StoryboardScript): string {
  const rows: string[] = []
  for (const unit of script.units) {
    const unitId = unit.unitId
    for (const [index, beat] of unit.beats.entries()) {
      const delta = beat.endSec - beat.startSec
      const deltaText = formatSeconds(delta)
      const action = (beat.action ?? '').trim()
      const camera = (beat.camera ?? '').trim()
      const lighting = (beat.lighting ?? '').trim()
      const beatCell = `[0-${deltaText}s] ${action}；运镜：${camera}；光影：${lighting}`
      const shotId = `V${unitId}·S${String(index + 1).padStart(2, '0')}`
      rows.push(
        `| ${shotId} | ${tableCell(beatCell)} | — | — | — | ${tableCell(camera)} | ${deltaText}s | ${tableCell(action)} | — | ${tableCell(audioCells(beat))} | ${tableCell(lighting)} |`,
      )
    }
  }
  return [TABLE_HEADER, TABLE_SEPARATOR, ...rows].join('\n')
}

// ---------------------------------------------------------------------------
// 下游：motion 分段与提示词正文（AC-7）
// ---------------------------------------------------------------------------

/** 恒返回分段（任何合法时长，无 <8s 门、无 null 分支）：覆盖 [0, durationSec]。 */
export function composeUnitMotionSegments(unit: StoryboardUnit): VideoPromptPresetTimeSegment[] {
  return unit.beats.map((beat) => ({
    startSec: beat.startSec,
    endSec: beat.endSec,
    action: `${beat.action}；运镜：${beat.camera}；光影：${beat.lighting}`,
  }))
}

/** 提示词正文：每 beat 一行 `[t0-t1s] action；运镜：camera；光影：lighting`（与 segments 同源同序）。 */
export function composeUnitMotionPromptText(unit: StoryboardUnit): string {
  return unit.beats
    .map(
      (beat) =>
        `[${formatSeconds(beat.startSec)}-${formatSeconds(beat.endSec)}s] ${beat.action}；运镜：${beat.camera}；光影：${beat.lighting}`,
    )
    .join('\n')
}

// ---------------------------------------------------------------------------
// 下游：资产视图与音频 kind 映射（§8.3）
// ---------------------------------------------------------------------------

export interface StoryboardAssetBeatView {
  startSec: number
  endSec: number
  action: string
  lighting: string
  camera: string
  dialogue: StoryboardDialogueLine[]
  sound: StoryboardSoundCue[]
}

export interface StoryboardAssetUnitView {
  unitId: string
  durationSec: number
  beats: StoryboardAssetBeatView[]
}

export interface AssetSpeakerLine {
  unitId: string
  beatIndex: number
  kind: StoryboardSpeechKind
  addressee?: string
  speakerPosition?: string
  inner?: boolean
  text: string
}

export interface StoryboardAssetPromptInput {
  episode: number
  durationSec: number
  visualStyle?: string
  aspectRatio: string
  musicStyle?: string
  units: StoryboardAssetUnitView[]
  /** 按说话人去重聚合的台词（含旁白默认键「旁白」），供配音资产表对齐角色/音色。 */
  dialogueBySpeaker: Record<string, AssetSpeakerLine[]>
}

/** 只读视图：按分镜聚合 + 按说话人聚合台词；零生成调用、零落库。 */
export function deriveAssetPromptInput(script: StoryboardScript): StoryboardAssetPromptInput {
  const units: StoryboardAssetUnitView[] = script.units.map((unit) => ({
    unitId: unit.unitId,
    durationSec: unit.durationSec,
    beats: unit.beats.map((beat) => ({
      startSec: beat.startSec,
      endSec: beat.endSec,
      action: beat.action,
      lighting: beat.lighting,
      camera: beat.camera,
      dialogue: beat.dialogue,
      sound: beat.sound,
    })),
  }))

  const dialogueBySpeaker: Record<string, AssetSpeakerLine[]> = {}
  for (const unit of script.units) {
    for (const [beatIndex, beat] of unit.beats.entries()) {
      for (const line of beat.dialogue) {
        const speaker = typeof line.speaker === 'string' && line.speaker.trim() ? line.speaker.trim() : '旁白'
        const entry: AssetSpeakerLine = {
          unitId: unit.unitId,
          beatIndex,
          kind: line.kind,
          text: line.text,
        }
        if (line.addressee !== undefined) entry.addressee = line.addressee
        if (line.speakerPosition !== undefined) entry.speakerPosition = line.speakerPosition
        if (line.inner !== undefined) entry.inner = line.inner
        ;(dialogueBySpeaker[speaker] ??= []).push(entry)
      }
    }
  }

  return {
    episode: script.episode,
    durationSec: script.durationSec,
    ...(script.visualStyle !== undefined ? { visualStyle: script.visualStyle } : {}),
    aspectRatio: script.aspectRatio,
    ...(script.musicStyle !== undefined ? { musicStyle: script.musicStyle } : {}),
    units,
    dialogueBySpeaker,
  }
}

export type StoryboardAudioTrack =
  | { source: 'dialogue'; kind: StoryboardSpeechKind; inner?: boolean }
  | { source: 'sound'; kind: StoryboardSoundKind }

/** 脚本侧台词/音效 → 既有音频资产三类（`AudioKind`，§8.3 映射复用）。 */
export function mapStoryboardAudioKind(track: StoryboardAudioTrack): AudioKind {
  if (track.source === 'dialogue') return 'voice'
  return track.kind === 'bgm' ? 'music' : 'design'
}
