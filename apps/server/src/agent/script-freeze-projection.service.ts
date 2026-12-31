import { Injectable, Inject, Logger } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { classifyEpisodeSet, discoverStageArtifacts, type CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'

export interface ScriptFreezeGateSnapshot {
  status: string
  questionsJson: string | null
  answerJson: string | null
}

/** 已答门读者（`prisma.pendingInterruption` / 事务内同形客户端）——只取 `findMany`，便于替身注入。 */
export interface PendingGateReader {
  findMany?: (args: {
    where: Record<string, unknown>
    orderBy?: Record<string, unknown>
    take?: number
  }) => Promise<Array<{ status: string; questionsJson: string | null; answerJson: string | null }> | null | undefined>
}

/**
 * 门查询回看上限：`questionsJson contains 'script_freeze'` 已先在 DB 层收窄，
 * 20 条足够覆盖「批准 → 后续又被问了几张卡」的窗口；不设上限会随会话长度无限增长。
 */
const SCRIPT_FREEZE_GATE_TAKE = 20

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

/**
 * ⭐ 2027-01-01（规格 `2027-01-01-per-episode-script-pipeline-design.md` D6 / A-3 修复）：
 * **冻结指纹 v2 = 全 N 集清单摘要**（`lockedVersion = 2`）。
 *
 * 旧 v1 只对「本次写入的首个非空 text 节点」取 hash ⇒ 多集剧本里 EP02 及之后**不在指纹覆盖内**
 * （冻结后改 EP02 不报 `script_modified_after_freeze` = 假绿）。
 * v2 把「集号 + 该集正文（trim）」按集号升序序列化后做同一个 12 hex 摘要
 * ⇒ 改任意一集一字、删一集、多一集，摘要必变。
 */
export function computeScriptFreezeManifestHash(
	episodes: readonly { episode: number; content: string }[],
): string {
	return computeScriptFreezeHash(JSON.stringify(
		[...episodes]
			.sort((a, b) => a.episode - b.episode)
			.map((e) => [e.episode, e.content.trim()]),
	))
}

/** 写路径 / 链路径共用的发现入参：S4 集节点（含集号）。 */
export interface ScriptFreezeDiscovered {
	episode?: number
	content: string
}

export type ScriptFreezeVerifyFailure = 'script_not_frozen' | 'script_modified_after_freeze'

/**
 * 核验「剧本已冻结」这一**事实**（只读，零写库、零重复投影）。
 * - `story.lockedVersion == null || story.contentHash == null` ⇒ `script_not_frozen`（真失败：未冻结）；
 * - `lockedVersion >= 2`（清单摘要口径）：发现集号集合必须 `complete`（覆盖 1..N 连续且不超 N），
 *   且全 N 集清单摘要与 `Story.contentHash` **严格相等**，否则 `script_modified_after_freeze`；
 * - `lockedVersion === 1`（旧口径存量 Story）：保留「任一命中即通过」旧语义，不误杀旧数据。
 *
 * ⚠️ 判据打在「真实状态」而非「本次投影调用是否返回 true」⇒ 天然幂等，且顺带获得篡改检测。
 * ⚠️ v2 的「集号集合」判定复用 shared 唯一口径 `classifyEpisodeSet`（禁在本文件另写一份）。
 */
export function verifyScriptFreeze(
	story: { lockedVersion?: number | null; contentHash?: string | null } | null | undefined,
	discovered: readonly ScriptFreezeDiscovered[],
	expectedEpisodeCount = 0,
): ScriptFreezeVerifyFailure | undefined {
	if (story?.lockedVersion == null || story.contentHash == null) return 'script_not_frozen'
	if (story.lockedVersion >= 2) {
		const episodes = discovered
			.filter((d): d is { episode: number; content: string } => typeof d.episode === 'number')
			.map((d) => ({ episode: d.episode, content: d.content }))
		const verdict = classifyEpisodeSet(episodes.map((e) => ({ episode: e.episode })), expectedEpisodeCount)
		if (verdict.kind !== 'complete') return 'script_modified_after_freeze'
		return computeScriptFreezeManifestHash(episodes) === story.contentHash
			? undefined
			: 'script_modified_after_freeze'
	}
	if (discovered.some((d) => computeScriptFreezeHash(d.content.trim()) === story.contentHash)) return undefined
	return 'script_modified_after_freeze'
}

/** 门的 `questionsJson` 是否带 `intent: 'script_freeze'`（冻结确认卡的唯一结构标识）。 */
export function gateHasScriptFreezeIntent(questionsJson: string | null): boolean {
	return parseArray(questionsJson).some((q) =>
		q !== null && typeof q === 'object' && (q as { intent?: unknown }).intent === 'script_freeze',
	)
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

/**
 * ⭐ 2027-01-01（D7 / 修 F-4）：冻结批准事实必须按 **intent 查最近一条**，不能取「最近一条已答门」。
 *
 * 逐集流水线下已答门变多（C2 首集样片、后续脚本确认…）：取「最近一条已答门」会把
 * 前面已批准的 `script_freeze` 结论翻回 false ⇒ `confirmHardStage('S4')` 抛
 * `script_freeze_approval_required`、写路径拒绝投影。⇒ 只认带 `intent:'script_freeze'` 的门的
 * **最近一条**（用户后来又 refine ⇒ 最近一条未批准 ⇒ 取 false，语义仍正确）。
 */
export function hasScriptFreezeApproval(gates: readonly ScriptFreezeGateSnapshot[]): boolean {
	const gate = gates.find((g) => gateHasScriptFreezeIntent(g.questionsJson))
	return !!gate && isScriptFreezeApproved(gate)
}

/**
 * 读「剧本冻结已批准」这一事实（写路径与链路径**同一读法**，禁各写一份查询）。
 * `questionsJson contains 'script_freeze'` 先在 DB 层收窄，再在内存按 `intent` 复核。
 */
export async function readScriptFreezeApproval(
	reader: PendingGateReader | undefined,
	threadId: string | undefined,
): Promise<boolean> {
	const id = threadId?.trim()
	if (!id || typeof reader?.findMany !== 'function') return false
	const gates = await reader.findMany({
		where: { threadId: id, status: 'answered', questionsJson: { contains: 'script_freeze' } },
		orderBy: { createdAt: 'desc' },
		take: SCRIPT_FREEZE_GATE_TAKE,
	})
	return hasScriptFreezeApproval(
		(gates ?? []).map((g) => ({
			status: g.status,
			questionsJson: g.questionsJson ?? null,
			answerJson: g.answerJson ?? null,
		})),
	)
}

@Injectable()
export class ScriptFreezeProjectionService {
  private readonly logger = new Logger(ScriptFreezeProjectionService.name)
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * 写路径投影（**冻结唯一 producer**；2027-01-01 起为「全 N 集清单摘要」v2）：
   * - 批准事实走 `readScriptFreezeApproval`（按 intent 查最近一条，不取最近一条已答门）；
   * - 指纹口径 = **画布上全部 S4 集节点**（`discoverStageArtifacts(canvas,'S4')`，与链发现同一识别规则），
   *   不再只看 `changedNodeIds` 里「首个非空 text」⇒ 触发写入的节点是谁都不影响摘要正确性；
   * - 集号集合非 `complete`（缺集 / 重号 / 断号 / 超 N）⇒ 不冻（**未齐不落锁**，等齐再冻）。
   */
  async projectOnTextWrite(tx: Prisma.TransactionClient, sessionId: string, canvas: CanvasData, _changedNodeIds: string[]): Promise<boolean> {
    try {
      const approved = await readScriptFreezeApproval(
        (tx as unknown as { pendingInterruption?: PendingGateReader }).pendingInterruption,
        sessionId,
      )
      if (!approved) return false

      // 正文提取先于自愈建行，避免无 S4 集节点写入造空 Story
      const discovered = discoverStageArtifacts(canvas, 'S4').found
      const episodes = discovered
        .filter((f): f is { nodeId: string; content: string; episode: number } => typeof f.episode === 'number')
        .map((f) => ({ episode: f.episode, content: f.content }))

      let story = await tx.story.findFirst({ where: { sessionId } })
      const expected = typeof story?.episodeCount === 'number' && Number.isFinite(story.episodeCount)
        ? story.episodeCount
        : 0
      const verdict = classifyEpisodeSet(episodes.map((e) => ({ episode: e.episode })), expected)
      if (verdict.kind !== 'complete') return false

      const hash = computeScriptFreezeManifestHash(episodes)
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
            lockedVersion: 2,
          },
        })
        return true
      }
      if (story.lockedVersion !== null && story.lockedVersion !== undefined) return false

      await tx.story.update({
        where: { id: story.id },
        data: { contentHash: hash, lockedAt: new Date(), lockedVersion: 2 },
      })
      return true
    } catch (err) {
      this.logger.warn(`script_freeze_projection_failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
}
