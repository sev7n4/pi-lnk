import { Inject, Injectable, Logger } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'

export interface PinVersionGateSnapshot {
  status: string
  questionsJson: string | null
  answerJson: string | null
}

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
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 引用钉版写者（spec 2026-12-06-pin-truth-source-reanchor，候选 B：画布节点锚）。
 *
 * 判据逻辑与刀2 (#1070) 完全一致：gate（answered + plan_confirm=['execute'] + 无 __note）
 * + collectAnchors（changedNodeIds ∩ image 节点、currentVersionId ∈ 自身版本链、URL 唯一）。
 * 写目标从 Material.metadata.authority[dim].pinnedVersionId（死面：Material 无生产者，
 * 2026-12-06 生产取证）重锚到画布节点 data.pinnedVersionId（latest-wins）。
 * 并发语义由画布写事务本身串行化承载；同事务二次 session.update 先例 = 刀1 投影同事务写 Story。
 */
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

      // collectAnchors 已查证 versionId ∈ 该节点版本链（fail-closed），锚即合法钉版值。
      const anchors = collectAnchors(canvas, changedNodeIds)
      if (anchors.length === 0) return false

      let mutated = 0
      for (const anchor of anchors) {
        const node = canvas.nodes.find((n) => n?.id === anchor.nodeId)
        if (!node || !isObject(node.data)) continue
        // latest-wins：已钉同值 ⇒ 幂等跳过；已钉旧值 ⇒ 新验收覆盖。
        if (node.data.pinnedVersionId === anchor.versionId) continue
        node.data.pinnedVersionId = anchor.versionId
        mutated++
      }
      if (mutated === 0) return false

      // 同事务二次写：canvasData 已在本事务先行落库（persist 主写），此处把钉版变更并入同一事务。
      await tx.session.update({
        where: { id: sessionId },
        data: { canvasData: JSON.stringify(canvas) },
      })
      return true
    } catch (err) {
      this.logger.warn(`pin_version_projection_failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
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
    anchors.push({ nodeId, versionId })
  }
  return anchors
}
