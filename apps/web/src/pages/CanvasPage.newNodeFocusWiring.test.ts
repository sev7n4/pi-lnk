/** @vitest-environment node */
// 新建节点自动聚焦静默失败修复的接线契约（2026-12-29）。
// 判据打在「缺陷真实发生的代码路径」：三处定位入口必须走 focusNodesInViewport
// 兜底，且定位闪烁不得在聚焦失败时触发（否则制造「已定位」假信号）。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const page = readFileSync(join(here, 'CanvasPage.vue'), 'utf8')

const fnBody = (name: string) => {
  const start = page.indexOf(`async function ${name}(`)
  expect(start, `必须存在 ${name}`).toBeGreaterThanOrEqual(0)
  const end = page.indexOf('\n}', start)
  return page.slice(start, end)
}

describe('CanvasPage 新建节点聚焦兜底接线', () => {
  it('B-4：focusNodeById / focusNodesByIds / handleAgentTurnComplete 均走 focusNodesInViewport', () => {
    for (const name of ['focusNodeById', 'focusNodesByIds', 'handleAgentTurnComplete']) {
      expect(fnBody(name), `${name} 必须接 focusNodesInViewport 兜底`).toContain('focusNodesInViewport(')
    }
    // 有效性反证：裸 fitView({ nodes: ... }) 已不在定位入口里（避免有人绕过兜底）
    for (const name of ['focusNodeById', 'focusNodesByIds', 'handleAgentTurnComplete']) {
      expect(fnBody(name), `${name} 不得再裸调 fitView`).not.toMatch(/vueFlowRef\.value\?\.fitView\(/)
    }
  })

  it('B-5：locateFlash 仅在聚焦确实成功后触发（消除假信号）', () => {
    const single = fnBody('focusNodeById')
    const batch = fnBody('focusNodesByIds')
    expect(single).toMatch(/const focused = await focusNodesInViewport\(/)
    expect(single).toMatch(/if \(focused\) triggerLocateFlash\(\[id\]\)/)
    expect(batch).toMatch(/const focused = await focusNodesInViewport\(/)
    expect(batch).toMatch(/if \(focused\) triggerLocateFlash\(valid\)/)
  })

  it('兜底视口尺寸取自 canvasAreaRef 实测宽高', () => {
    expect(page).toMatch(/function focusViewSize\(\)[\s\S]*?canvasAreaRef\.value\?\.clientWidth[\s\S]*?clientHeight/)
  })
})
