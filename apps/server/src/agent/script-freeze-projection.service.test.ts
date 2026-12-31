import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  ScriptFreezeProjectionService,
  computeScriptFreezeHash,
  computeScriptFreezeManifestHash,
  isScriptFreezeApproved,
  verifyScriptFreeze,
} from './script-freeze-projection.service'

const approved = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

/** C2 首集样片的 ask_user 门（答在冻结批准之后；**无** script_freeze intent）。 */
const c2Gate = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'c2_continue', question: '第 1 集就按这个风格和节奏往下写吗？', options: [] }]),
  answerJson: JSON.stringify({ c2_continue: ['继续写'] }),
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

/**
 * 2027-01-01（规格 `2027-01-01-per-episode-script-pipeline-design.md` D6 / AC-5）：
 * 冻结指纹 v2 = 全 N 集清单摘要；核验必须覆盖**全 N 集**（旧 v1 只锚单个节点 ⇒ 改 EP02 不报）。
 */
describe('computeScriptFreezeManifestHash（全 N 集清单摘要 v2）', () => {
  it('同集合不同顺序 ⇒ 同 hash（按集号升序确定性）', () => {
    const a = computeScriptFreezeManifestHash([
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
    ])
    const b = computeScriptFreezeManifestHash([
      { episode: 2, content: 'EP02' },
      { episode: 1, content: 'EP01' },
    ])
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{12}$/)
  })

  it('改任意一集一字 / 增删一集 ⇒ hash 必变', () => {
    const base = computeScriptFreezeManifestHash([
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
    ])
    expect(computeScriptFreezeManifestHash([
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02!' },
    ])).not.toBe(base)
    expect(computeScriptFreezeManifestHash([{ episode: 1, content: 'EP01' }])).not.toBe(base)
    expect(computeScriptFreezeManifestHash([
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
      { episode: 3, content: 'EP03' },
    ])).not.toBe(base)
  })

  it('正文首尾空白不影响摘要（trim 口径，与 v1 一致）', () => {
    expect(computeScriptFreezeManifestHash([{ episode: 1, content: '  A  ' }]))
      .toBe(computeScriptFreezeManifestHash([{ episode: 1, content: 'A' }]))
  })

  it('摘要本体复用 computeScriptFreezeHash（12 hex 截断，唯一 hash 口径）', () => {
    const manifest = computeScriptFreezeManifestHash([{ episode: 1, content: 'A' }])
    expect(manifest).toBe(computeScriptFreezeHash(JSON.stringify([[1, 'A']])))
  })
})

describe('verifyScriptFreeze（v1 旧口径 / v2 清单摘要）', () => {
  const manifestOf = (list: Array<[number, string]>) =>
    computeScriptFreezeManifestHash(list.map(([episode, content]) => ({ episode, content })))

  it('未冻结（lockedVersion / contentHash 缺）⇒ script_not_frozen', () => {
    expect(verifyScriptFreeze(null, [{ episode: 1, content: 'A' }], 1)).toBe('script_not_frozen')
    expect(verifyScriptFreeze({ lockedVersion: null, contentHash: 'x' }, [{ episode: 1, content: 'A' }], 1)).toBe('script_not_frozen')
    expect(verifyScriptFreeze({ lockedVersion: 2, contentHash: null }, [{ episode: 1, content: 'A' }], 1)).toBe('script_not_frozen')
  })

  it('v2：全 N 集齐且摘要相等 ⇒ 通过', () => {
    const hash = manifestOf([[1, 'EP01'], [2, 'EP02']])
    expect(verifyScriptFreeze({ lockedVersion: 2, contentHash: hash }, [
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
    ], 2)).toBeUndefined()
  })

  it('v2：只改 EP02 而 EP01 不动 ⇒ script_modified_after_freeze（旧「任一命中即通过」的洞）', () => {
    const hash = manifestOf([[1, 'EP01'], [2, 'EP02']])
    expect(verifyScriptFreeze({ lockedVersion: 2, contentHash: hash }, [
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02 被改' },
    ], 2)).toBe('script_modified_after_freeze')
  })

  it('v2：删一集 / 多一集 / 缺号 ⇒ script_modified_after_freeze', () => {
    const hash = manifestOf([[1, 'EP01'], [2, 'EP02'], [3, 'EP03']])
    expect(verifyScriptFreeze({ lockedVersion: 2, contentHash: hash }, [
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
    ], 3)).toBe('script_modified_after_freeze')
    expect(verifyScriptFreeze({ lockedVersion: 2, contentHash: hash }, [
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
      { episode: 3, content: 'EP03' },
      { episode: 4, content: 'EP04' },
    ], 3)).toBe('script_modified_after_freeze')
    // 集号集合是 [1, 3]（缺 2）⇒ 非法
    expect(verifyScriptFreeze({ lockedVersion: 2, contentHash: hash }, [
      { episode: 1, content: 'EP01' },
      { episode: 3, content: 'EP03' },
    ], 3)).toBe('script_modified_after_freeze')
  })

  it('v1 存量 Story：保留「任一命中即通过」旧语义（不误杀旧数据）', () => {
    const legacy = createHash('sha256').update('EP01', 'utf8').digest('hex').slice(0, 12)
    expect(verifyScriptFreeze({ lockedVersion: 1, contentHash: legacy }, [
      { episode: 1, content: 'EP01' },
      { episode: 2, content: 'EP02' },
    ], 2)).toBeUndefined()
    expect(verifyScriptFreeze({ lockedVersion: 1, contentHash: legacy }, [
      { episode: 1, content: '被改过' },
    ], 1)).toBe('script_modified_after_freeze')
  })
})

const s4Node = (id: string, ep: number, content: string) => ({
  id,
  type: 'text',
  position: { x: 0, y: 0 },
  data: { title: `EP0${ep} 剧本 · 某剧`, content },
})

function canvasOf(nodes: unknown[]) {
  return { nodes, edges: [] } as never
}

function makeTx(overrides: {
  gates?: unknown[]
  gate?: unknown
  story?: unknown
  session?: unknown
  update?: ReturnType<typeof vi.fn>
  create?: ReturnType<typeof vi.fn>
  findMany?: ReturnType<typeof vi.fn>
}) {
  const update = overrides.update ?? vi.fn(async () => ({}))
  const create = overrides.create ?? vi.fn(async () => ({ id: 'story-healed' }))
  const gates = overrides.gates ?? (overrides.gate ? [overrides.gate] : [])
  const findMany = overrides.findMany ?? vi.fn(async () => gates)
  return {
    pendingInterruption: { findMany, findFirst: vi.fn(async () => gates[0] ?? null) },
    session: { findUnique: vi.fn(async () => overrides.session ?? null) },
    story: {
      findFirst: vi.fn(async () => overrides.story ?? null),
      create,
      update,
    },
  } as never
}

/**
 * 写路径 v2（规格 D6）：指纹 = **画布上全部 S4 集节点**的清单摘要（不再看 changedNodeIds 首个 text 节点）；
 * 集号未齐不冻；批准事实按 intent 查最近一条 script_freeze 门。
 */
describe('ScriptFreezeProjectionService.projectOnTextWrite（v2 清单摘要）', () => {
  const svc = new ScriptFreezeProjectionService({} as never)

  it('正例：单集 S4 节点 + 已批准 ⇒ 写 Story（清单摘要 + lockedVersion=2）', async () => {
    const update = vi.fn(async () => ({}))
    const canvas = canvasOf([s4Node('n1', 1, '第一集剧本正文')])
    const tx = makeTx({ gate: approved, story: { id: 'story-1', sessionId: 's1', lockedVersion: null }, update })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(true)
    const data = update.mock.calls[0]![0].data
    expect(data.contentHash).toBe(computeScriptFreezeManifestHash([{ episode: 1, content: '第一集剧本正文' }]))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedVersion).toBe(2)
  })

  it('多集（N=2）：摘要覆盖全部 S4 集节点，与 changedNodeIds 里改了哪个节点无关', async () => {
    const update = vi.fn(async () => ({}))
    const canvas = canvasOf([s4Node('n1', 1, 'EP01 正文'), s4Node('n2', 2, 'EP02 正文')])
    const tx = makeTx({
      gate: approved,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null, episodeCount: 2 },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n2'])).toBe(true)
    expect(update.mock.calls[0]![0].data.contentHash).toBe(computeScriptFreezeManifestHash([
      { episode: 1, content: 'EP01 正文' },
      { episode: 2, content: 'EP02 正文' },
    ]))
  })

  it('AC-1 反例：集号未齐（EP01 有、EP02 缺，N=2）⇒ 不冻结、不落锁', async () => {
    const update = vi.fn(async () => ({}))
    const canvas = canvasOf([s4Node('n1', 1, 'EP01 正文')])
    const tx = makeTx({
      gate: approved,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null, episodeCount: 2 },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('AC-6（F-4 写路径侧）：C2 首集样片门答在冻结批准之后 ⇒ 仍能投影（按 intent 找门）', async () => {
    const update = vi.fn(async () => ({}))
    const canvas = canvasOf([s4Node('n1', 1, 'EP01 正文')])
    const tx = makeTx({
      gates: [c2Gate, approved], // createdAt 倒序：C2 在后
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('最近一条 script_freeze 门带 note（refine）⇒ 不冻结', async () => {
    const noteGate = {
      status: 'answered',
      questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
      answerJson: JSON.stringify({ plan_confirm: ['execute'], __note: '把结局改掉' }),
    }
    const canvas = canvasOf([s4Node('n1', 1, 'EP01 正文')])
    const tx = makeTx({ gates: [noteGate, approved], story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(false)
  })

  it('反例：无 S4 节点（prompt-only / 空白 / 非 text / 旧形态标题）⇒ 不冻结', async () => {
    const canvasCases = [
      canvasOf([{ id: 't', type: 'text', position: { x: 0, y: 0 }, data: { title: 'EP01 剧本 · 某剧', prompt: '标题' } }]),
      canvasOf([{ id: 't', type: 'text', position: { x: 0, y: 0 }, data: { title: 'EP01 剧本 · 某剧', content: '   ' } }]),
      canvasOf([{ id: 't', type: 'image', position: { x: 0, y: 0 }, data: { title: 'EP01 剧本 · 某剧', content: '正文' } }]),
      canvasOf([{ id: 't', type: 'text', position: { x: 0, y: 0 }, data: { title: 'EP01 归来 · 声纹追凶', content: '正文' } }]),
    ]
    for (const canvas of canvasCases) {
      const tx = makeTx({ gate: approved, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
      expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['t'])).toBe(false)
    }
  })

  it('已有 lockedVersion ⇒ 不覆盖（幂等）', async () => {
    const update = vi.fn(async () => ({}))
    const canvas = canvasOf([s4Node('n1', 1, 'EP01 正文')])
    const tx = makeTx({ gate: approved, story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 }, update })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('无 Story + session 存在 + S4 齐 ⇒ 自愈建行（lockedVersion=2 + 清单摘要）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const canvas = canvasOf([s4Node('n1', 1, '第一集剧本正文')])
    const tx = makeTx({ gate: approved, story: null, session: { userId: 'user-1', title: '复测-剧本冻结' }, create })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(true)
    expect(create.mock.calls[0]![0].data).toMatchObject({
      userId: 'user-1',
      title: '复测-剧本冻结',
      sessionId: 's1',
      contentHash: computeScriptFreezeManifestHash([{ episode: 1, content: '第一集剧本正文' }]),
      lockedAt: expect.any(Date),
      lockedVersion: 2,
    })
  })

  it('无 Story + session 不存在 ⇒ fail-closed，不建行不落锁', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const canvas = canvasOf([s4Node('n1', 1, '第一集剧本正文')])
    const tx = makeTx({ gate: approved, story: null, session: null, create })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
  })

  it('fork 线程 sessionId 查不到门 ⇒ 不冻结（查询键严格等于 sessionId）', async () => {
    const findMany = vi.fn(async () => [])
    const canvas = canvasOf([s4Node('n1', 1, '第一集剧本正文')])
    const tx = { pendingInterruption: { findMany }, story: { findFirst: vi.fn(async () => null) } } as never
    expect(await svc.projectOnTextWrite(tx, 's1:fork', canvas, ['n1'])).toBe(false)
    expect(findMany.mock.calls[0]![0].where.threadId).toBe('s1:fork')
  })

  it('既有未锁 Story 走 update 落锁（旧会话兼容）', async () => {
    const create = vi.fn(async () => ({}))
    const update = vi.fn(async () => ({}))
    const canvas = canvasOf([s4Node('n1', 1, '第一集剧本正文')])
    const tx = makeTx({ gate: approved, story: { id: 'old', lockedVersion: null }, session: null, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['n1'])).toBe(true)
    expect(create).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(1)
  })
})
