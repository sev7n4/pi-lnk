import { describe, expect, it, vi } from 'vitest'
import {
  SERVER_OWNED_NODE_DATA_KEYS,
  STORYBOARD_SCRIPT_VERSION,
  serializeStoryboardScriptToTable,
  validateStoryboardScript,
  validateStoryboardTable,
  type StoryboardBeat,
  type StoryboardScript,
  type StoryboardUnit,
} from '@lnkpi/shared'
import {
  appendStoryboardUnit,
  buildStoryboardSaveOps,
  emptyBeat,
  initStoryboardScript,
  isPristineStoryboardScript,
  nextUnitId,
  resolveStoryboardCapabilities,
  storyboardNodeTitle,
  useStoryboardScript,
} from './useStoryboardScript'

vi.mock('@/services/canvas-api', () => ({ canvasApi: { patchCanvas: vi.fn() } }))

const MODEL = 'agnes-video-2.5-flash' // min 4 / max 12，allowedAspectRatios 含 16:9

function beat(startSec: number, endSec: number, extra: Partial<StoryboardBeat> = {}): StoryboardBeat {
  return {
    startSec,
    endSec,
    action: '沈知意举杯',
    lighting: '暖金主光',
    camera: '中景缓慢推近',
    dialogue: [],
    sound: [],
    ...extra,
  }
}

function validUnit(unitId = '01', durationSec = 10): StoryboardUnit {
  return {
    unitId,
    durationSec,
    beats: [beat(0, durationSec / 2), beat(durationSec / 2, durationSec)],
  }
}

function validScript(overrides: Partial<StoryboardScript> = {}): StoryboardScript {
  return {
    version: STORYBOARD_SCRIPT_VERSION,
    episode: 1,
    durationSec: 10,
    aspectRatio: '16:9',
    units: [validUnit()],
    ...overrides,
  }
}

describe('useStoryboardScript · 纯函数', () => {
  it('resolveStoryboardCapabilities：缺 modelKey ⇒ null（未选模型）；有 modelKey ⇒ 真实模型能力', () => {
    expect(resolveStoryboardCapabilities(undefined, undefined)).toBeNull()
    expect(resolveStoryboardCapabilities('', 'gw')).toBeNull()
    const caps = resolveStoryboardCapabilities(MODEL)
    expect(caps).not.toBeNull()
    expect(caps?.maxDuration).toBe(12)
    expect(caps?.minDuration).toBe(4)
  })

  it('initStoryboardScript：已存 script 优先，且返回深拷贝（编辑不污染入参）', () => {
    const saved = validScript()
    const init = initStoryboardScript({ storyboard: { script: saved }, modelKey: MODEL, recommendedDurationSec: 90 })
    expect(init).toEqual(saved)
    init.units[0]!.durationSec = 8
    expect(saved.units[0]!.durationSec).toBe(10)
  })

  it('initStoryboardScript：无已存脚本 ⇒ 按模型能力给出默认切分（90s ⇒ 7×12 + 6）', () => {
    const init = initStoryboardScript({ modelKey: MODEL, recommendedDurationSec: 90, episode: 2 })
    expect(init.episode).toBe(2)
    expect(init.durationSec).toBe(90)
    expect(init.aspectRatio).toBe('16:9')
    expect(init.units.map((u) => u.unitId)).toEqual(['01', '02', '03', '04', '05', '06', '07', '08'])
    expect(init.units.map((u) => u.durationSec)).toEqual([12, 12, 12, 12, 12, 12, 12, 6])
    expect(init.units.reduce((sum, u) => sum + u.durationSec, 0)).toBe(90)
  })

  it('initStoryboardScript：未选模型 ⇒ 单分镜兜底（可打开不可保存）', () => {
    const init = initStoryboardScript({ recommendedDurationSec: 90 })
    expect(init.units).toHaveLength(1)
    expect(init.units[0]!.unitId).toBe('01')
    expect(init.units[0]!.durationSec).toBe(90)
  })

  it('nextUnitId：取最大数字 + 1 补两位；非数字忽略', () => {
    expect(nextUnitId([])).toBe('01')
    expect(nextUnitId([validUnit('01'), validUnit('02')])).toBe('03')
    expect(nextUnitId([validUnit('03'), validUnit('07')])).toBe('08')
  })

  it('appendStoryboardUnit：续号追加分镜，且总时长 ≠ 单集时长不报错（＋ 补镜头语义）', () => {
    const caps = resolveStoryboardCapabilities(MODEL)!
    const script = initStoryboardScript({ storyboard: { script: validScript() }, modelKey: MODEL })
    const added = appendStoryboardUnit(script, caps)
    expect(added.unitId).toBe('02')
    expect(added.durationSec).toBe(5)
    expect(script.units.map((u) => u.unitId)).toEqual(['01', '02'])
    expect(script.durationSec).toBe(10) // 单集时长未被改动
    // 新分镜补内容后：15s ≠ 10s 仍合法（无 Σ=单集时长 校验）
    const lastBeat = added.beats[0]!
    lastBeat.action = '补拍反应镜头'
    lastBeat.lighting = '暖金主光'
    lastBeat.camera = '近景固定'
    script.units[0]!.beats.forEach((b) => {
      b.action = b.action || '动作'
      b.lighting = b.lighting || '光'
      b.camera = b.camera || '镜'
    })
    const verdict = validateStoryboardScript(script, caps)
    expect(verdict.errors).toEqual([])
    expect(verdict.ok).toBe(true)
    expect(script.units.reduce((sum, u) => sum + u.durationSec, 0)).toBe(15)
  })

  it('buildStoryboardSaveOps：一次 update_node 写 content + storyboard(script/table)，不写 server-owned 键', () => {
    const script = validScript()
    const built = buildStoryboardSaveOps({
      nodeId: 'node-s5',
      meta: { modelKey: MODEL, assetNodeIds: ['asset-1'], nodeBindings: { 'V01': 'asset-1' } },
      script,
    })
    expect(built.content).toBe(serializeStoryboardScriptToTable(script))
    expect(built.storyboard.script).toEqual(script)
    expect(built.storyboard.table).toBe(built.content)
    expect(built.storyboard.modelKey).toBe(MODEL)
    expect(built.storyboard.assetNodeIds).toEqual(['asset-1'])
    expect(built.storyboard.nodeBindings).toEqual({ 'V01': 'asset-1' })
    // 序列化串必须过真实 validateStoryboardTable（跨层接线断言）
    const tableCheck = validateStoryboardTable(built.content, { maxDuration: 12 })
    expect(tableCheck.ok, JSON.stringify(tableCheck.errors)).toBe(true)
    // 载荷契约
    expect(built.ops).toEqual([
      {
        type: 'update_node',
        payload: { id: 'node-s5', data: { content: built.content, storyboard: built.storyboard } },
      },
    ])
    const dataKeys = Object.keys((built.ops[0] as { payload: { data: Record<string, unknown> } }).payload.data)
    expect(dataKeys.sort()).toEqual(['content', 'storyboard'])
    for (const key of dataKeys) expect(SERVER_OWNED_NODE_DATA_KEYS.has(key)).toBe(false)
    expect(built.storyboard).not.toHaveProperty('deliveryPlan')
    expect(built.storyboard).not.toHaveProperty('status')
  })

  it('buildStoryboardSaveOps：无 nodeId（新建模式）⇒ add_node 建 text 节点，data 只含 title/content/storyboard（AC-5）', () => {
    const script = validScript({ episode: 3 })
    const built = buildStoryboardSaveOps({ script, newId: () => 'text-new-1' })
    expect(built.created).toBe(true)
    expect(built.nodeId).toBe('text-new-1')
    expect(built.ops).toEqual([
      {
        type: 'add_node',
        payload: {
          id: 'text-new-1',
          nodeType: 'text',
          data: { title: 'EP03 分镜脚本', content: built.content, storyboard: built.storyboard },
        },
      },
    ])
    const data = (built.ops[0] as { payload: { data: Record<string, unknown> } }).payload.data
    for (const key of Object.keys(data)) expect(SERVER_OWNED_NODE_DATA_KEYS.has(key)).toBe(false)
    // 新建路径的序列化串同样必须过真实 validateStoryboardTable（跨层接线断言）
    const tableCheck = validateStoryboardTable(built.content, { maxDuration: 12 })
    expect(tableCheck.ok, JSON.stringify(tableCheck.errors)).toBe(true)
  })

  it('storyboardNodeTitle：EP 号补两位；缺省/非法回 1', () => {
    expect(storyboardNodeTitle(3)).toBe('EP03 分镜脚本')
    expect(storyboardNodeTitle(undefined)).toBe('EP01 分镜脚本')
    expect(storyboardNodeTitle(0)).toBe('EP01 分镜脚本')
  })

  it('isPristineStoryboardScript：单分镜全空 = 空壳；任何编辑过内容 = 非空壳（模型切换重排守门）', () => {
    // 未选模型的单分镜兜底 = 空壳
    const pristine = initStoryboardScript({ recommendedDurationSec: 90 })
    expect(pristine.units).toHaveLength(1)
    expect(isPristineStoryboardScript(pristine)).toBe(true)
    // 任一字段编辑过 ⇒ 非空壳
    pristine.units[0]!.beats[0]!.action = '举杯'
    expect(isPristineStoryboardScript(pristine)).toBe(false)
    // 多分镜 / 多拍 ⇒ 非空壳
    const twoUnits = initStoryboardScript({ storyboard: { script: validScript() }, modelKey: MODEL })
    twoUnits.units.push(validUnit('02'))
    expect(isPristineStoryboardScript(twoUnits)).toBe(false)
  })
})

describe('useStoryboardScript · 保存闸门（Q7）', () => {
  it('未选模型 ⇒ capabilities/validation 为 null、保存禁用、save 不发请求', async () => {
    const patch = vi.fn()
    const api = useStoryboardScript({ sessionId: 's1', nodeId: 'n1', patch })
    // 用合法脚本覆盖兜底脚本，确保「不能保存」只因未选模型而非脚本问题
    api.script.value = validScript()
    expect(api.capabilities.value).toBeNull()
    expect(api.validation.value).toBeNull()
    expect(api.canSave.value).toBe(false)
    const result = await api.save()
    expect(result).toEqual({ ok: false, message: '先选目标视频模型' })
    expect(patch).not.toHaveBeenCalled()
  })

  it('已选模型 + 脚本合法 ⇒ canSave、save 走注入的 PATCH 通道并返回序列化 content', async () => {
    const patch = vi.fn().mockResolvedValue({ ok: true })
    const api = useStoryboardScript({
      sessionId: 's1',
      nodeId: 'n1',
      modelKey: MODEL,
      meta: { script: validScript(), modelKey: MODEL },
      patch,
    })
    expect(api.capabilities.value?.maxDuration).toBe(12)
    expect(api.validation.value?.ok).toBe(true)
    expect(api.canSave.value).toBe(true)
    const result = await api.save()
    expect(result.ok).toBe(true)
    expect(result.content).toBe(serializeStoryboardScriptToTable(validScript()))
    expect(patch).toHaveBeenCalledTimes(1)
    const [sessionId, ops] = patch.mock.calls[0]!
    expect(sessionId).toBe('s1')
    expect((ops as Array<{ type: string; payload: { id: string } }>)[0]!.type).toBe('update_node')
    expect((ops as Array<{ payload: { id: string } }>)[0]!.payload.id).toBe('n1')
    expect(api.saving.value).toBe(false)
  })

  it('13s 分镜在 max=12 模型下被阻断（invalid_unit_duration）', async () => {
    const patch = vi.fn()
    const script = validScript({
      durationSec: 13,
      units: [{ unitId: '01', durationSec: 13, beats: [beat(0, 13)] }],
    })
    const api = useStoryboardScript({
      sessionId: 's1',
      nodeId: 'n1',
      modelKey: MODEL,
      meta: { script, modelKey: MODEL },
      patch,
    })
    expect(api.validation.value?.ok).toBe(false)
    expect(api.validation.value?.errors.map((e) => e.code)).toContain('invalid_unit_duration')
    expect(api.canSave.value).toBe(false)
    const result = await api.save()
    expect(result.ok).toBe(false)
    expect(result.message).toContain('时长')
    expect(patch).not.toHaveBeenCalled()
  })

  it('beat_density_high 只是警告，不阻断保存', async () => {
    const patch = vi.fn().mockResolvedValue({ ok: true })
    const denseBeats: StoryboardBeat[] = []
    const n = 6
    for (let i = 0; i < n; i++) denseBeats.push(beat((i * 5) / n, ((i + 1) * 5) / n))
    const script = validScript({
      durationSec: 5,
      units: [{ unitId: '01', durationSec: 5, beats: denseBeats }],
    })
    const api = useStoryboardScript({
      sessionId: 's1',
      nodeId: 'n1',
      modelKey: MODEL,
      meta: { script, modelKey: MODEL },
      patch,
    })
    expect(api.validation.value?.ok).toBe(true)
    expect(api.validation.value?.warnings.map((w) => w.code)).toContain('beat_density_high')
    expect(api.canSave.value).toBe(true)
    expect((await api.save()).ok).toBe(true)
    expect(patch).toHaveBeenCalledTimes(1)
  })

  it('保存失败（PATCH 抛错）⇒ ok:false 且不残留 saving', async () => {
    const patch = vi.fn().mockRejectedValue(new Error('network down'))
    const api = useStoryboardScript({
      sessionId: 's1',
      nodeId: 'n1',
      modelKey: MODEL,
      meta: { script: validScript(), modelKey: MODEL },
      patch,
    })
    const result = await api.save()
    expect(result).toEqual({ ok: false, message: 'network down' })
    expect(api.saving.value).toBe(false)
  })

  it('新建模式（无 nodeId）save ⇒ PATCH 只含 add_node，返回 created 节点 id（AC-5 保存闸门）', async () => {
    const patch = vi.fn().mockResolvedValue({ ok: true })
    const api = useStoryboardScript({ sessionId: 's1', modelKey: MODEL, meta: null, patch })
    api.script.value = validScript()
    const result = await api.save()
    expect(result.ok).toBe(true)
    expect(result.created).toBe(true)
    expect(result.nodeId).toMatch(/^text-/)
    expect(patch).toHaveBeenCalledTimes(1)
    const ops = patch.mock.calls[0]![1] as Array<{ type: string }>
    expect(ops.map((o) => o.type)).toEqual(['add_node'])
  })

  it('emptyBeat 默认返回空台词/空音效（空 = 不写「无」的数据形态）', () => {
    expect(emptyBeat(0, 2)).toEqual({
      startSec: 0,
      endSec: 2,
      action: '',
      lighting: '',
      camera: '',
      dialogue: [],
      sound: [],
    })
  })
})
