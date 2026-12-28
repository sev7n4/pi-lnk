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
 *    禁止为让门可判定而新造无人写入的 directive 字段）；
 *  - **渲染关**时审片报告**不得由说明单自证**（说明单里写一句「待审片」不算交付审片报告）
 *    ⇒ 用**与顺序无关的配对判定**（∃ r∈R, d∈D 且 r≠d），**不得**用下标耦合
 *    （下标耦合 ⇒ 审片报告排在说明单之前、且正文罗列三要素时会把审片报告当成说明单 ⇒ 合法交付误伤）；
 *  - **渲染开**时根本没有「说明单」这个角色（交付物里没有说明单节点）⇒ **不做配对**，
 *    只要求「至少一个产物命中审片标记」。
 *
 * 两个公开函数按渲染态分工（server 按 `isVideoTimelineRenderEnabled()` 选择调用）：
 *  - `checkRequiredProducts`：**必需产物**段（「≥2 产物 + 审片报告」），渲染开时用它；
 *  - `checkDegradeDelivery`：**渲染关**的完整口径（说明单三要素 + 审片报告配对 + 诚实性文案核验）。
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
 * `D` = 命中三要素（说明单）的产物下标**集合**。
 * 三要素 = `DEGRADE_DELIVERABLE_ELEMENTS`（逐镜素材 / timeline 草稿 / 说明单）。
 */
function receiptIndexes(contents: string[]): number[] {
	const out: number[] = []
	for (const [i, c] of contents.entries()) {
		if (DEGRADE_DELIVERABLE_ELEMENTS.every((k) => mdIncludes(c, k))) out.push(i)
	}
	return out
}

/**
 * `R` = 命中审片标记的产物下标**集合**（大小写不敏感）。
 */
function reviewIndexes(contents: string[]): number[] {
	const out: number[] = []
	for (const [i, c] of contents.entries()) {
		if (DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k))) out.push(i)
	}
	return out
}

/**
 * **配对判定**（与产物顺序无关）：是否存在 `r ∈ R` 且 `d ∈ D` 且 `r ≠ d`
 * ⇒ 「审片报告」与「说明单」必须是**两个不同的产物**。
 *
 * ⚠️ 为什么不用下标耦合（波 2 的 W-N1 回归）：若只排除「第一个命中三要素的下标」，
 * 审片报告排在说明单**之前**且正文罗列三要素时，审片报告会被当成说明单 ⇒
 * 真正的说明单又不含审片标记 ⇒ **合法交付**被判 `missing_review_report`（永久 repair）。
 */
function hasDistinctReviewAndReceipt(reviews: number[], receipts: number[]): boolean {
	return reviews.some((r) => receipts.some((d) => d !== r))
}

/**
 * S7 **必需产物**核验（「≥2 产物 + 审片报告」段；**渲染开**时用它）：
 *  1. 产物数 < 2 ⇒ `missing_review_report`；
 *  2. 至少一个产物命中审片标记（`R` 非空）⇒ 否则 `missing_review_report`。
 *
 * ⚠️ 渲染开**不做配对**（spec §5.2：渲染开的交付物是 timeline 草稿 + 成片节点 + 审片报告，
 * **没有说明单节点**）⇒ 这时不存在「说明单自证审片报告」这个角色歧义；
 * 同时本函数**不要求**三要素说明单、**不做**禁词 / 无片标记核验。
 */
export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {
	if (contents.length < 2) return { ok: false, reason: 'missing_review_report' }
	if (reviewIndexes(contents).length === 0) {
		return { ok: false, reason: 'missing_review_report' }
	}
	return { ok: true }
}

/**
 * 降级交付**完整**核验（**渲染开关关闭时**使用；spec §5.2 / AC-8「保持 false 时」）：
 *  1. 产物数 < 2 ⇒ `missing_review_report`；
 *  2. `D` 为空（没有说明单）⇒ `degrade_honesty_violation`；
 *  3. 配对判定：∃ `r ∈ R`、`d ∈ D` 且 `r ≠ d` ⇒ 否则 `missing_review_report`；
 *  4. 任一产物命中禁词 ⇒ `degrade_honesty_violation`；
 *  5. 任一产物缺无片标记 ⇒ `degrade_honesty_violation`。
 * （顺序即短路顺序：产物数 <2 ⇒ 说明单 ⇒ 审片报告 ⇒ 禁词 ⇒ 无片标记。）
 */
export function checkDegradeDelivery(contents: string[]): DegradeDeliveryVerdict {
	if (contents.length < 2) return { ok: false, reason: 'missing_review_report' }
	const receipts = receiptIndexes(contents)
	if (receipts.length === 0) return { ok: false, reason: 'degrade_honesty_violation' }
	if (!hasDistinctReviewAndReceipt(reviewIndexes(contents), receipts)) {
		return { ok: false, reason: 'missing_review_report' }
	}
	if (contents.some((c) => DEGRADE_FORBIDDEN_CLAIMS.some((k) => mdIncludes(c, k)))) {
		return { ok: false, reason: 'degrade_honesty_violation' }
	}
	if (contents.some((c) => !DEGRADE_NO_FILM_MARKERS.some((k) => mdIncludes(c, k)))) {
		return { ok: false, reason: 'degrade_honesty_violation' }
	}
	return { ok: true }
}
