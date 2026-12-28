#!/usr/bin/env npx tsx
/**
 * `drama-script-writing` 独立 S3 分集梗概层静态门禁
 * （spec 2026-12-27-seven-step-creation-chain-architecture-design.md §5.2；
 *  task-5-brief.md Step 1–4）
 *
 * 锁住五条不变量：
 *   ① 存在独立 S3 段落标题「分集梗概」，且分层表把 S2 全剧大纲与 S3 分集梗概分开；
 *   ② 存在「一集一节点」与节点名 `EPnn 梗概`（一集一节点，一句话反转钩子 + 情绪目标 / 时长目标）；
 *   ③ 存在「S4 剧本消费 S3 节点 id 全集」交接句，剧本冻结前不得写定稿；
 *   ④ description 与反例划界原文保持不变（广告 / 带货 / UGC 口播 / 企业宣传不走本 skill，硬分流）；
 *   ⑤ 变异自检：把关键句改坏一处，本脚本必须 exit 1（Minor 16：经环境变量注入变异文本，
 *      绝不改写被跟踪的 SKILL.md，无信号中断残留风险）。
 *
 * 判据用 markdown 容错正则（允许 `**` / 反引号 / 空白夹断字面串），避免格式微调误报。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = fileURLToPath(import.meta.url)
const root = resolve(dirname(scriptPath), '..')
const skillPath = resolve(root, 'skills/drama-script-writing/SKILL.md')
const SELFTEST_ENV = 'DRAMA_S3_LAYER_MUTATION_SELFTEST'
const SELFTEST_TEXT_ENV = 'DRAMA_S3_LAYER_MUTATION_TEXT'

// 无磁盘写入 ⇒ 无残留；仍挂信号处理器保证中断时明确退出（spec §7.1.3）
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => process.exit(130))
}

// description 与反例划界原文冻结（0.5.0 起保持不变，硬分流不可退化）
const DESCRIPTION_CONTRACT =
  'description: 短剧/漫剧原创 IP 剧本创作。用户要「做个短剧 / 短片 / 剧情片段 / 写个故事」但没给剧本时**先看本 skill**——负责 logline、故事线、集数规划与台词。也适用于：写剧本、短剧脚本、分集大纲、故事梗概、分集梗概、台词、反转设计、钩子设计、把创意改编成短剧，或提到剧本、编剧、脚本、logline、故事线、集数规划。反例划界：广告 / 带货 / UGC 口播 / 企业宣传 / 产品功能 / 科普教程 / 门店文旅类视频的**文案脚本不是剧情剧本**，不走本 skill，按通用媒体生成的文案处理（见 media_tool_policy），不要为它们写分集大纲或反转钩子。反向召回：用户明确要把已有短剧 / 剧情剧本改造成广告脚本、UGC 口播稿或企业宣传文案时，也不走本 skill。产出文本剧本与大纲（画布文本节点）；分镜拆解走 drama-storyboard skill，视频提示词走 drama-motion-video skill。'

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** markdown 容错正则：逐字匹配字面串，但允许字间夹 `**`、反引号或空白 */
function mdPattern(literal: string): RegExp {
  return new RegExp([...literal].map(escapeRegExp).join('(?:\\s|\\*{1,2}|`)*'), 'm')
}

function checkContract(text: string): string[] {
  const missing: string[] = []
  const expect = (label: string, re: RegExp) => {
    if (!re.test(text)) missing.push(label)
  }

  // 版本与 description 硬分流原文
  expect('version 必须为 "0.6.0"', /^version:\s*"0\.6\.0"\s*$/m)
  const descLine = text.split(/\r?\n/).find((l) => l.startsWith('description: '))
  if (!descLine) {
    missing.push('找不到 description 行')
  } else {
    if (descLine !== DESCRIPTION_CONTRACT) missing.push('description 原文被修改（反例划界/硬分流必须保持不变）')
    expect('反例划界「广告 / 带货 / UGC 口播 / 企业宣传」', mdPattern('广告 / 带货 / UGC 口播 / 企业宣传'))
    expect('反例「不走本 skill」', mdPattern('不走本 skill'))
  }

  // ① 独立 S3 段落标题「分集梗概」+ 分层表拆开 S2 / S3
  expect('缺少独立 S3 段落标题「分集梗概」', /^#{2,4}\s*[^\n]*S3[^\n]*分集梗概[^\n]*$/m)
  const rows = text.split(/\r?\n/).filter((l) => l.trim().startsWith('|'))
  const outlineRow = rows.find((l) => l.includes('全剧大纲 · <剧名>'))
  const synopsisRow = rows.find((l) => l.includes('EPnn 梗概 · <剧名>'))
  const scriptRow = rows.find((l) => l.includes('EPnn 剧本 · <剧名>'))
  if (!outlineRow) missing.push('分层表缺 `全剧大纲 · <剧名>` 节点命名')
  if (!synopsisRow) missing.push('分层表缺 `EPnn 梗概 · <剧名>` 节点命名')
  if (!scriptRow) missing.push('分层表缺 `EPnn 剧本 · <剧名>` 节点命名')
  if (outlineRow && mdPattern('人物关系 + 反转轮换表 + 卡点位置').test(outlineRow) === false) {
    missing.push('分层表「全剧大纲」行未与分集梗概拆分（应只含人物关系 + 反转轮换表 + 卡点位置）')
  }
  if (outlineRow && outlineRow.includes('分集梗概')) {
    missing.push('分层表「全剧大纲」行仍内嵌分集梗概')
  }

  // ② 一集一节点 + EPnn 梗概 + 单集梗概内容口径
  expect('缺少「一集一节点」', mdPattern('一集一节点'))
  expect('缺少节点名 `EPnn 梗概`', mdPattern('EPnn 梗概'))
  expect('缺少「一句话反转钩子」', mdPattern('一句话反转钩子'))
  expect('缺少「情绪目标 / 时长目标」', mdPattern('情绪目标 / 时长目标'))
  expect('步骤 3 未声明「不再在正文内嵌分集梗概全文」', mdPattern('不再在正文内嵌分集梗概全文'))
  expect('缺少步骤 3b 独立分集梗概层', mdPattern('3b. 分集梗概'))
  expect('步骤 3b 未声明逐集建 `EPnn 梗概` text 节点', mdPattern('逐集建 EPnn 梗概 text 节点'))

  // ③ S4 消费 S3 节点 id 全集交接句 + 冻结前不得写定稿
  expect('缺少「S4 剧本消费 S3 节点 id 全集」交接句', mdPattern('S4 剧本消费 S3 节点 id 全集'))
  expect('缺少「先回读全部 EPnn 梗概 节点 id 全集」', mdPattern('先回读全部 EPnn 梗概 节点 id 全集'))
  expect('缺少「剧本冻结前不得写定稿」', mdPattern('剧本冻结前不得写定稿'))
  expect('缺少逐集建 `EPnn 剧本` 节点', mdPattern('逐集建 EPnn 剧本 节点'))
  return missing
}

// 变异自检（env 子调用）：从环境变量读取变异文本，本脚本必须 exit 1，零磁盘改写
if (process.env[SELFTEST_ENV] === '1') {
  const mutatedText = process.env[SELFTEST_TEXT_ENV]
  if (mutatedText === undefined) {
    console.error(`[mutation-selftest] 缺少 ${SELFTEST_TEXT_ENV}`)
    process.exit(2)
  }
  const selftestErrors = checkContract(mutatedText)
  if (selftestErrors.length) {
    console.error(`[mutation-selftest] 预期转红：\n${selftestErrors.join('\n')}`)
    process.exit(1)
  }
  console.error('[mutation-selftest] 变异后门禁未转红（判据假绿）')
  process.exit(0)
}

const original = readFileSync(skillPath, 'utf8')
const errors = checkContract(original)
if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}

// 变异自检：内存变异多组关键句，确认每组都能被判据捕获
const mutationTargets = [
  ['S4 剧本消费 S3 节点 id 全集', 'S4 剧本消费 S2 大纲节点'],
  ['一集一节点', '一集多节点'],
  ['独立 S3 层 · 分集梗概', '独立 S3 层 · 废弃段落'],
  ['不走本 skill', '走本 skill'],
  ['剧本冻结前不得写定稿', '剧本冻结前可写定稿'],
] as const
for (const [needle, broken] of mutationTargets) {
  if (!original.includes(needle)) {
    console.error(`变异自检失败：找不到关键句「${needle}」`)
    process.exit(1)
  }
  const mutated = original.replaceAll(needle, broken)
  if (mutated === original || checkContract(mutated).length === 0) {
    console.error(`变异自检失败：把「${needle}」改成「${broken}」后门禁仍绿（判据假绿）`)
    process.exit(1)
  }
}

// 真·子进程变异自检：经环境变量注入变异文本 ⇒ 子调用 exit 1，绝不改写磁盘 SKILL.md
const diskNeedle = 'S4 剧本消费 S3 节点 id 全集'
const diskBroken = 'S4 剧本消费 S2 大纲节点'
if (!original.includes(diskNeedle)) {
  console.error('变异自检失败：子进程变异找不到关键句')
  process.exit(1)
}
const mutatedDiskText = original.replaceAll(diskNeedle, diskBroken)
const res = spawnSync('npx', ['tsx', scriptPath], {
  cwd: root,
  env: { ...process.env, [SELFTEST_ENV]: '1', [SELFTEST_TEXT_ENV]: mutatedDiskText },
  encoding: 'utf8',
})
if (res.status !== 1 || !(res.stderr ?? '').includes('S4 剧本消费 S3 节点 id 全集')) {
  console.error(`变异自检失败：改坏关键句后子调用退出码为 ${res.status ?? 'null'}（期望 1 且含精确失败名）`)
  console.error(res.stdout ?? '')
  console.error(res.stderr ?? '')
  process.exit(1)
}

if (readFileSync(skillPath, 'utf8') !== original) {
  console.error('变异自检失败：SKILL.md 不应被改写')
  process.exit(1)
}
console.log('drama S3 episode synopsis layer contract OK (mutation self-check passed, no disk writes)')
