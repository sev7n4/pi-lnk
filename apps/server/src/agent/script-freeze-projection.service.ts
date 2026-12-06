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

      const hash = createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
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
