import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { SessionManager, toSessionKey } from "./session-manager.js";
import type { RuntimeConfig } from "./runtime-config.js";

/**
 * 删除级联（spec 2026-11-29-session-lifecycle-cleanup-design §1）：
 * `remove()` 对**仅在磁盘**的会话（runtime 重启 / TTL 驱逐后内存 miss）
 * 必须回落删除磁盘目录——否则 UI 删会话后残留 360MB 级 transcript，
 * 且重启窗内 DELETE 404 使残留永久无法通过 API 清理。
 */

const TEST_ROOT = mkdtempSync(join(tmpdir(), "pi-runtime-purge-"));
after(() => rmSync(TEST_ROOT, { recursive: true, force: true }));

function testConfig(): RuntimeConfig {
	return {
		dataRoot: join(TEST_ROOT, `c${Math.random().toString(36).slice(2, 8)}`),
		sessionTtlMs: 10 ** 9,
		sweepIntervalMs: 10 ** 9,
		sessionsMaxBytes: 10 ** 12,
		sessionsMaxCount: 1000,
		toolTiering: false,
		compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 },
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
	};
}

/** 不触 harness：磁盘会话删除不依赖内存 entry。 */
function makeManager(cfg: RuntimeConfig): SessionManager {
	return new SessionManager([], "", undefined, async () => {
		throw new Error("harness must not be built in purge tests");
	}, undefined, undefined, cfg);
}

describe("SessionManager.remove disk-only 回落（删除级联）", () => {
	it("内存 miss 但磁盘目录存在 → 删除目录并返回 true", async () => {
		const cfg = testConfig();
		const sm = makeManager(cfg);
		const key = toSessionKey("canvas-s1");
		const dir = join(cfg.dataRoot, key);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "meta.json"), "{}");
		writeFileSync(join(dir, "transcript.jsonl"), "{}\n");

		assert.equal(existsSync(dir), true);
		const removed = await sm.remove("canvas-s1");
		assert.equal(removed, true);
		assert.equal(existsSync(dir), false, "磁盘目录应被删除");
	});

	it("内存 miss 且磁盘无目录 → 返回 false（对齐 404 语义）", async () => {
		const sm = makeManager(testConfig());
		assert.equal(await sm.remove("never-existed"), false);
	});

	it("两连删：第二次 false", async () => {
		const cfg = testConfig();
		const sm = makeManager(cfg);
		const key = toSessionKey("canvas-s2");
		mkdirSync(join(cfg.dataRoot, key), { recursive: true });
		writeFileSync(join(cfg.dataRoot, key, "meta.json"), "{}");
		assert.equal(await sm.remove("canvas-s2"), true);
		assert.equal(await sm.remove("canvas-s2"), false);
	});

	it("回落删除只作用于 dataRoot 下派生键目录，不越界", async () => {
		const cfg = testConfig();
		const sm = makeManager(cfg);
		mkdirSync(cfg.dataRoot, { recursive: true });
		// 键含路径穿越字符时 toSessionKey 已 sanitize（非法字符→_，"/" 被替换后
		// 整键折叠为单一字面组件）；判据 = 无任何路径组件恰为 ".." 或 "."。
		const key = toSessionKey("../../escape-attempt");
		for (const seg of key.split(/[\\/]/)) {
			assert.notEqual(seg, "..", "不应存在上级目录组件");
			assert.notEqual(seg, ".", "不应存在当前目录组件");
		}
		await sm.remove("../../escape-attempt");
		// 不应存在被越界删除/创建的目录
		assert.equal(existsSync(join(cfg.dataRoot, key)), false);
		assert.ok(statSync(cfg.dataRoot).isDirectory());
	});
});
