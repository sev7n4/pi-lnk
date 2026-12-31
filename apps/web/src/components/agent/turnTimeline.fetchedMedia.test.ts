import { describe, expect, it } from 'vitest'
import {
  applyTimelineEvent,
  createTurnTimeline,
  parseFetchedMediaToolResult,
  replayTimelineEvents,
  type TimelinePart,
} from '@/components/agent/turnTimeline'

/**
 * 方案 B（spec 2027-01-01-web-content-fetch-trending-design.md §5.1 / §10.1）：
 * `fetch_web_content` 的 tool_result 派生 `fetched_media` 产物 part；
 * `probe:true`（dry_run）/ `isError` / 缺 assetId 或 url 一律不建 part；同 assetId 幂等。
 */
const SNAPSHOT = {
  probe: false,
  assetId: 'ast-1',
  kind: 'video',
  title: '三体解说 · 第 1 集',
  platform: 'bilibili',
  sourceUrl: 'https://www.bilibili.com/video/BV1xx',
  url: 'https://cdn.example.com/assets/ast-1.mp4',
  contentType: 'video/mp4',
  sizeBytes: 1024,
  durationSec: 321,
}

function toolResult(
  name: string,
  data: unknown,
  isError = false,
): {
  type: 'tool_result'
  data: { name: string; isError: boolean; result: unknown; toolCallId?: string }
} {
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

function fetchedParts(
  parts: readonly TimelinePart[],
): Extract<TimelinePart, { kind: 'fetched_media' }>[] {
  return parts.filter((p): p is Extract<TimelinePart, { kind: 'fetched_media' }> => p.kind === 'fetched_media')
}

describe('parseFetchedMediaToolResult — 快照解析（不造数、不建卡判据）', () => {
  it('从 AgentToolResult content 文本块 + data 包络解析完整快照', () => {
    const parsed = parseFetchedMediaToolResult({
      details: {},
      content: [{ type: 'text', text: JSON.stringify({ code: 0, message: 'ok', data: SNAPSHOT }) }],
    })
    expect(parsed).toEqual({
      assetId: 'ast-1',
      mediaKind: 'video',
      title: '三体解说 · 第 1 集',
      url: SNAPSHOT.url,
      platform: 'bilibili',
      sourceUrl: SNAPSHOT.sourceUrl,
      durationSec: 321,
      status: 'done',
    })
  })

  it('兼容直接 JSON 字符串 / 直接对象 / 无 data 包裹', () => {
    expect(parseFetchedMediaToolResult(JSON.stringify(SNAPSHOT))).toMatchObject({ assetId: 'ast-1', mediaKind: 'video' })
    expect(parseFetchedMediaToolResult({ code: 0, data: SNAPSHOT })).toMatchObject({ assetId: 'ast-1' })
    expect(parseFetchedMediaToolResult(SNAPSHOT)).toMatchObject({ assetId: 'ast-1', url: SNAPSHOT.url })
  })

  it('⭐ probe:true（dry_run 探测）⇒ null（不建产物卡）', () => {
    expect(parseFetchedMediaToolResult({ ...SNAPSHOT, probe: true })).toBeNull()
    expect(parseFetchedMediaToolResult({
      content: [{ type: 'text', text: JSON.stringify({ code: 0, data: { probe: true, kind: 'video', title: 't' } }) }],
    })).toBeNull()
  })

  it('缺 assetId / 缺 url / 非法 mediaKind / 畸形 JSON / 超长 / null 一律 null', () => {
    expect(parseFetchedMediaToolResult({ ...SNAPSHOT, assetId: '' })).toBeNull()
    expect(parseFetchedMediaToolResult({ ...SNAPSHOT, url: undefined })).toBeNull()
    expect(parseFetchedMediaToolResult({ ...SNAPSHOT, kind: 'unknown-kind' })).toBeNull()
    expect(parseFetchedMediaToolResult('not json')).toBeNull()
    expect(parseFetchedMediaToolResult('{bad')).toBeNull()
    expect(parseFetchedMediaToolResult('{' + 'x'.repeat(70 * 1024) + '}')).toBeNull()
    expect(parseFetchedMediaToolResult(null)).toBeNull()
  })

  it('text 类保留 charCount / chapterCount；nodeId 与 mediaKind 字段透出', () => {
    const parsed = parseFetchedMediaToolResult({
      assetId: 'ast-2',
      kind: 'text',
      title: '某小说 · 第 1 章',
      url: 'https://cdn.example.com/assets/ast-2.md',
      platform: 'web',
      sourceUrl: 'https://example.com/book/1',
      charCount: 12345,
      chapterCount: 3,
      nodeId: 'node-9',
    })
    expect(parsed).toMatchObject({
      assetId: 'ast-2',
      mediaKind: 'text',
      charCount: 12345,
      chapterCount: 3,
      nodeId: 'node-9',
      platform: 'web',
    })
  })

  it('媒体类缺 durationSec 时不补 0（不造数）', () => {
    const parsed = parseFetchedMediaToolResult({
      assetId: 'ast-3',
      kind: 'image',
      title: '配图',
      url: 'https://cdn.example.com/a.png',
    })
    expect(parsed).toBeDefined()
    expect(parsed?.durationSec).toBeUndefined()
  })
})

describe('fetched_media part 派生 — live 与历史重放同源', () => {
  it('fetch_web_content 成功回执派生一张产物卡，紧跟 tool 行', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, { type: 'tool_call', data: { toolCallId: 'tc-1', name: 'fetch_web_content', args: {} } })
    applyTimelineEvent(tl, toolResult('fetch_web_content', SNAPSHOT))
    expect(tl.parts.map((p) => p.kind)).toEqual(['tool', 'fetched_media'])
    expect(fetchedParts(tl.parts)[0]).toMatchObject({
      id: 'fetched-media:ast-1',
      assetId: 'ast-1',
      mediaKind: 'video',
      url: SNAPSHOT.url,
      status: 'done',
    })
  })

  it('⭐ probe:true / isError / 其他工具 一律不派生 part', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, toolResult('fetch_web_content', { ...SNAPSHOT, probe: true }))
    applyTimelineEvent(tl, toolResult('fetch_web_content', SNAPSHOT, true))
    applyTimelineEvent(tl, toolResult('web_fetch', SNAPSHOT))
    expect(fetchedParts(tl.parts)).toHaveLength(0)
  })

  it('⭐ 同 assetId 重复回执幂等（不叠加卡片）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, toolResult('fetch_web_content', SNAPSHOT))
    applyTimelineEvent(tl, toolResult('fetch_web_content', { ...SNAPSHOT, title: '改标题', nodeId: 'n-1' }))
    const parts = fetchedParts(tl.parts)
    expect(parts).toHaveLength(1)
    expect(parts[0].title).toBe('三体解说 · 第 1 集')
  })

  it('历史 executionEvents 重放与 live 派生同一结果（零第二份真相）', () => {
    const replayed = replayTimelineEvents([
      { type: 'tool_call', data: { toolCallId: 'tc-1', name: 'fetch_web_content', args: {} } },
      { type: 'tool_result', data: { ...toolResult('fetch_web_content', SNAPSHOT).data, toolCallId: 'tc-1' } },
    ] as never)
    expect(fetchedParts(replayed.parts)).toHaveLength(1)
    expect(fetchedParts(replayed.parts)[0]).toMatchObject({ assetId: 'ast-1', mediaKind: 'video', status: 'done' })
  })

  it('fetched_media 不计入 artifact（既有「已生成 N 个产物」口径零变化）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, toolResult('fetch_web_content', SNAPSHOT))
    expect(tl.parts.some((p) => p.kind === 'artifact')).toBe(false)
  })
})
