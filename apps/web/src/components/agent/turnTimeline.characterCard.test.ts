import { describe, expect, it } from 'vitest'
import {
  applyTimelineEvent,
  createTurnTimeline,
  parseCharacterCardToolResult,
  replayTimelineEvents,
  type TimelineEvent,
  type TimelinePart,
} from '@/components/agent/turnTimeline'

const SNAPSHOT = {
  cardId: 'cc-1',
  versionId: 'v-1',
  versionNo: 1,
  name: '简宁',
  turnaroundUrl: 'https://cdn.example.com/jianing-turnaround.png',
  voiceProfileId: 'vp-jianing',
  voiceRefUrl: 'https://cdn.example.com/jianing-ref.wav',
  voiceSource: 'cloned',
}

/** pi-runtime 的 AgentToolResult 帧形态（服务端 create 的 envelope 内嵌在 text 块）。 */
function toolResult(name: string, data: unknown, isError = false): TimelineEvent {
  return {
    type: 'tool_result',
    data: {
      name,
      isError,
      result: {
        details: {},
        content: [{ type: 'text', text: JSON.stringify({ code: 0, message: 'ok', data }) }],
      },
    },
  }
}

function cardParts(parts: readonly TimelinePart[]): Extract<TimelinePart, { kind: 'character_card' }>[] {
  return parts.filter((p): p is Extract<TimelinePart, { kind: 'character_card' }> => p.kind === 'character_card')
}

describe('parseCharacterCardToolResult — B′ 自包含快照解析', () => {
  it('从 AgentToolResult content 文本块解析完整快照', () => {
    expect(parseCharacterCardToolResult({
      details: {},
      content: [{ type: 'text', text: JSON.stringify({ code: 0, message: 'ok', data: SNAPSHOT }) }],
    })).toEqual(SNAPSHOT)
  })

  it('兼容直接 JSON 字符串 / 直接对象 / 无 data 包裹', () => {
    expect(parseCharacterCardToolResult(JSON.stringify(SNAPSHOT))).toEqual(SNAPSHOT)
    expect(parseCharacterCardToolResult({ code: 0, data: SNAPSHOT })).toEqual(SNAPSHOT)
    expect(parseCharacterCardToolResult(SNAPSHOT)).toEqual(SNAPSHOT)
  })

  it('缺 cardId / 畸形 JSON / 超长文本 / null 一律返回 null（不造数）', () => {
    expect(parseCharacterCardToolResult(null)).toBeNull()
    expect(parseCharacterCardToolResult('not json')).toBeNull()
    expect(parseCharacterCardToolResult('{bad')).toBeNull()
    expect(parseCharacterCardToolResult(JSON.stringify({ versionNo: 1 }))).toBeNull()
    expect(parseCharacterCardToolResult('{' + 'x'.repeat(70 * 1024) + '}')).toBeNull()
  })
})

describe('B′ 角色卡产物卡 part 派生 — live 与历史重放同源', () => {
  it('character_card_create 成功回执派生一张 B′ 卡，紧跟 tool 行', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, { type: 'tool_call', data: { name: 'character_card_create', args: {} } })
    applyTimelineEvent(tl, toolResult('character_card_create', SNAPSHOT))
    expect(tl.parts.map((p) => p.kind)).toEqual(['tool', 'character_card'])
    expect(cardParts(tl.parts)[0]).toMatchObject({
      id: 'character-card:cc-1',
      cardId: 'cc-1',
      versionNo: 1,
      name: '简宁',
      turnaroundUrl: SNAPSHOT.turnaroundUrl,
      voiceRefUrl: SNAPSHOT.voiceRefUrl,
    })
  })

  it('失败回执与非角色卡工具不派生 B′ 卡', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, toolResult('character_card_create', SNAPSHOT, true))
    applyTimelineEvent(tl, toolResult('image_generate', SNAPSHOT))
    expect(cardParts(tl.parts)).toHaveLength(0)
  })

  it('character_card_update 追加新版本时按 cardId 原地刷新，不叠加卡片', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, toolResult('character_card_create', SNAPSHOT))
    applyTimelineEvent(tl, toolResult('character_card_update', {
      ...SNAPSHOT,
      versionId: 'v-2',
      versionNo: 2,
      turnaroundUrl: 'https://cdn.example.com/jianing-v2.png',
    }))
    const cards = cardParts(tl.parts)
    expect(cards).toHaveLength(1)
    expect(cards[0].versionNo).toBe(2)
    expect(cards[0].turnaroundUrl).toBe('https://cdn.example.com/jianing-v2.png')
  })

  it('历史 executionEvents 重放与 live 派生同一结果（零第二份真相）', () => {
    const events = [
      { type: 'tool_call', data: { name: 'character_card_create', args: {} } },
      { type: 'tool_result', data: (toolResult('character_card_create', SNAPSHOT).data as any) },
    ]
    const replayed = replayTimelineEvents(events)
    expect(cardParts(replayed.parts)).toHaveLength(1)
    expect(cardParts(replayed.parts)[0]).toMatchObject({ cardId: 'cc-1', name: '简宁', versionNo: 1 })
  })

  it('B′ 卡不计入「已生成 N 个产物」（角色卡是资产登记，不是画布生成产物）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, toolResult('character_card_create', SNAPSHOT))
    expect(tl.parts.some((p) => p.kind === 'artifact')).toBe(false)
  })
})
