import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_FONT_SIZE_LEVEL,
  FONT_SIZE_LEVELS,
  MAX_FONT_SCALE,
  MIN_FONT_SCALE,
  applyFontScale,
  clampFontLevel,
  clampFontScale,
  levelLabelForScale,
  levelScale,
  nearestLevelIndex,
  readSystemFontScale,
  resolveFontScale,
} from './fontScale'

afterEach(() => {
  vi.restoreAllMocks()
  document.documentElement.style.removeProperty('--lnk-font-scale')
})

describe('全局字号档位表', () => {
  it('五档、单调递增、默认「标准」= 1', () => {
    expect(FONT_SIZE_LEVELS).toHaveLength(5)
    expect(FONT_SIZE_LEVELS.map((l) => l.scale)).toEqual([0.9, 1, 1.1, 1.2, 1.3])
    expect(FONT_SIZE_LEVELS[DEFAULT_FONT_SIZE_LEVEL]!.label).toBe('标准')
    expect(levelScale(DEFAULT_FONT_SIZE_LEVEL)).toBe(1)
    for (let i = 1; i < FONT_SIZE_LEVELS.length; i++) {
      expect(FONT_SIZE_LEVELS[i]!.scale).toBeGreaterThan(FONT_SIZE_LEVELS[i - 1]!.scale)
    }
  })

  it('脏档位回落默认档（非整数 / 越界 / 字符串 / NaN）', () => {
    expect(clampFontLevel(undefined)).toBe(DEFAULT_FONT_SIZE_LEVEL)
    expect(clampFontLevel('2')).toBe(DEFAULT_FONT_SIZE_LEVEL)
    expect(clampFontLevel(2.5)).toBe(DEFAULT_FONT_SIZE_LEVEL)
    expect(clampFontLevel(-1)).toBe(DEFAULT_FONT_SIZE_LEVEL)
    expect(clampFontLevel(99)).toBe(DEFAULT_FONT_SIZE_LEVEL)
    expect(clampFontLevel(4)).toBe(4)
  })
})

describe('系统字号倍率（跟随系统）', () => {
  it('根元素计算字号 / 16，夹在 [MIN, MAX]', () => {
    const mockSize = (fontSize: string) =>
      vi.spyOn(window, 'getComputedStyle').mockReturnValue({ fontSize } as CSSStyleDeclaration)
    mockSize('16px')
    expect(readSystemFontScale()).toBe(1)
    mockSize('20px')
    expect(readSystemFontScale()).toBe(1.25)
    mockSize('40px')
    expect(readSystemFontScale()).toBe(MAX_FONT_SCALE)
    mockSize('8px')
    expect(readSystemFontScale()).toBe(MIN_FONT_SCALE)
    mockSize('')
    expect(readSystemFontScale()).toBe(1)
    mockSize('not-a-px')
    expect(readSystemFontScale()).toBe(1)
  })

  it('跟随系统优先于手动档位', () => {
    expect(resolveFontScale(4, true, 1)).toBe(1)
    expect(resolveFontScale(0, true, 1.2)).toBe(1.2)
    expect(resolveFontScale(4, false, 1.2)).toBe(1.3)
    // 系统倍率越界同样被夹住
    expect(resolveFontScale(1, true, 9)).toBe(MAX_FONT_SCALE)
  })

  it('档位回显：倍率 → 最近档位下标 / 文案', () => {
    expect(nearestLevelIndex(0.9)).toBe(0)
    expect(nearestLevelIndex(1)).toBe(1)
    expect(nearestLevelIndex(1.21)).toBe(3)
    expect(levelLabelForScale(1)).toBe('标准')
    expect(levelLabelForScale(1.19)).toBe('特大')
  })
})

describe('applyFontScale：写回 --lnk-font-scale', () => {
  it('把倍率写到根元素内联样式（唯一 DOM 入口），越界夹住', () => {
    applyFontScale(1.2)
    expect(document.documentElement.style.getPropertyValue('--lnk-font-scale')).toBe('1.2')
    applyFontScale(99)
    expect(document.documentElement.style.getPropertyValue('--lnk-font-scale')).toBe('1.3')
    applyFontScale(Number.NaN)
    expect(clampFontScale(Number.NaN)).toBe(1)
  })
})
