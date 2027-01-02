#!/usr/bin/env npx tsx
/**
 * 分镜 Beat 时间轴 + 节点分组静态门禁（形态1，spec 2026-12-26-storyboard-beat-group-form1-design.md §3.4）。
 *
 * 判据不打在「11 列齐不齐」（文案形态 ≠ 质量），而打在真实会导致下游失败的契约：
 *   1. 从 drama-storyboard SKILL.md 抽取规范示例表，**调用真实 validateStoryboardTable**
 *      （非复刻逻辑）断言 Σbeat == 时长、区间连续覆盖、分组总时长 ≤ duration.max；
 *   2. 变异自检：把示例表某行区间改短 ⇒ 真校验器必须转红（证明判据咬得住）；
 *   3. skill 关键约束句存在（含 A1 红线：不点名延迟工具）。
 */
import { readFileSync } from 'node:fs'
import { validateStoryboardTable } from '../packages/shared/src/storyboardBeatContract'
import { validateStoryboardFidelity } from '../packages/shared/src/storyboardFidelityContract'

const root = process.cwd()
const storyboardPath = `${root}/skills/drama-storyboard/SKILL.md`
const motionPath = `${root}/skills/drama-motion-video/SKILL.md`
const storyboard = readFileSync(storyboardPath, 'utf8')
const motion = readFileSync(motionPath, 'utf8')
const missing: string[] = []

function extractExampleTable(text: string): string {
  const lines = text.split(/\r?\n/)
  const headerIdx = lines.findIndex((l) => l.startsWith('| Shot ID | Beat | 景别 |'))
  if (headerIdx < 0) return ''
  const out: string[] = []
  for (let i = headerIdx; i < lines.length; i++) {
    if (!lines[i].trim().startsWith('|')) break
    out.push(lines[i])
  }
  return out.join('\n')
}

const example = extractExampleTable(storyboard)
if (!example) {
  missing.push('drama-storyboard/SKILL.md 找不到规范示例 11 列表')
} else {
  const verdict = validateStoryboardTable(example, { maxDuration: 12 })
  if (!verdict.ok) missing.push(`规范示例表未通过真实校验器：${verdict.errors.join('；')}`)
  if (verdict.groups.length !== 1 || verdict.groups[0].videoNodeId !== 'V01') {
    missing.push(`规范示例表应有 V01 分组，实际 ${verdict.groups.map((g) => g.videoNodeId).join(',')}`)
  }
  const fidelity = validateStoryboardFidelity(example, { maxDuration: 12 })
  if (!fidelity.ok) missing.push(`规范示例表未通过内容硬门（validateStoryboardFidelity）：${fidelity.errors.join('；')}`)
  if (verdict.groups[0]?.beats.length !== 4) {
    missing.push(`规范示例表 V01 应有 4 个 beat，实际 ${verdict.groups[0]?.beats.length ?? 0}`)
  }
  // 变异自检：把末行 [0-4s] 改短为 [0-3s]，真校验器必须转红
  const mutated = example.replace('[0-4s] 触发：报站声起，手机滑落', '[0-3s] 触发：报站声起，手机滑落')
  if (mutated === example) {
    missing.push('变异自检失败：示例表找不到末行 [0-4s] 标记')
  } else if (validateStoryboardTable(mutated, { maxDuration: 12 }).ok) {
    missing.push('变异自检失败：改短 Beat 区间后真校验器未转红（判据假绿）')
  }
}

const checks: Array<[string, string, string[]]> = [
  [
    'skills/drama-storyboard/SKILL.md',
    storyboard,
    [
      'version: "0.12.0"',
      '时间轴 + 叙事目的',
      '节点分组前缀',
      'Σ(beat 区间) == 时长列数值',
      'validateStoryboardTable',
      '静帧阶段仍不写分段',
      'tool_search',
      'duration.max',
      '勿直呼其名',
      'StoryboardScript',
      'validateStoryboardScript',
      'validateStoryboardFidelity',
      '台词忠实度',
      '写入硬门',
      '每行 Beat 各自从 0 秒起',
      '＋ 补镜头',
      '### 分镜单协议',
    ],
  ],
  [
    'skills/drama-motion-video/SKILL.md',
    motion,
    [
      'version: "0.10.0"',
      '消费镜头表节点分组',
      'tool_search',
      '回读',
      'continuousTake=true',
      'video_duration = Σ时长',
      '一镜 → 一段 motion 描述',
      '待真实出片验证，不臆断',
      'composeUnitMotionSegments',
      '每段只给一条主指令',
      '形态2',
    ],
  ],
]
for (const [file, text, needles] of checks) {
  for (const needle of needles) {
    if (!text.includes(needle)) missing.push(`${file}: ${needle}`)
  }
}

// A1 红线：skill 正文不得点名延迟读工具
for (const [file, text] of [['storyboard', storyboard], ['motion-video', motion]] as const) {
  if (/\b(get_node|list_model_options)\b/.test(text)) missing.push(`${file}: 点名了延迟工具`)
}

if (missing.length) {
  console.error(missing.join('\n'))
  process.exit(1)
}
console.log('storyboard beat group contract OK')
