import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { PrismaService } from '../prisma/prisma.service'
import { SessionsService } from './sessions.service'
import { PiRuntimeSessionPurgeService } from './pi-runtime-session-purge.service'

/**
 * 删除级联（spec 2026-11-29-session-lifecycle-cleanup-design §1）：
 * UI 删会话必须同步清 pi-runtime 磁盘会话；purge fail-soft 不阻断主流程。
 */

function makeFetch(responses: Array<{ status: number }>) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: (init ?? {}) as RequestInit })
    const r = responses.shift() ?? { status: 204 }
    return new Response(null, { status: r.status })
  })
  return { calls, fetchImpl }
}

function makePrisma(threads: Array<{ id: string; sessionId: string }>) {
  return {
    agentThread: {
      findMany: vi.fn(async () => threads),
    },
    session: {
      findUnique: vi.fn(async () => ({ id: 's1', userId: 'u1' })),
      delete: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 2 })),
    },
  }
}

async function makeService(prisma: ReturnType<typeof makePrisma>, fetchImpl?: typeof fetch) {
  const moduleRef = Test.createTestingModule({
    providers: [
      SessionsService,
      { provide: PrismaService, useValue: prisma },
      {
        provide: PiRuntimeSessionPurgeService,
        useFactory: () =>
          new PiRuntimeSessionPurgeService(prisma as unknown as PrismaService, {
            baseUrl: 'http://pi-runtime:8100',
            ...(fetchImpl ? { fetchImpl } : {}),
          }),
      },
    ],
  })
  return (await moduleRef.compile()).get(SessionsService)
}

describe('删除级联：SessionsService.remove → pi-runtime DELETE', () => {
  let prisma: ReturnType<typeof makePrisma>

  beforeEach(() => {
    prisma = makePrisma([
      { id: 's1', sessionId: 's1' },
      { id: 's1:fork1', sessionId: 's1' },
    ])
  })

  it('Prisma 删前收清单，删后逐键 DELETE（sessionId 本身 + 全部 threadId）', async () => {
    const { calls, fetchImpl } = makeFetch([])
    const svc = await makeService(prisma, fetchImpl)
    const out = await svc.remove('s1', 'u1')
    expect(out).toEqual({ message: '已删除' })
    expect(prisma.session.delete).toHaveBeenCalledOnce()
    const urls = calls.map((c) => c.url).sort()
    expect(urls).toEqual([
      'http://pi-runtime:8100/sessions/s1',
      'http://pi-runtime:8100/sessions/s1%3Afork1',
    ])
    // DELETE 不带 content-type（2026-09-24 生产 bug 教训：空 body + json header → 400）
    for (const c of calls) expect(c.init.body).toBeUndefined()
  })

  it('runtime 全部不可达（fetch 抛错）→ 会话删除仍成功，不抛错', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED')
    })
    const svc = await makeService(prisma, fetchImpl)
    await expect(svc.remove('s1', 'u1')).resolves.toEqual({ message: '已删除' })
    expect(prisma.session.delete).toHaveBeenCalledOnce()
  })

  it('404（runtime 内存 miss 且无磁盘目录）不算失败', async () => {
    const { fetchImpl } = makeFetch([{ status: 404 }, { status: 404 }])
    const svc = await makeService(prisma, fetchImpl)
    await expect(svc.remove('s1', 'u1')).resolves.toEqual({ message: '已删除' })
  })
})

describe('删除级联：removeMany 批量', () => {
  it('一次收集多会话 threadKey，删除后批量 purge', async () => {
    const prisma = makePrisma([
      { id: 'a', sessionId: 'a' },
      { id: 'a:fork1', sessionId: 'a' },
      { id: 'b', sessionId: 'b' },
    ])
    const { calls, fetchImpl } = makeFetch([])
    const svc = await makeService(prisma, fetchImpl)
    const out = await svc.removeMany('u1', ['a', 'b', 'a'])
    expect(out).toEqual({ deleted: 2 })
    const urls = calls.map((c) => c.url).sort()
    expect(urls).toEqual([
      'http://pi-runtime:8100/sessions/a',
      'http://pi-runtime:8100/sessions/a%3Afork1',
      'http://pi-runtime:8100/sessions/b',
    ])
  })

  it('runtime 不可达不影响批量删除结果', async () => {
    const prisma = makePrisma([])
    const fetchImpl = vi.fn(async () => {
      throw new Error('boom')
    })
    const svc = await makeService(prisma, fetchImpl)
    await expect(svc.removeMany('u1', ['a', 'b'])).resolves.toEqual({ deleted: 2 })
  })
})

describe('删除级联：purge 服务单元', () => {
  it('PI_RUNTIME_URL 缺失且未注入 baseUrl → 零请求（本地开发语义）', async () => {
    const prev = process.env.PI_RUNTIME_URL
    delete process.env.PI_RUNTIME_URL
    try {
      const prisma = makePrisma([{ id: 's1', sessionId: 's1' }])
      const { calls, fetchImpl } = makeFetch([])
      const purge = new PiRuntimeSessionPurgeService(prisma as unknown as PrismaService, { fetchImpl })
      await purge.purgeKeys(['s1'])
      expect(calls).toHaveLength(0)
    } finally {
      if (prev !== undefined) process.env.PI_RUNTIME_URL = prev
    }
  })

  it('collectThreadKeys：sessionId 本身入列（无 thread 行的老会话回落键）', async () => {
    const prisma = makePrisma([])
    const purge = new PiRuntimeSessionPurgeService(prisma as unknown as PrismaService, {
      baseUrl: 'http://x',
    })
    await expect(purge.collectThreadKeys('legacy-s')).resolves.toEqual(['legacy-s'])
  })
})
