/**
 * 角色卡领域服务（spec 2026-12-29-character-card-lock-design §4 / §6）。
 *
 * 全部 DB 与归属裁决集中于此；pi-runtime internal 端点与用户 JWT 端点共用同一实例，
 * 零规则复刻。版本行不可变由 CharacterCardRepository 保证，本服务只追加、不改写。
 */
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import {
  canonicalCharacterSnapshot,
  characterSnapshotDigest,
  describeCharacterCardImpact,
  parseUploadRefPath,
  validateCharacterCardVersion,
  type CharacterCardVersionInput,
} from '@lnkpi/shared'
import type { PrismaService } from '../../prisma/prisma.service.js'
import {
  CharacterCardRepository,
  rowToVersionInput,
  type CharacterCardBindingRow,
  type CharacterCardLockSnapshot,
} from './character-card.repository.js'

export interface CharacterCardServiceDeps {
  prisma: PrismaService
  sha256Hex: (s: string) => string
}

export interface CreateCharacterCardInput {
  name: string
  alias?: string
  snapshot: CharacterCardVersionInput
}

export interface UpdateCharacterCardInput {
  name?: string
  alias?: string
  snapshot?: CharacterCardVersionInput
}

export interface BindCharacterCardInput {
  sessionId: string
  nodeId: string
  slot?: string
  cardVersionId: string
  /** 画布上角色卡复合节点的 id（乙方案：来源锚点，角色卡不在画布时可省略）。 */
  sourceNodeId?: string
  /** 对应画布边 id（乙方案：边是绑定的视图，此处是渲染锚点 + 删边解绑定位）。 */
  edgeId?: string
}

@Injectable()
export class CharacterCardService {
  private readonly prisma: PrismaService
  private readonly sha256Hex: (s: string) => string
  readonly repo: CharacterCardRepository

  constructor(deps: CharacterCardServiceDeps) {
    this.prisma = deps.prisma
    this.sha256Hex = deps.sha256Hex
    this.repo = new CharacterCardRepository(deps.prisma)
  }

  private async assertSessionOwner(userId: string, sessionId: string): Promise<void> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } })
    if (!session || session.userId !== userId) throw new ForbiddenException('画布归属不匹配')
  }

  private async assertVoiceOwner(userId: string, voiceProfileId: string): Promise<{ source: string; refUrl: string | null }> {
    const record = await this.prisma.voiceProfileRecord.findFirst({
      where: { userId, profileId: voiceProfileId },
    })
    if (!record) throw new BadRequestException('音色未登记或归属不匹配')
    if (record.source === 'cloned') {
      const ref = String(record.refUrl ?? '').trim()
      const rel = parseUploadRefPath(ref) ?? /^\/uploads\/([^/]+)\/([^/?#]+)/.exec(ref)
      if (!rel) {
        throw new BadRequestException('cloned 音色缺少合规 refUrl 留痕，拒绝建卡')
      }
    }
    return { source: record.source, refUrl: record.refUrl ?? null }
  }

  private digestOf(snapshot: CharacterCardVersionInput): string {
    return characterSnapshotDigest(snapshot, this.sha256Hex)
  }

  /**
   * SSE 产物卡 B′ 的自包含展示快照（spec 2026-12-30-character-card-canvas-lock-edge-design.md §3 / §8.1.2）。
   *
   * 角色卡是 user 级资产而非画布节点，没有 node_status / artifact 事件 ⇒ 让 create/update
   * 的返回值直接携带 B′ 所需字段，使 `tool_result` 单帧即自包含：live SSE 与历史
   * executionEvents 重放同一通道、零异步回读、零第二份真相。
   */
  private presentationSnapshotOf(
    name: string,
    snapshot: CharacterCardVersionInput,
    voice: { source: string; refUrl: string | null },
  ) {
    return {
      name,
      turnaroundUrl: String(snapshot.turnaroundUrl ?? '').trim().replace(/\/+$/, ''),
      voiceProfileId: String(snapshot.voiceProfileId ?? '').trim(),
      voiceRefUrl: voice.refUrl ?? null,
      voiceSource: voice.source,
    }
  }

  async create(userId: string, input: CreateCharacterCardInput) {
    const name = String(input?.name ?? '').trim()
    if (!name) throw new BadRequestException('角色卡名称必填')
    const snapshot = input?.snapshot
    const check = validateCharacterCardVersion(snapshot as CharacterCardVersionInput)
    if (!check.ok) throw new BadRequestException(check.reason)
    const voice = await this.assertVoiceOwner(userId, snapshot.voiceProfileId)
    const digest = this.digestOf(snapshot)
    const created = await this.repo.createCardWithVersion(
      userId,
      { name, alias: input.alias, status: 'active' },
      snapshot,
      digest,
      { voiceSource: voice.source, voiceRefUrl: voice.refUrl },
    )
    return { ...created, ...this.presentationSnapshotOf(name, snapshot, voice) }
  }

  async list(userId: string, status?: string) {
    const cards = await this.repo.listCards(userId, status)
    return Promise.all(
      cards.map(async (card: any) => {
        const version = card.currentVersionId ? await this.repo.findVersion(userId, card.currentVersionId) : null
        const usage = await this.repo.countUsagesByCard(card.id, version?.versionNo ?? null)
        return {
          id: card.id,
          name: card.name,
          alias: card.alias,
          status: card.status,
          currentVersionId: card.currentVersionId,
          currentVersion: version ? rowToVersionInput(version) : null,
          digest: version?.digest ?? null,
          ...usage,
          createdAt: card.createdAt,
          updatedAt: card.updatedAt,
        }
      }),
    )
  }

  async get(userId: string, cardId: string) {
    const card = await this.repo.findCard(userId, cardId)
    if (!card) throw new NotFoundException('角色卡不存在或归属不匹配')
    const versions = await this.prisma.characterCardVersion.findMany({
      where: { cardId },
      orderBy: { versionNo: 'desc' },
    })
    const impact = await this.getImpact(userId, cardId)
    return {
      id: card.id,
      name: card.name,
      alias: card.alias,
      status: card.status,
      currentVersionId: card.currentVersionId,
      versions: versions.map((v: any) => ({
        id: v.id,
        versionNo: v.versionNo,
        digest: v.digest,
        ...rowToVersionInput(v),
        voiceSource: v.voiceSource,
        voiceRefUrl: v.voiceRefUrl,
        createdAt: v.createdAt,
      })),
      impact,
    }
  }

  async update(userId: string, cardId: string, input: UpdateCharacterCardInput) {
    const card = await this.repo.findCard(userId, cardId)
    if (!card) throw new NotFoundException('角色卡不存在或归属不匹配')
    const meta: Record<string, unknown> = {}
    if (input.name !== undefined) {
      const name = String(input.name).trim()
      if (!name) throw new BadRequestException('角色卡名称不能为空')
      meta.name = name
    }
    if (input.alias !== undefined) meta.alias = String(input.alias).trim()
    if (Object.keys(meta).length) {
      await this.prisma.characterCard.updateMany({ where: { id: cardId, userId }, data: meta })
    }
    if (!input.snapshot) {
      return { cardId, currentVersionId: card.currentVersionId, versionNo: null }
    }
    const check = validateCharacterCardVersion(input.snapshot)
    if (!check.ok) throw new BadRequestException(check.reason)
    const voice = await this.assertVoiceOwner(userId, input.snapshot.voiceProfileId)
    const digest = this.digestOf(input.snapshot)
    const canonical = canonicalCharacterSnapshot(input.snapshot)
    const current = card.currentVersionId ? await this.repo.findVersion(userId, card.currentVersionId) : null
    if (current && canonicalCharacterSnapshot(rowToVersionInput(current)) === canonical) {
      return { cardId, currentVersionId: current.id, versionNo: current.versionNo, digest, unchanged: true }
    }
    const appended = await this.repo.appendVersion(
      userId,
      cardId,
      input.snapshot,
      digest,
      { voiceSource: voice.source, voiceRefUrl: voice.refUrl },
    )
    return {
      cardId,
      ...appended,
      digest,
      ...this.presentationSnapshotOf(String(meta.name ?? card.name), input.snapshot, voice),
    }
  }

  async delete(userId: string, cardId: string) {
    const card = await this.repo.findCard(userId, cardId)
    if (!card) throw new NotFoundException('角色卡不存在或归属不匹配')
    const bindingCount = await this.repo.countBindingsByCard(cardId)
    if (bindingCount > 0) {
      await this.repo.archiveCard(userId, cardId)
      const impact = await this.getImpact(userId, cardId)
      return { archived: true, bindingCount, impact }
    }
    const deleted = await this.repo.deleteCardIfUnbound(userId, cardId)
    return { deleted }
  }

  async bind(userId: string, input: BindCharacterCardInput) {
    await this.assertSessionOwner(userId, input.sessionId)
    const version = await this.repo.findVersion(userId, input.cardVersionId)
    if (!version) throw new NotFoundException('角色卡版本不存在或归属不匹配')
    const card = await this.repo.findCard(userId, version.cardId)
    if (!card || card.status === 'archived') {
      throw new BadRequestException('角色卡已归档，不能新建绑定')
    }
    return this.repo.upsertBinding(
      userId,
      input.sessionId,
      input.nodeId,
      input.slot ?? 'primary',
      version.id,
      input.sourceNodeId,
      input.edgeId,
    )
  }

  /**
   * 会话内全部绑定（画布渲染锁定边用）。
   *
   * ⭐ 每条绑定同时给出「绑定钉住的版本号」与「角色卡当前版本号」⇒ 前端据此判定
   * **版本落后**（stale）并转琥珀告警。落后不是缺陷：旧镜头仍用旧版正是版本冻结不变式。
   */
  async getSessionBindings(userId: string, sessionId: string) {
    const bindings = await this.repo.findBindingsForSession(userId, sessionId)
    return Promise.all(
      bindings.map(async (b) => {
        const version = await this.repo.findVersion(userId, b.cardVersionId)
        const card = version ? await this.repo.findCard(userId, version.cardId) : null
        const current = card ? await this.repo.findCurrentVersion(userId, card.id) : null
        const boundVersionNo = version?.versionNo ?? null
        const currentVersionNo = current?.versionNo ?? null
        return {
          id: b.id,
          nodeId: b.nodeId,
          slot: b.slot,
          cardVersionId: b.cardVersionId,
          cardId: card?.id ?? null,
          cardName: card?.name ?? '',
          boundVersionNo,
          currentVersionNo,
          // ⛔ 只有双方都解析得出、且当前版本更高时才算落后
          stale:
            boundVersionNo !== null && currentVersionNo !== null && boundVersionNo < currentVersionNo,
          sourceNodeId: b.sourceNodeId,
          edgeId: b.edgeId,
          status: card?.status ?? null,
        }
      }),
    )
  }

  /** 按画布边解绑（删锁定边 ⇒ 解除约束）。返回解绑条数。 */
  async unbindByEdge(userId: string, sessionId: string, edgeId: string): Promise<number> {
    await this.assertSessionOwner(userId, sessionId)
    return this.repo.deleteBindingByEdge(userId, sessionId, edgeId)
  }

  /** 角色卡复合节点被删除时级联解绑（不留悬空绑定）。 */
  async unbindBySourceNode(userId: string, sessionId: string, sourceNodeId: string): Promise<number> {
    await this.assertSessionOwner(userId, sessionId)
    return this.repo.deleteBindingsBySourceNode(userId, sessionId, sourceNodeId)
  }

  async getNodeBindings(userId: string, sessionId: string, nodeId: string) {
    const bindings = await this.repo.findBindingsForNode(userId, sessionId, nodeId)
    return Promise.all(
      bindings.map(async (b) => {
        const version = await this.repo.findVersion(userId, b.cardVersionId)
        const card = version ? await this.repo.findCard(userId, version.cardId) : null
        return {
          slot: b.slot,
          cardVersionId: b.cardVersionId,
          cardId: card?.id ?? null,
          cardName: card?.name ?? '',
          versionNo: version?.versionNo ?? null,
          status: card?.status ?? null,
        }
      }),
    )
  }

  async getImpact(userId: string, cardId: string) {
    const bindingCount = await this.repo.countBindingsByCard(cardId)
    const storyNames = await this.repo.findStoryNames(cardId)
    return describeCharacterCardImpact({
      cardVersionId: cardId,
      bindingCount,
      storyNames,
    })
  }

  // —— P1 / P2 消费的透传方法（P0 阶段仅暴露，生成链路零调用）——
  findBindingsForNode(userId: string, sessionId: string, nodeId: string): Promise<CharacterCardBindingRow[]> {
    return this.repo.findBindingsForNode(userId, sessionId, nodeId)
  }

  loadBindingSnapshots(userId: string, bindings: CharacterCardBindingRow[]): Promise<CharacterCardLockSnapshot[] | null> {
    return this.repo.loadBindingSnapshots(userId, bindings)
  }

  deleteBinding(userId: string, sessionId: string, nodeId: string, slot: string): Promise<void> {
    return this.repo.deleteBinding(userId, sessionId, nodeId, slot)
  }
}
