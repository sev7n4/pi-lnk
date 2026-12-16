/**
 * 写后读回比对器单测（spec 2026-12-16 §4 闸门三 / §6 判据 3）。
 *
 * ⚠️ 判据纪律（源自 2026-12-13 教训）：本测试若只断言「意图侧非空」⇒ **假绿**。
 * 必须逐个断言**读回侧**的值，且必须包含「意图有正文、读回为空」这个**缺陷形态** ⇒ 必红。
 */
import { describe, expect, it } from 'vitest'
import {
	compareWriteIntent,
	shortContentHash,
	writeVerificationErrorMessage,
} from './writeReadBack.js'

describe('writeReadBack: 比对必须两侧都取到值', () => {
	it('意图与读回一致 ⇒ match=true，且两侧摘要都存在', () => {
		const body = '第一格：3:13 的照片'
		const ev = compareWriteIntent(
			{ nodeId: 'text-1', content: body },
			{ nodeId: 'text-1', content: body },
		)
		expect(ev.match).toBe(true)
		expect(ev.intended).toBeTruthy()
		expect(ev.readBack).toBeTruthy()
		expect(ev.intended!.contentLen).toBe(body.length)
		expect(ev.readBack!.contentLen).toBe(body.length)
		expect(ev.intended!.contentHash).toBe(ev.readBack!.contentHash)
	})

	it('⚠️ 缺陷形态：意图有 2172 字正文、读回为空 ⇒ match=false（这是原事故形态）', () => {
		const ev = compareWriteIntent(
			{ nodeId: 'text-1', content: '大'.repeat(2172) },
			{ nodeId: 'text-1', content: '' },
		)
		// ⭐ 判据：读回为空必须判不通过 —— 否则就是原事故的假绿
expect(ev.match).toBe(false)
		expect(ev.intended).toBeTruthy()
		expect(ev.readBack!.contentLen).toBe(0)
		expect(ev.reason ?? '').toContain('不一致')
	})

	it('读回侧 content 字段缺失 ⇒ match=false（不是「读回为空就算通过」）', () => {
		const ev = compareWriteIntent(
			{ nodeId: 'text-1', content: '正文' },
			{ nodeId: 'text-1' },
		)
		expect(ev.match).toBe(false)
		expect(ev.reason ?? '').toContain('缺失')
	})

	it('读回侧节点不存在（null）⇒ match=false', () => {
		const ev = compareWriteIntent({ nodeId: 'text-1', content: '正文' }, null)
		expect(ev.match).toBe(false)
		expect(ev.reason ?? '').toContain('读回失败')
	})

	it('长度相同但内容不同 ⇒ match=false（哈希参与比对，不能只比长度）', () => {
		const ev = compareWriteIntent(
			{ nodeId: 'text-1', content: 'aaaa' },
			{ nodeId: 'text-1', content: 'bbbb' },
		)
		expect(ev.match).toBe(false)
	})

	it('本次写入不含正文 ⇒ match=true 但**不得声称验证过正文**', () => {
		const ev = compareWriteIntent({ nodeId: 'text-1' }, { nodeId: 'text-1', content: 'x' })
		expect(ev.match).toBe(true)
		// 不含正文时意图侧摘要必须为 null（不得声称验证过正文）
expect(ev.intended).toBe(null)
		expect(ev.reason ?? '').toContain('不含正文')
	})
})

describe('writeReadBack: 摘要稳定性', () => {
	it('同一内容 ⇒ 同一哈希；不同内容 ⇒ 不同哈希', () => {
		expect(shortContentHash('abc')).toBe(shortContentHash('abc'))
		expect(shortContentHash('abc')).not.toBe(shortContentHash('abd'))
	})

	it('空串有稳定摘要（长度 0）', () => {
		expect(shortContentHash('').length).toBe(12)
		expect(shortContentHash('')).toBe(shortContentHash(''))
	})
})

describe('writeReadBack: 报错文案必须可自愈', () => {
	it('不通过时的消息含原因 + 明确要求重试 + 禁止声称完成', () => {
		const ev = compareWriteIntent({ nodeId: 't', content: 'x' }, { nodeId: 't', content: '' })
		const msg = writeVerificationErrorMessage(ev)
		expect(msg).toContain('读回校验')
		expect(msg).toContain('重试')
		expect(msg).toContain('不要向用户声称已完成')
	})
})
