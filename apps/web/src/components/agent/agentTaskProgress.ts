export type TaskItemStatus =
  | 'pending'
  | 'running'
  | 'retrying'
  | 'awaiting_action'
  | 'done'
  | 'failed'
  | 'needs_user'
  | 'skipped'

export interface AgentTaskItem {
  id: string
  title: string
  nodeId?: string
  kind?: string
  status: TaskItemStatus
  /** C1 呈现链：running 项的阶段说明（activeForm ?? title），来自 todo_write payload。 */
  activeForm?: string
  recordId?: string
  attempt?: number
  maxAttempts?: number
  errorHint?: string
  errorCode?: string
}

export interface AgentTaskProgressState {
  items: AgentTaskItem[]
  summary?: {
    success: number
    failed: number
    needsUser: number
    skipped: number
    lines?: Array<{ id: string; status: string; title: string; hint?: string }>
  }
  finished: boolean
  /** UX-PV-07: callout banner from runtime copy (product_visual gen). */
  banner?: string
}

export const emptyTaskProgress = (): AgentTaskProgressState => ({
  items: [],
  finished: false,
})

const TERMINAL_STATUSES: TaskItemStatus[] = ['done', 'failed', 'needs_user', 'skipped']

/** task_list payload status 白名单（C1 消费迭代）：未知值（含旧 ⟦plan⟧ 重放缺省）按 pending 渲染。 */
const KNOWN_ITEM_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'running',
  'retrying',
  'awaiting_action',
  'done',
  'failed',
  'needs_user',
  'skipped',
])

type TaskEvent =
  | {
      type: 'task_list'
      data: {
        items: Array<{ id: string; title: string; nodeId?: string; kind?: string; status?: string; activeForm?: string }>
        banner?: string
      }
    }
  | {
      type: 'task_update'
      data: {
        id: string
        status: TaskItemStatus
        title?: string
        activeForm?: string
        recordId?: string
        attempt?: number
        maxAttempts?: number
        errorHint?: string
        errorCode?: string
      }
    }
  | {
      type: 'task_summary'
      data: {
        success: number
        failed: number
        needsUser: number
        skipped: number
        lines?: Array<{ id: string; status: string; title: string; hint?: string }>
      }
    }

/** Map Studio generation record status → task card status (W11 authority channel). */
export function mapRecordStatusToTaskStatus(recordStatus: string): TaskItemStatus {
  const s = recordStatus.toLowerCase()
  if (s === 'completed' || s === 'success') return 'done'
  if (s === 'failed' || s === 'error' || s === 'timeout') return 'failed'
  if (s === 'fallback_pending') return 'needs_user'
  if (s === 'generating' || s === 'pending') return 'running'
  return 'running'
}

const TERMINAL_DONE: TaskItemStatus[] = ['done', 'skipped']

/** UX-PV-07: 「已完成 a/b · 正在生成：{title}」 */
export function formatTaskProgressLine(items: AgentTaskItem[]): string | null {
  if (!items.length) return null
  const total = items.length
  const done = items.filter((it) => TERMINAL_DONE.includes(it.status)).length
  const current =
    items.find((it) => it.status === 'running' || it.status === 'retrying') ??
    items.find((it) => it.status === 'pending')
  // ⭐ G-5：无「进行中/待开始」项时，若只剩「等你处理」项 ⇒ **不得**显示「正在生成」
  //   （系统此刻并没有在生成 ⇒ 那是假信号）⇒ 改说「等你处理」。
  if (!current) {
    const waiting = items.find((it) => it.status === 'awaiting_action')
    if (waiting) {
      return `已完成 ${done}/${total} · 等你处理：${waiting.activeForm ?? waiting.title}`
    }
  }
  // C1 呈现链：进行中项优先展示阶段说明（activeForm），对齐 WorkBuddy「正在分析数据」式文案
  const currentTitle = current?.activeForm ?? current?.title ?? '…'
  return `已完成 ${done}/${total} · 正在生成：${currentTitle}`
}

export function applyTaskEvent(
  state: AgentTaskProgressState,
  event: TaskEvent,
): AgentTaskProgressState {
  if (event.type === 'task_list') {
    return {
      items: (event.data.items || []).map((it) => ({
        id: it.id,
        title: it.title,
        nodeId: it.nodeId,
        kind: it.kind,
        status:
          typeof it.status === 'string' && KNOWN_ITEM_STATUSES.has(it.status)
            ? (it.status as TaskItemStatus)
            : 'pending',
        ...(it.activeForm ? { activeForm: it.activeForm } : {}),
      })),
      finished: false,
      banner: event.data.banner,
    }
  }
  if (event.type === 'task_update') {
    const { recordId, status, ...rest } = event.data
    const items = state.items.map((it) => {
      if (it.id !== event.data.id) return it
      const next: AgentTaskItem = { ...it, ...rest }
      if (recordId) next.recordId = recordId
      // W11: SSE task_update is hint-only when recordId exists; terminal status from poll.
      const deferTerminal = Boolean(recordId || it.recordId) && TERMINAL_STATUSES.includes(status)
      if (!deferTerminal) {
        next.status = status
      } else if (status === 'running' || status === 'retrying' || status === 'pending') {
        next.status = status
      } else if (it.status === 'pending') {
        next.status = 'running'
      }
      return next
    })
    return { ...state, items }
  }
  if (event.type === 'task_summary') {
    return {
      ...state,
      summary: {
        success: event.data.success,
        failed: event.data.failed,
        needsUser: event.data.needsUser,
        skipped: event.data.skipped,
        lines: event.data.lines,
      },
      finished: true,
    }
  }
  return state
}

/** Apply polled generation record as authoritative task status (W11). */
export function applyPollRecordToTask(
  state: AgentTaskProgressState,
  nodeId: string,
  recordStatus: string,
): AgentTaskProgressState {
  const mapped = mapRecordStatusToTaskStatus(recordStatus)
  const items = state.items.map((it) =>
    it.nodeId === nodeId ? { ...it, status: mapped } : it,
  )
  return { ...state, items }
}

/** U-1（2026-11-17 E2E）：run 失败终态收敛 —— task_* 事件只由 todo 域驱动，
 * run 失败不发 task_summary ⇒ running 项永远停留「正在生成」，用户误以为还在跑。
 * 在 error 事件分支调用：running/retrying → failed(+errorHint)、pending → skipped、
 * finished=true。不改动 C1/W11 既有语义；completed 路径（task_summary 权威收敛）不走此函数；
 * 无 items 或已 finished 时 no-op。 */
export function applyRunInterrupted(
  state: AgentTaskProgressState,
  errorHint = '任务随本轮中断',
): AgentTaskProgressState {
  if (state.finished || state.items.length === 0) return state
  const items = state.items.map((it) => {
    if (it.status === 'running' || it.status === 'retrying') {
      return { ...it, status: 'failed' as const, errorHint }
    }
    if (it.status === 'pending') return { ...it, status: 'skipped' as const }
    return it
  })
  return { ...state, items, finished: true }
}

/** P1#5：从 assistant message metadata.executionEvents 播放 task 事件，恢复历史回合的任务卡。
 * 无 task 事件返回 null；全部到达终态时置 finished。 */
export function seedTaskProgressFromEvents(
  events: Array<{ type: string; data: unknown }>,
): AgentTaskProgressState | null {
  const taskEvents = events.filter(
    (e): e is TaskEvent => e.type === 'task_list' || e.type === 'task_update' || e.type === 'task_summary',
  )
  if (taskEvents.length === 0) return null
  let progress = emptyTaskProgress()
  for (const e of taskEvents) {
    progress = applyTaskEvent(progress, e)
  }
  if (progress.items.length === 0) return null
  const allTerminal = progress.items.every((it) => TERMINAL_STATUSES.includes(it.status))
  if (allTerminal && !progress.finished) {
    progress = { ...progress, finished: true }
  }
  return progress
}
