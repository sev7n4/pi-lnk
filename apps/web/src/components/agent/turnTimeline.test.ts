import { describe, it, expect } from 'vitest'
import {
  applyTimelineEvent,
  composeSettledSegment,
  createTurnTimeline,
  finalizeTurnTimeline,
  refreshTimelineSummary,
  replayTimelineEvents,
  summarizeTimeline,
  type TimelineEvent,
  type TimelinePart,
  type TurnTimeline,
} from '@/components/agent/turnTimeline'

/** 喂一串事件（实时路径），返回 timeline。 */
function feed(events: TimelineEvent[]): TurnTimeline {
  const tl = createTurnTimeline()
  for (const e of events) applyTimelineEvent(tl, e)
  return tl
}

function kinds(tl: TurnTimeline): TimelinePart['kind'][] {
  return tl.parts.map((p) => p.kind)
}

function byKind<K extends TimelinePart['kind']>(tl: TurnTimeline, kind: K): Extract<TimelinePart, { kind: K }>[] {
  return tl.parts.filter((p): p is Extract<TimelinePart, { kind: K }> => p.kind === kind)
}

const addNode = (id: string, nodeType = 'image', title = '三国英雄照片'): TimelineEvent => ({
  type: 'canvas_action',
  data: { type: 'add_node', payload: { id, nodeType, data: { title } } } as never,
})

describe('turnTimeline — 模型层（设计 §4 / §5-P1）', () => {
  it('golden：3 思考 + 5 工具 + 1 产物 → parts.kind 序列 = 事件序（含交错）', () => {
    const tl = feed([
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: '先看画布' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_canvas_summary', args: {} } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'get_canvas_summary', result: { message: '3 节点' } } },
      { type: 'text_delta', data: { text: '我来创建。' } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: '再建节点' } },
      { type: 'tool_call', data: { toolCallId: 'c2', name: 'upsert_media_node', args: { title: 'X' } } },
      { type: 'tool_result', data: { toolCallId: 'c2', name: 'upsert_media_node', result: { status: 'ok' } } },
      { type: 'tool_call', data: { toolCallId: 'c3', name: 'propose_generation', args: { n: 1 } } },
      { type: 'tool_result', data: { toolCallId: 'c3', name: 'propose_generation', result: { status: 'pending_confirm' } } },
      addNode('n1'),
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1' } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'http://img/x.png' } },
      { type: 'turn_usage', data: { inputTokens: 1200, outputTokens: 340 } },
    ])

    // 事件序：thinking, tool, text, thinking, tool, tool, artifact, notice(waiting)
    const k = kinds(tl)
    expect(byKind(tl, 'thinking')).toHaveLength(2)
    expect(byKind(tl, 'tool')).toHaveLength(3)
    expect(byKind(tl, 'artifact')).toHaveLength(1)
    expect(byKind(tl, 'text')).toHaveLength(1)

    // 2026-10-28 根治：propose_generation 经 waiting_user 收敛进时间线「proposal」part（单一真相），
    // 取代对话流外 notice 浮卡。状态行与对话流内联卡同源读它；不再出 notice:waiting。
    const proposals = byKind(tl, 'proposal')
    expect(proposals).toHaveLength(1)
    expect(proposals[0].id).toBe('proposal:n1')
    expect(proposals[0].status).toBe('pending_confirm')
    expect(proposals[0].nodeId).toBe('n1')
    expect(proposals[0].title).toBe('提议生成')
    // 单一真相纪律：propose 等待不再出 notice:waiting（旧浮卡路径已拆除）
    expect(byKind(tl, 'notice')).toHaveLength(0)

    // 交错成立：第 2 段思考 出现在 第 1 个工具之后（unshift 不复活的证据）
    const firstToolIdx = k.indexOf('tool')
    const secondThinkingIdx = tl.parts.findIndex((p) => p.kind === 'thinking' && p.status === 'done' && p.text === '再建节点')
    expect(secondThinkingIdx).toBeGreaterThan(firstToolIdx)

    // artifact 状态机 pending → running → done
    const art = byKind(tl, 'artifact')[0]
    expect(art.nodeId).toBe('n1')
    expect(art.status).toBe('done')
  })

  it('TURN-IDENTITY PR3：孤儿 tool_result（无前置 tool_call）⇒ 出 notice，不伪造工具行', () => {
    // 生产漂移签名：订阅切片的首事件就是 tool_result，此前被 push 成 parts[0]
    // ⇒「提议生成」卡片顶到思考和工具消息之前。
    const tl = feed([
      { type: 'tool_result', data: { toolCallId: 'c9', name: 'propose_generation', result: {} } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: '思考' } },
    ])

    expect(byKind(tl, 'tool')).toHaveLength(0)
    const notices = byKind(tl, 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0].tone).toBe('info')
    // 关键：不再占据首位（卡片漂移的直接成因）
    expect(kinds(tl)[0]).not.toBe('tool')
  })

  it('TURN-IDENTITY PR3：重复孤儿 tool_result 只出一条 notice（不刷屏）', () => {
    const tl = feed([
      { type: 'tool_result', data: { toolCallId: 'c9', name: 'propose_generation', result: {} } },
      { type: 'tool_result', data: { toolCallId: 'c9', name: 'propose_generation', result: {} } },
    ])
    expect(byKind(tl, 'notice')).toHaveLength(1)
  })

  it('TURN-IDENTITY PR3：partial 账本重放 ⇒ 顶部置一条缺口标注（不冒充完整过程）', () => {
    const events: TimelineEvent[] = [
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation', args: {} } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'propose_generation', result: {} } },
    ]
    const tl = replayTimelineEvents(events as never[], '正文', { partial: true })
    expect(tl.parts[0]?.kind).toBe('notice')
    expect((tl.parts[0] as { text?: string }).text).toContain('前半段')

    // 对照：不传 partial ⇒ 不出**缺口**标注（键不出现纪律）
    // （回合收尾本身可能产生别的 notice，故只锁「缺口文案」这一条）
    const plain = replayTimelineEvents(events as never[], '正文')
    const gapNotices = byKind(plain, 'notice').filter((n) => n.text.includes('前半段'))
    expect(gapNotices).toHaveLength(0)
  })

  it('D2（Task 2）：truncated 账本重放 ⇒ 顶部置一条「尾部未捕获」标注（方向与 partial 相反）', () => {
    const events: TimelineEvent[] = [
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation', args: {} } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'propose_generation', result: {} } },
    ]
    const tl = replayTimelineEvents(events as never[], '正文', { truncated: true })
    expect(tl.parts[0]?.kind).toBe('notice')
    expect((tl.parts[0] as { text?: string }).text).toContain('未捕获到生成结束')

    // 对照：不传 truncated ⇒ 不出「尾部缺口」标注（键不出现纪律）
    const plain = replayTimelineEvents(events as never[], '正文')
    const tailNotices = byKind(plain, 'notice').filter((n) => n.text.includes('未捕获到生成结束'))
    expect(tailNotices).toHaveLength(0)
  })

  it('D2（Task 2）：partial（头部缺口）与 truncated（尾部缺口）必须分别标注，不混用', () => {
    const events: TimelineEvent[] = [
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation', args: {} } },
    ]
    // 两者同时为真（两头都不齐）⇒ 两条标注都在，且文案互不串味
    const both = replayTimelineEvents(events as never[], '正文', { partial: true, truncated: true })
    const notices = byKind(both, 'notice').map((n) => n.text)
    expect(notices.some((t) => t.includes('前半段'))).toBe(true)
    expect(notices.some((t) => t.includes('未捕获到生成结束'))).toBe(true)

    // ⛔ 反例锁：只有 partial 时**不得**出现尾部缺口文案（否则会说谎：尾部其实看到了）
    const headOnly = replayTimelineEvents(events as never[], '正文', { partial: true })
    const headNotices = byKind(headOnly, 'notice').map((n) => n.text)
    expect(headNotices.some((t) => t.includes('未捕获到生成结束'))).toBe(false)
  })

  it('反例锁：首事件是工具 ⇒ 首块 kind !== thinking（unshift 不复活）', () => {
    const tl = feed([
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_canvas_summary' } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'get_canvas_summary', result: {} } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done' } },
    ])
    expect(tl.parts[0].kind).toBe('tool')
    expect(tl.parts[0].kind).not.toBe('thinking')
  })

  it('思考分段：两个 running ⇒ 两个 thinking part（不再折叠成一个）', () => {
    const tl = feed([
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: 'A' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_node' } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: 'B' } },
    ])
    const thinks = byKind(tl, 'thinking')
    expect(thinks).toHaveLength(2)
    expect(thinks[0].text).toBe('A')
    expect(thinks[1].text).toBe('B')
  })

  it('D1：update_node 不建 part；add_node 暂存 meta，node_status 进入生成才建 artifact（按 nodeId upsert）', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'canvas_action', data: { type: 'update_node', payload: { id: 'n1', data: { title: 'X' } } } as never },
      { type: 'canvas_action', data: { type: 'add_node', payload: { id: 'n1' } } as never },
    ])
    // update_node 不产出 part；add_node 只暂存 meta，不急切建 artifact（2026-11-03 修复：
    // 避免确认前就露「待确认」节点卡、且与 proposal 卡重复、确认后产物卡错位顶到「新建节点」前）
    expect(byKind(tl, 'artifact')).toHaveLength(0)
    expect(tl.pendingNodeMeta['n1']).toBeTruthy()
    expect(byKind(tl, 'canvas')).toHaveLength(0)
    // node_status 进入生成生命周期才用暂存 meta 建卡（按 nodeId upsert ⇒ 仍仅 1 个）
    applyTimelineEvent(tl, { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://x/a.png' } })
    expect(byKind(tl, 'artifact')).toHaveLength(1)
  })

  it('D2：failed artifact 带 errorText + status failed', () => {
    const tl = feed([
      addNode('n9'),
      { type: 'node_status', data: { nodeId: 'n9', status: 'failed' } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art.status).toBe('failed')
    expect(art.errorText).toBeTruthy()
  })

  it('finalize：running 收口为 done，末尾追加摘要 notice（设计规则 4）', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation', args: { n: 1 } } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'propose_generation', result: {} } },
      { type: 'turn_usage', data: { inputTokens: 100, outputTokens: 50 } },
    ])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    expect(last.kind).toBe('notice')
    if (last.kind === 'notice') {
      // §14.5-C10：单提议单产物合并为「已生成 1 张」（旧文案「提议生成 N 张」退役）
      expect(last.text).toContain('已生成 1 张')
      expect(last.text).toContain('tokens')
    }
  })

  it('Q2：turn_usage 带预估积分 → 摘要「≈N 积分（预估）」，USD 内部成本口径不再透出', () => {
    const tl = feed([
      { type: 'turn_usage', data: { inputTokens: 8200, outputTokens: 400, cost: 0.0112, estimatedCredits: 8 } },
    ])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    expect(last.kind).toBe('notice')
    if (last.kind === 'notice') {
      // Epic 3 Task 10（规格 §5.3）：finalize 后仍无 settled = flag-off 终态 →
      // 显式「预计消耗（非正式结算）」，不冒充已结算；流式中段维持「（预估）」瞬时态。
      expect(last.text).toContain('预计消耗 ≈8 积分（非正式结算）')
      expect(last.text).not.toContain('费用')
    }
  })

  it('Task10 C4：流式中段（未收束）→ 摘要维持「≈N 积分（预估）」瞬时态；非 flag-off 文案', () => {
    const tl = feed([
      { type: 'turn_usage', data: { inputTokens: 8200, outputTokens: 400, estimatedCredits: 8 } },
    ])
    // 未 finalize（turnEndedAt=null）：摘要走 summarizeTimeline（parts 里还没有 notice）
    expect(summarizeTimeline(tl)).toContain('≈8 积分（预估）')
    expect(summarizeTimeline(tl)).not.toContain('非正式结算')
  })

  it('Q2：无预估积分（渠道未配 pricing）→ 摘要只显示 tokens，绝不显示 0 积分假象', () => {
    const tl = feed([{ type: 'turn_usage', data: { inputTokens: 100, outputTokens: 50 } }])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    if (last.kind === 'notice') {
      expect(last.text).toContain('tokens')
      expect(last.text).not.toContain('积分')
    }
  })

  it('P2 T5：turn_usage 带 cache tokens → usage 透传 + 摘要合计 = input+cache+output（总量不缩水）；旧形态（无 cache 字段）不炸', () => {
    const tl = feed([
      { type: 'turn_usage', data: { inputTokens: 100, cacheReadTokens: 200, cacheWriteTokens: 50, outputTokens: 30 } },
    ])
    expect(tl.usage).toEqual({
      inputTokens: 100,
      cacheReadTokens: 200,
      cacheWriteTokens: 50,
      outputTokens: 30,
    })
    expect(summarizeTimeline(tl)).toContain('消耗 380 tokens')

    const legacy = feed([{ type: 'turn_usage', data: { inputTokens: 100, outputTokens: 50 } }])
    expect(summarizeTimeline(legacy)).toContain('消耗 150 tokens')
  })

  it('一致性：live feed 与 replay 同一事件序列 ⇒ parts.kind 序列逐项相等（消除双源漂移）', () => {
    const events: TimelineEvent[] = [
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: 'A' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_canvas_summary' } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'get_canvas_summary', result: {} } },
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done' } },
    ]
    const live = feed(events)
    finalizeTurnTimeline(live) // 「live 结束后」= finishStreaming 收口
    const replayed = replayTimelineEvents(events as unknown as Array<{ type: string; data: unknown }>)
    expect(kinds(replayed)).toEqual(kinds(live))
  })

  it('历史无 text_delta：bodyText 补一个 done 文本块在最前', () => {
    const events: Array<{ type: string; data: unknown }> = [
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_canvas_summary' } },
    ]
    const tl = replayTimelineEvents(events, '这是历史正文')
    expect(tl.parts[0].kind).toBe('text')
    if (tl.parts[0].kind === 'text') {
      expect(tl.parts[0].text).toBe('这是历史正文')
      expect(tl.parts[0].status).toBe('done')
    }
  })

  it('text_delta 多段续接成同一 streaming 文本块，finalize 收 done', () => {
    const tl = feed([
      { type: 'text_delta', data: { text: '第一段' } },
      { type: 'text_delta', data: { text: '第二段' } },
    ])
    const texts = byKind(tl, 'text')
    expect(texts).toHaveLength(1)
    expect(texts[0].text).toBe('第一段第二段')
    expect(texts[0].status).toBe('streaming')
    finalizeTurnTimeline(tl)
    expect(byKind(tl, 'text')[0].status).toBe('done')
  })

  it('⭐ Fix 1+2：非文本事件收口 streaming 文本块 ⇒ text→tool→text 各成段、按序归位', () => {
    // 生产实证：live 路径此前不收口，所有 text_delta 堆进第一块文本、工具被压到下方（时序倒挂）
    const tl = feed([
      { type: 'text_delta', data: { text: '先说点什么。' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_canvas_summary', args: {} } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'get_canvas_summary', result: {} } },
      { type: 'text_delta', data: { text: '工具跑完再说。' } },
    ])
    const texts = byKind(tl, 'text')
    expect(texts).toHaveLength(2)
    expect(texts[0].text).toBe('先说点什么。')
    expect(texts[1].text).toBe('工具跑完再说。')
    // 顺序：text[0] → tool → text[1]（工具穿插在两段文本之间，不前置、不后置）
    expect(kinds(tl)).toEqual(['text', 'tool', 'text'])
    // 收口：第一段在工具事件后已翻 done，第二段直到 finalize 才收
    expect(texts[0].status).toBe('done')
    expect(texts[1].status).toBe('streaming')
    finalizeTurnTimeline(tl)
    expect(byKind(tl, 'text')[1].status).toBe('done')
  })

  it('⭐ 落库 text 段按发生位置归位（2026-10-14 时序倒挂修复）：thinking → text → tool ⇒ text 在中间', () => {
    // 生产实证场景：ask_user 后 agent 的回复正文（「用户选择了…」）此前只存整条
    // message.content，重放时 unshift 到最前 ⇒ 跑到 ask/工具行上面。服务端现在把
    // 正文按段落库为 text 事件，重放必须按事件序插入，不前置。
    const events: Array<{ type: string; data: unknown }> = [
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: '用户已选择风格' } },
      { type: 'text', data: { text: '用户选择了皮克斯风格，我现在开始生成。' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation' } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'propose_generation' } },
    ]
    const tl = replayTimelineEvents(events)
    expect(kinds(tl)).toEqual(['thinking', 'text', 'tool', 'notice'])
    const textPart = tl.parts.find((p) => p.kind === 'text')
    if (textPart && textPart.kind === 'text') {
      expect(textPart.text).toBe('用户选择了皮克斯风格，我现在开始生成。')
      expect(textPart.status).toBe('done')
    }
  })

  it('⭐ 已有 text 落库段时 bodyText 不再 unshift（防「段文本 + 整条正文」双份渲染）', () => {
    const events: Array<{ type: string; data: unknown }> = [
      { type: 'text', data: { text: '分段落库的正文' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'get_canvas_summary' } },
    ]
    const tl = replayTimelineEvents(events, '整条 message.content 的正文')
    const texts = byKind(tl, 'text')
    expect(texts).toHaveLength(1)
    expect(texts[0].text).toBe('分段落库的正文')
    // text 在 tool 之前按事件序归位，而不是被 bodyText unshift 到最前之外再加一份
    expect(kinds(tl)[0]).toBe('text')
    expect(kinds(tl)[1]).toBe('tool')
  })

  it('⭐ 2026-10-28 根治：propose_generation 经 waiting_user 收敛进「proposal」part（稳定 id upsert，重复 waiting 不追加）', () => {
    const tl = feed([
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation' } },
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1', callId: 'c1' } },
      // 重复 waiting（重放/多段等待）：只改状态/字段，绝不刷屏（10-14「重复」反馈不回归）
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1', callId: 'c1' } },
    ])
    // 单一真相：propose 不再出 notice:waiting，而是 proposal part
    const proposals = byKind(tl, 'proposal')
    expect(proposals).toHaveLength(1)
    expect(proposals[0].id).toBe('proposal:c1')
    expect(proposals[0].status).toBe('pending_confirm')
    expect(proposals[0].nodeId).toBe('n1')
    expect(proposals[0].callId).toBe('c1')
    expect(byKind(tl, 'notice')).toHaveLength(0)
  })

  it('⭐ resolved 把 proposal part 翻 confirmed（不新增不删除；状态行/内联卡读同一 part）', () => {
    const tl = feed([
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1' } },
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation' } },
    ])
    const proposals = byKind(tl, 'proposal')
    expect(proposals).toHaveLength(1)
    expect(proposals[0].status).toBe('confirmed')
    // 单一真相纪律：propose 等待不创建 notice:waiting，resolved 也不补 notice（翻 part 即可）
    expect(byKind(tl, 'notice')).toHaveLength(0)
  })

  it('ask_user 形态：reason 进 notice 文案（toolName 缺失也可见）', () => {
    const tl = feed([
      { type: 'waiting_user', data: { status: 'waiting', reason: '请选择风格' } },
    ])
    const notices = byKind(tl, 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0].text).toBe('等待你确认：请选择风格')
  })

  it('resolved 先于 waiting（乱序/重放）：无 notice 可改时不新建', () => {
    const tl = feed([
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation' } },
    ])
    expect(byKind(tl, 'notice')).toHaveLength(0)
    expect(tl.parts).toHaveLength(0)
  })

  it('⭐ 重放（历史 executionEvents）兼容：waiting→resolved 序列把 proposal part 翻 confirmed', () => {
    const tl = replayTimelineEvents([
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1' } },
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation' } },
    ] as never[])
    // 单一真相：propose 不再出 notice:waiting，resolved 翻 proposal part 终态（replay 末尾还
    // 可能追加回合摘要 notice，互不干扰）
    const proposals = byKind(tl, 'proposal')
    expect(proposals).toHaveLength(1)
    expect(proposals[0].status).toBe('confirmed')
    expect(byKind(tl, 'notice').filter((n) => n.id === 'notice:waiting')).toHaveLength(0)
  })

  it('⭐ 2026-11-04 确认（resolved→confirmed）即建产物卡：排在 proposal 之后、title 取 pendingNodeMeta', () => {
    const tl = feed([
      addNode('n1', 'image', '黑色狐狸精'),
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1', callId: 'c1' } },
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1', reason: 'answered' } },
    ])
    const proposals = byKind(tl, 'proposal')
    expect(proposals).toHaveLength(1)
    expect(proposals[0].status).toBe('confirmed')
    const arts = byKind(tl, 'artifact')
    expect(arts).toHaveLength(1)
    expect(arts[0].nodeId).toBe('n1')
    expect(arts[0].title).toBe('黑色狐狸精') // title 取自 pendingNodeMeta，不退化成「未命名」
    expect(arts[0].status).toBe('running') // 确认即启动生成
    // 顺序：proposal 在 artifact 之前（parts 顺序 = 事件到达顺序；卡天然排在 proposal 之后）
    expect(tl.parts.indexOf(proposals[0])).toBeLessThan(tl.parts.indexOf(arts[0]))
  })

  it('⭐ 2026-11-04 取消（resolved→aborted）不建产物卡', () => {
    const tl = feed([
      addNode('n1', 'image', '黑色狐狸精'),
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1', callId: 'c1' } },
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1', reason: 'aborted' } },
    ])
    expect(byKind(tl, 'proposal')[0].status).toBe('declined')
    expect(byKind(tl, 'artifact')).toHaveLength(0)
  })

  it('⭐ 2026-11-04 确认建卡后 node_status 更新既有卡（不重复建、进度拍生效）', () => {
    const tl = feed([
      addNode('n1', 'image', '黑色狐狸精'),
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1', callId: 'c1' } },
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1', reason: 'answered' } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'generation_progress', data: { nodeId: 'n1', elapsedMs: 5000 } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'http://img/fox.png' } },
    ])
    const arts = byKind(tl, 'artifact')
    expect(arts).toHaveLength(1) // 不重复建
    expect(arts[0].status).toBe('done')
    expect(arts[0].url).toBe('http://img/fox.png')
    expect(arts[0].progressElapsedMs).toBe(5000)
  })

  it('⭐ 2026-10-14 累积快照差分：存量 done.summary 带前文时按前缀差分出段增量，不再整段重复', () => {
    // 复刻生产实测形态：4 段 summary len 220/758/822/963，head 完全相同（累积快照）
    const seg1 = '用户想要图标库。'
    const seg2 = `${seg1}需要先查画布再建节点。`
    const seg3 = `${seg2}节点ID不对，重新操作。`
    const tl = feed([
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: seg1 } },
      { type: 'tool_call', data: { toolCallId: 't1', name: 'get_canvas_summary', args: {} } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: seg2 } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: seg3 } },
    ])
    const blocks = byKind(tl, 'thinking')
    expect(blocks).toHaveLength(3)
    expect(blocks[0].text).toBe(seg1)
    expect(blocks[1].text).toBe('需要先查画布再建节点。') // 差分增量，而非整段 seg2
    expect(blocks[2].text).toBe('节点ID不对，重新操作。')
  })

  it('⭐ Q1 流式思考（2026-10-14 对齐 WorkBuddy）：running 快照实时更新文本，done 权威替换不追加重', () => {
    const tl = feed([
      { type: 'thinking', data: { status: 'running' } },
      // 服务端节流透传的累积快照（transient 只影响落库，模型层照常消费）
      { type: 'thinking', data: { status: 'running', summary: '用户已选择' } },
      { type: 'thinking', data: { status: 'running', summary: '用户已选择风格，开始' } },
      { type: 'thinking', data: { status: 'done', summary: '用户已选择风格，开始生成' } },
    ])
    const blocks = byKind(tl, 'thinking')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].text).toBe('用户已选择风格，开始生成')
    expect(blocks[0].status).toBe('done')
  })

  it('⭐ 增量形态（服务端修复后）不受差分逻辑影响：done.summary 即段原文', () => {
    const tl = feed([
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: '第一段' } },
      { type: 'thinking', data: { status: 'running' } },
      { type: 'thinking', data: { status: 'done', summary: '第二段' } },
    ])
    const blocks = byKind(tl, 'thinking')
    expect(blocks).toHaveLength(2)
    expect(blocks[0].text).toBe('第一段')
    expect(blocks[1].text).toBe('第二段')
  })
})

describe('P2 — 落库 seq 排序 + 缩略图/失败态（设计 §5-P2）', () => {
  it('⭐ P2-3：事件带 seq 时按 seq 回放（数组被乱序/裁剪也能还原发生序）', () => {
    // 故意打乱数组顺序，但 seq 表达真实发生序：thinking → tool → text
    const scrambled = [
      { type: 'text_delta', data: { text: '收尾' }, seq: 3 },
      { type: 'thinking', data: { status: 'done', summary: '先想' }, seq: 1 },
      { type: 'tool_call', data: { toolCallId: 'x1', name: 'get_canvas_summary', args: {} }, seq: 2 },
    ]
    const tl = replayTimelineEvents(scrambled)
    // finalize 会追加末尾摘要 notice；取前三个 part 校验发生序
    expect(tl.parts.slice(0, 3).map((p) => p.kind)).toEqual(['thinking', 'tool', 'text'])
  })

  it('P2-3 兼容：老消息无 seq 时维持数组原序（不排序）', () => {
    const legacy = [
      { type: 'text_delta', data: { text: 'A' } },
      { type: 'thinking', data: { status: 'done', summary: 'B' } },
    ]
    const tl = replayTimelineEvents(legacy)
    expect(tl.parts[0].kind).toBe('text')
    expect(tl.parts[1].kind).toBe('thinking')
  })

  it('P2-1：artifact 状态机 pending → running → done（节点=产物，按 nodeId upsert 不新建）', () => {
    const tl = feed([
      addNode('n1', 'image', '赛博朋克猫'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://x/a.png' } },
    ])
    const arts = byKind(tl, 'artifact')
    expect(arts).toHaveLength(1) // upsert，不是三条
    expect(arts[0].status).toBe('done')
    expect(arts[0].nodeId).toBe('n1')
  })

  it('P2-1/D2：failed 产物带 errorText（供渲染层出内联重试入口）', () => {
    const tl = feed([
      addNode('n1', 'image', '失败案例'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'failed' } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art.status).toBe('failed')
    expect(art.errorText).toBeTruthy()
  })

  it('P2-2：一次回合多产物 ⇒ 多个 artifact part（各自独立状态）', () => {
    const tl = feed([
      addNode('n1', 'image', 'A'),
      addNode('n2', 'video', 'B'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://x/a.png' } },
      { type: 'node_status', data: { nodeId: 'n2', status: 'failed' } },
    ])
    const arts = byKind(tl, 'artifact')
    expect(arts).toHaveLength(2)
    expect(arts.find((a) => a.nodeId === 'n1')?.status).toBe('done')
    expect(arts.find((a) => a.nodeId === 'n2')?.status).toBe('failed')
  })

  it('P2/dense 无关性：dense 只是渲染层参数，不改 parts 语义（同事件序 ⇒ 同 kind 序）', () => {
    const events: TimelineEvent[] = [
      { type: 'thinking', data: { status: 'done', summary: 'x' } },
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://x/a.png' } },
    ]
    const tl = feed(events)
    // 模型层无 dense 概念 —— 断言其不存在于 TurnTimeline 形状里（回归锁：别把渲染态混入模型）
    // lastRawThinking：2026-10-14 累积快照差分游标（replay 内存态，不落库、不进事件契约）
    // pendingNodeMeta：2026-11-03 修复，add_node 暂存的节点创建元数据（同样内存态，不落库）
    expect(Object.keys(tl).sort()).toEqual(['lastRawThinking', 'parts', 'pendingNodeMeta', 'turnStartedAt'])
    expect(kinds(tl)).toEqual(['thinking', 'artifact'])
  })
})

describe('turnTimeline — 晚到生成状态回填（2026-10-17 产物体验补全）', () => {
  it('node_status done 携带 url ⇒ 直存 artifact part.url（缩略图不依赖画布节点查找）', () => {
    const tl = feed([
      addNode('n1', 'image', '海报'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://cdn/a.png' } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art.status).toBe('done')
    expect(art.url).toBe('https://cdn/a.png')
  })

  it('failed 态不把 url 存成媒体地址（url 沿用既有「错误文案」语义）', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'failed', url: '渠道超时' } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art.status).toBe('failed')
    expect(art.url).toBeUndefined()
    expect(art.errorText).toBe('渠道超时')
  })

  it('node_status 无前置 add_node 的占位 artifact 也带 url', () => {
    const tl = feed([
      { type: 'node_status', data: { nodeId: 'n9', status: 'done', url: 'https://cdn/b.png' } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art.status).toBe('done')
    expect(art.url).toBe('https://cdn/b.png')
  })

  it('⭐ 回合收束后回填翻 done：refreshTimelineSummary 原地刷新摘要 notice（产物计数 0→1）', () => {
    const tl = feed([addNode('n1')])
    finalizeTurnTimeline(tl)
    const summaryNotice = tl.parts.find(
      (p): p is Extract<TimelinePart, { kind: 'notice' }> => p.id === 'notice:turn-summary',
    )
    expect(summaryNotice, 'finalize 追加的摘要 notice 用稳定 id').toBeTruthy()
    expect(summaryNotice!.text, 'pending 不计入产物').not.toContain('已生成')

    // 轮询回填终态（产物晚于回合收束完成）⇒ 摘要随之补计
    applyTimelineEvent(tl, {
      type: 'node_status',
      data: { nodeId: 'n1', status: 'done', url: 'https://cdn/a.png' },
    })
    refreshTimelineSummary(tl)
    expect(summaryNotice!.text).toContain('已生成 1 个产物')
  })

  it('⭐ 产物口径（2026-10-17 用户裁定）：连线等画布过程动作不是产物，不进摘要统计', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://x/a.png' } },
      // 画布过程动作：连线（旧口径会被 canvas part 计数成「节点」）
      { type: 'canvas_action', data: { type: 'add_edge', payload: { id: 'e1', source: 'n1', target: 'n2' } } as never },
      { type: 'canvas_action', data: { type: 'set_viewport', payload: { viewport: { x: 0, y: 0, zoom: 1 } } } as never },
    ])
    finalizeTurnTimeline(tl)
    // 连线/视口仍作为过程行存在（时间线 = 过程视图），但摘要只数产物
    expect(byKind(tl, 'canvas')).toHaveLength(2)
    const summaryNotice = tl.parts.find(
      (p): p is Extract<TimelinePart, { kind: 'notice' }> => p.id === 'notice:turn-summary',
    )
    expect(summaryNotice!.text).toContain('已生成 1 个产物')
    expect(summaryNotice!.text).not.toContain('2 个产物')
    expect(summaryNotice!.text).not.toContain('节点')
  })

  it('refreshTimelineSummary 不动无关 notice：未收束 / 摘要 notice 不存在时静默跳过', () => {
    // 未收束：turnEndedAt 为空 ⇒ 不刷
    const live = feed([addNode('n1')])
    applyTimelineEvent(live, {
      type: 'node_status',
      data: { nodeId: 'n1', status: 'done', url: 'https://cdn/a.png' },
    })
    expect(() => refreshTimelineSummary(live)).not.toThrow()
    expect(live.parts.some((p) => p.kind === 'notice' && p.id === 'notice:turn-summary')).toBe(false)

    // 已收束但摘要 notice 缺席（summarize 为 null 的空回合）⇒ 不崩、不新增
    const empty = createTurnTimeline()
    finalizeTurnTimeline(empty)
    const count = empty.parts.length
    refreshTimelineSummary(empty)
    expect(empty.parts).toHaveLength(count)
  })

  it('finalize 的稳定 id 不冲突：proposal part id 与 notice:turn-summary 不撞（2026-10-28 单一真相）', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://x/a.png' } },
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1' } },
    ])
    finalizeTurnTimeline(tl)
    // 全部 part 的 id 全局唯一（杜绝「键不出现」纪律被撞穿）
    const allIds = tl.parts.map((p) => p.id)
    expect(new Set(allIds).size).toBe(allIds.length)
    // 摘要 notice 稳定 id 与 proposal part id 并存不冲突
    expect(allIds).toContain('notice:turn-summary')
    expect(allIds).toContain('proposal:n1')
  })
})

describe('generation_progress — run_* / propose 阻塞期活体进度（2026-10-18 上游对齐①）', () => {
  it('running 产物收进度拍 ⇒ progressElapsedMs 更新；终态后收拍不复活（status 守卫）', () => {
    const tl = feed([
      addNode('n1', 'image', '圣诞帽'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'generation_progress', data: { nodeId: 'n1', elapsedMs: 30_000 } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art.status).toBe('running')
    expect(art.progressElapsedMs).toBe(30_000)

    // 终态后到达的迟到进度拍：不回改 done 态、不写 progressElapsedMs
    applyTimelineEvent(tl, { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://cdn/a.png' } })
    applyTimelineEvent(tl, { type: 'generation_progress', data: { nodeId: 'n1', elapsedMs: 60_000 } })
    expect(art.status).toBe('done')
    expect(art.progressElapsedMs).toBe(30_000)
  })

  it('单调不减：晚到旧拍不回退新拍（SSE 重连补发/乱序防护）', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'generation_progress', data: { nodeId: 'n1', elapsedMs: 90_000 } },
      { type: 'generation_progress', data: { nodeId: 'n1', elapsedMs: 30_000 } },
    ])
    expect(byKind(tl, 'artifact')[0].progressElapsedMs).toBe(90_000)
  })

  it('无前置 add_node / 非 running 态 / 非法 elapsedMs ⇒ 静默忽略不建 part', () => {
    // 无 artifact：进度拍不新建 part（part 由 canvas_action/node_status 负责）
    const orphan = feed([{ type: 'generation_progress', data: { nodeId: 'ghost', elapsedMs: 1000 } }])
    expect(orphan.parts).toHaveLength(0)

    // pending 态（仅 add_node 暂存 meta、未开始生成）：不建 artifact、进度拍静默忽略
    const pending = feed([addNode('n2'), { type: 'generation_progress', data: { nodeId: 'n2', elapsedMs: 1000 } }])
    expect(byKind(pending, 'artifact')).toHaveLength(0)
    expect(pending.pendingNodeMeta['n2']).toBeTruthy()

    // 非法数值：NaN/负数/Infinity 不写
    const tl = feed([addNode('n3'), { type: 'node_status', data: { nodeId: 'n3', status: 'generating' } }])
    for (const bad of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
      applyTimelineEvent(tl, { type: 'generation_progress', data: { nodeId: 'n3', elapsedMs: bad } })
    }
    expect(byKind(tl, 'artifact')[0].progressElapsedMs).toBeUndefined()
  })

  it('进度拍不改变 parts 结构（活体显示专用，不新增不删除）', () => {
    const tl = feed([addNode('n1'), { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } }])
    const before = kinds(tl)
    applyTimelineEvent(tl, { type: 'generation_progress', data: { nodeId: 'n1', elapsedMs: 45_000 } })
    expect(kinds(tl)).toEqual(before)
  })
})

describe('ask_user — 题面收敛进时间线 question part（2026-10-28 根治规格）', () => {
  const askEvent: TimelineEvent = {
    type: 'ask_user',
    data: {
      callId: 'ask-1',
      title: '风格选择',
      questions: [
        {
          id: 'q1',
          question: '想要哪种风格？',
          options: [
            { label: '皮克斯', value: 'pixar' },
            { label: '写实', value: 'realistic' },
          ],
          multiSelect: false,
          allowOther: true,
        },
      ],
    },
  }

  it('ask_user 事件 ⇒ 单个 question part（题面/选项/多选透传，稳定 id）', () => {
    const tl = feed([askEvent])
    const qs = byKind(tl, 'question')
    expect(qs).toHaveLength(1)
    expect(qs[0].id).toBe('question:ask-1')
    expect(qs[0].status).toBe('pending_answer')
    expect(qs[0].callId).toBe('ask-1')
    expect(qs[0].title).toBe('风格选择')
    expect(qs[0].questions).toHaveLength(1)
    expect(qs[0].questions[0].options).toHaveLength(2)
    expect(qs[0].questions[0].multiSelect).toBe(false)
    expect(qs[0].questions[0].allowOther).toBe(true)
  })

  it('重复 ask_user（重放）⇒ upsert 同一 part，不追加（10-14「重复」反馈不回归）', () => {
    const tl = feed([askEvent, askEvent])
    expect(byKind(tl, 'question')).toHaveLength(1)
  })

  it('waiting_user{resolved} 把 question part 翻 answered（与 proposal 翻转同拍）', () => {
    const tl = feed([
      askEvent,
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'ask_user' } },
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'ask_user' } },
    ])
    const qs = byKind(tl, 'question')
    expect(qs).toHaveLength(1)
    expect(qs[0].status).toBe('answered')
    // ask 的 notice:waiting 兜底翻「已继续执行」（resolved 路径照旧更新已存在的 notice）
    const waiting = byKind(tl, 'notice').filter((n) => n.id === 'notice:waiting')
    expect(waiting).toHaveLength(1)
    expect(waiting[0].text).toBe('已继续执行')
    expect(waiting[0].tone).toBe('info')
  })

  it('ask 等待仍保留 notice:waiting 兜底（question part 之外的可读性线索不丢）', () => {
    const tl = feed([{ type: 'waiting_user', data: { status: 'waiting', toolName: 'ask_user', reason: '请选择风格' } }])
    const waiting = byKind(tl, 'notice').filter((n) => n.id === 'notice:waiting')
    expect(waiting).toHaveLength(1)
    expect(waiting[0].tone).toBe('warn')
  })

  it('callId 缺省 ⇒ 稳定 id 回落 question:ask（不炸、可 upsert）', () => {
    const tl = feed([
      { type: 'ask_user', data: { title: '无 callId', questions: [{ id: 'q1', question: '?', options: [] }] } },
      { type: 'ask_user', data: { title: '无 callId', questions: [{ id: 'q1', question: '?', options: [] }] } },
    ])
    const qs = byKind(tl, 'question')
    expect(qs).toHaveLength(1)
    expect(qs[0].id).toBe('question:ask')
  })
})

describe('waiting_user{resolved} reason → proposal 终态映射（2026-10-31 大章鱼回合防回归）', () => {
  function proposeTimeline(): TurnTimeline {
    return feed([{ type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', callId: 'c1', nodeId: 'n1' } }])
  }

  it('answered ⇒ confirmed（确认生成）', () => {
    const tl = proposeTimeline()
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1', reason: 'answered' } })
    expect(byKind(tl, 'proposal')[0].status).toBe('confirmed')
  })

  it('aborted ⇒ declined（用户显式取消，不得再显示「已确认」）', () => {
    const tl = proposeTimeline()
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1', reason: 'aborted' } })
    expect(byKind(tl, 'proposal')[0].status).toBe('declined')
  })

  it('timeout ⇒ expired（5 分钟自动取消）', () => {
    const tl = proposeTimeline()
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1', reason: 'timeout' } })
    expect(byKind(tl, 'proposal')[0].status).toBe('expired')
  })

  it('无 reason（老事件）⇒ 回落 confirmed（行为不回退）', () => {
    const tl = proposeTimeline()
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c1' } })
    expect(byKind(tl, 'proposal')[0].status).toBe('confirmed')
  })

  it('callId 匹配：同消息内两个 proposal part 时只翻匹配的那个', () => {
    const tl = feed([
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', callId: 'c1', nodeId: 'n1' } },
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', callId: 'c2', nodeId: 'n2' } },
    ])
    applyTimelineEvent(tl, { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', callId: 'c2', reason: 'aborted' } })
    const ps = byKind(tl, 'proposal')
    expect(ps.find((p) => p.callId === 'c1')?.status).toBe('pending_confirm')
    expect(ps.find((p) => p.callId === 'c2')?.status).toBe('declined')
  })
})

describe('2026-11-03 修复：add_node 延迟建卡（Q1 去重 / Q2+Q3 产物卡归位 / 创建节点工具行保留）', () => {
  // 真实 SSE 到达顺序：创建节点 tool_call/tool_result → add_node（暂存 meta，不急切建卡）
  // → 提议生成 waiting_user（proposal part）→ 用户确认/取消 → node_status 进入生成生命周期才建卡。
  function realFlow(extra: TimelineEvent[] = []): TurnTimeline {
    return feed([
      { type: 'tool_call', data: { toolCallId: 't1', name: 'upsert_media_node', args: { title: '蓝色狐狸' } } },
      { type: 'tool_result', data: { toolCallId: 't1', name: 'upsert_media_node', result: { status: 'ok' } } },
      addNode('n1', 'image', '蓝色狐狸'),
      { type: 'waiting_user', data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'n1', title: '提议生成' } },
      ...extra,
    ])
  }

  it('Q1：确认前不急切建 pending artifact ⇒ 时间线无重复「待确认」节点卡（只留 proposal）', () => {
    const tl = realFlow()
    expect(byKind(tl, 'artifact')).toHaveLength(0)
    expect(Object.keys(tl.pendingNodeMeta)).toContain('n1')
    expect(byKind(tl, 'proposal')).toHaveLength(1)
  })

  it('Q2：用户确认后 generating ⇒ 产物卡排到「提议生成」之后、且晚于创建节点工具行（不再错位顶到「新建节点」前）', () => {
    const tl = realFlow([{ type: 'node_status', data: { nodeId: 'n1', status: 'generating' } }])
    const toolIdx = tl.parts.findIndex((p) => p.kind === 'tool')
    const proposalIdx = tl.parts.findIndex((p) => p.kind === 'proposal')
    const artifactIdx = tl.parts.findIndex((p) => p.kind === 'artifact')
    expect(toolIdx).toBeGreaterThanOrEqual(0)
    expect(proposalIdx).toBeGreaterThan(toolIdx)
    expect(artifactIdx).toBeGreaterThan(proposalIdx)
    // 标题/类型来自 add_node 暂存的 meta，不退化成「未命名」
    const art = byKind(tl, 'artifact')[0]
    expect(art.title).toBe('蓝色狐狸')
    expect(art.nodeType).toBe('image')
  })

  it('Q3：completed 完成态产物卡同样排在「提议生成」之后', () => {
    const tl = realFlow([
      { type: 'node_status', data: { nodeId: 'n1', status: 'generating' } },
      { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://cdn/fox.png' } },
    ])
    const proposalIdx = tl.parts.findIndex((p) => p.kind === 'proposal')
    const artifactIdx = tl.parts.findIndex((p) => p.kind === 'artifact')
    expect(artifactIdx).toBeGreaterThan(proposalIdx)
    expect(byKind(tl, 'artifact')[0].status).toBe('done')
  })

  it('创建节点工具行保留（用户要求：框选「创建节点 · 蓝色狐狸」横条不收起，照常渲染）', () => {
    const tl = realFlow()
    const toolParts = byKind(tl, 'tool').filter((p) => p.toolName === 'upsert_media_node')
    expect(toolParts).toHaveLength(1)
    expect(toolParts[0].status).toBe('done')
  })

  it('用户取消（declined）：生成生命周期不启动 ⇒ 时间线始终无产物卡（无错位、无残留 pending 卡）', () => {
    const tl = realFlow([
      { type: 'waiting_user', data: { status: 'resolved', toolName: 'propose_generation', nodeId: 'n1', callId: 'n1', reason: 'aborted' } },
    ])
    expect(byKind(tl, 'artifact')).toHaveLength(0)
    expect(byKind(tl, 'proposal')[0].status).toBe('declined')
  })

  it('晚到回填兜底：node_status 用暂存 meta 建卡（backfillTimelineNodeStatus 路径与实时路径一致）', () => {
    // 模拟 useGenerationPolling 回填（无 tool_call 前缀的孤儿 node_status）也能命中 pendingNodeMeta
    const tl = realFlow()
    applyTimelineEvent(tl, { type: 'node_status', data: { nodeId: 'n1', status: 'done', url: 'https://cdn/fox.png' } })
    const arts = byKind(tl, 'artifact')
    expect(arts).toHaveLength(1)
    expect(arts[0].title).toBe('蓝色狐狸')
    expect(arts[0].status).toBe('done')
  })
})

describe('§14 结算段治理（2026-11-04 修订）', () => {
  const turnUsage = { inputTokens: 85000, cacheReadTokens: 500, outputTokens: 800, estimatedCredits: 7 }

  it('§14.4 主样本：turn_settled → 「已结算 -7 积分（文本 · agnes-2.5-flash）」；「共消耗」与渠道前缀不再出现', () => {
    const tl = feed([
      { type: 'turn_usage', data: turnUsage },
      { type: 'turn_settled', data: { holdId: 'h1', credits: 7, model: 'platform::agnes-2.5-flash' } },
    ])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    expect(last.kind).toBe('notice')
    if (last.kind === 'notice') {
      expect(last.text).toContain('已结算 -7 积分（文本 · agnes-2.5-flash）')
      expect(last.text).not.toContain('共消耗')
      expect(last.text).not.toContain('platform::')
    }
  })

  it('C9：degraded → 标注「按成本估算」；模型名缺 → 只留文本标注', () => {
    expect(composeSettledSegment({ credits: 5, degraded: true, model: 'platform::step-3.5-flash' })).toBe(
      '已结算 -5 积分（文本 · 按成本估算 · step-3.5-flash）',
    )
    expect(composeSettledSegment({ credits: 5 })).toBe('已结算 -5 积分（文本）')
  })

  it('C9 变异：released（预扣全退）不进结算段', () => {
    const tl = feed([
      { type: 'turn_usage', data: turnUsage },
      { type: 'turn_settled', data: { holdId: 'h1', credits: 7, released: true, model: 'platform::m' } },
    ])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    if (last.kind === 'notice') {
      expect(last.text).not.toContain('已结算')
    }
  })

  it('C10：单提议单产物 → 合并「已生成 1 张」，不再两段重复', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation', args: { n: 1 } } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'propose_generation', result: {} } },
      { type: 'turn_usage', data: { inputTokens: 100, outputTokens: 50 } },
    ])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    if (last.kind === 'notice') {
      expect(last.text).toContain('已生成 1 张')
      expect(last.text).not.toContain('个产物')
      expect(last.text).not.toContain('提议生成')
    }
  })

  it('C10 反例：产物数 ≠ 提议数（含非提议产物）→ 保留分项口径', () => {
    const tl = feed([
      addNode('n1'),
      { type: 'node_status', data: { nodeId: 'n1', status: 'done' } },
      addNode('n2', 'text', '一段文案'),
      { type: 'node_status', data: { nodeId: 'n2', status: 'done' } },
      { type: 'tool_call', data: { toolCallId: 'c1', name: 'propose_generation', args: { n: 1 } } },
      { type: 'tool_result', data: { toolCallId: 'c1', name: 'propose_generation', result: {} } },
      { type: 'turn_usage', data: { inputTokens: 100, outputTokens: 50 } },
    ])
    finalizeTurnTimeline(tl)
    const last = tl.parts[tl.parts.length - 1]
    if (last.kind === 'notice') {
      expect(last.text).toContain('已生成 2 个产物')
      expect(last.text).toContain('提议生成 1 张')
    }
  })

  it('C7：同一笔 turn_settled 喂两个渲染面，词族一致（均已结算 / 均含展示名）', async () => {
    const { turnSettledText } = await import('@/components/agent/executionTraceReducer')
    const settled = { credits: 7, model: 'platform::agnes-2.5-flash' }
    const summarySegment = composeSettledSegment(settled)
    // 纪律：mock 不用 as never（CI tsc 会因窄化报 TS2339）——按入参类型显式双跳
    const traceState = { steps: [], collapsed: false, turnStartedAt: 0, settled } as unknown as Parameters<
      typeof turnSettledText
    >[0]
    const traceText = turnSettledText(traceState)
    expect(summarySegment.startsWith('已结算 -7 积分')).toBe(true)
    expect(traceText!.startsWith('已结算 -7 积分')).toBe(true)
    // 两表面模型名口径一致：同为展示名（剥前缀），且都无渠道前缀
    expect(summarySegment).toContain('agnes-2.5-flash')
    expect(traceText).toContain('agnes-2.5-flash')
    expect(summarySegment.includes('::')).toBe(false)
    expect(traceText!.includes('::')).toBe(false)
  })
})

// ---- P1-2（spec 2026-11-11-propose-plan-visibility-design.md D4）：plan_proposed → plan part ----
describe('plan_proposed → plan part（方案一等公民，对话流持久存档）', () => {
  const planEvent = (callId?: string): TimelineEvent => ({
    type: 'plan_proposed',
    data: {
      ...(callId ? { callId } : {}),
      summary: '三步制作 Codex 知识教学视频（脚本→封面→成片）',
      explanation: '先脚本确保内容准确，再封面吸引点击，最后成片交付',
      steps: [
        { content: '编写教学脚本大纲' },
        { content: '创建视频封面图', activeForm: '正在创建封面图' },
        { content: '生成教学视频正文' },
      ],
    },
  })

  it('plan_proposed ⇒ 出 plan part（summary/explanation/steps 全透传）', () => {
    const tl = feed([
      { type: 'thinking', data: { status: 'done', summary: '想方案' } },
      planEvent('c9'),
      { type: 'ask_user', data: { callId: 'c9', title: 't', questions: [{ id: 'plan_confirm', question: '三步制作 Codex 教学视频', options: [{ label: '开始执行', value: 'execute' }] }] } },
    ])
    expect(kinds(tl)).toEqual(['thinking', 'plan', 'question'])
    const plan = byKind(tl, 'plan')[0]
    expect(plan.summary).toContain('三步制作 Codex')
    expect(plan.explanation).toContain('先脚本')
    expect(plan.steps).toHaveLength(3)
    expect(plan.status).toBe('proposed')
    expect(plan.callId).toBe('c9')
  })

  it('part id 稳定：带 callId ⇒ `plan:<callId>`（重放双跑 id 不漂移，part 稳定性纪律）', () => {
    const a = replayTimelineEvents([planEvent('c9') as unknown as { type: string; data: unknown }])
    const b = replayTimelineEvents([planEvent('c9') as unknown as { type: string; data: unknown }])
    expect(a.parts[0].id).toBe('plan:c9')
    expect(b.parts[0].id).toBe('plan:c9')
  })

  it('无 callId ⇒ nextPartId 兜底 id（仅 live 内存态退化路径；重放恒带 callId ⇒ 稳定 id）', () => {
    const tl = feed([planEvent()])
    const plan = byKind(tl, 'plan')[0]
    expect(plan.id).toMatch(/^plan[-:]/)
    expect(plan.callId).toBeUndefined()
  })

  it('refine 后再提案 = 对话流独立一步 ⇒ 两个 plan part（不 upsert 合并）', () => {
    const tl = feed([planEvent('c1'), planEvent('c2')])
    expect(byKind(tl, 'plan')).toHaveLength(2)
    expect(byKind(tl, 'plan')[0].id).toBe('plan:c1')
    expect(byKind(tl, 'plan')[1].id).toBe('plan:c2')
  })

  it('重放：plan_proposed 随 executionEvents 进 replayTimelineEvents ⇒ plan part 重建（刷新/重连后方案仍可见）', () => {
    const tl = replayTimelineEvents([
      { type: 'text', data: { text: '先说说方案思路' } },
      planEvent('c9') as unknown as { type: string; data: unknown },
      { type: 'canvas_command', data: { type: 'ask_user', callId: 'c9', questions: [{ id: 'plan_confirm', question: 'q', options: [] }] } },
    ] as never)
    expect(byKind(tl, 'plan')).toHaveLength(1)
    expect(byKind(tl, 'plan')[0].steps).toHaveLength(3)
  })
})

// ⭐ G-5 D-12：`awaiting_action`（系统零动作、等你手动处理）在 artifact 卡里
//   不得落 else ⇒ 'done'（假「完成」）。与 `needs_user` 同类 ⇒ 'failed'（不会自己好）。
describe('turnTimeline · G-5 awaiting_action 不得被翻成完成', () => {
  it('task_list 带 nodeId 的 awaiting_action 项 ⇒ artifact.status = failed（非 done）', () => {
    const tl = feed([
      { type: 'task_list', data: { items: [
        { id: 'dexec:generate', title: '生成素材', status: 'awaiting_action', nodeId: 'n1' },
      ] } },
    ])
    const art = byKind(tl, 'artifact')[0]
    expect(art).toBeDefined()
    expect(art.status).toBe('failed')
  })

  it('task_update 的 awaiting_action 项同样不落 done（与 task_list 同口径）', () => {
    const tl = feed([
      { type: 'task_update', data: { id: 'dexec:generate', status: 'awaiting_action', title: '生成素材', nodeId: 'n2' } },
    ])
    expect(byKind(tl, 'artifact')[0]?.status).toBe('failed')
  })
})
