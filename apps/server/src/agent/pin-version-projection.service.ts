import { Inject, Injectable, Logger } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'

export interface PinVersionGateSnapshot {
  status: string
  questionsJson: string | null
  answerJson: string | null
}

const AUTHORITY_DIMENSIONS = ['face', 'firstFrame', 'lastFrame', 'scene', 'prop'] as const

function parseArray(raw: string | null): unknown[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

export function isPinVersionApproved(gate: PinVersionGateSnapshot): boolean {
  if (gate.status !== 'answered') return false
  const questions = parseArray(gate.questionsJson)
  if (!questions.some((q) =>
    q !== null && typeof q === 'object' && (q as { id?: unknown }).id === 'plan_confirm',
  )) return false
  const answers = parseObject(gate.answerJson)
  if (!answers || '__note' in answers) return false
  const confirm = answers['plan_confirm']
  return Array.isArray(confirm) && confirm.includes('execute')
}

interface VersionAnchor {
  nodeId: string
  versionId: string
  url: string
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPinned(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function collectAnchors(canvas: CanvasData, changedNodeIds: string[]): VersionAnchor[] {
  const anchors: VersionAnchor[] = []
  for (const nodeId of new Set(changedNodeIds)) {
    const node = canvas.nodes.find((n) => n?.id === nodeId)
    if (!node || node.type !== 'image') continue
    const data = node.data
    if (!isObject(data)) continue
    const versionId = data.currentVersionId
    if (typeof versionId !== 'string' || !versionId.trim()) continue
    const versions = data.imageVersions
    if (!Array.isArray(versions)) continue
    const urls = versions
      .filter((entry): entry is Record<string, unknown> => isObject(entry))
      .filter((entry) => entry.id === versionId && typeof entry.url === 'string' && entry.url.trim().length > 0)
      .map((entry) => entry.url as string)
    if (urls.length === 0) continue
    const uniqueUrls = new Set(urls)
    if (uniqueUrls.size !== 1) continue
    anchors.push({ nodeId, versionId, url: urls[0] })
  }
  return anchors
}

function materialReferences(meta: Record<string, unknown>, url: string): boolean {
  const refs = meta.referenceImages
  if (Array.isArray(refs) && refs.some((ref) => typeof ref === 'string' && ref === url)) return true
  return typeof meta.image === 'string' && meta.image === url
}

interface PendingWrite {
  meta: Record<string, unknown>
  /** 读到的原始 metadata 字符串：写回时必须作为 CAS 前置条件，避免覆盖并发生成回写。 */
  originalMetadata: string
  authority: Record<string, unknown>
  versionId: string
  dimensions: string[]
}

@Injectable()
export class PinVersionProjectionService {
  private readonly logger = new Logger(PinVersionProjectionService.name)
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async projectOnAccepted(tx: Prisma.TransactionClient, sessionId: string, canvas: CanvasData, changedNodeIds: string[]): Promise<boolean> {
    try {
      const gate = await tx.pendingInterruption.findFirst({
        where: { threadId: sessionId, status: 'answered' },
        orderBy: { createdAt: 'desc' },
      })
      if (!gate || !isPinVersionApproved({
        status: gate.status,
        questionsJson: gate.questionsJson ?? null,
        answerJson: gate.answerJson ?? null,
      })) return false

      const anchors = collectAnchors(canvas, changedNodeIds)
      if (anchors.length === 0) return false

      const materials = await tx.material.findMany({
        where: { shot: { sessionId } },
        select: { id: true, status: true, metadata: true, url: true },
      })
      const pending = new Map<string, PendingWrite>()
      for (const material of materials) {
        if (material.status !== 'completed' || material.metadata === null) continue
        const meta = parseObject(material.metadata)
        if (!meta) {
          this.logger.warn(`pin_version_projection_invalid_metadata session=${sessionId} material=${material.id}`)
          continue
        }
        const matched = anchors.filter((anchor) => materialReferences(meta, anchor.url))
        if (matched.length === 0) continue
        const versionIds = new Set(matched.map((anchor) => anchor.versionId))
        if (versionIds.size !== 1) continue
        const authority = meta.authority
        if (!isObject(authority)) continue
        const versionId = [...versionIds][0]
        const dimensions = AUTHORITY_DIMENSIONS.filter((dim) => {
          const entry = authority[dim]
          return isObject(entry) && !isPinned(entry.pinnedVersionId)
        })
        if (dimensions.length === 0) continue
        pending.set(material.id, { meta, originalMetadata: material.metadata, authority, versionId, dimensions })
      }
      if (pending.size === 0) return false

      for (const [materialId, write] of pending) {
        const nextAuthority = { ...write.authority }
        for (const dim of write.dimensions) {
          const entry = write.authority[dim]
          if (!isObject(entry) || isPinned(entry.pinnedVersionId)) continue
          nextAuthority[dim] = { ...entry, pinnedVersionId: write.versionId }
        }
        // 条件更新：metadata 若在读后已被生成回调等并发路径改写，count=0 ⇒ 不覆盖、不报成功。
        const result = await tx.material.updateMany({
          where: { id: materialId, metadata: write.originalMetadata },
          data: { metadata: JSON.stringify({ ...write.meta, authority: nextAuthority }) },
        })
        if (result?.count !== 1) {
          this.logger.warn(`pin_version_projection_cas_failed session=${sessionId} material=${materialId} count=${result?.count ?? 'unknown'}`)
          return false
        }
      }
      return true
    } catch (err) {
      this.logger.warn(`pin_version_projection_failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
}
