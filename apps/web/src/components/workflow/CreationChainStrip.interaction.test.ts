// @vitest-environment jsdom
/**
 * CreationChainStrip 真实组件挂载与点击行为测试（Important 5）。
 *
 * 用已安装的 `@vue/test-utils` + jsdom 直接挂载 SFC，锁死 Critical 2/3 的破坏性回归：
 * - 7 个阶段真实渲染；
 * - 点击「回溯影响面」只触发 previewImpact（零写库），不触发 confirmImpact；
 * - 只有显式点击「确认执行回溯」才触发 confirmImpact；
 * - 无链时整条 strip 不渲染、只读 GET、零建链入口（2026-12-29 裁决：撤起步 UI，由参数卡 format 自动建链）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CreationChainStrip from './CreationChainStrip.vue'
import { CHAIN_REENTRY_PRECONDITIONS } from '@lnkpi/shared'

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../../services/api', () => ({ api: { get: apiGet, post: apiPost } }))
// 渲染能力位单独 mock：避免组件的 capabilities 探测混入链路 API 调用计数。
vi.mock('@/composables/useCapabilities', () => ({
  useCapabilities: () => ({ videoTimelineRenderEnabled: { value: false } }),
}))

const IMPACT = {
  affectedStages: ['S3', 'S4', 'S5', 'S6', 'S7'],
  affectedNodeIds: ['node-S3-ep1', 'node-S3-ep2', 'node-S4'],
  autoRerunStages: ['S3', 'S5', 'S6'],
  manualConfirmStages: ['S4', 'S7'],
  requireReconfirm: true,
}

const CHAIN = {
  id: 'chain-1',
  sessionId: 'session-1',
  format: 'drama_short',
  state: 'running',
  currentStage: 'S2',
  planDigest: 'digest-1',
  stages: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map((stageId) => ({
    stageId,
    status: stageId === 'S1' ? 'done' : 'pending',
    artifactNodeId: stageId === 'S1' ? 'node-S1' : undefined,
    artifactNodeIds: stageId === 'S3' ? ['node-S3-ep1', 'node-S3-ep2'] : undefined,
    autoRerunCount: 0,
  })),
  facts: { planDigest: 'digest-1', state: 'running', stages: [], pendingScriptFreezeApproved: false },
}

/**
 * ⭐ P3-D16 建链即完成后的链形态（S1 已 `done` + 锚点是**产物类型名** + 链从 S2 推进）。
 *
 * ⚠️ 这里的 `'story_row'` 是**服务端事实的形态**（S1 的产物 = Story 行 ⇒ 服务端把计划契约里的
 *    `outputAnchor` 原样写进 `artifactNodeId`），**不是** web 侧的判据字面量 ——
 *    web 侧只认「计划契约声明的产物类型名词表」这个语义判据。
 */
const D16_PLAN = {
  format: 'drama_short',
  stages: [
    { stageId: 'S1', inputAnchor: ['brief'], outputAnchor: 'story_row' },
    { stageId: 'S2', inputAnchor: ['story_row'], outputAnchor: 'outline_text' },
    { stageId: 'S3', inputAnchor: ['outline_text'], outputAnchor: 'episode_synopsis_text' },
    { stageId: 'S4', inputAnchor: ['episode_synopsis_text'], outputAnchor: 'script_text_frozen' },
    { stageId: 'S5', inputAnchor: ['script_text_frozen'], outputAnchor: 'storyboard_table' },
    { stageId: 'S6', inputAnchor: ['storyboard_table'], outputAnchor: 'delivery_plan' },
    { stageId: 'S7', inputAnchor: ['delivery_plan'], outputAnchor: 'degrade_delivery' },
  ],
  gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}

/** S2 的锚点是**真实画布节点 id**（UUID 形态，与产物类型名毫无关系）。 */
const S2_CANVAS_NODE_ID = 'f3b1c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

const D16_CHAIN = {
  id: 'chain-d16',
  sessionId: 'session-1',
  format: 'drama_short',
  state: 'running',
  currentStage: 'S3',
  planDigest: 'digest-d16',
  plan: D16_PLAN,
  stages: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map((stageId) => ({
    stageId,
    status: stageId === 'S1' || stageId === 'S2' ? 'done' : 'pending',
    artifactNodeId: stageId === 'S1' ? 'story_row' : stageId === 'S2' ? S2_CANVAS_NODE_ID : undefined,
    artifactNodeIds: stageId === 'S3' ? ['node-S3-ep1', 'node-S3-ep2'] : undefined,
    artifactHash: stageId === 'S1' ? 'hash-s1-story-row' : stageId === 'S2' ? 'hash-s2-outline' : undefined,
    autoRerunCount: 0,
  })),
  facts: { planDigest: 'digest-d16', state: 'running', stages: [], pendingScriptFreezeApproved: false },
}

function mountStrip() {
  return mount(CreationChainStrip, { props: { chainId: '', sessionId: 'session-1' } })
}

beforeEach(() => {
  apiGet.mockReset()
  apiPost.mockReset()
  apiGet.mockResolvedValue({ data: CHAIN })
  apiPost.mockResolvedValue({ data: IMPACT })
})

describe('CreationChainStrip · 真实 DOM 渲染与交互', () => {
  it('渲染 7 个阶段步骤、S1 软门 / S4 硬门 / S7 降级文案', async () => {
    const wrapper = mountStrip()
    await flushPromises()
    expect(wrapper.findAll('[data-testid="creation-chain-step"]')).toHaveLength(7)
    expect(wrapper.findAll('[data-testid="creation-chain-step"]').map((n) => n.attributes('data-stage-id')))
      .toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'])
    expect(wrapper.text()).toContain('立项确认（可跳过）')
    expect(wrapper.text()).toContain('剧本冻结硬门')
    expect(wrapper.text()).toContain('降级交付：逐镜素材 + timeline 草稿 + 说明单')
    expect(apiGet).toHaveBeenCalledWith('/creation-chains/session-1')
  })

  it('P2：全阶段显示真实状态（无「后续阶段」占位），S5/S6 开放回溯影响面入口，S7 明示未出片', async () => {
    const wrapper = mountStrip()
    await flushPromises()
    expect(wrapper.text()).not.toContain('后续阶段')
    // S5/S6 的回溯影响面入口可用（S7 为终态无下游）
    expect(wrapper.find('[data-impact-from="S5"]').exists()).toBe(true)
    expect(wrapper.find('[data-impact-from="S6"]').exists()).toBe(true)
    expect(wrapper.find('[data-impact-from="S7"]').exists()).toBe(false)
    // 诚实性：渲染能力关闭时必须明示未出片
    const hint = wrapper.find('[data-testid="creation-chain-s7-hint"]').text()
    expect(hint).toContain('未出片')
    expect(hint).not.toContain('已出片')
    // 阶段状态取真实服务端状态
    const s2 = wrapper.find('[data-stage-id="S2"]')
    expect(s2.attributes('data-status')).toBe('pending')
    expect(s2.text()).toContain('待开始')
  })

  it('P2：多产物阶段（S3）逐节点给出定位入口', async () => {
    const wrapper = mountStrip()
    await flushPromises()
    const located = wrapper.findAll('[data-locate-node-id]').map((n) => n.attributes('data-locate-node-id'))
    expect(located).toContain('node-S1')
    expect(located).toContain('node-S3-ep1')
    expect(located).toContain('node-S3-ep2')
  })

  it('点击「回溯影响面」只触发只读 previewImpact，绝不触发 confirmImpact（Critical 2）', async () => {
    const wrapper = mountStrip()
    await flushPromises()
    const button = wrapper.find('[data-impact-from="S2"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')
    await flushPromises()
    expect(apiPost).toHaveBeenCalledTimes(1)
    expect(apiPost).toHaveBeenCalledWith('/creation-chains/chain-1/impact/preview', { fromStage: 'S2' })
    expect(apiPost).not.toHaveBeenCalledWith('/creation-chains/chain-1/impact/confirm', expect.anything())
    expect(apiPost).not.toHaveBeenCalledWith('/creation-chains/chain-1/impact', expect.anything())
    expect(wrapper.find('[data-testid="creation-chain-impact-preview"]').text()).toContain('自动重跑 S3、S5、S6')
    expect(wrapper.find('[data-testid="creation-chain-impact-preview"]').text()).toContain('需人工确认 S4、S7')
  })

  it('显式点击「确认执行回溯」才触发 confirmImpact 并刷新视图', async () => {
    const wrapper = mountStrip()
    await flushPromises()
    await wrapper.find('[data-impact-from="S2"]').trigger('click')
    await flushPromises()
    expect(apiPost).toHaveBeenCalledTimes(1)
    const confirmButton = wrapper.find('[data-testid="creation-chain-impact-confirm"]')
    expect(confirmButton.exists()).toBe(true)
    await confirmButton.trigger('click')
    await flushPromises()
    expect(apiPost).toHaveBeenCalledTimes(2)
    expect(apiPost).toHaveBeenLastCalledWith('/creation-chains/chain-1/impact/confirm', { fromStage: 'S2' })
    expect(wrapper.find('[data-testid="creation-chain-impact-preview"]').exists()).toBe(false)
  })

  it('无链时整条 strip 不渲染、只读 GET 返回 null、零 create=true 与零起步入口（2026-12-29 裁决）', async () => {
    apiGet.mockResolvedValue({ data: null })
    const wrapper = mountStrip()
    await flushPromises()
    // 只看一次只读 GET；绝不带 create=true，绝不查 stories 列表
    expect(apiGet).toHaveBeenCalledTimes(1)
    expect(apiGet).toHaveBeenCalledWith('/creation-chains/session-1')
    // 断言必须**咬得住**：任何形式的建链请求与起步控件都会被抓住
    const urls = apiGet.mock.calls.map((c) => c[0] as string)
    expect(urls.some((u) => u.includes('create=')), '画布绝不可发建链请求').toBe(false)
    expect(urls.some((u) => u.includes('/stories')), '画布不得为判定入口而查剧情项目列表').toBe(false)
    expect(wrapper.find('[data-testid="creation-chain-strip"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="creation-chain-start"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="creation-chain-format"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="creation-chain-step"]')).toHaveLength(0)
  })

  it('awaiting_user 且当前 S4/S7 时展示硬门确认提示并可触发 confirmStage', async () => {
    apiGet.mockResolvedValueOnce({ data: { ...CHAIN, state: 'awaiting_user', currentStage: 'S4' } })
    apiPost.mockResolvedValueOnce({ data: { stageId: 'S4', state: 'running' } })
    const wrapper = mountStrip()
    await flushPromises()
    expect(wrapper.find('[data-testid="creation-chain-gate-confirm"]').text()).toContain('剧本冻结硬门需确认')
    await wrapper.find('[data-testid="creation-chain-gate-confirm"] button').trigger('click')
    await flushPromises()
    expect(apiPost).toHaveBeenCalledWith('/creation-chains/chain-1/confirm', { stageId: 'S4' })
  })

  it('F5：needs_repair 时「确认执行回溯」带上合法证据键 impact_reconfirmed（running 态不带证据）', async () => {
    // ⚠️ 交互用例（不是源码级静态断言）：真挂载、真点「确认执行回溯」、断言**请求体**。
    // 证据键必须取自 shared 闭集（前端不得自造字面量）。
    expect(CHAIN_REENTRY_PRECONDITIONS[0]).toBe('impact_reconfirmed')

    // needs_repair ⇒ 必须带证据（否则服务端 chain_state_needs_repair_requires_evidence 直接拒）
    apiGet.mockResolvedValueOnce({ data: { ...CHAIN, state: 'needs_repair' } })
    const repairWrapper = mountStrip()
    await flushPromises()
    await repairWrapper.find('[data-impact-from="S2"]').trigger('click')
    await flushPromises()
    await repairWrapper.find('[data-testid="creation-chain-impact-confirm"]').trigger('click')
    await flushPromises()
    const repairConfirm = apiPost.mock.calls.find((c) => c[0] === '/creation-chains/chain-1/impact/confirm')
    expect(repairConfirm, 'needs_repair 态必须发出 impact/confirm 请求').toBeDefined()
    expect(repairConfirm?.[1]).toEqual({ fromStage: 'S2', evidence: 'impact_reconfirmed' })

    // 对照组：running 态不得带证据（证明证据确实由 needs_repair 分支决定，而不是恒真附带）
    apiPost.mockReset()
    apiPost.mockResolvedValue({ data: IMPACT })
    const runningWrapper = mountStrip()
    await flushPromises()
    await runningWrapper.find('[data-impact-from="S2"]').trigger('click')
    await flushPromises()
    await runningWrapper.find('[data-testid="creation-chain-impact-confirm"]').trigger('click')
    await flushPromises()
    const runningConfirm = apiPost.mock.calls.find((c) => c[0] === '/creation-chains/chain-1/impact/confirm')
    expect(runningConfirm?.[1]).toEqual({ fromStage: 'S2' })
  })
})

/**
 * ⭐ P3-D16（S1 建链即完成）· 定位入口的死链修复。
 *
 * 缺陷形态：服务端把 S1 的**产物类型名**（Story 行）写进 `stages[].artifactNodeId` ⇒
 * web 侧「有 artifactNodeId 就渲染定位按钮」的通用逻辑会给 S1 渲染一个指向**不存在节点**的按钮
 * ⇒ 死链（点了定位不到任何东西）。
 *
 * 判据（语义级）：只有**真实画布节点 id**才渲染定位按钮；判据取自服务端下发的**计划契约**
 * （产物类型名词表），**不是**硬编码 `'story_row'` 字面量。
 */
describe('P3-D16 · S1 的锚点是 Story 行（不是画布节点）⇒ 不渲染死链定位按钮', () => {
  // ⚠️ 位置约束：本组排在文件最后 —— 变异点（M-S / M-T：把判据去掉 ⇒ 改成「有 artifactNodeId 就渲染」）
  //    必须**首个**红在本组第一个用例上（前面的用例夹具里没有产物类型名锚点 ⇒ 不受影响）。
  it('P3-D16：S1 已完成且锚点是产物类型名（story_row）⇒ 不渲染 S1 的「定位产物」按钮（无死链）', async () => {
    apiGet.mockResolvedValue({ data: D16_CHAIN })
    const wrapper = mountStrip()
    await flushPromises()
    // S1 阶段本身照常渲染（状态是「已完成」）—— 只是在**没有画布节点**时不给定位入口
    const s1 = wrapper.find('[data-stage-id="S1"]')
    expect(s1.exists(), 'S1 阶段必须照常渲染').toBe(true)
    expect(s1.attributes('data-status'), 'D16：S1 建链即完成').toBe('done')
    expect(s1.find('[data-locate-node-id]').exists(), 'S1 的锚点是 Story 行 ⇒ 不得渲染定位按钮（死链）').toBe(false)
    // 整条链上不得出现指向该产物类型名的定位入口
    const located = wrapper.findAll('[data-locate-node-id]').map((n) => n.attributes('data-locate-node-id'))
    expect(located, '任何阶段都不得渲染指向产物类型名的定位入口').not.toContain('story_row')
  })

  it('P3-D16：S2 已完成且锚点是真实画布节点 id ⇒ 仍渲染「定位产物」按钮（判据有区分度）', async () => {
    apiGet.mockResolvedValue({ data: D16_CHAIN })
    const wrapper = mountStrip()
    await flushPromises()
    const s2 = wrapper.find('[data-stage-id="S2"]')
    expect(s2.attributes('data-status')).toBe('done')
    expect(
      s2.find(`[data-locate-node-id="${S2_CANVAS_NODE_ID}"]`).exists(),
      '真实画布节点 id 必须保留定位入口（判据不得把按钮全干掉）',
    ).toBe(true)
    // 点击仍按既有语义 emit 画布节点 id
    await s2.find(`[data-locate-node-id="${S2_CANVAS_NODE_ID}"]`).trigger('click')
    expect(wrapper.emitted('locate-node')).toEqual([[S2_CANVAS_NODE_ID]])
  })

  it('P3-D16：S3 多锚点阶段仍逐节点渲染定位入口（多锚点行为零回归）', async () => {
    apiGet.mockResolvedValue({ data: D16_CHAIN })
    const wrapper = mountStrip()
    await flushPromises()
    const located = wrapper.findAll('[data-locate-node-id]').map((n) => n.attributes('data-locate-node-id'))
    expect(located).toContain('node-S3-ep1')
    expect(located).toContain('node-S3-ep2')
  })
})

/**
 * ⭐ 规格 2026-12-31 §9.1：S5 产物（分镜脚本节点）上的「编辑分镜脚本」入口。
 * 不新增阶段、不新建链控制；只挂在 S5 的真实产物锚点上，点击 emit 画布节点 id 给页面开浮层。
 */
describe('S5 分镜脚本编辑入口', () => {
  const S5_NODE_ID = 'node-s5-storyboard'
  const S5_CHAIN = {
    ...CHAIN,
    stages: CHAIN.stages.map((s) =>
      s.stageId === 'S5' ? { ...s, status: 'done', artifactNodeId: S5_NODE_ID } : s,
    ),
  }

  it('S5 有产物锚点 ⇒ 渲染「编辑分镜脚本」，点击 emit edit-storyboard(nodeId)', async () => {
    apiGet.mockResolvedValue({ data: S5_CHAIN })
    const wrapper = mountStrip()
    await flushPromises()
    const s5 = wrapper.find('[data-stage-id="S5"]')
    const edit = s5.find('[data-testid="edit-storyboard"]')
    expect(edit.exists()).toBe(true)
    expect(edit.attributes('data-edit-storyboard-node-id')).toBe(S5_NODE_ID)
    expect(edit.text()).toBe('编辑分镜脚本')
    await edit.trigger('click')
    expect(wrapper.emitted('edit-storyboard')).toEqual([[S5_NODE_ID]])
    // 定位入口仍保留（编辑入口不是替代定位）
    expect(s5.find(`[data-locate-node-id="${S5_NODE_ID}"]`).exists()).toBe(true)
    // 非 S5 阶段不得渲染编辑分镜脚本入口
    const editButtons = wrapper.findAll('[data-testid="edit-storyboard"]')
    expect(editButtons).toHaveLength(1)
  })

  it('S5 无产物锚点时（未出产物）仍渲染编辑入口，点击 emit 空串（新建模式，2027-01-01 规格 §2 A）', async () => {
    apiGet.mockResolvedValue({ data: CHAIN })
    const wrapper = mountStrip()
    await flushPromises()
    const s5 = wrapper.find('[data-stage-id="S5"]')
    const edit = s5.find('[data-testid="edit-storyboard"]')
    expect(edit.exists()).toBe(true)
    expect(edit.attributes('data-edit-storyboard-node-id')).toBe('')
    expect(edit.text()).toBe('编辑分镜脚本')
    await edit.trigger('click')
    expect(wrapper.emitted('edit-storyboard')).toEqual([['']])
    // 非 S5 阶段不得渲染编辑分镜脚本入口（常驻只发生在 S5 行）
    expect(wrapper.findAll('[data-testid="edit-storyboard"]')).toHaveLength(1)
  })
})
