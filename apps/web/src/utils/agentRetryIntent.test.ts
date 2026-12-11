import { describe, expect, it } from 'vitest'
import { resolveRetryIntent, shouldShowRetryButton } from './agentRetryIntent'

/**
 * 缺陷单 2026-12-12 · D2：对话「重试生成」死按钮。
 *
 * ⭐ 判据是**行为级**的（不是源码字符串存在性）：
 * 「失败节点点重试 ⇒ 判定为 retry ⇒ 页面据此走既有重试通路」。
 *
 * ⭐ 变异自检要点：
 * - 失败态判据去掉（永远 none）⇒ 「失败态 ⇒ retry」必须转红；
 * - 把 failed 改成 error 之外的值 ⇒ 必须转红（口径锁）。
 */

describe('D2 · 失败态节点的「重试生成」意图', () => {
	it('失败态（failed）⇒ 判定为 retry（按钮必须真的发起重试）', () => {
		expect(resolveRetryIntent({ status: 'failed' })).toBe('retry')
	})

	it('失败态（error）⇒ 判定为 retry', () => {
		expect(resolveRetryIntent({ status: 'error' })).toBe('retry')
	})

	it('失败态（fallback_pending）⇒ 判定为 retry（既有失败终态口径）', () => {
		expect(resolveRetryIntent({ status: 'fallback_pending' })).toBe('retry')
	})

	it('生成中（generating）⇒ 不重试（不得重复派发）', () => {
		expect(resolveRetryIntent({ status: 'generating' })).toBe('none')
	})

	it('待确认（pending_confirm）⇒ 不重试（那是确认动作，不是重试）', () => {
		expect(resolveRetryIntent({ status: 'pending_confirm' })).toBe('none')
	})

	it('已完成（completed）⇒ 不重试', () => {
		expect(resolveRetryIntent({ status: 'completed' })).toBe('none')
	})

	it('草稿（draft）⇒ 不重试', () => {
		expect(resolveRetryIntent({ status: 'draft' })).toBe('none')
	})

	it('缺节点 / 缺 status ⇒ 不重试（fail-closed，不猜）', () => {
		expect(resolveRetryIntent(null)).toBe('none')
		expect(resolveRetryIntent(undefined)).toBe('none')
		expect(resolveRetryIntent({})).toBe('none')
	})

	it('失败态即使没有 prompt 也判定为 retry（prompt 守卫由既有 retryNodeGeneration 承担）', () => {
		// ⚠️ 口径锁：判据**不**重复 prompt 判定 ⇒ 缺 prompt 的失败节点仍会走既有通路，
		// 由 retryNodeGeneration 就地提示「请先填写提示词」⇒ 用户至少得到反馈而非静默。
		expect(resolveRetryIntent({ status: 'failed', prompt: '' })).toBe('retry')
	})
})

describe('D2 · 「重试生成」按钮展示条件', () => {
	it('仅失败态展示（与渲染处口径一致）', () => {
		expect(shouldShowRetryButton('failed')).toBe(true)
		expect(shouldShowRetryButton('error')).toBe(false)
		expect(shouldShowRetryButton('completed')).toBe(false)
		expect(shouldShowRetryButton(undefined)).toBe(false)
	})

	it('⭐ 展示条件与点击后行为指向同一类节点（不出现「有按钮但点了没反应」）', () => {
		// 按钮在 failed 出现 ⇒ 点击后必须判定为 retry（有行为）
		expect(shouldShowRetryButton('failed')).toBe(true)
		expect(resolveRetryIntent({ status: 'failed' })).toBe('retry')
	})
})
