/**
 * 全局字号缩放 · PostCSS 补全（2026-12-31 用户「字体大小」偏好）。
 *
 * 为什么需要它：全站仍有约 280 处字面量 px 字号（组件 `<style>` 里的 `font-size: 13px`、
 * 以及 Tailwind 任意值 `text-[11px]` 编译出的 `font-size: 11px`）。它们都不经过
 * `--lnk-text-*` 令牌，也不经过 tailwind.config.js 的 fontSize 阶梯 ⇒ 只改令牌会让
 * 「全局字号」名不副实（SSE 对话正文恰好全是这类字面量）。
 *
 * 做法：在 Tailwind 展开之后、autoprefixer 之前，把**纯 px/rem 值**的 `font-size`
 * 声明包成 `calc(<值> * var(--lnk-font-scale, 1))`。
 * - 跳过的值：含 `var(` / `calc(` / `clamp(` / `em` / `%` / 关键字（`inherit` 等）——
 *   令牌驱动的字号已经在 design-tokens.css 里乘过一次，不能再乘第二次；
 * - `!important` 由 PostCSS 的 `decl.important` 独立承载，改写 value 不丢；
 * - 倍率缺省 1 ⇒ 产物在默认设置下与原 CSS 逐像素一致。
 */
export function fontScalePlugin() {
  return {
    postcssPlugin: 'lnk-font-scale',
    Declaration(decl) {
      if (decl.prop !== 'font-size') return
      const m = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(decl.value.trim())
      if (!m) return
      decl.value = `calc(${m[1]}${m[2]} * var(--lnk-font-scale, 1))`
    },
  }
}

fontScalePlugin.postcss = true
