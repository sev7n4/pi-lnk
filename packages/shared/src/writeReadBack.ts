/**
 * 写后读回证据（spec 2026-12-16-canvas-write-content-contract-design.md §4 闸门三）。
 *
 * ## 为什么需要这一层
 *
 * 事故 `cmxpmwjrh0b4ao201ealwkll2` 的第四个断点：写工具返回的 tool_result 是**入参回声**
 * —— 回显的是「入参派生的 action」，不是「落库后的状态」。用它验证等于用写代码的路径验写代码的路径，
 * **结构上不可能失败** ⇒ 模型据此宣称「已写好」，而正文其实没落库。
 *
 * 生态共识（Codex / Claude Code / 通用 agent 工程）：
 * **完成单位 = 经独立读回验证的世界状态**，不是「2xx 响应」或「模型自述」。
 *
 * ## 核心不变量
 *
 * 证据必须携带**读回侧**的值（`readBack`），而不是只有**意图侧**的值（`intended`）。
 * 若两者只有一份，那它必然是入参回声 ⇒ 判据假绿。
 * 因此 `compareWriteIntent` 永远同时给出两侧，且 `match` 由两侧比对得出。
 */

/** 写意图的规范化形态（只保留需要比对的关键字段）。 */
export interface WriteIntent {
	/** 目标节点 id。 */
	nodeId: string
	/** 期望落库的正文（文本节点）。 */
	content?: string
	/** 期望落库的标题。 */
	title?: string
}

/** 读回侧的实际落库态。 */
export interface WriteReadBack {
	nodeId: string
	content?: string
	title?: string
}

/** 写后读回的证据（进 tool_result.details.writeVerified）。 */
export interface WriteVerifiedEvidence {
	/** 比对是否通过。 */
	match: boolean
	/** 意图侧摘要（长度 + 短哈希）。 */
	intended: { contentLen: number; contentHash: string } | null
	/** 读回侧摘要（长度 + 短哈希）。 */
	readBack: { contentLen: number; contentHash: string } | null
	/** 不一致时的说明（供模型自愈）。 */
	reason?: string
}

/** 短哈希（12 位 hex，与既有 script-freeze 投影同口径）。 */
export function shortContentHash(content: string): string {
	// ⛔ 不引 crypto：shared 包被 web 端引用，node:crypto 不可用。
	// 目标不是密码学强度，而是「同一份内容 ⇒ 同一摘要」的稳定指纹。
	// FNV-1a 32bit × 2（不同 seed）⇒ 48bit 指纹，碰撞概率对本用途足够。
	let h1 = 0x811c9dc5
	let h2 = 0x01000193
	for (let i = 0; i < content.length; i++) {
		const c = content.charCodeAt(i)
		h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
		h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0
	}
	return (
		h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
	).slice(0, 12)
}

function summarize(content: string | undefined): { contentLen: number; contentHash: string } | null {
	if (typeof content !== 'string') return null
	return { contentLen: content.length, contentHash: shortContentHash(content) }
}

/**
 * 比对写意图与读回态。
 *
 * ⚠️ 判据纪律：比对**必须**两侧都取到值。若读回侧取不到（节点不存在 / 字段缺失），
 * 一律判 **不通过**并给出原因 —— 绝不因为「意图侧非空」就放过
 * （那正是原事故的形态：意图侧有 2172 字，读回侧是空的）。
 */
export function compareWriteIntent(
	intent: WriteIntent,
	readBack: WriteReadBack | null,
): WriteVerifiedEvidence {
	const intended = summarize(intent.content)
	if (intended === null) {
		// 本次写入不含正文（如只改 prompt/title）⇒ 无正文可比。
		// ⚠️ 此时**不**声称已验证正文，只声明「本次未涉及正文」。
		return {
			match: true,
			intended: null,
			readBack: readBack ? summarize(readBack.content) : null,
			reason: '本次写入不含正文，未做正文比对',
		}
	}
	if (readBack === null) {
		return {
			match: false,
			intended,
			readBack: null,
			reason: '读回失败：落库后读不到该节点',
		}
	}
	const actual = summarize(readBack.content)
	if (actual === null) {
		return {
			match: false,
			intended,
			readBack: null,
			reason: '读回不一致：节点存在但 content 字段缺失（正文未落库）',
		}
	}
	if (actual.contentHash === intended.contentHash && actual.contentLen === intended.contentLen) {
		return { match: true, intended, readBack: actual }
	}
	return {
		match: false,
		intended,
		readBack: actual,
		reason:
			`读回不一致：期望 ${intended.contentLen} 字（${intended.contentHash}），` +
			`实际 ${actual.contentLen} 字（${actual.contentHash}）——正文未完整落库`,
	}
}
/** 比对不通过时的报错文案（回喂模型 ⇒ 自愈重试）。 */
export function writeVerificationErrorMessage(evidence: WriteVerifiedEvidence): string {
	return (
		`写入未通过读回校验：${evidence.reason ?? '落库内容与请求不一致'}。` +
		`请重试写入（同一节点可重复写），不要向用户声称已完成。`
	)
}
