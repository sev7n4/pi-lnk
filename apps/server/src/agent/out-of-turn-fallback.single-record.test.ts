/**
 * P1-b：单记录确定性系统事件落库出口（`deliverSystemEventForRecord`）判据。
 *
 * 该出口被两处复用：轨道 B 的超龄兜底（既有）与轨道 A 的限流失败免 LLM 分流（P1-a）。
 * 判据：
 * - 首次调用 ⇒ 恰 1 条 AgentMessage（role=user、`[系统事件·` 前缀、带 recordId 指纹）+ marker
 * - 幂等：同 recordId 已有消息 ⇒ create 0 次、只补 marker
 * - 落库失败 ⇒ 不落 marker（下一轮重试）
 * - 清洗后为空 ⇒ 不落库、不落 marker
 */
import { describe, expect, it } from "vitest";
import {
	deliverSystemEventForRecord,
	type OutOfTurnFallbackPrisma,
} from "./out-of-turn-fallback";

function makePrisma(opts?: { existing?: boolean; createThrows?: boolean; contentEmpty?: boolean }) {
	const created: Array<Record<string, unknown>> = [];
	const markers: Array<{ id: string; outcome: unknown }> = [];
	const prisma = {
		generationRecord: {
			findMany: async () => [],
			update: async ({ where, data }: { where: { id: string }; data: { metadata: string } }) => {
				markers.push({ id: where.id, outcome: JSON.parse(data.metadata).agentTurnNotified });
				return {};
			},
		},
		agentThread: { findFirst: async () => ({ id: "t1" }) },
		agentMessage: {
			aggregate: async () => ({ _max: { seq: 4 } }),
			findFirst: async () => (opts?.existing ? { id: "msg-1" } : null),
			create: async (args: { data: Record<string, unknown> }) => {
				if (opts?.createThrows) throw new Error("db down");
				created.push(args.data);
				return { id: "msg-new" };
			},
		},
	} as unknown as OutOfTurnFallbackPrisma;
	return { prisma, created, markers };
}

const rec = {
	id: "r1",
	type: "video",
	status: "failed",
	url: null,
	sessionId: "s1",
	nodeId: "node-1",
};
const logger = { warn: () => undefined, log: () => undefined };

describe("deliverSystemEventForRecord", () => {
	it("首次调用 ⇒ 落 1 条系统事件 + marker system-event:<id>", async () => {
		const { prisma, created, markers } = makePrisma();
		const out = await deliverSystemEventForRecord(prisma, logger, {
			rec,
			meta: { userMessage: "上游生成服务限流，请稍后重试" },
			threadId: "t1",
		});

		expect(out.delivered).toBe(true);
		expect(created).toHaveLength(1);
		const row = created[0]!;
		expect(row.role).toBe("user");
		expect(String(row.content)).toContain("[系统事件·");
		expect(String(row.content)).toContain("node-1");
		expect(String(row.metadata)).toContain('"recordId":"r1"');
		expect(row.runId).toBeUndefined();
		expect(markers).toEqual([{ id: "r1", outcome: "system-event:r1" }]);
	});

	it("幂等：已有同 recordId 消息 ⇒ create 0 次、只补 marker", async () => {
		const { prisma, created, markers } = makePrisma({ existing: true });
		const out = await deliverSystemEventForRecord(prisma, logger, { rec, meta: {}, threadId: "t1" });

		expect(out).toEqual({ delivered: false, reason: "already-exists" });
		expect(created).toHaveLength(0);
		expect(markers).toEqual([{ id: "r1", outcome: "system-event:r1" }]);
	});

	it("落库失败 ⇒ 不落 marker（下一轮重试）", async () => {
		const { prisma, created, markers } = makePrisma({ createThrows: true });
		const out = await deliverSystemEventForRecord(prisma, logger, { rec, meta: {}, threadId: "t1" });

		expect(out).toEqual({ delivered: false, reason: "write-failed" });
		expect(created).toHaveLength(0);
		expect(markers).toHaveLength(0);
	});
});
