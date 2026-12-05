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

const scriptCanvas = {
  nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '第一集剧本正文' } }],
  edges: [],
} as never

function makeTx(overrides: {
  gate?: unknown
  story?: unknown
  update?: ReturnType<typeof vi.fn>
}) {
  const update = overrides.update ?? vi.fn(async () => ({}))
  return {
    pendingInterruption: { findFirst: vi.fn(async () => overrides.gate ?? null) },
    story: {
      findFirst: vi.fn(async () => overrides.story ?? null),
      update,
    },
  } as never
}

const approvedGate = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

describe('ScriptFreezeProjectionService.projectOnTextWrite', () => {
  const svc = new ScriptFreezeProjectionService({} as never)

  it('正例：写 Story 三列，指纹=sha256(content) 前12位', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', scriptCanvas)).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedVersion).toBe(1)
  })

  it('已有 lockedVersion 不覆盖', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 }, update })
    expect(await svc.projectOnTextWrite(tx, 's1', scriptCanvas)).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('非 text-1 节点 / 空白正文不冻结', async () => {
    const tx1 = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    const other = { nodes: [{ id: 'text-2', type: 'text', position: { x: 0, y: 0 }, data: { content: '正文' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', other)).toBe(false)
    const blank = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '  ' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', blank)).toBe(false)
    const promptOnly = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '梗概标题' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', promptOnly)).toBe(false)
    const blankContent = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '  ' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', blankContent)).toBe(false)
  })

  it('找不到 Story 不冻结（sessionId 关联缺失）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, update })
    expect(await svc.projectOnTextWrite(tx, 's1', scriptCanvas)).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('fork 线程 sessionId 查不到门 → 不冻结（查询键严格等于 sessionId）', async () => {
    const findFirst = vi.fn(async () => null)
    const tx = {
      pendingInterruption: { findFirst },
      story: { findFirst: vi.fn(async () => null), update: vi.fn(async () => ({})) },
    } as never
    expect(await svc.projectOnTextWrite(tx, 's1:fork', scriptCanvas)).toBe(false)
    expect(findFirst.mock.calls[0][0].where.threadId).toBe('s1:fork')
  })
})
