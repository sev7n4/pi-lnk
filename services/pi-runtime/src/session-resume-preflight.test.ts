import { mkdtempSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { preflightCompactTranscript } from "./session-resume-preflight.js";

function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "pi-preflight-"));
	return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** 构造一行 value-set 事务（preparation），value 里塞一段大历史文本。 */
function setLine(seq: number, key: string, big: string): string {
	return JSON.stringify([
		{
			kind: "value",
			op: "set",
			seq,
			namespace: "pi.op.preparation",
			key,
			value: { kind: "compaction", messagesToSummarize: [{ role: "user", content: big }] },
		},
	]);
}
function deleteLine(seq: number, key: string): string {
	return JSON.stringify([{ kind: "value", op: "delete", seq, namespace: "pi.op.preparation", key }]);
}
function normalLine(seq: number): string {
	return JSON.stringify([{ kind: "entry", seq, id: `e${seq}`, type: "message" }]);
}

describe("session-resume-preflight：已终态 preparation 巨型行删减", () => {
	it("删掉有对应 delete 的大 set 行，保留未终态的大 set 行与普通行", async () => {
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const bigA = "A".repeat(200_000); // 已终态（有 delete）
			const bigB = "B".repeat(200_000); // 未终态（无 delete）
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				normalLine(1),
				setLine(2, "op-terminal", bigA),
				deleteLine(3, "op-terminal"),
				setLine(4, "op-active", bigB),
				normalLine(5),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const before = (await readFile(path, "utf8")).length;

			const result = await preflightCompactTranscript(path);

			assert.equal(result.compacted, true);
			assert.equal(result.droppedSetLines, 1);
			assert.ok(result.outputBytes < before, "精简副本应显著变小");
			const after = await readFile(path, "utf8");
			assert.ok(!after.includes(bigA), "已终态大行应被删除");
			assert.ok(after.includes(bigB), "未终态大行必须原样保留（崩溃恢复语义）");
			assert.ok(after.includes(deleteLine(3, "op-terminal")), "delete 行本身保留");
			assert.ok(after.includes(normalLine(1)), "普通行保留");
			// 原文件只读备份可回滚
			const backup = await readFile(path + ".bak", "utf8");
			assert.ok(backup.includes(bigA), "原文件备份应完整保留");
		});
	});

	it("无已终态 preparation 时：不生成副本，原文件字节不变", async () => {
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const big = "B".repeat(100_000);
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				setLine(2, "op-active", big),
				normalLine(3),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const before = (await readFile(path, "utf8")).length;

			const result = await preflightCompactTranscript(path);

			assert.equal(result.compacted, false);
			assert.equal(result.droppedSetLines, 0);
			assert.equal(result.path, path);
			assert.equal((await readFile(path, "utf8")).length, before);
		});
	});

	it("pi.pending.* 已终态巨行同样删减；未终态的最后一次 set 保留", async () => {
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const big = "T".repeat(200_000);
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				JSON.stringify([{ kind: "value", op: "set", seq: 2, namespace: "pi.pending.entry", key: "e1", value: { blob: big } }]),
				JSON.stringify([{ kind: "value", op: "delete", seq: 3, namespace: "pi.pending.entry", key: "e1" }]),
				JSON.stringify([{ kind: "value", op: "set", seq: 4, namespace: "pi.pending.tool_output", key: "t1", value: { blob: big } }]),
				normalLine(5),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const result = await preflightCompactTranscript(path);
			assert.equal(result.compacted, true);
			assert.equal(result.droppedSetLines, 1);
			const after = await readFile(path, "utf8");
			assert.ok(!after.includes('"namespace":"pi.pending.entry","key":"e1","value"'), "已终态 pending set 应删");
			assert.ok(after.includes('"namespace":"pi.pending.tool_output","key":"t1"'), "未终态 pending set 保留");
		});
	});

	it("同一 key 多次 set：只保留最后一次，早期被覆盖的删掉", async () => {
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const early = "E".repeat(150_000);
			const latest = "L".repeat(150_000);
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				JSON.stringify([{ kind: "value", op: "set", seq: 2, namespace: "pi.op.preparation", key: "op1", value: { blob: early } }]),
				JSON.stringify([{ kind: "value", op: "set", seq: 3, namespace: "pi.op.preparation", key: "op1", value: { blob: latest } }]),
				normalLine(4),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const result = await preflightCompactTranscript(path);
			assert.equal(result.compacted, true);
			assert.equal(result.droppedSetLines, 1);
			const after = await readFile(path, "utf8");
			assert.ok(!after.includes(early), "被覆盖的早期 set 应删");
			assert.ok(after.includes(latest), "最后一次 set 保留");
		});
	});

	it("损坏行 fail-soft：不抛错，原样保留", async () => {
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			await writeFile(path, '{bad json\n' + normalLine(2) + "\n", "utf8");
			const result = await preflightCompactTranscript(path);
			assert.equal(result.compacted, false);
			assert.ok((await readFile(path, "utf8")).includes("{bad json"));
		});
	});
});
