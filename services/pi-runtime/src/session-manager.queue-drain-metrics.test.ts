/**
 * 缺口 A：drain 排空路径的可观测性回归锁（2026-12-08）。
 *
 * 立项依据：§17 订正认定「P1 误判的直接根因是 drain 指标缺失」——
 * 生产 `pi_runtime_queue_ops_total` 实测 `enqueue`=56 行 / `drain`=0 行，
 * 而 `observeQueueOp("drain", …)` 只在 `stale_dropped` 一个分支被调用
 * ⇒「drain 指标缺失」同时兼容「排空成功」与「排空从未发生」⇒ 尺子无法自证。
 *
 * 本文件锁住三条契约：
 *   ① **排空送达必须可观测**（drain/<kind>/ok）——修复前完全无指标；
 *   ② **「队列真空」与「watch 读取失败」必须可区分**（empty vs not_found）
 *      ——修复前 `queuedTriggerItems` 的 `catch { return [] }` 把两者都伪装成「无事发生」；
 *   ③ **零行为变更**：所有旧基线场景的 `lane.prompt` 调用次数与文案必须逐项不变。
 *
 * 规格：docs/superpowers/specs/2026-12-08-gap-a-drain-observability-design.md
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { SessionManager } from "./session-manager.js";
import type { RuntimeConfig } from "./runtime-config.js";

const TEST_ROOT = mkdtempSync(join(tmpdir(), "pi-runtime-drain-metrics-"));
after(() => rmSync(TEST_ROOT, { recursive: true, force: true }));

let cfgSeq = 0;
function testConfig(freshMs: number): RuntimeConfig {
	return {
		dataRoot: join(TEST_ROOT, `d${++cfgSeq}`),
		sessionTtlMs: 10 ** 9,
		sweepIntervalMs: 10 ** 9,
		sessionsMaxBytes: 10 ** 12,
		sessionsMaxCount: 1000,
		toolTiering: false,
		compaction: { enabled: false, reserveTokens: 1, keepRecentTokens: 1 },
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
		queueFreshnessMs: freshMs,
	};
}

interface LaneCalls {
	steer: string[];
	followUp: string[];
	prompt: string[];
	cancelQueued: string[];
}

/** lane 桩的可配置行为（用于逐条路径驱动）。 */
interface LaneOpts {
	/** watch 是否抛错（模拟 lane.watch 读取失败）。 */
	watchThrows?: boolean;
	/** prompt 的返回值：ok / busy / 其他错误。 */
	promptResult?: "ok" | "busy" | "error";
}

type MetricsCall = [string, string, string];

function makeLane(calls: LaneCalls, opts: LaneOpts = {}) {
	let sSeq = 0;
	let fSeq = 0;
	return {
		steer: async (msg: string) => {
			calls.steer.push(msg);
			return { ok: true, value: { entryId: `e-steer-${++sSeq}` } };
		},
		followUp: async (msg: string) => {
			calls.followUp.push(msg);
			return { ok: true, value: { entryId: `e-fu-${++fSeq}` } };
		},
		prompt: async (text?: string) => {
			calls.prompt.push(text ?? "");
			if (opts.promptResult === "busy") return { ok: false, error: "lane is busy" };
			if (opts.promptResult === "error") return { ok: false, error: "boom" };
			return { ok: true };
		},
		cancelQueued: async (entryId: string) => {
			calls.cancelQueued.push(entryId);
			return { ok: true, value: { kind: "cancelled" as const } };
		},
		watch: async () => {
			if (opts.watchThrows) throw new Error("watch failed");
			return {
				snapshot: {
					queues: [
						...calls.steer.map((text, i) => ({
							entryId: `e-steer-${i + 1}`,
							kind: "steer",
							type: "message",
							message: { content: [{ type: "text", text }] },
						})),
						...calls.followUp.map((text, i) => ({
							entryId: `e-fu-${i + 1}`,
							kind: "followUp",
							type: "message",
							message: { content: [{ type: "text", text }] },
						})),
					],
				},
				unsubscribe: () => {},
			};
		},
	};
}

function makeManager(calls: LaneCalls, opts: LaneOpts = {}, freshMs = 600_000) {
	const lane = makeLane(calls, opts);
	const factory = async () =>
		({
			harness: {
				events: { on: () => () => {} },
				lane: async () => lane,
				close: async () => {},
			},
		}) as never;
	const metricsCalls: MetricsCall[] = [];
	const metrics = {
		observeQueueOp: (op: string, kind: string, outcome: string) =>
			metricsCalls.push([op, kind, outcome]),
	};
	const sm = new SessionManager(
		[],
		"",
		undefined,
		factory,
		undefined,
		undefined,
		testConfig(freshMs),
		undefined,
		metrics as never,
	);
	return { sm, lane, metricsCalls };
}

const settle = () => new Promise<void>((r) => setImmediate(r));

type Drainable = {
	drainQueued: (e: unknown, l: unknown) => Promise<void>;
	sessions: Map<string, unknown>;
};

async function drain(
	sm: SessionManager,
	lane: unknown,
): Promise<void> {
	const entry = (sm as unknown as Drainable).sessions.values().next().value;
	await (sm as unknown as Drainable).drainQueued(entry, lane);
	await settle();
}

describe("缺口 A：drain 排空路径可观测性", () => {
	// ── 契约 ②：队列真空 vs 读取失败必须可区分 ──────────────────────────
	it("T1 队列真空 ⇒ drain/queued/empty（不是 not_found）", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls);
		await sm.create("drain-empty", { userId: "u1" });

		await drain(sm, lane);

		assert.deepEqual(metricsCalls, [["drain", "queued", "empty"]], "队列真空应记 empty");
		assert.equal(calls.prompt.length, 0, "队列为空时不得开轮");
	});

	it("T2 watch 读取失败 ⇒ drain/queued/not_found（与 T1 可区分，不得记成 empty）", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls, { watchThrows: true });
		await sm.create("drain-read-failed", { userId: "u1" });

		await drain(sm, lane);

		assert.deepEqual(
			metricsCalls,
			[["drain", "queued", "not_found"]],
			"读取失败必须与「队列真空」区分开，否则会把故障误报成「无事发生」",
		);
		assert.equal(calls.prompt.length, 0, "读取失败时不得开轮");
	});

	// ── 契约 ①：排空送达必须可观测 ────────────────────────────────────
	it("T3 新鲜 steer 排空成功 ⇒ drain/steer/ok（修复前成功路径完全无指标）", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls);
		await sm.create("drain-ok-steer", { userId: "u1" });
		calls.steer.push("执行生成");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			queuedEnqueueAt: Map<string, number>;
		};
		entry.queuedEnqueueAt.set("e-steer-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(
			metricsCalls,
			[["drain", "steer", "ok"]],
			"排空送达必须记 ok，否则「是否送达」在生产上不可观测",
		);
	});

	it("T4 新鲜 followUp 排空成功 ⇒ drain/followUp/ok（kind 取消息自身类型）", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls);
		await sm.create("drain-ok-followup", { userId: "u1" });
		calls.followUp.push("生成完成了吗");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			queuedEnqueueAt: Map<string, number>;
		};
		entry.queuedEnqueueAt.set("e-fu-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(metricsCalls, [["drain", "followUp", "ok"]]);
	});

	it("T5 prompt 撞 busy ⇒ drain/<kind>/busy（补回队列，等下一次机会）", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls, { promptResult: "busy" });
		await sm.create("drain-busy", { userId: "u1" });
		calls.steer.push("执行生成");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			queuedEnqueueAt: Map<string, number>;
		};
		entry.queuedEnqueueAt.set("e-steer-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(metricsCalls, [["drain", "steer", "busy"]], "撞 busy 需与真失败区分");
	});

	it("T6 prompt 真失败（非 busy）⇒ drain/<kind>/rejected", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls, { promptResult: "error" });
		await sm.create("drain-error", { userId: "u1" });
		calls.steer.push("执行生成");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			queuedEnqueueAt: Map<string, number>;
		};
		entry.queuedEnqueueAt.set("e-steer-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(metricsCalls, [["drain", "steer", "rejected"]], "真失败需与 busy 区分");
	});

	// ── 动作级路径 ─────────────────────────────────────────────────────
	it("T7 全部过期 ⇒ 逐条 stale_dropped + 聚合一条 drain/queued/stale_dropped", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls, {}, 5);
		await sm.create("drain-all-stale", { userId: "u1" });
		calls.steer.push("执行生成");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			queuedEnqueueAt: Map<string, number>;
			staleDropped: unknown[];
		};
		entry.queuedEnqueueAt.set("e-steer-1", Date.now() - 100_000);
		entry.staleDropped = [];

		await drain(sm, lane);

		assert.deepEqual(
			metricsCalls,
			[
				["drain", "steer", "stale_dropped"],
				["drain", "queued", "stale_dropped"],
			],
			"逐条记 + 聚合记一条",
		);
		assert.equal(calls.prompt.length, 0, "全部过期时不得开轮");
	});

	it("T8 entry.draining=true ⇒ drain/queued/rejected 且不得开轮", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls);
		await sm.create("drain-busy-flag", { userId: "u1" });
		calls.steer.push("执行生成");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			draining: boolean;
			queuedEnqueueAt: Map<string, number>;
		};
		entry.draining = true;
		entry.queuedEnqueueAt.set("e-steer-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(metricsCalls, [["drain", "queued", "rejected"]]);
		assert.equal(calls.prompt.length, 0, "并发排空中不得开轮");
	});

	it("T9 entry.compacting=true ⇒ drain/queued/busy 且不得开轮", async () => {
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane, metricsCalls } = makeManager(calls);
		await sm.create("drain-compacting", { userId: "u1" });
		calls.steer.push("执行生成");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			compacting: boolean;
			queuedEnqueueAt: Map<string, number>;
		};
		entry.compacting = true;
		entry.queuedEnqueueAt.set("e-steer-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(metricsCalls, [["drain", "queued", "busy"]]);
		assert.equal(calls.prompt.length, 0, "压缩在途时不得开轮");
	});

	// ── 契约 ③：零行为变更（旧基线场景的行为必须逐项不变） ────────────────
	it("T10 零行为变更：旧基线场景的 lane.prompt 调用次数与文案逐项不变", async () => {
		// 旧基线（修复前行为）：新鲜 steer + followUp ⇒ cancel 两条 + 一次 prompt，文案按入队序拼接。
		const calls: LaneCalls = { steer: [], followUp: [], prompt: [], cancelQueued: [] };
		const { sm, lane } = makeManager(calls);
		await sm.create("drain-nobehavior", { userId: "u1" });
		calls.steer.push("甲");
		calls.followUp.push("乙");
		const entry = (sm as unknown as Drainable).sessions.values().next().value as {
			queuedEnqueueAt: Map<string, number>;
		};
		entry.queuedEnqueueAt.set("e-steer-1", Date.now());
		entry.queuedEnqueueAt.set("e-fu-1", Date.now());

		await drain(sm, lane);

		assert.deepEqual(
			calls.prompt,
			["甲\n乙"],
			"prompt 文案与调用次数必须与修复前完全一致（补埋点不得偷改行为）",
		);
		assert.deepEqual(calls.cancelQueued, ["e-steer-1", "e-fu-1"], "撤回顺序不变");
	});
});
