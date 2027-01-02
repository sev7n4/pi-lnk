#!/usr/bin/env npx tsx
/**
 * Drama role card 登记门禁（spec 2027-01-01-drama-role-card-registration-design.md §3.3）
 *
 * 锁四段不变量：
 *   ① 存在性：三份 role card 存在且六字段标题齐（人设/目标/工具面/上下文最小集/交付契约/触发阶段）；
 *   ② 锚点串：每卡含其机器面锚点名（引用不抄录；锚点失引即红）；
 *   ③ 宿主引用：三个 SKILL.md 正文（`## 变更记录` 前）各含对应 role card 引用；
 *   ④ 划界声明：审校卡含「drama-qc-review」划界句（连续性审校 ≠ 成片审片）。
 *
 * 变异自检：经环境变量注入变异串，内存中把该串从对应卡文本删除后重跑判据，
 * 本脚本必须 exit 1（零磁盘改写，同款于 verify-drama-s3-layer.ts 的 SELFTEST_ENV 模式）。
 *
 * 判据用 markdown 容错正则（允许 `**` / 反引号 / 空白夹断字面串），避免格式微调误报。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = fileURLToPath(import.meta.url)
const root = resolve(dirname(scriptPath), '..')
const SELFTEST_ENV = 'DRAMA_ROLE_CARDS_MUTATION_SELFTEST'
const SELFTEST_TEXT_ENV = 'DRAMA_ROLE_CARDS_MUTATION_TEXT'

// 无磁盘写入 ⇒ 无残留；仍挂信号处理器保证中断时明确退出
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => process.exit(130))
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** markdown 容错正则：逐字匹配字面串，但允许字间夹 `**`、反引号或空白 */
function mdPattern(literal: string): RegExp {
  return new RegExp([...literal].map(escapeRegExp).join('(?:\\s|\\*{1,2}|`)*'), 'm')
}

/** 六字段标题（同款 role-card-writer.md 章节名） */
const SIX_SECTIONS = ['人设', '目标', '工具面', '上下文最小集', '交付契约', '触发阶段'] as const

/** 判据 ④：审校卡与成片审片的划界句 */
const CONTINUITY_CARD_BOUNDARY = 'drama-qc-review'

interface CardSpec {
  file: string
  hostSkill: string
  /** 每卡必须引用的机器面锚点（字面可 grep） */
  anchors: string[]
}

const CARDS: CardSpec[] = [
  {
    file: 'skills/drama-script-writing/references/role-card-continuity.md',
    hostSkill: 'skills/drama-script-writing/SKILL.md',
    anchors: ['check_continuity', 'ALWAYS_ON_TOOL_NAMES', 'rubric-continuity.md'],
  },
  {
    file: 'skills/drama-storyboard/references/role-card-storyboard.md',
    hostSkill: 'skills/drama-storyboard/SKILL.md',
    anchors: ['create_nodes_batch', 'validateStoryboardTable', 'verify-storyboard-beat-contract', 'STORYBOARD_TOOL_WHITELIST'],
  },
  {
    file: 'skills/drama-audio-design/references/role-card-voice-director.md',
    hostSkill: 'skills/drama-audio-design/SKILL.md',
    anchors: ['run_audio_generation', 'profile_id', 'verify-drama-b-docs'],
  },
]

/** 读卡（内存 override 用于变异自检，零磁盘改写） */
function loadCardText(card: CardSpec, overrides: Map<string, string>): string {
  const override = overrides.get(card.file)
  if (override !== undefined) return override
  try {
    return readFileSync(resolve(root, card.file), 'utf8')
  } catch {
    return ''
  }
}

function checkAll(overrides: Map<string, string> = new Map()): string[] {
  const missing: string[] = []

  for (const card of CARDS) {
    const text = loadCardText(card, overrides)
    if (!text) {
      missing.push(`缺少 role card：${card.file}`)
      continue
    }
    // ① 六字段标题齐（标题行锚定：必须以 markdown heading 形式存在，防子串误报漏报）
    for (const section of SIX_SECTIONS) {
      const headingRe = new RegExp(`^#{1,6}\\s*[^\\n]*${[...section].map(escapeRegExp).join('(?:\\s|\\*{1,2}|`)*')}[^\\n]*$`, 'm')
      if (!headingRe.test(text)) missing.push(`${card.file} 缺字段标题「${section}」`)
    }
    // ② 锚点串逐条在位（引用不抄录的防漂移锚）
    for (const anchor of card.anchors) {
      if (!mdPattern(anchor).test(text)) missing.push(`${card.file} 缺机器面锚点「${anchor}」`)
    }
    // ④ 划界声明（仅审校卡）
    if (card.file.endsWith('role-card-continuity.md') && !mdPattern(CONTINUITY_CARD_BOUNDARY).test(text)) {
      missing.push(`${card.file} 缺与 ${CONTINUITY_CARD_BOUNDARY}（成片审片）的划界声明`)
    }

    // ③ 宿主 SKILL.md 正文引用（变更记录前的正文才算）
    let hostText = ''
    try {
      hostText = readFileSync(resolve(root, card.hostSkill), 'utf8')
    } catch {
      missing.push(`缺少宿主 SKILL.md：${card.hostSkill}`)
      continue
    }
    const body = hostText.split(/\r?\n##\s*变更记录/)[0] ?? hostText
    const refName = card.file.split('/').pop() ?? card.file
    if (!mdPattern(`references/${refName}`).test(body)) {
      missing.push(`${card.hostSkill} 正文缺 role card 引用 references/${refName}`)
    }
  }

  return missing
}

// ── 正常校验 ──
const errors = checkAll()

// ── 变异自检（env 子调用）：注入变异串 ⇒ 判据必须转红；无害串 ⇒ 必须保持判据原状 ──
// 通过 env 标记进入第二轮子进程，由外层脚本比较两轮退出码（见 main 尾部）。
if (process.env[SELFTEST_ENV] === '1') {
  const mutation = process.env[SELFTEST_TEXT_ENV]
  if (mutation === undefined) {
    console.error(`[mutation-selftest] 缺少 ${SELFTEST_TEXT_ENV}`)
    process.exit(2)
  }
  const cardFile = process.env.DRAMA_ROLE_CARDS_MUTATION_CARD ?? CARDS[0]!.file
  const card = CARDS.find((c) => c.file === cardFile) ?? CARDS[0]!
  const original = loadCardText(card, new Map())
  // 全量替换：卡内锚点串多处出现，只删首处会留下其余命中（假绿）
  const mutated = original.split(mutation).join('')
  const overrides = new Map([[card.file, mutated]])
  const selftestErrors = checkAll(overrides)
  if (selftestErrors.length) {
    console.error(`[mutation-selftest] 预期转红：\n${selftestErrors.join('\n')}`)
    process.exit(1)
  }
  console.error('[mutation-selftest] 变异后门禁未转红（判据假绿）')
  process.exit(0)
}

if (errors.length) {
  console.error(`drama role card contract FAIL（${errors.length}）：`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log('drama role card contract OK')

// ── 驱动模式：正常校验绿后，跑变异自检 + 无害变异健全性断言 ──
if (process.env.DRAMA_ROLE_CARDS_SELFTEST_DRIVER === '1') {
  const mutations: Array<[string, string, string]> = [
    // [卡文件, 变异串, 判据面说明]
    [CARDS[0]!.file, 'check_continuity', 'AC-2 审校卡锚点失引'],
    [CARDS[0]!.file, 'drama-qc-review', 'AC-4 划界声明删除'],
    [CARDS[1]!.file, 'validateStoryboardTable', 'AC-2 分镜卡锚点失引'],
    [CARDS[2]!.file, 'profile_id', 'AC-2 配音卡锚点失引'],
  ]
  for (const [cardFile, mutation, label] of mutations) {
    const spawn = spawnSync(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        DRAMA_ROLE_CARDS_SELFTEST_DRIVER: '',
        [SELFTEST_ENV]: '1',
        [SELFTEST_TEXT_ENV]: mutation,
        DRAMA_ROLE_CARDS_MUTATION_CARD: cardFile,
      },
      encoding: 'utf8',
    })
    if (spawn.status !== 1) {
      console.error(`变异自检失败（${label}）：子调用未 exit 1`)
      console.error(spawn.stderr || spawn.stdout || '(子调用无输出)')
      process.exit(1)
    }
  }
  // 无害变异健全性：删除一个判据面之外的串 ⇒ 子调用必须仍然通过（exit 0）
  const harmless = spawnSync(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      DRAMA_ROLE_CARDS_SELFTEST_DRIVER: '',
      [SELFTEST_ENV]: '1',
      [SELFTEST_TEXT_ENV]: '本串不在任何判据面内（无害变异健全性探针）',
      DRAMA_ROLE_CARDS_MUTATION_CARD: CARDS[0]!.file,
    },
    encoding: 'utf8',
  })
  if (harmless.status !== 0) {
    console.error('无害变异健全性失败：判据对判据面外串误报（假红）')
    console.error(harmless.stderr || harmless.stdout || '(子调用无输出)')
    process.exit(1)
  }
  console.log('drama role card mutation self-check passed (4 mutations red, 1 harmless probe green, no disk writes)')
}
