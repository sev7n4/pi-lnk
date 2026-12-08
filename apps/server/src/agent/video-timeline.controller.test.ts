import 'reflect-metadata'
import { BadRequestException, ValidationPipe } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import {
  VideoTimelineBrowserController,
  VideoTimelineController,
  VideoTimelineEditDto,
} from './video-timeline.controller'

/**
 * 内部端点包络（2026-12-08 生产实证修复）：
 * runtime 的 `NestClient.post` 只认 `{code:0,message,data}`；
 * 此前本控制器直接返回 service 结果 ⇒ 工具必然报
 * `code=undefined: empty envelope`——**哪怕成片节点已写库**⇒ 模型重试 ⇒ 用户画布出现重复合成节点。
 */
describe('VideoTimelineController（内部端点包络）', () => {
  const svc = (over: Partial<Record<'create' | 'edit' | 'render', unknown>> = {}) =>
    ({
      create: vi.fn(async () => ({ ok: true, data: { nodeId: 'vt_1', trackCount: 2 } })),
      edit: vi.fn(async () => ({ ok: true, data: { nodeId: 'vt_1' } })),
      render: vi.fn(async () => ({ ok: true, data: { nodeId: 'vt_1' } })),
      ...over,
    }) as never

  it('create 返回 {code:0,message,data}，且 nodeId 展平在 data 顶层', async () => {
    const service = svc()
    const controller = new VideoTimelineController(service)
    const res = await controller.create({
      sessionId: 's1', userId: 'u1', title: '成片', sourceNodeIds: ['v1'],
    } as never)
    expect(res).toEqual({
      code: 0,
      message: 'ok',
      data: { nodeId: 'vt_1', trackCount: 2 },
    })
    // data 必须**展平**（不能是 {ok:true,data:{nodeId}}）⇒ runtime 展开后 nodeId 在顶层
    expect((res.data as Record<string, unknown>).nodeId).toBe('vt_1')
    expect((res.data as Record<string, unknown>).data).toBeUndefined()
  })

  it('业务失败不被包络吞掉：code 仍为 0，但 data.ok=false 且 error 透传', async () => {
    const service = svc({
      edit: vi.fn(async () => ({ ok: false, error: 'timeline_draft_not_found' })),
    })
    const controller = new VideoTimelineController(service)
    const res = await controller.edit({
      sessionId: 's1', userId: 'u1', nodeId: 'vt_x', ops: [],
    } as never)
    expect(res.code).toBe(0)
    expect(res.data).toEqual({ ok: false, error: 'timeline_draft_not_found' })
  })

  it('edit / propose-render / render 四个内部端点全部包络', async () => {
    const service = svc()
    const controller = new VideoTimelineController(service)
    const dto = { sessionId: 's1', userId: 'u1', nodeId: 'vt_1', ops: [] }
    const edit = await controller.edit(dto as never)
    const proposeRender = await controller.proposeRender(dto as never)
    const render = await controller.render(dto as never)
    for (const res of [edit, proposeRender, render]) {
      expect(res.code).toBe(0)
      expect(res.message).toBe('ok')
      expect(res.data).toBeTypeOf('object')
    }
  })
})

describe('VideoTimelineBrowserController.edit（P1.2 双通道浏览器端点）', () => {
  it('userId 来自登录态 req.user.sub，不信任 body 注入的 userId', async () => {
    const edit = vi.fn(async () => ({ ok: true }))
    const controller = new VideoTimelineBrowserController({ edit } as never)
    const req = { user: { sub: 'real-user', phone: '18823164402' } } as never
    const dto = { sessionId: 's1', nodeId: 'vt_1', ops: [{ op: 'remove', node_id: 'v1' }] }
    await controller.edit(req, dto as never)
    expect(edit).toHaveBeenCalledTimes(1)
    const arg = edit.mock.calls[0]![0] as Record<string, unknown>
    expect(arg.userId).toBe('real-user')
    expect(arg.sessionId).toBe('s1')
    expect(arg.nodeId).toBe('vt_1')
    expect(arg.ops).toEqual(dto.ops)
    expect(JSON.stringify(arg)).not.toContain('hacker')
  })

  it('DTO 经 ValidationPipe：缺字段被拒、注入的 userId 被 whitelist 剥离、ops 原样透传', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true })
    const meta = { type: 'body' as const, metatype: VideoTimelineEditDto }
    const ops = [
      { op: 'split', node_id: 'v1', at_sec: 2 },
      { op: 'remove', node_id: 'v2' },
    ]
    const ok = await pipe.transform(
      { sessionId: 's1', nodeId: 'vt_1', ops, userId: 'hacker' },
      meta,
    ) as unknown as Record<string, unknown>
    expect(ok.sessionId).toBe('s1')
    expect(ok.nodeId).toBe('vt_1')
    expect(ok.ops).toEqual(ops) // 数组内容不被 whitelist 剥掉
    expect(ok.userId).toBeUndefined() // 注入字段被剥离

    await expect(pipe.transform({ nodeId: 'vt_1', ops }, meta)).rejects.toBeInstanceOf(BadRequestException)
    await expect(pipe.transform({ sessionId: 's1', ops }, meta)).rejects.toBeInstanceOf(BadRequestException)
    await expect(pipe.transform({ sessionId: 's1', nodeId: 'vt_1', ops: 'nope' }, meta)).rejects.toBeInstanceOf(BadRequestException)
  })
})
