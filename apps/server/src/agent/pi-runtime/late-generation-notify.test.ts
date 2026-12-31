/**
 * 回合外生成终态通报扫描测试（2026-10-18 上游对齐）。
 * 覆盖：过滤（agentTurnNotified / 无目标 / 无线程）、通报成功落标记、
 * suppressed 也落标记（防重发）、瞬时失败不落标记（下轮重试）。
 */
import { describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import {
	buildNotifyPayload,
	notifyLateGenerationTerminals,
	piLateNotifyEnabled,
	type LateNotifyPrisma,
} from "./late-generation-notify";

function makePrisma(records: Array<Record<string, unknown>>, threads: Record<string, string> = {}) {
	const updated: string[] = [];
	const prisma = {
		generationRecord: {
			findMany: async () => records,
			update: async ({ where }: { where: { id: string } }) => {
				updated.push(where.id);
				return {};
			},
		},
		agentThread: {
			findFirst: async ({ where }: { where: { sessionId: string } }) =>
				threads[where.sessionId] ? { id: threads[where.sessionId] } : null,
		},
	} as unknown as LateNotifyPrisma & { updated: string[] };
	return { prisma: prisma as LateNotifyPrisma, updated };
}

/**
 * ⭐ **有状态 fake prisma**（缺口① 修复用）：让 mock 如实执行
 *  - `where.metadata.not/contains` 过滤（L1 两段查询的真实语义）；
 *  - `update` 写回 store 并刷新 `updatedAt`（模拟 prisma `@updatedAt`）；
 *  - 下一轮 `findMany` 能读到上一轮写回的 metadata。
 *
 * 缺了「写回 store」这一条 ⇒ 计数永远读回初始值 ⇒ 测不出「计数是否持久化」，
 * 正是本文件头「运行层失守」同族陷阱（mock 绕开 ⇒ 假绿）。
 */
function makeStatefulPrisma(records: Array<Record<string, unknown>>, threads: Record<string, string> = {}) {
	const nowIso = () => new Date().toISOString();
	const store = new Map<string, Record<string, unknown>>();
	for (const r of records) {
		store.set(String(r.id), { updatedAt: nowIso(), ...r });
	}
	const updated: string[] = [];
	const writes: Array<Record<string, unknown>> = [];
	const prisma = {
		generationRecord: {
			findMany: async (args: { where?: Record<string, any>; take?: number }) => {
				const w = args.where ?? {};
				let out = [...store.values()];
				if (w.metadata?.not?.contains) out = out.filter((r) => !String(r.metadata).includes(w.metadata.not.contains));
				if (w.metadata?.contains) out = out.filter((r) => String(r.metadata).includes(w.metadata.contains));
				if (w.status?.in) out = out.filter((r) => w.status.in.includes(String(r.status)));
				if (w.sessionId?.not === null) out = out.filter((r) => r.sessionId != null);
				if (w.nodeId?.not === null) out = out.filter((r) => r.nodeId != null);
				if (w.updatedAt?.gte) {
					const gte = new Date(w.updatedAt.gte).getTime();
					out = out.filter((r) => new Date(String(r.updatedAt)).getTime() >= gte);
				}
				out.sort((a, b) => new Date(String(a.updatedAt)).getTime() - new Date(String(b.updatedAt)).getTime());
				return args.take ? out.slice(0, args.take) : out;
			},
			update: async ({ where, data }: { where: { id: string }; data: { metadata: string } }) => {
				updated.push(where.id);
				const meta = JSON.parse(data.metadata) as Record<string, unknown>;
				writes.push(meta);
				const cur = store.get(where.id);
				if (cur) store.set(where.id, { ...cur, metadata: data.metadata, updatedAt: nowIso() });
				return {};
			},
		},
		agentThread: {
			findFirst: async ({ where }: { where: { sessionId: string } }) =>
				threads[where.sessionId] ? { id: threads[where.sessionId] } : null,
		},
	} as unknown as LateNotifyPrisma;
	return { prisma, updated, writes, store };
}

const silentLogger = { warn: () => undefined, log: () => undefined };

// P0（2026-12-31）：回合外终态通报此前只带产品译文 userMessage，模型看不到 metadata.errorRaw，
// 被误译的「一次只能生成 1 张」带偏（生产会话 ccb2e2e1798655581998）。判据打在 buildNotifyPayload。
describe("buildNotifyPayload · providerSnippet（P0，2026-12-31）", () => {
	const failedRec = { id: "rec-1", type: "image", status: "failed", url: null, nodeId: "node-1" };

	it("failed + metadata.errorRaw → 携带脱敏后的 providerSnippet（sk-/Bearer 被遮蔽）", () => {
		const payload = buildNotifyPayload(failedRec, {
			userMessage: "参考图/素材的外链在上游无法下载，请把该图片上传或转存到平台后再重试；与画幅、张数无关",
			errorRaw:
				'Image API 400: {"error":{"message":"media URL could not be downloaded","type":"invalid_request"}} Authorization: Bearer sk-live-secret12345',
		});
		expect(payload.providerSnippet).toContain("media URL could not be downloaded");
		expect(payload.providerSnippet).not.toContain("sk-live-secret12345");
		expect(payload.providerSnippet).not.toMatch(/Bearer\s+sk-/);
	});

	it("errorRaw 超长 → 截断到 512 字符上限（标 truncated）", () => {
		const payload = buildNotifyPayload(failedRec, { userMessage: "x", errorRaw: "e".repeat(4000) });
		expect(payload.providerSnippet).toBeDefined();
		expect((payload.providerSnippet ?? "").length).toBeLessThan(600);
		expect(payload.providerSnippet).toContain("truncated");
	});

	it("completed / cancelled / 无 errorRaw → 不产出 providerSnippet", () => {
		expect(
			buildNotifyPayload(
				{ ...failedRec, status: "completed", url: "https://x/a.png" },
				{ errorRaw: "should-not-leak" },
			),
		).not.toHaveProperty("providerSnippet");
		expect(
			buildNotifyPayload(failedRec, { errorCode: "cancelled", userMessage: "已取消", errorRaw: "已取消" }),
		).not.toHaveProperty("providerSnippet");
		expect(buildNotifyPayload(failedRec, { userMessage: "生成失败" })).not.toHaveProperty("providerSnippet");
	});
});

function rec(overrides: Record<string, unknown> = {}) {
	return {
		id: "rec-1",
		type: "video",
		status: "completed",
		url: "https://x/v.mp4",
		sessionId: "canvas-1",
		nodeId: "node-1",
		metadata: JSON.stringify({ userMessage: "生成超时" }),
		...overrides,
	};
}

describe("notifyLateGenerationTerminals", () => {
	it("正常通报：有画布会话 + 有 agent 线程 → notifyGeneration + 落 delivered 标记", async () => {
		const { prisma, updated } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const sent: Array<{ sessionId: string; payload: Record<string, unknown> }> = [];
		const client = {
			notifyGeneration: async (sessionId: string, payload: Record<string, unknown>) => {
				sent.push({ sessionId, payload });
				return { delivered: true };
			},
		};
		const handled = await notifyLateGenerationTerminals(prisma, client, silentLogger);
		expect(handled).toBe(1);
		expect(updated).toEqual(["rec-1"]);
		expect(sent).toHaveLength(1);
		expect(sent[0].sessionId).toBe("canvas-1:main");
		expect(sent[0].payload).toMatchObject({ nodeId: "node-1", status: "completed", kind: "视频", url: "https://x/v.mp4" });
	});

	it("delivered:true → onDelivered 收到线程 id（P0-A 投影记账者派发点）", async () => {
		const { prisma } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const client = { notifyGeneration: async () => ({ delivered: true }) };
		const delivered: string[] = [];
		await notifyLateGenerationTerminals(prisma, client, silentLogger, {
			onDelivered: (threadId) => delivered.push(threadId),
		});
		expect(delivered).toEqual(["canvas-1:main"]);
	});

	it("delivered:false（抑制）→ onDelivered 不派发", async () => {
		const { prisma } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const client = { notifyGeneration: async () => ({ delivered: false, reason: "tool-wait-active" }) };
		const delivered: string[] = [];
		await notifyLateGenerationTerminals(prisma, client, silentLogger, {
			onDelivered: (threadId) => delivered.push(threadId),
		});
		expect(delivered).toEqual([]);
	});

	// ── 2026-11-03 Layer 3（蓝老虎复测）：订阅先于触发 ──────────────────────────
	//
	// runtime 在 notify-generation handler 内同步 drain 开简报轮，agent_start 在
	// 响应返回前就发出 ⇒ 后置订阅（onDelivered）必然错过（from=now 语义）⇒
	// 因果围栏静默丢整轮。修复：onBeforeNotify 在 notify 之前被 await。

	it("⚠️ onBeforeNotify 必须在 notifyGeneration 之前被 await（时序即正确性）", async () => {
		const { prisma } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const order: string[] = [];
		const client = {
			notifyGeneration: async () => {
				order.push("notify");
				return { delivered: true };
			},
		};
		await notifyLateGenerationTerminals(prisma, client, silentLogger, {
			onBeforeNotify: async (threadId) => {
				expect(threadId).toBe("canvas-1:main");
				order.push("arm");
			},
		});
		// 旧代码（无 onBeforeNotify）此断言红：order 只有 ["notify"]。
		expect(order).toEqual(["arm", "notify"]);
	});

	it("onBeforeNotify 抛错 → fail-open：通报照发（不阻塞主链路）", async () => {
		const { prisma } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const warnings: string[] = [];
		let notified = false;
		const client = {
			notifyGeneration: async () => {
				notified = true;
				return { delivered: true };
			},
		};
		const handled = await notifyLateGenerationTerminals(
			prisma,
			client,
			{ warn: (m: string) => warnings.push(m), log: () => undefined },
			{
				onBeforeNotify: async () => {
					throw new Error("arm failed");
				},
			},
		);
		expect(notified).toBe(true);
		expect(handled).toBe(1);
		expect(warnings.some((m) => m.includes("投影订阅预挂失败"))).toBe(true);
	});

	it("已被通报过（agentTurnNotified 在 metadata）→ 跳过不重发", async () => {
		const { prisma } = makePrisma([rec({ metadata: JSON.stringify({ agentTurnNotified: "delivered" }) })]);
		const client = {
			notifyGeneration: async () => {
				throw new Error("should not be called");
			},
		};
		expect(await notifyLateGenerationTerminals(prisma, client, silentLogger)).toBe(0);
	});

	it("无 nodeId → 落 no-target 标记（不通报，防重扫）", async () => {
		const { prisma, updated } = makePrisma([rec({ nodeId: null })]);
		const client = {
			notifyGeneration: async () => {
				throw new Error("should not be called");
			},
		};
		expect(await notifyLateGenerationTerminals(prisma, client, silentLogger)).toBe(1);
		expect(updated).toEqual(["rec-1"]);
	});

	it("无 agent 线程 → 落 no-thread 标记（画布从未开过对话，通报无人消费）", async () => {
		const { prisma, updated } = makePrisma([rec()], {});
		const client = {
			notifyGeneration: async () => {
				throw new Error("should not be called");
			},
		};
		expect(await notifyLateGenerationTerminals(prisma, client, silentLogger)).toBe(1);
		expect(updated).toEqual(["rec-1"]);
	});

	it("notifyGeneration 返回 delivered:false（工具仍在等）→ 也落标记（防重发）", async () => {
		const { prisma, updated } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const client = {
			notifyGeneration: async () => ({ delivered: false, reason: "tool-wait-active" }),
		};
		expect(await notifyLateGenerationTerminals(prisma, client, silentLogger)).toBe(1);
		expect(updated).toEqual(["rec-1"]);
	});

	it("notifyGeneration 抛错 → 不落 agentTurnNotified 标记（下一轮巡检重试），但推进 attempts 计数", async () => {
		const { prisma, updated, writes } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		const client = {
			notifyGeneration: async () => {
				throw new Error("ECONNREFUSED");
			},
		};
		expect(await notifyLateGenerationTerminals(prisma, client, silentLogger)).toBe(0);
		// 计数推进会写一次库（缺口① 修复：否则下一轮读回 undefined ⇒ 计数归零 ⇒ 无限重试）
		expect(updated).toEqual(["rec-1"]);
		expect(writes[0].agentTurnNotifyAttempts).toBe(1);
		// ⛔ 但绝不落 agentTurnNotified —— 那是「已处理」的终态标记，落了就再也不重试了
		expect(writes[0].agentTurnNotified).toBeUndefined();
	});

	it("piLateNotifyEnabled：PI_RUNTIME_URL 缺省 / MODE=off → false", () => {
		const prevUrl = process.env.PI_RUNTIME_URL;
		const prevMode = process.env.PI_RUNTIME_MODE;
		try {
			delete process.env.PI_RUNTIME_URL;
			expect(piLateNotifyEnabled()).toBe(false);
			process.env.PI_RUNTIME_URL = "http://x";
			expect(piLateNotifyEnabled()).toBe(true);
			process.env.PI_RUNTIME_MODE = "off";
			expect(piLateNotifyEnabled()).toBe(false);
		} finally {
			if (prevUrl === undefined) delete process.env.PI_RUNTIME_URL;
			else process.env.PI_RUNTIME_URL = prevUrl;
			if (prevMode === undefined) delete process.env.PI_RUNTIME_MODE;
			else process.env.PI_RUNTIME_MODE = prevMode;
		}
	});
});

// ── 2026-10-21：补上「查询参数」与「失败降级」两处防线 ─────────────────────
//
// 【本 bug 的根因链】查了 DB 里不存在的 `GenerationRecord.updatedAt` ⇒ 每 5min 刷屏。
// 两层旧防线都没抓到它：
//   1. 类型层：`LateNotifyPrisma` 是**手写**接口 ⇒ 字段名不受 prisma 真类型约束；
//   2. 运行层：测试的 mock `findMany: async () => records` **整个绕开查询参数**。
// ⇒ 新增：① 断言**查询参数本身**（把绕开的部分补回来）；② 扫描失败降级不刷屏。
// 类型层防线已由「`LateNotifyPrisma` 改为 prisma 类型派生」在 tsc 阶段承担。

describe("查询参数（把 mock 绕开的部分补回来）", () => {
	it("where 按 updatedAt 取最近窗口的终态记录（不是 createdAt）", async () => {
		const captured: Array<Record<string, unknown>> = [];
		const prisma = {
			generationRecord: {
				findMany: async (args: Record<string, unknown>) => {
					captured.push(args);
					return [];
				},
				update: async () => ({}),
			},
			agentThread: { findFirst: async () => null },
		} as unknown as LateNotifyPrisma;

		await notifyLateGenerationTerminals(prisma, { notifyGeneration: async () => ({ delivered: true }) }, silentLogger);

		expect(captured).toHaveLength(1);
		const args = captured[0];
		const where = args.where as Record<string, unknown>;
		// ⭐ 必须按 updatedAt（最后变更）取窗口 —— 语义是「最近进入终态」
		expect(where.updatedAt).toBeDefined();
		expect((where.updatedAt as { gte: Date }).gte).toBeInstanceOf(Date);
		// ⛔ 不得退化成 createdAt：会漏扫「早创建晚完成」的记录（破坏 reaper 核心保证）
		expect(where.createdAt).toBeUndefined();
		// 排序同理：按最后变更升序 ⇒ 最早进入终态的先通报
		expect(args.orderBy).toEqual({ updatedAt: "asc" });
		// 其余过滤条件保持
		expect(where.status).toEqual({ in: ["completed", "failed"] });
		expect(where.sessionId).toEqual({ not: null });
	});

	it("⚠️ 类型层防线：查询参数类型必须受 prisma 真类型约束", () => {
		// 这一行是**编译期**断言：`args` 的类型来自 `Prisma.GenerationRecordFindManyArgs`
		// ⇒ 若有人再写一个 DB 里不存在的列名，tsc 直接报错（不是生产刷屏）。
		// 运行时用一条合法参数证明链路通。
		const args: Prisma.GenerationRecordFindManyArgs = {
			where: { updatedAt: { gte: new Date() } },
			orderBy: { updatedAt: "asc" },
			select: { id: true },
		};
		expect(args.where).toBeDefined();
		expect(args.orderBy).toEqual({ updatedAt: "asc" });
	});
});

describe("扫描失败降级（不刷屏）", () => {
	it("findMany 抛错 ⇒ 返回 0 + 告警一次（不抛出、不崩 reaper）", async () => {
		const warnings: string[] = [];
		const prisma = {
			generationRecord: {
				findMany: async () => {
					throw new Error("Invalid `prisma.generationRecord.findMany()` invocation");
				},
				update: async () => ({}),
			},
			agentThread: { findFirst: async () => null },
		} as unknown as LateNotifyPrisma;

		const handled = await notifyLateGenerationTerminals(
			prisma,
			{ notifyGeneration: async () => ({ delivered: true }) },
			{ warn: (m: string) => warnings.push(m), log: () => undefined },
		);
		expect(handled).toBe(0);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("late_generation_scan_failed");
	});

	it("⚠️ agentThread.findFirst 抛错（字段名写错等）→ 不落 no-thread 标记、下轮重试", async () => {
		// 回归 2026-11-02 黑章鱼事件根因：此前 findFirst 的 select 误用不存在的
		// `threadId` 列 ⇒ Prisma 抛校验错，被 `.catch(() => null)` 吞掉 ⇒ 每条记录被
		// 永久标 no-thread（durable 去重键），完成通知永远不送达。
		// 修复后：查询报错 ≠ 无线程，应 warn + 本记录不落标记（下轮巡检重试）。
		const warnings: string[] = [];
		const updated: string[] = [];
		const prisma = {
			generationRecord: {
				findMany: async () => [rec()],
				update: async ({ where }: { where: { id: string } }) => {
					updated.push(where.id);
					return {};
				},
			},
			agentThread: {
				findFirst: async () => {
					throw new Error("Invalid `prisma.agentThread.findFirst()` invocation: unknown field `threadId`");
				},
			},
		} as unknown as LateNotifyPrisma;

		const client = {
			notifyGeneration: async () => {
				throw new Error("should not be called");
			},
		};

		const handled = await notifyLateGenerationTerminals(
			prisma,
			client,
			{ warn: (m: string) => warnings.push(m), log: () => undefined },
		);
		// 本记录未标记 ⇒ 不计入 handled，下轮重扫
		expect(handled).toBe(0);
		// 关键：绝不能误标 no-thread（那会永久丢掉这条完成通知）
		expect(updated).toEqual([]);
		expect(warnings.some((m) => m.includes("查询 agent 线程失败"))).toBe(true);
	});

	it("正常通报：findFirst 用真实字段 id 解析线程（非 threadId 列）", async () => {
		// 直接锁定修复点：线程查回的字段是 `id`，notifyGeneration 收到的 threadId 应等于该 id。
		const { prisma, updated } = makePrisma([rec()], { "canvas-1": "canvas-1:main" });
		const sent: Array<{ sessionId: string; payload: Record<string, unknown> }> = [];
		const client = {
			notifyGeneration: async (sessionId: string, payload: Record<string, unknown>) => {
				sent.push({ sessionId, payload });
				return { delivered: true };
			},
		};
		const handled = await notifyLateGenerationTerminals(prisma, client, silentLogger);
		expect(handled).toBe(1);
		expect(updated).toEqual(["rec-1"]);
		expect(sent).toHaveLength(1);
		// 此处 sessionId 实为 thread.id（即 canvas-1:main）
		expect(sent[0].sessionId).toBe("canvas-1:main");
		expect(sent[0].payload).toMatchObject({ nodeId: "node-1", status: "completed", kind: "视频", url: "https://x/v.mp4" });
	});
});

// ── 2026-11-04 cancelled 一等公民化（规格 generation-terminal-projection §5.4）──
//
// 取消记录的 record.status 也是 'failed'（结算词汇表不扩），靠 metadata.errorCode
// 区分。此前被硬映射成 failed 通报「生成失败」——用户自己的取消被当故障播报
// （2026-11-04 刷屏事故推手之一）。

describe("notifyLateGenerationTerminals —— cancelled 通报", () => {
	it("errorCode=cancelled 记录 → status='cancelled' + refundedPoints 透传，不再谎报 failed", async () => {
		const { prisma } = makePrisma([
			rec({
				status: "failed",
				metadata: JSON.stringify({
					errorCode: "cancelled",
					refundedPoints: 33,
					userMessage: "已取消",
				}),
			}),
		], { "canvas-1": "canvas-1:main" });
		const sent: Array<Record<string, unknown>> = [];
		const client = {
			notifyGeneration: async (_sessionId: string, payload: Record<string, unknown>) => {
				sent.push(payload);
				return { delivered: true };
			},
		};
		await notifyLateGenerationTerminals(prisma, client, silentLogger);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			nodeId: "node-1",
			status: "cancelled",
			refundedPoints: 33,
		});
	});

	it("errorCode=cancelled 且无退分 → status='cancelled' 无 refundedPoints 键", async () => {
		const { prisma } = makePrisma([
			rec({ status: "failed", metadata: JSON.stringify({ errorCode: "cancelled" }) }),
		], { "canvas-1": "canvas-1:main" });
		const sent: Array<Record<string, unknown>> = [];
		const client = {
			notifyGeneration: async (_sessionId: string, payload: Record<string, unknown>) => {
				sent.push(payload);
				return { delivered: true };
			},
		};
		await notifyLateGenerationTerminals(prisma, client, silentLogger);
		expect(sent[0].status).toBe("cancelled");
		expect(sent[0]).not.toHaveProperty("refundedPoints");
	});

	it("非 cancelled 失败仍通报 failed（行为保留）", async () => {
		const { prisma } = makePrisma([
			rec({ status: "failed", metadata: JSON.stringify({ errorCode: "upstream_timeout", userMessage: "上游超时" }) }),
		], { "canvas-1": "canvas-1:main" });
		const sent: Array<Record<string, unknown>> = [];
		const client = {
			notifyGeneration: async (_sessionId: string, payload: Record<string, unknown>) => {
				sent.push(payload);
				return { delivered: true };
			},
		};
		await notifyLateGenerationTerminals(prisma, client, silentLogger);
		expect(sent[0].status).toBe("failed");
	});
});

// ── 2026-11-29 L1 store-and-forward + L3 封顶（spec 2026-11-29-late-notify-store-forward）──
import {
	notifyPendingForSession,
	LATE_NOTIFY_MAX_ATTEMPTS,
} from "./late-generation-notify";

describe("notifyPendingForSession（L1 deferred push）", () => {
	it("pending 判定矩阵：unset / undeliverable:* 可补投；delivered / suppressed / no-target 跳过", async () => {
		const records = [
			rec({ id: "r-unset", metadata: JSON.stringify({}) }),
			rec({ id: "r-undeliv", metadata: JSON.stringify({ agentTurnNotified: "undeliverable:session-gone" }) }),
			rec({ id: "r-delivered", metadata: JSON.stringify({ agentTurnNotified: "delivered" }) }),
			rec({ id: "r-suppressed", metadata: JSON.stringify({ agentTurnNotified: "suppressed:tool-wait-active" }) }),
			rec({ id: "r-notarget", metadata: JSON.stringify({ agentTurnNotified: "no-target" }) }),
		];
		const { prisma, updated } = makePrisma(records);
		const sent: string[] = [];
		const client = { notifyGeneration: async (_s: string, p: { recordId?: string }) => { sent.push(p.recordId!); return { delivered: true }; } };
		const n = await notifyPendingForSession(prisma, client, silentLogger, "canvas-1", { threadId: "canvas-1:main" });
		expect(n).toBe(2);
		expect(sent.sort()).toEqual(["r-undeliv", "r-unset"]);
		expect(updated.sort()).toEqual(["r-undeliv", "r-unset"]);
	});

	it("投递链与 reaper 同形：onBeforeNotify 先于 notify，delivered 后 onDelivered 派发", async () => {
		const { prisma } = makePrisma([rec()]);
		const order: string[] = [];
		const client = { notifyGeneration: async () => { order.push("notify"); return { delivered: true }; } };
		await notifyPendingForSession(prisma, client, silentLogger, "canvas-1", {
			threadId: "canvas-1:main",
			onBeforeNotify: async () => { order.push("arm"); },
			onDelivered: () => { order.push("project"); },
		});
		expect(order).toEqual(["arm", "notify", "project"]);
	});

	it("投递抛错 → 不落 marker（下一轮 turn 再试），不计 handled", async () => {
		const { prisma, updated } = makePrisma([rec({ metadata: JSON.stringify({ agentTurnNotified: "undeliverable:session-gone" }) })]);
		const client = { notifyGeneration: async () => { throw new Error("session not found: x"); } };
		const n = await notifyPendingForSession(prisma, client, silentLogger, "canvas-1", { threadId: "canvas-1:main" });
		expect(n).toBe(0);
		expect(updated).toEqual([]);
	});

	it("无 threadId → 按 sessionId findFirst 兜底；无线程 → 0 且零写入", async () => {
		const { prisma, updated } = makePrisma([rec()], {});
		const client = { notifyGeneration: async () => ({ delivered: true }) };
		const n = await notifyPendingForSession(prisma, client, silentLogger, "canvas-1");
		expect(n).toBe(0);
		expect(updated).toEqual([]);
	});
});

describe("notifyLateGenerationTerminals —— L3 重试封顶", () => {
	function clientThatThrows() {
		return { notifyGeneration: async () => { throw new Error("session not found: canvas-1:main"); } };
	}

	it("未到封顶：失败推进 attempts 计数但**不**落 agentTurnNotified（下轮重试 + L1 兜底不被打破）", async () => {
		const { prisma, updated, writes } = makeStatefulPrisma([
			rec({ metadata: JSON.stringify({ agentTurnNotifyAttempts: LATE_NOTIFY_MAX_ATTEMPTS - 2 }) }),
		], { "canvas-1": "canvas-1:main" });
		const handled = await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		expect(handled).toBe(0);
		// 计数推进必须落一次库（否则下一轮读回 undefined ⇒ 计数归零 ⇒ 无限重试）
		expect(updated).toEqual(["rec-1"]);
		expect(writes[0].agentTurnNotifyAttempts).toBe(LATE_NOTIFY_MAX_ATTEMPTS - 1);
		// ⛔ 绝不能落 agentTurnNotified：那会让 L1 pending 判定跳过本记录 ⇒ 补投兜底被打破
		expect(writes[0].agentTurnNotified).toBeUndefined();
	});

	it("达到封顶：落 undeliverable:session-gone（L1 仍视为 pending）", async () => {
		const { prisma, updated } = makePrisma([
			rec({ metadata: JSON.stringify({ agentTurnNotifyAttempts: LATE_NOTIFY_MAX_ATTEMPTS - 1 }) }),
		], { "canvas-1": "canvas-1:main" });
		const handled = await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		expect(handled).toBe(1);
		expect(updated).toEqual(["rec-1"]);
	});

	it("undeliverable 标记后 reaper 不再重试（marker 短路），L1 视角仍 pending", async () => {
		const { prisma } = makePrisma([
			rec({ metadata: JSON.stringify({ agentTurnNotified: "undeliverable:session-gone" }) }),
		], { "canvas-1": "canvas-1:main" });
		const client = { notifyGeneration: async () => ({ delivered: true }) };
		let called = 0;
		const spy = { notifyGeneration: async (...a: unknown[]) => { called += 1; return client.notifyGeneration(a[0] as string, a[1] as never); } };
		const handled = await notifyLateGenerationTerminals(prisma, spy, silentLogger);
		expect(handled).toBe(0);
		expect(called).toBe(0);
		const pendingStill = await notifyPendingForSession(prisma, spy, silentLogger, "canvas-1", { threadId: "canvas-1:main" });
		expect(pendingStill).toBe(1);
		expect(called).toBe(1);
	});
});

// ── 缺口①：L3 封顶计数未持久化 ⇒ 封顶永不可达 ⇒ 无限重试 ────────────────────
//
// 【生产实证 2026-12-08】真实用户 video 记录 `cmxewf0e90044mk01lh1jxyd2`
// 连续 6 次投递失败，日志**每次都写「第 1 次，下轮重试」**
// ⇒ `nextAttemptCount` 恒返回 1 ⇒ `LATE_NOTIFY_MAX_ATTEMPTS` 的封顶分支
// 永不可达 ⇒ 该记录被无限重试（reaper 每 5min 一轮，永不停止、永不落终态标记）。
//
// 【根因】catch 分支「未到封顶」只 warn **不写库** ⇒ 下一轮读回
// `meta.agentTurnNotifyAttempts === undefined` ⇒ 计数归零 ⇒ 永远差一次到封顶。
//
// 【修法要点】推进计数时**只写 attempts，不写 `agentTurnNotified`**——
// 后者是 L1 pending 判定的键（`isBriefPendingOutcome` 只认 `undeliverable:` 前缀
// 为 pending），一旦写成别的值，L1 补投兜底就会跳过本记录 ⇒ 简报永久失联。

describe("缺口① —— L3 封顶计数必须持久化（否则无限重试）", () => {
	function clientThatThrows() {
		return { notifyGeneration: async () => { throw new Error("session not found: canvas-1:main"); } };
	}

	it("投递失败必须把 attempts 写进 metadata（否则下一轮读回 undefined，计数归零）", async () => {
		const { prisma, writes } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		expect(writes).toHaveLength(1);
		expect(writes[0].agentTurnNotifyAttempts).toBe(1);
	});

	it("连续失败时计数逐轮递增（下一轮必须读到上一轮写回的值）", async () => {
		const { prisma, writes } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		for (let i = 0; i < 3; i++) {
			await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		}
		expect(writes.map((w) => w.agentTurnNotifyAttempts)).toEqual([1, 2, 3]);
	});

	it("⚠️ 第 6 次失败落 undeliverable:session-gone ⇒ 封顶真正可达（改前永不可达）", async () => {
		const { prisma, writes } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		for (let i = 0; i < LATE_NOTIFY_MAX_ATTEMPTS; i++) {
			await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		}
		// 前 5 次：只推进计数，不落终态 marker
		expect(writes.slice(0, LATE_NOTIFY_MAX_ATTEMPTS - 1).every((w) => w.agentTurnNotified === undefined)).toBe(true);
		expect(writes.map((w) => w.agentTurnNotifyAttempts)).toEqual([1, 2, 3, 4, 5, 6]);
		// 第 6 次：封顶 marker 落下，计数一并持久化
		const last = writes[writes.length - 1];
		expect(last.agentTurnNotified).toBe("undeliverable:session-gone");
		expect(last.agentTurnNotifyAttempts).toBe(LATE_NOTIFY_MAX_ATTEMPTS);
	});

	it("⛔ attempts 落库不得写 agentTurnNotified（L1 补投兜底不能被打破）", async () => {
		const { prisma, writes } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		expect(writes[0].agentTurnNotified).toBeUndefined();
		expect(JSON.stringify(writes[0])).not.toContain("agentTurnNotified");
	});

	it("⚠️ 只带 attempts 标记的记录，L1 视角仍是 pending ⇒ 会话复活后必被补投", async () => {
		const { prisma } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger); // 落 attempts=1
		const sent: string[] = [];
		const ok = {
			notifyGeneration: async (_s: string, p: { recordId?: string }) => {
				sent.push(String(p.recordId));
				return { delivered: true };
			},
		};
		const n = await notifyPendingForSession(prisma, ok, silentLogger, "canvas-1", { threadId: "canvas-1:main" });
		expect(n).toBe(1);
		expect(sent).toEqual(["rec-1"]);
	});

	it("封顶后 reaper 短路：第 7 轮不再调用 notifyGeneration（刷屏停止）", async () => {
		const { prisma } = makeStatefulPrisma([rec()], { "canvas-1": "canvas-1:main" });
		for (let i = 0; i < LATE_NOTIFY_MAX_ATTEMPTS; i++) {
			await notifyLateGenerationTerminals(prisma, clientThatThrows(), silentLogger);
		}
		let called = 0;
		const spy = { notifyGeneration: async () => { called += 1; return { delivered: true }; } };
		const handled = await notifyLateGenerationTerminals(prisma, spy, silentLogger);
		expect(handled).toBe(0);
		expect(called).toBe(0);
	});

	it("⛔ L1 补投路径不推进 attempts（两腿计数分离：L2 才封顶，L1 由用户 turn 驱动）", async () => {
		// 若 L1 也写 attempts ⇒ 用户在场的一次补投失败会把 L2 的封顶计数提前推满
		// ⇒ reaper 提前落 undeliverable ⇒ 反而少了一次 push 机会。
		const { prisma, writes } = makeStatefulPrisma([rec({ metadata: JSON.stringify({}) })], { "canvas-1": "canvas-1:main" });
		const boom = { notifyGeneration: async () => { throw new Error("session not found"); } };
		await notifyPendingForSession(prisma, boom, silentLogger, "canvas-1", { threadId: "canvas-1:main" });
		expect(writes).toEqual([]);
	});
});

describe("notifyPendingForSession —— 查询层过滤（页外 pending 可见性）", () => {
	it("⚠️ >10 条已通报挡在 asc 首页时，页外 pending 仍必达（2026-11-29 生产探针实证形态）", async () => {
		// 12 条 delivered + 1 条未标记；未标记者 updatedAt 最新 ⇒ asc 排在末尾、take:10 页外
		const delivered = Array.from({ length: 12 }, (_, i) =>
			rec({ id: `r-d${i}`, metadata: JSON.stringify({ agentTurnNotified: "delivered" }) }),
		);
		const pendingRec = rec({ id: "r-pending", metadata: JSON.stringify({}) });
		const all = [...delivered, pendingRec];
		const updated: string[] = [];
		// 这个 fake 如实执行 where.metadata 过滤与 take（mock prisma 绕开 where ⇒ 假绿教训）
		const prisma = {
			generationRecord: {
				findMany: async (args: { where: { metadata?: { not?: { contains?: string }; contains?: string } }; take: number }) => {
					let out = all;
					const m = args.where.metadata;
					if (m?.not?.contains) out = out.filter((r) => !String(r.metadata).includes(m.not!.contains!));
					if (m?.contains) out = out.filter((r) => String(r.metadata).includes(m.contains!));
					return out.slice(0, args.take);
				},
				update: async ({ where }: { where: { id: string } }) => {
					updated.push(where.id);
					return {};
				},
			},
			agentThread: { findFirst: async () => ({ id: "canvas-1:main" }) },
		} as unknown as LateNotifyPrisma;
		const client = { notifyGeneration: async () => ({ delivered: true }) };
		const n = await notifyPendingForSession(prisma, client, silentLogger, "canvas-1");
		expect(n).toBe(1);
		expect(updated).toEqual(["r-pending"]);
	});
});
