import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectCandidates, runArchive } from "./archive-large-sessions.js";

/**
 * 存量巨会话归档脚本单测（spec 2026-11-29-session-lifecycle-cleanup-design §3）。
 * 判据：dry-run 零副作用；apply 后 transcript 变小、原始 .bak 完整落在 archive 目录。
 */

const TEST_ROOT = mkdtempSync(join(tmpdir(), "archive-script-"));
after(() => rmSync(TEST_ROOT, { recursive: true, force: true }));

/** 造一个 preflight 会压缩的会话目录：70KB 巨行 set + 后续 delete（已终态瞬态）。 */
function makeGiantSession(root: string, key: string): string {
	const dir = join(root, key);
	mkdirSync(dir, { recursive: true });
	// 行形态对齐 preflight 测试（v4 事务行：JSON 数组包裹 op 记录）。
	const blob = "x".repeat(70_000);
	const lines = [
		'{"v":4,"kind":"header","id":"x","storageVersion":1}',
		JSON.stringify([
			{ kind: "value", op: "set", seq: 2, namespace: "pi.op.preparation", key: "op1:task1", value: { blob } },
		]),
		JSON.stringify([{ kind: "value", op: "delete", seq: 3, namespace: "pi.op.preparation", key: "op1:task1" }]),
		JSON.stringify([{ kind: "entry", seq: 4, id: "e4", type: "message" }]),
	];
	writeFileSync(join(dir, "transcript.jsonl"), lines.join("\n") + "\n");
	return dir;
}

describe("archive-large-sessions", () => {
	it("collectCandidates：只收 >minBytes 的 transcript，跳过 events.jsonl / .bak / .tmp", () => {
		const root = join(TEST_ROOT, `c1-${Math.random().toString(36).slice(2, 8)}`);
		makeGiantSession(root, "sess-a");
		mkdirSync(join(root, "sess-a"), { recursive: true });
		writeFileSync(join(root, "sess-a", "events.jsonl"), "x".repeat(70_000));
		writeFileSync(join(root, "sess-a", "transcript.jsonl.bak"), "x".repeat(70_000));
		writeFileSync(join(root, "sess-a", "transcript.jsonl.tmp"), "x".repeat(70_000));
		mkdirSync(join(root, "sess-b-small"), { recursive: true });
		writeFileSync(join(root, "sess-b-small", "t.jsonl"), "tiny");
		const out = collectCandidates(root, 50_000);
		assert.equal(out.length, 1);
		assert.equal(out[0]!.sessionKey, "sess-a");
		assert.ok(out[0]!.path.endsWith("transcript.jsonl"));
	});

	it("collectCandidates：嵌套 transcript（<key>/sessions/<inner>/x.jsonl）必须被扫到（生产实测两层深）", () => {
		const root = join(TEST_ROOT, `c1n-${Math.random().toString(36).slice(2, 8)}`);
		const inner = join(root, "sess-a", "sessions", "--data-sessions-sess-a--");
		mkdirSync(inner, { recursive: true });
		writeFileSync(join(inner, "2026-11-28T08-34-31-399Z_x.jsonl"), "x".repeat(70_000));
		const out = collectCandidates(root, 50_000);
		assert.equal(out.length, 1);
		assert.equal(out[0]!.sessionKey, "sess-a");
		assert.ok(out[0]!.path.endsWith(".jsonl"));
		assert.ok(out[0]!.bytes > 50_000);
	});

	it("collectCandidates：archive 目录自身跳过（不回收已归档 .bak）", () => {
		const root = join(TEST_ROOT, `c1a-${Math.random().toString(36).slice(2, 8)}`);
		mkdirSync(join(root, "sess-a", "sessions"), { recursive: true });
		writeFileSync(join(root, "sess-a", "sessions", "t.jsonl"), "x".repeat(70_000));
		mkdirSync(join(root, "archive", "sess-a"), { recursive: true });
		writeFileSync(join(root, "archive", "sess-a", "t.jsonl.2026.bak"), "x".repeat(70_000));
		mkdirSync(join(root, "archive", "other"), { recursive: true });
		writeFileSync(join(root, "archive", "other", "raw.jsonl"), "x".repeat(70_000));
		const out = collectCandidates(root, 50_000);
		assert.equal(out.length, 1);
		assert.equal(out[0]!.sessionKey, "sess-a");
	});

	it("dry-run 零副作用：不产生 .bak / archive / 改文件", async () => {
		const root = join(TEST_ROOT, `c2-${Math.random().toString(36).slice(2, 8)}`);
		const dir = makeGiantSession(root, "sess-a");
		const before = statSync(join(dir, "transcript.jsonl")).size;
		const r = await runArchive({ root, minBytes: 50_000, apply: false });
		assert.equal(r.candidates, 1);
		assert.equal(r.compacted, 0);
		assert.equal(statSync(join(dir, "transcript.jsonl")).size, before, "dry-run 不改文件");
		assert.equal(existsSync(join(dir, "transcript.jsonl.bak")), false);
		assert.equal(existsSync(join(root, "archive")), false);
	});

	it("apply：transcript 收敛、原始 .bak 完整移入 archive 目录", async () => {
		const root = join(TEST_ROOT, `c3-${Math.random().toString(36).slice(2, 8)}`);
		const dir = makeGiantSession(root, "sess-a");
		const originalSize = statSync(join(dir, "transcript.jsonl")).size;
		const r = await runArchive({ root, minBytes: 50_000, apply: true });
		assert.equal(r.compacted, 1);
		assert.ok(r.savedBytes > 0);
		// transcript 已收敛（< 原始体积的一半）
		const afterSize = statSync(join(dir, "transcript.jsonl")).size;
		assert.ok(afterSize < originalSize / 2, `after=${afterSize} original=${originalSize}`);
		// 原始完整备份在 archive/<key>/ 且字节数与原文件一致
		assert.equal(r.archivedTo.length, 1);
		const archived = r.archivedTo[0]!;
		assert.ok(archived.includes(join("archive", "sess-a")));
		assert.equal(statSync(archived).size, originalSize, ".bak 必须与原始文件逐字节等大");
		// 会话目录内不再有 .bak 残留
		assert.equal(existsSync(join(dir, "transcript.jsonl.bak")), false);
	});

	it("apply：小文件不触发压缩（preflight minSavedBytes 门槛）", async () => {
		const root = join(TEST_ROOT, `c4-${Math.random().toString(36).slice(2, 8)}`);
		const dir = join(root, "sess-small");
		mkdirSync(dir, { recursive: true });
		// 小于 minSavedBytes(1MB) 的文件：preflight 不压缩
		writeFileSync(join(dir, "transcript.jsonl"), JSON.stringify({ a: 1 }) + "\n");
		// minBytes 调小让 collect 收到它，但 preflight 省不下 1MB → skip
		const r = await runArchive({ root, minBytes: 1, apply: true });
		assert.equal(r.compacted, 0);
		assert.ok(existsSync(join(dir, "transcript.jsonl")));
		assert.equal(existsSync(join(dir, "transcript.jsonl.bak")), false);
	});
});
