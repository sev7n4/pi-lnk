import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * PC 管理入口 · 授权自动生成开关（规格 2026-11-22-generation-auto-approve-gate-design §4）。
 *
 * 该弹层是 element-plus 的 el-dialog + el-tabs，完整挂载成本高——断言落在
 * **源码契约**上（偏好字段三处同步 + 开关出口 + 令牌纪律），与仓库既有静态守卫同风格。
 * 行为级断言在 useAutoApproveGeneration.test.ts（读写薄接线）。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(HERE, '..', 'canvas', 'ProviderConfigDialog.vue'), 'utf8')
/** 开关样式的**唯一来源**（2026-11-23 UI 迭代 §11）：本能力三个落点共用同一段全局样式。 */
const MAIN_CSS = readFileSync(join(HERE, '..', '..', 'styles', 'main.css'), 'utf8')

describe('ProviderConfigDialog — 授权自动生成开关（2026-11-22 规格 §4）', () => {
  it('偏好字段三处同步：draft / hydrate / payload（漏一处即静默丢字段）', () => {
    // draft 声明
    expect(SRC).toMatch(/autoApproveGenerations:\s*'manual'\s+as\s+'manual'\s*\|\s*'auto'/)
    // hydrate（bootstrap → draft）
    expect(SRC).toMatch(/prefsDraft\.autoApproveGenerations\s*=\s*prefs\.autoApproveGenerations/)
    // payload（draft → PUT）
    expect(SRC).toMatch(/autoApproveGenerations:\s*prefsDraft\.autoApproveGenerations/)
  })

  it('开关出口存在：复用 AppSwitch 原语（role=switch + aria-checked 由原语统一承载，2026-12-31 参考表面）', () => {
    const SWITCH = readFileSync(join(HERE, '..', 'ui', 'AppSwitch.vue'), 'utf8')
    expect(SWITCH).toContain('role="switch"')
    expect(SWITCH).toContain(':aria-checked="modelValue"')
    expect(SRC).toContain('<AppSwitch')
    expect(SRC).toContain('tone="warning"')
    expect(SRC).toContain('data-testid="auto-approve-switch"')
    expect(SRC).toContain('授权自动生成')
    // 作用域必须写清（否则用户误以为所有写操作都免确认）
    expect(SRC).toContain('视频始终需要确认')
  })

  it('令牌纪律：开关样式只用 --lnk-* 令牌（无裸 hex / rgba）', () => {
    // 2026-11-23 UI 迭代 §11：开关样式已迁到 `styles/main.css` 的**共享段**
    // （本能力三个落点必须同一实现）⇒ 断言对象改为共享段，弹层内不得自带定义。
    const shared = /\.auto-approve-switch[^{]*\{([^}]*)\}/.exec(MAIN_CSS)?.[1] ?? ''
    expect(shared).toContain('var(--lnk-border-subtle)')
    expect(shared).not.toMatch(/#[0-9a-fA-F]{3,8}/)
    expect(shared).not.toMatch(/rgba?\(/)
    // 禁用随主题翻转的 --lnk-hi-*（选中态用它会出事）——只查开关自己的规则块
    expect(shared).not.toContain('--lnk-hi-bg')
    expect(shared).not.toContain('--lnk-hi-text')
    // 单一来源：弹层内不得再复制一份开关样式
    expect(SRC).not.toContain('.auto-approve-switch {')
    expect(SRC).not.toContain('.auto-approve-knob {')
  })

  it('ON 色 = 琥珀 --lnk-warning（本能力 = 「agent 正在替你行动」的注意态，不是主行动色）', () => {
    const onRule = /\.auto-approve-switch\[aria-checked='true'\]\s*\{([^}]*)\}/.exec(MAIN_CSS)?.[1] ?? ''
    expect(onRule).toContain('var(--lnk-warning)')
    expect(onRule).not.toContain('--lnk-accent')
  })
})
