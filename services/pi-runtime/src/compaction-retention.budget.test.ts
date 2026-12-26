import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRetentionInstructions } from "./compaction-retention.js";

/**
 * P3-a：压缩摘要预算硬约束。
 *
 * 背景（2026-12-26 生产取证）：摘要长度从 3.4k 单调涨到 17.9k 字符——上游
 * `UPDATE_SUMMARIZATION_PROMPT` 是「保留优先 + 允许删除 + keep concise」，实测 concise
 * 约束对模型不生效。保留段是**唯一合法**的追加手段（不 fork vendor），故预算写在这里。
 */
test("P3-1：无状态时也恒带摘要预算约束（非空返回不变）", () => {
	const text = buildRetentionInstructions();
	assert.ok(text.length > 0);
	assert.match(text, /摘要预算/);
	assert.match(text, /不超过 1500 字符/);
});

test("P3-1：有状态时预算约束仍在，且不覆盖领域保留项", () => {
	const text = buildRetentionInstructions({
		pendingConfirmNodeIds: ["text-1", "image-2"],
		confirmedPreferences: ["竖屏 9:16"],
		keyToolConclusions: ["已 propose_generation，等待确认"],
	});
	assert.match(text, /摘要预算/);
	assert.match(text, /不超过 1500 字符/);
	assert.match(text, /不得为了省字数丢掉上面 1\/2\/3 类必须保留的领域状态/);
	// 领域保留项未被预算文案挤掉
	assert.ok(text.includes("text-1"));
	assert.ok(text.includes("竖屏 9:16"));
});

test("预算文案禁止删除必需段标题（与 missingSummarySections 审计口径一致）", () => {
	const text = buildRetentionInstructions();
	assert.match(text, /不得.*删掉必需段标题/);
});
