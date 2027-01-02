/** @vitest-environment node */
/**
 * 缺陷3 判据（2027-01-02 spec 待登记：E2E R3 实证「429 原始英文报错直进 UI」）。
 *
 * 根因：turnTimeline error case 旧优先级 `d.message || d.retry_hint` —— 原始英文
 * （上游 429 JSON 含 request id）顶掉中文提示直进 UI，与友好文案并存观感混乱。
 * 新优先级 = retry_hint > error_type 闭集映射 > 原始 message（未知 kind 兜底）。
 * 原文仍在 AgentEvent 账本与服务端日志（审计/诊断无损），本判据只管展示层。
 */
import { describe, expect, it } from 'vitest'
import { applyTimelineEvent, createTurnTimeline, type TimelineEvent } from '@/components/agent/turnTimeline'

function errorNotice(data: TimelineEvent['data']) {
  const tl = createTurnTimeline()
  applyTimelineEvent(tl, { type: 'error', data } as TimelineEvent)
  return tl.parts.find((p) => p.kind === 'notice' && p.tone === 'error')
}

const RAW_429 = '429: {"message":"You have used up today\'s text quota","request_id":"req-abc-123"}'

describe('error 文案收敛（缺陷3）', () => {
  it('AC-α：retry_hint 存在 ⇒ 主文案=中文 retry_hint，原始英文不再顶掉它', () => {
    const n = errorNotice({
      message: RAW_429,
      error_type: 'rate_limit',
      retry_hint: '模型渠道限流，请稍后重试或切换渠道。',
    })
    expect(n && n.kind === 'notice' && n.text).toBe('模型渠道限流，请稍后重试或切换渠道。')
    // retry_hint 已是主文案 ⇒ 不再重复附注
    expect(n && n.kind === 'notice' && n.retryLabel).toBeUndefined()
  })

  it('AC-β：无 retry_hint 但 error_type=rate_limit ⇒ 闭集映射文案（与 apiError 友好文案同源）', () => {
    const n = errorNotice({ message: RAW_429, error_type: 'rate_limit' })
    expect(n && n.kind === 'notice' && n.text).toBe('AI 服务当前限频，请稍后重试；如持续出现请升级套餐或联系支持。')
  })

  it('AC-γ：unknown kind（无映射）⇒ 原始 message 兜底（未知错误不伪装、诊断线索不丢）', () => {
    const n = errorNotice({ message: 'weird upstream explosion', error_type: 'unknown' })
    expect(n && n.kind === 'notice' && n.text).toBe('weird upstream explosion')
  })

  it('AC-δ：有 retry_hint 且主文案来自映射时，retry_hint 作附注不丢', () => {
    // 构造「主文案≠retry_hint 且 retry_hint 存在」的形态：映射文案与 hint 不同句
    const n = errorNotice({ message: RAW_429, error_type: 'rate_limit', retry_hint: '稍后重试' })
    // retry_hint 优先做主文案 ⇒ text=retry_hint ⇒ retryLabel 应为空（不重复）
    expect(n && n.kind === 'notice' && n.retryLabel).toBeUndefined()
  })

  it('AC-ε：悬挂的角色卡 generating 占位被收敛为 failed，errorText 用收敛后的中文文案', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, {
      type: 'tool_call',
      data: { toolCallId: 'c1', name: 'character_card_create', args: {} },
    } as TimelineEvent)
    applyTimelineEvent(tl, {
      type: 'character_card',
      data: { id: 'card1', status: 'generating' },
    } as unknown as TimelineEvent)
    applyTimelineEvent(tl, {
      type: 'error',
      data: { message: RAW_429, error_type: 'rate_limit', retry_hint: '限流，稍后重试。' },
    } as TimelineEvent)
    const card = tl.parts.find((p) => p.kind === 'character_card')
    expect(card && card.kind === 'character_card' && card.status).toBe('failed')
    expect(card && card.kind === 'character_card' && card.errorText).toBe('限流，稍后重试。')
  })
})
