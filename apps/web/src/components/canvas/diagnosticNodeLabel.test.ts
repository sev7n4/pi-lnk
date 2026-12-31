/** @vitest-environment node */
// P2（2026-12-31）：诊断/检查器入口节点名统一读 label ?? title（修复「未命名节点」）。
// 历史缺陷：agent/服务端建节点只写 data.title 不写 data.label，诊断入口只传 data.label ⇒ 抽屉回退「未命名节点」。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveNodeDisplayLabel } from './neoNodeMeta'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(here, p), 'utf8')

describe('resolveNodeDisplayLabel（P2，2026-12-31）', () => {
  it('只有 title（agent 建节点形态）→ 返回 title', () => {
    expect(resolveNodeDisplayLabel({ title: '尊界 V800 · 三视图设定稿（官方KV i2i）' })).toBe(
      '尊界 V800 · 三视图设定稿（官方KV i2i）',
    )
  })

  it('label 与 title 都有 → label 优先（label 空白回退 title）', () => {
    expect(resolveNodeDisplayLabel({ label: '开场镜头', title: '旧标题' })).toBe('开场镜头')
    expect(resolveNodeDisplayLabel({ label: '  ', title: '备用标题' })).toBe('备用标题')
  })

  it('无自定义名 / 空对象 → undefined（抽屉走短标签回退，不落 prompt）', () => {
    expect(resolveNodeDisplayLabel({ prompt: '很长的提示词' })).toBeUndefined()
    expect(resolveNodeDisplayLabel({})).toBeUndefined()
    expect(resolveNodeDisplayLabel(null)).toBeUndefined()
  })
})

describe('诊断入口接线契约（P2）', () => {
  const wiringFiles = [
    'CanvasNodeImage.vue',
    'CanvasNodeVideo.vue',
    'CanvasNodeAudio.vue',
    'CanvasNodeText.vue',
    'dock-studio/shared/dockFailureChip.ts',
  ]

  it.each(wiringFiles)('%s 走 resolveNodeDisplayLabel，不再只读 data.label', (file) => {
    const src = read(`./${file}`)
    expect(src, '必须引入 resolveNodeDisplayLabel').toContain('resolveNodeDisplayLabel')
    expect(src, '必须实际调用（非只 import）').toMatch(/resolveNodeDisplayLabel\(/)
    expect(src, '不得再把 data.label 单读传给 :node-label').not.toContain(
      ':node-label="typeof data.label === \'string\' ? data.label : undefined"',
    )
    expect(src, '不得再单读 data.label 作 nodeLabel').not.toMatch(
      /nodeLabel:\s*(?:typeof data\.label === 'string' \? data\.label : undefined|props\.data\.label\b)/,
    )
  })

  it('CanvasPage.openNodeDiagnostic 走 resolveNodeDisplayLabel（label ?? title）', () => {
    const page = read('../../pages/CanvasPage.vue')
    const fn = page.match(/function openNodeDiagnostic[\s\S]*?\n}/)?.[0] ?? ''
    expect(fn).toContain('resolveNodeDisplayLabel(data)')
    expect(fn).not.toMatch(/typeof data\.title === 'string' \? data\.title : undefined/)
  })
})
