import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { PrismaService } from '../prisma/prisma.service'
import { StoriesService } from './stories.service'

function makeModule() {
  const sessionCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 's1',
    userId: data.userId as string,
    canvasData: data.canvasData as string,
  }))
  const storyCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'st1', ...data }))
  const storyFindMany = vi.fn(async () => [] as unknown[])
  const moduleRef = Test.createTestingModule({
    providers: [
      StoriesService,
      {
        provide: PrismaService,
        useValue: {
          session: { create: sessionCreate },
          story: { create: storyCreate, findMany: storyFindMany },
        },
      },
    ],
  })
  return { sessionCreate, storyCreate, storyFindMany, moduleRef }
}

describe('StoriesService.create —— 剧集画布仍种开篇文本节点（spec 场景 C，回归锁）', () => {
  it('把 synopsis 种成 text-1（2026-10-17 prompt 节点下线：种子由 prompt-1 改 text-1，本包不允许被「统一成空画布」误伤）', async () => {
    const { sessionCreate, moduleRef } = makeModule()
    const svc = (await moduleRef.compile()).get(StoriesService)

    await svc.create('u1', { title: '测试剧', synopsis: '三集悬疑剧', episodeCount: 3 })

    const canvasData = sessionCreate.mock.calls[0][0].data.canvasData as string
    const parsed = JSON.parse(canvasData) as { nodes: Array<{ id: string; type: string; data: { prompt: string } }> }
    expect(parsed.nodes).toHaveLength(1)
    expect(parsed.nodes[0].id).toBe('text-1')
    expect(parsed.nodes[0].type).toBe('text')
    expect(parsed.nodes[0].data.prompt).toBe('三集悬疑剧')
  })

  it('未填 synopsis 时回落 title', async () => {
    const { sessionCreate, moduleRef } = makeModule()

    await (await moduleRef.compile()).get(StoriesService).create('u1', { title: '仅标题' })

    const parsed = JSON.parse(sessionCreate.mock.calls[0][0].data.canvasData as string) as {
      nodes: Array<{ data: { prompt: string } }>
    }
    expect(parsed.nodes[0].data.prompt).toBe('仅标题')
  })
})

describe('StoriesService.list —— P3-M1 复审 F3：`sessionId` 是**可选**过滤（StoriesPage 零回归）', () => {
  it('缺省（不传 sessionId）⇒ where 只有 userId（与改动前逐字段一致）', async () => {
    const { storyFindMany, moduleRef } = makeModule()
    const svc = (await moduleRef.compile()).get(StoriesService)

    await svc.list('u1')

    expect(storyFindMany).toHaveBeenCalledTimes(1)
    const arg = storyFindMany.mock.calls[0]![0] as { where: Record<string, unknown>; orderBy: unknown }
    // ⚠️ StoriesPage 走的就是这条路径 ⇒ where 必须**恰好**只有 userId（不多不少）。
    expect(arg.where).toEqual({ userId: 'u1' })
    expect(Object.keys(arg.where)).toEqual(['userId'])
    expect(arg.orderBy).toEqual({ updatedAt: 'desc' })
  })

  it('传 sessionId ⇒ where 追加 sessionId（判据同源：只看本用户的、归属该 session 的 Story）', async () => {
    const { storyFindMany, moduleRef } = makeModule()
    const svc = (await moduleRef.compile()).get(StoriesService)

    await svc.list('u1', { sessionId: 'session-1' })

    const arg = storyFindMany.mock.calls[0]![0] as { where: Record<string, unknown> }
    expect(arg.where).toEqual({ userId: 'u1', sessionId: 'session-1' })
  })

  it('空白 sessionId ⇒ 退化为「只按 userId」（不产生空串过滤）', async () => {
    const { storyFindMany, moduleRef } = makeModule()
    const svc = (await moduleRef.compile()).get(StoriesService)

    await svc.list('u1', { sessionId: '   ' })

    const arg = storyFindMany.mock.calls[0]![0] as { where: Record<string, unknown> }
    expect(arg.where).toEqual({ userId: 'u1' })
  })
})
