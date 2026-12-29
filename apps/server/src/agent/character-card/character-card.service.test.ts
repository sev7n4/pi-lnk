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
      findMany: async () => bindings,
      upsert: async ({ create }: any) => { bindings.push(create); return create },
      deleteMany: async () => ({ count: 1 }),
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
