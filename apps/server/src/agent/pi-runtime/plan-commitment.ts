/**
 * D2 承诺快照与权威校验（spec §3.2/§4.1）。
 *
 * pi-runtime 的 propose_plan 签发变更承诺并透传；Nest 是唯一同时持有「当前画布」
 * 与「落库动作」的环节，故由本模块做权威校验并保留承诺快照直到回合结束。
 * 脏承诺不存、不渲染（fail-soft 回退纯散文确认卡），不阻塞确认流程。
 */
import { createHash } from 'node:crypto'
import {
  validatePlanChangeSet,
  type PlanChangeSet,
  type PlanReconciliation,
} from '@lnkpi/shared'

export interface PlanCommitment {
  changes: PlanChangeSet
  callId: string
  digest: string
  createdAt: number
}

export type AcceptPlanCommitmentResult =
  | { ok: true; changes: PlanChangeSet; digest: string }
  | { ok: false; reason: string }

const CAP = 1000
const TTL_MS = 30 * 60 * 1000

export function planCommitmentDigest(changes: PlanChangeSet): string {
  return createHash('sha256').update(JSON.stringify(changes)).digest('hex').slice(0, 12)
}

export class PlanCommitmentStore {
  private readonly store = new Map<string, PlanCommitment>()

  accept(input: {
    sessionId: string
    callId: string
    rawChanges: unknown
    existingNodeIds: ReadonlySet<string>
    existingEdgeIds?: ReadonlySet<string>
  }): AcceptPlanCommitmentResult {
    const validated = validatePlanChangeSet(
      input.rawChanges,
      input.existingNodeIds,
      input.existingEdgeIds,
    )
    if (!validated.ok) return { ok: false, reason: validated.reason }
    const digest = planCommitmentDigest(validated.changes)
    this.evictExpired()
    this.store.delete(input.sessionId)
    this.store.set(input.sessionId, {
      changes: validated.changes,
      callId: input.callId,
      digest,
      createdAt: Date.now(),
    })
    while (this.store.size > CAP) {
      const oldest = this.store.keys().next().value
      if (oldest === undefined) break
      this.store.delete(oldest)
    }
    return { ok: true, changes: validated.changes, digest }
  }

  get(sessionId: string): PlanCommitment | undefined {
    const entry = this.store.get(sessionId)
    if (!entry) return undefined
    if (Date.now() - entry.createdAt > TTL_MS) {
      this.store.delete(sessionId)
      return undefined
    }
    return entry
  }

  clear(sessionId: string): void {
    this.store.delete(sessionId)
  }

  private evictExpired(): void {
    const now = Date.now()
    for (const [k, v] of this.store) {
      if (now - v.createdAt > TTL_MS) this.store.delete(k)
    }
  }
}

export interface PlanReconciliationEvent {
  sessionId?: string
  digest: string
  result: PlanReconciliation
}

/** 从画布 JSON 提取节点 id / 边 id（宽松 parse，与服务端侧道写者同纪律）。 */
export function parseCanvasIds(raw: string | null | undefined): {
  nodeIds: Set<string>
  edgeIds: Set<string>
} {
  const nodeIds = new Set<string>()
  const edgeIds = new Set<string>()
  if (!raw) return { nodeIds, edgeIds }
  try {
    const parsed = JSON.parse(raw) as { nodes?: unknown; edges?: unknown }
    if (Array.isArray(parsed.nodes)) {
      for (const n of parsed.nodes) {
        if (n && typeof n === 'object' && typeof (n as { id?: unknown }).id === 'string') {
          nodeIds.add((n as { id: string }).id)
        }
      }
    }
    if (Array.isArray(parsed.edges)) {
      for (const e of parsed.edges) {
        if (e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string') {
          edgeIds.add((e as { id: string }).id)
        }
      }
    }
  } catch {
    /* 宽松回退空集 */
  }
  return { nodeIds, edgeIds }
}
