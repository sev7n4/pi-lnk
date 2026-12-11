import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PAGE = readFileSync(join(here, 'CanvasPage.vue'), 'utf8')

/**
 * 缺陷单 2026-12-12 · D2：**接线层**断言（补 `CanvasPage.decisionSurface.test.ts` 的假绿缺口）。
 *
 * ⭐ 为什么既有测试是假绿：
 * `CanvasPage.decisionSurface.test.ts` 只断言「页面里必须含 `handleAgentGenerateNode`」
 * ⇒ 从不断言它对**失败节点**有行为 ⇒ 死按钮照样绿。
 *
 * ⭐ 本文件的边界（诚实声明）：
 * 页面是 6900 行的 `.vue`，无法对其内联逻辑做真正的行为级挂载测试。
 * ⇒ 行为语义由 `src/utils/agentRetryIntent.test.ts`（纯函数，行为级）承担；
 *   本文件只锁**接线**：判定函数确实被引入、确实在 handler 里被消费、
 *   且消费后走的是**既有** `retryNodeGeneration`（⛔ 不得新建重试通路）。
 *
 * ⚠️ 这些断言是**结构断言**，不是行为断言——它们的作用是防止「纯函数写了但没接」
 * 或「接了但接到新通路上」这两类漂移。
 */

describe('D2 · 失败态「重试生成」接线', () => {
	it('页面引入了失败态重试判据', () => {
		expect(PAGE).toContain("from '@/utils/agentRetryIntent'")
		expect(PAGE).toContain('resolveRetryIntent')
	})

	it('handleAgentGenerateNode 内消费判据（失败态分支存在，不是无分支静默返回）', () => {
		const start = PAGE.indexOf('async function handleAgentGenerateNode')
		expect(start, '必须能定位 handleAgentGenerateNode').toBeGreaterThan(-1)
		const body = PAGE.slice(start, start + 2200)
		expect(body, 'handler 内必须消费 resolveRetryIntent').toContain('resolveRetryIntent')
		expect(body, "handler 内必须判定 === 'retry'").toContain("=== 'retry'")
	})

	it('失败态走**既有** retryNodeGeneration（⛔ 不得新建重试通路）', () => {
		const start = PAGE.indexOf('async function handleAgentGenerateNode')
		const body = PAGE.slice(start, start + 2200)
		expect(body, '失败态必须调用既有 retryNodeGeneration').toContain('retryNodeGeneration(nodeId)')
	})

	it('既有 retryNodeGeneration 通路本身未被改写（复用而非新建）', () => {
		// 既有通路定义：仍调用 generateForNode（真正的生成入口），未被替换为新链路
		const start = PAGE.indexOf('function retryNodeGeneration')
		expect(start, '必须能定位 retryNodeGeneration').toBeGreaterThan(-1)
		const body = PAGE.slice(start, start + 1200)
		expect(body).toContain('generateForNode')
	})
})
