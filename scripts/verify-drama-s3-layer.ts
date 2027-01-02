#!/usr/bin/env npx tsx
/**
 * `drama-script-writing` 独立 S3 分集梗概层 + 逐集剧本流水线静态门禁
 * （spec 2026-12-27-seven-step-creation-chain-architecture-design.md §5.2；
 *  spec 2027-01-01-per-episode-script-pipeline-design.md §5.11 / D11；0.7.0 同改）
 *
 * 锁住五条不变量：
 *   ① 存在独立 S3 段落标题「分集梗概」，且分层表把 S2 全剧大纲与 S3 分集梗概分开
 *      （并登记每集流水账本 `本集流水 · EPnn · <剧名>`）；
 *   ② 存在「一集一节点」与节点名 `EPnn 梗概`（一集一节点，一句话反转钩子 + 情绪目标 / 时长目标）；
 *   ③ 逐集协议：`EPk 承接只读上一集流水`、账本五小节、账本标题硬禁令、C2 软检查点、
 *      「逐集原样重写」与「全 N 集清单摘要」冻结口径、剧本冻结前不得写定稿；
 *      **旧整段交接句**（S4 剧本消费 S3 节点 id 全集 / 先回读全部 EPnn 梗概 / 全部梗概落盘后自动接力 S4）
 *      必须已删除（防回流）；
 *   ④ description 与反例划界原文保持不变（广告 / 带货 / UGC 口播 / 企业宣传不走本 skill，硬分流）；
 *   ⑤ 0.8.0（P0-skill）：references 九文件存在 + SKILL.md 引用；写手协议与「只观测不硬拦」关键句；
 *      付费卡点话术（卡点付费 / 一卡 / 二卡 / 付费点过密）必须已从**正文**删除（防回流）；
 *   ⑥ 变异自检：把关键句改坏一处，本脚本必须 exit 1（Minor 16：经环境变量注入变异文本，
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
  expect('version 必须为 "0.10.0"', /^version:\s*"0\.10\.0"\s*$/m)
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
  const ledgerRow = rows.find((l) => l.includes('本集流水 · EPnn · <剧名>'))
  if (!outlineRow) missing.push('分层表缺 `全剧大纲 · <剧名>` 节点命名')
  if (!synopsisRow) missing.push('分层表缺 `EPnn 梗概 · <剧名>` 节点命名')
  if (!scriptRow) missing.push('分层表缺 `EPnn 剧本 · <剧名>` 节点命名')
  if (!ledgerRow) missing.push('分层表缺 `本集流水 · EPnn · <剧名>` 账本节点命名')
  if (outlineRow && mdPattern('人物关系 + 反转轮换表 + 留存钩子位置').test(outlineRow) === false) {
    missing.push('分层表「全剧大纲」行未与分集梗概拆分（应只含人物关系 + 反转轮换表 + 留存钩子位置）')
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
  expect('缺少逐集建 `EPnn 梗概` text 节点', mdPattern('逐集建 EPnn 梗概 text 节点'))

  // ③ 逐集协议（0.7.0）：每集梗概→同集剧本草稿→本集流水账本→下一集；C2；冻结口径 v2
  expect('缺少逐集建 `EPnn 剧本` 节点', mdPattern('逐集建 EPnn 剧本 节点'))
  expect('缺少「剧本冻结前不得写定稿」', mdPattern('剧本冻结前不得写定稿'))
  expect('缺少「EPk 承接只读上一集流水」逐集承接句', mdPattern('EPk 承接只读上一集流水'))
  expect('缺少账本节点名 `本集流水 · EPnn · <剧名>`', mdPattern('本集流水 · EPnn · <剧名>'))
  expect('缺少账本小节「分场清单」', mdPattern('分场清单'))
  expect('缺少账本小节「待兑现承诺」', mdPattern('待兑现承诺'))
  expect('缺少账本标题硬禁令「标题不得以 EPnn 开头」', mdPattern('标题不得以 EPnn 开头'))
  expect('缺少「C2 软检查点」', mdPattern('C2 软检查点'))
  expect('C2 未声明「不是冻结门」', mdPattern('不是冻结门'))
  expect('缺少「逐集原样重写」定稿写入协议', mdPattern('逐集原样重写'))
  expect('缺少「全 N 集清单摘要」冻结口径', mdPattern('全 N 集清单摘要'))
  expect('缺少冻结后摘要不符判 `script_modified_after_freeze`', mdPattern('script_modified_after_freeze'))

  // ④ 0.8.0（P0-skill）：写手协议 + rubric 只观测声明 + references 引用
  expect('缺少写手协议「写 EPk 前只读三样」', mdPattern('写 EPk 前只读三样'))
  expect('缺少写手协议自评引用 rubric-script-doctor', mdPattern('references/rubric-script-doctor.md'))
  // ⑥ 0.9.0（P2-c）：写手子 run 派发关键句 + 确定性自检工具名
  expect('缺少写手子 run 派发关键句（spawn_subagent profile writer）', mdPattern('spawn_subagent'))
  expect('缺少确定性自检工具引用 check_continuity', mdPattern('check_continuity'))
  expect('缺少写作单上下文最小集声明', mdPattern('写作单必须内联上下文最小集'))
  expect('缺少「只观测不硬拦」声明（LLM 评分不作硬门）', mdPattern('只观测不硬拦'))
  for (const ref of [
    'method-short-drama.md',
    'method-long-form.md',
    'template-s2-outline.md',
    'template-s3-episode.md',
    'rubric-editor.md',
    'rubric-continuity.md',
    'rubric-compliance.md',
    'rubric-produce.md',
  ]) {
    expect(`缺少 references 引用 ${ref}`, mdPattern(`references/${ref}`))
  }

  // ③' 防回流：0.6.0 的整段交接句 + 0.8.0 的付费卡点话术必须已从**正文**删除（变更记录里的历史记述不算）
  const body = text.split(/\r?\n##\s*变更记录/)[0] ?? text
  for (const legacy of [
    'S4 剧本消费 S3 节点 id 全集',
    '先回读全部 EPnn 梗概',
    '全部梗概节点非空正文落盘后自动接力 S4',
  ]) {
    if (mdPattern(legacy).test(body)) missing.push(`旧整段交接句仍在（0.7.0 必须删除）：「${legacy}」`)
  }
  // ⚠️ 「无付费墙」是 0.8.0 的正当商业模式声明，不在负向清单；「卡点付费 / 一卡 / 二卡 / 付费点过密」是付费墙话术
  for (const legacy of ['卡点付费', '一卡', '二卡', '付费点过密']) {
    if (mdPattern(legacy).test(body)) missing.push(`付费卡点话术仍在（0.8.0 必须删除）：「${legacy}」`)
  }
  return missing
}

/** 0.8.0：references 九文件存在 + 各含其关键标题（文件级检查，不参与文本变异）。 */
function checkReferences(): string[] {
  const missing: string[] = []
  const files: Array<[string, string]> = [
    ['method-short-drama.md', '完播节奏'],
    ['method-long-form.md', '反转设计'],
    ['template-s2-outline.md', '反转类型轮换表'],
    ['template-s3-episode.md', '本集流水'],
    ['rubric-editor.md', '责编'],
    ['rubric-script-doctor.md', '五项诊断'],
    ['rubric-continuity.md', '账本比对清单'],
    ['rubric-compliance.md', '红线'],
    ['rubric-produce.md', '可拍性'],
    ['role-card-writer.md', 'WRITER_TOOL_WHITELIST'],
    ['role-card-continuity.md', '连续性审校'],
  ]
  for (const [file, title] of files) {
    const path = resolve(root, 'skills/drama-script-writing/references', file)
    let content = ''
    try {
      content = readFileSync(path, 'utf8')
    } catch {
      missing.push(`缺少 references/${file}`)
      continue
    }
    if (!content.includes(title)) missing.push(`references/${file} 缺关键标题「${title}」`)
  }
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
const errors = [...checkContract(original), ...checkReferences()]
if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}

// 变异自检：内存变异多组关键句，确认每组都能被判据捕获
const mutationTargets = [
  ['EPk 承接只读上一集流水', 'EPk 承接可读上一集全文'],
  ['一集一节点', '一集多节点'],
  ['独立 S3 层 · 分集梗概', '独立 S3 层 · 废弃段落'],
  ['不走本 skill', '走本 skill'],
  ['剧本冻结前不得写定稿', '剧本冻结前可写定稿'],
  ['C2 软检查点', '跳过 C2 直接冻结'],
  ['逐集原样重写', '一次性写定稿'],
  ['本集流水 · EPnn · <剧名>', '流水账本'],
  ['全 N 集清单摘要', '单节点正文摘要'],
  ['写 EPk 前只读三样', '写 EPk 前读全量剧本'],
  ['只观测不硬拦', 'rubric 作机器硬门'],
  ['留存钩子位置', '卡点付费位置'],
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
const diskNeedle = 'EPk 承接只读上一集流水'
const diskBroken = 'EPk 承接可读上一集全文'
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
if (res.status !== 1 || !(res.stderr ?? '').includes('EPk 承接只读上一集流水')) {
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
