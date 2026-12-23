import { describe, expect, it } from 'vitest'
import {
  applyTimelineEvent,
  createTurnTimeline,
  type TimelineEvent,
} from '@/components/agent/turnTimeline'

/** D2：对账收据投影为既有 notice part（不改渲染层、稳定 id 去重）。 */
function feed(events: TimelineEvent[]) {
  const tl = createTurnTimeline()
  for (const e of events) applyTimelineEvent(tl, e)
  return tl.parts.filter((p) => p.kind === 'notice')
}

describe('turnTimeline — D2 对账收据', () => {
  it('matched ⇒ info notice，文案含承诺/落地/一致数', () => {
    const notices = feed([{
      type: 'plan_reconciliation',
      data: {
        digest: 'abc123',
        result: { status: 'matched', promised: 2, landed: 2, matched: 2, deviations: [] },
      },
    }])
    expect(notices).toHaveLength(1)
    expect(notices[0]!.id).toBe('notice:plan-reconciliation:abc123')
    expect(notices[0]!.text).toContain('承诺 2 / 落地 2 / 一致 2')
    expect(notices[0]!.text).toContain('全部兑现')
    expect(notices[0]!.tone).toBe('info')
    expect('detail' in notices[0]!).toBe(false)
  })

  it('deviated ⇒ warn notice，detail 逐条列出偏差', () => {
    const notices = feed([{
      type: 'plan_reconciliation',
      data: {
        digest: 'def456',
        result: {
          status: 'deviated',
          promised: 1,
          landed: 1,
          matched: 0,
          deviations: [
            { kind: 'promised_only', op: 'add_node', targetId: 'plan-chg-A1B2C3D4-0' },
            { kind: 'field_mismatch', op: 'update_node', targetId: 'n1', detail: 'title' },
          ],
        },
      },
    }])
    expect(notices).toHaveLength(1)
    expect(notices[0]!.tone).toBe('warn')
    expect(notices[0]!.text).toContain('偏差 2')
    expect(notices[0]!.detail).toContain('promised_only: add_node plan-chg-A1B2C3D4-0')
    expect(notices[0]!.detail).toContain('field_mismatch: update_node n1 (title)')
  })

  it('同 digest 重复下发不叠加（稳定 id 去重）', () => {
    const ev: TimelineEvent = {
      type: 'plan_reconciliation',
      data: { digest: 'abc123', result: { status: 'matched', promised: 1, landed: 1, matched: 1, deviations: [] } },
    }
    expect(feed([ev, ev, ev])).toHaveLength(1)
  })
})
