import { describe, expect, it } from 'vitest'
import {
  assertPromptHasPresetMarkers,
  expectedPresetMarkers,
  resolveVideoPromptPreset,
  validateVideoPromptPreset,
  type VideoPromptPresetData,
} from './videoPromptPresetContract'
import {
  resolvePresetSlotFromLabel,
  VIDEO_PROMPT_STYLE_LABELS,
  VIDEO_PROMPT_COLOR_LABELS,
  VIDEO_PROMPT_COMPOSITION_LABELS,
  VIDEO_PROMPT_RHYTHM_LABELS,
  VIDEO_PROMPT_CAMERA_BODIES,
  VIDEO_PROMPT_CAMERA_LENSES,
  VIDEO_PROMPT_CAMERA_FOCALS,
  VIDEO_PROMPT_CAMERA_APERTURES,
} from './videoPromptPresetCatalog'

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

  it('accepts time segments on short shots (2026-12-31 <8s 禁令已删)', () => {
    const value = preset()
    value.timeSegments = [{ startSec: 0, endSec: 5, action: 'one action' }]
    expect(validateVideoPromptPreset({ preset: value, duration: 5 }).ok).toBe(true)
  })

  it('still rejects discontinuous time segments on short shots', () => {
    const value = preset()
    value.timeSegments = [
      { startSec: 0, endSec: 2, action: 'first' },
      { startSec: 3, endSec: 5, action: 'second' },
    ]
    expect(validateVideoPromptPreset({ preset: value, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_time_segments',
    })
  })

  it('accepts decimal-second segments (2.5s-4.5s)', () => {
    const value = preset()
    value.timeSegments = [
      { startSec: 0, endSec: 2.5, action: 'first' },
      { startSec: 2.5, endSec: 4.5, action: 'second' },
      { startSec: 4.5, endSec: 7, action: 'third' },
    ]
    expect(validateVideoPromptPreset({ preset: value, duration: 7 }).ok).toBe(true)
  })

  it('still requires segments for 8s continuous take', () => {
    expect(validateVideoPromptPreset({ preset: preset(), duration: 8 })).toMatchObject({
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

describe('preset errors carry allowed lists（根治 C3）', () => {
  it('invalid slot id message lists the dimension labels', () => {
    const value = preset()
    value.style = { id: 'hong_kong_retro', resolved: '港风复古风' }
    const verdict = validateVideoPromptPreset({ preset: value, duration: 5 })
    expect(verdict.ok).toBe(false)
    expect(verdict.message).toContain('风格')
    expect(verdict.message).toContain('港风复古风')
    expect(verdict.message).toContain('武侠江湖风')
  })

  it('auto without concrete label message lists the dimension labels', () => {
    const value = preset()
    value.color = { id: 'auto', resolved: '复古红绿色调x' }
    const verdict = validateVideoPromptPreset({ preset: value, duration: 5 })
    expect(verdict.message).toContain('auto')
    expect(verdict.message).toContain('复古红绿色调')
    expect(verdict.message).toContain('缤纷糖果色调')
  })

  it('resolved mismatch message lists the dimension labels', () => {
    const value = preset()
    value.composition = { id: 'composition-01', resolved: '中心对称构图' }
    const verdict = validateVideoPromptPreset({ preset: value, duration: 5 })
    expect(verdict.message).toContain('三分法构图')
  })

  it('invalid camera value message lists the camera whitelist', () => {
    const value = preset()
    value.camera.focal = '28mm'
    const verdict = validateVideoPromptPreset({ preset: value, duration: 5 })
    expect(verdict.message).toContain('35mm')
    expect(verdict.message).toContain('focal')
  })

  it('missing marker message contains the expected marker text', () => {
    const value = preset()
    const markers = expectedPresetMarkers(value)
    const prompt = markers.slice(1).join('\n')
    const verdict = assertPromptHasPresetMarkers({ prompt, preset: value })
    expect(verdict.ok).toBe(false)
    expect(verdict.message).toContain(markers[0])
  })
})

describe('golden 可达性（根治 P3/D7）：catalog 每个 label 必须走通 解析→校验→marker 全链路', () => {
  it('style 全 14 个 label 可达', () => {
    for (const label of VIDEO_PROMPT_STYLE_LABELS) {
      const value = preset()
      value.style = resolvePresetSlotFromLabel('style', label)!
      const markers = expectedPresetMarkers(value)
      const prompt = markers.join('\n')
      expect(validateVideoPromptPreset({ preset: value, duration: 5 }).ok).toBe(true)
      expect(assertPromptHasPresetMarkers({ prompt, preset: value }).ok).toBe(true)
    }
  })

  it('color 全 16 个 label 可达', () => {
    for (const label of VIDEO_PROMPT_COLOR_LABELS) {
      const value = preset()
      value.color = resolvePresetSlotFromLabel('color', label)!
      expect(validateVideoPromptPreset({ preset: value, duration: 5 }).ok).toBe(true)
      expect(assertPromptHasPresetMarkers({ prompt: expectedPresetMarkers(value).join('\n'), preset: value }).ok).toBe(true)
    }
  })

  it('composition 全 12 个 label 可达', () => {
    for (const label of VIDEO_PROMPT_COMPOSITION_LABELS) {
      const value = preset()
      value.composition = resolvePresetSlotFromLabel('composition', label)!
      expect(validateVideoPromptPreset({ preset: value, duration: 5 }).ok).toBe(true)
      expect(assertPromptHasPresetMarkers({ prompt: expectedPresetMarkers(value).join('\n'), preset: value }).ok).toBe(true)
    }
  })

  it('rhythm 全 9 个 label 可达（快切族不配 continuousTake）', () => {
    const conflict = ['蒙太奇快切', '交叉剪辑', '多景别交替', '正反交替']
    for (const label of VIDEO_PROMPT_RHYTHM_LABELS) {
      const value = preset()
      value.rhythm = resolvePresetSlotFromLabel('rhythm', label)!
      if (conflict.includes(label)) {
        value.continuousTake = false
        expect(validateVideoPromptPreset({ preset: value, duration: 5 }).ok).toBe(true)
      } else {
        value.continuousTake = true
        value.timeSegments = [
          { startSec: 0, endSec: 4, action: '前半动作' },
          { startSec: 4, endSec: 8, action: '后半动作' },
        ]
        expect(validateVideoPromptPreset({ preset: value, duration: 8 }).ok).toBe(true)
      }
      expect(assertPromptHasPresetMarkers({ prompt: expectedPresetMarkers(value).join('\n'), preset: value }).ok).toBe(true)
    }
  })

  it('camera 全白名单值可达（裸 auto 除外，按契约拒绝）', () => {
    const keys = { body: VIDEO_PROMPT_CAMERA_BODIES, lens: VIDEO_PROMPT_CAMERA_LENSES, focal: VIDEO_PROMPT_CAMERA_FOCALS, aperture: VIDEO_PROMPT_CAMERA_APERTURES } as const
    for (const [key, values] of Object.entries(keys)) {
      for (const value of values) {
        const p = preset()
        ;(p.camera as Record<string, string>)[key] = value
        const verdict = validateVideoPromptPreset({ preset: p, duration: 5 })
        expect(verdict.ok).toBe(value !== 'auto')
      }
    }
  })
})
