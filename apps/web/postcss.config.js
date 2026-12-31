import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { fontScalePlugin } from './postcss.font-scale.js'

/**
 * 顺序有意义：tailwindcss 先展开 `@apply`/工具类（含 text-[13px] 的 font-size），
 * fontScalePlugin 再把纯 px/rem 的 font-size 包上 `--lnk-font-scale`，
 * autoprefixer 最后补前缀（两者互不影响）。
 */
export default {
  plugins: [tailwindcss(), fontScalePlugin(), autoprefixer()],
}
