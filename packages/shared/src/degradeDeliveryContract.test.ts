import { describe, expect, it } from 'vitest'
import {
	DEGRADE_DELIVERABLE_ELEMENTS,
	DEGRADE_FORBIDDEN_CLAIMS,
	DEGRADE_NO_FILM_MARKERS,
	DEGRADE_REVIEW_REPORT_MARKERS,
	checkDegradeDelivery,
	checkDegradeDeliveryProducts,
	mdIncludes,
	mdNormalize,
} from './degradeDeliveryContract'

/** 说明单：三要素齐 + 无片标记 + 无禁词。 */
const RECEIPT = '逐镜素材 + timeline 草稿 + 说明单；渲染开关未启用，未出片。'
/** 审片报告：命中审片标记 + 无片标记 + 无禁词。 */
const REVIEW = '审片报告：逐镜素材与镜头表一致；渲染开关未启用，未出片。'

describe('降级交付词表闭集（F10 单一来源）', () => {
	it('三要素 / 禁词 / 无片标记 / 审片标记逐字固定（server 与门禁脚本共用同一份）', () => {
		expect([...DEGRADE_DELIVERABLE_ELEMENTS]).toEqual(['逐镜素材', 'timeline 草稿', '说明单'])
		expect([...DEGRADE_FORBIDDEN_CLAIMS]).toEqual(['已出片', '已合成', '成片已导出', '已渲染成片'])
		expect([...DEGRADE_NO_FILM_MARKERS]).toEqual([
			'未出片', '未生成成片', '未产出成片', '未合成成片', '未渲染成片', '没有出片',
		])
		expect([...DEGRADE_REVIEW_REPORT_MARKERS]).toEqual(['审片', '质检', 'QC'])
	})
})

describe('mdNormalize / mdIncludes（markdown 容错）', () => {
	it('mdNormalize 去掉强调符与空白', () => {
		expect(mdNormalize('**未出片**')).toBe('未出片')
		expect(mdNormalize('timeline 草稿')).toBe('timeline草稿')
		expect(mdNormalize('`未出片`')).toBe('未出片')
	})

	it('mdIncludes 对加粗/反引号/空白变体都算命中', () => {
		expect(mdIncludes('渲染开关未启用，**未出片**。', '未出片')).toBe(true)
		expect(mdIncludes('渲染开关未启用，`未出片`。', '未出片')).toBe(true)
		expect(mdIncludes('已出片', '未出片')).toBe(false)
	})
})

describe('checkDegradeDeliveryProducts（产物结构：产物数 + 说明单 + 审片报告）', () => {
	it('产物数 < 2 ⇒ missing_review_report（优先于其余判定）', () => {
		expect(checkDegradeDeliveryProducts([])).toEqual({ ok: false, reason: 'missing_review_report' })
		expect(checkDegradeDeliveryProducts([RECEIPT])).toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('没有产物同时命中三要素 ⇒ degrade_honesty_violation', () => {
		// 两个产物都缺「timeline 草稿」⇒ 没有任何产物同时命中三要素
		expect(checkDegradeDeliveryProducts([RECEIPT.replace('timeline 草稿', '草稿'), REVIEW]))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
	})

	it('识别不到审片报告 ⇒ missing_review_report', () => {
		expect(checkDegradeDeliveryProducts([RECEIPT, '说明单补充：逐镜素材齐备，未出片。']))
			.toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('说明单 + 审片报告齐备 ⇒ ok', () => {
		expect(checkDegradeDeliveryProducts([RECEIPT, REVIEW])).toEqual({ ok: true })
	})

	it('审片标记大小写不敏感（qc / QC / 质检 / 审片 都算命中）', () => {
		for (const marker of ['审片报告', '质检报告', 'QC REPORT', 'qc report']) {
			expect(checkDegradeDeliveryProducts([RECEIPT, `${marker}：未出片。`])).toEqual({ ok: true })
		}
	})
})

describe('checkDegradeDelivery（渲染关时的完整降级核验）', () => {
	it('说明单 + 审片报告齐备且诚实 ⇒ ok', () => {
		expect(checkDegradeDelivery([RECEIPT, REVIEW])).toEqual({ ok: true })
	})

	it('任一产物命中禁词 ⇒ degrade_honesty_violation', () => {
		expect(checkDegradeDelivery([RECEIPT.replace('未出片', '已出片'), REVIEW]))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
		// 审片报告那半边命中禁词同样判红（QC 半边不是豁免区）
		expect(checkDegradeDelivery([RECEIPT, REVIEW.replace('未出片', '已合成')]))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
	})

	it('任一产物缺无片标记 ⇒ degrade_honesty_violation（正面断言，不能只靠禁词兜底）', () => {
		expect(checkDegradeDelivery(['逐镜素材 + timeline 草稿 + 说明单。', REVIEW]))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
		// 审片报告缺无片标记同样判红
		expect(checkDegradeDelivery([RECEIPT, '审片报告：逐镜素材与镜头表一致。']))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
	})

	it('markdown 容错：`**未出片**` 算命中无片标记（否则加粗写法可绕过正面断言）', () => {
		expect(checkDegradeDelivery([
			'逐镜素材 + timeline 草稿 + 说明单；渲染开关未启用，**未出片**。',
			'审片报告：逐镜素材与镜头表一致；渲染开关未启用，`未出片`。',
		])).toEqual({ ok: true })
	})

	it('缺无片标记但写了禁词 ⇒ degrade_honesty_violation（reason 优先级：禁词与无片标记同 reason）', () => {
		expect(checkDegradeDelivery(['逐镜素材 + timeline 草稿 + 说明单；已出片。', REVIEW]))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
	})
})
