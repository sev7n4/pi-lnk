import { describe, it, expect } from 'vitest'
import {
  applyTimelineEvent,
  createTurnTimeline,
  replayTimelineEvents,
  resolveArtifactNodeMeta,
  type TimelineEvent,
  type TimelinePart,
  type TurnTimeline,
} from '@/components/agent/turnTimeline'

/**
 * 跨回合 propose 产物卡 meta 取值链 + 纠偏事件回归锁（2026-12-31）。
 *
 * 生产实证（cmxn9xy7e03ygo201htky3u76「屎壳郎滚球 10s」视频产物卡错显「未命名/图片」）：
 * `pendingNodeMeta` 按消息（按回合）隔离 —— 节点建于 A 回合、在 B 回合确认生成时，
 * B 的时间线查无此节点 ⇒ 建卡兜底 `nodeType:'image'` + `title:'未命名'` ⇒
 * 长条卡按 image 渲染 `<img src=mp4>` 必加载失败 ⇒ 回退通用图片图标。
 * 修法 = 建卡取值链 ①pendingNodeMeta → ②画布节点实况（nodeMetaLookup，store 注册表）
 * → ③结构兜底；另有 node_meta_correct 纠偏事件作历史重放/存量卡的自愈通道。
 */

const addNode = (id: string, nodeType = 'image', title = '三国英雄照片'): TimelineEvent => ({
  type: 'canvas_action',
  data: { type: 'add_node', payload: { id, nodeType, data: { title } } } as never,
})

/** propose 确认（waiting_user resolved answered）——跨回合场景下本回合无 add_node。 */
const proposeResolved = (nodeId: string, callId = 'c-cross'): TimelineEvent[] => [
  {
    type: 'waiting_user',
    data: {
      status: 'waiting',
      toolName: 'propose_generation',
      nodeId,
      callId,
      title: '提议生成 · 1个节点',
    },
  },
  { type: 'waiting_user', data: { status: 'resolved', reason: 'answered', callId } },
]

function artifactOf(tl: TurnTimeline, nodeId: string) {
  return tl.parts.find(
    (p): p is Extract<TimelinePart, { kind: 'artifact' }> =>
      p.kind === 'artifact' && p.nodeId === nodeId,
  )
}

describe('turnTimeline — 跨回合 propose 建卡 meta 取值链（resolveArtifactNodeMeta）', () => {
  it('⭐ 跨回合：本回合无 add_node，nodeMetaLookup 命中画布实况 ⇒ 卡 = video + 真实标题', () => {
    const tl = createTurnTimeline()
    // 关键注入：画布节点实况（生产形态 = store 注册表经 reconcileFromNodes 快照喂入）
    tl.nodeMetaLookup = (id) =>
      id === 'video-1' ? { nodeType: 'video', title: '屎壳郎滚球 10s' } : undefined

    applyTimelineEvent(tl, {
      type: 'waiting_user',
      data: {
        status: 'waiting',
        toolName: 'propose_generation',
        nodeId: 'video-1',
        callId: 'c-cross',
        title: '提议生成 · 1个节点',
      },
    })
    applyTimelineEvent(tl, {
      type: 'waiting_user',
      data: { status: 'resolved', reason: 'answered', callId: 'c-cross' },
    })

    const part = artifactOf(tl, 'video-1')
    expect(part, '确认即建卡（2026-11-04 语义不变）').toBeTruthy()
    expect(part!.nodeType, '类型来自画布实况 ⇒ 视频（不再错标 image）').toBe('video')
    expect(part!.title, '标题来自画布实况（不再「未命名」）').toBe('屎壳郎滚球 10s')
    expect(part!.status).toBe('running')
  })

  it('lookup 落空（节点已删/未注入）⇒ 兜底 unknown/产物，不再冒充 image/未命名', () => {
    const tl = createTurnTimeline()
    for (const e of proposeResolved('ghost')) applyTimelineEvent(tl, e)
    const part = artifactOf(tl, 'ghost')
    expect(part!.nodeType, '未知类型不冒充 image（避免假图片图标 + <img> 渲染失败）').toBe('unknown')
    expect(part!.title, '缺省标题回落中性「产物」').toBe('产物')
  })

  it('同回合暂存（pendingNodeMeta）优先于 lookup —— 现行为零回归', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = () => ({ nodeType: 'video', title: '画布实况标题' })
    applyTimelineEvent(tl, addNode('n1', 'audio', '同回合音频'))
    for (const e of proposeResolved('n1', 'c-same')) applyTimelineEvent(tl, e)
    const part = artifactOf(tl, 'n1')
    expect(part!.nodeType).toBe('audio')
    expect(part!.title).toBe('同回合音频')
  })

  it('lookup 只给 title 不给 nodeType ⇒ 类型兜底 unknown（不冒充 image），标题取实况', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = () => ({ title: '只有标题' })
    const meta = resolveArtifactNodeMeta(tl, 'n-x')
    expect(meta.nodeType).toBe('unknown')
    expect(meta.title).toBe('只有标题')
  })

  it('lookup 命中但节点无标题 ⇒ 回落类型默认名（不出现「未命名」）', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = () => ({ nodeType: 'audio' })
    expect(resolveArtifactNodeMeta(tl, 'a-empty')).toEqual({ nodeType: 'audio', title: '音频' })

    tl.nodeMetaLookup = () => ({ nodeType: 'image', title: '标题优先' })
    expect(resolveArtifactNodeMeta(tl, 'i-named')).toEqual({
      nodeType: 'image',
      title: '标题优先',
    })
  })

  it('add_node 缺 nodeType / 标题 ⇒ 暂存 unknown/产物 或类型默认名（不落 image/未命名）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, {
      type: 'canvas_action',
      data: { type: 'add_node', payload: { id: 'bare' } } as never,
    })
    expect(tl.pendingNodeMeta['bare']).toEqual({ nodeType: 'unknown', title: '产物' })
    applyTimelineEvent(tl, {
      type: 'canvas_action',
      data: {
        type: 'add_node',
        payload: { id: 'audio-bare', nodeType: 'audio', data: { prompt: '一段很长的提示词摘要用来兜底标题' } },
      } as never,
    })
    const staged = tl.pendingNodeMeta['audio-bare']
    expect(staged.nodeType).toBe('audio')
    expect(staged.title).toBe('一段很长的提示词摘要用来兜底标题'.slice(0, 20))
  })

  it('node_status 早到兜底建卡路径：同链回落画布实况（跨回合同族风险）', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = (id) => (id === 'v2' ? { nodeType: 'video', title: '早到视频' } : undefined)
    applyTimelineEvent(tl, {
      type: 'node_status',
      data: { nodeId: 'v2', status: 'done', url: 'https://cdn/v.mp4' },
    })
    const part = artifactOf(tl, 'v2')
    expect(part).toBeTruthy()
    expect(part!.nodeType).toBe('video')
    expect(part!.title).toBe('早到视频')
  })

  it('重放路径：replayTimelineEvents 透传 nodeMetaLookup ⇒ 历史回合建卡同样命中实况', () => {
    // 模拟生产落库形态：本消息 executionEvents 只有 waiting 对，无 add_node（在先前行）。
    const events = [
      {
        type: 'waiting_user',
        data: {
          status: 'waiting',
          toolName: 'propose_generation',
          nodeId: 'video-1',
          callId: 'c-cross',
        },
        gSeq: 1,
      },
      {
        type: 'waiting_user',
        data: { status: 'resolved', reason: 'answered', callId: 'c-cross' },
        gSeq: 2,
      },
    ]
    const tl = replayTimelineEvents(events as never, '正文', {
      nodeMetaLookup: (id) => (id === 'video-1' ? { nodeType: 'video', title: '重放标题' } : undefined),
    })
    const part = artifactOf(tl, 'video-1')
    expect(part).toBeTruthy()
    expect(part!.nodeType).toBe('video')
    expect(part!.title).toBe('重放标题')
  })

  it('实况标题超 20 字符 ⇒ 与 add_node 暂存口径一致截断', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = () => ({ nodeType: 'text', title: '这是一个超过二十个字符的标题需要被截断处理掉尾部' })
    for (const e of proposeResolved('t1', 'c-t')) applyTimelineEvent(tl, e)
    expect(artifactOf(tl, 't1')!.title.length).toBeLessThanOrEqual(20)
  })
})

describe('turnTimeline — node_meta_correct 纠偏事件（自愈通道）', () => {
  it('既有 image 卡被纠为 video + 真实标题（存量/重放兜底错的修复）', () => {
    const tl = createTurnTimeline()
    for (const e of proposeResolved('video-1')) applyTimelineEvent(tl, e)
    expect(artifactOf(tl, 'video-1')!.nodeType).toBe('unknown')

    applyTimelineEvent(tl, {
      type: 'node_meta_correct',
      data: { nodeId: 'video-1', nodeType: 'video', title: '屎壳郎滚球 10s' },
    })
    const part = artifactOf(tl, 'video-1')!
    expect(part.nodeType).toBe('video')
    expect(part.title).toBe('屎壳郎滚球 10s')
  })

  it('查无 part ⇒ 不伪造新卡（N4）；无 part 的 timeline 零变化', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, {
      type: 'node_meta_correct',
      data: { nodeId: 'ghost', nodeType: 'video', title: '幽灵' },
    })
    expect(tl.parts.length).toBe(0)
  })

  it('字段缺省＝不纠该字段；与实况一致再纠一次仍幂等（parts 快照零变化）', () => {
    const tl = createTurnTimeline()
    for (const e of proposeResolved('video-1')) applyTimelineEvent(tl, e)
    applyTimelineEvent(tl, {
      type: 'node_meta_correct',
      data: { nodeId: 'video-1', nodeType: 'video' },
    })
    expect(artifactOf(tl, 'video-1')!.nodeType).toBe('video')
    expect(artifactOf(tl, 'video-1')!.title, '只纠类型不纠标题：标题保持占位「产物」').toBe('产物')

    applyTimelineEvent(tl, {
      type: 'node_meta_correct',
      data: { nodeId: 'video-1', nodeType: 'video', title: '屎壳郎滚球 10s' },
    })
    expect(artifactOf(tl, 'video-1')!.title).toBe('屎壳郎滚球 10s')
    const before = JSON.stringify(tl.parts)
    applyTimelineEvent(tl, {
      type: 'node_meta_correct',
      data: { nodeId: 'video-1', nodeType: 'video', title: '屎壳郎滚球 10s' },
    })
    expect(JSON.stringify(tl.parts), '重复纠偏零变化（幂等）').toBe(before)
  })

  it('空串/空白标题不纠（防把合法标题洗成空）', () => {
    const tl = createTurnTimeline()
    applyTimelineEvent(tl, addNode('n1', 'image', '合法标题'))
    // deferred 建卡：先走确认点建出 part（暂存 meta ⇒ title=合法标题）
    for (const e of proposeResolved('n1', 'c-blank')) applyTimelineEvent(tl, e)
    expect(artifactOf(tl, 'n1')!.title).toBe('合法标题')
    applyTimelineEvent(tl, { type: 'node_meta_correct', data: { nodeId: 'n1', title: '   ' } })
    expect(artifactOf(tl, 'n1')!.title).toBe('合法标题')
  })
})


describe('turnTimeline — task_update / task_list 建卡走统一取值链（不再硬编码 image）', () => {
  it('带 nodeId 的 task_update：类型来自画布实况（video），标题优先真实节点名', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = (id) =>
      id === 'v-task' ? { nodeType: 'video', title: '屎壳郎滚球 10s' } : undefined
    applyTimelineEvent(tl, {
      type: 'task_update',
      data: { id: 't1', title: '生成素材', status: 'running', nodeId: 'v-task' },
    })
    const part = artifactOf(tl, 'v-task')!
    expect(part.nodeType, '⛔ 不再硬编码 image').toBe('video')
    expect(part.title, '真实节点名优先于任务项标题').toBe('屎壳郎滚球 10s')
    expect(part.status).toBe('running')
  })

  it('task_list 带 nodeId 项：无画布实况 ⇒ unknown + 任务项标题兜底；有实况 ⇒ 用实况类型', () => {
    const tl = createTurnTimeline()
    tl.nodeMetaLookup = (id) =>
      id === 'a-task' ? { nodeType: 'audio', title: '音频' } : undefined
    applyTimelineEvent(tl, {
      type: 'task_list',
      data: {
        items: [
          { id: 't1', title: '生成音频', status: 'running', nodeId: 'a-task' },
          { id: 't2', title: '生成配乐', status: 'running', nodeId: 'orphan-task' },
        ],
      },
    })
    const audioPart = artifactOf(tl, 'a-task')!
    expect(audioPart.nodeType).toBe('audio')
    expect(audioPart.title, '实况标题为类型占位名 ⇒ 采用更具体的任务项标题').toBe('生成音频')
    const orphanPart = artifactOf(tl, 'orphan-task')!
    expect(orphanPart.nodeType, '查无实况不冒充 image').toBe('unknown')
    expect(orphanPart.title).toBe('生成配乐')
  })
})
