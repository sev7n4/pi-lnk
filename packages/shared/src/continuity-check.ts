/** P2-c 层① 确定性连续性比对（spec docs/superpowers/specs/2027-01-01-p2c-writer-subrun-continuity-design.md §3.2）。
 *  只做文本可判定比对；时间线/知情状态交层② LLM rubric（rubric-continuity.md），不造数。
 *  判据纪律：账本缺失/五小节缺失 ⇒ ok:false（fail-closed），禁止空差异假绿。 */
export type ContinuityCheckResult =
	| { ok: true; missingCharacters: string[]; brokenPromises: string[]; unknownEntities: string[] }
	| { ok: false; code: "ledger_malformed"; detail: string };

const SECTIONS = ["分场清单", "与大纲出入", "人物状态", "已发生事件", "待兑现承诺"] as const;

/** 账本节点标题契约（skill drama-script-writing 0.8.0：`本集流水 · EPnn · <剧名>`；
 *  与 S3/S4 发现器互斥——账本标题**不得**以 EPnn 开头，详见 skill「账本边界」小节）。 */
export const DISCOVERY_LEDGER_PATTERN = /^本集流水\s*·\s*EP(\d{2})\s*·\s*/;

function section(ledger: string, title: string): string {
	const m = ledger.match(new RegExp(`##\\s*${title}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`));
	return m?.[1]?.trim() ?? "";
}

/** 「- [EPnn] 承诺文本」条目解析；无 EP 标记的条目视为无兑现断言，跳过（不造数）。 */
function promises(sectionText: string): { episode: string; text: string }[] {
	const out: { episode: string; text: string }[] = [];
	for (const line of sectionText.split("\n")) {
		const m = line.match(/^-?\s*\[(EP\d+)\]\s*(.+)$/);
		if (m) out.push({ episode: m[1], text: m[2].trim() });
	}
	return out;
}

/** 账本「人物状态」人物抽取（missingCharacters 比对与 roster 累计共用同一解析，单一真源）。 */
export function ledgerCharacters(ledgerText: string): string[] {
	const present = section(ledgerText, "人物状态")
		.split("\n")
		.map((l) => l.match(/^-\s*([^\s（(]+)/)?.[1]?.trim() ?? "")
		.filter(Boolean);
	return present;
}

export function checkContinuity(scriptText: string, ledgerText: string, roster: string[]): ContinuityCheckResult {
	const ledger = (ledgerText ?? "").trim();
	if (!ledger)
		return { ok: false, code: "ledger_malformed", detail: "ledger_not_found：上一集账本节点不存在或为空" };
	const missing = SECTIONS.filter((s) => !section(ledger, s));
	if (missing.length > 0)
		return { ok: false, code: "ledger_malformed", detail: `五小节缺失：${missing.join("/")}` };

	const present = ledgerCharacters(ledger);
	const missingCharacters = present.filter((n) => n && !scriptText.includes(n));

	const brokenPromises = promises(section(ledger, "待兑现承诺"))
		.filter((p) => !scriptText.includes(p.text))
		.map((p) => p.text);

	// unknownEntities（启发式，spec 定位「提示非错误」）：2 字滑窗在正文复现 ≥2 次、
	// 不与名录/账本在场人物重叠——人名在剧本中会复现，单词现的片段大概率是普通词组。
	// 单次首现人名判定不了（不造数），交层②。
	let unknownEntities: string[] = [];
	if (roster && roster.length > 0) {
		const known = [...roster, ...present];
		const counts = new Map<string, number>();
		for (let i = 0; i + 2 <= scriptText.length; i++) {
			const w = scriptText.slice(i, i + 2);
			if (!/^[\u4e00-\u9fa5]{2}$/.test(w)) continue;
			counts.set(w, (counts.get(w) ?? 0) + 1);
		}
		unknownEntities = [...counts.entries()]
			.filter(([w, c]) => c >= 2 && !known.some((k) => w === k || k.includes(w) || w.includes(k)))
			.map(([w]) => w)
			.slice(0, 20);
	}

	return { ok: true, missingCharacters, brokenPromises, unknownEntities };
}
