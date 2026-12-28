/**
 * 降级交付口径**单一来源**（P2 · AC-8）。
 *
 * 为什么要下沉到 shared：
 *  - 服务端核验 S7 产物文案（`apps/server/src/agent/creation-chain.service.ts`）
 *    与静态门禁核验剧情 skill 正文（`scripts/verify-drama-render-degrade-contract.ts`）
 *    必须说同一套话；两处各写一份字面量 ⇒ 迟早漂移 ⇒ 门禁放行「已出片」文案。
 *  - 纯函数、零 IO、零 node 内建依赖 ⇒ web / server / 脚本三方共用。
 *
 * 语义纪律（spec 2026-12-27-seven-step-creation-chain-architecture-design.md §5.2 / AC-8）：
 *  - 渲染开关关闭 ⇒ 交付「逐镜素材 + timeline 草稿 + 说明单」且**必须明示未出片**；
 *  - 渲染开关开启 ⇒ 交付 timeline 草稿 + 成片节点 + 审片报告（**没有说明单节点**）
 *    ⇒ 只要求「≥2 产物 + 审片报告」，**不要求**三要素说明单，
 *    降级文案口径（禁词 / 无片标记）也不适用（渲染开的产物就是成片节点）；
 *  - 禁词闭集：渲染关时产物文案不得声称已出片；
 *  - 审片报告是**必需产物**（§5.2 的 ⑥），按**内容标记**识别（阶段执行器尚不存在，
 *    禁止为让门可判定而新造无人写入的 directive 字段），且**不得由说明单自证**
 *    （说明单里写一句「待审片」不算交付审片报告）。
 *
 * 两个公开函数按渲染态分工（server 按 `isVideoTimelineRenderEnabled()` 选择调用）：
 *  - `checkRequiredProducts`：**必需产物**段（「≥2 产物 + 审片报告」），两态都成立；
 *  - `checkDegradeDelivery`：**渲染关**的完整口径（说明单三要素 + 诚实性文案核验）。
 */

/** 降级交付三要素（server 核验产物文案 + 门禁核验技能文案，共用同一口径）。 */
export const DEGRADE_DELIVERABLE_ELEMENTS = ['逐镜素材', 'timeline 草稿', '说明单'] as const
/** 禁词：渲染关时产物文案不得出现。 */
export const DEGRADE_FORBIDDEN_CLAIMS = ['已出片', '已合成', '成片已导出', '已渲染成片'] as const
/** 无片标记闭集：渲染关时每个产物都必须命中其一（正面断言）。 */
export const DEGRADE_NO_FILM_MARKERS = ['未出片', '未生成成片', '未产出成片', '未合成成片', '未渲染成片', '没有出片'] as const
/** 审片报告识别标记（大小写不敏感）。 */
export const DEGRADE_REVIEW_REPORT_MARKERS = ['审片', '质检', 'QC'] as const

/** markdown 容错归一：去掉强调符与空白（`**未出片**` / `timeline 草稿` 都能对上字面串）。 */
export function mdNormalize(text: string): string {
	return String(text ?? '').replace(/[\s*`]/g, '')
}

/** markdown 容错包含判定：归一后按字面串比较。 */
export function mdIncludes(text: string, literal: string): boolean {
	return mdNormalize(text).includes(mdNormalize(literal))
}

/** 大小写不敏感的 markdown 容错包含判定（审片标记 `QC` 用）。 */
export function mdIncludesIgnoreCase(text: string, literal: string): boolean {
	return mdNormalize(text).toLowerCase().includes(mdNormalize(literal).toLowerCase())
}

/** 降级交付核验结论（reason 是服务端 `ChainDirectiveError` 的 reason，逐字对齐）。 */
export type DegradeDeliveryVerdict =
	| { ok: true }
	| { ok: false; reason: 'missing_review_report' | 'degrade_honesty_violation' }

/**
 * 说明单（三要素）产物下标；`-1` = 没有说明单。
 * 三要素 = `DEGRADE_DELIVERABLE_ELEMENTS`（逐镜素材 / timeline 草稿 / 说明单）。
 */
function findReceiptIndex(contents: string[]): number {
	return contents.findIndex((c) => DEGRADE_DELIVERABLE_ELEMENTS.every((k) => mdIncludes(c, k)))
}

/**
 * 是否存在**不同于说明单**的产物命中审片标记（大小写不敏感）。
 *
 * ⚠️ 为什么必须排除说明单（N2）：说明单里写一句「本批次待审片」+ 另一个任意产物
 * 就能自证「审片报告已交付」⇒ 审片报告这个**必需产物**形同虚设。
 * `excludeIndex = -1` 表示「本次没有说明单」（渲染开时的常态）⇒ 任一产物命中审片标记即可。
 */
function hasReviewReport(contents: string[], excludeIndex: number): boolean {
	return contents.some((c, i) =>
		i !== excludeIndex && DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k)))
}

/**
 * S7 **必需产物**核验（「≥2 产物 + 审片报告」段；渲染开时用它，渲染关时它是前置段）：
 *  1. 产物数 < 2 ⇒ `missing_review_report`；
 *  2. 存在**不同于说明单**的产物命中审片标记 ⇒ 否则 `missing_review_report`。
 *
 * 渲染开关打开时用这一段（spec §5.2：④「说明单」是**开关关闭时**的降级锚点，
 * 开关开启时的交付物是 timeline 草稿 + 成片节点 + 审片报告，**没有说明单节点**）
 * ⇒ 本函数**不要求**三要素说明单、也**不做**禁词 / 无片标记核验。
 */
export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {
	if (contents.length < 2) return { ok: false, reason: 'missing_review_report' }
	if (!hasReviewReport(contents, findReceiptIndex(contents))) {
		return { ok: false, reason: 'missing_review_report' }
	}
	return { ok: true }
}

/**
 * 降级交付**完整**核验（**渲染开关关闭时**使用；spec §5.2 / AC-8「保持 false 时」）：
 *  1. 产物数 < 2 ⇒ `missing_review_report`；
 *  2. 存在某个产物同时命中三要素（说明单）⇒ 否则 `degrade_honesty_violation`；
 *  3. 存在**不同于说明单**的产物命中审片标记 ⇒ 否则 `missing_review_report`；
 *  4. 任一产物命中禁词 ⇒ `degrade_honesty_violation`；
 *  5. 任一产物缺无片标记 ⇒ `degrade_honesty_violation`。
 * （顺序即短路顺序：产物数 <2 ⇒ 说明单 ⇒ 审片报告 ⇒ 禁词 ⇒ 无片标记；
 *  第 2 条必须先于第 3 条 ⇒ 「没有说明单」始终先报 `degrade_honesty_violation`。）
 */
export function checkDegradeDelivery(contents: string[]): DegradeDeliveryVerdict {
	if (contents.length < 2) return { ok: false, reason: 'missing_review_report' }
	const receiptIndex = findReceiptIndex(contents)
	if (receiptIndex < 0) return { ok: false, reason: 'degrade_honesty_violation' }
	if (!hasReviewReport(contents, receiptIndex)) return { ok: false, reason: 'missing_review_report' }
	if (contents.some((c) => DEGRADE_FORBIDDEN_CLAIMS.some((k) => mdIncludes(c, k)))) {
		return { ok: false, reason: 'degrade_honesty_violation' }
	}
	if (contents.some((c) => !DEGRADE_NO_FILM_MARKERS.some((k) => mdIncludes(c, k)))) {
		return { ok: false, reason: 'degrade_honesty_violation' }
	}
	return { ok: true }
}
