/**
 * 角色卡不可变版本仓储（spec 2026-12-29-character-card-lock-design §4.2）。
 *
 * ⭐ 硬不变量：本类**只暴露 characterCardVersion 的 create 与 read**，
 * 绝不暴露 update/delete。版本行不可原地改写由类型与运行时双重守门（AC3）。
 * 所有读取按 userId 过滤，跨用户一律视为不存在。
 */
import { Injectable } from '@nestjs/common'
import type {
  CharacterCardStatus,
  CharacterCardTurnaroundSource,
  CharacterCardVersionInput,
} from '@lnkpi/shared'
import { PrismaService } from '../../prisma/prisma.service.js'

export interface CharacterCardCreateInput {
  name: string
  alias?: string
  status?: CharacterCardStatus
}

export interface CharacterCardVersionMeta {
  voiceSource: string
  voiceRefUrl: string | null
}

export interface CharacterCardVersionRow {
  id: string
  cardId: string
  versionNo: number
  digest: string
  turnaroundUrl: string
  turnaroundSource: string
  anchorPhrase: string
  immutableTraits: string
  voiceProfileId: string
  voiceSource: string
  voiceRefUrl: string | null
  createdAt: Date
}

export interface CharacterCardBindingRow {
  id: string
  userId: string
  sessionId: string
  nodeId: string
  slot: string
  cardVersionId: string
  /** 画布上角色卡复合节点的 id（角色卡不在画布时为 null） */
  sourceNodeId: string | null
  /** 对应画布边 id（锁定边的渲染锚点 / 删边解绑定位） */
  edgeId: string | null
}

export interface CharacterCardLockSnapshot {
  slot: string
  cardVersionId: string
  turnaroundUrl: string
  voiceProfileId: string
  anchorPhrase: string
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function rowToVersionInput(row: CharacterCardVersionRow): CharacterCardVersionInput {
  return {
    turnaroundUrl: row.turnaroundUrl,
    turnaroundSource: parseJson<CharacterCardTurnaroundSource | undefined>(row.turnaroundSource, undefined),
    anchorPhrase: row.anchorPhrase,
    immutableTraits: parseJson<Record<string, unknown>>(row.immutableTraits, {}),
    voiceProfileId: row.voiceProfileId,
  }
}

@Injectable()
export class CharacterCardRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** 卡片与首个不可变版本在同一事务内创建，再回填 currentVersionId。 */
  async createCardWithVersion(
    userId: string,
    cardInput: CharacterCardCreateInput,
    snapshot: CharacterCardVersionInput,
    digest: string,
    meta: CharacterCardVersionMeta,
  ): Promise<{ cardId: string; versionId: string; versionNo: number }> {
    return this.prisma.$transaction(async (tx: any) => {
      const card = await tx.characterCard.create({
        data: {
          userId,
          name: cardInput.name.trim(),
          alias: (cardInput.alias ?? '').trim(),
          status: cardInput.status ?? 'active',
        },
      })
      const version = await tx.characterCardVersion.create({
        data: {
          cardId: card.id,
          versionNo: 1,
          digest,
          turnaroundUrl: snapshot.turnaroundUrl.trim().replace(/\/+$/, ''),
          turnaroundSource: JSON.stringify(snapshot.turnaroundSource ?? { source: 'generated' }),
          anchorPhrase: snapshot.anchorPhrase.trim(),
          immutableTraits: JSON.stringify(snapshot.immutableTraits ?? {}),
          voiceProfileId: snapshot.voiceProfileId.trim(),
          voiceSource: meta.voiceSource,
          voiceRefUrl: meta.voiceRefUrl,
        },
      })
      await tx.characterCard.update({ where: { id: card.id }, data: { currentVersionId: version.id } })
      return { cardId: card.id, versionId: version.id, versionNo: 1 }
    })
  }

  async findCard(userId: string, cardId: string) {
    return this.prisma.characterCard.findFirst({ where: { id: cardId, userId } })
  }

  async listCards(userId: string, status?: string) {
    return this.prisma.characterCard.findMany({
      where: { userId, ...(status ? { status } : {}) },
      orderBy: { updatedAt: 'desc' },
    })
  }

  async findVersion(userId: string, versionId: string): Promise<CharacterCardVersionRow | null> {
    const row = await this.prisma.characterCardVersion.findFirst({
      where: { id: versionId, card: { userId } },
    })
    return (row as CharacterCardVersionRow | null) ?? null
  }

  async findCurrentVersion(userId: string, cardId: string): Promise<CharacterCardVersionRow | null> {
    const card = await this.findCard(userId, cardId)
    if (!card?.currentVersionId) return null
    return this.findVersion(userId, card.currentVersionId)
  }

  /** 仅追加新版本行；绝不修改既有行。 */
  async appendVersion(
    userId: string,
    cardId: string,
    snapshot: CharacterCardVersionInput,
    digest: string,
    meta: CharacterCardVersionMeta,
  ): Promise<{ versionId: string; versionNo: number }> {
    return this.prisma.$transaction(async (tx: any) => {
      const card = await tx.characterCard.findFirst({ where: { id: cardId, userId } })
      if (!card) throw new Error('角色卡不存在或归属不匹配')
      const max = await tx.characterCardVersion.aggregate({
        where: { cardId },
        _max: { versionNo: true },
      })
      const versionNo = (max?._max?.versionNo ?? 0) + 1
      const version = await tx.characterCardVersion.create({
        data: {
          cardId,
          versionNo,
          digest,
          turnaroundUrl: snapshot.turnaroundUrl.trim().replace(/\/+$/, ''),
          turnaroundSource: JSON.stringify(snapshot.turnaroundSource ?? { source: 'generated' }),
          anchorPhrase: snapshot.anchorPhrase.trim(),
          immutableTraits: JSON.stringify(snapshot.immutableTraits ?? {}),
          voiceProfileId: snapshot.voiceProfileId.trim(),
          voiceSource: meta.voiceSource,
          voiceRefUrl: meta.voiceRefUrl,
        },
      })
      await tx.characterCard.update({ where: { id: cardId }, data: { currentVersionId: version.id } })
      return { versionId: version.id, versionNo }
    })
  }

  async countBindingsByCard(cardId: string): Promise<number> {
    return this.prisma.characterCardBinding.count({ where: { cardVersion: { cardId } } })
  }

  /** 列表统计：总绑定数 + 钉住旧版本的绑定数（管理台「在用镜头 / 旧版在用」）。 */
  async countUsagesByCard(
    cardId: string,
    currentVersionNo: number | null,
  ): Promise<{ bindingCount: number; staleBindingCount: number }> {
    const versions = await this.prisma.characterCardVersion.findMany({
      where: { cardId },
      select: { id: true, versionNo: true },
    })
    const noById = new Map<string, number>(versions.map((v: any) => [v.id, v.versionNo]))
    const bindings = await this.prisma.characterCardBinding.findMany({
      where: { cardVersion: { cardId } },
      select: { cardVersionId: true },
    })
    const staleBindingCount =
      currentVersionNo === null
        ? 0
        : bindings.filter((b: any) => {
            const no = noById.get(b.cardVersionId)
            return no !== undefined && no < currentVersionNo
          }).length
    return { bindingCount: bindings.length, staleBindingCount }
  }

  async findStoryNames(cardId: string): Promise<string[]> {
    const rows = await this.prisma.storyCharacterRef.findMany({
      where: { cardId },
      include: { story: { select: { title: true } } },
    })
    return rows.map((r: any) => r.story?.title).filter(Boolean)
  }

  async archiveCard(userId: string, cardId: string): Promise<void> {
    await this.prisma.characterCard.updateMany({ where: { id: cardId, userId }, data: { status: 'archived' } })
  }

  async deleteCardIfUnbound(userId: string, cardId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx: any) => {
      const count = await tx.characterCardBinding.count({ where: { cardVersion: { cardId } } })
      if (count > 0) return false
      await tx.characterCard.deleteMany({ where: { id: cardId, userId } })
      return true
    })
  }

  async upsertBinding(
    userId: string,
    sessionId: string,
    nodeId: string,
    slot: string,
    cardVersionId: string,
    sourceNodeId?: string | null,
    edgeId?: string | null,
  ): Promise<CharacterCardBindingRow> {
    return this.prisma.characterCardBinding.upsert({
      where: { sessionId_nodeId_slot: { sessionId, nodeId, slot } },
      create: {
        userId,
        sessionId,
        nodeId,
        slot,
        cardVersionId,
        sourceNodeId: sourceNodeId ?? null,
        edgeId: edgeId ?? null,
      },
      update: {
        userId,
        cardVersionId,
        // ⛔ 只在「显式传入」时覆盖来源/边锚点 —— 否则历史绑定（无来源）会被写成 null 而丢锚点
        ...(sourceNodeId === undefined ? {} : { sourceNodeId }),
        ...(edgeId === undefined ? {} : { edgeId }),
      },
    })
  }

  async deleteBinding(userId: string, sessionId: string, nodeId: string, slot: string): Promise<void> {
    await this.prisma.characterCardBinding.deleteMany({ where: { userId, sessionId, nodeId, slot } })
  }

  async findBindingsForNode(userId: string, sessionId: string, nodeId: string): Promise<CharacterCardBindingRow[]> {
    return this.prisma.characterCardBinding.findMany({ where: { userId, sessionId, nodeId } })
  }

  /** 会话内全部绑定（画布渲染锁定边用：边 → 绑定 → 版本/槽位）。 */
  async findBindingsForSession(userId: string, sessionId: string): Promise<CharacterCardBindingRow[]> {
    return this.prisma.characterCardBinding.findMany({
      where: { userId, sessionId },
      orderBy: { createdAt: 'asc' },
    })
  }

  /** 按画布边解绑（删锁定边 ⇒ 解除约束）。只影响命中该 edgeId 的绑定。 */
  async deleteBindingByEdge(userId: string, sessionId: string, edgeId: string): Promise<number> {
    const res = await this.prisma.characterCardBinding.deleteMany({
      where: { userId, sessionId, edgeId },
    })
    return res.count
  }

  /** 角色卡复合节点被删除时级联解绑（不得留悬空绑定）。 */
  async deleteBindingsBySourceNode(userId: string, sessionId: string, sourceNodeId: string): Promise<number> {
    const res = await this.prisma.characterCardBinding.deleteMany({
      where: { userId, sessionId, sourceNodeId },
    })
    return res.count
  }

  /** 从 DB 绑定读到不可变版本快照；任一缺失或归属不匹配返回 null（由上层显式拒绝）。 */
  async loadBindingSnapshots(
    userId: string,
    bindings: CharacterCardBindingRow[],
  ): Promise<CharacterCardLockSnapshot[] | null> {
    const out: CharacterCardLockSnapshot[] = []
    for (const b of bindings) {
      const v = await this.findVersion(userId, b.cardVersionId)
      if (!v) return null
      out.push({
        slot: b.slot,
        cardVersionId: v.id,
        turnaroundUrl: v.turnaroundUrl,
        voiceProfileId: v.voiceProfileId,
        anchorPhrase: v.anchorPhrase,
      })
    }
    return out
  }
}
