import { readFileSync } from 'node:fs'

const root = process.cwd()
const checks: Array<[string, string[]]> = [
  ['skills/drama-motion-video/SKILL.md', ['set_video_prompt_preset', '模板段', '[风格=', '[相机=', 'continuousTake']],
  ['skills/drama-storyboard/SKILL.md', ['风格槽位', '配色槽位', '构图槽位', '节奏槽位']],
  ['skills/drama-qc-review/SKILL.md', [
    'invalid_prompt_preset',
    'missing_prompt_preset_marker',
    'invalid_time_segments',
    'incompatible_preset_combination',
  ]],
  ['packages/shared/src/videoPromptPresetContract.ts', ['VideoPromptPresetReason', 'validateVideoPromptPreset']],
  ['services/pi-runtime/src/tools/video-prompt-contract.ts', ['VIDEO_PRESET_QUALITY_REMINDER']],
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
console.log('video prompt preset docs contract OK')
