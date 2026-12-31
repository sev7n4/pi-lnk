import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CharacterCardService } from './character-card.service.js'

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')
const SNAP_V1 = {
  turnaroundUrl: 'https://cdn.example.com/linwan/v1.png',
  turnaroundSource: { source: 'generated', sourceNodeId: 'node-1' },
  anchorPhrase: '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。',
  immutableTraits: { signature: ['左眼下泪痣'] },
  voiceProfileId: 'vp-linwan-1',
}

function makeDeps(overrides: Record<string, any> = {}) {
  const versions: any[] = []
  const bindings: any[] = []
  let cardStatus = 'active'
  const basePrisma = {
    session: { findUnique: async () => ({ id: 's1', userId: 'u1' }) },
    // 替身忠实模拟 DB 的 where 语义，并对「服务层漏传 userId」直接报错：
    // 归属裁决必须来自 CharacterCardService.assertVoiceOwner 的 where.userId（否则 AC4 假绿）
    voiceProfileRecord: {
      findFirst: async ({ where }: any) => {
        if (!where.userId) throw new Error('assertVoiceOwner 必须按 userId 过滤音色归属')
        return where.userId === 'u1' && where.profileId === SNAP_V1.voiceProfileId
          ? { userId: 'u1', profileId: SNAP_V1.voiceProfileId, source: 'cloned', refUrl: '/api/uploads/u1/voice.wav' }
          : null
      },
    },
    characterCard: {
      create: async ({ data }: any) => ({ id: 'c1', ...data }),
      findFirst: async () => ({ id: 'c1', userId: 'u1', status: cardStatus, currentVersionId: versions[versions.length - 1]?.id ?? 'v1' }),
      findMany: async () => [],
      update: async ({ data }: any) => ({ id: 'c1', userId: 'u1', ...data }),
      updateMany: async ({ data }: any) => { if (data.status) cardStatus = data.status; return { count: 1 } },
      delete: async () => ({ id: 'c1' }),
      deleteMany: async () => ({ count: 1 }),
    },
    characterCardVersion: {
      create: async ({ data }: any) => {
        const v = { id: `v${versions.length + 1}`, ...data }
        versions.push(v)
        return v
      },
      findFirst: async ({ where }: any) => versions.find((v) => v.id === where.id) ?? null,
      findMany: async () => versions,
      aggregate: async () => ({ _max: { versionNo: versions.length } }),
    },
    characterCardBinding: {
      count: async () => bindings.length,
      findFirst: async () => bindings[0] ?? null,
      findMany: async ({ where }: any = {}) => {
        if (!where) return bindings
        return bindings.filter((b) =>
          Object.entries(where).every(([k, v]) => b[k] === v),
        )
      },
      upsert: async ({ create }: any) => { bindings.push(create); return create },
      deleteMany: async ({ where }: any = {}) => {
        if (!where) return { count: 0 }
        const before = bindings.length
        for (let i = bindings.length - 1; i >= 0; i--) {
          const b = bindings[i]
          if (Object.entries(where).every(([k, v]) => b[k] === v)) bindings.splice(i, 1)
        }
        return { count: before - bindings.length }
      },
    },
    storyCharacterRef: { findMany: async () => [{ story: { title: '第一季' } }] },
    $transaction: async (fn: any) => fn(basePrisma),
    ...overrides,
  }
  return { deps: { prisma: basePrisma, sha256Hex }, versions, bindings, prisma: basePrisma }
}

describe('CharacterCardService', () => {
  it('AC3 更新追加 v2 且 v1 逐字段不变、digest 变化', async () => {
    const { deps, versions } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })
    await svc.update('u1', 'c1', { snapshot: { ...SNAP_V1, voiceProfileId: 'vp-linwan-1', anchorPhrase: SNAP_V1.anchorPhrase + '她常驻城南旧书店。' } })
    expect(versions).toHaveLength(2)
    expect(versions[0].turnaroundUrl).toBe(SNAP_V1.turnaroundUrl)
    expect(versions[0].digest).not.toBe(versions[1].digest)
    expect(versions[1].versionNo).toBe(2)
  })

  it('AC4 跨用户音色与未登记 profileId 一律拒绝', async () => {
    const { deps } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await expect(svc.create('u2', { name: '林晚', snapshot: SNAP_V1 })).rejects.toThrow(/未登记/)
    await expect(svc.create('u1', { name: '林晚', snapshot: { ...SNAP_V1, voiceProfileId: 'vp-other' } })).rejects.toThrow(/未登记/)
  })

  it('AC4 bind 时画布 Session.userId 与调用者不一致一律拒绝', async () => {
    const { deps } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await expect(svc.bind('u2', { sessionId: 's1', nodeId: 'n1', slot: 'primary', cardVersionId: 'v1' })).rejects.toThrow(/归属/)
  })

  it('AC5 有绑定时删除只归档，零绑定才可物理删', async () => {
    const { deps, bindings, prisma } = makeDeps()
    bindings.push({ id: 'b1', cardVersionId: 'v1' })
    let deleted = false
    prisma.characterCard.deleteMany = async () => { deleted = true; return { count: 1 } }
    const svc = new CharacterCardService(deps as any)
    const r1 = await svc.delete('u1', 'c1')
    expect(r1).toMatchObject({ archived: true })
    expect(deleted).toBe(false)
    bindings.length = 0
    const r2 = await svc.delete('u1', 'c1')
    expect(r2).toMatchObject({ deleted: true })
    expect(deleted).toBe(true)
  })

  it('合规：cloned 音色缺 refUrl 留痕拒绝建卡', async () => {
    const { deps, prisma } = makeDeps()
    prisma.voiceProfileRecord.findFirst = async () => ({ userId: 'u1', profileId: SNAP_V1.voiceProfileId, source: 'cloned', refUrl: null })
    const svc = new CharacterCardService(deps as any)
    await expect(svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })).rejects.toThrow(/refUrl/)
  })
})

/**
 * ⭐⭐ 乙方案落地判据：绑定是 SSOT，画布边只是它的视图。
 *
 * 关键语义：**版本落后**（绑定钉的版本 < 角色卡当前版本）必须被如实标出 ——
 * 旧镜头仍用旧版正是「版本冻结」不变式（不是缺陷），但用户必须能看见它，
 * 否则角色漂移会静默发生。
 */
describe('CharacterCardService：会话绑定事实（锁定边的数据源）', () => {
  it('绑定钉住 v1、角色卡已更新到 v2 ⇒ stale=true 且两侧版本号都对', async () => {
    const { deps, versions, bindings } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })
    await svc.update('u1', 'c1', { snapshot: { ...SNAP_V1, anchorPhrase: SNAP_V1.anchorPhrase + '她常驻城南旧书店。' } })
    expect(versions).toHaveLength(2)

    bindings.push({
      id: 'b1',
      userId: 'u1',
      sessionId: 's1',
      nodeId: 'n1',
      slot: 'primary',
      cardVersionId: versions[0].id,
      sourceNodeId: 'cc1',
      edgeId: 'e-cc1-n1',
    })

    const rows = await svc.getSessionBindings('u1', 's1')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      nodeId: 'n1',
      slot: 'primary',
      boundVersionNo: 1,
      currentVersionNo: 2,
      stale: true,
      sourceNodeId: 'cc1',
      edgeId: 'e-cc1-n1',
    })
  })

  it('绑定钉住当前版本 ⇒ stale=false', async () => {
    const { deps, versions, bindings } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })
    bindings.push({
      id: 'b1',
      userId: 'u1',
      sessionId: 's1',
      nodeId: 'n1',
      slot: 'primary',
      cardVersionId: versions[0].id,
      sourceNodeId: 'cc1',
      edgeId: 'e-cc1-n1',
    })
    const rows = await svc.getSessionBindings('u1', 's1')
    expect(rows[0].stale).toBe(false)
    expect(rows[0].boundVersionNo).toBe(rows[0].currentVersionNo)
  })

  it('⭐ bind 携带来源节点与边锚点 ⇒ 落库（乙方案的一对多来源）', async () => {
    const { deps, bindings } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })
    await svc.bind('u1', {
      sessionId: 's1',
      nodeId: 'n1',
      slot: 'primary',
      cardVersionId: 'v1',
      sourceNodeId: 'cc1',
      edgeId: 'e-cc1-n1',
    })
    expect(bindings[0]).toMatchObject({ sourceNodeId: 'cc1', edgeId: 'e-cc1-n1' })
  })

  it('⭐ 按边解绑 ⇒ 只命中该 edgeId 的绑定', async () => {
    const { deps, bindings } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    bindings.push(
      { id: 'b1', userId: 'u1', sessionId: 's1', nodeId: 'n1', slot: 'primary', cardVersionId: 'v1', sourceNodeId: 'cc1', edgeId: 'e-cc1-n1' },
      { id: 'b2', userId: 'u1', sessionId: 's1', nodeId: 'n2', slot: 'primary', cardVersionId: 'v1', sourceNodeId: 'cc1', edgeId: 'e-cc1-n2' },
    )
    const count = await svc.unbindByEdge('u1', 's1', 'e-cc1-n1')
    expect(count).toBe(1)
    expect(bindings.map((b) => b.id)).toEqual(['b2'])
  })

  it('⭐ 删除角色卡复合节点 ⇒ 按来源节点级联解绑（不留悬空绑定）', async () => {
    const { deps, bindings } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    bindings.push(
      { id: 'b1', userId: 'u1', sessionId: 's1', nodeId: 'n1', slot: 'primary', cardVersionId: 'v1', sourceNodeId: 'cc1', edgeId: 'e-cc1-n1' },
      { id: 'b2', userId: 'u1', sessionId: 's1', nodeId: 'n2', slot: 'primary', cardVersionId: 'v1', sourceNodeId: 'cc2', edgeId: 'e-cc2-n2' },
    )
    const count = await svc.unbindBySourceNode('u1', 's1', 'cc1')
    expect(count).toBe(1)
    expect(bindings.map((b) => b.id)).toEqual(['b2'])
  })

  it('⭐ B′ 自包含快照：create 返回即带三视图图与音色试听字段（live 与历史回放同源）', async () => {
    const { deps } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    const res = await svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })
    expect(res).toMatchObject({
      cardId: 'c1',
      versionId: 'v1',
      versionNo: 1,
      name: '林晚',
      turnaroundUrl: SNAP_V1.turnaroundUrl,
      voiceProfileId: SNAP_V1.voiceProfileId,
      voiceRefUrl: '/api/uploads/u1/voice.wav',
      voiceSource: 'cloned',
    })
  })

  it('⭐ 管理台列表统计：bindingCount = 全部绑定，staleBindingCount = 钉住旧版本的绑定数', async () => {
    const { deps } = makeDeps()
    // 当前版本 v2；v1 被 2 处绑定、v2 被 1 处绑定 => 3 总 / 2 旧版在用
    const prisma = deps.prisma as any
    prisma.characterCard.findMany = async () => [{ id: 'c1', name: '林晚', alias: '', status: 'active', currentVersionId: 'v2', createdAt: new Date(0), updatedAt: new Date(0) }]
    prisma.characterCardVersion.findMany = async () => [{ id: 'v1', versionNo: 1 }, { id: 'v2', versionNo: 2 }]
    prisma.characterCardVersion.findFirst = async ({ where }: any) =>
      [{ id: 'v1', versionNo: 1 }, { id: 'v2', versionNo: 2 }].find((v) => v.id === where.id) ?? null
    prisma.characterCardBinding.findMany = async () => [
      { cardVersionId: 'v1' }, { cardVersionId: 'v1' }, { cardVersionId: 'v2' },
    ]
    const svc = new CharacterCardService(deps as any)
    const rows = await svc.list('u1')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'c1', bindingCount: 3, staleBindingCount: 2 })
  })
})
