import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DEFAULT_TOOL_DETAILS_MAX_CHARS,
	capToolDetails,
	capToolResult,
} from "./tool-result-budget.js";

test("P2-1：未超限 ⇒ details 原引用返回、trimmed=false", () => {
	const details = { actions: [{ type: "add_node" }], writeVerified: { match: true } };
	const out = capToolDetails(details, 24_000);
	assert.equal(out.details, details);
	assert.equal(out.trimmed, false);
	assert.equal(out.droppedChars, 0);
	assert.ok(out.chars > 0);
});

test("P2-1：超限 ⇒ 替换为截断占位，含 originalChars / droppedChars / preview", () => {
	const details = { blob: "x".repeat(5_000) };
	const out = capToolDetails(details, 1_000);
	assert.equal(out.trimmed, true);
	const capped = out.details as {
		__truncated: boolean;
		originalChars: number;
		droppedChars: number;
		preview: string;
	};
	assert.equal(capped.__truncated, true);
	assert.equal(capped.originalChars, JSON.stringify(details).length);
	assert.ok(capped.droppedChars > 0);
	assert.ok(capped.preview.length <= 1_000);
	assert.ok(out.chars <= 1_000);
});

test("P2-1：治理 details **不动 content**（content 走 capToolResult 独立口径）", () => {
	const content = [{ type: "text" as const, text: "y".repeat(30_000) }];
	const before = JSON.stringify(content);
	const cappedContent = capToolResult(content, 24_000);
	assert.equal(JSON.stringify(cappedContent.content) === before, false, "content 超限应被 capToolResult 截断");
	// details 治理与 content 治理互不调用：capToolDetails 只接收 details。
	const out = capToolDetails({ big: "z".repeat(30_000) }, 24_000);
	assert.equal(out.trimmed, true);
	assert.equal(JSON.stringify(content), before, "capToolDetails 不得改写传入的 content");
});

test("契约外形态原样返回（undefined / null / 不可序列化）", () => {
	assert.equal(capToolDetails(undefined).trimmed, false);
	assert.equal(capToolDetails(null).trimmed, false);
	const circular: Record<string, unknown> = {};
	circular.self = circular;
	const out = capToolDetails(circular, 100);
	assert.equal(out.trimmed, false);
	assert.equal(out.details, circular);
});

test("默认上限与 content 口径同值（24k），便于对照", () => {
	assert.equal(DEFAULT_TOOL_DETAILS_MAX_CHARS, 24_000);
});
