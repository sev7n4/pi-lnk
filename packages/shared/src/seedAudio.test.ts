import { describe, expect, it } from 'vitest'
import {
  SEED_AUDIO_DUBBING_LANGUAGES,
  SEED_AUDIO_DUBBING_LANGUAGE_CODES,
  SEED_AUDIO_OUTPUT_FORMATS,
  isSeedAudioDubbingLanguage,
  isSeedAudioSampleRateAllowed,
} from './seedAudio'

describe('Seed-Audio 1.5 共享常量（官方《多语种支持》核对）', () => {
  it('视频翻配目标语种恰为 30 项且 code 无重复', () => {
    expect(SEED_AUDIO_DUBBING_LANGUAGES).toHaveLength(30)
    expect(new Set(SEED_AUDIO_DUBBING_LANGUAGE_CODES).size).toBe(30)
    for (const item of SEED_AUDIO_DUBBING_LANGUAGES) {
      expect(item.code.trim()).toBe(item.code)
      expect(item.label.trim().length).toBeGreaterThan(0)
    }
  })

  it('含官方易漏的地区变体与短码（es-ES/es-MX/pt-BR/pt-PT/fil/hi/no）', () => {
    for (const code of ['zh', 'en', 'ja', 'fr', 'es-ES', 'es-MX', 'pt-BR', 'pt-PT', 'fil', 'hi', 'no']) {
      expect(isSeedAudioDubbingLanguage(code), code).toBe(true)
    }
    // BCP-47 全码（AI MediaKit 那套）不是本模型标签，不得放行
    expect(isSeedAudioDubbingLanguage('zh-CN')).toBe(false)
    expect(isSeedAudioDubbingLanguage('xx')).toBe(false)
  })

  it('输出格式 4 项；ogg_opus 仅允许 48000', () => {
    expect([...SEED_AUDIO_OUTPUT_FORMATS]).toEqual(['mp3', 'wav', 'pcm', 'ogg_opus'])
    expect(isSeedAudioSampleRateAllowed('mp3', 44100)).toBe(true)
    expect(isSeedAudioSampleRateAllowed('ogg_opus', 48000)).toBe(true)
    expect(isSeedAudioSampleRateAllowed('ogg_opus', 44100)).toBe(false)
    expect(isSeedAudioSampleRateAllowed('mp3', 12345)).toBe(false)
  })
})
