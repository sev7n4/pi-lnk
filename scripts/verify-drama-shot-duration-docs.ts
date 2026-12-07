import { readFileSync } from 'node:fs'

/**
 * 短剧分镜时长纪律契约（A 项，2026-12-07）。
 *
 * 守住两条不变量（对应规格 docs/superpowers/specs/2026-12-07-drama-shot-duration-capability-design.md §5）：
 *   1. skill 文案：镜头表时长取模型能力上限、便宜测不等于交付、批量出 take 按镜头表时长重出；
 *   2. 能力接线：list_model_options 的 video 条目仍从 @lnkpi/shared capability 取 duration。
 *
 * 模式复用 verify-reference-slot-docs.ts / verify-video-prompt-preset-docs.ts（轻量 readFileSync + includes）。
 */
const root = process.cwd()
const checks: Array<[string, string[]]> = [
  [
    'skills/drama-storyboard/SKILL.md',
    [
      'tool_search',
      'duration.max',
      '超出即拆镜或换模型',
      '勿直呼其名',
    ],
  ],
  [
    'skills/drama-motion-video/SKILL.md',
    [
      '区分「测试档」与「交付档」',
      '必须按镜头表时长重出',
      'duration.max',
      '把便宜测试档当交付即 FAIL',
      'tool_search',
      '勿直呼其名',
    ],
  ],
  [
    'apps/server/src/agent/agent-canvas-tools.service.ts',
    ['resolveVideoModelCapabilities', 'duration: {', 'caps.maxDuration'],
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
console.log('drama shot duration docs contract OK')
