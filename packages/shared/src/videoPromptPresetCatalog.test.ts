import { describe, expect, it } from 'vitest'
import {
  VIDEO_PROMPT_CAMERA_APERTURES,
  VIDEO_PROMPT_CAMERA_BODIES,
  VIDEO_PROMPT_CAMERA_FOCALS,
  VIDEO_PROMPT_CAMERA_LENSES,
  VIDEO_PROMPT_COLOR_PRESETS,
  VIDEO_PROMPT_COMPOSITION_PRESETS,
  VIDEO_PROMPT_RHYTHM_PRESETS,
  VIDEO_PROMPT_STYLE_PRESETS,
  formatPresetCatalogForSystem,
  resolvePresetSlotFromLabel,
} from './videoPromptPresetCatalog'

describe('video prompt preset catalog', () => {
  it('keeps spec counts', () => {
    expect(VIDEO_PROMPT_STYLE_PRESETS).toHaveLength(14)
    expect(VIDEO_PROMPT_COLOR_PRESETS).toHaveLength(16)
    expect(VIDEO_PROMPT_COMPOSITION_PRESETS).toHaveLength(12)
    expect(VIDEO_PROMPT_RHYTHM_PRESETS).toHaveLength(9)
    expect(VIDEO_PROMPT_CAMERA_BODIES).toHaveLength(10)
    expect(VIDEO_PROMPT_CAMERA_LENSES).toHaveLength(11)
    expect(VIDEO_PROMPT_CAMERA_FOCALS).toHaveLength(8)
    expect(VIDEO_PROMPT_CAMERA_APERTURES).toHaveLength(4)
  })

  it('keeps ids and labels unique', () => {
    const all = [
      ...VIDEO_PROMPT_STYLE_PRESETS,
      ...VIDEO_PROMPT_COLOR_PRESETS,
      ...VIDEO_PROMPT_COMPOSITION_PRESETS,
      ...VIDEO_PROMPT_RHYTHM_PRESETS,
    ]
    expect(new Set(all.map((preset) => preset.id)).size).toBe(all.length)
    expect(new Set(all.map((preset) => preset.label)).size).toBe(all.length)
  })

  it('gives every preset actionable fields', () => {
    const all = [
      ...VIDEO_PROMPT_STYLE_PRESETS,
      ...VIDEO_PROMPT_COLOR_PRESETS,
      ...VIDEO_PROMPT_COMPOSITION_PRESETS,
      ...VIDEO_PROMPT_RHYTHM_PRESETS,
    ]
    for (const preset of all) {
      expect(preset.promptScaffold.length).toBeGreaterThan(8)
      expect(preset.negativeScaffold.length).toBeGreaterThan(4)
      expect(preset.useWhen.length).toBeGreaterThan(4)
      expect(preset.example.length).toBeGreaterThan(4)
      expect(preset.marker).toBe(`[${preset.label}]`)
    }
  })

  it('resolves labels to canonical slots and rejects unknown labels', () => {
    const style = resolvePresetSlotFromLabel('style', '港风复古风')
    expect(style).toEqual({ id: 'style-05', resolved: '港风复古风' })
    expect(resolvePresetSlotFromLabel('color', '复古红绿色调')).toEqual({ id: 'color-11', resolved: '复古红绿色调' })
    expect(resolvePresetSlotFromLabel('style', '港风复古电影感')).toBeNull()
    expect(resolvePresetSlotFromLabel('style', '')).toBeNull()
  })

  it('formats a compact system summary covering all dimensions and camera whitelists', () => {
    const summary = formatPresetCatalogForSystem()
    expect(summary).toContain('风格(14)')
    expect(summary).toContain('配色(16)')
    expect(summary).toContain('构图(12)')
    expect(summary).toContain('节奏(9)')
    expect(summary).toContain('港风复古风')
    expect(summary).toContain('Sony Venice')
    expect(summary).toContain('f/1.4')
    expect(summary).not.toContain('promptScaffold')
  })
})
