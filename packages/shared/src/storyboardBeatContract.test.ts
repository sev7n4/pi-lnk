import { describe, expect, it } from 'vitest'
import {
  buildGroupTimeSegments,
  parseStoryboardBeats,
  parseStoryboardShotId,
  validateStoryboardTable,
} from './storyboardBeatContract'

const HEADER = '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |'
const SEP = '|---|---|---|---|---|---|---|---|---|---|---|'

function row(shotId: string, beats: string, duration: string): string {
  return `| ${shotId} | ${beats} | MS | 平视 | 主体 | static | ${duration} | 变化 | 调度 | 静默 | 锚点 |`
}

function table(rows: string[]): string {
  return `# 镜头表\n\n${HEADER}\n${SEP}\n${rows.join('\n')}\n`
}

describe('parseStoryboardShotId', () => {
  it('解析 V01·S01 分组前缀', () => {
    expect(parseStoryboardShotId('V01·S01')).toEqual({ videoNodeId: 'V01', shotId: 'S01' })
    expect(parseStoryboardShotId('**V02•S03A**')).toEqual({ videoNodeId: 'V02', shotId: 'S03A' })
  })

  it('裸 Sxx 兼容一镜一节点（无分组）', () => {
    expect(parseStoryboardShotId('S01')).toEqual({ videoNodeId: undefined, shotId: 'S01' })
  })

  it('非法 Shot ID 返回 null', () => {
    expect(parseStoryboardShotId('镜头1')).toBeNull()
    expect(parseStoryboardShotId('V01-S01')).toBeNull()
  })
})

describe('parseStoryboardBeats', () => {
  it('复用既有时间分段标记，产出 timeSegments 形状', () => {
    expect(parseStoryboardBeats('[0-3s] 车厢全景推近；[3-12s] 手机滑落')).toEqual([
      { startSec: 0, endSec: 3, action: '车厢全景推近' },
      { startSec: 3, endSec: 12, action: '手机滑落' },
    ])
  })

  it('无标记返回空数组', () => {
    expect(parseStoryboardBeats('缓慢推近')).toEqual([])
  })
})

describe('validateStoryboardTable', () => {
  it('单行单 beat：Σbeat == 时长，通过', () => {
    const verdict = validateStoryboardTable(table([row('S01', '[0-3s] 车厢全景推近', '3s')]))
    expect(verdict.ok).toBe(true)
    expect(verdict.errors).toEqual([])
    expect(verdict.rows).toHaveLength(1)
    expect(verdict.groups).toEqual([])
  })

  it('单行多 beat：连续覆盖 [0, duration]，通过', () => {
    const verdict = validateStoryboardTable(
      table([row('V01·S01', '[0-3s] 全景推近；[3-6s] 苏晚低头；[6-10s] 林远舟摊图纸；[10-12s] 报站+手机滑落', '12s')]),
      { maxDuration: 12 },
    )
    expect(verdict.ok).toBe(true)
    expect(verdict.groups[0].beats).toHaveLength(4)
    expect(buildGroupTimeSegments(verdict, 'V01')).toEqual(verdict.groups[0].beats)
  })

  it('多镜分组：组内 beat 按行序拼接并全局偏移，覆盖 [0, Σ时长]', () => {
    const verdict = validateStoryboardTable(
      table([
        row('V01·S01', '[0-3s] 车厢全景推近', '3s'),
        row('V01·S02', '[0-2s] 苏晚低头看手机', '2s'),
        row('V01·S03', '[0-3s] 林远舟摊开图纸', '3s'),
        row('V01·S04', '[0-4s] 报站声起，手机滑落', '4s'),
      ]),
      { maxDuration: 12 },
    )
    expect(verdict.ok).toBe(true)
    expect(verdict.groups).toHaveLength(1)
    expect(verdict.groups[0].shotIds).toEqual(['S01', 'S02', 'S03', 'S04'])
    expect(verdict.groups[0].duration).toBe(12)
    expect(verdict.groups[0].beats.map((b) => [b.startSec, b.endSec])).toEqual([
      [0, 3], [3, 5], [5, 8], [8, 12],
    ])
  })

  it('Σbeat ≠ 时长 ⇒ 转红', () => {
    const verdict = validateStoryboardTable(table([row('S01', '[0-3s] 全景推近', '5s')]))
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('Σ(beat 区间)=3s ≠ 时长列 5s')
  })

  it('beat 缺口/不连续 ⇒ 转红', () => {
    const verdict = validateStoryboardTable(table([row('S01', '[0-2s] 甲；[3-5s] 乙', '5s')]))
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('与前一段不连续')
  })

  it('末段未覆盖 duration ⇒ 转红', () => {
    const verdict = validateStoryboardTable(table([row('S01', '[0-2s] 甲；[2-4s] 乙', '5s')]))
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('最后一个时间分段必须覆盖到声明的 duration')
  })

  it('超 maxDuration ⇒ 转红', () => {
    const verdict = validateStoryboardTable(table([row('S01', '[0-15s] 甲', '15s')]), { maxDuration: 12 })
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('超过模型能力上限 12s')
  })

  it('分组总时长超 maxDuration ⇒ 转红', () => {
    const verdict = validateStoryboardTable(
      table([
        row('V01·S01', '[0-5s] 甲', '5s'),
        row('V01·S02', '[0-5s] 乙', '5s'),
        row('V01·S03', '[0-5s] 丙', '5s'),
      ]),
      { maxDuration: 12 },
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('分组 V01 总时长 15s 超过模型能力上限 12s')
  })

  it('分组行在表中不连续 ⇒ 转红', () => {
    const verdict = validateStoryboardTable(
      table([
        row('V01·S01', '[0-3s] 甲', '3s'),
        row('V02·S02', '[0-3s] 乙', '3s'),
        row('V01·S03', '[0-3s] 丙', '3s'),
      ]),
      { maxDuration: 12 },
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('分组 V01 的行不连续')
  })

  it('裸镜行打断同组 ⇒ 转红（分组必须连续，S6 编译器按组产 clip）', () => {
    const verdict = validateStoryboardTable(
      table([
        row('V01·S01', '[0-3s] 甲', '3s'),
        row('S02', '[0-3s] 乙', '3s'),
        row('V01·S03', '[0-3s] 丙', '3s'),
      ]),
      { maxDuration: 12 },
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('分组 V01 的行不连续')
  })

  it('Beat 列缺时间轴 / 时长非数值 / 找不到表头 ⇒ 转红', () => {
    expect(validateStoryboardTable(table([row('S01', '缓慢推近', '3s')])).errors.join('\n')).toContain('缺少 [t0-t1s] 时间轴')
    expect(validateStoryboardTable(table([row('S01', '[0-3s] 甲', '约三秒')])).errors.join('\n')).toContain('时长列不是数值')
    expect(validateStoryboardTable('| # | 画面 |\n|---|---|\n| S01 | 甲 |').errors.join('\n')).toContain('找不到镜头表表头')
  })

  it('重复 Shot ID ⇒ 转红', () => {
    const verdict = validateStoryboardTable(table([row('S01', '[0-3s] 甲', '3s'), row('S01', '[0-3s] 乙', '3s')]))
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('重复 Shot ID S01')
  })

  it('不同分组下的同名镜号（V01·S01 与 V02·S01）合法——镜号每场重新起编', () => {
    const verdict = validateStoryboardTable(
      table([row('V01·S01', '[0-3s] 甲', '3s'), row('V02·S01', '[0-3s] 乙', '3s')]),
    )
    expect(verdict.errors).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  it('同一分组下重复镜号（V01·S01 两次）仍转红', () => {
    const verdict = validateStoryboardTable(
      table([row('V01·S01', '[0-3s] 甲', '3s'), row('V01·S01', '[0-3s] 乙', '3s')]),
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.errors.join('\n')).toContain('重复 Shot ID V01·S01')
  })
})
