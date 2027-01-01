import { describe, expect, it } from "vitest";
import { checkContinuity } from "./continuity-check.js";

const LEDGER = [
	"# 本集流水 · EP01 · 测试剧",
	"## 分场清单", "- 场1：出租屋夜",
	"## 与大纲出入", "- 无",
	"## 人物状态", "- 林晚（在场，重伤）",
	"## 已发生事件", "- 林晚被绑架",
	"## 待兑现承诺", "- [EP02] 林晚必须反击",
].join("\n");

describe("checkContinuity", () => {
	it("人名缺席：账本在场人物未出现在剧本正文", () => {
		const r = checkContinuity("场面一片混乱，反派狞笑。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.missingCharacters).toEqual(["林晚"]);
	});
	it("承诺断裂：标注本集兑现的条目正文无可关联文本", () => {
		const r = checkContinuity("林晚站在天台。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.brokenPromises).toEqual(["林晚必须反击"]);
	});
	it("全零差异负例：剧本字面覆盖人物与承诺", () => {
		const r = checkContinuity("林晚必须反击——她掐住绑匪的手腕，一笔一笔讨回来。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.missingCharacters).toEqual([]);
			expect(r.brokenPromises).toEqual([]);
		}
	});
	it("账本缺失：空文本显式失败，不返回空差异", () => {
		const r = checkContinuity("任意正文", "", ["林晚"]);
		expect(r).toEqual({ ok: false, code: "ledger_malformed", detail: expect.stringContaining("ledger_not_found") });
	});
	it("五小节缺失：标题在但小节不全 ⇒ malformed", () => {
		const r = checkContinuity("正文", "# 本集流水 · EP01 · 测试剧\n## 分场清单\n- 场1", ["林晚"]);
		expect(r.ok).toBe(false);
	});
	it("unknownEntities：复现≥2次且不在名录的人名（启发式）", () => {
		const r = checkContinuity("赵青推门而入。林晚抬头。「赵青？」林晚认得这个名字。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.unknownEntities).toEqual(["赵青"]);
	});
	it("unknownEntities：只出现一次的人名不误报（启发式边界）", () => {
		const r = checkContinuity("赵青推门而入。林晚抬头。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.unknownEntities).toEqual([]);
	});
});
