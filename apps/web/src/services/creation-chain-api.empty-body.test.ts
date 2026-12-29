// @vitest-environment node
/**
 * M4 生产取证（2026-12-29）· `creationChainApi.get` 的**空 body 归一**契约判据。
 *
 * ## 缺陷（生产实时取证）
 *   服务端 `GET /api/creation-chains/:sessionId` 无链时 `return null`
 *   ⇒ NestJS 发 **HTTP 200 + Content-Length: 0**（**不是** JSON `null`）
 *   ⇒ axios `transformResponse` 的 `data &&` 短路 ⇒ **原样返回空串 `''`**
 *   ⇒ web 上游 `chainView.value = ''` ⇒ `hasChain = (chainView.value !== null)` 判成「**有链**」
 *   ⇒ 画布发现分支 `chainView.value?.stages.find(...)` 抛 TypeError ⇒ **渲染中断**
 *   ⇒ 「启动剧情七步链路」入口在**生产真实 UI 上 100% 不可见** ⇒ 用户永远无法通过 UI 建链。
 *
 * ## 本文件的判据位置
 *   打在**缺陷真实发生的边界**（HTTP body → 客户端模型），而不是打在下游组件里
 *   —— 上游若把 `''` 归一成 `null`，下游任何组件都不会再见到畸形值。
 *
 * ## ⛔ 不得过度归一
 *   「有链」时服务端返回**裸对象**（controller 直返 view，不套 `{code,message,data}` 信封）
 *   ⇒ 归一只针对 `''` / `undefined`；对象必须**原样透传**。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('./api', () => ({ api: { get: apiGet, post: vi.fn() } }))

import { creationChainApi, normalizeChainViewBody } from './creation-chain-api'

beforeEach(() => {
	apiGet.mockReset()
})

describe('M4 · 纯函数 normalizeChainViewBody', () => {
	it('空串 / undefined / null ⇒ null', () => {
		expect(normalizeChainViewBody('')).toBeNull()
		expect(normalizeChainViewBody(undefined)).toBeNull()
		expect(normalizeChainViewBody(null)).toBeNull()
	})

	it('对象 ⇒ 原样透传（零改写、零拷贝语义丢失）', () => {
		const view = { id: 'chain-1', stages: [] }
		expect(normalizeChainViewBody(view)).toBe(view)
	})
})

describe('M4 · 空 body 归一（生产「无链 = 200 + 空 body」）', () => {
	it('空 body（NestJS return null 的真实传输）⇒ 归一为 null', async () => {
		apiGet.mockResolvedValue({ data: '' })
		const res = await creationChainApi.get('session-1')
		expect(res.data, '空 body 必须归一为 null（= 无链语义）').toBeNull()
	})

	it('undefined body ⇒ 同样归一为 null', async () => {
		apiGet.mockResolvedValue({ data: undefined })
		const res = await creationChainApi.get('session-1')
		expect(res.data).toBeNull()
	})

	it('有链（裸对象）⇒ 原样透传，零改写', async () => {
		const view = { id: 'chain-1', sessionId: 'session-1', state: 'running', currentStage: 'S2', stages: [] }
		apiGet.mockResolvedValue({ data: view })
		const res = await creationChainApi.get('session-1')
		expect(res.data, '有链时不得被归一改写').toBe(view)
	})

	it('归一只发生在响应层 ⇒ 请求 URL 与参数零改动', async () => {
		apiGet.mockResolvedValue({ data: '' })
		await creationChainApi.get('session-1', { create: true, format: 'drama_short' })
		expect(apiGet).toHaveBeenCalledWith('/creation-chains/session-1?create=true&format=drama_short')
	})
})
