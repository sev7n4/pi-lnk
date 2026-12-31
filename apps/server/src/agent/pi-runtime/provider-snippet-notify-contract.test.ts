import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * D-6（2026-12-31，P0）：failed 终态通报的 providerSnippet 全链路透传静态契约。
 * Nest 侧产出 → client 载荷类型 → runtime /notify-generation 入口 → GenerationTerminalNotice
 * → notify-coalesce 渲染。任一环丢字段，行为测试覆盖不到（跨进程边界），由此处钉住。
 */
const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8')

describe('providerSnippet 终态通报全链路契约（P0，2026-12-31）', () => {
  it('Nest pi-runtime.client.notifyGeneration 载荷类型含 providerSnippet', () => {
    const src = read('apps/server/src/agent/pi-runtime/pi-runtime.client.ts')
    const fn =
      src.match(/async notifyGeneration\([\s\S]*?\): Promise<\{ delivered: boolean; reason\?: string \}>/)?.[0] ??
      ''
    expect(fn).toContain('providerSnippet?: string')
  })

  it('runtime /notify-generation 入口透传 providerSnippet 给 notifyGenerationTerminal', () => {
    const src = read('services/pi-runtime/src/app.ts')
    expect(src).toContain('providerSnippet?: string')
    expect(src).toContain('request.body?.providerSnippet')
    expect(src).toMatch(/providerSnippet:\s*request\.body\.providerSnippet/)
  })

  it('GenerationTerminalNotice 类型含 providerSnippet，CoalescableNotice 与之一致', () => {
    const sm = read('services/pi-runtime/src/session-manager.ts')
    const notice = sm.match(/export interface GenerationTerminalNotice \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(notice).toContain('providerSnippet?: string')

    const coalesce = read('services/pi-runtime/src/notify-coalesce.ts')
    const coalescable = coalesce.match(/export interface CoalescableNotice \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(coalescable).toContain('providerSnippet?: string')
    expect(coalesce).toContain('providerSnippetSuffix(')
  })
})
