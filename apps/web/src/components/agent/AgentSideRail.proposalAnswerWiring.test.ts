import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, './AgentSideRail.vue'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '')
const send = src.slice(
  src.indexOf('async function sendMessage('),
  src.indexOf('async function sendMessage(') + 2600,
)

/**
 * 审核回路：④⑤ 的等待态是 proposal part（不是 question part）。
 * 用户在这两个卡点直接对话时，必须走 /answers 携带 note，而不是落回普通新轮。
 */
describe('proposal part 对话 reply 接线', () => {
  it('无 question 但有 propose proposal 时把消息作为 note 提交，并乐观翻终态', () => {
    expect(send).toContain('const pendingQ = agent.pendingQuestion')
    expect(send).toContain('const pendingP = agent.pendingProposal')
    expect(send).toContain("pendingP.toolName === 'propose_generation'")
    expect(send).toContain('resolveProposeCancelCallId(pendingP)')
    expect(send).toContain('note: message.trim()')
    expect(send).toContain("trackWaitingUser({ status: 'resolved', toolName: 'propose_generation'")
  })

  it('question 优先于 proposal（既有 §5.3 语义不被抢答）', () => {
    expect(send.indexOf('const pendingQ')).toBeLessThan(send.indexOf('const pendingP'))
    expect(send).toContain('if (!pendingQ && pendingP')
  })

  it('迟到/幂等 answer 降级为普通新轮，不吞用户意见', () => {
    expect(send).toContain('result.deduped')
    expect(send).toContain('await sendMessage(message)')
  })
})
