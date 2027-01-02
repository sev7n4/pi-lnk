import { describe, expect, it, vi } from 'vitest'
import { CanvasService, isRenderableUploadImage } from './canvas.service'
import { readCover } from './canvas-cover'

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(8),
])
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(12),
])
const FAKE_MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])

function build(canvasData = '{"nodes":[],"edges":[]}') {
  let current = canvasData
  let pinned: string | null = null
  const findFirst = vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
    where.userId === 'u1' ? { id: 's1', userId: 'u1', canvasData: current, pinnedCoverNodeId: pinned } : null,
  )
  const findUnique = vi.fn(async () => ({
    canvasData: current,
    stagedActions: null,
  }))
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    if (typeof data.canvasData === 'string') current = data.canvasData
    if ('pinnedCoverNodeId' in data) pinned = data.pinnedCoverNodeId as string | null
    return { id: 's1', ...data }
  })
  const prisma = {
    session: { findFirst, findUnique, update },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ session: { findUnique, update } }),
  }
  const saveUserFile = vi.fn(async () => ({ url: '/api/uploads/u1/cover.png' }))
  const svc = new CanvasService(prisma as never, { saveUserFile } as never)
  return { svc, prisma, saveUserFile, getCanvas: () => current, getPinned: () => pinned }
}

describe('isRenderableUploadImage（U-1）', () => {
  it('MIME 与魔数双校验，拒绝伪装图片', () => {
    expect(isRenderableUploadImage({ buffer: PNG, mimetype: 'image/png' })).toBe(true)
    expect(isRenderableUploadImage({ buffer: JPEG, mimetype: 'image/jpeg' })).toBe(true)
    expect(isRenderableUploadImage({ buffer: FAKE_MP4, mimetype: 'image/png' })).toBe(false)
    expect(isRenderableUploadImage({ buffer: PNG, mimetype: 'video/mp4' })).toBe(false)
    expect(isRenderableUploadImage({ buffer: Buffer.from('<html>'), mimetype: 'image/svg+xml' })).toBe(false)
  })
})

describe('CanvasService.uploadCover（U-1 / U-2）', () => {
  it('合法图片 ⇒ 落盘 + 治理写 add_node + 置顶指针，readCover 第 0 层命中', async () => {
    const ctx = build()
    const res = await ctx.svc.uploadCover('s1', 'u1', {
      buffer: PNG,
      originalname: 'my-cover.png',
      mimetype: 'image/png',
    })
    expect(ctx.saveUserFile).toHaveBeenCalledWith('u1', PNG, 'my-cover.png', 'image/png')
    expect(res.coverUrl).toBe('/api/uploads/u1/cover.png')
    expect(res.coverNodeId).toBeTruthy()
    expect(res.pinnedCoverNodeId).toBe(res.coverNodeId)
    expect(ctx.getPinned()).toBe(res.coverNodeId)
    const parsed = JSON.parse(ctx.getCanvas()) as { nodes: Array<{ id: string; data: Record<string, unknown> }> }
    expect(parsed.nodes.some((n) => n.id === res.coverNodeId && n.data.coverUpload === true)).toBe(true)
    expect(readCover(ctx.getCanvas(), ctx.getPinned())).toEqual({
      coverUrl: '/api/uploads/u1/cover.png',
      coverNodeId: res.coverNodeId,
    })
  })

  it('U-1 魔数不符 / 跨账号 ⇒ 零落盘、零画布写', async () => {
    const ctx = build()
    await expect(
      ctx.svc.uploadCover('s1', 'u1', {
        buffer: FAKE_MP4,
        originalname: 'x.png',
        mimetype: 'image/png',
      }),
    ).rejects.toThrow()
    await expect(
      ctx.svc.uploadCover('s1', 'u2', {
        buffer: PNG,
        originalname: 'x.png',
        mimetype: 'image/png',
      }),
    ).rejects.toThrow()
    expect(ctx.saveUserFile).not.toHaveBeenCalled()
    expect(ctx.getCanvas()).toBe('{"nodes":[],"edges":[]}')
    expect(ctx.getPinned()).toBeNull()
  })
})
