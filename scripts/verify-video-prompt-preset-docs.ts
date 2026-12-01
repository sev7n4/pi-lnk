import { readFileSync } from 'node:fs'

const root = process.cwd()
const checks: Array<[string, string[]]> = [
  [
    'skills/drama-motion-video/SKILL.md',
    ['set_video_prompt_preset', 'list_video_prompt_presets', '模板段', '[风格=', '[相机=', 'continuousTake', 'blocks 与 markers'],
  ],
  ['skills/drama-storyboard/SKILL.md', ['风格槽位', '配色槽位', '构图槽位', '节奏槽位', 'list_video_prompt_presets']],
  ['skills/drama-qc-review/SKILL.md', [
    'invalid_prompt_preset',
    'missing_prompt_preset_marker',
    'invalid_time_segments',
    'incompatible_preset_combination',
    'list_video_prompt_presets',
  ]],
  ['packages/shared/src/videoPromptPresetContract.ts', ['VideoPromptPresetReason', 'validateVideoPromptPreset', '合法 label']],
  ['packages/shared/src/videoPromptPresetCatalog.ts', ['resolvePresetSlotFromLabel', 'formatPresetCatalogForSystem']],
  ['apps/server/src/agent/agent-canvas-tools.service.ts', ['videoPromptPresetCatalog', 'normalizeVideoPromptPresetInput', 'blocks: resolved.blocks']],
  ['services/pi-runtime/src/tools/canvas-read.ts', ['list_video_prompt_presets', 'video-prompt-preset-catalog', 'do not invent']],
  ['services/pi-runtime/src/tools/canvas-write.ts', ['list_video_prompt_presets', '对象引用段', 'EXACTLY as listed']],
  ['services/pi-runtime/src/tools/tiering.ts', ['list_video_prompt_presets']],
  ['services/pi-runtime/src/tools/video-prompt-contract.ts', ['VIDEO_PRESET_QUALITY_REMINDER', 'list_video_prompt_presets', '第一行']],
  // 根治 D5：工作流模板禁令与视频 prompt 模板能力必须概念分明
  ['prompt-registry/rules/sidebar_vision.tail.md', ['工作流', 'list_video_prompt_presets']],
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
