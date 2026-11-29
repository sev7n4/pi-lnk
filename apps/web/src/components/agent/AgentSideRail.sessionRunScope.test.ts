import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 2026-11-29 P1-P3：run scope 隔离 + 会话切换原子复位 + 待发门。
 *
 * 这些是静态契约：守护「旧 run 的迟到事件/收尾不得落到新会话」这条不变量。
 * 变异门槛：删掉任一被断言的接线，对应用例必须转红。
 */
const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, './AgentSideRail.vue'), 'utf8')

describe('AgentSideRail 会话 run scope 隔离', () => {
  it('主流启动时冻结 sessionId/threadId scope，fork 时同步更新', () => {
    expect(src).toContain(
      "activeRunScope.value = { sessionId: props.sessionId, threadId: agentThreadId.value }",
    )
    expect(src).toContain('activeRunScope.value = { ...activeRunScope.value, threadId: ack.threadId }')
    expect(src).toContain(
      'activeRunScope.value = { ...activeRunScope.value, threadId: nextThreadId }',
    )
  })

  it('handleEvent 挡掉非当前 scope 的迟到事件，但放行 thread_forked', () => {
    const block = src.match(/function handleEvent\(event[\s\S]*?\n\}/)?.[0] ?? ''
    expect(block).toContain("event.type !== 'thread_forked'")
    expect(block).toContain('!isCurrentRunScope(activeRunScope.value)')
  })

  it('finally 在会话已切换时直接返回，不写新会话的文案/对账', () => {
    const block = src.match(/async function sendMessage\([\s\S]*?\n  \} finally \{[\s\S]*?\n  \}/)?.[0] ?? ''
    expect(block).toContain('const scope = activeRunScope.value')
    expect(block).toContain('if (scope && !isCurrentRunScope(scope)) return')
  })

  it('resetForSession 原子复位全部会话级瞬时态', () => {
    const block = src.match(/function resetForSession\(\)[\s\S]*?\n\}/)?.[0] ?? ''
    expect(block).toContain('streamAbortController?.abort()')
    expect(block).toContain('activeRunScope.value = null')
    expect(block).toContain('mainTurnSuspended.value = false')
    expect(block).toContain('mainTurnInterrupted.value = false')
    expect(block).toContain('queuedSlots.value = []')
    expect(block).toContain('queuedEntryIds.clear()')
    expect(block).toContain('agent.clear()')
  })

  it('会话切换与重新挂载都走 resetForSession', () => {
    const watchBlock = src.match(/watch\(\n  \(\) => props\.sessionId,[\s\S]*?\n\)/)?.[0] ?? ''
    expect(watchBlock).toContain('resetForSession()')
    expect(src).toContain('onMounted(() => {\n  // 组件重新挂载时 Pinia store 仍是单例')
  })

  it('发送入口（按钮 + 回车）用 agentBusy 而不是裸 isStreaming 判定待发', () => {
    const send = src.match(/async function send\(\)[\s\S]*?\n\}/)?.[0] ?? ''
    expect(send).toContain('agentBusy.value')
    const submit = src.match(/async function onComposerSubmit\(\)[\s\S]*?\n\}/)?.[0] ?? ''
    expect(submit).toContain('agentBusy.value')
  })
})
