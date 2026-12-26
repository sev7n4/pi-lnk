/** @vitest-environment node */
/**
 * L1-A（2026-12-26）：回放失败轮时，摘要不得冒充成功完成态。
 * 判据 A-4，对应 spec
 * docs/superpowers/specs/2026-12-26-turn-error-fidelity-and-retry-visibility-design.md §4.2。
 */
import { describe, expect, it } from 'vitest'
import {
  applyTimelineEvent,
  createTurnTimeline,
  finalizeTurnTimeline,
  refreshTimelineSummary,
  summarizeTimeline,
  type TimelineEvent,
  type TurnTimeline,
} from '@/components/agent/turnTimeline'

function feed(events: TimelineEvent[]): TurnTimeline {
  const tl = createTurnTimeline()
  for (const e of events) applyTimelineEvent(tl, e)
  return tl
}

const ERROR_EVENT: TimelineEvent = {
  type: 'error',
  data: {
    message: "You have used up today's text quota ... 429",
    error_type: 'rate_limit',
    retry_hint: '模型渠道限流，请稍后重试或切换渠道。',
  },
}
const USAGE_EVENT: TimelineEvent = {
  type: 'turn_usage',
  data: { inputTokens: 20480, outputTokens: 203, estimatedCredits: 3 },
}
const SETTLED_EVENT: TimelineEvent = {
  type: 'turn_settled',
  data: { holdId: 'h1', released: true },
}

describe('L1-A 失败轮回放摘要（A-4）', () => {
  it('回放含 error 事件的失败轮 ⇒ error notice + 失败轮前缀 + warn tone，用量信息不丢', () => {
    const tl = feed([ERROR_EVENT, USAGE_EVENT, SETTLED_EVENT])
    finalizeTurnTimeline(tl)

    const errNotices = tl.parts.filter((p) => p.kind === 'notice' && p.tone === 'error')
    expect(errNotices).toHaveLength(1)
    const summary = tl.parts.find((p) => p.kind === 'notice' && p.id === 'notice:turn-summary')
    expect(summary).toBeDefined()
    expect(summary!.kind === 'notice' && summary!.tone).toBe('warn')
    expect(summary!.kind === 'notice' && summary!.text).toContain('失败轮')
    expect(summary!.kind === 'notice' && summary!.text).toContain('预计消耗 ≈3 积分')
    expect(summarizeTimeline(tl)).toContain('失败轮')
  })

  it('refreshTimelineSummary 晚到回填仍保持 warn tone 与失败轮前缀', () => {
    const tl = feed([ERROR_EVENT, USAGE_EVENT, SETTLED_EVENT])
    finalizeTurnTimeline(tl)
    // 模拟晚到 usage 回填
    applyTimelineEvent(tl, { type: 'turn_usage', data: { inputTokens: 20480, outputTokens: 203, estimatedCredits: 4 } })
    refreshTimelineSummary(tl)
    const summary = tl.parts.find((p) => p.kind === 'notice' && p.id === 'notice:turn-summary')
    expect(summary!.kind === 'notice' && summary!.tone).toBe('warn')
    expect(summary!.kind === 'notice' && summary!.text).toContain('失败轮 · ')
    expect(summary!.kind === 'notice' && summary!.text).toContain('≈4 积分')
  })

  it('成功回合摘要逐字不变（无「失败轮」前缀、tone=info）', () => {
    const tl = feed([USAGE_EVENT, SETTLED_EVENT])
    finalizeTurnTimeline(tl)
    const summary = tl.parts.find((p) => p.kind === 'notice' && p.id === 'notice:turn-summary')
    expect(summary!.kind === 'notice' && summary!.tone).toBe('info')
    expect(summary!.kind === 'notice' && summary!.text).not.toContain('失败轮')
    expect(summary!.kind === 'notice' && summary!.text).toBe('用时 0ms · 预计消耗 ≈3 积分（非正式结算）')
  })
})
