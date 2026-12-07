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

if (missing.length) {
  console.error(missing.join('\n'))
  process.exit(1)
}
console.log('drama B docs contract OK')
