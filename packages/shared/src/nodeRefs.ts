export type RefMediaType = 'text' | 'image' | 'video' | 'audio'
export type RefSourceKind = 'edge' | 'asset' | 'upload'

export interface NodeRef {
  refId: string
  refKey: string // 'T1' | 'I1' | ...
  mediaType: RefMediaType
  sourceKind: RefSourceKind
  label: string
  preview: string
  payload: { text?: string; url?: string }
  edgeId?: string
  sourceNodeId?: string
  stale?: boolean
}

export interface LocalRefBinding {
  id: string
  mediaType: RefMediaType
  sourceKind: 'asset' | 'upload'
  label: string
  url?: string
  text?: string
}

export interface ResolveNodeRefsInput {
  targetNodeId: string
  targetType: string
  nodes: Array<{ id: string; type?: string; data?: Record<string, unknown> }>
  edges: Array<{ id: string; source: string; target: string }>
  localRefs?: LocalRefBinding[]
  refOrder?: string[] // refId 顺序
}

type NodeRefDraft = Omit<NodeRef, 'refKey'>

const REF_KEY_PREFIX: Record<RefMediaType, string> = {
  text: 'T',
  image: 'I',
  video: 'V',
  audio: 'A',
}

function trimString(value: unknown): string {
  return String(value ?? '').trim()
}

function nodeLabel(node: { id: string; type?: string; data?: Record<string, unknown> }): string {
  const data = node.data ?? {}
  const explicit = trimString(data.label ?? data.title ?? data.name)
  if (explicit) return explicit
  const type = trimString(node.type)
  if (type) return type
  return node.id
}

function textPreview(text: string): string {
  if (text.length <= 80) return text
  return `${text.slice(0, 77)}...`
}

function resolveTextPayload(data: Record<string, unknown>): string {
  return trimString(data.content) || trimString(data.prompt)
}

function resolveUrlPayload(data: Record<string, unknown>): string {
  return trimString(data.url)
}

function resolveImageUrlFromNode(data: Record<string, unknown>): string {
  const direct = resolveUrlPayload(data)
  if (direct) return direct
  const localRefs = data.localRefs
  if (!Array.isArray(localRefs)) return ''
  for (const item of localRefs) {
    if (!item || typeof item !== 'object') continue
    const binding = item as LocalRefBinding
    if (binding.mediaType !== 'image') continue
    const url = trimString(binding.url)
    if (url) return url
  }
  return ''
}

function resolveEdgeRef(
  edge: { id: string; source: string; target: string },
  sourceNode: { id: string; type?: string; data?: Record<string, unknown> },
): NodeRefDraft | null {
  const type = trimString(sourceNode.type)
  const data = sourceNode.data ?? {}
  const refId = edge.id

  // `prompt` 已下线（2026-10-17，创建入口已断）；此处保留是「存量冻结只读」所需：
  // 存量画布的 prompt 节点仍可作为**上游文本源**被引用（生产有 774 条边从 prompt 出发）。
  // ⛔ 保留 ≠ 允许新建：新建侧由 Nest 的 CREATABLE_NODE_TYPES（4 项）把闸。
  if (type === 'text' || type === 'prompt') {
    const text = resolveTextPayload(data)
    return {
      refId,
      mediaType: 'text',
      sourceKind: 'edge',
      label: nodeLabel(sourceNode),
      preview: textPreview(text),
      payload: text ? { text } : {},
      edgeId: edge.id,
      sourceNodeId: sourceNode.id,
      stale: !text,
    }
  }

  if (type === 'image') {
    const url = resolveImageUrlFromNode(data)
    return {
      refId,
      mediaType: 'image',
      sourceKind: 'edge',
      label: nodeLabel(sourceNode),
      preview: url,
      payload: url ? { url } : {},
      edgeId: edge.id,
      sourceNodeId: sourceNode.id,
      stale: !url,
    }
  }

  if (type === 'video') {
    const url = resolveUrlPayload(data)
    return {
      refId,
      mediaType: 'video',
      sourceKind: 'edge',
      label: nodeLabel(sourceNode),
      preview: url,
      payload: url ? { url } : {},
      edgeId: edge.id,
      sourceNodeId: sourceNode.id,
      stale: !url,
    }
  }

  if (type === 'audio') {
    const url = resolveUrlPayload(data)
    return {
      refId,
      mediaType: 'audio',
      sourceKind: 'edge',
      label: nodeLabel(sourceNode),
      preview: url,
      payload: url ? { url } : {},
      edgeId: edge.id,
      sourceNodeId: sourceNode.id,
      stale: !url,
    }
  }

  return null
}

function resolveLocalRef(binding: LocalRefBinding): NodeRefDraft {
  const text = trimString(binding.text)
  const url = trimString(binding.url)
  const isText = binding.mediaType === 'text'

  return {
    refId: binding.id,
    mediaType: binding.mediaType,
    sourceKind: binding.sourceKind,
    label: binding.label,
    preview: isText ? textPreview(text) : url,
    payload: isText ? (text ? { text } : {}) : url ? { url } : {},
    stale: isText ? !text : !url,
  }
}

function applyRefOrder(refs: NodeRefDraft[], refOrder?: string[]): NodeRefDraft[] {
  if (!refOrder?.length) return refs

  const orderIndex = new Map(refOrder.map((id, index) => [id, index]))
  const ordered: NodeRefDraft[] = []
  const appended: NodeRefDraft[] = []

  for (const ref of refs) {
    if (orderIndex.has(ref.refId)) {
      ordered.push(ref)
    } else {
      appended.push(ref)
    }
  }

  ordered.sort((a, b) => orderIndex.get(a.refId)! - orderIndex.get(b.refId)!)
  return [...ordered, ...appended]
}

export function assignRefKeys(refs: NodeRefDraft[]): NodeRef[] {
  const counters: Record<RefMediaType, number> = {
    text: 0,
    image: 0,
    video: 0,
    audio: 0,
  }

  return refs.map((ref) => {
    counters[ref.mediaType] += 1
    return {
      ...ref,
      refKey: `${REF_KEY_PREFIX[ref.mediaType]}${counters[ref.mediaType]}`,
    }
  })
}

export function resolveNodeRefs(input: ResolveNodeRefsInput): NodeRef[] {
  const drafts = collectNodeRefDrafts(input)

  // 上游内容为空（stale）的引用不生成芯片
  const visible = drafts.filter((draft) => !draft.stale)

  return assignRefKeys(applyRefOrder(visible, input.refOrder))
}

/** 已连接但上游尚未产出（stale）的引用绑定。 */
export interface PendingNodeRefBinding {
  /** 上游全部就绪后该引用将拿到的 refKey（与 resolveNodeRefs 同一套编号规则）。 */
  refKey: string
  mediaType: RefMediaType
  label: string
  sourceNodeId?: string
  edgeId?: string
  /** 上游可读标识（label + 节点 id），用于错误消息点名「哪个上游还没出图」。 */
  sourceNodeLabel: string
}

export interface ResolvedNodeRefBindings {
  /** 已就绪的引用（与 resolveNodeRefs 逐字节一致）。 */
  refs: NodeRef[]
  /** 已连接但上游未就绪的引用（连线在、产物没出）。 */
  pending: PendingNodeRefBinding[]
}

/**
 * 解析节点引用绑定，**区分「没连线」与「连线了但上游还没出图」**。
 *
 * 为什么需要（spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2）：
 *  上游图片在 `generating` 期间没有 `url` ⇒ `resolveNodeRefs` 把它整条丢掉 ⇒
 *  槽位门禁看到 `refs=[]` ⇒ 报「本节点当前无绑定 ref，请先在画布连线」——
 *  **与事实相反（连线一直都在）**，模型因此误以为要重连，且同轮重提议被 latch 拦死。
 *
 * 口径：
 *  - `refs` 与 `resolveNodeRefs(input)` 逐字节一致（既有调用方零行为变化）。
 *  - `pending[].refKey` 用「全部上游就绪」时的编号（模型在 prompt 里写的槽位号），
 *    这样「槽位号 → 上游是谁」可判定，报错能点名。
 */
export function resolveNodeRefBindings(input: ResolveNodeRefsInput): ResolvedNodeRefBindings {
  const drafts = collectNodeRefDrafts(input)
  const visible = drafts.filter((draft) => !draft.stale)
  const refs = assignRefKeys(applyRefOrder(visible, input.refOrder))

  // 全量编号（含 stale）：stale 引用在「上游就绪后」拿到的 refKey
  const readyKeys = new Map<string, string>()
  for (const ref of assignRefKeys(applyRefOrder(drafts, input.refOrder))) {
    readyKeys.set(ref.refId, ref.refKey)
  }

  const pending: PendingNodeRefBinding[] = []
  for (const draft of applyRefOrder(drafts, input.refOrder)) {
    if (!draft.stale) continue
    pending.push({
      refKey: readyKeys.get(draft.refId) ?? draft.refId,
      mediaType: draft.mediaType,
      label: draft.label,
      sourceNodeId: draft.sourceNodeId,
      edgeId: draft.edgeId,
      sourceNodeLabel: draft.sourceNodeId ? `${draft.label}（${draft.sourceNodeId}）` : draft.label,
    })
  }

  return { refs, pending }
}

/** 收集目标节点的引用草稿（边 + 侧栏绑定），不做就绪过滤。 */
function collectNodeRefDrafts(input: ResolveNodeRefsInput): NodeRefDraft[] {
  const nodeMap = new Map(input.nodes.map((node) => [node.id, node]))
  const drafts: NodeRefDraft[] = []

  for (const edge of input.edges) {
    if (edge.target !== input.targetNodeId) continue
    const sourceNode = nodeMap.get(edge.source)
    if (!sourceNode) continue
    const draft = resolveEdgeRef(edge, sourceNode)
    if (draft) drafts.push(draft)
  }

  for (const binding of input.localRefs ?? []) {
    drafts.push(resolveLocalRef(binding))
  }

  return drafts
}

export interface GenerationRefPayload {
  refKey: string
  mediaType: RefMediaType
  label?: string
  text?: string
  url?: string
}
