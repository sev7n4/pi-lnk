/**
 * P3-b：`turn_usage` 携带 run 触发来源（token 归因维度）判据。
 *
 * 背景：二轮取证时「通知风暴占该会话 prompt token 的 62.5%」是**手工按 seq 归因**算出来的——
 * 这类归因必须是常驻指标，否则下次还得重算。runtime 在 `agent_end.data.trigger` 带上来源，
 * 本文件钉住「折叠进 turn_usage」这段接线。
 *
 * 判据：
 * - P3-2a：`agent_end.data.trigger='notification'` ⇒ `turn_usage.data.trigger === 'notification'`
 * - P3-2b：无 trigger ⇒ **不带该键**（「未知」不是「user」，不许猜）
 * - 零回归：既有四列 + cost/estimatedCredits 口径不变
 */
import { describe, expect, it } from "vitest";
import { createUsageAccumulator, type PiRuntimeEvent } from "./pi-events";

function messageEnd(input: number, output: number): PiRuntimeEvent {
	return {
		type: "message_end",
		ts: 1,
		seq: 1,
		data: { message: { usage: { input, output, cacheRead: 0, cacheWrite: 0 } } },
	} as unknown as PiRuntimeEvent;
}

function agentEnd(data: Record<string, unknown>): PiRuntimeEvent {
	return { type: "agent_end", ts: 2, seq: 2, data } as unknown as PiRuntimeEvent;
}

describe("turn_usage trigger 透出", () => {
	it("P3-2a：agent_end 带 trigger ⇒ turn_usage 带同名 trigger", () => {
		const acc = createUsageAccumulator();
		acc.feed(messageEnd(1000, 200));
		const out = acc.feed(agentEnd({ status: "completed", trigger: "notification" }));

		expect(out?.type).toBe("turn_usage");
		expect((out?.data as { trigger?: string }).trigger).toBe("notification");
		expect((out?.data as { inputTokens: number }).inputTokens).toBe(1000);
	});

	it("P3-2b：无 trigger ⇒ 不带该键", () => {
		const acc = createUsageAccumulator();
		acc.feed(messageEnd(10, 5));
		const out = acc.feed(agentEnd({ status: "completed" }));

		expect(out?.type).toBe("turn_usage");
		expect(Object.prototype.hasOwnProperty.call(out?.data ?? {}, "trigger")).toBe(false);
	});

	it("空串 / 非字符串 trigger ⇒ 视为未知，不带键", () => {
		for (const trigger of ["", "   ", 42, null]) {
			const acc = createUsageAccumulator();
			acc.feed(messageEnd(10, 5));
			const out = acc.feed(agentEnd({ status: "completed", trigger }));
			expect(Object.prototype.hasOwnProperty.call(out?.data ?? {}, "trigger")).toBe(false);
		}
	});

	it("无 usage 的回合 ⇒ 不发 turn_usage（seenUsage 门不变）", () => {
		const acc = createUsageAccumulator();
		const out = acc.feed(agentEnd({ status: "completed", trigger: "user" }));
		expect(out).toBeNull();
	});
});
