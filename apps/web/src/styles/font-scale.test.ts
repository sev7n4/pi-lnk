/**
 * 全局字号缩放 · 跨文件同步守卫（2026-12-31）。
 *
 * 字号缩放由 4 处协作完成，任一处漂移都会静默失效：
 *   1. `design-tokens.css` 的 `--lnk-font-scale` 与全部 `--lnk-text-*` / `--lnk-lh-*`（design-token.test.ts 守）
 *   2. `tailwind.config.js` 的 fontSize 阶梯
 *   3. `postcss.font-scale.js` 对裸 px/rem 字号的补全
 *   4. `index.html` 首屏同步脚本的档位表（与 `utils/fontScale.ts` 同一张表）
 * 外加：Element Plus 字号桥接与对话流字号规范。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FONT_SIZE_LEVELS, MAX_FONT_SCALE, MIN_FONT_SCALE } from '@/utils/fontScale'
import { fontScalePlugin } from '../../postcss.font-scale.js'

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8')

describe('全局字号缩放 · 配置与引导同步守卫', () => {
  it('index.html 首屏脚本的档位表与 fontScale.ts 完全一致（含夹取区间）', () => {
    const html = read('index.html')
    const levels = /var LEVELS = \[([^\]]+)\]/.exec(html)?.[1]
    expect(levels, 'index.html 必须内联字号引导脚本').toBeTruthy()
    const scales = levels!.split(',').map((s) => Number(s.trim()))
    expect(scales).toEqual(FONT_SIZE_LEVELS.map((l) => l.scale))
    // 区间与 min/max 常量一致：脚本里出现的上下界须恰好覆盖档位表的端点
    expect(scales[0]).toBe(MIN_FONT_SCALE)
    expect(scales[scales.length - 1]).toBe(MAX_FONT_SCALE)
    // 读写同一个偏好键（与 usePreferences 同源）
    expect(html).toContain("localStorage.getItem('lnkpi.preferences')")
    expect(html).toContain('--lnk-font-scale')
  })

  it('tailwind fontSize 阶梯每一档都接入 --lnk-font-scale', () => {
    const src = read('tailwind.config.js')
    const block = /fontSize: \{([\s\S]*?)\n      \},/.exec(src)?.[1]
    expect(block, 'tailwind.config.js 必须存在 fontSize 覆写块').toBeTruthy()
    const entries = block!
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^['"]?[\w-]+['"]?: \[/.test(l))
    // 默认 13 档：xs sm base lg xl 2xl 3xl 4xl 5xl 6xl 7xl 8xl 9xl
    expect(entries).toHaveLength(13)
    for (const line of entries) {
      expect(line, `fontSize 档位未接入缩放变量：${line}`).toContain('var(--lnk-font-scale, 1)')
    }
  })

  it('postcss 插件顺序：tailwind 展开之后、autoprefixer 之前', () => {
    const src = read('postcss.config.js')
    const tailwindAt = src.indexOf('tailwindcss()')
    const scaleAt = src.indexOf('fontScalePlugin()')
    const autoAt = src.indexOf('autoprefixer()')
    expect(tailwindAt).toBeGreaterThan(-1)
    expect(scaleAt).toBeGreaterThan(tailwindAt)
    expect(autoAt).toBeGreaterThan(scaleAt)
  })

  it('postcss 插件：纯 px/rem 字号包 calc；已含变量/相对单位/关键字的原样放行', () => {
    const plugin = fontScalePlugin() as unknown as {
      Declaration: (decl: { prop: string; value: string }) => void
    }
    const run = (prop: string, value: string) => {
      const decl = { prop, value }
      plugin.Declaration(decl)
      return decl.value
    }
    expect(run('font-size', '13px')).toBe('calc(13px * var(--lnk-font-scale, 1))')
    expect(run('font-size', '0.875rem')).toBe('calc(0.875rem * var(--lnk-font-scale, 1))')
    // 幂等：已包过的值不再二次包
    expect(run('font-size', 'calc(13px * var(--lnk-font-scale, 1))')).toBe(
      'calc(13px * var(--lnk-font-scale, 1))',
    )
    // 令牌 / 相对单位 / 关键字原样通过（令牌已是 calc(Npx * scale)，不能乘第二次）
    for (const v of [
      'var(--lnk-text-sm)',
      'clamp(11px, 1vw, 14px)',
      '1.2em',
      '80%',
      'inherit',
      'larger',
    ]) {
      expect(run('font-size', v), `${v} 不应被缩放插件改写`).toBe(v)
    }
    // 非 font-size 声明不碰
    expect(run('line-height', '20px')).toBe('20px')
  })

  it('Element Plus 字号变量桥接到 --lnk-text-* 令牌（双主题块内）', () => {
    const css = read('src/styles/main.css')
    for (const [el, lnk] of [
      ['--el-font-size-extra-small', '--lnk-text-xs'],
      ['--el-font-size-small', '--lnk-text-sm'],
      ['--el-font-size-base', '--lnk-text-base'],
      ['--el-font-size-medium', '--lnk-text-md'],
      ['--el-font-size-large', '--lnk-text-lg'],
      ['--el-font-size-extra-large', '--lnk-text-xl'],
    ]) {
      expect(css, `${el} 未桥接 ${lnk}`).toContain(`${el}: var(${lnk})`)
    }
  })
})

describe('SSE 对话流字号规范守卫（2026-12-31）', () => {
  const conversationFiles = [
    'src/components/agent/AgentTurnTimeline.vue',
    'src/components/agent/AgentExecutionTrace.vue',
    'src/components/agent/presentation/AgentProseBlock.vue',
  ]

  it('对话流组件不得再出现 10px/11px 裸字号（低于 --lnk-text-2xs 的标签档）', () => {
    for (const f of conversationFiles) {
      const src = read(f)
      const hits = src.match(/text-\[(?:10|11)px\]|font-size:\s*(?:10|11)px/g) ?? []
      expect(hits, `${f} 仍有裸小字号：${hits.join(', ')}`).toHaveLength(0)
    }
  })

  it('对话正文 / 气泡统一到 --lnk-text-sm（13px），辅助信息基准为 --lnk-text-xs（12px）', () => {
    const timeline = read('src/components/agent/AgentTurnTimeline.vue')
    // 正文 part
    expect(timeline).toMatch(
      /whitespace-pre-wrap text-\[length:var\(--lnk-text-sm\)\] leading-\[var\(--lnk-lh-sm\)\]/,
    )
    // 根 = 辅助基准 xs
    expect(timeline).toMatch(/agent-turn-timeline[^\n]*text-\[length:var\(--lnk-text-xs\)\]/)
    // assistant 气泡（与简报消息同一档）
    const rail = read('src/components/agent/AgentSideRail.vue')
    expect(rail).toMatch(
      /\.agent-bubble\b[\s\S]{0,400}text-\[length:var\(--lnk-text-sm\)\]/,
    )
    expect(read('src/components/agent/presentation/AgentProseBlock.vue')).toContain(
      'text-[length:var(--lnk-text-sm)]',
    )
  })
})
