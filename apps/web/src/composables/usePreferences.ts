import { ref, watch } from 'vue'
import {
  DEFAULT_FONT_SIZE_LEVEL,
  clampFontLevel,
  resolveFontScale,
  applyFontScale,
} from '@/utils/fontScale'

/**
 * 用户偏好（本地持久化）：`haptics`（触感反馈）、`thinkingByModel`（思考强度按模型种子）、
 * `fontSizeLevel` / `fontSizeFollowSystem`（全局字号大小，2026-12-31）。
 * 持久化到 localStorage（key `lnkpi.preferences`），无后端账户同步（N-5：v1 仅本地）。
 * 模块级单例 Ref：所有调用方共享同一份状态（设置页与组件读写的就是同一对象）。
 */

const KEY = 'lnkpi.preferences'

export interface Preferences {
  /** 触感反馈总开关；缺省视为开（R-C6） */
  haptics: boolean
  /**
   * 思考强度按模型种子（2026-11-20 模型配置页 AD3）。
   * key = `catalogModelKeyFromValue(modelValue)`（与 supportsThinkingLevel 能力判定同源），
   * value = 三档之一。切模型时查表一次性种入会话级单值，运行时仍单值下传（
   * 与 pi-runtime 的 SessionEntry.thinkingLevel 一一对应）——不是运行时 Map。
   */
  thinkingByModel?: Record<string, '标准' | '深入' | '极限'>
  /** 全局字号档位下标（0..4，见 utils/fontScale 的 FONT_SIZE_LEVELS）；缺省 = 标准 */
  fontSizeLevel: number
  /** 全局字号是否跟随系统；缺省关闭（存量用户零行为变化） */
  fontSizeFollowSystem: boolean
}

const DEFAULTS: Preferences = {
  haptics: true,
  thinkingByModel: {},
  fontSizeLevel: DEFAULT_FONT_SIZE_LEVEL,
  fontSizeFollowSystem: false,
}

function load(): Preferences {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as Partial<Preferences>
    const haptics = typeof parsed?.haptics === 'boolean' ? parsed.haptics : DEFAULTS.haptics
    // 损坏 / 非对象字段 ⇒ 回落空表，绝不把字符串/数组当表用
    const tbm = parsed?.thinkingByModel
    const thinkingByModel =
      tbm && typeof tbm === 'object' && !Array.isArray(tbm)
        ? (tbm as Record<string, '标准' | '深入' | '极限'>)
        : {}
    const fontSizeLevel = clampFontLevel(parsed?.fontSizeLevel)
    const fontSizeFollowSystem =
      typeof parsed?.fontSizeFollowSystem === 'boolean'
        ? parsed.fontSizeFollowSystem
        : DEFAULTS.fontSizeFollowSystem
    return { haptics, thinkingByModel, fontSizeLevel, fontSizeFollowSystem }
  } catch {
    // 损坏 JSON / 隐私模式不可读 ⇒ 回落默认，绝不抛错
    return { ...DEFAULTS }
  }
}

const state = ref<Preferences>(load())

watch(
  state,
  (v) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(v))
    } catch {
      /* 隐私模式 / 配额超限：忽略，内存态仍生效 */
    }
  },
  { deep: true },
)

export function usePreferences() {
  return state
}

/**
 * 同步全局字号：写 `--lnk-font-scale`（唯一 DOM 入口）。返回生效倍率。
 */
export function syncFontScale(): number {
  const prefs = usePreferences()
  const scale = resolveFontScale(prefs.value.fontSizeLevel, prefs.value.fontSizeFollowSystem === true)
  applyFontScale(scale)
  return scale
}

/**
 * 应用级字号初始化（与主题引导同口径：属于应用级关注点，不属于任何页面模块）：
 * - 首屏由 index.html 的内联引导脚本先写一次（防 FOUC）；
 * - 这里接住后续变更（设置页确认）与「跟随系统」的重算时机（标签页可见 / 窗口聚焦）。
 */
export function initFontScale(): () => void {
  const prefs = usePreferences()
  const apply = () => {
    syncFontScale()
  }
  apply()
  const stopWatch = watch(
    () => [prefs.value.fontSizeLevel, prefs.value.fontSizeFollowSystem],
    apply,
  )
  const onVisibility = () => {
    if (!document.hidden) apply()
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('focus', apply)
  return () => {
    stopWatch()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('focus', apply)
  }
}

/** 仅供单测：清空内存态与持久化，回落默认。 */
export function __resetForTest() {
  localStorage.clear()
  state.value = { ...DEFAULTS }
  try {
    document.documentElement.style.removeProperty('--lnk-font-scale')
  } catch {
    /* 非浏览器环境忽略 */
  }
}

/** 仅供单测：从持久化重新加载（模拟刷新页面后的 boot 顺序）。 */
export function __reloadForTest() {
  state.value = load()
}
