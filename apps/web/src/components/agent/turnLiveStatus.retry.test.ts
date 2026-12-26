/** @vitest-environment node */
/**
 * L1-B（2026-12-26）：上游重试状态必须体现在真实状态行（turnLiveStatus），
 * 且任意真实进展到达即清位，杜绝「假重试中」。
 * 判据 B-4，对应 spec
 * docs/superpowers/specs/2026-12-26-turn-error-fidelity-and-retry-visibility-design.md §4.2。
 *
 * ⚠️ 落点纪律：turnStatusBar.ts / stores/agent.ts:recovering 是存量死代码（无生产调用方），
 * 故本判据打在真实渲染路径 AgentTurnTimeline.vue:419 → turnLiveStatus(parts)。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  applyTimelineEvent,
  createTurnTimeline,
  llmRetryStatusText,
  LLM_RETRY_NOTICE_ID,
  isRetryTransientPart,
} from '@/components/agent/turnTimeline'
import { turnLiveStatus } from '@/components/agent/activityLine'

const here = dirname(fileURLToPath(import.meta.url))
const sfc = readFileSync(join(here, './AgentSideRail.vue'), 'utf8')
const sfcCode = sfc
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\/[^\n]*/g, '')
const recoveryCase = sfcCode.match(/case 'recovery': \{[\s\S]*?\n    \}/)?.[0] ?? ''

const RETRY = {
  type: 'llm_retry' as const,
  data: { reason: 'llm_retry' as const, attempt: 1, maxAttempts: 3, delayMs: 1000 },
}

describe('L1-B 重试状态行（B-4）', () => {
  it('llm_retry ⇒ 状态行「重试中 (1/3) · 1s 后重试」，notice 不落库语义（稳定 id）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, RETRY)
    expect(turnLiveStatus(tl.parts)).toBe('重试中 (1/3) · 1s 后重试')
    expect(tl.parts.filter((p) => p.kind === 'notice' && p.id === LLM_RETRY_NOTICE_ID)).toHaveLength(1)
    expect(llmRetryStatusText({ reason: 'llm_retry' })).toBe('重试中')
  })

  it('真实进展（tool_call / text_delta / error / turn_settled）到达即清位，不留「假重试中」', () => {
    for (const next of [
      { type: 'tool_call' as const, data: { toolCallId: 'c1', name: 'load_skill', args: {} } },
      { type: 'text_delta' as const, data: { text: '继续' } },
      {
        type: 'error' as const,
        data: { message: '429 quota', error_type: 'rate_limit' },
      },
      { type: 'turn_settled' as const, data: { holdId: 'h1', released: true } },
    ]) {
      const tl = createTurnTimeline()
      applyTimelineEvent(tl, RETRY)
      applyTimelineEvent(tl, next)
      expect(
        tl.parts.some((p) => p.kind === 'notice' && p.id === LLM_RETRY_NOTICE_ID),
        `${next.type} 到达后重试瞬时态必须清位`,
      ).toBe(false)
      expect(turnLiveStatus(tl.parts)).not.toContain('重试中')
    }
  })

  it('连续重试次数更新只保留一条 notice（幂等 upsert）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, RETRY)
    applyTimelineEvent(tl, {
      type: 'llm_retry',
      data: { reason: 'llm_retry', attempt: 2, maxAttempts: 3, delayMs: 2000 },
    })
    expect(tl.parts.filter((p) => p.kind === 'notice' && p.id === LLM_RETRY_NOTICE_ID)).toHaveLength(1)
    expect(turnLiveStatus(tl.parts)).toBe('重试中 (2/3) · 2s 后重试')
  })

  it('AgentSideRail case recovery 按 reason 分流：llm_retry 走 trackLlmRetry，不置 recovering', () => {
    expect(recoveryCase).not.toBe('')
    expect(recoveryCase).toContain("d.reason === 'llm_retry'")
    expect(recoveryCase).toContain('agent.trackLlmRetry(')
    expect(recoveryCase).toContain('agent.setRecovering(true)')
  })

  it('⭐ 重试态只渲染一次：parts 循环过滤瞬时态载体，唯一可见文案来自 turnLiveStatus', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, {
      type: 'llm_retry',
      data: { reason: 'llm_retry', attempt: 4, maxAttempts: 4, delayMs: 4000 },
    })
    // 载体仍在 parts 中供 turnLiveStatus 尾扫读取；但界面 parts 循环必须跳过它。
    expect(turnLiveStatus(tl.parts)).toBe('重试中 (4/4) · 4s 后重试')
    const visible = tl.parts.filter((p) => !isRetryTransientPart(p))
    expect(visible.filter((p) => p.kind === 'notice' && p.text.includes('重试中'))).toHaveLength(0)

    const timelineSfc = readFileSync(join(here, './AgentTurnTimeline.vue'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\/[^\n]*/g, '')
    expect(timelineSfc).toContain('props.parts.filter((p) => !isRetryTransientPart(p))')
    expect(timelineSfc).toContain('v-for="part in visibleParts"')
    expect(timelineSfc).toContain('turnLiveStatus(props.parts)')
  })
})
