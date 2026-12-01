import { describe, expect, it } from 'vitest'
import {
  assertPromptHasPresetMarkers,
  expectedPresetMarkers,
  resolveVideoPromptPreset,
  validateVideoPromptPreset,
  type VideoPromptPresetData,
} from './videoPromptPresetContract'

function preset(): VideoPromptPresetData {
  return {
    style: { id: 'style-05', resolved: '港风复古风' },
    color: { id: 'color-11', resolved: '复古红绿色调' },
    composition: { id: 'composition-01', resolved: '三分法构图' },
    rhythm: { id: 'rhythm-01', resolved: '一镜到底' },
    camera: { body: 'Sony Venice', lens: 'Cooke S4', focal: '35mm', aperture: 'f/4' },
    continuousTake: true,
  }
}

describe('validateVideoPromptPreset', () => {
  it('accepts a complete preset', () => {
    expect(validateVideoPromptPreset({ preset: preset(), duration: 5 }).ok).toBe(true)
  })

  it('rejects missing preset', () => {
    expect(validateVideoPromptPreset({ duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects auto without resolved label', () => {
    const value = preset()
    value.style = { id: 'auto', resolved: '' }
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects auto resolved label outside catalog', () => {
    const value = preset()
    value.color = { id: 'auto', resolved: '冷蓝高对比' }
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects bare camera auto', () => {
    const value = preset()
    value.camera.body = 'auto'
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects auto camera value outside catalog', () => {
    const value = preset()
    value.camera.aperture = 'auto→f/2.8'
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('requires continuous time segments for 8s continuous take', () => {
    expect(validateVideoPromptPreset({ preset: preset(), duration: 8 })).toMatchObject({
      ok: false,
      reason: 'invalid_time_segments',
    })
  })

  it('accepts continuous time segments for 8s continuous take', () => {
    const value = preset()
    value.timeSegments = [{ startSec: 0, endSec: 8, action: 'one continuous arc' }]
    expect(validateVideoPromptPreset({ preset: value, duration: 8 }).ok).toBe(true)
  })

  it('rejects broken time segments', () => {
    const value = preset()
    value.timeSegments = [
      { startSec: 0, endSec: 3, action: 'first' },
      { startSec: 4, endSec: 8, action: 'second' },
    ]
    expect(validateVideoPromptPreset({ preset: value, duration: 8 })).toMatchObject({
      ok: false,
      reason: 'invalid_time_segments',
    })
  })

  it('rejects time segments on short shots', () => {
    const value = preset()
    value.timeSegments = [{ startSec: 0, endSec: 5, action: 'one action' }]
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_time_segments',
    })
  })

  it('rejects conflict rhythm with continuous take', () => {
    const value = preset()
    value.rhythm = { id: 'rhythm-04', resolved: '蒙太奇快切' }
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'incompatible_preset_combination',
    })
  })
})

describe('expectedPresetMarkers and assertPromptHasPresetMarkers', () => {
  it('builds expected markers including auto resolution', () => {
    const value = preset()
    value.style = { id: 'auto', resolved: '都市精英风' }
    expect(expectedPresetMarkers(value)).toContain('[风格=auto→都市精英风]')
  })

  it('accepts a prompt with all markers', () => {
    const value = preset()
    const prompt = expectedPresetMarkers(value).join('\n')
    expect(assertPromptHasPresetMarkers({ prompt, preset: value }).ok).toBe(true)
  })

  it('rejects missing marker', () => {
    const value = preset()
    const prompt = expectedPresetMarkers(value).slice(0, -1).join('\n')
    expect(assertPromptHasPresetMarkers({ prompt, preset: value })).toMatchObject({
      ok: false,
      reason: 'missing_prompt_preset_marker',
    })
  })

  it('rejects marker inconsistent with preset', () => {
    const value = preset()
    const prompt = expectedPresetMarkers(value).join('\n').replace('[风格=港风复古风]', '[风格=武侠江湖风]')
    expect(assertPromptHasPresetMarkers({ prompt, preset: value })).toMatchObject({
      ok: false,
      reason: 'missing_prompt_preset_marker',
    })
  })
})

describe('resolveVideoPromptPreset', () => {
  it('returns blocks and markers', () => {
    const resolved = resolveVideoPromptPreset(preset())
    expect(resolved.blocks).toHaveLength(5)
    expect(resolved.markers).toHaveLength(5)
    expect(resolved.blocks[0]).toContain('港风复古风')
  })
})
