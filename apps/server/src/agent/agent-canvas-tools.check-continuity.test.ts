/**
 * P2-c check-continuity internal 端点测试（spec 2027-01-01-p2c-writer-subrun-continuity §3.2）。
 * 直连实例化（fake prisma 只覆盖 loadSession 读面）；断言节点定位口径（shared 发现器模式）、
 * roster 累计、fail-closed 三态。AC-4 变异自检：删 service 内 checkContinuity 调用 ⇒ 全红。
 */
import { describe, expect, it } from 'vitest'
import { BadRequestException } from '@nestjs/common'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

const LEDGER01 = [
	'# 本集流水 · EP01 · 测试剧',
	'## 分场清单', '- 场1：出租屋夜',
	'## 与大纲出入', '- 无',
	'## 人物状态', '- 林晚（在场，重伤）',
	'## 已发生事件', '- 林晚被绑架',
	'## 待兑现承诺', '- [EP02] 林晚必须反击',
].join('\n')

function canvasWith(nodes: Array<{ id: string; title: string; content?: string }>) {
	return JSON.stringify({
		nodes: nodes.map((n) => ({ id: n.id, type: 'text', data: { title: n.title, content: n.content ?? '' } })),
		edges: [],
	})
}

function makeService(canvasData: string | null) {
	const prisma = {
		session: { findUnique: async () => (canvasData === null ? null : { id: 's1', userId: 'u1', canvasData }) },
	}
	return new AgentCanvasToolsService(
		prisma as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
	)
}

const BASE = [
	{ id: 'n1', title: 'EP01 剧本 · 测试剧', content: '林晚被绑匪拖进面包车。她咬破绑匪的手腕。' },
	{ id: 'n2', title: '本集流水 · EP01 · 测试剧', content: LEDGER01 },
	{ id: 'n3', title: 'EP02 剧本 · 测试剧', content: '林晚必须反击——她站在天台，一笔一笔讨回来。' },
]

describe('AgentCanvasToolsService.checkContinuity（P2-c §3.2 层①）', () => {
	it('EP02 vs EP01 账本：roster 累计自历集账本，返回结构化差异', async () => {
		const svc = makeService(canvasWith(BASE))
		const r = await svc.checkContinuity({ sessionId: 's1', episode: 2 })
		expect(r.ok).toBe(true)
		if (r.ok) {
			// EP02 剧本未提「反击」承诺原文 ⇒ brokenPromises 语义由字面判定
			expect(r.brokenPromises).toEqual([])
			expect(r.missingCharacters).toEqual([])
		}
	})

	it('EP02 剧本漏写承诺 ⇒ brokenPromises 报出（防线真实咬住）', async () => {
		const nodes = [...BASE]
		nodes[2] = { id: 'n3', title: 'EP02 剧本 · 测试剧', content: '林晚在天台发呆。' }
		const svc = makeService(canvasWith(nodes))
		const r = await svc.checkContinuity({ sessionId: 's1', episode: 2 })
		expect(r.ok).toBe(true)
		if (r.ok) expect(r.brokenPromises).toEqual(['林晚必须反击'])
	})

	it('剧本节点不存在 ⇒ ok:false（script_not_found），不 500 不空差异', async () => {
		const svc = makeService(canvasWith(BASE))
		const r = await svc.checkContinuity({ sessionId: 's1', episode: 5 })
		expect(r).toMatchObject({ ok: false, code: 'ledger_malformed' })
		if (!r.ok) expect(r.detail).toContain('script_not_found')
	})

	it('上一集账本不存在 ⇒ ok:false ledger_not_found', async () => {
		const svc = makeService(canvasWith([{ id: 'n3', title: 'EP02 剧本 · 测试剧', content: '正文' }]))
		const r = await svc.checkContinuity({ sessionId: 's1', episode: 2 })
		expect(r).toMatchObject({ ok: false, code: 'ledger_malformed' })
		if (!r.ok) expect(r.detail).toContain('ledger_not_found')
	})

	it('账本五小节缺失 ⇒ ok:false（fail-closed，非空差异）', async () => {
		const nodes = [...BASE]
		nodes[1] = { id: 'n2', title: '本集流水 · EP01 · 测试剧', content: '# 本集流水 · EP01 · 测试剧\n## 分场清单\n- 场1' }
		const svc = makeService(canvasWith(nodes))
		const r = await svc.checkContinuity({ sessionId: 's1', episode: 2 })
		expect(r.ok).toBe(false)
	})

	it('episode 非法 ⇒ 400 episode_invalid', async () => {
		const svc = makeService(canvasWith(BASE))
		await expect(svc.checkContinuity({ sessionId: 's1', episode: 0 })).rejects.toThrow(BadRequestException)
		await expect(svc.checkContinuity({ sessionId: 's1', episode: 1.5 })).rejects.toThrow(BadRequestException)
	})

	it('EP01 无上一集 ⇒ ok:false ledger_not_found（k=1 无账本是合法判定结果）', async () => {
		const svc = makeService(canvasWith([{ id: 'n1', title: 'EP01 剧本 · 测试剧', content: '开局。' }]))
		const r = await svc.checkContinuity({ sessionId: 's1', episode: 1 })
		expect(r).toMatchObject({ ok: false, code: 'ledger_malformed' })
	})
})
