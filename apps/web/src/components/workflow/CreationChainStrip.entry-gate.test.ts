// @vitest-environment jsdom
/**
 * P3-M1「入口硬分流」web 侧判据测试（spec 2026-12-28 P3 D3/D4/D8、AC-8）。
 *
 * 锁三件事（真挂载、真断言 DOM）：
 *  1. **商业画布（无剧情项目）⇒ 不渲染 `data-testid="creation-chain-start"`**（不给无效入口）；
 *  2. **剧情画布（有 Story 项目）⇒ 渲染启动入口 + 篇幅二选一**（短剧 / 长剧集）；
 *  3. 点击启动 ⇒ 请求带上**选中的** `format`（`?create=true&format=...`）。
 *
 * 判据来源 = 「该 session 归属某个 Story 项目」（结构性归属，不是关键词猜测）。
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

/** 剧情项目列表（`GET /api/stories` 的真实响应形状：{ code, message, data }）。 */
const STORY_LIST = {
	code: 0,
	message: 'ok',
	data: [
		{ id: 'story-1', title: '某剧', synopsis: '', sessionId: 'session-1', status: 'draft', episodeCount: 3, createdAt: '', updatedAt: '' },
		{ id: 'story-2', title: '另一剧', synopsis: '', sessionId: 'session-other', status: 'draft', episodeCount: 1, createdAt: '', updatedAt: '' },
	],
}

/** 商业画布：项目列表里**没有**当前 session。 */
const COMMERCIAL_STORY_LIST = {
	code: 0,
	message: 'ok',
	data: [STORY_LIST.data[1]!],
}

function mountStrip() {
	return mount(CreationChainStrip, { props: { chainId: '', sessionId: 'session-1' } })
}

/** 无链（商业 / 剧情画布在未启动时都返回 null）。 */
function mockNoChain(storyList: unknown = STORY_LIST) {
	apiGet.mockImplementation((url: string) => {
		if (url === '/stories') return Promise.resolve({ data: storyList })
		return Promise.resolve({ data: null })
	})
}

beforeEach(() => {
	apiGet.mockReset()
	apiPost.mockReset()
	apiPost.mockResolvedValue({ data: {} })
})

describe('P3-M1 C4 · 商业画布不渲染启动入口', () => {
	it('无剧情项目（Story）⇒ 不渲染 creation-chain-start，且零 create 请求', async () => {
		mockNoChain(COMMERCIAL_STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists(), '商业画布不得给启动入口').toBe(false)
		expect(wrapper.find('[data-testid="creation-chain-format"]').exists(), '商业画布不得给篇幅选择器').toBe(false)
		expect(wrapper.find('[data-testid="creation-chain-no-story"]').exists()).toBe(true)
		// 零建链请求（只读查询 + 项目列表查询）
		const urls = apiGet.mock.calls.map((c) => c[0] as string)
		expect(urls.some((u) => u.includes('create=true')), '绝不可发建链请求').toBe(false)
	})
})

describe('P3-M1 C5 · 剧情画布的启动入口与篇幅二选一', () => {
	it('有剧情项目 ⇒ 渲染启动按钮 + 篇幅二选一（短剧 / 长剧集，缺省短剧）', async () => {
		mockNoChain(STORY_LIST)
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists()).toBe(true)
		const select = wrapper.find('[data-testid="creation-chain-format"]')
		expect(select.exists()).toBe(true)
		const options = select.findAll('option')
		expect(options.map((o) => o.attributes('value'))).toEqual(['drama_short', 'drama_long'])
		expect(options.map((o) => o.text())).toEqual(['短剧', '长剧集'])
		expect((select.element as HTMLSelectElement).value).toBe('drama_short')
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
