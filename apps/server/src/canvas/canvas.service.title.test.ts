import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { UNTITLED_PROJECT_TITLE, formatSystemProjectTitle } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { CanvasService } from './canvas.service'

const CREATED = new Date('2027-01-01T13:05:00.000Z') // 固定 UTC+8 => 1月1日 21:05 新建

function makeService(opts: {
  sessions?: unknown[]
  stories?: Array<{ sessionId: string | null; title: string }>
  userMessages?: Array<{ sessionId: string; content: string }>
} = {}) {
  const session = {
    findMany: vi.fn(async () => opts.sessions ?? []),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'new-1',
      ...data,
      createdAt: data.createdAt ?? CREATED,
      updatedAt: CREATED,
    })),
    update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 's1', ...data })),
    findFirst: vi.fn(async () => null),
  }
  const story = {
    findMany: vi.fn(async () => opts.stories ?? []),
  }
  const agentMessage = {
    findMany: vi.fn(async () => opts.userMessages ?? []),
  }
  const moduleRef = Test.createTestingModule({
    providers: [
      CanvasService,
      { provide: PrismaService, useValue: { session, story, agentMessage } },
    ],
  })
  return { session, story, agentMessage, moduleRef, svc: undefined as unknown as CanvasService }
}

async function build(opts: Parameters<typeof makeService>[0] = {}) {
  const harness = makeService(opts)
  const svc = (await harness.moduleRef.compile()).get(CanvasService)
  return { ...harness, svc }
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  title: '未命名项目',
  userId: 'u1',
  createdAt: CREATED,
  updatedAt: CREATED,
  canvasData: null,
  ...over,
})

describe('CanvasService 命名（T-1..T-5）', () => {
  it('T-1: create 不传 title 时落未命名项目，创建时间不再进入项目名', async () => {
    const { svc, session } = await build()
    const created = await svc.create('u1')
    const data = session.create.mock.calls[0]![0].data as { title: string; createdAt: Date }
    expect(data.title).toBe(UNTITLED_PROJECT_TITLE)
    expect(data.createdAt).toBeInstanceOf(Date)
    expect(data.title).not.toBe(formatSystemProjectTitle(data.createdAt))
    expect(created.title).toBe(data.title)
  })

  it('T-2: updatedAt 变化后标题不变，无「项目 N」与「新建」时间锚点漂移', async () => {
    const { svc } = await build({
      sessions: [row({ id: 's1', title: '' }), row({ id: 's2', title: '  ' })],
    })
    const first = await svc.list('u1')
    expect(first.map((r) => r.title)).toEqual([UNTITLED_PROJECT_TITLE, UNTITLED_PROJECT_TITLE])
    expect(first.some((r) => /^项目 \d+$/.test(r.title))).toBe(false)
    expect(first.some((r) => /新建$/.test(r.title))).toBe(false)
  })

  it('T-6: 存量旧时间锚点标题按自身 createdAt 识别并重新派生，只读不写库', async () => {
    const { svc, session } = await build({
      sessions: [row({ id: 's1', title: formatSystemProjectTitle(CREATED) })],
      stories: [{ sessionId: 's1', title: '存量内容名' }],
    })
    expect((await svc.list('u1'))[0]!.title).toBe('存量内容名')
    expect(session.update).not.toHaveBeenCalled()
  })

  it('T-3: 有 Story 绑定时优先用 Story.title', async () => {
    const { svc } = await build({
      sessions: [row()],
      stories: [{ sessionId: 's1', title: '第一环的真相' }],
      userMessages: [{ sessionId: 's1', content: '帮我写个短剧' }],
    })
    expect((await svc.list('u1'))[0]!.title).toBe('第一环的真相')
  })

  it('T-4: 无 Story 时取首条 user 消息清洗截断，不采信 assistant 消息', async () => {
    const { svc, agentMessage } = await build({
      sessions: [row()],
      userMessages: [
        { sessionId: 's1', content: '# 帮我做一支\n **赛博朋克** TVC 广告，重点突出夜景霓虹与主角转身的瞬间，时长 15 秒' },
      ],
    })
    const title = (await svc.list('u1'))[0]!.title
    expect(title).toBe('帮我做一支 赛博朋克 TVC 广告，重点突出夜景…')
    expect(title.endsWith('…')).toBe(true)
    const where = agentMessage.findMany.mock.calls[0]![0].where as Record<string, unknown>
    expect(where.role).toBe('user')
  })

  it('T-5: 用户真实名（含 test/smoke 形态）永不被派生覆盖', async () => {
    const { svc } = await build({
      sessions: [
        row({ id: 's1', title: 'test广告' }),
        row({ id: 's2', title: 'layout-smoke-1792588745' }),
        row({ id: 's3', title: '1月2日 21:05 新建' }), // 与自身 createdAt 不符 => 用户真实名
      ],
      stories: [{ sessionId: 's1', title: '剧情名' }],
    })
    expect((await svc.list('u1')).map((r) => r.title)).toEqual([
      'test广告',
      'layout-smoke-1792588745',
      '1月2日 21:05 新建',
    ])
  })

  it('派生只读不写库，且批量查询零 N+1', async () => {
    const { svc, session, story, agentMessage } = await build({
      sessions: [row(), row({ id: 's2' })],
      stories: [{ sessionId: 's1', title: '第一环的真相' }],
    })
    await svc.list('u1')
    expect(session.update).not.toHaveBeenCalled()
    expect(story.findMany).toHaveBeenCalledOnce()
    expect(agentMessage.findMany).toHaveBeenCalledOnce()
  })
})
