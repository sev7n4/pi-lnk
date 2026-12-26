import { describe, expect, it } from "vitest";
import { mapPiEventToUiEvent, type PiRuntimeEvent } from "./pi-events";

describe("recovery 透传（P2：会话恢复中 vs 真上游超时；L1-B：retry 可见）", () => {
	it("PiRuntimeEvent recovery → UI 事件 recovery（不加 pi_ 前缀，避免前端按 type 分支消费时静默丢弃）", () => {
		const evt = { type: "recovery", ts: 1, data: {} } as never as PiRuntimeEvent;
		// 缺省 reason 回落 structural_recovery（旧 runtime 兼容，零回归）
		expect(mapPiEventToUiEvent(evt)).toEqual({
			type: "recovery",
			data: { reason: "structural_recovery" },
			ts: 1,
		});
	});

	it("B-3: llm_retry 透传 attempt/maxAttempts/delayMs，不透传 errorMessage", () => {
		const evt = {
			type: "recovery",
			ts: 2,
			data: {
				reason: "llm_retry",
				attempt: 1,
				maxAttempts: 3,
				delayMs: 1000,
				errorMessage: '{"error":"429 request_id=req-secret"}',
			},
		} as never as PiRuntimeEvent;
		const ui = mapPiEventToUiEvent(evt);
		expect(ui).toEqual({
			type: "recovery",
			data: { reason: "llm_retry", attempt: 1, maxAttempts: 3, delayMs: 1000 },
			ts: 2,
		});
		expect(JSON.stringify(ui)).not.toContain("req-secret");
	});

	it("B-3: 非法/非正数字段不落载荷（不把 NaN 透给用户）", () => {
		const evt = {
			type: "recovery",
			ts: 3,
			data: { reason: "llm_retry", attempt: -1, maxAttempts: Number.NaN, delayMs: 0 },
		} as never as PiRuntimeEvent;
		expect(mapPiEventToUiEvent(evt)).toEqual({
			type: "recovery",
			data: { reason: "llm_retry" },
			ts: 3,
		});
	});
});
