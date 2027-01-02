import { describe, expect, it, vi } from 'vitest'
import {
  selectBackfillTargets,
  ProjectCoverBackfillService,
} from './project-cover-backfill.service'

function canvas(nodes: unknown[]) {
  return JSON.stringify({ nodes, edges: [] })
}

const baseRows = [
  {
    id: 's1',
    userId: 'u1',
    canvasData: canvas([
      { id: 'v1', type: 'video', data: { status: 'completed', url: 'https://x/v1.mp4' } },
      { id: 'v2', type: 'video', data: { status: 'generating', url: 'https://x/v2.mp4' } },
      { id: 'v3', type: 'video', data: { status: 'completed', url: 'blob:https://lnkpi-web.vercel.app/abc' } },
      {
        id: 'v4',
        type: 'video',
        data: { status: 'completed', url: 'https://x/v4.mp4', coverUrl: 'https://x/v4.png' },
      },
      {
        id: 'v5',
        type: 'video',
        data: { status: 'completed', url: 'https://x/v5.mp4' },
      },
      {
        id: 'f5',
        type: 'image',
        data: { status: 'completed', url: 'https://x/f5.png', frameCapture: { sourceNodeId: 'v5' } },
      },
    ]),
  },
]

describe('selectBackfillTargets（B-1 / B-2）', () => {
  it('只选 completed + 有可下载 url + 无 coverUrl + 无 frameCapture 的视频节点', () => {
    expect(selectBackfillTargets(baseRows)).toEqual([
      { sessionId: 's1', userId: 'u1', nodeId: 'v1' },
    ])
  })

  it('坏 JSON 与缺 nodes 不抛错，跳过全量', () => {
    expect(selectBackfillTargets([{ id: 'bad', userId: 'u1', canvasData: '{bad' }])).toEqual([])
    expect(selectBackfillTargets([{ id: 'empty', userId: 'u1', canvasData: null }])).toEqual([])
  })
})

describe('ProjectCoverBackfillService.runOnce（B-2 / B-3）', () => {
  it('dryRun 零 capture 调用且 attempted=0', async () => {
    const capture = vi.fn(async () => ({ ok: true, deduped: false }))
    const svc = new ProjectCoverBackfillService(
      { session: { findMany: vi.fn(async () => baseRows) } } as never,
      { capture } as never,
    )
    const summary = await svc.runOnce({ limit: 10, dryRun: true })
    expect(capture).not.toHaveBeenCalled()
    expect(summary).toEqual({ total: 1, attempted: 0, succeeded: 0, deduped: 0, failed: 0, skipped: 1 })
  })

  it('单条 capture 失败不中断批次，汇总计数正确（fail-soft）', async () => {
    const rows = [
      ...baseRows,
      {
        id: 's2',
        userId: 'u2',
        canvasData: canvas([
          { id: 'v6', type: 'video', data: { status: 'completed', url: 'https://x/v6.mp4' } },
          { id: 'v7', type: 'video', data: { status: 'completed', url: 'https://x/v7.mp4' } },
        ]),
      },
    ]
    const capture = vi.fn(async ({ nodeId }: { nodeId: string }) => {
      if (nodeId === 'v6') throw new Error('ffprobe_failed')
      return { ok: true, deduped: nodeId === 'v1' }
    })
    const svc = new ProjectCoverBackfillService(
      { session: { findMany: vi.fn(async () => rows) } } as never,
      { capture } as never,
    )
    const summary = await svc.runOnce({ limit: 10, dryRun: false })
    expect(capture).toHaveBeenCalledTimes(3)
    expect(summary).toEqual({ total: 3, attempted: 3, succeeded: 1, deduped: 1, failed: 1, skipped: 0 })
  })
})
