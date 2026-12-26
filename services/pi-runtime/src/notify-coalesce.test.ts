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

test("P1-2：窗口内 3 条 ⇒ onFlush 恰 1 次、含 3 条", () => {
	const t = fakeTimer();
	const flushes: number[][] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: (items) => flushes.push(items.map((i) => Number(i.nodeId.slice(1)))),
		setTimer: t.setTimer,
	});
	c.push({ nodeId: "n1", status: "failed" });
	c.push({ nodeId: "n2", status: "failed" });
	c.push({ nodeId: "n3", status: "failed" });
	assert.equal(flushes.length, 0);
	assert.equal(c.pending(), 3);
	t.fire();
	assert.deepEqual(flushes, [[1, 2, 3]]);
	assert.equal(c.pending(), 0);
});

test("windowMs=0 ⇒ 逐条立即 flush（回退旧行为）", () => {
	const flushes: number[] = [];
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 0,
		onFlush: (items) => flushes.push(items.length),
	});
	c.push({ nodeId: "n1", status: "failed" });
	c.push({ nodeId: "n2", status: "failed" });
	assert.deepEqual(flushes, [1, 1]);
	assert.equal(c.pending(), 0);
});

test("窗口是固定窗口而非滑动窗口（持续涌入不会无限延后）", () => {
	const t = fakeTimer();
	let flushes = 0;
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: () => { flushes += 1; },
		setTimer: t.setTimer,
	});
	c.push({ nodeId: "n1", status: "failed" });
	c.push({ nodeId: "n2", status: "failed" });
	assert.equal(t.pending.length, 1, "只在首条挂定时器");
	t.fire();
	assert.equal(flushes, 1);
	c.push({ nodeId: "n3", status: "failed" });
	assert.equal(t.pending.length, 1, "新窗口重新挂定时器");
});

test("dispose ⇒ 丢弃积压且不再回调", () => {
	const t = fakeTimer();
	let flushes = 0;
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: () => { flushes += 1; },
		setTimer: t.setTimer,
	});
	c.push({ nodeId: "n1", status: "failed" });
	c.dispose();
	t.fire();
	assert.equal(flushes, 0);
	assert.equal(c.pending(), 0);
	c.push({ nodeId: "n2", status: "failed" });
	assert.equal(c.pending(), 0);
});

test("flush 幂等：无积压时 no-op", () => {
	let flushes = 0;
	const c = createNoticeCoalescer<{ nodeId: string; status: "failed" }>({
		windowMs: 3000,
		onFlush: () => { flushes += 1; },
	});
	c.flush();
	c.flush();
	assert.equal(flushes, 0);
});
