/**
 * 磁盘 resume 预检压缩（OOM 止血治本，2026-11-29）。
 *
 * 背景：上游 JsonlStorage.openV4 会整文件 readTextFile + splitCompleteLines + 逐行
 * JSON.parse，一个 345MB transcript（47259 行、单行最大 31MB）会撑爆 V8 堆。
 * 根因是 compaction 的 durable preparation（pi.op.preparation）把整段待摘要历史
 * 作为单个 value-set 事务写进 append-only JSONL；终态时虽写了 delete，但巨大的
 * set 行仍在文件里，每次 resume 都要重新 parse 这些已经无用的历史对象。
 *
 * 本模块在 host 侧（不动只读 vendor）做「流式预检 + 精简副本」：
 *   1. 流式扫描原文件，只 parse 每行的事务对象拿 seq/namespace/key/op，parse 完即弃；
 *   2. 收集 pi.op.preparation 中「已有对应 delete」的 set seq（= 已终态、最终 state 里不存在）；
 *   3. 生成精简副本：跳过这些已终态的巨型 set 行，其余逐行原样拷贝；
 *   4. 未终态的 preparation set（无对应 delete）**原样保留**——跳过会破坏崩溃恢复语义。
 *
 * 语义等价性：上游回放时这些 set 本来会被随后的 delete 抵消，最终 InMemoryStorageState
 * 中不含它们。提前删掉 set 行不改变回放终态，只减少无谓的堆占用。
 *
 * 零改 vendor、零改持久格式、零造字段；失败一律 fail-soft 回退原路径（谨慎优先）。
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { rename, stat } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * 可安全删减的「终态即被 delete」命名空间：
 * - pi.op.preparation：compaction durable preparation（含 messagesToSummarize 全量历史）
 * - pi.pending.entry / pi.pending.tool_output / pi.pending.assistant_frame：
 *   流式执行期的临时 pending 状态，终态由 terminal.ts 统一 delete。
 * 这些 value-set 行若已有对应 delete，回放终态中必然不存在，提前删除语义等价。
 */
const TRANSIENT_NAMESPACES = new Set([
	"pi.op.preparation",
	"pi.pending.entry",
	"pi.pending.tool_output",
	"pi.pending.assistant_frame",
]);

export interface PreflightResult {
	/** 精简副本路径（供 repo.open 使用）；=== originalPath 表示未压缩/回退。 */
	path: string;
	/** 原文件字节数。 */
	originalBytes: number;
	/** 精简副本字节数（未压缩时等于 originalBytes）。 */
	outputBytes: number;
	/** 被删掉的已终态巨型 set 行数。 */
	droppedSetLines: number;
	/** 是否真的生成了精简副本。 */
	compacted: boolean;
}

/**
 * 逐事务重写一行：只删「命中终态 seq 的瞬态 set」事务，其余事务原样保留。
 *
 * 生产实证（2026-12-11）：87.58MB 的巨型行并非单个 set 事务，而是
 * [preparation set(seq 28744), pi.op.state set(28745), pi.lane.state set(28746)] 三事务数组。
 * 整行删除会连 state / lane.state 一起丢掉，破坏回放终态；必须逐事务过滤。
 *
 * 返回 null 表示该行无需改动（调用方原样拷贝，保持逐字节旧行为）。
 */
function rewriteLineDroppingTerminalSets(
	line: string,
	terminalSeqs: Set<number>,
): { line?: string; dropped: number } | null {
	if (!line.includes('"namespace":"pi.')) return null;
	let tx: unknown;
	try {
		tx = JSON.parse(line);
	} catch {
		return null; // 损坏行 fail-soft：本预检不修，原样保留。
	}
	const isArray = Array.isArray(tx);
	const writes: unknown[] = isArray ? (tx as unknown[]) : [tx];
	let dropped = 0;
	const kept = writes.filter((w) => {
		if (typeof w !== "object" || w === null) return true;
		const rec = w as Record<string, unknown>;
		if (rec.kind !== "value" || rec.op !== "set" || typeof rec.namespace !== "string") return true;
		if (!TRANSIENT_NAMESPACES.has(rec.namespace)) return true;
		if (typeof rec.key !== "string" || typeof rec.seq !== "number") return true;
		if (terminalSeqs.has(rec.seq)) {
			dropped += 1;
			return false;
		}
		return true;
	});
	if (dropped === 0) return null;
	if (kept.length === 0) return { dropped }; // 整行都是已终态瞬态 set ⇒ 删整行
	return { line: JSON.stringify(isArray ? kept : kept[0]), dropped };
}

/** 流式收集「已有对应 delete」的 preparation set 的 seq 集合。 */
async function collectDroppableSetSeqs(path: string): Promise<Set<number>> {
	// 可删的 set 行 = ① 最终被 delete 的键的所有 set；② 被后续 set 覆盖的早期 set。
	// 两者回放终态都不含该 value，删除语义等价。未终态且是最后一次 set 的行必须保留。
	const byKey = new Map<string, number[]>();
	const deleted = new Set<string>();
	const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
	try {
		for await (const line of rl) {
			if (!line.includes('"namespace":"pi.')) continue;
			let tx: unknown;
			try {
				tx = JSON.parse(line);
			} catch {
				continue; // 损坏行 fail-soft
			}
			// 必须遍历行内**所有**事务：compaction 终态把同一次压缩的多个 preparation
			// delete 写在同一数组里，目标 key 常不在首位（生产 553MB 会话根因）。
			for (const w of Array.isArray(tx) ? tx : [tx]) {
				if (typeof w !== "object" || w === null) continue;
				const rec = w as Record<string, unknown>;
				if (rec.kind !== "value" || typeof rec.namespace !== "string") continue;
				if (!TRANSIENT_NAMESPACES.has(rec.namespace)) continue;
				if (typeof rec.key !== "string" || typeof rec.seq !== "number") continue;
				const k = `${rec.namespace}\0${rec.key}`;
				if (rec.op === "set") {
					const arr = byKey.get(k);
					if (arr) arr.push(rec.seq as number);
					else byKey.set(k, [rec.seq as number]);
				} else if (rec.op === "delete") {
					deleted.add(k);
				}
			}
		}
	} finally {
		rl.close();
	}
	const out = new Set<number>();
	for (const [key, seqs] of byKey) {
		if (deleted.has(key)) {
			for (const seq of seqs) out.add(seq); // 终态删除：所有 set 都可删
		} else if (seqs.length > 1) {
			for (let i = 0; i < seqs.length - 1; i++) out.add(seqs[i]!); // 保留最后一次
		}
	}
	return out;
}

/**
 * 若原文件含「已终态的巨型 preparation set 行」，生成精简副本并返回其路径；
 * 否则返回原路径（compacted=false）。失败一律 fail-soft 回退原路径。
 */
export async function preflightCompactTranscript(
	originalPath: string,
	opts: { minSavedBytes?: number } = {},
): Promise<PreflightResult> {
	const minSaved = opts.minSavedBytes ?? 64 * 1024; // 省不下足够空间就不折腾
	const info = await stat(originalPath).catch(() => undefined);
	if (!info) {
		return { path: originalPath, originalBytes: 0, outputBytes: 0, droppedSetLines: 0, compacted: false };
	}
	const originalBytes = info.size;

	// 两趟流式：第一趟找可删的 set seq（持有极少元数据，不持有历史内容）。
	const terminalSeqs = await collectDroppableSetSeqs(originalPath);
	if (terminalSeqs.size === 0) {
		return { path: originalPath, originalBytes, outputBytes: originalBytes, droppedSetLines: 0, compacted: false };
	}

	// 第二趟：逐行原样拷贝，跳过已终态的巨型 set 行。用 readline 流式读写，
	// 不在内存累积全文；单行 31MB 仍会短暂驻留，但用完即弃（峰值 ~31MB，非 345MB）。
	const outPath = `${originalPath}.preflight`;
	const { createWriteStream } = await import("node:fs");
	const out = createWriteStream(outPath, { encoding: "utf8" });
	const rl = createInterface({ input: createReadStream(originalPath, { encoding: "utf8" }), crlfDelay: Infinity });
	let dropped = 0;
	let outputBytes = 0;
	try {
		for await (const line of rl) {
			const rewritten = rewriteLineDroppingTerminalSets(line, terminalSeqs);
			if (rewritten === null) {
				// 无任何事务被删：原样拷贝，逐字节保持旧行为。
				out.write(line + "\n");
				outputBytes += Buffer.byteLength(line) + 1;
				continue;
			}
			dropped += rewritten.dropped;
			if (rewritten.line !== undefined) {
				out.write(rewritten.line + "\n");
				outputBytes += Buffer.byteLength(rewritten.line) + 1;
			}
		}
	} finally {
		rl.close();
		await new Promise<void>((resolve, reject) => {
			out.end((err?: Error) => (err ? reject(err) : resolve()));
		});
	}

	if (dropped === 0 || originalBytes - outputBytes < minSaved) {
		const { unlink } = await import("node:fs/promises");
		await unlink(outPath).catch(() => {});
		return { path: originalPath, originalBytes, outputBytes: originalBytes, droppedSetLines: 0, compacted: false };
	}

	// 原子替换：原文件先留 .bak（只读保留，可回滚），精简副本顶上。
	// 注意：只对副本路径做重命名，不动 meta.json / journal。
	await rename(originalPath, `${originalPath}.bak`);
	await rename(outPath, originalPath);
	return { path: originalPath, originalBytes, outputBytes, droppedSetLines: dropped, compacted: true };
}
