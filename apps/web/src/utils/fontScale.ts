/**
 * 全局字号缩放（2026-12-31 用户字体大小偏好）—— 纯函数层，零 DOM 副作用以外的依赖。
 *
 * 口径：字号档位一律以「倍率」表达，CSS 侧唯一开关是 `:root` 上的 `--lnk-font-scale`
 * （见 styles/design-tokens.css）。本模块只负责：
 *   1. 档位表（5 档：小 / 标准 / 大 / 特大 / 超大）；
 *   2. 跟随系统时的系统倍率读取（浏览器/系统默认字号相对 16px 的比值，夹在代理区间内）；
 *   3. 解析最终倍率 + 写回 DOM（`--lnk-font-scale`）。
 *
 * ⚠️ 与 `index.html` 里的同步引导脚本是**同一张档位表**（防首屏 FOUC）：
 *   `src/styles/font-scale.test.ts` 会校验两边的档位数值一致，改这里必须同步改那边。
 */

export interface FontSizeLevel {
  /** 当前档位文案（滑槽下方的当前档标签 / 设置行展示） */
  label: string
  /** 字号倍率：1 = 标准 */
  scale: number
}

/** 五档字号（滑槽 5 个刻度，默认第 2 档「标准」）。 */
export const FONT_SIZE_LEVELS: readonly FontSizeLevel[] = [
  { label: '小', scale: 0.9 },
  { label: '标准', scale: 1 },
  { label: '大', scale: 1.1 },
  { label: '特大', scale: 1.2 },
  { label: '超大', scale: 1.3 },
] as const

export const DEFAULT_FONT_SIZE_LEVEL = 1

/** 系统字号相对 16px 的允许区间：与手动档位上下界一致，避免跟随系统时越界。 */
export const MIN_FONT_SCALE = 0.9
export const MAX_FONT_SCALE = 1.3

/** 非法/越界档位回落默认档（localStorage 脏数据、版本漂移的容错）。 */
export function clampFontLevel(level: unknown): number {
  return typeof level === 'number' &&
    Number.isInteger(level) &&
    level >= 0 &&
    level < FONT_SIZE_LEVELS.length
    ? level
    : DEFAULT_FONT_SIZE_LEVEL
}

/** 档位 → 倍率。 */
export function levelScale(level: number): number {
  return FONT_SIZE_LEVELS[clampFontLevel(level)]!.scale
}

export function clampFontScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, scale))
}

/**
 * 读取系统字号倍率。
 *
 * Web 没有「动态字体大小」直接 API，可观测的等价物是根元素计算字号：
 * 浏览器/系统把默认字号调大（如 16px → 20px）时 `html` 的 computed font-size 随之变化，
 * 相对 16px 的比值即系统倍率。取不到（SSR/旧环境/无样式表）回落 1。
 */
export function readSystemFontScale(): number {
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 1
    const raw = window.getComputedStyle(document.documentElement).fontSize
    const root = parseFloat(raw)
    if (!Number.isFinite(root) || root <= 0) return 1
    return clampFontScale(Math.round((root / 16) * 100) / 100)
  } catch {
    return 1
  }
}

/** 解析生效倍率：跟随系统优先于手动档位。 */
export function resolveFontScale(
  level: number,
  followSystem: boolean,
  systemScale: number = readSystemFontScale(),
): number {
  return followSystem ? clampFontScale(systemScale) : levelScale(level)
}

/** 最接近给定倍率的档位下标（跟随系统时用于回显档位标签/滑块位置）。 */
export function nearestLevelIndex(scale: number): number {
  let best = 0
  let bestDiff = Number.POSITIVE_INFINITY
  FONT_SIZE_LEVELS.forEach((lv, i) => {
    const diff = Math.abs(lv.scale - scale)
    if (diff < bestDiff) {
      bestDiff = diff
      best = i
    }
  })
  return best
}

/** 倍率 → 最近档位文案。 */
export function levelLabelForScale(scale: number): string {
  return FONT_SIZE_LEVELS[nearestLevelIndex(scale)]!.label
}

/** 写回根元素：全局字号缩放的唯一 DOM 入口（CSS 所有字号阶梯消费该变量）。 */
export function applyFontScale(scale: number, root: HTMLElement = document.documentElement): void {
  root.style.setProperty('--lnk-font-scale', String(clampFontScale(scale)))
}
