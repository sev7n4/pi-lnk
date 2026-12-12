/**
 * A4b：交付执行事务 → task_list 事件投影（服务端直产，不经模型）。
 *
 * 规格：2026-12-11-delivery-execution-transaction-design.md §2.4 / §2.5 / AC-B7。
 *
 * ⭐ 本层要锁住的三条：
 * - **状态落在前端既有词表内**（前端 `TaskItemStatus` + `KNOWN_ITEM_STATUSES` 只认
 *   `pending|running|retrying|done|failed|needs_user|skipped`）⇒ 越界值前端会按
 *   `pending` 渲染 ⇒ 进度**静默不推进**（FR-4 失效但没人报错）⇒ 必须锁死口径；
 * - **事务整体只出一条 `task_list`**（items = 各步骤）⇒ 用户侧是**同一张**执行中卡片，
 *   而不是多张独立卡片（FR-4）；
 * - **失败态区分**（A2-2 修订，规格 2026-12-12-delivery-repair-executor-design.md §7）：
 *   事务 `needs_repair` ⇒ **`retrying`**（系统正在自动修复，**非终态**）；
 *   事务 `awaiting_user` ⇒ `needs_user`（已交回，等你操作，**终态**）；
 *   否则 `failed`（终态失败，用户只需知情）。
 *
 * 变异自检要点：
 * - 状态映射产出词表外的值 ⇒ 「全部落在前端词表内」用例红；
 * - 改成每步一条 task_list ⇒ 「只出一条」用例红；
 * - 把 `needs_repair` 映射回 `needs_user` ⇒ 「失败态区分」用例红。
 */
import { describe, expect, it } from "vitest";
import { deliveryExecutionTaskEvents, deliveryExecutionTaskStatus } from "./pi-events";

/** 前端 `TaskItemStatus` 的权威词表（apps/web/src/components/agent/agentTaskProgress.ts）。 */
const FRONTEND_STATUSES = [
	"pending",
	"running",
	"retrying",
	"done",
	"failed",
	"needs_user",
	"skipped",
] as const;

const exec = (over: Partial<{ state: string; steps: Array<{ key: string; status: string; detail?: string }> }> = {}) => ({
	state: "running",
	steps: [
		{ key: "generate", status: "done" },
		{ key: "timeline", status: "running" },
		{ key: "render", status: "pending" },
	],
	...over,
});

describe("deliveryExecutionTaskStatus · 状态映射", () => {
	it("四种步骤状态在事务 running 下映射到既有词表", () => {
		expect(deliveryExecutionTaskStatus("pending", "running")).toBe("pending");
		expect(deliveryExecutionTaskStatus("running", "running")).toBe("running");
		expect(deliveryExecutionTaskStatus("done", "running")).toBe("done");
		expect(deliveryExecutionTaskStatus("failed", "running")).toBe("failed");
	});

	it("failed + 事务 needs_repair ⇒ retrying（系统正在自动修复，**非终态**）", () => {
		expect(deliveryExecutionTaskStatus("failed", "needs_repair")).toBe("retrying");
	});

	it("⛔ failed + 事务 needs_repair **不得**映射成 needs_user（否则用户以为已结束）", () => {
		// ⭐ 回归锁：原实现把 needs_repair ⇒ needs_user（终态）⇒ 前端把「正在自动修复」
		// 当成「已结束，等你」⇒ 用户看不到进度、以为卡死（AC-C22 / AC-C23 不达标）。
		expect(deliveryExecutionTaskStatus("failed", "needs_repair")).not.toBe("needs_user");
	});

	it("failed + 事务 awaiting_user ⇒ needs_user（已交回，等用户操作，终态）", () => {
		expect(deliveryExecutionTaskStatus("failed", "awaiting_user")).toBe("needs_user");
	});

	it("done / running 不受事务终态影响（已完成仍是 done）", () => {
		expect(deliveryExecutionTaskStatus("done", "needs_repair")).toBe("done");
		expect(deliveryExecutionTaskStatus("running", "completed")).toBe("running");
	});

	it("未知步骤状态 ⇒ pending（fail-safe，不抛）", () => {
		expect(deliveryExecutionTaskStatus("weird", "running")).toBe("pending");
		expect(deliveryExecutionTaskStatus("", "running")).toBe("pending");
	});
});

describe("deliveryExecutionTaskEvents · task_list 投影", () => {
	it("事务整体只产出一条 task_list（同一张卡片，FR-4）", () => {
		const events = deliveryExecutionTaskEvents(exec());
		expect(events).toHaveLength(1);
		expect(events[0]!.type).toBe("task_list");
	});

	it("items = 各步骤；id 稳定为 dexec:<key>（前端按 id 做增量合并）", () => {
		const events = deliveryExecutionTaskEvents(exec());
		const items = (events[0]!.data as { items: Array<{ id: string; title: string; status: string }> }).items;
		expect(items.map((i) => i.id)).toEqual(["dexec:generate", "dexec:timeline", "dexec:render"]);
		expect(items.map((i) => i.status)).toEqual(["done", "running", "pending"]);
	});

	it("全部状态落在前端词表内（越界值前端会按 pending 渲染 ⇒ 静默失效）", () => {
		const states = ["running", "completed", "needs_repair", "awaiting_user"];
		const statuses = ["pending", "running", "done", "failed"];
		for (const state of states) {
			for (const status of statuses) {
				const mapped = deliveryExecutionTaskStatus(status, state);
				expect(FRONTEND_STATUSES as readonly string[]).toContain(mapped);
			}
		}
		// 同样对整条事件链断言（防映射表被绕过）
		const events = deliveryExecutionTaskEvents(
			exec({
				state: "needs_repair",
				steps: [
					{ key: "generate", status: "done" },
					{ key: "timeline", status: "failed", detail: "上游欠费" },
					{ key: "render", status: "pending" },
				],
			}),
		);
		const items = (events[0]!.data as { items: Array<{ status: string }> }).items;
		for (const item of items) {
			expect(FRONTEND_STATUSES as readonly string[]).toContain(item.status);
		}
	});

	it("失败步骤带 errorHint（前端据此显示失败原因）", () => {
		const events = deliveryExecutionTaskEvents(
			exec({ state: "needs_repair", steps: [{ key: "generate", status: "failed", detail: "上游欠费" }] }),
		);
		const items = (events[0]!.data as { items: Array<{ errorHint?: string }> }).items;
		expect(items[0]!.errorHint).toBe("上游欠费");
	});

	it("无步骤 ⇒ 不产事件（不投空卡片）", () => {
		expect(deliveryExecutionTaskEvents(exec({ steps: [] }))).toHaveLength(0);
	});

	it("未知步骤键 ⇒ 标题回落到键名（不显示 undefined）", () => {
		const events = deliveryExecutionTaskEvents(exec({ steps: [{ key: "audio_mix", status: "pending" }] }));
		const items = (events[0]!.data as { items: Array<{ id: string; title: string }> }).items;
		expect(items[0]!.title).toBe("audio_mix");
	});
});
