import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import { useAgentStore } from '@/stores/agent'
import AgentSideRail from './AgentSideRail.vue'
import AgentSvgCard from './presentation/AgentSvgCard.vue'

vi.mock('@/services/sessions-api', () => ({
  sessionsApi: {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue({ messages: [] }),
  },
}))

vi.mock('@/services/api-base', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/api-base')>()),
  apiUrl: (p: string) => p,
}))

/**
 * 拦掉 provider bootstrap 的真实网络请求。
 *
 * `AgentSideRail.vue:1302` 调 `useProviderBootstrap()`，它 onMounted 就发
 * `providerApi.bootstrap()`。jsdom 里没有网络 ⇒ 必然 reject。
 *
 * ⚠️ 而 `useProviderBootstrap.load()` 的 `.catch()` 里**又`throw err` 重新抛出**
 * （既存实现，不是本PR 引入）⇒ 变成 unhandled promise rejection，vitest 记入
 * `Errors N errors` 并返回非零退出码 —— 即使全部Test Files / Tests 都 passed。
 *
 * 本用例组只关心 svg_card 的挂载与净化，不需要provider 配置，
 * 在此 mock 掉是正确粒度（不该为了跑通 A 的测试去改 B 的生产代码）。
 */
vi.mock('@/services/provider-api', () => ({
  providerApi: {
    bootstrap: vi.fn().mockResolvedValue({
      platformChannel: null,
      channels: [],
      preferences: null,
      webdav: null,
    }),
  },
}))

async function mountRail() {
  // jsdom 无 matchMedia，useAgentMobileLayout 在 setup 里就调它
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()
  const w = mount(AgentSideRail, {
    global: { plugins: [router] },
    props: { sessionId: 's1' },
  })
  // onMounted 的 bootstrapThread → loadHistory 会整体替换 messages，
  // 必须在它落定之后才 seed，否则种子消息被冲掉（挂载点断言恒空）。
  await flushPromises()
  return w
}

/**
 * seed 一轮「用户提问 + 助手回文」并返回 store。
 *
 * `content` 非空时，助手有可见文本，走 `hasBubbleContent` 既有路径。
 * 零文本 + svg_card 的组合由下面的「气泡门禁」describe 单独覆盖。
 */
function seedTurn(): ReturnType<typeof useAgentStore> {
  const agent = useAgentStore()
  agent.addUserMessage('给我看看画布')
  const msg = agent.startAssistantMessage()
  msg.content = '这是当前画布视图'
  return agent
}

/**
 * seed 一轮「只有卡片、没有助手文本」的轮次：svg_card 就是该轮的**全部**产出。
 * 若气泡门禁不放行，这条轮次在界面上什么都不渲染（PR #65 同类静默失效）。
 */
function seedCardOnlyTurn(): ReturnType<typeof useAgentStore> {
  const agent = useAgentStore()
  agent.addUserMessage('给我看看画布')
  const msg = agent.startAssistantMessage()
  msg.content = ''
  return agent
}

/** `handleEvent` 是 <script setup> 内部函数，不在组件公开实例类型上；测试按事件形状直投。 */
type RailVm = { handleEvent: (event: { type: string; data: unknown }) => void }

function fire(w: ReturnType<typeof mount>, data: unknown): void {
  ;(w.vm as unknown as RailVm).handleEvent({ type: 'canvas_command', data })
}

/**
 * 走真实链路：SSE `canvas_command` 事件 → handleEvent switch → store.setPresentation
 * → 模板挂载点渲染 AgentSvgCard。断言的是「卡片真的上屏 + payload 逐字段透传」，
 * 不是 store 内部状态（store 侧已由 agent.setPresentation.test.ts 锁）。
 */
describe('AgentSideRail：canvas_command svg_card 上屏', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('渲染 AgentSvgCard 并透传 svg / title / annotations', async () => {
    const w = await mountRail()
    seedTurn()

    fire(w, {
      type: 'svg_card',
      title: '画布视图',
      svg: '<svg viewBox="0 0 10 10"><rect width="4" height="4" fill="#333"/></svg>',
      annotations: [{ nodeId: 'n1', text: '此处密度偏高', severity: 'warn' }],
    })
    await flushPromises()

    const card = w.findComponent(AgentSvgCard)
    expect(card.exists()).toBe(true)
    expect(card.props('svg')).toContain('<rect')
    expect(card.props('title')).toBe('画布视图')
    expect(card.props('annotations')).toEqual([
      { nodeId: 'n1', text: '此处密度偏高', severity: 'warn' },
    ])
    // 真实上屏（净化后注入画布区），不只是 props 通了
    expect(w.find('[data-testid="svg-card"]').exists()).toBe(true)
    expect(w.text()).toContain('此处密度偏高')
  })

  it('svg_card 不进 AgentPresentationHost（无空 stepper）', async () => {
    const w = await mountRail()
    const agent = seedTurn()
    fire(w, { type: 'svg_card', svg: '<svg viewBox="0 0 10 10"><rect/></svg>' })
    // 结束流：historyPresentation 才会被模板读到
    agent.finishStreaming()
    await flushPromises()

    expect(w.find('[data-testid="agent-presentation-host"]').exists()).toBe(false)
    expect(w.findComponent(AgentSvgCard).exists()).toBe(true)
  })

  it('非 svg_card 的 canvas_command 不误挂卡片', async () => {
    const w = await mountRail()
    const agent = seedTurn()
    fire(w, { type: 'undo' })
    await flushPromises()

    expect(w.findComponent(AgentSvgCard).exists()).toBe(false)
    expect(agent.messages[agent.messages.length - 1].presentation).toBeUndefined()
  })

  it('svg: ""（服务端超限丢弃）仍上屏，走 AgentSvgCard 的「已丢弃」降级文案', async () => {
    const w = await mountRail()
    seedTurn()
    fire(w, { type: 'svg_card', svg: '' })
    await flushPromises()

    expect(w.findComponent(AgentSvgCard).exists()).toBe(true)
    expect(w.find('[data-testid="svg-card-discarded"]').exists()).toBe(true)
  })
})

/**
 * 刷新恢复（spec §4.6 第 3 跳）：本文件上面几组走 SSE 实时路径；
 * 这一组走 `loadHistory` —— 卡片只存在于 `metadata.executionEvents` 里
 * （服务端落库通道），前端必须从事件序列重放出 `presentation` 才能上屏。
 *
 * 不断言 store 内部状态（`agent.svgCardReplay.test.ts` 已锁那一跳），
 * 这里只锁「重放出来的卡片真的走到 DOM」。
 */
describe('AgentSideRail：svg_card 刷新恢复（executionEvents 重放）', () => {
  beforeEach(() => setActivePinia(createPinia()))

  /** 一条只带 executionEvents 的历史 assistant 消息（服务端落库后的真实形状）。 */
  function historyAssistant(content: string, cmd: Record<string, unknown>) {
    return {
      id: 'm1',
      sessionId: 's1',
      role: 'assistant' as const,
      content,
      createdAt: '2026-10-03T00:00:00.000Z',
      metadata: JSON.stringify({
        executionEvents: [
          { type: 'tool_call', data: { name: 'render_canvas_view' } },
          { type: 'canvas_command', data: { type: 'svg_card', ...cmd } },
        ],
      }),
    }
  }

  it('重放出的卡片上屏（刷新后仍可见）', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    agent.loadHistory([
      historyAssistant('这是当前画布视图', {
        svg: '<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>',
        title: '画布视图',
      }),
    ])
    await flushPromises()

    const card = w.findComponent(AgentSvgCard)
    expect(card.exists()).toBe(true)
    expect(card.props('svg')).toContain('<rect')
    expect(card.props('title')).toBe('画布视图')
    expect(w.find('[data-testid="svg-card"]').exists()).toBe(true)
  })

  it('零助手文本 + 重放卡片：气泡门禁仍放行（否则刷新后卡片静默不可见）', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    agent.loadHistory([historyAssistant('', { svg: '<svg viewBox="0 0 10 10"><rect/></svg>' })])
    await flushPromises()

    expect(w.findComponent(AgentSvgCard).exists()).toBe(true)
    expect(w.find('[data-testid="svg-card"]').exists()).toBe(true)
  })

  it('svg: "" 的降级文案也必须恢复（真值门禁会把它吞掉）', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    agent.loadHistory([historyAssistant('看图', { svg: '' })])
    await flushPromises()

    expect(w.find('[data-testid="svg-card-discarded"]').exists()).toBe(true)
  })

  it('无 svg_card 的历史消息不上屏（重放不凭空造卡）', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    agent.loadHistory([
      {
        id: 'm1',
        sessionId: 's1',
        role: 'assistant' as const,
        content: '已生成主图',
        createdAt: '2026-10-03T00:00:00.000Z',
        metadata: JSON.stringify({
          executionEvents: [
            { type: 'canvas_command', data: { type: 'focus_node', nodeId: 'n1' } },
          ],
        }),
      },
    ])
    await flushPromises()

    expect(w.findComponent(AgentSvgCard).exists()).toBe(false)
    expect(agent.messages[0].presentation).toBeUndefined()
  })
})

/**
 * 气泡门禁（`shouldShowMessageBubbleText`）放行规则。
 *
 * 整块卡片区（含 AgentSvgCard）都挂在该门禁的 `v-if` 内（`AgentSideRail.vue:3033` 开、
 * `:3134` 闭）。门禁判据是「有可见文本」，所以**只有卡片、没有助手文本**的轮次，
 * 若门禁不放行 ⇒ 卡片是那一轮的全部产出却什么都不渲染（PR #65 同类静默失效）。
 *
 * 边界：既放行卡片，又必须保住 P0 决策 2「零内容不渲染气泡」——
 * 无文本且无卡片的轮次（典型是 waiting_user 阻塞期）仍不得产生空白气泡。
 */
describe('AgentSideRail：svg_card 轮次的气泡门禁', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('有 svg_card 但零助手文本：卡片仍上屏（不放行就等于卡片不可见）', async () => {
    const w = await mountRail()
    seedCardOnlyTurn()

    fire(w, { type: 'svg_card', svg: '<svg viewBox="0 0 10 10"><rect/></svg>' })
    await flushPromises()

    const card = w.findComponent(AgentSvgCard)
    expect(card.exists()).toBe(true)
    expect(w.find('[data-testid="svg-card"]').exists()).toBe(true)
  })

  it('零文本 + svg: ""（超限丢弃）：降级文案也必须可见', async () => {
    const w = await mountRail()
    seedCardOnlyTurn()

    fire(w, { type: 'svg_card', svg: '' })
    await flushPromises()

    expect(w.find('[data-testid="svg-card-discarded"]').exists()).toBe(true)
  })

  it('P0 演进（流式归一补位）：零文本零卡片的 live 轮渲染「正在准备…」占位，不得是空白气泡', async () => {
    const w = await mountRail()
    const agent = seedCardOnlyTurn()

    expect(agent.messages[agent.messages.length - 1].presentation).toBeUndefined()
    await flushPromises()

    // 2026-11-03 流式归一补位：钉底块退役后，「正在准备…」兜底文案改由消息流内联占位承接
    // （WorkBuddy 同款，顶格贴用户气泡）。P0 反对的是「空白气泡 + 闪烁光标」，
    // 不是「有反馈的占位」——所以断言从「无气泡」演进为「有气泡且必须带占位文案、无裸光标」。
    const assistantTurns = w.findAll('.agent-turn--assistant')
    expect(assistantTurns).toHaveLength(1)
    const bubble = assistantTurns[0].find('.agent-bubble')
    expect(bubble.exists()).toBe(true)
    expect(bubble.text()).toContain('正在准备…')
    // 不得出现「只有光标没有正文」的旧白块形态：占位文案之外不得有闪烁光标块
    expect(bubble.find('.animate-pulse').exists()).toBe(false)
    expect(w.findComponent(AgentSvgCard).exists()).toBe(false)
  })
})

/**
 * TURN-IDENTITY PR3：发言被服务端结构化拒绝（409/LaneBusy 语义化）的确定性反馈。
 * 锁两件事：① store.turnRefusal 被正确置位（reason 区分）；② 拒绝**不得**退化成新开一轮
 * （对齐 Codex NotSubmittedReason：被拒的提交不能变成一条新消息）。UI 文案与「知道了」清除
 * 走真实模板渲染断言。
 */
describe('AgentSideRail：turn_not_submitted 结构化拒绝反馈', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('not_idle：标记 turnRefusal 且渲染拒绝条，不新建气泡', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    ;(w.vm as unknown as RailVm).handleEvent({
      type: 'turn_not_submitted',
      data: { reason: 'not_idle' },
    })
    await flushPromises()

    expect(agent.turnRefusal).toBe('not_idle')
    expect(w.find('[data-testid="turn-refusal-callout"]').exists()).toBe(true)
    expect(w.text()).toContain('已并入进行中的任务')
    // 拒绝不得退化成新开一轮（否则会制造第二次「沉默」）
    expect(agent.messages.filter((m) => m.role === 'assistant').length).toBe(0)
  })

  it('not_steerable：文案区分，且「知道了」可清除瞬时态', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    ;(w.vm as unknown as RailVm).handleEvent({
      type: 'turn_not_submitted',
      data: { reason: 'not_steerable' },
    })
    await flushPromises()
    expect(agent.turnRefusal).toBe('not_steerable')
    expect(w.text()).toContain('当前任务无法插话')

    await w.find('[data-testid="turn-refusal-dismiss"]').trigger('click')
    expect(agent.turnRefusal).toBeNull()
    expect(w.find('[data-testid="turn-refusal-callout"]').exists()).toBe(false)
  })

  it('prompt_failed（pi-runtime 不可达）：标记拒绝并给专属文案，不再无限转圈', async () => {
    const w = await mountRail()
    const agent = useAgentStore()
    ;(w.vm as unknown as RailVm).handleEvent({
      type: 'turn_not_submitted',
      data: { reason: 'prompt_failed' },
    })
    await flushPromises()
    expect(agent.turnRefusal).toBe('prompt_failed')
    expect(w.text()).toContain('消息未能送达')
    expect(w.text()).toContain('服务暂时不可用')
    // 关键：turn_not_submitted 属 isTurnTerminal，收到即收口 streaming（占位消失）
  })
})
