import assert from "node:assert/strict";
import { test } from "node:test";
import { createNoticeCoalescer, renderNoticeText } from "./notify-coalesce.js";

/** 旧实现的单条文案（2026-10-18 起，见 session-manager.notifyGenerationTerminal 历史版本）。 */
function legacyText(data: {
	nodeId: string;
	kind?: string;
	status: "completed" | "failed" | "cancelled";
	url?: string;
	error?: string;
	refundedPoints?: number;
}): string {
	const kindLabel = data.kind ?? "生成";
	const stateLine =
		data.status === "completed"
			? `已完成${data.url ? `，产物 url：${data.url}` : ""}`
			: data.status === "cancelled"
				? `已取消${data.refundedPoints ? `，${data.refundedPoints} 积分已返回` : ""}`
				: `失败${data.error ? `，原因：${data.error}` : ""}`;
	return (
		`[系统通报 · 回合外生成终态] 画布节点 ${data.nodeId} 的${kindLabel}生成${stateLine}。` +
		"这条生成是在本回合之外落定终态的：请先用画布工具核实节点当前状态，再向用户一句话简报结果；" +
		"不要重新触发生成，也不要虚构产物内容。"
	);
}

test("P1-3：单条文案与旧实现逐字节相同（三种终态 + 缺省 kind）", () => {
	const cases = [
		{ nodeId: "n1", kind: "视频", status: "completed" as const, url: "https://x/a.mp4" },
		{ nodeId: "n2", kind: "图片", status: "failed" as const, error: "上游生成服务限流，请稍后重试" },
		{ nodeId: "n3", kind: "视频", status: "cancelled" as const, refundedPoints: 12 },
		{ nodeId: "n4", status: "failed" as const, error: "内容审核未通过" },
	];
	for (const c of cases) {
		assert.equal(renderNoticeText([c]), legacyText(c));
	}
});

test("P1-2：多条 ⇒ 一条汇总文案，含全部节点 id 与条数", () => {
	const text = renderNoticeText([
		{ nodeId: "n1", kind: "视频", status: "failed", error: "限流" },
		{ nodeId: "n2", kind: "视频", status: "failed", error: "限流" },
		{ nodeId: "n3", kind: "图片", status: "completed", url: "https://x/a.png" },
	]);
	assert.match(text, /共有 3 条生成落定终态/);
	for (const id of ["n1", "n2", "n3"]) assert.ok(text.includes(id), `缺节点 ${id}`);
	assert.match(text, /一句话汇总/);
});

test("空数组 ⇒ 空串（不产生空 prompt）", () => {
	assert.equal(renderNoticeText([]), "");
});

test("P0（2026-12-31）：failed 带 providerSnippet ⇒ 文案尾部附（上游原文：…）；空白/非 failed 不渲染", () => {
	const withSnippet = renderNoticeText([
		{
			nodeId: "n1",
			kind: "图片",
			status: "failed",
			error: "参考图/素材的外链在上游无法下载",
			providerSnippet: 'Image API 400: {"error":{"message":"media URL could not be downloaded"}}',
		},
	]);
	assert.ok(withSnippet.includes("（上游原文：Image API 400"));
	assert.ok(withSnippet.includes("media URL could not be downloaded"));
	// 多条合并时逐条带原文
	const multi = renderNoticeText([
		{ nodeId: "n1", kind: "图片", status: "failed", error: "失败", providerSnippet: "boom-1" },
		{ nodeId: "n2", kind: "图片", status: "failed", error: "失败", providerSnippet: "boom-2" },
	]);
	assert.ok(multi.includes("boom-1") && multi.includes("boom-2"));
	// 空白 snippet 不产生空括号
	const blank = renderNoticeText([{ nodeId: "n3", status: "failed", error: "原因", providerSnippet: "  " }]);
	assert.ok(!blank.includes("上游原文"));
	// completed / cancelled 不渲染原文
	const completed = renderNoticeText([
		{ nodeId: "n4", status: "completed", url: "https://x/a.png", providerSnippet: "ignored" },
	]);
	assert.ok(!completed.includes("上游原文"));
	const cancelled = renderNoticeText([
		{ nodeId: "n5", status: "cancelled", refundedPoints: 3, providerSnippet: "ignored" },
	]);
	assert.ok(!cancelled.includes("上游原文"));
});

/** 可控假定时器：手动触发到期。 */
function fakeTimer() {
	const pending: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
	return {
		setTimer: (fn: () => void, ms: number) => {
			const entry = { fn, ms, cancelled: false };
			pending.push(entry);
			return { cancel: () => { entry.cancelled = true; } };
		},
		fire: () => {
			for (const e of pending.splice(0)) if (!e.cancelled) e.fn();
		},
		pending,
	};
}

test("P1-2：前沿触发——首条立即 flush（零延迟 = 旧契约），窗口内其余合并成一轮", () => {
	const t = fakeTimer();
	const flushes: number[][] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: (items) => {
			flushes.push(items.map((i) => Number(i.nodeId.slice(1))));
		},
		setTimer: t.setTimer,
	});
	c.push({ nodeId: "n1", status: "failed" });
	// 首条：立即 flush（既有契约：await notifyGenerationTerminal 返回时 followUp 已入队）
	assert.deepEqual(flushes, [[1]]);
	assert.equal(c.pending(), 0);
	c.push({ nodeId: "n2", status: "failed" });
	c.push({ nodeId: "n3", status: "failed" });
	assert.equal(flushes.length, 1, "窗口内后续条目进缓冲，不逐条开轮");
	assert.equal(c.pending(), 2);
	t.fire();
	assert.deepEqual(flushes, [[1], [2, 3]], "窗口到期：其余合并为一次 flush");
	assert.equal(c.pending(), 0);
});

test("稀疏到达（每 tick 一条）合并不产生收益——风暴主修复是 P1-a 而非合并", () => {
	const t = fakeTimer();
	const flushes: number[] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: (items) => {
			flushes.push(items.length);
		},
		setTimer: t.setTimer,
	});
	for (const id of ["n1", "n2", "n3"]) {
		c.push({ nodeId: id, status: "failed" });
		t.fire(); // 每条之间窗口都已到期
	}
	assert.deepEqual(flushes, [1, 1, 1]);
});

test("windowMs=0 ⇒ 逐条立即 flush（回退旧行为）", () => {
	const flushes: number[] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 0,
		onFlush: (items) => {
			flushes.push(items.length);
		},
	});
	c.push({ nodeId: "n1", status: "failed" });
	c.push({ nodeId: "n2", status: "failed" });
	assert.deepEqual(flushes, [1, 1]);
	assert.equal(c.pending(), 0);
});

test("窗口是固定窗口而非滑动窗口（持续涌入不会无限延后）", () => {
	const t = fakeTimer();
	const flushes: number[][] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: (items) => {
			flushes.push(items.map((i) => Number(i.nodeId.slice(1))));
		},
		setTimer: t.setTimer,
	});
	c.push({ nodeId: "n1", status: "failed" });
	c.push({ nodeId: "n2", status: "failed" });
	assert.equal(t.pending.length, 1, "只在首条挂定时器（后续不重挂）");
	t.fire();
	assert.deepEqual(flushes, [[1], [2]]);
	c.push({ nodeId: "n3", status: "failed" });
	assert.equal(t.pending.length, 1, "新窗口重新挂定时器");
});

test("dispose ⇒ 丢弃缓冲且不再回调（前沿那条已发出，不受影响）", () => {
	const t = fakeTimer();
	const flushes: number[][] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: (items) => {
			flushes.push(items.map((i) => Number(i.nodeId.slice(1))));
		},
		setTimer: t.setTimer,
	});
	c.push({ nodeId: "n1", status: "failed" }); // 前沿：立即发
	c.push({ nodeId: "n2", status: "failed" }); // 进缓冲
	assert.equal(c.pending(), 1);
	c.dispose();
	t.fire();
	assert.deepEqual(flushes, [[1]], "缓冲条目不得在 dispose 后回调");
	assert.equal(c.pending(), 0);
	c.push({ nodeId: "n3", status: "failed" });
	assert.equal(c.pending(), 0);
	assert.deepEqual(flushes, [[1]]);
});

test("flush 幂等：无积压时 no-op", () => {
	let flushes = 0;
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: () => {
			flushes += 1;
		},
	});
	c.flush();
	c.flush();
	assert.equal(flushes, 0);
});
