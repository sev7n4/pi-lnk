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

	it("同一 delete 行含多个 preparation delete：目标 key 排第二也必须识别（生产 553MB 会话根因）", async () => {
		// 生产实证：compaction 终态把同一次压缩的多个 preparation delete 写在同一事务数组里，
		// 目标 set 的 delete 排在第二位（第一个 delete 是已删过的旧 key）。旧实现 prepRefOf
		// 只返回每行**第一个**瞬态事务 ⇒ 只看到无关的旧 key delete ⇒ deleted 集合不含目标 key
		// ⇒ 87MB preparation set 永远删不掉，resume 反复 413（生产 droFppable=0）。
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const big = "P".repeat(300_000);
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				setLine(2, "op-stale", "S".repeat(100_000)),
				setLine(3, "op-terminal", big),
				JSON.stringify([
					{ kind: "value", op: "delete", seq: 4, namespace: "pi.op.preparation", key: "op-stale" },
					{ kind: "value", op: "delete", seq: 5, namespace: "pi.op.meta", key: "m1" },
					{ kind: "value", op: "delete", seq: 6, namespace: "pi.op.preparation", key: "op-terminal" },
				]),
				normalLine(7),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const result = await preflightCompactTranscript(path);
			assert.equal(result.compacted, true, "应识别同一行内第二个 preparation delete 并删对应 set");
			assert.equal(result.droppedSetLines, 2, "op-stale 与 op-terminal 两个 set 都有 delete，都应删");
			const after = await readFile(path, "utf8");
			assert.ok(!after.includes(big), "已终态的大 preparation set 应被删除");
			assert.ok(!after.includes("S".repeat(100_000)), "同排第一的 stale set 也应被删除");
			assert.ok(after.includes('"namespace":"pi.op.meta"'), "delete 行本身原样保留");
		});
	});

	it("同一行内同时含瞬态 set 与非瞬态事务：瞬态 set 不因排序被漏判", async () => {
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const big = "Q".repeat(300_000);
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				JSON.stringify([
					{ kind: "value", op: "set", seq: 2, namespace: "pi.op.meta", key: "m1", value: { x: 1 } },
					{ kind: "value", op: "set", seq: 3, namespace: "pi.op.preparation", key: "op1", value: { blob: big } },
				]),
				JSON.stringify([
					{ kind: "value", op: "delete", seq: 4, namespace: "pi.op.state", key: "s1" },
					{ kind: "value", op: "delete", seq: 5, namespace: "pi.op.preparation", key: "op1" },
				]),
				normalLine(6),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const result = await preflightCompactTranscript(path);
			assert.equal(result.compacted, true);
			assert.equal(result.droppedSetLines, 1);
			assert.ok(!(await readFile(path, "utf8")).includes(big), "行内第 2 个瞬态 set 也应被识别删除");
		});
	});

	it("巨型 set 行内含 state/lane.state 事务：只删 preparation，其余事务必须保留（语义等价）", async () => {
		// 生产 87.58MB 巨行的真实形态：
		// [preparation set(28744), pi.op.state set(28745), pi.lane.state set(28746)]
		// 整行删除会丢掉 state 与 lane.state，破坏回放终态；必须逐事务过滤。
		await withTemp(async (dir) => {
			const path = join(dir, "session.jsonl");
			const big = "M".repeat(200_000);
			const lines = [
				'{"v":4,"kind":"header","id":"x","storageVersion":1}',
				JSON.stringify([
					{ kind: "value", op: "set", seq: 2, namespace: "pi.op.preparation", key: "op1", value: { blob: big } },
					{ kind: "value", op: "set", seq: 3, namespace: "pi.op.state", key: "s1", value: { keep: "STATE" } },
					{ kind: "value", op: "set", seq: 4, namespace: "pi.lane.state", key: "main", value: { keep: "LANE" } },
				]),
				JSON.stringify([{ kind: "value", op: "delete", seq: 5, namespace: "pi.op.preparation", key: "op1" }]),
				normalLine(6),
			];
			await writeFile(path, lines.join("\n") + "\n", "utf8");
			const result = await preflightCompactTranscript(path);
			assert.equal(result.compacted, true);
			assert.equal(result.droppedSetLines, 1, "只删 1 个 preparation 事务");
			const after = await readFile(path, "utf8");
			assert.ok(!after.includes(big), "巨型 preparation set 已删");
			assert.ok(after.includes('"keep":"STATE"'), "同行 pi.op.state 必须保留");
			assert.ok(after.includes('"keep":"LANE"'), "同行 pi.lane.state 必须保留");
			// 重写后的行仍是合法 JSON 数组，含 2 个事务
			const rewritten = after.split("\n").find((l) => l.includes('"keep":"STATE"'));
			assert.ok(rewritten);
			assert.equal(JSON.parse(rewritten!).length, 2, "重写后行剩 state + lane.state 两个事务");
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
