/**
 * L2-B：上游 fail-fast 判据（打在真实 patched npm 包 `@earendil-works/pi-ai` 上）。
 *
 * 生产 429 原文含 "You have used up today's text quota ... 1 request every 5 minutes"，
 * 上游 NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN 只认 "quota exceeded"，
 * 于是被 "429" 命中并做 3 次无效退避；本判据锁住 pnpm patch 的扩展闭集。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	isRetryableAssistantError,
	retryAssistantCall,
} from "@earendil-works/pi-ai";

const PROD_QUOTA_WALL =
	'HTTP 429: {"error":{"message":"You have used up today\'s text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03Z"}}';

const TRANSIENT_429 = "HTTP 429 Too Many Requests";

test("生产日配额墙不可重试，瞬时限速仍可重试", () => {
	assert.equal(
		isRetryableAssistantError({
			stopReason: "error",
			errorMessage: PROD_QUOTA_WALL,
		} as never),
		false,
	);
	assert.equal(
		isRetryableAssistantError({
			stopReason: "error",
			errorMessage: TRANSIENT_429,
		} as never),
		true,
	);
});

test("retryAssistantCall 对配额墙只发 1 次请求，对瞬时限速才退避重试", async () => {
	const policy = { enabled: true, maxRetries: 3, baseDelayMs: 1 };
	const quotaErr = {
		stopReason: "error",
		errorMessage: PROD_QUOTA_WALL,
	} as never;
	let quotaCalls = 0;
	await retryAssistantCall(
		async () => {
			quotaCalls++;
			return quotaErr;
		},
		policy,
		undefined,
	);
	assert.equal(quotaCalls, 1);

	const transientErr = { stopReason: "error", errorMessage: TRANSIENT_429 } as never;
	let transientCalls = 0;
	await retryAssistantCall(
		async () => {
			transientCalls++;
			return transientErr;
		},
		policy,
		undefined,
	);
	assert.equal(transientCalls, 4);
});
