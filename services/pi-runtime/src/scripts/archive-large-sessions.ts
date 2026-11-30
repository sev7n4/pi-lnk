import { readdirSync, mkdirSync, renameSync, existsSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { preflightCompactTranscript } from "../session-resume-preflight.js";

/**
 * 存量巨会话归档脚本（spec 2026-11-29-session-lifecycle-cleanup-design §3）。
 *
 * 背景：durable preparation 契约（上游 v0.99.2）使长会话 transcript 写放大到
 * 360MB 级；resume 守卫（PI_RUNTIME_MAX_RESUME_BYTES + preflight）已保 resume 安全，
 * 但磁盘占用仍在。本脚本对**存量**巨 transcript 做运维清理：复用 preflight
 * 流式压缩（零改 vendor），原始文件完整备份移入归档目录（可恢复，非删除）。
 *
 * 用法（容器内）：
 *   node dist/scripts/archive-large-sessions.js                 # dry-run，只打印清单
 *   node dist/scripts/archive-large-sessions.js --apply         # 执行压缩 + 归档 .bak
 * 可选：--root <dataRoot>（默认 PI_RUNTIME_DATA_DIR 或 cwd/.pi-runtime-data）
 *       --min-bytes <n>（默认 50MB）
 *
 * 判据：dry-run 零副作用；apply 后 transcript 变小、.bak 在 archive 目录。
 */

interface Candidate {
	path: string;
	bytes: number;
	sessionKey: string;
}

function parseArgs(argv: string[]): { apply: boolean; root: string; minBytes: number } {
	const args = argv.slice(2);
	let apply = false;
	let root = process.env.PI_RUNTIME_DATA_DIR ?? join(process.cwd(), ".pi-runtime-data");
	let minBytes = 50 * 1024 * 1024;
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--apply") apply = true;
		else if (args[i] === "--root") root = args[++i] ?? root;
		else if (args[i] === "--min-bytes") minBytes = Number(args[++i]) || minBytes;
	}
	return { apply, root, minBytes };
}

/**
 * 收集候选：递归扫描会话目录内 > minBytes 的 transcript jsonl
 * （transcript 实际嵌套在 `<key>/sessions/<inner>/....jsonl`，生产实证两层深，
 * 单层扫描会漏掉全部候选——2026-11-30 生产 dry-run 实测修正）。
 * 跳过 journal/bak/中间产物与 archive 目录本身。
 */
export function collectCandidates(root: string, minBytes: number): Candidate[] {
	const out: Candidate[] = [];
	const walk = (dir: string, depth: number, key: string): void => {
		if (depth > 4 || key === "archive") return;
		let entries: string[] = [];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of entries) {
			const p = join(dir, name);
			let st;
			try {
				st = statSync(p);
			} catch {
				continue;
			}
			if (st.isDirectory()) {
				walk(p, depth + 1, key);
				continue;
			}
			if (!name.endsWith(".jsonl")) continue;
			if (name === "events.jsonl" || name.endsWith(".bak") || name.endsWith(".preflight") || name.endsWith(".tmp")) continue;
			if (st.isFile() && st.size > minBytes) out.push({ path: p, bytes: st.size, sessionKey: key });
		}
	};
	let roots: string[] = [];
	try {
		roots = readdirSync(root);
	} catch {
		return out;
	}
	for (const key of roots) walk(join(root, key), 0, key);
	return out.sort((a, b) => b.bytes - a.bytes);
}

export interface ArchiveRunResult {
	candidates: number;
	compacted: number;
	savedBytes: number;
	errors: Array<{ path: string; error: string }>;
	archivedTo: string[];
}

/** 脚本主体（测试直接调用；CLI 入口 main 只是 argv 解析 + console 包装）。 */
export async function runArchive(opts: {
	root: string;
	minBytes: number;
	apply: boolean;
	log?: (line: string) => void;
}): Promise<ArchiveRunResult> {
	const log = opts.log ?? (() => {});
	const candidates = collectCandidates(opts.root, opts.minBytes);
	log(`[archive] root=${opts.root} minBytes=${opts.minBytes} apply=${opts.apply} candidates=${candidates.length}`);
	for (const c of candidates) {
		log(`  candidate ${c.bytes}B ${c.path}`);
	}
	if (!opts.apply) {
		return { candidates: candidates.length, compacted: 0, savedBytes: 0, errors: [], archivedTo: [] };
	}
	const archiveRoot = join(opts.root, "archive");
	const errors: Array<{ path: string; error: string }> = [];
	const archivedTo: string[] = [];
	let compacted = 0;
	let savedBytes = 0;
	for (const c of candidates) {
		try {
			const r = await preflightCompactTranscript(c.path, { minSavedBytes: 0 });
			if (!r.compacted) {
				log(`  skip (no savings) ${c.path}`);
				continue;
			}
			compacted++;
			savedBytes += r.originalBytes - r.outputBytes;
			// .bak 移入归档目录（保留完整原始文件，可恢复）
			const bak = `${r.path}.bak`;
			if (existsSync(bak)) {
				const destDir = join(archiveRoot, c.sessionKey);
				mkdirSync(destDir, { recursive: true });
				const stamp = new Date().toISOString().replace(/[:.]/g, "-");
				const dest = join(destDir, `${basename(c.path)}.${stamp}.bak`);
				renameSync(bak, dest);
				archivedTo.push(dest);
				log(`  archived ${c.bytes}B -> ${dest} (compacted ${r.originalBytes}B -> ${r.outputBytes}B, dropped ${r.droppedSetLines} lines)`);
			}
		} catch (err) {
			errors.push({ path: c.path, error: String(err) });
			log(`  error ${c.path}: ${String(err)}`);
		}
	}
	return { candidates: candidates.length, compacted, savedBytes, errors, archivedTo };
}

async function main(): Promise<void> {
	const { apply, root, minBytes } = parseArgs(process.argv);
	const result = await runArchive({ root, minBytes, apply, log: (l) => console.log(l) });
	console.log(
		JSON.stringify(
			apply
				? { mode: "apply", ...result }
				: {
						mode: "dry-run",
						candidates: collectCandidates(root, minBytes).map((c) => ({ path: c.path, bytes: c.bytes })),
					},
		),
	);
}

// 仅直接执行时运行（被测试 import 时不触发）
if (process.argv[1] && basename(process.argv[1]).includes("archive-large-sessions")) {
	void main();
}
