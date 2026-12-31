/**
 * Seed-Audio 1.5（火山方舟 · BYOK）共享常量：视频翻配目标语种、输出规格枚举。
 *
 * **依据**：官方《Seed-Audio-1.5 教程 · 多语种支持》（火山方舟文档，2026-12-31 联网核对）：
 * - 生成场景（文生音频 / 多模态参考生音频）21 语种；
 * - 视频翻配场景：支持将**中 `zh` 或英 `en` 源视频**翻配至以下 **30 个目标语种**（下表逐字照录）。
 *
 * ⚠️ 本表是前端下拉与校验的唯一真源（`packages/shared` 出口），不得在 web 侧另抄一份；
 * 上游 `dubbing_config.target_language` 传的就是这里的 `code`（裸短码，不是 BCP-47 全码；
 * 与 AI MediaKit「视频翻译」的 `zh-CN/en-US` 是**另一套**标签，勿混用）。
 */
export interface SeedAudioDubbingLanguage {
  /** 传给 `dubbing_config.target_language` 的语种码。 */
  code: string
  /** 中文显示名。 */
  label: string
}

export const SEED_AUDIO_DUBBING_LANGUAGES: readonly SeedAudioDubbingLanguage[] = [
  { code: 'zh', label: '中文' },
  { code: 'en', label: '英语' },
  { code: 'ja', label: '日语' },
  { code: 'ko', label: '韩语' },
  { code: 'de', label: '德语' },
  { code: 'fr', label: '法语' },
  { code: 'pt-BR', label: '葡萄牙语（巴西）' },
  { code: 'th', label: '泰语' },
  { code: 'id', label: '印尼语' },
  { code: 'vi', label: '越南语' },
  { code: 'ms', label: '马来语' },
  { code: 'fil', label: '菲律宾语' },
  { code: 'it', label: '意大利语' },
  { code: 'ru', label: '俄语' },
  { code: 'nl', label: '荷兰语' },
  { code: 'pl', label: '波兰语' },
  { code: 'tr', label: '土耳其语' },
  { code: 'sv', label: '瑞典语' },
  { code: 'es-ES', label: '西班牙语（西班牙）' },
  { code: 'es-MX', label: '西班牙语（墨西哥）' },
  { code: 'ar', label: '阿拉伯语' },
  { code: 'pt-PT', label: '葡萄牙语（葡萄牙）' },
  { code: 'fi', label: '芬兰语' },
  { code: 'da', label: '丹麦语' },
  { code: 'no', label: '挪威语' },
  { code: 'cs', label: '捷克语' },
  { code: 'hu', label: '匈牙利语' },
  { code: 'el', label: '希腊语' },
  { code: 'ro', label: '罗马尼亚语' },
  { code: 'hi', label: '印地语' },
]

export const SEED_AUDIO_DUBBING_LANGUAGE_CODES: readonly string[] = SEED_AUDIO_DUBBING_LANGUAGES.map(
  (l) => l.code,
)

export function isSeedAudioDubbingLanguage(code: string): boolean {
  return SEED_AUDIO_DUBBING_LANGUAGE_CODES.includes(code)
}

/** 语种码 → 中文显示名；未知码原样返回（供标题/摘要降级显示，不抛错）。 */
export function seedAudioDubbingLanguageLabel(code: string): string {
  return SEED_AUDIO_DUBBING_LANGUAGES.find((l) => l.code === code)?.label ?? code
}

/** 输出格式枚举（官方：wav / mp3 / pcm / ogg_opus）。 */
export const SEED_AUDIO_OUTPUT_FORMATS = ['mp3', 'wav', 'pcm', 'ogg_opus'] as const
export type SeedAudioOutputFormatOption = (typeof SEED_AUDIO_OUTPUT_FORMATS)[number]

/** 采样率枚举（官方：wav/mp3/pcm 8000/16000/24000/32000/44100/48000，ogg_opus 仅 48000）。 */
export const SEED_AUDIO_SAMPLE_RATES = [8000, 16000, 24000, 32000, 44100, 48000] as const

/** `ogg_opus` 仅支持 48000；其它格式按枚举任意选。 */
export function isSeedAudioSampleRateAllowed(format: string, rate: number): boolean {
  if (format === 'ogg_opus') return rate === 48000
  return (SEED_AUDIO_SAMPLE_RATES as readonly number[]).includes(rate)
}
