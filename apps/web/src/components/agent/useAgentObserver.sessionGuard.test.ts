import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 2026-11-29 P2：跨会话在途 SSE 帧隔离。
 * 订阅按 session/thread 换频道且 abort 旧连接，但 abort 前已入队的回调仍可能到达；
 * 只接受归属当前会话的帧，防止旧 run 把新会话状态写串。
 */
const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, './useAgentObserver.ts'), 'utf8')

describe('useAgentObserver 会话帧守卫', () => {
  it('共享频道与常驻订阅都携带当前 sessionId，并在事件入口校验', () => {
    expect(src).toContain('let sharedChannelSessionId = \'\'')
    expect(src).toContain('sharedChannelSessionId = getSessionId()')
    const guards = src.match(/getSessionId\(\) !== sharedChannelSessionId/g) ?? []
    expect(guards.length).toBeGreaterThanOrEqual(2)
  })

  it('卸载时清理频道会话归属', () => {
    const block = src.match(/onUnmounted\(\(\) => \{[\s\S]*?\n\}\)/)?.[0] ?? ''
    expect(block).toContain('sharedChannelSessionId = \'\'')
  })
})
