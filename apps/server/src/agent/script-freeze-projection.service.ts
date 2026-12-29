import { Injectable, Inject, Logger } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'

export interface ScriptFreezeGateSnapshot {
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

/**
 * ⭐ 2026-12-29 裁决：**冻结指纹唯一口径**（单一写者 + 读事实）。
 * 写路径 `projectOnTextWrite` 与链路径 `verifyScriptFreeze` 共用本函数，禁另写一份 hash 逻辑。
 */
export function computeScriptFreezeHash(content: string): string {
	return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
}

export type ScriptFreezeVerifyFailure = 'script_not_frozen' | 'script_modified_after_freeze'

/**
 * 核验「剧本已冻结」这一**事实**（只读，零写库、零重复投影）。
 * - `story.lockedVersion == null || story.contentHash == null` ⇒ `script_not_frozen`（真失败：未冻结）；
 * - 发现到的任一正文的指纹与 `Story.contentHash` 一致 ⇒ `undefined`（冻结成立，锚点未被改）；
 * - 否则 ⇒ `script_modified_after_freeze`（冻结后锚点正文被改/被删）。
 *
 * ⚠️ 判据打在「真实状态」而非「本次投影调用是否返回 true」⇒ 天然幂等，且顺带获得篡改检测。
 */
export function verifyScriptFreeze(
	story: { lockedVersion?: number | null; contentHash?: string | null } | null | undefined,
	discoveredContents: readonly string[],
): ScriptFreezeVerifyFailure | undefined {
	if (story?.lockedVersion == null || story.contentHash == null) return 'script_not_frozen'
	if (discoveredContents.some((c) => computeScriptFreezeHash(c.trim()) === story.contentHash)) return undefined
	return 'script_modified_after_freeze'
}

export function isScriptFreezeApproved(gate: ScriptFreezeGateSnapshot): boolean {
  if (gate.status !== 'answered') return false
  const questions = parseArray(gate.questionsJson)
  if (!questions.some((q) =>
    q !== null && typeof q === 'object' && (q as { intent?: unknown }).intent === 'script_freeze',
  )) return false
  const answers = parseObject(gate.answerJson)
  if (!answers || '__note' in answers) return false
  const confirm = answers['plan_confirm']
  return Array.isArray(confirm) && confirm.includes('execute')
}

@Injectable()
export class ScriptFreezeProjectionService {
  private readonly logger = new Logger(ScriptFreezeProjectionService.name)
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async projectOnTextWrite(tx: Prisma.TransactionClient, sessionId: string, canvas: CanvasData, changedNodeIds: string[]): Promise<boolean> {
    try {
      const gate = await tx.pendingInterruption.findFirst({
        where: { threadId: sessionId, status: 'answered' },
        orderBy: { createdAt: 'desc' },
      })
      if (!gate || !isScriptFreezeApproved({
        status: gate.status,
        questionsJson: gate.questionsJson ?? null,
        answerJson: gate.answerJson ?? null,
      })) return false

      // 正文提取先于自愈建行，避免 prompt-only / 空白写入造空 Story
      let content = ''
      for (const id of changedNodeIds) {
        const node = canvas.nodes.find((n) => n?.id === id && n.type === 'text')
        const raw = typeof node?.data?.content === 'string' ? node.data.content.trim() : ''
        if (raw) { content = raw; break }
      }
      if (!content) return false

      const hash = computeScriptFreezeHash(content)
      let story = await tx.story.findFirst({ where: { sessionId } })
      if (!story) {
        const session = await tx.session.findUnique({
          where: { id: sessionId },
          select: { userId: true, title: true },
        })
        if (!session) return false
        await tx.story.create({
          data: {
            userId: session.userId,
            title: session.title,
            sessionId,
            contentHash: hash,
            lockedAt: new Date(),
            lockedVersion: 1,
          },
        })
        return true
      }
      if (story.lockedVersion !== null) return false

      await tx.story.update({
        where: { id: story.id },
        data: { contentHash: hash, lockedAt: new Date(), lockedVersion: 1 },
      })
      return true
    } catch (err) {
      this.logger.warn(`script_freeze_projection_failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
}
