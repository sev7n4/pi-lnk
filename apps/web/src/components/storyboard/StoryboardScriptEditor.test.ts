// @vitest-environment jsdom
/**
 * StoryboardScriptEditor 真实组件挂载测试（AC-8）。
 *
 * 锁死：七列顺序 / 主时间轴单一编辑源 / 底栏文案（无差额、无合计）/ ＋ 补镜头 /
 * 台词类型动态必填 / 13s 超 max=12 阻断 / 未选模型禁用保存 / 保存走 PATCH update_node
 * 且不写 server-owned 键 / 保存后提示。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import {
  SERVER_OWNED_NODE_DATA_KEYS,
  STORYBOARD_SCRIPT_VERSION,
  validateStoryboardTable,
  type StoryboardBeat,
  type StoryboardScript,
  type StoryboardUnit,
} from '@lnkpi/shared'
import StoryboardScriptEditor from './StoryboardScriptEditor.vue'

vi.mock('@/services/canvas-api', () => ({ canvasApi: { patchCanvas: vi.fn() } }))

const MODEL = 'agnes-video-2.5-flash' // min 4 / max 12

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

function mountEditor(
  script: StoryboardScript | null,
  opts: { modelKey?: string; nodeId?: string } = {},
) {
  const patch = vi.fn().mockResolvedValue({ ok: true })
  const wrapper = mount(StoryboardScriptEditor, {
    props: {
      sessionId: 'session-1',
      nodeId: 'nodeId' in opts ? opts.nodeId : 'node-s5',
      meta: script ? { script, modelKey: opts.modelKey ?? MODEL } : null,
      modelKey: opts.modelKey,
      patch,
    },
  })
  return { wrapper, patch }
}

describe('StoryboardScriptEditor · 静态契约（AC-8）', () => {
  it('七列固定顺序：分镜号｜时长｜剧情描述｜光影氛围｜运镜｜台词/旁白｜音乐音效', () => {
    const { wrapper } = mountEditor(validScript())
    const headers = wrapper.findAll('thead th').map((n) => n.text())
    expect(headers).toEqual(['分镜号', '时长', '剧情描述', '光影氛围', '运镜', '台词/旁白', '音乐音效'])
  })

  it('主时间轴只有一处编辑源：时间输入只在「剧情描述」列（type=number 输入总数 = 时长列 + 每段 2 个）', () => {
    const { wrapper } = mountEditor(validScript())
    const starts = wrapper.findAll('[data-role="beat-start"]')
    const ends = wrapper.findAll('[data-role="beat-end"]')
    expect(starts).toHaveLength(2)
    expect(ends).toHaveLength(2)
    // 时间输入所在单元格同时是 action 所在单元格 ⇒ 属于剧情描述列
    for (const input of [...starts, ...ends]) {
      const td = input.element.closest('td')!
      expect(td.querySelector('[data-role="beat-action"]'), '时间输入必须与 action 同格（剧情描述列）').not.toBeNull()
    }
    // 表格内全部 number 输入 = 1 个分镜时长 + 每段 2 个时间输入（无第二处时间编辑源）
    const numberInputs = wrapper.findAll('table input[type="number"]')
    expect(numberInputs).toHaveLength(1 + 2 * 2)
  })

  it('底栏只显示「分镜数：N」，不出现差额/合计；无「下一步资产管理」假按钮', () => {
    const { wrapper } = mountEditor(validScript())
    expect(wrapper.find('[data-testid="foot-count"]').text()).toBe('分镜数：1')
    const text = wrapper.text()
    expect(text).not.toContain('差额')
    expect(text).not.toContain('合计')
    expect(text).not.toContain('总计')
    const buttonTexts = wrapper.findAll('button').map((b) => b.text())
    expect(buttonTexts.some((t) => t.includes('下一步'))).toBe(false)
    expect(buttonTexts.some((t) => t.includes('资产'))).toBe(false)
    expect(buttonTexts).toContain('＋ 补镜头')
    expect(buttonTexts).toContain('保存分镜脚本')
  })

  it('单集时长超推荐区间仅提示、不阻断保存', () => {
    const { wrapper } = mountEditor(validScript({ durationSec: 10 }))
    expect(wrapper.find('[data-testid="duration-hint"]').text()).toContain('仅提示，不阻断')
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeUndefined()
  })
})

describe('StoryboardScriptEditor · 交互与保存闸门', () => {
  it('＋ 补镜头 追加分镜（续号 02），补好内容后总时长 15s ≠ 10s 仍不报错且可保存', async () => {
    const { wrapper } = mountEditor(validScript())
    await wrapper.find('[data-testid="append-unit"]').trigger('click')
    expect(wrapper.find('[data-testid="foot-count"]').text()).toBe('分镜数：2')
    const ids = wrapper.findAll('[data-testid="unit-id"]').map((n) => (n.element as HTMLInputElement).value)
    expect(ids).toEqual(['01', '02'])
    // 新分镜默认 5s（min 4 max 12 区间内）
    const durations = wrapper.findAll('[data-testid="unit-duration"]').map((n) => (n.element as HTMLInputElement).value)
    expect(durations).toEqual(['10', '5'])
    // 未补内容前校验阻断（空 action/lighting/camera）
    expect(wrapper.find('[data-testid="storyboard-errors"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeDefined()
    // 补内容：新分镜只有一段（第 3 个 beat 输入）
    const actions = wrapper.findAll('[data-role="beat-action"]')
    const lightings = wrapper.findAll('[data-role="beat-lighting"]')
    const cameras = wrapper.findAll('[data-role="beat-camera"]')
    expect(actions).toHaveLength(3)
    await actions[2]!.setValue('补拍：顾砚辞侧目')
    await lightings[2]!.setValue('暖金主光')
    await cameras[2]!.setValue('近景固定')
    const errors = wrapper.find('[data-testid="storyboard-errors"]')
    expect(errors.exists() ? errors.text() : '').not.toMatch(/单集时长|差额/)
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeUndefined()
  })

  it('未选模型 ⇒ 保存禁用并提示「先选目标视频模型」', () => {
    const { wrapper } = mountEditor(null, { modelKey: undefined })
    expect(wrapper.find('[data-testid="model-hint"]').text()).toContain('未选目标视频模型')
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('先选目标视频模型')
  })

  it('13s 分镜在 max=12 模型下被拒（错误定位到分镜 + invalid_unit_duration）且保存禁用', () => {
    const script = validScript({
      durationSec: 13,
      units: [{ unitId: '01', durationSec: 13, beats: [beat(0, 13)] }],
    })
    const { wrapper } = mountEditor(script)
    const errors = wrapper.find('[data-testid="storyboard-errors"]')
    expect(errors.exists()).toBe(true)
    expect(errors.text()).toContain('invalid_unit_duration')
    expect(errors.text()).toContain('分镜01')
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeDefined()
  })

  it('beat_density_high 只提示不拦保存', () => {
    const denseBeats: StoryboardBeat[] = []
    for (let i = 0; i < 6; i++) denseBeats.push(beat((i * 5) / 6, ((i + 1) * 5) / 6))
    const script = validScript({ durationSec: 5, units: [{ unitId: '01', durationSec: 5, beats: denseBeats }] })
    const { wrapper } = mountEditor(script)
    const warnings = wrapper.find('[data-testid="storyboard-warnings"]')
    expect(warnings.exists()).toBe(true)
    expect(warnings.text()).toContain('beat_density_high')
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeUndefined()
  })

  it('台词/旁白：可加多条，类型切换动态必填（对白⇒对话对象 / 独白⇒内心开关 / 旁白⇒两者皆无）', async () => {
    const { wrapper } = mountEditor(validScript())
    expect(wrapper.findAll('[data-role="dialogue-line"]')).toHaveLength(0)
    await wrapper.findAll('[data-role="add-line"]')[0]!.trigger('click')
    expect(wrapper.findAll('[data-role="dialogue-line"]')).toHaveLength(1)
    const line = wrapper.find('[data-role="dialogue-line"]')
    // 默认对白：对话对象有，内心开关无
    expect(line.find('[data-role="dialogue-addressee"]').exists()).toBe(true)
    expect(line.find('[data-role="dialogue-inner"]').exists()).toBe(false)
    // 独白：内心开关有，对话对象无
    await line.find('[data-role="dialogue-kind"]').setValue('monologue')
    expect(wrapper.find('[data-role="dialogue-inner"]').exists()).toBe(true)
    expect(wrapper.find('[data-role="dialogue-addressee"]').exists()).toBe(false)
    // 旁白：两者皆无
    await wrapper.find('[data-role="dialogue-kind"]').setValue('narration')
    expect(wrapper.find('[data-role="dialogue-inner"]').exists()).toBe(false)
    expect(wrapper.find('[data-role="dialogue-addressee"]').exists()).toBe(false)
    // 可加第二条并移除
    await wrapper.findAll('[data-role="add-line"]')[0]!.trigger('click')
    expect(wrapper.findAll('[data-role="dialogue-line"]')).toHaveLength(2)
    await wrapper.findAll('[data-role="remove-line"]')[0]!.trigger('click')
    expect(wrapper.findAll('[data-role="dialogue-line"]')).toHaveLength(1)
  })

  it('保存：走 PATCH update_node 一次写 content + storyboard(script/table)，不写 server-owned 键，并显示已保存提示', async () => {
    const { wrapper, patch } = mountEditor(validScript())
    await wrapper.find('[data-testid="save-storyboard"]').trigger('click')
    await flushPromises()
    expect(patch).toHaveBeenCalledTimes(1)
    const [sessionId, ops] = patch.mock.calls[0] as [string, Array<{ type: string; payload: { id: string; data: Record<string, unknown> } }>]
    expect(sessionId).toBe('session-1')
    expect(ops).toHaveLength(1)
    expect(ops[0]!.type).toBe('update_node')
    expect(ops[0]!.payload.id).toBe('node-s5')
    const data = ops[0]!.payload.data
    expect(Object.keys(data).sort()).toEqual(['content', 'storyboard'])
    for (const key of Object.keys(data)) expect(SERVER_OWNED_NODE_DATA_KEYS.has(key)).toBe(false)
    const content = data.content as string
    const storyboard = data.storyboard as Record<string, unknown>
    expect(content.startsWith('| Shot ID | Beat |')).toBe(true)
    expect(storyboard.script).toEqual(validScript())
    expect(storyboard.table).toBe(content)
    expect(storyboard.modelKey).toBe(MODEL)
    expect(validateStoryboardTable(content, { maxDuration: 12 }).ok).toBe(true)
    expect(wrapper.find('[data-testid="save-notice"]').text()).toBe('已保存，资产拆分由资产管理继续')
    expect(wrapper.emitted('saved')?.[0]?.[0]).toMatchObject({ content })
  })

  it('新建模式（AC-6）：未选模型 ⇒ 下拉可选项含目录视频模型；保存禁用且不发 PATCH', () => {
    const { wrapper, patch } = mountEditor(null, { nodeId: undefined })
    const options = wrapper.findAll('[data-testid="target-model"] option').map((n) => (n.element as HTMLOptionElement).value)
    expect(options[0]).toBe('')
    expect(options).toContain(MODEL)
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeDefined()
    expect(patch).not.toHaveBeenCalled()
  })

  it('新建模式（AC-6）：下拉选模型后能力随动、空壳表单按新模型重排默认方案；空拍点仍守门 ⇒ 补内容后保存只发 add_node', async () => {
    const { wrapper, patch } = mountEditor(null, { nodeId: undefined })
    // 未选模型：能力为 null
    expect(wrapper.find('[data-testid="model-hint"]').text()).toContain('未选目标视频模型')
    // 选择目标模型（与 /provider/bootstrap、list_model_options 同一目录真源）
    await wrapper.find('[data-testid="target-model"]').setValue(MODEL)
    expect(wrapper.find('[data-testid="model-hint"]').text()).toContain(MODEL)
    expect(wrapper.find('[data-testid="model-hint"]').text()).toContain('单镜最长 12s')
    // 空壳表单按新模型重排：90s ⇒ 7×12 + 6，全部可保存
    expect(wrapper.find('[data-testid="foot-count"]').text()).toBe('分镜数：8')
    // 重排后的默认方案拍点全空 ⇒ 仍被校验守门（与既有「空 action/lighting/camera 阻断」口径一致）
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeDefined()
    // 补齐全部拍点内容（每分镜 1 拍）
    const actions = wrapper.findAll('[data-role="beat-action"]')
    const lightings = wrapper.findAll('[data-role="beat-lighting"]')
    const cameras = wrapper.findAll('[data-role="beat-camera"]')
    expect(actions).toHaveLength(8)
    for (let i = 0; i < actions.length; i++) {
      await actions[i]!.setValue(`动作${i + 1}`)
      await lightings[i]!.setValue('暖金主光')
      await cameras[i]!.setValue('近景固定')
    }
    expect(wrapper.find('[data-testid="save-storyboard"]').attributes('disabled')).toBeUndefined()
    await wrapper.find('[data-testid="save-storyboard"]').trigger('click')
    await flushPromises()
    expect(patch).toHaveBeenCalledTimes(1)
    const [sessionId, ops] = patch.mock.calls[0] as [
      string,
      Array<{ type: string; payload: { id: string; nodeType?: string; data: Record<string, unknown> } }>,
    ]
    expect(sessionId).toBe('session-1')
    expect(ops).toHaveLength(1)
    expect(ops[0]!.type).toBe('add_node')
    expect(ops[0]!.payload.nodeType).toBe('text')
    const data = ops[0]!.payload.data
    expect(Object.keys(data).sort()).toEqual(['content', 'storyboard', 'title'])
    for (const key of Object.keys(data)) expect(SERVER_OWNED_NODE_DATA_KEYS.has(key)).toBe(false)
    expect(data.title).toBe('EP01 分镜脚本')
    expect((data.storyboard as Record<string, unknown>).modelKey).toBe(MODEL)
    expect(validateStoryboardTable(data.content as string, { maxDuration: 12 }).ok).toBe(true)
    expect(wrapper.emitted('saved')?.[0]?.[0]).toMatchObject({ created: true })
    expect((wrapper.emitted('saved')?.[0]?.[0] as { nodeId?: string }).nodeId).toBe(ops[0]!.payload.id)
  })

  it('新建模式（AC-6）：用户已编辑内容时切换模型不重排（不覆盖输入）', async () => {
    const { wrapper } = mountEditor(null, { nodeId: undefined })
    // 先编辑动作字段（空壳被打破）
    const action = wrapper.find('[data-role="beat-action"]')
    await action.setValue('沈知意举杯')
    await wrapper.find('[data-testid="target-model"]').setValue(MODEL)
    // 编辑内容被保留（未被默认方案覆盖），分镜数仍为 1
    expect((wrapper.find('[data-role="beat-action"]').element as HTMLInputElement).value).toBe('沈知意举杯')
    expect(wrapper.find('[data-testid="foot-count"]').text()).toBe('分镜数：1')
  })
})
