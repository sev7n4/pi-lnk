// @vitest-environment jsdom
/**
 * P3-M1「入口硬分流」web 侧判据测试（spec 2026-12-28 P3 D3/D4/D8、AC-8）+ 复审修复波（F3-2 / F5 / F6）。
 *
 * 锁四件事（真挂载、真断言 DOM）：
 *  1. **商业画布（无剧情项目、无链）⇒ 整条 strip 不渲染**（F6：不给「创作链路 + 7 步待开始」视觉噪音）；
 *  2. **剧情画布（有 Story 项目）⇒ 渲染启动入口 + 篇幅二选一**（短剧 / 长剧集），且**不渲染**阶段列表；
 *  3. 点击启动 ⇒ 请求带上**选中的** `format`（`?create=true&format=...`）；
 *  4. 判定未知（加载中）⇒ strip 不渲染（未知态不假装有链路）。
 *
 * 判据来源 = 「该 session 归属某个 Story 项目」（结构性归属，不是关键词猜测），
 * 且与**服务端建链门同源**（F3：`GET /api/stories?sessionId=` 服务端 `where = { userId, sessionId }`）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * ⚠️ 为什么组件用**非字面量**动态导入（`as string`）：
 *   web 包的 `tsc --noEmit` **没有 vue shim**（`declare module '*.vue'`）⇒ 任何**静态**导入
 *   .vue 的测试文件都会多出 1 条 TS2307（既有基线里 SignatureHero / SlideToCreate /
 *   CreationChainStrip.interaction 各 1 条）。新增文件会再添 1 条基线错误 ⇒ 违反
 *   「web tsc 与基线逐条 diff 为空」。把模块说明符收窄成非字面量类型后 tsc 不做模块解析
 *   （解析交给 vite，运行时行为与静态导入完全一致）。
 */
const { default: CreationChainStrip } = await import('./CreationChainStrip.vue' as string)

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('../../services/api', () => ({ api: { get: apiGet, post: apiPost } }))
vi.mock('@/composables/useCapabilities', () => ({
	useCapabilities: () => ({ videoTimelineRenderEnabled: { value: false } }),
}))

import { storiesApi } from '../../services/stories-api'

/**
 * 剧情项目列表（`GET /api/stories?sessionId=session-1` 的真实响应形状：{ code, message, data }）。
 * ⚠️ F3-2：web 走**过滤查询**（不再全量 `GET /api/stories`）⇒ mock 的 URL 必须匹配过滤后的形态。
 */
const STORY_LIST = {
	code: 0,
	message: 'ok',
	data: [
		{ id: 'story-1', title: '某剧', synopsis: '', sessionId: 'session-1', status: 'draft', episodeCount: 3, createdAt: '', updatedAt: '' },
		{ id: 'story-2', title: '另一剧', synopsis: '', sessionId: 'session-other', status: 'draft', episodeCount: 1, createdAt: '', updatedAt: '' },
	],
}

/** 商业画布：过滤查询结果为空（该 session 不归属任何剧情项目）。 */
const COMMERCIAL_STORY_LIST = {
	code: 0,
	message: 'ok',
	data: [],
}

/** ⭐ F3-2：web 侧的剧情项目判定 URL（过滤查询，不是全量列表）。 */
const STORY_FILTER_URL = '/stories?sessionId=session-1'

function mountStrip() {
	return mount(CreationChainStrip, { props: { chainId: '', sessionId: 'session-1' } })
}

/**
 * ⭐⭐ M4 生产取证（2026-12-29）**真实传输形状**：NestJS 对 controller 的 `return null`
 * 发 **HTTP 200 + Content-Length: 0**（**不是** JSON `null`）⇒ axios 的 `transformResponse`
 * 因 `data &&` 短路而**原样返回空串** ⇒ web 拿到的是 `''`，不是 `null`。
 *
 * ⚠️ **本判据原先 mock 的是理想契约 `{data:null}` ⇒ 假绿**：真实生产里 `''` 会让
 * `hasChain = (chainView.value !== null)` 判成「有链」⇒ `chainView.value?.stages.find(...)`
 * 抛 TypeError ⇒ **渲染中断** ⇒ 「启动剧情七步链路」入口在生产真实 UI 上**永不出现**
 * （实测：`GET /api/creation-chains/:sid` 无链 ⇒ 200 + size=0；页面 console 实录 TypeError）。
 * ⇒ mock 必须用**真实形状**，否则判据就验不到缺陷真实发生的代码路径。
 */
const REAL_EMPTY_BODY = '' as unknown as null

/** 无链（商业 / 剧情画布在未启动时都返回 null）。 */
function mockNoChain(storyList: unknown = STORY_LIST) {
	apiGet.mockImplementation((url: string) => {
		if (url === STORY_FILTER_URL) return Promise.resolve({ data: storyList })
		return Promise.resolve({ data: REAL_EMPTY_BODY })
	})
}

beforeEach(() => {
	apiGet.mockReset()
	apiPost.mockReset()
	apiPost.mockResolvedValue({ data: {} })
})

describe('P3-M1 C4 · 商业画布不渲染启动入口', () => {
	// ⚠️ 位置约束：本 describe 排在文件最前 —— M-D 变异（canStart 恒真）必须**首个**红在本用例上。
	it('无剧情项目（Story）⇒ 不渲染 creation-chain-start，且零 create 请求', async () => {
		mockNoChain(COMMERCIAL_STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists(), '商业画布不得给启动入口').toBe(false)
		expect(wrapper.find('[data-testid="creation-chain-format"]').exists(), '商业画布不得给篇幅选择器').toBe(false)
		// 零建链请求（只读查询 + 项目归属过滤查询）
		const urls = apiGet.mock.calls.map((c) => c[0] as string)
		expect(urls.some((u) => u.includes('create=true')), '绝不可发建链请求').toBe(false)
	})
})

describe('P3-M1 C5 · 剧情画布的启动入口与篇幅二选一', () => {
	it('有剧情项目 ⇒ 渲染启动按钮 + 篇幅二选一（短剧 / 长剧集，缺省短剧）', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists(), '剧情画布必须渲染 strip').toBe(true)
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists()).toBe(true)
		const select = wrapper.find('[data-testid="creation-chain-format"]')
		expect(select.exists()).toBe(true)
		const options = select.findAll('option')
		expect(options.map((o) => o.attributes('value'))).toEqual(['drama_short', 'drama_long'])
		expect(options.map((o) => o.text())).toEqual(['短剧', '长剧集'])
		expect((select.element as HTMLSelectElement).value).toBe('drama_short')
	})

	it('⭐ F6：剧情画布但尚未启动（无链）⇒ 不渲染 7 个「待开始」阶段（无链就没有阶段事实）', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists()).toBe(true)
		expect(wrapper.findAll('[data-testid="creation-chain-step"]'), '无链时不得编造 7 个待开始阶段').toHaveLength(0)
		expect(wrapper.find('[data-testid="creation-chain-state"]').exists(), '无链时不得显示链路状态').toBe(false)
	})

	it('点击启动 ⇒ 请求带上选中的 format（长剧集）', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		await wrapper.find('[data-testid="creation-chain-format"]').setValue('drama_long')
		apiGet.mockClear()
		await wrapper.find('[data-testid="creation-chain-start"]').trigger('click')
		await flushPromises()
		expect(apiGet).toHaveBeenCalledWith('/creation-chains/session-1?create=true&format=drama_long')
	})

	it('点击启动（缺省短剧）⇒ 请求带 format=drama_short', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		apiGet.mockClear()
		await wrapper.find('[data-testid="creation-chain-start"]').trigger('click')
		await flushPromises()
		expect(apiGet).toHaveBeenCalledWith('/creation-chains/session-1?create=true&format=drama_short')
	})
})

describe('⭐ M4 生产取证（2026-12-29）· 真实传输形状下的启动入口', () => {
	// ⛔ 这条判据是 M4「真实 UI 驱动」发现的**生产致命缺陷**的回归护栏：
	//   缺陷 = 服务端无链时返回 200 + 空 body ⇒ web 拿到 `''` ⇒ 误判「有链」⇒ TypeError ⇒
	//          「启动剧情七步链路」入口在生产真实 UI 上**100% 不可见**（用户永远无法建链）。
	//   ⇒ 判据必须用**真实形状**（空 body），否则就是假绿。
	it('服务端回 200 + 空 body（NestJS return null）⇒ 仍必须渲染启动入口与篇幅选择器', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists(), '剧情画布必须渲染 strip').toBe(true)
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists(),
			'空 body 必须被归一为「无链」⇒ 启动入口必须出现（真实生产缺陷的回归护栏）').toBe(true)
		expect(wrapper.find('[data-testid="creation-chain-format"]').exists()).toBe(true)
	})

	it('空 body ⇒ 不得被误判成「有链」（不得渲染 7 个阶段行 / 不得显示链路状态）', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.findAll('[data-testid="creation-chain-step"]'), '空 body 不得被误判成有链').toHaveLength(0)
		expect(wrapper.find('[data-testid="creation-chain-state"]').exists(), '空 body 不得显示链路状态').toBe(false)
	})
})

describe('P3-M1 复审 F3-2 · 判据同源：web 走**过滤查询**而非全量拉取', () => {
	it('判定剧情项目归属只发 `GET /stories?sessionId=`，不得全量拉 `GET /stories`', async () => {
		mockNoChain(STORY_LIST)
		mountStrip()
		await flushPromises()
		const urls = apiGet.mock.calls.map((c) => c[0] as string)
		expect(urls, '必须发按 sessionId 过滤的查询').toContain(STORY_FILTER_URL)
		expect(urls, '不得再全量拉取该用户全部 Story').not.toContain('/stories')
	})

	it('⭐ StoriesPage 零回归：storiesApi.list() 仍是无参数的 GET /stories（行为级）', () => {
		apiGet.mockClear()
		void storiesApi.list()
		expect(apiGet, 'StoriesPage 依赖的 list() 语义不得变').toHaveBeenCalledWith('/stories')
		apiGet.mockClear()
		void storiesApi.listBySession('session-1')
		expect(apiGet, '过滤查询必须带 sessionId').toHaveBeenCalledWith('/stories?sessionId=session-1')
	})
})

describe('P3-M1 复审 F6 · 商业画布不渲染整条 strip', () => {
	// ⚠️ 位置约束：本 describe 排在 C4/C5 之后 —— M-K 变异（strip 恒渲染）必须**首个**红在本用例上
	//    （C4/C5 用例在 M-K 下仍成立：canStart 门控没被改）。
	it('无剧情项目（Story）且无链 ⇒ 整条 strip 不渲染（零阶段行、零启动入口）', async () => {
		mockNoChain(COMMERCIAL_STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists(), '商业画布不得渲染整条 strip').toBe(false)
		expect(wrapper.findAll('[data-testid="creation-chain-step"]'), '商业画布不得出现 7 个「待开始」阶段').toHaveLength(0)
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists(), '商业画布不得给启动入口').toBe(false)
		expect(wrapper.find('[data-testid="creation-chain-format"]').exists(), '商业画布不得给篇幅选择器').toBe(false)
		// 零建链请求（只读链路查询 + 剧情项目过滤查询）
		const urls = apiGet.mock.calls.map((c) => c[0] as string)
		expect(urls.some((u) => u.includes('create=true')), '绝不可发建链请求').toBe(false)
	})

	it('判定未知（加载中）⇒ strip 不渲染（未知态不假装有链路）', async () => {
		// 链路查询永不返回 ⇒ 组件停在「判定未知」态。
		apiGet.mockImplementation(() => new Promise(() => {}))
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists(), '判定未知时不得渲染 strip').toBe(false)
		expect(wrapper.findAll('[data-testid="creation-chain-step"]')).toHaveLength(0)
	})
})
