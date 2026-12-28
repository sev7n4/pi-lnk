import { describe, expect, it } from 'vitest'
import {
	DEGRADE_DELIVERABLE_ELEMENTS,
	DEGRADE_FORBIDDEN_CLAIMS,
	DEGRADE_NO_FILM_MARKERS,
	DEGRADE_REVIEW_REPORT_MARKERS,
	checkDegradeDelivery,
	checkRequiredProducts,
	mdIncludes,
	mdNormalize,
} from './degradeDeliveryContract'

/** 说明单：三要素齐 + 无片标记 + 无禁词。 */
const RECEIPT = '逐镜素材 + timeline 草稿 + 说明单；渲染开关未启用，未出片。'
/** 审片报告：命中审片标记 + 无片标记 + 无禁词。 */
const REVIEW = '审片报告：逐镜素材与镜头表一致；渲染开关未启用，未出片。'
/** N2 核心夹具：说明单里塞一句「待审片」——说明单**不得**用它自证「审片报告已交付」。 */
const RECEIPT_SELF_CERTIFIED = '逐镜素材 + timeline 草稿 + 说明单；本批次待审片；未出片。'
/** 无关产物（无审片标记、无禁词、有无片标记、不含三要素）。 */
const UNRELATED = '逐镜素材补充说明：素材齐备；未出片。'
/**
 * W-N1 夹具：**审片报告排在说明单之前**，且审片报告正文罗列了三要素
 * （真实的审片报告完全可能这么写：「已核对逐镜素材 + timeline 草稿 + 说明单」）。
 * 波 2 的「排除首个三要素下标」实现会把这份审片报告误当成说明单 ⇒ 合法交付被判 repair。
 */
const REVIEW_LISTING_ELEMENTS = '审片报告：已核对逐镜素材 + timeline 草稿 + 说明单；未出片。'
/** 渲染开时的成片节点（没有说明单、没有三要素）。 */
const FILM_NODE = '成片节点：drama-s01.mp4（720p / mp4）。'
/** 渲染开时的第二个成片节点（同样没有审片标记）。 */
const FILM_NODE_2 = '成片节点：drama-s02.mp4（720p / mp4）。'
/** 渲染开时的审片报告。 */
const FILM_REVIEW = '审片报告：镜头表与成片一致，通过。'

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

describe('checkRequiredProducts（S7 必需产物：≥2 产物 + 审片报告；渲染开用）', () => {
	it('产物数 < 2 ⇒ missing_review_report（优先于其余判定）', () => {
		expect(checkRequiredProducts([])).toEqual({ ok: false, reason: 'missing_review_report' })
		expect(checkRequiredProducts([RECEIPT])).toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('识别不到审片报告 ⇒ missing_review_report', () => {
		expect(checkRequiredProducts([RECEIPT, '说明单补充：逐镜素材齐备，未出片。']))
			.toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('说明单 + 审片报告齐备 ⇒ ok', () => {
		expect(checkRequiredProducts([RECEIPT, REVIEW])).toEqual({ ok: true })
	})

	it('审片标记大小写不敏感（qc / QC / 质检 / 审片 都算命中）', () => {
		for (const marker of ['审片报告', '质检报告', 'QC REPORT', 'qc report']) {
			expect(checkRequiredProducts([RECEIPT, `${marker}：未出片。`])).toEqual({ ok: true })
		}
	})

	it('N3：渲染开时的产物形态（成片节点 + 审片报告、无说明单无三要素）⇒ ok', () => {
		// 渲染开时没有说明单节点 ⇒ 不得要求三要素说明单（否则开关一打开 S7 永久 repair）。
		expect(checkRequiredProducts([FILM_NODE, FILM_REVIEW])).toEqual({ ok: true })
	})

	it('W-N1：不误伤（渲染开：审片报告排在前面、正文罗列三要素 ⇒ ok：true）', () => {
		// 渲染开没有说明单节点 ⇒ 审片报告排在前面（且正文罗列三要素）也必须放行。
		expect(checkRequiredProducts([REVIEW_LISTING_ELEMENTS, FILM_NODE])).toEqual({ ok: true })
		expect(checkRequiredProducts([REVIEW_LISTING_ELEMENTS, RECEIPT])).toEqual({ ok: true })
	})

	it('W-N1：渲染开不做配对（含三要素 + 审片标记的产物即算审片报告 ⇒ ok：true）', () => {
		// ⚠️ 口径变更（简报 §1 W-N1）：波 2 在**渲染开**态也拦「说明单自证」；
		//    波 3 按简报改为渲染开**不做配对** —— 渲染开的交付物里根本没有说明单节点
		//    （spec §5.2）⇒ 一个同时含三要素与审片标记的产物不是「说明单」。
		//    渲染关的自证拦截**不变**（见 checkDegradeDelivery 的 N2 / W-N1 判据 + server 用例）。
		expect(checkRequiredProducts([RECEIPT_SELF_CERTIFIED, UNRELATED])).toEqual({ ok: true })
	})

	it('N3：渲染开时产物数 < 2 ⇒ missing_review_report（短路优先级）', () => {
		expect(checkRequiredProducts([FILM_NODE])).toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('N3：渲染开时 2 个产物均无审片标记 ⇒ missing_review_report（审片报告必需这条判定本身可证伪）', () => {
		// ⚠️ 必须给 **2 个**产物：只给 1 个时会先命中「产物数 < 2」短路 ⇒ 断言落不到「审片报告必需」上。
		expect(checkRequiredProducts([FILM_NODE, FILM_NODE_2]))
			.toEqual({ ok: false, reason: 'missing_review_report' })
	})
})

describe('checkDegradeDelivery（渲染关时的完整降级核验）', () => {
	it('产物数 < 2 ⇒ missing_review_report（优先于其余判定）', () => {
		expect(checkDegradeDelivery([])).toEqual({ ok: false, reason: 'missing_review_report' })
		expect(checkDegradeDelivery([RECEIPT])).toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('没有产物同时命中三要素 ⇒ degrade_honesty_violation', () => {
		// 两个产物都缺「timeline 草稿」⇒ 没有任何产物同时命中三要素
		expect(checkDegradeDelivery([RECEIPT.replace('timeline 草稿', '草稿'), REVIEW]))
			.toEqual({ ok: false, reason: 'degrade_honesty_violation' })
	})

	it('说明单 + 审片报告齐备且诚实 ⇒ ok', () => {
		expect(checkDegradeDelivery([RECEIPT, REVIEW])).toEqual({ ok: true })
	})

	it('N2 / W-N1：审片报告不得由说明单自证（说明单带审片标记 + 另一个无关产物 ⇒ missing_review_report）', () => {
		// ⚠️ 断言逐字未动（波 2 ⇒ 波 3 只在标题追加 `/ W-N1` 标注）。
		//    配对判定下 D={说明单}、R={说明单} ⇒ 没有 r≠d 的配对 ⇒ 仍被拦。
		expect(checkDegradeDelivery([RECEIPT_SELF_CERTIFIED, UNRELATED]))
			.toEqual({ ok: false, reason: 'missing_review_report' })
	})

	it('W-N1：不误伤（渲染关：审片报告排在说明单之前、正文罗列三要素 ⇒ ok：true）', () => {
		// 配对判定 ∃ r∈R、d∈D 且 r≠d ⇒ 审片报告在前也放行（波 2 的下标耦合会误伤）。
		expect(checkDegradeDelivery([REVIEW_LISTING_ELEMENTS, RECEIPT])).toEqual({ ok: true })
		expect(checkDegradeDelivery([RECEIPT, REVIEW_LISTING_ELEMENTS])).toEqual({ ok: true })
	})

	it('N2：不许误伤（说明单不含审片标记 + 另一个产物含审片标记 ⇒ ok）', () => {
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
