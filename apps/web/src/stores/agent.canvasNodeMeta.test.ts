import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { CanvasAction } from '@lnkpi/shared'
import type { TimelinePart } from '@/components/agent/turnTimeline'
import { useAgentStore } from './agent'

/**
 * registerCanvasNodeMeta + correctTimelineNodeMeta（2026-12-31 跨回合 propose
 * 产物卡错显修复的 store 接线）回归锁。
 *
 * 生产实证（cmxn9xy7e03ygo201htky3u76）：节点建于 A 回合、B 回合确认 ⇒ B 建卡
 * pendingNodeMeta 落空 ⇒ 兜底 image/未命名。store 侧职责：
 * ① 注册表接画布快照（reconcileFromNodes 喂入）→ 建卡取值链第二段；
 * ② 纠偏回填按「持有该 nodeId artifact part」归属，历史重放/存量卡自愈。
 */

const addNode = (id: string, nodeType = 'image', title = '开场视频'): CanvasAction =>
  ({
    type: 'add_node',
    payload: { id, nodeType, data: { title } },
  }) as CanvasAction

function assistantMessages(store: ReturnType<typeof useAgentStore>) {
  return store.messages.filter((m) => m.role === 'assistant')
}

function artifactOf(
  store: ReturnType<typeof useAgentStore>,
  turnIdx: number,
  nodeId: string,
) {
  const turn = assistantMessages(store)[turnIdx]
  return turn?.timeline?.parts.find(
    (p): p is Extract<TimelinePart, { kind: 'artifact' }> =>
      p.kind === 'artifact' && p.nodeId === nodeId,
  )
}

describe('agent store — registerCanvasNodeMeta（画布实况注册表）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('登记结构化字段（type/title）⇒ 跨回合确认建卡经取值链命中真实类型与标题', () => {
    const store = useAgentStore()
    // A 回合：agent add_node 建视频节点（pendingNodeMeta 只在本回合时间线）
    store.startAssistantMessage()
    store.addCanvasAction(addNode('v1', 'video', '屎壳郎滚球 10s'))
    store.finishStreaming()

    // B 回合：用户改完分镜重新 propose，本回合没有任何 add_node
    store.startAssistantMessage()
    store.feedTimeline({
      type: 'waiting_user',
      data: {
        status: 'waiting',
        toolName: 'propose_generation',
        nodeId: 'v1',
        callId: 'c-cross',
        title: '提议生成 · 1个节点',
      },
    } as never)
    // 画布快照先到（CanvasPage → rail → store 注册表）
    store.registerCanvasNodeMeta([
      { id: 'v1', type: 'video', data: { title: '屎壳郎滚球 10s', status: 'pending' } },
    ])
    store.feedTimeline({
      type: 'waiting_user',
      data: { status: 'resolved', reason: 'answered', callId: 'c-cross' },
    } as never)

    const part = artifactOf(store, 1, 'v1')
    expect(part, 'B 回合确认即建卡').toBeTruthy()
    expect(part!.nodeType, '跨回合命中实况 ⇒ video').toBe('video')
    expect(part!.title, '跨回合命中实况 ⇒ 真实标题').toBe('屎壳郎滚球 10s')
  })

  it('注册表未登记（lookup 落空）⇒ 兜底 unknown/产物（不再冒充 image/未命名）', () => {
    const store = useAgentStore()
    store.startAssistantMessage()
    store.feedTimeline({
      type: 'waiting_user',
      data: { status: 'waiting', toolName: 'propose_generation', nodeId: 'g1', callId: 'c1' },
    } as never)
    store.feedTimeline({
      type: 'waiting_user',
      data: { status: 'resolved', reason: 'answered', callId: 'c1' },
    } as never)
    const part = artifactOf(store, 0, 'g1')
    expect(part!.nodeType).toBe('unknown')
    expect(part!.title).toBe('产物')
  })

  it('画布节点无标题 ⇒ 注册表按统一命名规则给类型默认名 / prompt 摘要（不再让下游落「未命名」）', () => {
    const store = useAgentStore()
    store.registerCanvasNodeMeta([
      { id: 'a1', type: 'audio', data: { prompt: '' } },
      { id: 'v1', type: 'video', data: { prompt: '一只屎壳郎在夕阳下滚球' } },
      { id: 'i1', type: 'image', data: { title: '主视觉', label: '旧label' } },
      { id: 'x1', type: 'mystery', data: {} },
    ])
    expect(store.messages.length).toBe(0)
    // 通过真实建卡路径验证注册表产出（lookup 第二段）
    store.startAssistantMessage()
    for (const [nodeId, nodeType] of [
      ['a1', 'audio'],
      ['v1', 'video'],
      ['i1', 'image'],
      ['x1', 'mystery'],
    ] as const) {
      store.feedTimeline({
        type: 'waiting_user',
        data: { status: 'waiting', toolName: 'propose_generation', nodeId, callId: `c-${nodeId}` },
      } as never)
      store.feedTimeline({
        type: 'waiting_user',
        data: { status: 'resolved', reason: 'answered', callId: `c-${nodeId}` },
      } as never)
      expect(artifactOf(store, 0, nodeId)!.nodeType).toBe(nodeType)
    }
    expect(artifactOf(store, 0, 'a1')!.title).toBe('音频')
    expect(artifactOf(store, 0, 'v1')!.title).toBe('一只屎壳郎在夕阳下滚球')
    expect(artifactOf(store, 0, 'i1')!.title).toBe('主视觉')
    expect(artifactOf(store, 0, 'x1')!.title).toBe('产物')
  })

  it('重复登记幂等 upsert；非法入参静默忽略', () => {
    const store = useAgentStore()
    store.registerCanvasNodeMeta([{ id: 'n1', type: 'image', data: { title: 'A' } }])
    store.registerCanvasNodeMeta([{ id: 'n1', type: 'video', data: { title: 'B' } }])
    store.registerCanvasNodeMeta([{ id: '', type: 'video' } as never])
    store.registerCanvasNodeMeta([{ id: 'n2' }])
    expect(() => store.registerCanvasNodeMeta([])).not.toThrow()
  })
})

describe('agent store — correctTimelineNodeMeta（纠偏回填）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('⭐ 存量错卡自愈：image/未命名 ⇒ video/真实标题；归属持有该 nodeId 的回合', () => {
    const store = useAgentStore()
    // 模拟历史重放建出的错卡（A 回合持有 artifact part，meta 是旧兜底值）
    store.startAssistantMessage()
    store.addCanvasAction(addNode('v1', 'image', '未命名'))
    store.feedTimeline({
      type: 'node_status',
      data: { nodeId: 'v1', status: 'done', url: 'https://cdn/v.mp4' },
    } as never)
    store.finishStreaming()
    expect(artifactOf(store, 0, 'v1')!.nodeType).toBe('image')

    // 画布快照到达：实况是视频
    store.correctTimelineNodeMeta({ nodeId: 'v1', nodeType: 'video', title: '屎壳郎滚球 10s' })
    const part = artifactOf(store, 0, 'v1')!
    expect(part.nodeType).toBe('video')
    expect(part.title).toBe('屎壳郎滚球 10s')
    expect(part.url, '纠偏不动状态/url').toBe('https://cdn/v.mp4')
  })

  it('与实况一致 ⇒ 零改动（幂等，不重排 parts）', () => {
    const store = useAgentStore()
    store.startAssistantMessage()
    store.addCanvasAction(addNode('v1', 'video', '已正确'))
    store.feedTimeline({
      type: 'node_status',
      data: { nodeId: 'v1', status: 'done', url: 'https://cdn/v.mp4' },
    } as never)
    store.finishStreaming()
    const turn = assistantMessages(store)[0]
    const before = JSON.stringify(turn.timeline)
    store.correctTimelineNodeMeta({ nodeId: 'v1', nodeType: 'video', title: '已正确' })
    expect(JSON.stringify(turn.timeline)).toBe(before)
  })

  it('查无 part ⇒ 不伪造；字段全缺 ⇒ 静默忽略', () => {
    const store = useAgentStore()
    store.startAssistantMessage()
    store.addCanvasAction(addNode('n1'))
    store.finishStreaming()
    const before = JSON.stringify(assistantMessages(store)[0]!.timeline)
    store.correctTimelineNodeMeta({ nodeId: 'ghost', nodeType: 'video' })
    store.correctTimelineNodeMeta({ nodeId: 'n1' })
    store.correctTimelineNodeMeta({ nodeId: '' })
    expect(JSON.stringify(assistantMessages(store)[0]!.timeline)).toBe(before)
  })

  it('不污染更新回合：纠偏只命中持有该 nodeId 的旧回合', () => {
    const store = useAgentStore()
    store.startAssistantMessage()
    store.addCanvasAction(addNode('v1', 'image', '未命名'))
    store.feedTimeline({
      type: 'node_status',
      data: { nodeId: 'v1', status: 'done' },
    } as never)
    store.finishStreaming()
    store.startAssistantMessage()
    store.correctTimelineNodeMeta({ nodeId: 'v1', nodeType: 'video', title: '纠偏' })
    expect(artifactOf(store, 0, 'v1')!.nodeType).toBe('video')
    expect(assistantMessages(store)[1]!.timeline, '新回合零污染').toBeUndefined()
  })
})
