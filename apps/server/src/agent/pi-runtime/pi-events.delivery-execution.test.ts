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

/**
 * 前端 `TaskItemStatus` 的权威词表（apps/web/src/components/agent/agentTaskProgress.ts）。
 *
 * ⭐ G-5 新增 `awaiting_action`（**非终态**）：「系统零动作、等用户手动处理」。
 *   与**终态**的 `needs_user`（「已交回、等你点选」）是两种不同语义，不可混用。
 */
const FRONTEND_STATUSES = [
	"pending",
	"running",
	"retrying",
	"awaiting_action",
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

// ============================================================================================
// G-5（2026-12-13）：`needs_repair` 的两种形态 —— 诚实投影
// 规格：2026-12-13-delivery-honest-retry-status-design.md §4.2 / §4.4
//
// ⭐ 背景：`needs_repair` 有**两种**截然不同的形态，此前被压成同一个标签：
//   ① 该失败步**存在** autoEligible 动作（timeline / trim / render）⇒ 系统真会自动重试
//      ⇒ `retrying`（既有，**非终态**）—— 正确；
//   ② 该失败步**零** autoEligible 动作（`generate`：唯一候选 `resubmit_generate` 的
//      `autoEligible = false` ⇒ **新增付费**）⇒ S-13 规定 A2 **域外不动作**
//      ⇒ 系统此刻**什么都没在重试** ⇒ 投 `retrying` 是**假信号**（用户干等，且等不到）
//      ⇒ 必须诚实投影为 `awaiting_action`（**非终态**：系统不动，等用户手动处理）。
//
// ⭐ 判据口径：`repairActionsForStep()`（shared，与 `decideRepair` 第 7 步**同一份**动作清单
//   + 同一个 `autoEligible` 标志）⇒ **不硬编码步名列表**（对齐 `delivery-runner.service.ts:418`
//   的既有口径唯一纪律）。
//
// ⚠️ 本组**不改动**上方既有用例：
//   - 「`needs_repair` ⇒ ≠ `needs_user`」回归锁（`needs_user` 是**终态** ⇒ 用户以为已结束）；
//   - 「缺省步键 ⇒ 保守 `retrying`」（未知步键不得被误判成「等用户」）。
// ============================================================================================
describe("G-5 · needs_repair 两种形态的诚实投影", () => {
	it("D-1 ⭐ needs_repair + generate 步（零 autoEligible）⇒ awaiting_action（系统零动作，等用户手动处理）", () => {
		// ⚠️ 打在**接线层**（真实 task_list 帧产出路径），而非只测纯函数
		const events = deliveryExecutionTaskEvents(
			exec({ state: "needs_repair", steps: [{ key: "generate", status: "failed", detail: "镜头节点生成失败:v1" }] }),
		);
		const items = (events[0]!.data as { items: Array<{ id: string; status: string }> }).items;
		expect(items[0]!.status).toBe("awaiting_action");
	});

	it("D-1b 纯函数层双通道互证：第三参给出 generate ⇒ awaiting_action", () => {
		expect(deliveryExecutionTaskStatus("failed", "needs_repair", "generate")).toBe("awaiting_action");
	});

	it("D-2 needs_repair + render 步（有 autoEligible）⇒ retrying（既有行为不变）", () => {
		const events = deliveryExecutionTaskEvents(
			exec({ state: "needs_repair", steps: [{ key: "render", status: "failed", detail: "渲染失败" }] }),
		);
		const items = (events[0]!.data as { items: Array<{ status: string }> }).items;
		expect(items[0]!.status).toBe("retrying");
	});

	it("D-3 needs_repair + timeline / trim 步（有 autoEligible）⇒ retrying", () => {
		for (const key of ["timeline", "trim"]) {
			const events = deliveryExecutionTaskEvents(
				exec({ state: "needs_repair", steps: [{ key, status: "failed", detail: "失败" }] }),
			);
			const items = (events[0]!.data as { items: Array<{ status: string }> }).items;
			expect(items[0]!.status).toBe("retrying");
		}
	});

	it("D-3b 未知步键 + needs_repair ⇒ 保守 retrying（不得误判成「等用户」）", () => {
		const events = deliveryExecutionTaskEvents(
			exec({ state: "needs_repair", steps: [{ key: "audio_mix", status: "failed", detail: "失败" }] }),
		);
		const items = (events[0]!.data as { items: Array<{ status: string }> }).items;
		expect(items[0]!.status).toBe("retrying");
	});

	it("D-3c awaiting_action 落在前端既有词表内（越界值前端按 pending 渲染 ⇒ 静默退化）", () => {
		const events = deliveryExecutionTaskEvents(
			exec({ state: "needs_repair", steps: [{ key: "generate", status: "failed" }] }),
		);
		const items = (events[0]!.data as { items: Array<{ status: string }> }).items;
		expect(FRONTEND_STATUSES as readonly string[]).toContain(items[0]!.status);
	});
});
