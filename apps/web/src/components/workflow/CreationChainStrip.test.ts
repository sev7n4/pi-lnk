/** @vitest-environment node */
/**
 * CreationChainStrip 契约守卫（Task 6 / P0 S1–S4 可见）。
 *
 * Preflight 裁决：本文件固定跑在 node 环境，采用源码/契约静态断言（不挂载组件、
 * 不加载 jsdom），规避 web jsdom ESM `ERR_REQUIRE_ESM`（`@exodus/bytes`）问题。
 *
 * 锁四件事：
 *   1. 墨流 Ink Flow 令牌纪律：只消费 design-tokens.css 的 L2/L3（及非色 L1 排版/间距），
 *      无裸 hex / rgba( / text-white / bg-[# / 旧 --neo-* / L1 色板；
 *   2. 七阶段结构与诚实性文案：S1「立项确认（可跳过）」、S4「剧本冻结硬门」、
 *      S7「降级交付：草稿 + 说明单」，绝不暗示已出片；
 *   3. API 客户端与 Task 4 controller 的真实响应形状对齐（controller 直返裸对象，
 *      无 `{ code, message, data }` 信封），且不在 web 侧 import `chainPlanDigest`；
 *   4. 页面接线：CanvasPage 不新增 isMobileLayout 分支 / 767px 补丁，StoriesPage 透出链路状态。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}))
vi.mock('../../services/api', () => ({
  api: { get: apiGet, post: apiPost },
}))

import { creationChainApi } from '../../services/creation-chain-api'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_SRC = join(HERE, '..', '..')
const read = (...parts: string[]) => readFileSync(join(HERE, ...parts), 'utf8')

/** 剥注释再断言：注释里解释「为什么不用 X」不能把自己判红（项目既有教训）。 */
const stripComments = (src: string) =>
  src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\w])\/\/.*$/gm, '$1')

const COMPONENT = stripComments(read('CreationChainStrip.vue'))
const API_CLIENT = stripComments(read('..', '..', 'services', 'creation-chain-api.ts'))
const TOKENS_CSS = readFileSync(join(WEB_SRC, 'styles', 'design-tokens.css'), 'utf8')
const CONTROLLER = readFileSync(
  join(WEB_SRC, '..', '..', 'server', 'src', 'agent', 'creation-chain.controller.ts'),
  'utf8',
)
const CANVAS_PAGE = stripComments(readFileSync(join(WEB_SRC, 'pages', 'CanvasPage.vue'), 'utf8'))
const STORIES_PAGE = stripComments(readFileSync(join(WEB_SRC, 'pages', 'StoriesPage.vue'), 'utf8'))

describe('CreationChainStrip · 墨流令牌纪律', () => {
  it('源码零裸 hex / rgba( / text-white / bg-[# / 旧 --neo-* / L1 色板', () => {
    expect(COMPONENT).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(COMPONENT).not.toContain('rgba(')
    expect(COMPONENT).not.toContain('text-white')
    expect(COMPONENT).not.toContain('bg-[#')
    expect(COMPONENT).not.toContain('bg-white/')
    expect(COMPONENT).not.toContain('border-white/')
    expect(COMPONENT).not.toContain('--neo-')
    // L1 色板（--lnk-ink-500 / --lnk-purple-500 等）禁止直接消费
    expect(COMPONENT).not.toMatch(/--lnk-(?:ink|purple|cyan|amber|green|red|blue)-\d+/)
  })

  it('所有 var(--lnk-*) 引用都在 design-tokens.css 中定义，且 L2 深浅同名成对', () => {
    const refs = [...COMPONENT.matchAll(/var\(\s*(--lnk-[a-z0-9-]+)/g)].map((m) => m[1]!)
    expect(refs.length, '必须扫到令牌引用（防正则空转假绿）').toBeGreaterThan(6)

    // 注意：design-tokens.css 把 --lnk-text-xs 与 --lnk-lh-xs 写在同一行，必须以行首或分号切分
    const TOKEN_DECL = /(?:^|;)\s*(--lnk-[a-z0-9-]+)\s*:/gm
    const defined = new Set<string>()
    for (const m of TOKENS_CSS.matchAll(TOKEN_DECL)) defined.add(m[1]!)
    const dangling = refs.filter((r) => !defined.has(r))
    expect(dangling, `组件引用了未定义令牌：${dangling.join(', ')}`).toEqual([])

    // 引用的语义色（surface / text / border / accent / status / hover 等）必须在深浅块成对
    const darkBlock = TOKENS_CSS.slice(
      TOKENS_CSS.indexOf(":root,\n:root[data-theme='dark']"),
      TOKENS_CSS.indexOf(":root[data-theme='light']"),
    )
    const lightBlock = TOKENS_CSS.slice(TOKENS_CSS.indexOf(":root[data-theme='light']"))
    const darkKeys = new Set([...darkBlock.matchAll(TOKEN_DECL)].map((m) => m[1]!))
    const lightKeys = new Set([...lightBlock.matchAll(TOKEN_DECL)].map((m) => m[1]!))
    // 仅语义色；--lnk-text-xs / --lnk-lh-xs 等排版/间距属基础层非色令牌
    const semanticRefs = refs.filter((r) =>
      /^--lnk-(?:surface|border|accent|success|warning|error|info|hover|selected|shadow|dim)/.test(r)
      || /^--lnk-text-(?:primary|secondary|muted|disabled|on-accent)/.test(r),
    )
    expect(semanticRefs.length, '必须扫到 L2 语义色引用').toBeGreaterThan(3)
    for (const r of semanticRefs) {
      expect(darkKeys.has(r) && lightKeys.has(r), `${r} 必须在深浅两主题同名成对`).toBe(true)
    }
  })

  it('不含 isMobileLayout 分支或 767px 媒体查询补丁（移动端归 MobileCanvasShell）', () => {
    expect(COMPONENT).not.toContain('isMobileLayout')
    expect(COMPONENT).not.toContain('767px')
  })
})

describe('CreationChainStrip · 七阶段骨架与诚实性', () => {
  it('模板按 v-for 渲染 7 个阶段步骤，STAGE_META 恰含 S1..S7', () => {
    expect(COMPONENT).toMatch(/v-for="stage in stageRows"/)
    expect(COMPONENT).toContain('data-testid="creation-chain-step"')
    const metaBlock = COMPONENT.slice(COMPONENT.indexOf('const STAGE_META'), COMPONENT.indexOf('const STATUS_LABEL'))
    const stageIds = [...metaBlock.matchAll(/stageId:\s*'(S[1-7])'/g)].map((m) => m[1]!)
    expect(stageIds).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'])
  })

  it('S1 软门标「可跳过」、S4 标「剧本冻结硬门」、S7 标降级交付三要素（逐镜素材 + timeline 草稿 + 说明单）', () => {
    expect(COMPONENT).toContain('立项确认（可跳过）')
    expect(COMPONENT).toContain('剧本冻结硬门')
    expect(COMPONENT).toContain('降级交付：逐镜素材 + timeline 草稿 + 说明单')
    expect(COMPONENT).toContain("confirmation: 'soft'")
    expect(COMPONENT).toContain("confirmation: 'hard_freeze'")
    expect(COMPONENT).toContain("confirmation: 'hard_execute'")
    // 诚实性：不得暗示已出片（允许「未出片」）
    expect(COMPONENT).not.toContain('已出片')
  })

  it('P2：全阶段真实状态（无 P0 占位），S5/S6 回溯入口开放，S7 诚实性提示消费服务端渲染能力位', () => {
    expect(COMPONENT).not.toContain('后续阶段')
    expect(COMPONENT).not.toContain('p0Visible')
    expect(COMPONENT).toContain("canPreviewImpact: meta.stageId !== 'S7'")
    expect(COMPONENT).toContain('useCapabilities')
    expect(COMPONENT).toContain('videoTimelineRenderEnabled')
    expect(COMPONENT).toContain('未出片')
    expect(COMPONENT).toContain('creation-chain-s7-hint')
    // 多产物阶段逐节点定位
    expect(COMPONENT).toContain('stage.artifactNodeIds')
  })

  it('具备当前阶段高亮、产物 nodeId 定位入口与回溯预览/显式确认分离', () => {
    expect(COMPONENT).toContain('isCurrent')
    expect(COMPONENT).toContain('artifactNodeId')
    expect(COMPONENT).toMatch(/defineEmits<\{ 'locate-node': \[nodeId: string\]; 'edit-storyboard': \[nodeId: string\] \}>\(\)/)
    expect(COMPONENT).toContain("emit('locate-node', nodeId)")
    // S5「编辑分镜脚本」入口（spec §9.1 + 2027-01-01 规格 §2 A）：S5 行常驻渲染（不再依赖 artifactNodeId——
    // 表单是 data.storyboard 的唯一写者，入口依赖已发现产物就是死锁）；无锚点 emit ''（新建模式），有锚点 emit 节点 id
    expect(COMPONENT).toContain("v-if=\"stage.stageId === 'S5'\"")
    expect(COMPONENT).toContain("emit('edit-storyboard', stage.artifactNodeId ?? '')")
    expect(COMPONENT).toContain(':data-edit-storyboard-node-id="stage.artifactNodeId ?? \'\'"')
    expect(COMPONENT).toContain('编辑分镜脚本')
    expect(COMPONENT).toContain('creationChainApi.previewImpact')
    expect(COMPONENT).toContain('creationChainApi.confirmImpact')
    expect(COMPONENT).toContain('确认执行回溯')
    expect(COMPONENT).toContain('autoRerunStages')
    expect(COMPONENT).toContain('manualConfirmStages')
    expect(COMPONENT).toContain("defineProps<{ chainId: string; sessionId: string }>()")
  })

  it('F5：重入证据键取自 shared 闭集，且 confirmImpact 里的 needs_repair 分支确实带证据（源码级）', () => {
    expect(COMPONENT).toContain('CHAIN_REENTRY_PRECONDITIONS')
    // ⚠️ 不断言「文件里出现过某个字符串」（恒真）；只断言该表达式落在 confirmImpact 函数体内，
    //    且该函数体同时出现 needs_repair 与 awaiting_user 两个取证据的状态。
    // ⚠️ W-N5：**先断言两个切片标记都找得到**——`indexOf` 找不到时返回 -1，
    //    `slice(start, -1)` 仍会切出一大段 ⇒ 「length > 50」护栏会失效（防空转名不副实）。
    const start = COMPONENT.indexOf('async function confirmImpact')
    const end = COMPONENT.indexOf('async function confirmHardGate')
    expect(start, '必须找得到 confirmImpact 函数起点').toBeGreaterThanOrEqual(0)
    expect(end, '必须找得到 confirmHardGate 函数（切片终点标记）').toBeGreaterThanOrEqual(0)
    expect(end, '切片终点必须落在起点之后').toBeGreaterThan(start)
    const fn = COMPONENT.slice(start, end)
    expect(fn.length, '必须扫到 confirmImpact 函数体（防正则空转假绿）').toBeGreaterThan(50)
    expect(fn).toContain('needs_repair')
    expect(fn).toContain('awaiting_user')
    expect(fn).toContain('CHAIN_REENTRY_PRECONDITIONS')
  })
})

describe('CreationChainStrip · 逐集流水线 reason 标签（2027-01-01）', () => {
  it('三条集号非法 reason + 等待定稿 detail 都有中文标签，不把服务端枚举直出给用户', () => {
    for (const reason of [
      'episode_sequence_gap',
      'episode_duplicate',
      'episode_exceeds_expected',
      'script_finalize_pending',
    ]) {
      const re = new RegExp(`\\b${reason}:\\s*'[^']+'`)
      expect(COMPONENT, `缺少 ${reason} 的中文标签`).toMatch(re)
    }
  })
})

describe('creationChainApi · 对齐 Task 4 controller 真实响应形状', () => {
  it('不在 web 侧 import @lnkpi/shared 的 chainPlanDigest', () => {
    expect(API_CLIENT).not.toContain('chainPlanDigest')
    expect(API_CLIENT).not.toContain('@lnkpi/shared')
    expect(COMPONENT).not.toContain('chainPlanDigest')
  })

  it('GET / POST 泛型为 controller 直返的裸对象（非 { data } 信封）', () => {
    expect(API_CLIENT).toMatch(/api\.get<CreationChainView \| null>\(\s*`\/creation-chains\/\$\{sessionId\}/)
    expect(API_CLIENT).toMatch(/api\.post<CreationChainImpactView>\(`\/creation-chains\/\$\{chainId\}\/impact\/preview`/)
    expect(API_CLIENT).toMatch(/api\.post<CreationChainImpactView>\(`\/creation-chains\/\$\{chainId\}\/impact\/confirm`/)
    expect(API_CLIENT).not.toContain('api.get<{ data:')
    expect(API_CLIENT).not.toContain('api.post<{ data:')
    // 与 controller 返回字段对齐（Task 4 实装）
    expect(CONTROLLER).toContain('stages: facts.stages,')
    expect(CONTROLLER).toContain('Promise<ChainImpact>')
    expect(API_CLIENT).toContain('affectedNodeIds: string[]')
    expect(API_CLIENT).toContain('requireReconfirm: boolean')
  })

  it('调用路径与 fromStage 请求体正确，preview/confirm 仅允许 S1..S6', () => {
    apiGet.mockReset()
    // ⚠️ M4：mock 必须像真 axios 一样返回 **promise**（`vi.fn()` 的空实现返回 undefined
    //    ⇒ `await api.get(...)` 拿不到响应体）。真 axios 永远返回 promise ⇒ mock 应对齐真实契约。
    apiGet.mockResolvedValue({ data: null })
    apiPost.mockReset()
    void creationChainApi.get('sess-1')
    expect(apiGet).toHaveBeenCalledWith('/creation-chains/sess-1')
    void creationChainApi.previewImpact('chain-1', 'S2')
    expect(apiPost).toHaveBeenCalledWith('/creation-chains/chain-1/impact/preview', { fromStage: 'S2' })
    void creationChainApi.confirmImpact('chain-1', 'S2')
    expect(apiPost).toHaveBeenCalledWith('/creation-chains/chain-1/impact/confirm', { fromStage: 'S2' })
    expect(API_CLIENT).toContain("Exclude<CreationChainStageId, 'S7'>")
  })

  it('默认只读 GET 零参数；显式 { create: true } 仍兼容；画布组件零建链入口（2026-12-29 裁决）', () => {
    apiGet.mockReset()
    apiGet.mockResolvedValue({ data: null })
    void creationChainApi.get('sess-1')
    void creationChainApi.get('sess-2', { create: true })
    expect(apiGet).toHaveBeenNthCalledWith(1, '/creation-chains/sess-1')
    expect(apiGet).toHaveBeenNthCalledWith(2, '/creation-chains/sess-2?create=true')
    expect(CONTROLLER).toContain('createRequested = create === \'true\'')
    expect(CONTROLLER).toContain('if (!chain && createRequested)')
    expect(CONTROLLER).toContain('if (!chain) return null')
    // 画布组件不得含任何起步 UI 与建链调用（建链由服务端参数卡回答自动触发）
    expect(COMPONENT).not.toContain('启动剧情七步链路')
    expect(COMPONENT).not.toContain('create: true')
    expect(COMPONENT).not.toContain('format: selectedFormat.value')
    expect(COMPONENT).not.toContain('creation-chain-start')
    expect(COMPONENT).not.toContain('creation-chain-format')
    expect(API_CLIENT).toContain('CreationChainFormat')
  })

  it('P3-M1：建链 format 是闭集参数，非法值服务端 400（reason=invalid_chain_format）', () => {
    apiGet.mockReset()
    apiGet.mockResolvedValue({ data: null })
    void creationChainApi.get('sess-2', { create: true, format: 'drama_long' })
    expect(apiGet).toHaveBeenCalledWith('/creation-chains/sess-2?create=true&format=drama_long')
    expect(CONTROLLER).toContain('invalid_chain_format')
    expect(CONTROLLER).toContain('session_not_story_project')
  })
})

describe('2026-12-29 裁决 · 撤起步 UI（画布零链路入口，服务端参数卡 format 自动建链）', () => {
  // ⚠️ 源码形状守卫（防回归漂移）：本组只验**源码形状**；
  //    **行为判据由 `CreationChainStrip.entry-gate.test.ts` 与 `interaction.test.ts` 承担**
  //    （真挂载、真断言 DOM：无链不渲染 strip / 只读 GET / 零 create=true / 零 /stories 查询）。
  it('组件源码零启动按钮、零篇幅选择器、零剧情项目过滤查询与 canStart 门控', () => {
    expect(COMPONENT).not.toContain('canStart')
    expect(COMPONENT).not.toContain('hasStoryProject')
    expect(COMPONENT).not.toContain('storiesApi')
    expect(COMPONENT).not.toContain('creation-chain-start')
    expect(COMPONENT).not.toContain('creation-chain-format')
    expect(COMPONENT).not.toContain('<option value="drama_short">')
    expect(COMPONENT).not.toContain('<option value="drama_long">')
  })

  it('⭐ F6：strip 根元素与阶段列表都有形状守卫（无链不渲染整条 strip / 不渲染 7 阶段）', () => {
    // 根 section 挂 v-if="stripVisible"（stripVisible 的**行为**由 entry-gate 承担）
    const rootIdx = COMPONENT.indexOf('data-testid="creation-chain-strip"')
    expect(rootIdx, '必须找得到 strip 根元素').toBeGreaterThan(0)
    expect(COMPONENT.slice(Math.max(0, rootIdx - 400), rootIdx)).toContain('v-if="stripVisible"')
    // stripVisible 仅由「有链」与「加载失败」决定，绝不含剧情项目判定
    expect(COMPONENT).toContain('const stripVisible = computed(() => hasChain.value || loadError.value !== null)')
    // 阶段列表只在有链时渲染（无链 ⇒ 不编造 7 个「待开始」阶段）
    const stepsIdx = COMPONENT.indexOf('creation-chain-strip__steps')
    expect(stepsIdx, '必须找得到阶段列表').toBeGreaterThan(0)
    expect(COMPONENT.slice(Math.max(0, stepsIdx - 200), stepsIdx)).toContain('v-if="hasChain"')
  })
})

describe('页面接线', () => {
  it('CanvasPage 接入 CreationChainStrip，且不新增 isMobileLayout 分支', () => {
    expect(CANVAS_PAGE).toContain("import CreationChainStrip from '@/components/workflow/CreationChainStrip.vue'")
    expect(CANVAS_PAGE).toMatch(/<CreationChainStrip[\s\S]*?:session-id="sessionId"[\s\S]*?@locate-node="focusNodeById"/)
    // 组件标签自身不带 isMobileLayout 条件
    const tag = CANVAS_PAGE.slice(CANVAS_PAGE.indexOf('<CreationChainStrip'), CANVAS_PAGE.indexOf('<CreationChainStrip') + 240)
    expect(tag).not.toContain('isMobileLayout')
  })

  it('StoriesPage 项目入口透出链路状态，且只读查询绝不静默建链', () => {
    expect(STORIES_PAGE).toMatch(/creationChainApi[\s\S]*?from '@\/services\/creation-chain-api'/)
    expect(STORIES_PAGE).toContain('data-testid="story-chain-status"')
    // Fix round 1：所有 creationChainApi.get 调用必须带 { create: false }
    const getCalls = [...STORIES_PAGE.matchAll(/creationChainApi\.get\([^)]*\)/g)].map((m) => m[0])
    expect(getCalls.length, '必须扫到 StoriesPage 的链路查询调用').toBeGreaterThan(0)
    for (const call of getCalls) {
      expect(call, '打开故事页不得触发默认建链 GET').toContain('{ create: false }')
    }
    expect(STORIES_PAGE).toContain('if (!view) return')
    expect(STORIES_PAGE).not.toContain('rgba(')
    expect(STORIES_PAGE).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('Minor：后续阶段态不用裸 opacity 数值，改走 L2 语义令牌', () => {
    expect(COMPONENT).not.toMatch(/opacity:\s*\d/)
    expect(COMPONENT).toContain('var(--lnk-text-muted)')
    expect(COMPONENT).toContain('var(--lnk-surface-sunken)')
  })
})

describe('CreationChainStrip · 集内回溯（P2-a，spec 2027-01-01-per-episode-impact-rerun-design.md D8 / AC-9）', () => {
  it('api 客户端：previewImpact/confirmImpact 携带可选 episode，ImpactView 类型含 episodeScoped', () => {
    expect(API_CLIENT).toMatch(/previewImpact: \(chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>, episode\?: number\)/)
    expect(API_CLIENT).toMatch(/confirmImpact: \(chainId: string, fromStage: Exclude<CreationChainStageId, 'S7'>, evidence\?: string, episode\?: number\)/)
    expect(API_CLIENT).toContain('episodeScoped?:')
  })

  it('api 运行时契约：episode 透传请求体；无 episode 时不出现该键（整段语义零变化）', () => {
    apiPost.mockClear()
    creationChainApi.previewImpact('chain-1', 'S3', 2)
    expect(apiPost).toHaveBeenLastCalledWith('/creation-chains/chain-1/impact/preview', { fromStage: 'S3', episode: 2 })
    creationChainApi.confirmImpact('chain-1', 'S4', undefined, 3)
    expect(apiPost).toHaveBeenLastCalledWith('/creation-chains/chain-1/impact/confirm', { fromStage: 'S4', episode: 3 })
    creationChainApi.previewImpact('chain-1', 'S2')
    expect(apiPost).toHaveBeenLastCalledWith('/creation-chains/chain-1/impact/preview', { fromStage: 'S2' })
    creationChainApi.confirmImpact('chain-1', 'S2', 'impact_reconfirmed')
    expect(apiPost).toHaveBeenLastCalledWith('/creation-chains/chain-1/impact/confirm', { fromStage: 'S2', evidence: 'impact_reconfirmed' })
  })

  it('S3/S4/S5（P2-b）行有「按集回溯」入口；集内面板含集号输入 + 下游整段披露；确认文案区分集内/整段', () => {
    expect(COMPONENT).toContain('按集回溯')
    expect(COMPONENT).toContain("stageId === 'S3' || stageId === 'S4' || stageId === 'S5'")
    expect(COMPONENT).toContain('data-impact-episode-from')
    expect(COMPONENT).toContain('data-testid="creation-chain-impact-episode-input"')
    expect(COMPONENT).toContain('data-testid="creation-chain-impact-episode-preview"')
    expect(COMPONENT).toContain('data-testid="creation-chain-impact-episode-scoped"')
    expect(COMPONENT).toContain('未按集重算')
    expect(COMPONENT).toContain('确认仅重写第')
    // 整段入口与文案原样保留（默认路径零变化）
    expect(COMPONENT).toContain('data-impact-from')
    expect(COMPONENT).toContain('确认执行回溯')
  })

  it('服务端契约对齐：controller 有 parseEpisode + episode_invalid；shared episode 作用域在 server 侧转换 ChainEpisodeError', () => {
    expect(CONTROLLER).toContain('parseEpisode')
    expect(CONTROLLER).toContain('episode_invalid')
    const service = stripComments(readFileSync(join(WEB_SRC, '..', '..', 'server', 'src', 'agent', 'creation-chain.service.ts'), 'utf8'))
    for (const reason of ['episode_not_scopable', 'episode_out_of_range', 'episode_stage_not_done', 'episode_node_not_found']) {
      expect(service).toContain(reason)
    }
  })
})
