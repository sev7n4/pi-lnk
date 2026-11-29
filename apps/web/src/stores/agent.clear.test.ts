import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAgentStore } from './agent'

/**
 * 2026-11-29 生产事故：会话 cmx1o64uh004jqt01d7q01vti 新建后首条消息被挂成「待发插话」。
 *
 * 取证：服务端 agentThread / agentMessage / agentEvent 全空（从未起 run）；
 * 前端 isStreaming 由上一个仍在流式的会话残留 —— bootstrapThread / newAgentSession
 * 都经 agent.clear() 清会话态，但 clear() 清了 messages 却没清 isStreaming。
 *
 * 本测试钉死最小修复：clear() 必须同时复位「会话级流式标记」。
 */
describe('agent.clear() 会话级瞬时态复位', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('流式标记残留时 clear() 必须复位，否则新会话首条消息会走待发插话分支', () => {
    const store = useAgentStore()
    store.isStreaming = true

    expect(store.isStreaming).toBe(true)
    store.clear()
    expect(store.isStreaming).toBe(false)
  })

  it('非流式会话 clear() 幂等，不产生假流式态', () => {
    const store = useAgentStore()
    store.clear()
    expect(store.isStreaming).toBe(false)
  })
})
