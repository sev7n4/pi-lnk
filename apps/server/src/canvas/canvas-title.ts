import {
  UNTITLED_PROJECT_TITLE,
  deriveContentTitle,
  isUntitledProjectTitle,
} from '@lnkpi/shared'
import type { PrismaService } from '../prisma/prisma.service'

/**
 * 项目标题展示口径（spec 2027-01-01 §6.1，2027-01-02 修订）。
 *
 * 只在落库标题仍是哨兵 / 与自身 createdAt 精确相等的存量时间锚点时才派生：
 *   Story.title → 首条 role='user' 消息 → '未命名项目'。
 * 创建时间不再进入项目名，改由卡片元信息位独立展示（formatProjectCreatedAt）。
 * 用户真实名永不覆盖；派生只读不写库（避免读路径写库与 CanvasPage.lastSavedTitle 漂移）。
 *
 * ⚠️ 派生门控只用 `isUntitledProjectTitle`，刻意不接入 `displayCanvasTitle` 的
 * 自动 slug 词表——用户名为「test广告」等含 test/smoke 时仍属用户真实名。
 */
export interface TitleSourceRow {
  id: string
  title: string | null | undefined
  createdAt: Date | string
}

export interface TitleContext {
  storiesBySessionId: Map<string, string>
  firstUserMessageBySessionId: Map<string, string | null>
}

export function emptyTitleContext(): TitleContext {
  return { storiesBySessionId: new Map(), firstUserMessageBySessionId: new Map() }
}

/** 批量加载标题派生所需的两张表，零 N+1。 */
export async function loadTitleContext(
  prisma: PrismaService,
  sessionIds: string[],
): Promise<TitleContext> {
  if (!sessionIds.length) return emptyTitleContext()
  const [stories, messages] = await Promise.all([
    prisma.story.findMany({
      where: { sessionId: { in: sessionIds } },
      select: { sessionId: true, title: true },
    }),
    prisma.agentMessage.findMany({
      where: { sessionId: { in: sessionIds }, role: 'user' },
      orderBy: { createdAt: 'asc' },
      select: { sessionId: true, content: true },
    }),
  ])
  const storiesBySessionId = new Map<string, string>()
  for (const s of stories) {
    if (s.sessionId && !storiesBySessionId.has(s.sessionId)) storiesBySessionId.set(s.sessionId, s.title)
  }
  const firstUserMessageBySessionId = new Map<string, string | null>()
  for (const m of messages) {
    if (m.sessionId && !firstUserMessageBySessionId.has(m.sessionId)) {
      firstUserMessageBySessionId.set(m.sessionId, m.content)
    }
  }
  return { storiesBySessionId, firstUserMessageBySessionId }
}

export function resolveProjectTitle(row: TitleSourceRow, ctx: TitleContext): string {
  const raw = (row.title ?? '').trim()
  if (!isUntitledProjectTitle(raw, row.createdAt)) return raw
  return (
    deriveContentTitle(
      ctx.storiesBySessionId.get(row.id) ?? null,
      ctx.firstUserMessageBySessionId.get(row.id) ?? null,
    ) ?? UNTITLED_PROJECT_TITLE
  )
}
