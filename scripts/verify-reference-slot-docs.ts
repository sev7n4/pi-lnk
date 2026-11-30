import { readFileSync } from 'node:fs'

const root = process.cwd()
const checks: Array<[string, string[]]> = [
  ['skills/drama-storyboard/SKILL.md', ['对象引用段', '角色A(I1)', '场景C(I3)', '道具E(I4)']],
  ['skills/drama-motion-video/SKILL.md', ['对象引用段', '(I1)', '@I1 是侧栏芯片', 'T1 不进视频模型']],
  ['skills/drama-qc-review/SKILL.md', ['invalid_ref_slots', 'missing_object_slot_section', 'invalid_mode_or_capability']],
  ['prompt-registry/rules/sidebar_vision.tail.md', ['@I1', '(I1)']],
  ['prompt-registry/rules/media_tool_policy.md', ['@I1', '(I1)']],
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
console.log('reference slot docs contract OK')
