import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { ScriptFreezeProjectionService, isScriptFreezeApproved } from './script-freeze-projection.service'

const approved = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

describe('isScriptFreezeApproved', () => {
  it('正例：intent + answered + execute + 无 note', () => {
    expect(isScriptFreezeApproved(approved)).toBe(true)
  })
  it('带 note 的 execute 不冻结（意见≠授权）', () => {
    expect(isScriptFreezeApproved({ ...approved, answerJson: JSON.stringify({ plan_confirm: ['execute'], __note: '把结局改掉' }) })).toBe(false)
  })
  it('非 execute 不冻结', () => {
    expect(isScriptFreezeApproved({ ...approved, answerJson: JSON.stringify({ plan_confirm: ['refine', '改结局'] }) })).toBe(false)
  })
  it('非 answered 不冻结', () => {
    for (const status of ['timeout', 'aborted', 'expired', 'pending']) {
      expect(isScriptFreezeApproved({ ...approved, status })).toBe(false)
    }
  })
  it('无 intent / 坏 questionsJson / 坏 answerJson 不冻结', () => {
    expect(isScriptFreezeApproved({ ...approved, questionsJson: JSON.stringify([{ id: 'plan_confirm' }]) })).toBe(false)
    expect(isScriptFreezeApproved({ ...approved, questionsJson: '{bad' })).toBe(false)
    expect(isScriptFreezeApproved({ ...approved, answerJson: '{bad' })).toBe(false)
  })
})

const timestampCanvas = {
  nodes: [{ id: 'text-1796474817952-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '第一集剧本正文' } }],
  edges: [],
} as never

function makeTx(overrides: {
  gate?: unknown
  story?: unknown
  session?: unknown
  update?: ReturnType<typeof vi.fn>
  create?: ReturnType<typeof vi.fn>
}) {
  const update = overrides.update ?? vi.fn(async () => ({}))
  const create = overrides.create ?? vi.fn(async () => ({ id: 'story-healed' }))
  return {
    pendingInterruption: { findFirst: vi.fn(async () => overrides.gate ?? null) },
    session: { findUnique: vi.fn(async () => overrides.session ?? null) },
    story: {
      findFirst: vi.fn(async () => overrides.story ?? null),
      create,
      update,
    },
  } as never
}

const approvedGate = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

describe('ScriptFreezeProjectionService.projectOnTextWrite（语义锚：本次变更节点）', () => {
  const svc = new ScriptFreezeProjectionService({} as never)

  it('正例：时间戳 id 节点 + 本次变更命中 → 写 Story 三列，指纹=sha256(content) 前12位', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedVersion).toBe(1)
  })

  it('多节点变更：按 changedNodeIds 顺序取首个非空 text（而非 canvas.nodes 顺序）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null }, update })
    const canvas = {
      nodes: [
        { id: 'text-new', type: 'text', position: { x: 0, y: 0 }, data: { content: '定稿全文' } },
        { id: 'text-old', type: 'text', position: { x: 0, y: 0 }, data: { content: '旧正文' } },
      ],
      edges: [],
    } as never
    // canvas 里 text-new 在前，但 changedNodeIds 里 text-old 在前 ⇒ 按变更顺序锚定 text-old
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['text-old', 'text-new'])).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('旧正文', 'utf8').digest('hex').slice(0, 12))
  })

  it('变更节点含非 text 类型 → 跳过，锚定后续 text', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null }, update })
    const canvas = {
      nodes: [
        { id: 'image-1', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'text-2', type: 'text', position: { x: 0, y: 0 }, data: { content: '正文' } },
      ],
      edges: [],
    } as never
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['image-1', 'text-2'])).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('正文', 'utf8').digest('hex').slice(0, 12))
  })

  it('反例：prompt-only / 空白 content / 只有非 text 变更 → 不冻结', async () => {
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    const promptOnly = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '梗概标题' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', promptOnly, ['text-1'])).toBe(false)
    const blank = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '  ' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', blank, ['text-1'])).toBe(false)
    const imageOnly = { nodes: [{ id: 'image-1', type: 'image', position: { x: 0, y: 0 }, data: {} }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', imageOnly, ['image-1'])).toBe(false)
  })

  it('变更集为空 / 变更 id 不在 canvas → 不冻结', async () => {
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, [])).toBe(false)
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-not-exist'])).toBe(false)
  })

  it('已有 lockedVersion 不覆盖（幂等）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 }, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('找不到 Session → 不冻结', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, session: null, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('fork 线程 sessionId 查不到门 → 不冻结（查询键严格等于 sessionId）', async () => {
    const findFirst = vi.fn(async () => null)
    const tx = {
      pendingInterruption: { findFirst },
      story: { findFirst: vi.fn(async () => null), update: vi.fn(async () => ({})) },
    } as never
    expect(await svc.projectOnTextWrite(tx, 's1:fork', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(findFirst.mock.calls[0][0].where.threadId).toBe('s1:fork')
  })

  it('无 Story + session 存在 + 有正文 → 自愈建行（userId/title/sessionId）一次带齐锁定三列', async () => {
    const update = vi.fn(async () => ({}))
    const create = vi.fn(async () => ({ id: 'story-healed', lockedVersion: 1 }))
    const tx = makeTx({
      gate: approvedGate,
      story: null,
      session: { userId: 'user-1', title: '复测-剧本冻结' },
      create,
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0].data).toMatchObject({
      userId: 'user-1',
      title: '复测-剧本冻结',
      sessionId: 's1',
      contentHash: createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12),
      lockedAt: expect.any(Date),
      lockedVersion: 1,
    })
    expect(update).not.toHaveBeenCalled()
  })

  it('门未 approved（带 note）+ session 存在 + 有正文 → 不建行不落锁（门先于自愈）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed', lockedVersion: null }))
    const update = vi.fn(async () => ({}))
    const noteGate = {
      status: 'answered',
      questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
      answerJson: JSON.stringify({ plan_confirm: ['execute'], __note: '把结局改掉' }),
    }
    const tx = makeTx({
      gate: noteGate,
      story: null,
      session: { userId: 'user-1', title: 't' },
      create,
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('无 Story + session 不存在 → fail-closed，不建行不落锁', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, session: null, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('无 Story + prompt-only / 空白正文 → 不建行（次序判据）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: null,
      session: { userId: 'user-1', title: 't' },
      create,
      update,
    })
    const promptOnly = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '梗概' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', promptOnly, ['text-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('既有 Story 已锁 → 幂等跳过，不建行（自愈分支不破坏幂等）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 },
      create,
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('自愈分支：查无 Story 一次 create 带齐三列，零 update（消除未锁中间态）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed', lockedVersion: 1 }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, session: { userId: 'user-1', title: 't' }, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    const data = create.mock.calls[0]![0].data
    expect(data).toMatchObject({ userId: 'user-1', title: 't', sessionId: 's1', lockedVersion: 1 })
    expect(data.contentHash).toBe(createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(update).not.toHaveBeenCalled()
  })

  it('已有未锁 Story 仍走 update 落锁（旧会话兼容）', async () => {
    const create = vi.fn(async () => ({}))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'old', lockedVersion: null }, session: null, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    expect(create).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(1)
  })
})
