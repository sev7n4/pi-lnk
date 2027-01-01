/**
 * 短剧分镜脚本表单的状态通道（spec 2026-12-31-drama-storyboard-structured-script-form-design.md）。
 *
 * 职责边界：
 *  - 纯函数（可单测）：`initStoryboardScript` / `appendStoryboardUnit` / `buildStoryboardSaveOps`；
 *  - 校验/序列化全部委托 `@lnkpi/shared` 的确定性契约（禁在 web 重写一份判据）；
 *  - 保存只走既有唯一画布写通道 `PATCH /sessions/:id/canvas`（update_node），
 *    ⛔ 不写 `SERVER_OWNED_NODE_DATA_KEYS`（status / deliveryPlan / …）。
 */
import { computed, ref, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import {
  STORYBOARD_SCRIPT_VERSION,
  planEpisodeUnits,
  resolveVideoModelCapabilities,
  serializeStoryboardScriptToTable,
  validateStoryboardScript,
  type StoryboardBeat,
  type StoryboardScript,
  type StoryboardUnit,
  type StoryboardValidationCapabilities,
  type StoryboardValidationResult,
} from '@lnkpi/shared'
import { canvasApi } from '@/services/canvas-api'

/** `node.data.storyboard` 落库形态（与 server `ChainStoryboardMeta` 同形，仅字段子集）。 */
export interface StoryboardMetaLike {
  table?: string
  modelKey?: string
  gatewayModelId?: string
  assetNodeIds?: string[]
  nodeBindings?: Record<string, string>
  script?: StoryboardScript
}

export function resolveStoryboardCapabilities(
  modelKey?: string,
  gatewayModelId?: string,
): StoryboardValidationCapabilities | null {
  if (!modelKey) return null
  return resolveVideoModelCapabilities(modelKey, gatewayModelId)
}

export function emptyBeat(startSec: number, endSec: number): StoryboardBeat {
  return {
    startSec,
    endSec,
    action: '',
    lighting: '',
    camera: '',
    dialogue: [],
    sound: [],
  }
}

export function createBlankUnit(unitId: string, durationSec: number): StoryboardUnit {
  return { unitId, durationSec, beats: [emptyBeat(0, durationSec)] }
}

function cloneScript(script: StoryboardScript): StoryboardScript {
  return JSON.parse(JSON.stringify(script)) as StoryboardScript
}

/** 分镜号续号：取现有最大数字 + 1，补足两位。 */
export function nextUnitId(units: readonly StoryboardUnit[]): string {
  let max = 0
  for (const unit of units) {
    const n = Number.parseInt(unit.unitId, 10)
    if (Number.isFinite(n) && n > max) max = n
  }
  return String(max + 1).padStart(2, '0')
}

/**
 * 载入初值（Q1 裁决的确定性顺序）：
 * 已存 `data.storyboard.script` → 用户表单值（调用方覆盖）→ 参数卡答复 → profile 推荐上限（90s）。
 * 无已存脚本时按 `planEpisodeUnits` 给出默认切分方案（不可表示/未选模型 ⇒ 单分镜兜底）。
 */
export function initStoryboardScript(input: {
  storyboard?: StoryboardMetaLike | null
  episode?: number
  /** 推荐单集时长（profile 上限或参数卡答复）；缺省 90 */
  recommendedDurationSec?: number
  modelKey?: string
  gatewayModelId?: string
}): StoryboardScript {
  const saved = input.storyboard?.script
  if (saved && saved.version === STORYBOARD_SCRIPT_VERSION) return cloneScript(saved)

  const modelKey = input.modelKey ?? input.storyboard?.modelKey
  const gateway = input.gatewayModelId ?? input.storyboard?.gatewayModelId
  const caps = resolveStoryboardCapabilities(modelKey, gateway)
  const durationSec = input.recommendedDurationSec ?? 90
  const plan = caps ? planEpisodeUnits({ episodeDurationSec: durationSec, capabilities: caps }) : null
  const units: StoryboardUnit[] = plan?.ok
    ? plan.units.map((u) => createBlankUnit(u.unitId, u.durationSec))
    : [createBlankUnit('01', caps ? Math.min(durationSec, caps.maxDuration) : durationSec)]

  const aspectRatio = caps
    ? caps.allowedAspectRatios.includes('16:9')
      ? '16:9'
      : (caps.allowedAspectRatios[0] ?? '16:9')
    : '16:9'

  return {
    version: STORYBOARD_SCRIPT_VERSION,
    episode: input.episode ?? 1,
    durationSec,
    aspectRatio,
    units,
  }
}

/**
 * `＋ 补镜头`（Q2 二次裁决）：在序列末尾追加一个分镜（续号），语义 = 补拍/补漏；
 * ⛔ 不要求总时长回到单集时长；新分镜只校验自身时长合法 + beat 自洽。
 */
export function appendStoryboardUnit(script: StoryboardScript, caps: StoryboardValidationCapabilities | null): StoryboardUnit {
  const durationSec = caps ? Math.min(caps.maxDuration, Math.max(caps.minDuration, 5)) : 5
  const unit = createBlankUnit(nextUnitId(script.units), durationSec)
  script.units.push(unit)
  return unit
}

export interface StoryboardSaveOps {
  ops: unknown[]
  content: string
  storyboard: StoryboardMetaLike
  /** 落库目标节点 id（新建模式 = 本次生成的 add_node id） */
  nodeId: string
  /** true = 本次新建了 S5 节点（add_node）；false = update_node（既有行为） */
  created: boolean
}

/** 新建 S5 节点的默认标题（spec 2026-12-31 §7.1：`EPnn 分镜脚本`）。 */
export function storyboardNodeTitle(episode?: number): string {
  return `EP${String(episode && episode > 0 ? episode : 1).padStart(2, '0')} 分镜脚本`
}

/**
 * 构造保存载荷：一次写 `data.content` + `data.storyboard`（含 script / table）。
 * `content` 恒等于结构化脚本的确定性序列化（单一真源）。
 *
 * 2027-01-01 规格 §2 A（解死锁的 A 兜底）：
 * - 有 `nodeId` ⇒ 仍只发 `update_node`（既有行为逐字节不变）；
 * - 无 `nodeId`（链路已有 S5 行但尚无产物锚点）⇒ 发 `add_node` 新建 text 节点，
 *   `data = { title, content, storyboard }`——**不写** `SERVER_OWNED_NODE_DATA_KEYS`（如 status）；
 *   position 交给 applier 缺省兜底，不在此虚构坐标。
 */
export function buildStoryboardSaveOps(input: {
  nodeId?: string | null
  meta?: StoryboardMetaLike | null
  script: StoryboardScript
  /** 新建节点 id 生成器（测试注入确定性值；缺省时间戳 + 随机串） */
  newId?: () => string
}): StoryboardSaveOps {
  const content = serializeStoryboardScriptToTable(input.script)
  const storyboard: StoryboardMetaLike = {
    ...(input.meta ?? {}),
    script: input.script,
    table: content,
  }
  const existingId = input.nodeId?.trim()
  if (existingId) {
    const ops = [{ type: 'update_node', payload: { id: existingId, data: { content, storyboard } } }]
    return { ops, content, storyboard, nodeId: existingId, created: false }
  }
  const id = input.newId
    ? input.newId()
    : `text-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const title = storyboardNodeTitle(input.script.episode)
  const ops = [
    {
      type: 'add_node',
      payload: { id, nodeType: 'text', data: { title, content, storyboard } },
    },
  ]
  return { ops, content, storyboard, nodeId: id, created: true }
}

export type CanvasPatchFn = (sessionId: string, ops: unknown[]) => Promise<unknown>

export interface UseStoryboardScriptOptions {
  sessionId: string
  /** 缺省 = 新建模式（保存时 add_node）；有值 = 更新既有节点（update_node） */
  nodeId?: string | null
  meta?: StoryboardMetaLike | null
  /** 支持普通值或响应式 getter/ref（编辑器里模型下拉切换后能力/校验随动） */
  modelKey?: MaybeRefOrGetter<string | undefined>
  gatewayModelId?: MaybeRefOrGetter<string | undefined>
  episode?: number
  recommendedDurationSec?: number
  /** 测试可注入；默认走既有 PATCH 通道 */
  patch?: CanvasPatchFn
}

/** 空表单判定：模型后选时允许按新模型重排默认方案（不覆盖用户已编辑内容）。 */
export function isPristineStoryboardScript(script: StoryboardScript): boolean {
  if (script.units.length !== 1) return false
  const unit = script.units[0]!
  if (unit.beats.length !== 1) return false
  const beat = unit.beats[0]!
  return (
    !beat.action.trim() &&
    !beat.lighting.trim() &&
    !beat.camera.trim() &&
    beat.dialogue.length === 0 &&
    beat.sound.length === 0
  )
}

export function useStoryboardScript(options: UseStoryboardScriptOptions): {
  script: Ref<StoryboardScript>
  capabilities: ComputedRef<StoryboardValidationCapabilities | null>
  validation: ComputedRef<StoryboardValidationResult | null>
  canSave: ComputedRef<boolean>
  saving: Ref<boolean>
  save: () => Promise<{
    ok: boolean
    message?: string
    content?: string
    storyboard?: StoryboardMetaLike
    nodeId?: string
    created?: boolean
  }>
  addUnit: () => StoryboardUnit
} {
  const readModelKey = () => toValue(options.modelKey) ?? options.meta?.modelKey
  const readGateway = () => toValue(options.gatewayModelId) ?? options.meta?.gatewayModelId
  const capabilities = computed(() => resolveStoryboardCapabilities(readModelKey(), readGateway()))
  const script = ref<StoryboardScript>(
    initStoryboardScript({
      storyboard: options.meta,
      episode: options.episode,
      recommendedDurationSec: options.recommendedDurationSec,
      modelKey: readModelKey(),
      gatewayModelId: readGateway(),
    }),
  ) as Ref<StoryboardScript>
  const saving = ref(false)
  const patch: CanvasPatchFn = options.patch ?? ((sid, ops) => canvasApi.patchCanvas(sid, ops))

  const validation = computed<StoryboardValidationResult | null>(() =>
    capabilities.value ? validateStoryboardScript(script.value, capabilities.value) : null,
  )
  const canSave = computed(() => Boolean(capabilities.value) && (validation.value?.ok ?? false) && !saving.value)

  async function save(): Promise<{
    ok: boolean
    message?: string
    content?: string
    storyboard?: StoryboardMetaLike
    nodeId?: string
    created?: boolean
  }> {
    const modelKey = readModelKey()
    const gateway = readGateway()
    if (!capabilities.value) return { ok: false, message: '先选目标视频模型' }
    const verdict = validateStoryboardScript(script.value, capabilities.value)
    if (!verdict.ok) return { ok: false, message: verdict.errors[0]?.message ?? '分镜脚本校验未通过' }
    saving.value = true
    try {
      const built = buildStoryboardSaveOps({
        nodeId: options.nodeId ?? null,
        meta: { ...(options.meta ?? {}), modelKey, gatewayModelId: gateway },
        script: script.value,
      })
      await patch(options.sessionId, built.ops)
      return {
        ok: true,
        content: built.content,
        storyboard: built.storyboard,
        nodeId: built.nodeId,
        created: built.created,
      }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : '保存失败' }
    } finally {
      saving.value = false
    }
  }

  function addUnit(): StoryboardUnit {
    return appendStoryboardUnit(script.value, capabilities.value)
  }

  return { script, capabilities, validation, canSave, saving, save, addUnit }
}
