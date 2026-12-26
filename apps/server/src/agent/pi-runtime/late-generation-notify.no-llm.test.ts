/**
 * P1-a：限流/配额类失败**免 LLM**（走确定性系统事件）判据。
 *
 * 生产实证（2026-12-26，只读取证）：315 条回合外通报里 291 条是视频限流失败，
 * 每条各开一轮 LLM ⇒ 730 次调用、占该会话 prompt token 的 62.5%，并把文本模型
 * 日配额一并打穿。本文件钉住「这类失败不再开轮」。
 *
 * 判据：
 * - P1-1 全限流失败 ⇒ notifyGeneration 0 次、deliverSystemEvent N 次、marker 全为 system-event:<id>
 * - 非限流失败 / completed ⇒ 仍走 notifyGeneration（不得误伤）
 * - P1-4 flag 关闭 ⇒ 回退逐条 LLM 通报
 * - 缺省不传 deliverSystemEvent ⇒ 逐字节旧行为（零回归）
 */
import { afterEach, describe, expect, it } from "vitest";
import {
	isRateLimitedFailureReason,
	noLlmRateLimitedEnabled,
	notifyLateGenerationTerminals,
	type DeliverSystemEventPort,
	type LateNotifyClient,
	type LateNotifyPrisma,
} from "./late-generation-notify";

function makePrisma(records: Array<Record<string, unknown>>, threads: Record<string, string>) {
	const writes: Array<{ id: string; meta: Record<string, unknown> }> = [];
	const prisma = {
		generationRecord: {
			findMany: async () => records,
			update: async ({ where, data }: { where: { id: string }; data: { metadata: string } }) => {
				writes.push({ id: where.id, meta: JSON.parse(data.metadata) as Record<string, unknown> });
				return {};
			},
		},
		agentThread: {
			findFirst: async ({ where }: { where: { sessionId: string } }) =>
				threads[where.sessionId] ? { id: threads[where.sessionId] } : null,
		},
	} as unknown as LateNotifyPrisma;
	return { prisma, writes };
}

function makeClient() {
	const calls: unknown[] = [];
	const client: LateNotifyClient = {
		notifyGeneration: async (_threadId, payload) => {
			calls.push(payload);
			return { delivered: true };
		},
	};
	return { client, calls };
}

function makeDeliver() {
	const calls: Array<{ rec: { id: string }; threadId: string }> = [];
	const deliver: DeliverSystemEventPort = async ({ rec, threadId }) => {
		calls.push({ rec: { id: rec.id }, threadId });
		return { delivered: true };
	};
	return { deliver, calls };
}

const logger = { warn: () => undefined, log: () => undefined };

const RATE_LIMITED = "上游生成服务限流，请稍后重试";
const CONTENT_REJECTED = "内容审核未通过，请修改提示词";

function rec(id: string, status: string, userMessage?: string) {
	return {
		id,
		type: "video",
		status,
		url: status === "completed" ? `https://x/${id}.mp4` : null,
		sessionId: "s1",
		nodeId: `node-${id}`,
		metadata: userMessage ? JSON.stringify({ userMessage }) : null,
	};
}

afterEach(() => {
	delete process.env.PI_LATE_NOTIFY_NO_LLM_RATE_LIMITED;
});

describe("isRateLimitedFailureReason", () => {
	it("中文限流文案命中（parseQuotaFailure 的英文正则覆盖不到）", () => {
		expect(isRateLimitedFailureReason(RATE_LIMITED)).toBe(true);
		expect(isRateLimitedFailureReason("今日额度已用尽")).toBe(true);
		expect(isRateLimitedFailureReason("429 Too Many Requests")).toBe(true);
		expect(isRateLimitedFailureReason("used up today's text quota")).toBe(true);
	});

	it("非限流原因不命中；空值不命中", () => {
		expect(isRateLimitedFailureReason(CONTENT_REJECTED)).toBe(false);
		expect(isRateLimitedFailureReason(undefined)).toBe(false);
		expect(isRateLimitedFailureReason("")).toBe(false);
	});

	it("flag 默认 on，'false' 关闭", () => {
		expect(noLlmRateLimitedEnabled()).toBe(true);
		process.env.PI_LATE_NOTIFY_NO_LLM_RATE_LIMITED = "false";
		expect(noLlmRateLimitedEnabled()).toBe(false);
	});
});

describe("P1-a 限流失败免 LLM", () => {
	it("P1-1：3 条限流失败 ⇒ 0 次 notify、3 次确定性落库、marker 全为 system-event:<id>", async () => {
		const { prisma, writes } = makePrisma(
			[rec("r1", "failed", RATE_LIMITED), rec("r2", "failed", RATE_LIMITED), rec("r3", "failed", RATE_LIMITED)],
			{ s1: "t1" },
		);
		const { client, calls } = makeClient();
		const { deliver, calls: delivered } = makeDeliver();

		const handled = await notifyLateGenerationTerminals(prisma, client, logger, {
			deliverSystemEvent: deliver,
		});

		expect(handled).toBe(3);
		expect(calls).toHaveLength(0);
		expect(delivered.map((d) => d.rec.id).sort()).toEqual(["r1", "r2", "r3"]);
		expect(delivered.every((d) => d.threadId === "t1")).toBe(true);
		expect(writes.map((w) => w.meta.agentTurnNotified).sort()).toEqual([
			"system-event:r1",
			"system-event:r2",
			"system-event:r3",
		]);
	});

	it("非限流失败仍走 LLM 通报（不得误伤）", async () => {
		const { prisma } = makePrisma([rec("r1", "failed", CONTENT_REJECTED)], { s1: "t1" });
		const { client, calls } = makeClient();
		const { deliver, calls: delivered } = makeDeliver();

		await notifyLateGenerationTerminals(prisma, client, logger, { deliverSystemEvent: deliver });

		expect(calls).toHaveLength(1);
		expect(delivered).toHaveLength(0);
	});

	it("completed 仍走 LLM 通报（完成需要模型措辞）", async () => {
		const { prisma } = makePrisma([rec("r1", "completed")], { s1: "t1" });
		const { client, calls } = makeClient();
		const { deliver, calls: delivered } = makeDeliver();

		await notifyLateGenerationTerminals(prisma, client, logger, { deliverSystemEvent: deliver });

		expect(calls).toHaveLength(1);
		expect(delivered).toHaveLength(0);
	});

	it("P1-4：flag 关闭 ⇒ 回退逐条 LLM 通报", async () => {
		process.env.PI_LATE_NOTIFY_NO_LLM_RATE_LIMITED = "false";
		const { prisma } = makePrisma([rec("r1", "failed", RATE_LIMITED), rec("r2", "failed", RATE_LIMITED)], {
			s1: "t1",
		});
		const { client, calls } = makeClient();
		const { deliver, calls: delivered } = makeDeliver();

		await notifyLateGenerationTerminals(prisma, client, logger, { deliverSystemEvent: deliver });

		expect(calls).toHaveLength(2);
		expect(delivered).toHaveLength(0);
	});

	it("缺省不传 deliverSystemEvent ⇒ 逐字节旧行为（零回归）", async () => {
		const { prisma } = makePrisma([rec("r1", "failed", RATE_LIMITED)], { s1: "t1" });
		const { client, calls } = makeClient();

		await notifyLateGenerationTerminals(prisma, client, logger);

		expect(calls).toHaveLength(1);
	});

	it("确定性落库失败（write-failed）⇒ 不落 marker（下一轮重试）", async () => {
		const { prisma, writes } = makePrisma([rec("r1", "failed", RATE_LIMITED)], { s1: "t1" });
		const { client } = makeClient();
		const deliver: DeliverSystemEventPort = async () => ({ delivered: false, reason: "write-failed" });

		const handled = await notifyLateGenerationTerminals(prisma, client, logger, {
			deliverSystemEvent: deliver,
		});

		expect(handled).toBe(0);
		expect(writes).toHaveLength(0);
	});
});
