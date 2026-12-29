// @vitest-environment jsdom
/**
 * P3-M1「入口硬分流」web 侧判据测试（spec 2026-12-28 P3 D3/D4/D8、AC-8）+ 复审修复波（F3-2 / F5 / F6）。
 *
 * ⭐ 2026-12-29 用户裁决（0 号）：**撤掉一切起步链路 UI** —— 无链时整条 strip 不渲染，
 * 零 `creation-chain-start`、零 `creation-chain-format`、零 `create=true` 请求、零剧情项目过滤查询。
 * 链由服务端在 skill 参数卡 `format` 回答后自动建立；本组件只在**真有链**时渲染进度与精确原因。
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
beforeEach(() => {
	apiGet.mockReset()
	apiPost.mockReset()
	apiPost.mockResolvedValue({ data: {} })
})

describe('2026-12-29 裁决 · 画布零起步链路 UI（真挂载、真断言 DOM）', () => {
	it('无链（商业 / 剧情画布皆然）⇒ 整条 strip 不渲染，零启动入口、零篇幅选择器、零 create 请求', async () => {
		apiGet.mockResolvedValue({ data: REAL_EMPTY_BODY })
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists()).toBe(false)
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists()).toBe(false)
		expect(wrapper.find('[data-testid="creation-chain-format"]').exists()).toBe(false)
		expect(wrapper.findAll('[data-testid="creation-chain-step"]')).toHaveLength(0)
		const urls = apiGet.mock.calls.map((c) => c[0] as string)
		expect(urls).toEqual(['/creation-chains/session-1'])
		expect(urls.some((u) => u.includes('create=true'))).toBe(false)
		expect(urls.some((u) => u.includes('/stories'))).toBe(false)
	})

	it('⭐ M4 真实传输形状：服务端 200 + 空 body ⇒ 归一为「无链」，不崩、不误判有链、不渲染 strip', async () => {
		apiGet.mockResolvedValue({ data: REAL_EMPTY_BODY })
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists()).toBe(false)
		expect(wrapper.findAll('[data-testid="creation-chain-step"]')).toHaveLength(0)
		expect(wrapper.find('[data-testid="creation-chain-state"]').exists()).toBe(false)
	})

	it('真有链 ⇒ 渲染进度条与阶段 detail 精确原因（不再只显示「需修复」）', async () => {
		apiGet.mockResolvedValue({
			data: {
				id: 'chain-1', sessionId: 'session-1', format: 'drama_short',
				state: 'awaiting_user', currentStage: 'S2', planDigest: 'abc',
				stages: [{ stageId: 'S1', status: 'done', autoRerunCount: 0 },
					{ stageId: 'S2', status: 'pending', autoRerunCount: 0, detail: 'stage_artifact_stalled' }],
				facts: { planDigest: 'abc', state: 'awaiting_user', stages: [], pendingScriptFreezeApproved: false },
			},
		})
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists()).toBe(true)
		expect(wrapper.find('[data-testid="creation-chain-state"]').exists()).toBe(true)
		expect(wrapper.find('[data-testid="creation-chain-stage-reason"]').text())
			.toContain('等待产物超时已交回')
		expect(wrapper.find('[data-testid="creation-chain-start"]').exists()).toBe(false)
	})

	it('判定未知（加载中）⇒ strip 不渲染（未知态不假装有链路）', async () => {
		apiGet.mockImplementation(() => new Promise(() => {}))
		const wrapper = mountStrip()
		await flushPromises()
		expect(wrapper.find('[data-testid="creation-chain-strip"]').exists()).toBe(false)
	})

	it('⭐ StoriesPage 零回归：storiesApi.list() 仍是无参数的 GET /stories', () => {
		apiGet.mockClear()
		void storiesApi.list()
		expect(apiGet).toHaveBeenCalledWith('/stories')
		apiGet.mockClear()
		void storiesApi.listBySession('session-1')
		expect(apiGet).toHaveBeenCalledWith('/stories?sessionId=session-1')
	})
})
