/**
 * 缺陷2 Part B 接线契约（spec d2-media-params-and-incomplete-media §2.2）。
 *
 * 纯函数判据在 incomplete-node.test.ts（AC-6 判定语义）；本文件把「接线在
 * `runFailed` 真失败闸内、走既有 buildIncompleteNodeActions 通道、有稳定日志 tag」
 * 钉在源码形态上——防「函数在、没人调」的静默失效（vacuously 通过的反面教材）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = readFileSync(join(__dirname, 'agent.service.ts'), 'utf8')

describe('unsubmitted media 标记接线契约', () => {
	it('collectUnsubmittedMediaNodeIds 在 runFailed 分支内被调用（成功轮不标）', () => {
		const m = SRC.match(/if \(runFailed\) \{[\s\S]{0,400}?collectUnsubmittedMediaNodeIds\(\{ canvasActions, events: executionEvents \}\)/)
		expect(m, 'Part B 标记必须在 runFailed 闸内接线（成功轮不标是既有纪律）').toBeTruthy()
	})

	it('标记走既有 buildIncompleteNodeActions 通道（update_node 深合并，零新落库路径）', () => {
		const m = SRC.match(/unsubmittedMediaIds[\s\S]{0,400}?buildIncompleteNodeActions\(/)
		expect(m, '必须复用既有 update_node 标记通道').toBeTruthy()
	})

	it('专用 reason（与「生成被打断」区分）+ 稳定日志 tag 供 grep', () => {
		expect(SRC).toMatch(/unsubmitted_media_nodes_marked/)
		expect(SRC).toMatch(/节点已创建但回合中断，尚未提交生成/)
	})
})
