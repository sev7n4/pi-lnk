import { describe, expect, it, vi } from 'vitest'
import { isPinVersionApproved, PinVersionProjectionService } from './pin-version-projection.service'

const approvedGate = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', question: '确认采用这一版吗' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

function makeCanvas(overrides: {
  versionId?: string
  versions?: Array<{ id: string; url: string }>
  type?: string
  pinnedVersionId?: string
  extraNode?: unknown
} = {}) {
  const nodes: Array<Record<string, unknown>> = [{
    id: 'image-1',
    type: overrides.type ?? 'image',
    position: { x: 0, y: 0 },
    data: {
      url: 'https://img/current.png',
      currentVersionId: overrides.versionId === undefined ? 'ver-2' : overrides.versionId,
      imageVersions: overrides.versions ?? [
        { id: 'ver-1', url: 'https://img/old.png' },
        { id: 'ver-2', url: 'https://img/current.png' },
      ],
      ...(overrides.pinnedVersionId !== undefined ? { pinnedVersionId: overrides.pinnedVersionId } : {}),
    },
  }]
  if (overrides.extraNode) nodes.push(overrides.extraNode as Record<string, unknown>)
  return { nodes, edges: [] } as never
}

function makeTx(overrides: {
  gate?: unknown
  update?: ReturnType<typeof vi.fn>
} = {}) {
  const update = overrides.update ?? vi.fn(async () => ({}))
  return {
    pendingInterruption: { findFirst: vi.fn(async () => overrides.gate === undefined ? approvedGate : overrides.gate) },
    session: { update },
  } as never
}

function writtenCanvas(update: ReturnType<typeof vi.fn>): { nodes: Array<{ id: string; data: Record<string, unknown> }> } {
  const [arg] = update.mock.calls[0] as [{ where: { id: string }; data: { canvasData: string } }]
  return JSON.parse(arg.data.canvasData)
}

const svc = new PinVersionProjectionService({} as never)

describe('isPinVersionApproved', () => {
  it('answered + 含 plan_confirm 问题 + execute + 无 note 即通过（不要求额外 intent）', () => {
    expect(isPinVersionApproved(approvedGate)).toBe(true)
  })

  it('未 answered / 无 plan_confirm 问题 / 带 note / 非 execute 均拒绝', () => {
    expect(isPinVersionApproved({ ...approvedGate, status: 'pending' })).toBe(false)
    expect(isPinVersionApproved({ ...approvedGate, questionsJson: JSON.stringify([{ id: 'other' }]) })).toBe(false)
    expect(isPinVersionApproved({ ...approvedGate, answerJson: JSON.stringify({ plan_confirm: ['execute'], __note: '再改改' }) })).toBe(false)
    expect(isPinVersionApproved({ ...approvedGate, answerJson: JSON.stringify({ plan_confirm: ['refine'] }) })).toBe(false)
    expect(isPinVersionApproved({ ...approvedGate, questionsJson: '{bad' })).toBe(false)
  })
})

describe('PinVersionProjectionService.projectOnAccepted（候选 B：画布节点锚）', () => {
  it('门未 answered ⇒ 不写画布', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: { ...approvedGate, status: 'pending' }, update })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('currentVersionId 不在该节点版本链内 ⇒ 不写（禁造数）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    const canvas = makeCanvas({ versionId: 'ver-forged' })
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('合法确认 ⇒ 画布节点 data.pinnedVersionId 落值，节点其余字段与其它节点原样保留', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    const canvas = makeCanvas({
      extraNode: { id: 'text-1', type: 'text', position: { x: 1, y: 1 }, data: { content: '正文' } },
    })
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1'])).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
    const [arg] = update.mock.calls[0] as [{ where: { id: string }; data: { canvasData: string } }]
    expect(arg.where).toEqual({ id: 's1' })
    const written = writtenCanvas(update)
    const node = written.nodes.find((n) => n.id === 'image-1')!
    expect(node.data.pinnedVersionId).toBe('ver-2')
    expect(node.data.currentVersionId).toBe('ver-2')
    expect(node.data.imageVersions).toHaveLength(2)
    const text = written.nodes.find((n) => n.id === 'text-1')!
    expect(text.data).toEqual({ content: '正文' })
  })

  it('latest-wins 幂等：已钉同值 ⇒ no-op 不写', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    const canvas = makeCanvas({ pinnedVersionId: 'ver-2' })
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('latest-wins 覆盖：已钉旧版本 ⇒ 新验收版本覆盖', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    const canvas = makeCanvas({ pinnedVersionId: 'ver-1' })
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1'])).toBe(true)
    const written = writtenCanvas(update)
    expect(written.nodes.find((n) => n.id === 'image-1')!.data.pinnedVersionId).toBe('ver-2')
  })

  it('changedNodeIds 外的节点 / 非 image 节点不参与', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-other'])).toBe(false)
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas({ type: 'text' }), ['image-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('多变更节点各钉各的版本（节点级锚无跨节点歧义）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    const canvas = makeCanvas({
      extraNode: {
        id: 'image-2', type: 'image', position: { x: 0, y: 0 },
        data: {
          url: 'https://img/b.png',
          currentVersionId: 'b-1',
          imageVersions: [{ id: 'b-1', url: 'https://img/b.png' }],
        },
      },
    })
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1', 'image-2'])).toBe(true)
    const written = writtenCanvas(update)
    expect(written.nodes.find((n) => n.id === 'image-1')!.data.pinnedVersionId).toBe('ver-2')
    expect(written.nodes.find((n) => n.id === 'image-2')!.data.pinnedVersionId).toBe('b-1')
  })

  it('节点 data 缺失/非对象 ⇒ 该节点跳过，不写', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ update })
    const canvas = {
      nodes: [{ id: 'image-1', type: 'image', position: { x: 0, y: 0 } }],
      edges: [],
    } as never
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })
})
