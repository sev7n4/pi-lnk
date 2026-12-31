import type { CanvasAction, LinkedCanvasOutput } from '@lnkpi/shared'
import type { AgentTaskItem } from './agentTaskProgress'
import type { ExecutionStep } from './executionTraceReducer'
import { UNKNOWN_ARTIFACT_NODE_TYPE, defaultArtifactTitle } from './artifactMeta'

export const COLLAPSE_THRESHOLD = 5
export const COLLAPSE_VISIBLE_COUNT = 5
export const TITLE_MAX_LEN = 20

export interface BuildCanvasOutputsOpts {
  traceSteps?: ExecutionStep[]
  taskItems?: Array<Pick<AgentTaskItem, 'nodeId' | 'title' | 'status' | 'kind'>>
  persistedOutputs?: LinkedCanvasOutput[]
}

export function shouldCollapseOutputs(count: number): boolean {
  return count > COLLAPSE_THRESHOLD
}

export function visibleOutputCount(count: number, expanded: boolean): number {
  if (!shouldCollapseOutputs(count) || expanded) return count
  return COLLAPSE_VISIBLE_COUNT
}

export function truncateTitle(title: string, maxLen = TITLE_MAX_LEN): string {
  const trimmed = title.trim()
  if (trimmed.length <= maxLen) return trimmed
  return `${trimmed.slice(0, maxLen)}…`
}

function mapTraceStatus(status: ExecutionStep['status']): LinkedCanvasOutput['status'] | null {
  switch (status) {
    case 'running':
    case 'pending':
      return 'running'
    case 'failed':
      return 'failed'
    case 'done':
      return 'done'
    default:
      return null
  }
}

function mapTaskStatus(status: AgentTaskItem['status']): LinkedCanvasOutput['status'] {
  switch (status) {
    case 'done':
      return 'done'
    case 'failed':
    case 'needs_user':
    // ⭐ G-5：「等你处理」与终态 `needs_user` 同类 —— 它**不会自己好**
    //   ⇒ 映射 `failed`；⛔ 不得映射 `running`（那会让产出卡一直转 ⇒ 又是假信号）
    case 'awaiting_action':
      return 'failed'
    case 'pending':
    case 'running':
    case 'retrying':
      return 'running'
    default:
      return 'running'
  }
}

function inferNodeTypeFromStep(step: ExecutionStep): string {
  if (step.kind === 'node_gen') return 'image'
  if (step.kind === 'canvas') {
    const label = step.label
    if (label.includes('图片')) return 'image'
    if (label.includes('视频')) return 'video'
    if (label.includes('音频')) return 'audio'
    if (label.includes('文案') || label.includes('文本') || label.includes('方案')) return 'text'
  }
  return 'image'
}

function titleFromStepLabel(label: string): string {
  const match = label.match(/[「"]([^」"]+)[」"]/)
  if (match?.[1]) return truncateTitle(match[1])
  return truncateTitle(label.replace(/^添加.*?节点/, '').trim() || label)
}

function stepToOutput(step: ExecutionStep): LinkedCanvasOutput | null {
  const nodeId = step.meta?.nodeId
  if (!nodeId) return null
  // 产物口径（2026-10-17 用户裁定）：产物 = 生成的文本/图片/视频/音频节点。
  // 画布过程动作（连线 add_edge→「连接画布节点」、移除、视口、更新写回）不是产物，
  // 即使带 nodeId 也不得映射成产物卡片 —— canvasActionLabel 的节点创建恒以「添加」
  // 开头，以此为判定锚（与 turnSummaryLine 的旧口径一致）。
  if (step.kind === 'canvas' && !step.label.startsWith('添加')) return null
  const status = mapTraceStatus(step.status)
  if (!status) return null
  if (!['node_gen', 'canvas', 'task'].includes(step.kind) && !step.meta?.nodeId) return null
  return {
    nodeId,
    title: titleFromStepLabel(step.label),
    nodeType: inferNodeTypeFromStep(step),
    status,
  }
}

function taskItemToOutput(
  item: Pick<AgentTaskItem, 'nodeId' | 'title' | 'status' | 'kind'>,
): LinkedCanvasOutput | null {
  if (!item.nodeId) return null
  return {
    nodeId: item.nodeId,
    title: truncateTitle(item.title || defaultArtifactTitle(item.kind || UNKNOWN_ARTIFACT_NODE_TYPE)),
    nodeType: item.kind || UNKNOWN_ARTIFACT_NODE_TYPE,
    status: mapTaskStatus(item.status),
  }
}

function mergeOutputs(sources: LinkedCanvasOutput[][]): LinkedCanvasOutput[] {
  const map = new Map<string, LinkedCanvasOutput>()
  for (const source of sources) {
    for (const out of source) {
      const existing = map.get(out.nodeId)
      if (!existing) {
        map.set(out.nodeId, out)
        continue
      }
      map.set(out.nodeId, {
        ...existing,
        ...out,
        title: out.title.length > existing.title.length ? out.title : existing.title,
      })
    }
  }
  return Array.from(map.values())
}

export function buildCanvasOutputs(opts: BuildCanvasOutputsOpts): LinkedCanvasOutput[] {
  const fromTrace = (opts.traceSteps ?? [])
    .map(stepToOutput)
    .filter((x): x is LinkedCanvasOutput => x != null)
  const fromPersisted = opts.persistedOutputs ?? []
  const fromTasks = (opts.taskItems ?? [])
    .map(taskItemToOutput)
    .filter((x): x is LinkedCanvasOutput => x != null)

  return mergeOutputs([fromTrace, fromPersisted, fromTasks])
}

export function parsePersistedToolCalls(raw: string | undefined | null): CanvasAction[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is CanvasAction =>
        item != null && typeof item === 'object' && typeof item.type === 'string',
    )
  } catch {
    return []
  }
}

function inferStatusFromNodeData(data?: Record<string, unknown>): LinkedCanvasOutput['status'] {
  const status = String(data?.status ?? '').toLowerCase()
  if (status === 'failed' || status === 'error') return 'failed'
  if (status === 'generating' || status === 'pending' || status === 'running') return 'running'
  return 'done'
}

export function parseLinkedOutputsFromToolCalls(
  actions?: CanvasAction[] | string | null,
): LinkedCanvasOutput[] {
  const normalized = Array.isArray(actions) ? actions : parsePersistedToolCalls(actions)
  return normalized
    .filter((action) => action.type === 'add_node' && action.payload?.id)
    .map((action) => {
      const nodeType = String(action.payload!.nodeType || UNKNOWN_ARTIFACT_NODE_TYPE)
      const custom = String(action.payload!.data?.title || action.payload!.data?.prompt || '').trim()
      return {
        nodeId: action.payload!.id!,
        title: truncateTitle(custom || defaultArtifactTitle(nodeType)),
        nodeType,
        status: inferStatusFromNodeData(action.payload!.data),
      }
    })
}

export function resolveMessageOutputs(opts: {
  linkedOutputs?: LinkedCanvasOutput[]
  canvasActions?: CanvasAction[]
  traceSteps?: ExecutionStep[]
  taskItems?: Array<Pick<AgentTaskItem, 'nodeId' | 'title' | 'status' | 'kind'>>
  isLiveTurn?: boolean
}): LinkedCanvasOutput[] {
  if (opts.isLiveTurn) {
    return buildCanvasOutputs({
      traceSteps: opts.traceSteps,
      taskItems: opts.taskItems,
      persistedOutputs: opts.linkedOutputs,
    })
  }
  if (opts.linkedOutputs?.length) return opts.linkedOutputs
  if (opts.traceSteps?.length) {
    return buildCanvasOutputs({ traceSteps: opts.traceSteps })
  }
  return parseLinkedOutputsFromToolCalls(opts.canvasActions)
}


export interface CanvasOutputsForMessageOpts {
  isLiveTurn: boolean
  taskItems?: Array<Pick<AgentTaskItem, 'nodeId' | 'title' | 'status' | 'kind'>>
}

export function canvasOutputsForMessage(
  msg: {
    linkedOutputs?: LinkedCanvasOutput[]
    canvasActions?: CanvasAction[]
    executionTrace?: { steps?: ExecutionStep[] }
  },
  opts: CanvasOutputsForMessageOpts,
): LinkedCanvasOutput[] {
  return resolveMessageOutputs({
    linkedOutputs: msg.linkedOutputs,
    canvasActions: msg.canvasActions,
    traceSteps: msg.executionTrace?.steps,
    taskItems: opts.isLiveTurn ? opts.taskItems : undefined,
    isLiveTurn: opts.isLiveTurn,
  })
}
export function locatableNodeIds(outputs: LinkedCanvasOutput[]): string[] {
  return outputs.filter((o) => o.status === 'done' || o.status === 'failed').map((o) => o.nodeId)
}
