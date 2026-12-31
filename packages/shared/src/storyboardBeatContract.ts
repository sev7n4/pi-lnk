/**
 * 分镜表 Beat 时间轴 + 节点分组的确定性契约（形态1，spec 2026-12-26-storyboard-beat-group-form1-design.md）。
 *
 * 边界（第一原则）：
 *  - 纯函数、零 IO、零 DB：只判「镜头表的时间轴与时长是否自洽、分组是否可被一个视频节点承载」；
 *  - 复用 anchorPhraseContract.TIME_SEGMENT_MARKER 与 videoPromptPresetContract.validateTimeSegmentIntervals，
 *    产出 VideoPromptPresetTimeSegment[] 形状，可直接接线 set_video_prompt_preset；
 *  - 不做 11 列强制硬门（列齐 ≠ 质量），只校验会真实导致下游失败的字段。
 */

import { TIME_SEGMENT_MARKER } from './anchorPhraseContract'
import {
  validateTimeSegmentIntervals,
  type VideoPromptPresetTimeSegment,
} from './videoPromptPresetContract'

const GROUPED_SHOT_ID = /^(V\d+)\s*[·•]\s*(S\d+[A-Z]?)$/i
const PLAIN_SHOT_ID = /^(S\d+[A-Z]?)$/i
const DURATION_CELL = /^(\d+(?:\.\d+)?)\s*s?$/i

function cleanCell(raw: string): string {
  return String(raw ?? '')
    .replace(/[`*]/g, '')
    .trim()
}

export interface StoryboardShotId {
  videoNodeId?: string
  shotId: string
}

export interface StoryboardShotRow {
  videoNodeId?: string
  shotId: string
  beats: VideoPromptPresetTimeSegment[]
  duration: number
  lineNumber: number
}

export interface StoryboardVideoNodeGroup {
  videoNodeId: string
  shotIds: string[]
  duration: number
  /** 按行序全局偏移后的时间轴，覆盖 [0, duration]，可直接作为 timeSegments 使用。 */
  beats: VideoPromptPresetTimeSegment[]
}

export interface StoryboardTableVerdict {
  ok: boolean
  errors: string[]
  rows: StoryboardShotRow[]
  groups: StoryboardVideoNodeGroup[]
}

/** 解析 Shot ID 列：`V01·S01` → 分组 V01 + 镜 S01；裸 `S01` → 无分组（一镜一节点）。 */
export function parseStoryboardShotId(raw: string): StoryboardShotId | null {
  const cell = cleanCell(raw)
  const grouped = GROUPED_SHOT_ID.exec(cell)
  if (grouped) {
    return { videoNodeId: grouped[1].toUpperCase(), shotId: grouped[2].toUpperCase() }
  }
  const plain = PLAIN_SHOT_ID.exec(cell)
  return plain ? { shotId: plain[1].toUpperCase() } : null
}

/** 解析 Beat 列时间轴，产出与 VideoPromptPresetTimeSegment 同形的数组。 */
export function parseStoryboardBeats(cell: string): VideoPromptPresetTimeSegment[] {
  const text = String(cell ?? '')
  const marks: Array<{ startSec: number; endSec: number; at: number; len: number }> = []
  TIME_SEGMENT_MARKER.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TIME_SEGMENT_MARKER.exec(text)) !== null) {
    marks.push({ startSec: Number(m[1]), endSec: Number(m[2]), at: m.index, len: m[0].length })
  }
  return marks.map((mk, i) => {
    const from = mk.at + mk.len
    const to = i + 1 < marks.length ? marks[i + 1].at : text.length
    const action = text
      .slice(from, to)
      .replace(/^[；;,，、\s]+/, '')
      .replace(/[；;,，、\s]+$/, '')
      .trim()
    return { startSec: mk.startSec, endSec: mk.endSec, action }
  })
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cleanCell)
}

/**
 * 校验镜头表的时间轴、数值时长与节点分组。
 * `maxDuration` 取目标模型 `duration.max`（来自 @lnkpi/shared capability，不在此硬编码）。
 */
export function validateStoryboardTable(
  markdown: string,
  opts?: { maxDuration?: number },
): StoryboardTableVerdict {
  const errors: string[] = []
  const rows: StoryboardShotRow[] = []
  const lines = String(markdown ?? '').split(/\r?\n/)
  const headerIndex = lines.findIndex((l) => {
    if (!l.trim().startsWith('|')) return false
    const cells = splitRow(l)
    return cells.includes('Shot ID') && cells.includes('Beat') && cells.includes('时长')
  })
  if (headerIndex < 0) {
    return { ok: false, errors: ['找不到镜头表表头（需含 Shot ID / Beat / 时长 三列）'], rows, groups: [] }
  }
  const header = splitRow(lines[headerIndex])
  const idxShot = header.indexOf('Shot ID')
  const idxBeat = header.indexOf('Beat')
  const idxDuration = header.indexOf('时长')

  const seenShots = new Set<string>()
  const groupRows = new Map<string, StoryboardShotRow[]>()
  const groupOrder: string[] = []
  /** 每组最后一次出现的行号（分组连续性判定用）。 */
  const groupLastLine = new Map<string, number>()
  let openGroup: string | null = null

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim().startsWith('|')) {
      if (i > headerIndex + 1 && line.trim() !== '') break
      continue
    }
    if (/^\|[\s:|-]+\|$/.test(line.trim())) continue
    const cells = splitRow(line)
    if (cells.length < header.length) continue
    const lineNo = i + 1
    const id = parseStoryboardShotId(cells[idxShot] ?? '')
    if (!id) {
      errors.push(`第 ${lineNo} 行 Shot ID 非法（应为 Sxx 或 V01·Sxx）`)
      continue
    }
    // 唯一性按「完整 Shot ID」判：分组前缀 Vxx 是镜号命名空间的一部分
    //（skill 约定「S03A 每场重新起编」⇒ V01·S01 与 V02·S01 是两个不同的镜，
    //  但裸 S01 与 S01 仍互斥）。旧的全表裸 shotId 去重会把合法多场景表误判为重复。
    const shotKey = id.videoNodeId ? `${id.videoNodeId}·${id.shotId}` : id.shotId
    if (seenShots.has(shotKey)) errors.push(`第 ${lineNo} 行重复 Shot ID ${shotKey}`)
    seenShots.add(shotKey)

    const durMatch = DURATION_CELL.exec(cells[idxDuration] ?? '')
    if (!durMatch) {
      errors.push(`第 ${lineNo} 行时长列不是数值（如 3s / 12s）`)
      continue
    }
    const duration = Number(durMatch[1])
    if (opts?.maxDuration !== undefined && duration > opts.maxDuration) {
      errors.push(`第 ${lineNo} 行时长 ${duration}s 超过模型能力上限 ${opts.maxDuration}s`)
    }

    const beats = parseStoryboardBeats(cells[idxBeat] ?? '')
    if (beats.length === 0) {
      errors.push(`第 ${lineNo} 行 Beat 列缺少 [t0-t1s] 时间轴`)
    } else {
      const sum = beats.reduce((acc, b) => acc + (b.endSec - b.startSec), 0)
      if (Math.abs(sum - duration) > 1e-6) {
        errors.push(`第 ${lineNo} 行 Σ(beat 区间)=${sum}s ≠ 时长列 ${duration}s`)
      }
      const intervalError = validateTimeSegmentIntervals(beats, duration)
      if (intervalError) errors.push(`第 ${lineNo} 行 ${intervalError}`)
    }

    const row: StoryboardShotRow = { ...id, beats, duration, lineNumber: lineNo }
    rows.push(row)
    if (id.videoNodeId) {
      // ⭐ 分组连续性：同组行必须相邻（裸镜行也会打断分组）。
      // 此前只比对「上一个分组」，裸镜行会把 openGroup 置空 ⇒ 裸镜→同组 的断裂漏检，
      // 而 S6 编译器按组产 clip ⇒ 漏检会让编译结果与镜头表行序错位。
      const lastLine = groupLastLine.get(id.videoNodeId)
      if (lastLine !== undefined && lastLine !== lineNo - 1) {
        errors.push(`第 ${lineNo} 行分组 ${id.videoNodeId} 的行不连续`)
      }
      groupLastLine.set(id.videoNodeId, lineNo)
      if (openGroup && openGroup !== id.videoNodeId) {
        if (openGroup !== undefined && groupRows.has(id.videoNodeId)) {
          errors.push(`第 ${lineNo} 行分组 ${id.videoNodeId} 的行不连续`)
        }
        openGroup = id.videoNodeId
      } else if (!openGroup) {
        openGroup = id.videoNodeId
      }
      if (!groupRows.has(id.videoNodeId)) {
        groupRows.set(id.videoNodeId, [])
        groupOrder.push(id.videoNodeId)
      }
      groupRows.get(id.videoNodeId)!.push(row)
    } else {
      openGroup = null
    }
  }

  const groups: StoryboardVideoNodeGroup[] = []
  for (const videoNodeId of groupOrder) {
    const members = groupRows.get(videoNodeId)!
    const duration = members.reduce((acc, r) => acc + r.duration, 0)
    if (opts?.maxDuration !== undefined && duration > opts.maxDuration) {
      errors.push(`分组 ${videoNodeId} 总时长 ${duration}s 超过模型能力上限 ${opts.maxDuration}s`)
    }
    const beats: VideoPromptPresetTimeSegment[] = []
    let offset = 0
    for (const member of members) {
      for (const beat of member.beats) {
        beats.push({ ...beat, startSec: beat.startSec + offset, endSec: beat.endSec + offset })
      }
      offset += member.duration
    }
    const intervalError = beats.length > 0 ? validateTimeSegmentIntervals(beats, duration) : null
    if (intervalError) errors.push(`分组 ${videoNodeId} ${intervalError}`)
    groups.push({
      videoNodeId,
      shotIds: members.map((r) => r.shotId),
      duration,
      beats,
    })
  }

  return { ok: errors.length === 0, errors, rows, groups }
}

/** 取指定视频节点分组的全局时间轴，可直接作为 set_video_prompt_preset 的 timeSegments。 */
export function buildGroupTimeSegments(
  verdict: StoryboardTableVerdict,
  videoNodeId: string,
): VideoPromptPresetTimeSegment[] {
  return verdict.groups.find((g) => g.videoNodeId === videoNodeId)?.beats ?? []
}
