import type { GenerationRefPayload } from './nodeRefs'

export type VideoSlotReason =
  | 'invalid_ref_slots'
  | 'missing_object_slot_section'
  | 'invalid_mode_or_capability'
  /** spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2：连线在，但上游参考尚未出图。 */
  | 'ref_upstream_not_ready'

export interface VideoPromptSlotAnalysis {
  slots: string[]
  objectSectionSlots: string[]
  orphanSlots: string[]
  wrongTypeSlots: string[]
  textSlots: string[]
  forbiddenChipRefs: string[]
  /** 已连线但上游尚未出图的槽位（不是孤儿——是「还没就绪」）。 */
  pendingSlots: string[]
  hasObjectSection: boolean
  hasSlotClaim: boolean
}

export interface VideoPromptSlotVerdict {
  ok: boolean
  reason?: VideoSlotReason
  message?: string
  analysis: VideoPromptSlotAnalysis
}

const PREFIX_TO_MEDIA: Record<string, GenerationRefPayload['mediaType']> = {
  I: 'image',
  V: 'video',
  A: 'audio',
  T: 'text',
}

// spec 2026-12-02-video-text-ref-verbatim：T 槽合法——text ref 内容在生成时经
// mergeRefsToPrompt(strategy='verbatim') 确定性全文并入最终提示词。
const PREFIX_HINT = 'refKey 只能以 I/V/A/T 开头（I=image、V=video、A=audio、T=text；T 槽内容在生成时全文并入最终提示词）'

function formatBoundRefs(refs: GenerationRefPayload[]): string {
  if (refs.length === 0) return '本节点当前无绑定 ref，请先在画布连线'
  return `本节点当前绑定：${refs.map((r) => `${r.refKey}(${r.mediaType})`).join('、')}`
}

/** 待就绪引用（连线在、上游未出图）的可读清单——用于把「没连线」与「没出图」分开说。 */
export interface PendingRefPayload {
  refKey: string
  mediaType: GenerationRefPayload['mediaType']
  label?: string
  sourceNodeLabel?: string
}

function formatPendingRefs(pending: PendingRefPayload[]): string {
  if (pending.length === 0) return ''
  return `；本节点已连线但上游尚未出图：${pending
    .map((p) => `${p.refKey}(${p.mediaType})${p.sourceNodeLabel ? `←${p.sourceNodeLabel}` : ''}`)
    .join('、')}`
}

/**
 * 引用状态一句话——**「没连线」与「连线了但上游没出图」必须分开说**。
 *
 * spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2：
 * 上游图在 generating 期间没有产物，旧口径会报「本节点当前无绑定 ref，请先在画布连线」，
 * 而连线其实一直都在 ⇒ 模型误以为要重连。
 */
function formatRefState(refs: GenerationRefPayload[], pending: PendingRefPayload[]): string {
  if (refs.length === 0 && pending.length === 0) return '本节点当前无绑定 ref，请先在画布连线'
  if (refs.length === 0) {
    return `本节点当前无已就绪的 ref${formatPendingRefs(pending).replace(/^；/, '，')}`
  }
  return `${formatBoundRefs(refs)}${formatPendingRefs(pending)}`
}

const PAREN_SLOT = /\(([IVAT])(\d+)\)/g
const BARE_SLOT = /(?<![A-Za-z@(（])([IVAT])(\d+)(?![A-Za-z0-9)）])/g
const CHIP_REF = /@([IVAT])(\d+)/g
const OBJECT_HEADER = /^对象引用段[:：]?\s*$/
const SECTION_STOP = /^(Frame lock|Subject lock|Camera|Action|环境次运动|Prohibitions|镜头|约束)[:：]?\s*$/i
const OBJECT_ROW = /^(?:[^(]*\()?([IVAT])(\d+)\)?\s*=\s*(\S.*)$/

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

function normalize(prompt: string): string {
  return String(prompt ?? '').replace(/\r\n?/g, '\n')
}

function collectSlots(prompt: string): string[] {
  const slots: string[] = []
  for (const match of prompt.matchAll(PAREN_SLOT)) slots.push(`${match[1]}${match[2]}`)
  for (const match of prompt.matchAll(BARE_SLOT)) slots.push(`${match[1]}${match[2]}`)
  return unique(slots)
}

function collectChipRefs(prompt: string): string[] {
  return unique([...prompt.matchAll(CHIP_REF)].map((match) => `@${match[1]}${match[2]}`))
}

function collectObjectSection(prompt: string): { hasObjectSection: boolean; slots: string[] } {
  let hasObjectSection = false
  const slots: string[] = []
  let inSection = false
  for (const rawLine of normalize(prompt).split('\n')) {
    const line = rawLine.trim()
    if (OBJECT_HEADER.test(line)) {
      hasObjectSection = true
      inSection = true
      continue
    }
    if (!inSection) continue
    if (!line || SECTION_STOP.test(line)) break
    const match = OBJECT_ROW.exec(line)
    if (match) slots.push(`${match[1]}${match[2]}`)
  }
  return { hasObjectSection, slots: unique(slots) }
}

export function analyzeVideoPromptSlotContract(
  prompt: string,
  refs: GenerationRefPayload[],
  pendingRefs: PendingRefPayload[] = [],
): VideoPromptSlotAnalysis {
  const text = normalize(prompt)
  const slots = collectSlots(text)
  const chipRefs = collectChipRefs(text)
  const section = collectObjectSection(text)
  const refMap = new Map(refs.map((ref) => [ref.refKey, ref.mediaType]))
  const pendingMap = new Map(pendingRefs.map((ref) => [ref.refKey, ref.mediaType]))

  // 待就绪的槽位不是孤儿：连线在，只是上游还没出图（spec 2026-12-08-bible-knife §2 刀 2）
  const pendingSlots = slots.filter((slot) => pendingMap.has(slot))
  const orphanSlots = slots.filter((slot) => !refMap.has(slot) && !pendingMap.has(slot))
  const wrongTypeSlots = slots.filter((slot) => {
    const mediaType = refMap.get(slot)
    return mediaType !== undefined && PREFIX_TO_MEDIA[slot[0] ?? ''] !== mediaType
  })

  return {
    slots,
    objectSectionSlots: section.slots,
    orphanSlots,
    wrongTypeSlots,
    textSlots: slots.filter((slot) => slot.startsWith('T')),
    forbiddenChipRefs: chipRefs,
    pendingSlots,
    hasObjectSection: section.hasObjectSection,
    hasSlotClaim: slots.length > 0 || chipRefs.length > 0 || section.hasObjectSection,
  }
}

export function validateVideoPromptSlotContract(input: {
  prompt: string
  refs: GenerationRefPayload[]
  /** 已连线但上游未出图的引用（可选；给了才能区分「没连线」与「没出图」）。 */
  pendingRefs?: PendingRefPayload[]
  videoMode?: string
}): VideoPromptSlotVerdict {
  const pendingRefs = input.pendingRefs ?? []
  const analysis = analyzeVideoPromptSlotContract(input.prompt, input.refs, pendingRefs)
  const fail = (reason: VideoSlotReason, message: string): VideoPromptSlotVerdict => ({
    ok: false,
    reason,
    message,
    analysis,
  })

  if (analysis.forbiddenChipRefs.length > 0) {
    return fail(
      'invalid_ref_slots',
      `${analysis.forbiddenChipRefs.join('、')} 是侧栏芯片 key，不是画布引用，请改成 名称(I1) 并确认画布连线。${PREFIX_HINT}；${formatBoundRefs(input.refs)}`,
    )
  }
  if (analysis.pendingSlots.length > 0) {
    // 上游还没出图（连线在）——与「没连线」是两回事，模型不该重连、也不该改 refKey
    return fail(
      'ref_upstream_not_ready',
      `${analysis.pendingSlots.join('、')} 已连到本节点，但上游参考尚未出图，现在不能出片。${PREFIX_HINT}；${formatRefState(input.refs, pendingRefs)}。等上游出图完成后重新 propose_generation，不要重新连线、不要改 refKey。`,
    )
  }
  if (analysis.orphanSlots.length > 0) {
    return fail(
      'invalid_ref_slots',
      `${analysis.orphanSlots.join('、')} 未在节点 ref 中找到，请先绑定参考或改用已绑定的 refKey。${PREFIX_HINT}；${formatRefState(input.refs, pendingRefs)}`,
    )
  }
  if (analysis.wrongTypeSlots.length > 0) {
    return fail(
      'invalid_ref_slots',
      `${analysis.wrongTypeSlots.join('、')} 的槽位类型与真实 ref 不匹配。${formatRefState(input.refs, pendingRefs)}`,
    )
  }
  if (analysis.hasSlotClaim && !analysis.hasObjectSection) {
    return fail(
      'missing_object_slot_section',
      `缺少对象引用段：prompt 先写「对象引用段：」header，其下每行 对象名(refKey)=职责（一槽一职，如 角色A(I1)=身份锚点）；(P1, image-xxx) 逗号括号清单不算职责行。${formatRefState(input.refs, pendingRefs)}`,
    )
  }
  if (analysis.hasObjectSection && analysis.objectSectionSlots.length === 0) {
    return fail(
      'missing_object_slot_section',
      `对象引用段为空：每行必须是 对象名(refKey)=职责（如 角色A(I1)=身份锚点、场景C(I3)=定场、分镜提示词(T1)=内容来源），refKey 必须真实存在于连线；(P1, image-xxx) 逗号括号清单不算合法行。${PREFIX_HINT}；${formatRefState(input.refs, pendingRefs)}`,
    )
  }
  const missingFromSection = analysis.slots.filter((slot) => !analysis.objectSectionSlots.includes(slot))
  if (missingFromSection.length > 0) {
    return fail(
      'missing_object_slot_section',
      `对象引用段缺少 ${missingFromSection.join('、')} 的职责说明：补一行 ${missingFromSection[0]}(refKey)=职责；逗号括号清单 (P1, image-xxx) 不算合法行。${formatRefState(input.refs, pendingRefs)}`,
    )
  }

  const imageRefs = input.refs.filter((ref) => ref.mediaType === 'image').length
  const sendableRefs = input.refs.filter((ref) => ref.mediaType !== 'text').length
  if (input.videoMode === 'first_last_frame' && imageRefs < 2) {
    return fail('invalid_mode_or_capability', 'first_last_frame 至少需要两张 image ref')
  }
  if (input.videoMode === 'reference_to_video' && sendableRefs < 1) {
    return fail('invalid_mode_or_capability', 'reference_to_video 至少需要一张 image/video/audio ref')
  }

  return { ok: true, analysis }
}
