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
} = {}) {
  return {
    nodes: [{
      id: 'image-1',
      type: overrides.type ?? 'image',
      position: { x: 0, y: 0 },
      data: {
        currentVersionId: overrides.versionId === undefined ? 'ver-2' : overrides.versionId,
        imageVersions: overrides.versions ?? [
          { id: 'ver-1', url: 'https://img/old.png' },
          { id: 'ver-2', url: 'https://img/current.png' },
        ],
      },
    }],
    edges: [],
  } as never
}

function makeTx(overrides: {
  gate?: unknown
  materials?: unknown[]
  updateMany?: ReturnType<typeof vi.fn>
} = {}) {
  const updateMany = overrides.updateMany ?? vi.fn(async () => ({ count: 1 }))
  return {
    pendingInterruption: { findFirst: vi.fn(async () => overrides.gate === undefined ? approvedGate : overrides.gate) },
    material: {
      findMany: vi.fn(async () => overrides.materials ?? [{
        id: 'mat-1',
        status: 'completed',
        url: null,
        metadata: JSON.stringify({
          authority: {
            face: { level: 'primary', pinnedVersion: 2 },
            firstFrame: { level: 'fallback' },
          },
          referenceImages: ['https://img/current.png'],
          model: 'model-a',
          chargedPoints: 7,
        }),
      }]),
      updateMany,
    },
  } as never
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

describe('PinVersionProjectionService.projectOnAccepted', () => {
  it('门未 answered ⇒ 不查询素材、不写', async () => {
    const tx = makeTx({ gate: { ...approvedGate, status: 'pending' } })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-1'])).toBe(false)
    expect(tx.material.findMany).not.toHaveBeenCalled()
    expect(tx.material.updateMany).not.toHaveBeenCalled()
  })

  it('currentVersionId 不在该节点版本链内 ⇒ 不写（禁造数）', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = makeTx({ updateMany })
    const canvas = makeCanvas({ versionId: 'ver-forged' })
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1'])).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('合法确认 ⇒ 按 shot.sessionId 反查素材并写入已有维度的 pinnedVersionId，保留历史整数位与其它元数据', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = makeTx({ updateMany })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-1'])).toBe(true)
    expect(tx.material.findMany).toHaveBeenCalledWith({
      where: { shot: { sessionId: 's1' } },
      select: { id: true, status: true, metadata: true, url: true },
    })
    expect(updateMany).toHaveBeenCalledTimes(1)
    const [arg] = updateMany.mock.calls[0] as [{ where: { id: string; metadata: string }, data: { metadata: string } }]
    expect(arg.where).toEqual({ id: 'mat-1', metadata: JSON.stringify({
      authority: {
        face: { level: 'primary', pinnedVersion: 2 },
        firstFrame: { level: 'fallback' },
      },
      referenceImages: ['https://img/current.png'],
      model: 'model-a',
      chargedPoints: 7,
    }) })
    const written = JSON.parse(arg.data.metadata)
    expect(written.authority.face).toEqual({ level: 'primary', pinnedVersion: 2, pinnedVersionId: 'ver-2' })
    expect(written.authority.firstFrame).toEqual({ level: 'fallback', pinnedVersionId: 'ver-2' })
    expect(written.authority.scene).toBeUndefined()
    expect(written.referenceImages).toEqual(['https://img/current.png'])
    expect(written.model).toBe('model-a')
    expect(written.chargedPoints).toBe(7)
  })

  it('幂等：已有非空 pinnedVersionId 不覆盖、不写行', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = makeTx({
      updateMany,
      materials: [{
        id: 'mat-1', status: 'completed', url: null,
        metadata: JSON.stringify({
          authority: { face: { level: 'primary', pinnedVersion: 9, pinnedVersionId: 'ver-1' } },
          referenceImages: ['https://img/current.png'],
        }),
      }],
    })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-1'])).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('非 completed 素材 / URL 不匹配 ⇒ 不写', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const base = {
      id: 'mat-1', status: 'idle', url: 'https://img/current.png',
      metadata: JSON.stringify({
        authority: { face: { level: 'primary' } },
        referenceImages: ['https://img/current.png'],
      }),
    }
    const tx1 = makeTx({ updateMany, materials: [base] })
    expect(await svc.projectOnAccepted(tx1, 's1', makeCanvas(), ['image-1'])).toBe(false)
    const tx2 = makeTx({
      updateMany,
      materials: [{ ...base, status: 'completed', metadata: JSON.stringify({
        authority: { face: { level: 'primary' } },
        referenceImages: ['https://img/other.png'],
      }) }],
    })
    expect(await svc.projectOnAccepted(tx2, 's1', makeCanvas(), ['image-1'])).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('metadata 非法 JSON ⇒ fail-closed 不写', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = makeTx({ updateMany, materials: [{ id: 'mat-1', status: 'completed', url: null, metadata: '{bad' }] })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-1'])).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('同一素材被两个变更节点以不同版本命中 ⇒ 歧义跳过', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = makeTx({ updateMany })
    const canvas = {
      nodes: [
        makeCanvas().nodes[0],
        {
          id: 'image-2', type: 'image', position: { x: 0, y: 0 },
          data: {
            currentVersionId: 'ver-1',
            imageVersions: [{ id: 'ver-1', url: 'https://img/current.png' }],
          },
        },
      ],
      edges: [],
    } as never
    expect(await svc.projectOnAccepted(tx, 's1', canvas, ['image-1', 'image-2'])).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('changedNodeIds 外的节点 / 非 image 节点不参与', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const tx = makeTx({ updateMany })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-other'])).toBe(false)
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas({ type: 'text' }), ['image-1'])).toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('CAS count=0（读后 metadata 已被并发改动）⇒ 不宣称成功、不覆盖新 metadata', async () => {
    const originalMetadata = JSON.stringify({
      authority: { face: { level: 'primary' } },
      referenceImages: ['https://img/current.png'],
    })
    let currentMetadata = originalMetadata
    const updateMany = vi.fn(async ({ where }: { where: { id: string; metadata: string } }) => {
      // 模拟并发写入：读后 metadata 已变化 ⇒ 带原字符串的 CAS 必然落空
      currentMetadata = JSON.stringify({ authority: {}, model: 'concurrent' })
      return { count: where.metadata === currentMetadata ? 1 : 0 }
    })
    const tx = makeTx({
      updateMany,
      materials: [{ id: 'mat-1', status: 'completed', url: null, metadata: originalMetadata }],
    })
    expect(await svc.projectOnAccepted(tx, 's1', makeCanvas(), ['image-1'])).toBe(false)
    expect(updateMany).toHaveBeenCalledTimes(1)
    const [arg] = updateMany.mock.calls[0] as [{ where: { id: string; metadata: string }, data: { metadata: string } }]
    expect(arg.where).toEqual({ id: 'mat-1', metadata: originalMetadata })
    expect(JSON.parse(arg.data.metadata).authority.face).toEqual({ level: 'primary', pinnedVersionId: 'ver-2' })
    expect(currentMetadata).not.toContain('pinnedVersionId')
  })
})
