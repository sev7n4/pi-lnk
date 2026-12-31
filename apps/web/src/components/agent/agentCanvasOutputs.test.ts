/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import type { ExecutionStep } from './executionTraceReducer'
import {
  buildCanvasOutputs,
  canvasOutputsForMessage,
  parseLinkedOutputsFromToolCalls,
  resolveMessageOutputs,
  shouldCollapseOutputs,
  truncateTitle,
  visibleOutputCount,
} from './agentCanvasOutputs'

describe('buildCanvasOutputs', () => {
  it('dedupes by nodeId preferring latest status', () => {
    const traceSteps: ExecutionStep[] = [
      {
        id: 's1',
        kind: 'node_gen',
        label: '主图',
        status: 'done',
        meta: { nodeId: 'n1' },
      },
    ]
    const out = buildCanvasOutputs({
      traceSteps,
      taskItems: [{ nodeId: 'n1', title: '主图', status: 'running' }],
    })
    expect(out).toHaveLength(1)
    expect(out[0].status).toBe('running')
  })

  it('merges trace and task items for distinct nodeIds', () => {
    const out = buildCanvasOutputs({
      traceSteps: [
        {
          id: 's1',
          kind: 'canvas',
          label: '添加图片节点「主图」',
          status: 'done',
          meta: { nodeId: 'n1' },
        },
      ],
      taskItems: [{ nodeId: 'n2', title: '详情头图', status: 'running' }],
    })
    expect(out).toHaveLength(2)
    expect(out.map((o) => o.nodeId).sort()).toEqual(['n1', 'n2'])
  })

  it('⭐ 产物口径（2026-10-17 用户裁定）：连线/移除/视口等画布过程动作不是产物', () => {
    // add_edge 的 canvas step 带 meta.nodeId（payload.id），旧实现会把它映射成产物卡片
    const out = buildCanvasOutputs({
      traceSteps: [
        {
          id: 's1',
          kind: 'canvas',
          label: '添加视频节点「开场」',
          status: 'done',
          meta: { nodeId: 'n1' },
        },
        { id: 's2', kind: 'canvas', label: '连接画布节点', status: 'done', meta: { nodeId: 'e1' } },
        { id: 's3', kind: 'canvas', label: '移除连线', status: 'done', meta: { nodeId: 'e2' } },
        { id: 's4', kind: 'canvas', label: '调整画布视图', status: 'done' },
        { id: 's5', kind: 'canvas', label: '更新节点「开场」', status: 'done', meta: { nodeId: 'n1' } },
      ],
    })
    expect(out).toHaveLength(1)
    expect(out[0].nodeId).toBe('n1')
    expect(out[0].nodeType).toBe('video')
  })
})

describe('shouldCollapseOutputs', () => {
  it('collapse threshold is 5', () => {
    expect(shouldCollapseOutputs(5)).toBe(false)
    expect(shouldCollapseOutputs(6)).toBe(true)
  })

  it('shows 5 items when collapsed', () => {
    expect(visibleOutputCount(6, false)).toBe(5)
    expect(visibleOutputCount(6, true)).toBe(6)
  })
})

describe('truncateTitle', () => {
  it('truncates long titles to 20 chars', () => {
    const long = '一二三四五六七八九十一二三四五六七八九十一'
    expect(truncateTitle(long)).toBe('一二三四五六七八九十一二三四五六七八九十…')
  })
})

describe('parseLinkedOutputsFromToolCalls', () => {
  it('parses add_node canvas actions', () => {
    const out = parseLinkedOutputsFromToolCalls([
      {
        type: 'add_node',
        payload: {
          id: 'img-1',
          nodeType: 'image',
          data: { title: '主图 Banner' },
          position: { x: 0, y: 0 },
        },
      },
      {
        type: 'add_edge',
        payload: { id: 'e1', source: 'a', target: 'b' },
      },
    ])
    expect(out).toEqual([
      {
        nodeId: 'img-1',
        title: '主图 Banner',
        nodeType: 'image',
        status: 'done',
      },
    ])
  })

  it('缺 nodeType / 标题 ⇒ 默认 unknown + 类型名/产物（不落 image/未命名）', () => {
    const out = parseLinkedOutputsFromToolCalls([
      { type: 'add_node', payload: { id: 'bare', data: { prompt: '一段提示词' } } },
      { type: 'add_node', payload: { id: 'empty' } },
      { type: 'add_node', payload: { id: 'audio-1', nodeType: 'audio', data: {} } },
    ])
    expect(out).toEqual([
      { nodeId: 'bare', title: '一段提示词', nodeType: 'unknown', status: 'done' },
      { nodeId: 'empty', title: '产物', nodeType: 'unknown', status: 'done' },
      { nodeId: 'audio-1', title: '音频', nodeType: 'audio', status: 'done' },
    ])
  })

  it('parses persisted JSON string toolCalls', () => {
    const raw = JSON.stringify([
      {
        type: 'add_node',
        payload: {
          id: 'prompt-1',
          nodeType: 'prompt',
          data: { prompt: '方案文案' },
          position: { x: 0, y: 0 },
        },
      },
    ])
    const out = parseLinkedOutputsFromToolCalls(raw)
    expect(out[0]?.nodeId).toBe('prompt-1')
    expect(out[0]?.nodeType).toBe('prompt')
    expect(out[0]?.title).toBe('方案文案')
  })
})

describe('resolveMessageOutputs', () => {
  it('prefers linkedOutputs for historical messages', () => {
    const persisted = [
      { nodeId: 'n1', title: '主图', nodeType: 'image', status: 'done' as const },
    ]
    const out = resolveMessageOutputs({
      linkedOutputs: persisted,
      canvasActions: [
        {
          type: 'add_node',
          payload: {
            id: 'n2',
            nodeType: 'image',
            data: { title: 'other' },
            position: { x: 0, y: 0 },
          },
        },
      ],
    })
    expect(out).toEqual(persisted)
  })

  it('falls back to toolCalls when linkedOutputs missing', () => {
    const out = resolveMessageOutputs({
      canvasActions: [
        {
          type: 'add_node',
          payload: {
            id: 'n3',
            nodeType: 'video',
            data: { title: '分镜视频' },
            position: { x: 0, y: 0 },
          },
        },
      ],
    })
    expect(out[0]?.nodeId).toBe('n3')
  })
})

describe('canvasOutputsForMessage', () => {
  it('live turn uses taskItems + traceSteps through the live branch', () => {
    const msg = {
      linkedOutputs: undefined,
      canvasActions: undefined,
      executionTrace: { steps: [] as ExecutionStep[] },
    }
    const out = canvasOutputsForMessage(msg, {
      isLiveTurn: true,
      taskItems: [{ nodeId: 't1', title: '进行中任务', status: 'running' }],
    })
    expect(out).toHaveLength(1)
    expect(out[0].nodeId).toBe('t1')
  })

  it('non-live turn drops taskItems and prefers linkedOutputs', () => {
    const msg = {
      linkedOutputs: [{ nodeId: 'n1', title: '主图', nodeType: 'image', status: 'done' as const }],
      canvasActions: undefined,
      executionTrace: { steps: [] as ExecutionStep[] },
    }
    const out = canvasOutputsForMessage(msg, {
      isLiveTurn: false,
      taskItems: [{ nodeId: 't1', title: '进行中任务', status: 'running' }],
    })
    // taskItems 必须被闸门丢弃；历史消息走 linkedOutputs 口径
    expect(out).toEqual([{ nodeId: 'n1', title: '主图', nodeType: 'image', status: 'done' }])
  })

  it('non-live turn with traceSteps falls back to trace derivation', () => {
    const msg = {
      linkedOutputs: undefined,
      canvasActions: undefined,
      executionTrace: {
        steps: [
          {
            id: 's1',
            kind: 'canvas',
            label: '添加图片节点「x」',
            status: 'done',
            meta: { nodeId: 'n2' },
          },
        ] as ExecutionStep[],
      },
    }
    const out = canvasOutputsForMessage(msg, { isLiveTurn: false, taskItems: [] })
    expect(out[0]?.nodeId).toBe('n2')
  })
})

// ============================================================================================
// G-5（2026-12-13）：`awaiting_action` 在画布输出面的映射
// 规格：2026-12-13-delivery-honest-retry-status-design.md §4.2（H-5）/ §4.4（D-8）
//
// ⭐ 口径：`awaiting_action` = 「系统零动作、等用户手动处理」⇒ 它**不会自己好**
//   ⇒ 画布输出面必须映射成 `failed`（与终态 `needs_user` 同类），
//   ⛔ **不得**映射成 `running`（那会让画布上的产出卡一直转 ⇒ 又是假信号）。
// ============================================================================================
describe('G-5 · awaiting_action 的画布输出映射', () => {
  it('D-8 awaiting_action ⇒ 画布输出为 failed（不得 running）', () => {
    const out = buildCanvasOutputs({
      taskItems: [
        {
          nodeId: 'n1',
          title: '生成视频片段',
          status: 'awaiting_action',
          kind: 'video',
        },
      ],
    })
    expect(out).toHaveLength(1)
    expect(out[0]?.status).toBe('failed')
  })
})
