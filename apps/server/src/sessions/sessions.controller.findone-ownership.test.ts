import 'reflect-metadata'
import { ForbiddenException } from '@nestjs/common'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { describe, expect, it, vi } from 'vitest'
import { SessionsController } from './sessions.controller'
import { SessionsService } from './sessions.service'
import { PrismaService } from '../prisma/prisma.service'
import { Test } from '@nestjs/testing'

const SESSION = {
  id: 's1',
  title: '公开回放标题',
  userId: 'u-owner',
  canvasData: JSON.stringify({ nodes: [{ id: 'n1', data: { prompt: '私密提示词' } }], edges: [] }),
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-02T00:00:00Z'),
}

function makeFixture() {
  const findUnique = vi.fn(async () => ({ ...SESSION }))
  const svc = new SessionsService({
    session: { findUnique },
    story: { findMany: vi.fn(async () => []) },
    agentMessage: { findMany: vi.fn(async () => []) },
  } as unknown as PrismaService)
  const jwt = new JwtService({ secret: 'test-secret' })
  const ctrl = new SessionsController(svc, jwt)
  return { findUnique, svc, jwt, ctrl }
}

const authHeader = (jwt: JwtService, sub: string) => `Bearer ${jwt.sign({ sub, phone: '17279698608' })}`

describe('GET /sessions/:id —— 公开回放投影与属主全量分离', () => {
  it('匿名访问只回公开投影：含 title，绝不回 canvasData / userId', async () => {
    const { ctrl, findUnique } = makeFixture()
    const res = await ctrl.findOne('s1', { headers: {} })
    expect(res.data.title).toBe('公开回放标题')
    expect(res.data).not.toHaveProperty('canvasData')
    expect(res.data).not.toHaveProperty('userId')
    expect(JSON.stringify(res)).not.toContain('私密提示词')
    // DB 层就不该读 canvasData
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.not.objectContaining({ canvasData: true }),
    }))
  })

  it('属主已验签 JWT 仍拿全量 canvasData（桥与画布页零回归）', async () => {
    const { ctrl, jwt } = makeFixture()
    const res = await ctrl.findOne('s1', { headers: { authorization: authHeader(jwt, 'u-owner') } })
    expect(res.data).toHaveProperty('canvasData')
    expect((res.data as { canvasData: { nodes: unknown[] } }).canvasData.nodes).toHaveLength(1)
  })

  it('已登录的非属主仍可看公开回放，但不回 canvasData（不误伤 ReplayPage）', async () => {
    const { ctrl, jwt } = makeFixture()
    const res = await ctrl.findOne('s1', { headers: { authorization: authHeader(jwt, 'u-other') } })
    expect(res.data.title).toBe('公开回放标题')
    expect(res.data).not.toHaveProperty('canvasData')
    expect(res.data).not.toHaveProperty('userId')
  })

  it('伪造/过期 JWT 不解锁全量，降级公开投影且不抛 401 打断回放', async () => {
    const { ctrl } = makeFixture()
    const res = await ctrl.findOne('s1', { headers: { authorization: 'Bearer forged.token.value' } })
    expect(res.data.title).toBe('公开回放标题')
    expect(res.data).not.toHaveProperty('canvasData')
  })

  it('agent 端点依赖的 findOne(id, userId) 严格归属语义保持不变', async () => {
    const { svc } = makeFixture()
    await expect(svc.findOne('s1', 'u-other')).rejects.toBeInstanceOf(ForbiddenException)
    expect((await svc.findOne('s1', 'u-owner')).canvasData).toBeDefined()
  })

  it('Nest DI 真实注入全局 JwtService，属主路径可用', async () => {
    const findUnique = vi.fn(async () => ({ ...SESSION }))
    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ global: true, secret: 'test-secret' })],
      controllers: [SessionsController],
      providers: [
        SessionsService,
        {
          provide: PrismaService,
          useValue: {
            session: { findUnique },
            story: { findMany: vi.fn(async () => []) },
            agentMessage: { findMany: vi.fn(async () => []) },
          },
        },
      ],
    }).compile()
    const ctrl = moduleRef.get(SessionsController)
    const res = await ctrl.findOne('s1', { headers: { authorization: 'Bearer ' + new JwtService({ secret: 'test-secret' }).sign({ sub: 'u-owner' }) } })
    expect(res.data).toHaveProperty('canvasData')
  })
})
