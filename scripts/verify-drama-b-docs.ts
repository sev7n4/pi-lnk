import { readFileSync } from 'node:fs'

/**
 * B 项 skill 文案纪律契约（B-1 多 beat 长镜头 + B-2 多角色换声，2026-12-07）。
 *
 * 守住两组不变量（规格）：
 *   B-1 docs/superpowers/specs/2026-12-07-multi-beat-long-shot-design.md §4 阶段一：
 *     - 长镜头分段变体 = motion 提示词变体（非新工具、不点名延迟工具），测试档一镜一信息点，
 *       受 duration.max 约束，seedance 分段语义待真实出片 QC 不臆断；
 *     - storyboard 静帧阶段回指「不写分段」。
 *   B-2 docs/superpowers/specs/2026-12-07-multi-role-voice-design.md §5：
 *     - 角色→voice/profile_id 绑定登记进角色 bible，定妆图与音色解耦，
 *       视频 generateAudio=false 二选一，否决「视频造音色库」能力错配。
 *
 * 模式复用 verify-drama-shot-duration-docs.ts / verify-video-prompt-preset-docs.ts（轻量 readFileSync + includes）。
 * A1 红线：脚本本身只查 skill 正文含「tool_search 搜法、不点名延迟工具」的措辞，不引入延迟工具名字面量到 skill。
 *
 * 2026-12-07 战略决策 A 项追加（spec 2026-12-07-longshot-default-and-ref-duty-design.md）：
 *   A-1 两阶段默认：测试档短镜 / 交付档长镜头多 beat、语义边界拆段；
 *   A-2 参考职责：一图一职责+保留/忽略、anchor phrase 逐 beat 逐字复制、身份交给参考图文字只写变化。
 *
 * 2026-12-08 B 收口刀追加（spec 2026-12-08-bible-knife-anchor-and-refslot-design.md §2）：
 *   刀 1 anchor phrase 从软判据收紧为**整串逐字复制**（整串连续子串匹配）+ Gate 0 可执行步骤
 *        + drama-qc-review 的 anchor 覆盖可执行审计（逐 beat 检索、缺则指名 REVISE）；
 *   刀 2 诚实性硬纪律：宣称「提议卡已生成」前必须先读节点 `status`（`pending_confirm` 才可宣称），
 *        以及新 reason `ref_upstream_not_ready`（已连线但上游未出图 ≠ 没连线）。
 *
 * 变异自检（删句必须转红，见交付记录）：
 *   - motion-video：删「整串连续子串匹配」或「宣称「提议卡已生成」前必须先读节点 `status`」→ 本脚本退出码 1；
 *   - qc-review：删「anchor 覆盖可执行审计」或「不虚构确认卡」→ 本脚本退出码 1。
 */
const root = process.cwd()
const checks: Array<[string, string[]]> = [
  [
    'skills/drama-motion-video/SKILL.md',
    [
      '长镜头分段变体',
      '测试档默认「一镜一信息点」短镜',
      'duration.max',
      '分段是 motion 提示词的**变体写法**',
      '不点名延迟工具',
      '待真实出片验证，不臆断',
      'generateAudio=false',
      // A-1 两阶段默认
      '交付档＝长镜头多 beat 默认',
      '测试档＝短镜',
      '交付档默认本变体',
      '语义边界拆段',
      // A-2 参考职责声明
      '一图一职责 + 保留/忽略',
      'anchor phrase 逐 beat 逐字复制',
      '身份交给参考图',
      '文字只描述变化',
      // B-0 基准卡接线
      'anchor phrase 从基准卡取',
      '不现场重新编',
      '卡里没有就回上游补齐并回填',
      // 刀 1：anchor 整串逐字复制（可判定口径）
      'anchor phrase 整串逐字复制（可判定口径）',
      '整串连续子串匹配',
      '截断成前缀、换同义词、调换语序、改标点',
      'Gate 0 可执行步骤',
      '第 N 拍缺哪条 anchor',
      // 刀 2：诚实性硬纪律 + 新 reason
      '宣称「提议卡已生成」前必须先读节点 `status`',
      'pendingConfirmExists=false',
      'ref_upstream_not_ready',
    ],
  ],
  [
    'skills/drama-qc-review/SKILL.md',
    [
      // 刀 1：anchor 覆盖可执行审计
      'anchor 覆盖可执行审计',
      '整串连续子串检索',
      '第 N 拍 · 缺哪条整串',
      // 刀 2：诚实性 + 新 reason
      '不虚构确认卡',
      'ref_upstream_not_ready',
      '不要重新连线、不要改 refKey',
    ],
  ],
  [
    'skills/drama-storyboard/SKILL.md',
    [
      '长镜头分段变体',
      '静帧阶段仍不写分段',
      // B-0 基准卡接线
      '角色/场景基准卡（B-0）',
      '一剧一卡、一角色一卡、跨镜复用',
      '音色 `profile_id`',
      '来自角色/场景基准卡且逐字一致',
      // B-1 角色卡为身份锚点唯一 SSOT（防双写）
      '角色卡版本是身份锚点唯一 SSOT',
    ],
  ],
  [
    'skills/drama-audio-design/SKILL.md',
    [
      '角色→音色绑定登记进角色 bible',
      '定妆图只管身份外观、音色只管声音',
      '能力错配',
      '角色 bible 的「角色→音色」表与 `kind="design"` 的 `roles` 一致',
      '视频 `generateAudio=false` 与本 skill 的 TTS 二选一',
      '定妆图仅作视频参考图，未被冒充为音色来源',
    ],
  ],
]

const missing: string[] = []
for (const [file, needles] of checks) {
  const text = readFileSync(`${root}/${file}`, 'utf8')
  for (const needle of needles) {
    if (!text.includes(needle)) missing.push(`${file}: ${needle}`)
  }
}

// ── 刀 3-lite：drama 技能 description 的**用户入口词**门禁 ──────────────────
// 根因（2026-12-08 生产真实账号 UI CDP 取证，spec 2026-12-08-bible-knife §1.3 根因 A）：
// skills index 每轮都进 systemPrompt（上游 formatSkillsForSystemPrompt，无截断），
// 但真实用户气泡「帮我做一个12秒的短剧镜头」**匹配不上任何一条 drama description**
// ——旧文案全部以「分镜 / 剧本 / 动图」等专业动作为入口，而真实用户说的是「短剧 / 短片 / 剧情片段」。
// ⇒ load_skill 0/6 被调用 ⇒ A-1「交付档默认长镜头」在默认路径无生效载体。
// 修法（纯文案，零平台代码）：把**用户入口词**写进 description 头部（模型先扫开头）。
// ⭐ 本门禁锁住这条：删掉任一入口词 ⇒ 转红（变异自检已做，见交付记录）。
const descChecks: Array<[string, string[]]> = [
  ['skills/drama-motion-video/SKILL.md', ['短剧镜头', '短片镜头', '剧情片段', '先看本 skill']],
  ['skills/drama-storyboard/SKILL.md', ['短剧', '短片', '剧情片段', '先看本 skill']],
  ['skills/drama-script-writing/SKILL.md', ['做个短剧', '短片', '剧情片段', '先看本 skill']],
]
for (const [file, tokens] of descChecks) {
  const text = readFileSync(`${root}/${file}`, 'utf8')
  const descLine = text.split('\n').find((l) => l.startsWith('description: '))
  if (!descLine) {
    missing.push(`${file}: 找不到 description 行`)
    continue
  }
  if (descLine.length > 1024) {
    missing.push(`${file}: description 超过 1024 字符（loader 校验会跳过该 skill）：${descLine.length}`)
  }
  for (const token of tokens) {
    if (!descLine.includes(token)) missing.push(`${file}: description 缺用户入口词「${token}」`)
  }
}

if (missing.length) {
  console.error(missing.join('\n'))
  process.exit(1)
}
console.log('drama B docs contract OK')
