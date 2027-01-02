import 'reflect-metadata'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { PrismaService } from '../prisma/prisma.service'
import { CanvasService } from './canvas.service'

const CANVAS = JSON.stringify({
  nodes: [
    { id: 'img1', type: 'image', position: { x: 0, y: 0 }, data: { status: 'completed', url: 'https://cdn/img1.png' } },
    { id: 'vid1', type: 'video', position: { x: 0, y: 0 }, data: { status: 'completed', url: 'https://cdn/vid1.mp4' } },
    { id: 'draft1', type: 'image', position: { x: 0, y: 0 }, data: { status: 'draft', url: 'https://cdn/draft1.png' } },
    { id: 'blob1', type: 'image', position: { x: 0, y: 0 }, data: { status: 'completed', url: 'blob:https://x/abc' } },
  ],
  edges: [],
})

function makeService(sessionRow: Record<string, unknown> | null = {
  id: 's1', userId: 'u1', canvasData: CANVAS, pinnedCoverNodeId: null,
}) {
  const findFirst = vi.fn(async () => sessionRow)
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 's1', ...data }))
  const moduleRef = Test.createTestingModule({
    providers: [CanvasService, { provide: PrismaService, useValue: { session: { findFirst, update } } }],
  })
  return { findFirst, update, svc: undefined as unknown as CanvasService, moduleRef }
}

async function build(row: Parameters<typeof makeService>[0] = undefined) {
  const h = makeService(row)
  return { ...h, svc: (await h.moduleRef.compile()).get(CanvasService) }
}

describe('CanvasService.setCover（C-3/C-6）', () => {
  it('合法图片节点 ⇒ 只更新 pinnedCoverNodeId，不触碰 canvasData', async () => {
    const { svc, update } = await build()
    await svc.setCover('s1', 'u1', 'img1')
    expect(update).toHaveBeenCalledOnce()
    expect(update.mock.calls[0]![0].data).toEqual({ pinnedCoverNodeId: 'img1' })
  })

  it('null ⇒ 恢复自动封面', async () => {
    const { svc, update } = await build({
      id: 's1', userId: 'u1', canvasData: CANVAS, pinnedCoverNodeId: 'img1',
    })
    await svc.setCover('s1', 'u1', null)
    expect(update.mock.calls[0]![0].data).toEqual({ pinnedCoverNodeId: null })
  })

  it('非属主 ⇒ NotFoundException，无写入', async () => {
    const { svc, update } = await build(null)
    await expect(svc.setCover('s1', 'u2', 'img1')).rejects.toBeInstanceOf(NotFoundException)
    expect(update).not.toHaveBeenCalled()
  })

  it('非法 / 未完成 / 视频 / blob 节点 ⇒ BadRequestException', async () => {
    const { svc } = await build()
    for (const id of ['missing', 'vid1', 'draft1', 'blob1']) {
      await expect(svc.setCover('s1', 'u1', id)).rejects.toBeInstanceOf(BadRequestException)
    }
  })
})
