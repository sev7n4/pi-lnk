/**
 * prompt 单一真相判据（spec 2026-12-23-prompt-single-truth-design.md §4.2 / J1–J4）。
 *
 * ## 为什么需要这个测试
 *
 * eval 与生产曾各写一份装配逻辑 ⇒ **必然漂移**，且漂移**无任何机制发现**：
 * 旧 `registry.ts` 自己写着「两份副本会漂移……但**不会报错**」。
 * 实证漂移已发生：生产于 C1 删除 ⟦plan⟧/⟦task-done⟧ 教学段，
 * eval 仍在注入自己的副本 ⇒ **eval 测的是生产中不存在的 prompt**。
 *
 * ⇒ 本测试把「eval 装配结果 ≡ 生产装配结果」变成**硬判据**。
 *
 * ## 判据落点纪律
 *
 * ⭐ 判据必须打在**真实生产路径**上：
 * - J1 判「装配**函数**是否共用」—— **不是**「是否读同一份磁盘」
 *   （旧实现已经 import 了生产 loader，漂移照样发生 ⇒ 判据落错位置）。
 * - J2 判「装配**结果**是否逐字节相等」—— 落在真实 loader 的真实调用上。
 * - J3 判「漂移源常量是否已从代码库消失」—— 全仓扫描，不限本文件。
 *
 * ⚠️ 变异自检（每条都要能咬住）：
 * - 往 eval 塞一条 registry 文本常量 ⇒ J1/J3 红。
 * - 改生产一字符（registry 或 fallback） ⇒ J2 红。
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

import { loadStaticPromptForEval } from "./registry.js";

/** 本测试文件所在目录（ESM 下 `__dirname` 不可用 ⇒ 用 `import.meta.url`，与本包既有测试同款）。 */
const SELF_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SELF_DIR, "../../../..");
const GROUPS = ["core", "writeTools", "genTools"] as const;

function walk(dir: string, exts: string[], out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p, exts, out);
		else if (exts.some((e) => name.endsWith(e))) out.push(p);
	}
	return out;
}

/**
 * 去掉 JS 注释（行注释 + 块注释），保留字符串字面量内容。
 *
 * ⚠️ 为什么需要：判据 J1/J3 要找的是「**代码里携带的副本文本**」，
 * 而**注释里讨论该副本的历史**是合法且必要的（否则后人不知道为什么删）。
 * ⛔ 若不剥注释，判据会把「解释漂移的注释」判成「漂移本身」⇒ **假红**。
 *
 * 剥离是保守的：字符串字面量内部的 `//` 不做处理（本仓 registry 文本不含 URL，
 * 且本判据只针对 ⟦plan⟧ 类标记与常量名，不受影响）。
 */
function stripComments(src: string): string {
	return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * 扫全仓源码找某个字面串（排除依赖目录与构建产物）。
 *
 * ⚠️ **排除必须按「路径段」判，不能按「子串出现在路径里」判**：
 * 本仓的 worktree 目录名本身就是 `.worktrees/<slug>`（`.worktrees/` 是**仓库内**的一级目录），
 * 用 `f.includes("/.worktrees/")` 会把**仓库自己的所有文件**全部跳过
 * ⇒ 判据在 worktree 里恒绿（**假绿**）⇒ 恰好在开发者最常跑的地方失效。
 *
 * ⇒ 正确做法：把待排除目录名与被扫描路径的**相对段**逐一比对。
 */
function grepRepo(needle: string): string[] {
	const hits: string[] = [];
	const skipDirs = new Set(["node_modules", "dist", ".git", "output", "outputs", "build", "coverage"]);
	for (const dir of ["apps", "packages", "services", "scripts", "prompt-registry", "skills"]) {
		const base = join(ROOT, dir);
		let files: string[];
		try {
			files = walk(base, [".ts", ".tsx", ".md", ".mjs", ".js", ".yaml", ".yml"]);
		} catch {
			continue;
		}
		for (const f of files) {
			const rel = f.slice(ROOT.length + 1);
			const segs = rel.split(/[\\/]/);
			// 排除依赖目录与构建产物（按**路径段**判，见上方注释）。
			if (segs.some((s) => skipDirs.has(s))) continue;
			// ⚠️ 排除**本测试文件自身**：它必然含被判据扫描的字面串
			// （J3 的 needle 就在源码里）⇒ 不排除则判据**恒红**（自我匹配）。
			if (rel.endsWith("registry.parity.test.ts")) continue;
			let txt: string;
			try {
				txt = readFileSync(f, "utf8");
			} catch {
				continue;
			}
			// ⭐ 只在**剥离注释后**的代码里找 ⇒ 注释中的历史讨论不误判为副本。
			const code = f.endsWith(".md") || f.endsWith(".yaml") || f.endsWith(".yml")
				? txt
				: stripComments(txt);
			if (code.includes(needle)) hits.push(rel);
		}
	}
	return hits;
}

describe("P2 · prompt 单一真相（eval ≡ 生产）", () => {
	it("J1：eval 调生产的共享装配入口，自身不含 registry 文本常量", async () => {
		const src = readFileSync(join(SELF_DIR, "registry.ts"), "utf8");
		// eval 侧不得自带任何「教学段文本」常量 —— 那是两份副本的根源。
		// ⭐ 判据打在**字符串内容**上（⟦plan⟧ 标记），不是打在符号名上：
		// 改名不改变「副本」这个事实，内容不变才是关键。
		// ⚠️ 只看**剥离注释后**的代码：注释里讨论该副本的历史是合法的。
		const code = stripComments(src);
		assert.equal(
			code.includes("⟦plan⟧") || code.includes("⟦task-done⟧"),
			false,
			"eval/registry.ts 仍自带 ⟦plan⟧/⟦task-done⟧ 教学段副本 ⇒ 与生产必然漂移（P2 要消灭的形态）",
		);
		// 且必须走共享入口（不是自己 renderStatic + 手工拼尾部）。
		assert.match(code, /assembleStaticSegment/, "eval 未调用生产的共享装配入口 assembleStaticSegment");
	});

	it("J3：PLAN_CONVENTION_TAIL 常量已从全仓消失", () => {
		const hits = grepRepo("PLAN_CONVENTION_TAIL");
		assert.deepEqual(
			hits,
			[],
			`PLAN_CONVENTION_TAIL 仍存在于：${hits.join(", ")} ⇒ 漂移源未清除`,
		);
	});

	it("J2：eval 装配的静态段与生产装配逐字符相等", async () => {
		// 生产侧：直接调 apps/server 的共享装配入口（与 PiPromptAssembler.assembleStatic 同一函数）。
		const prod = (await import(
			join(ROOT, "apps/server/src/agent/pi-runtime/prompt-registry.loader.ts")
		)) as {
			assembleStaticSegment: (
				root: string,
				groups: readonly string[],
			) => { text: string; degraded: boolean };
			resolveRegistryRoot: () => string;
		};
		const root = prod.resolveRegistryRoot();
		const productionText = prod.assembleStaticSegment(root, GROUPS).text;

		const evalResult = await loadStaticPromptForEval({ registryRoot: root, groups: GROUPS });

		assert.equal(
			evalResult.prompt,
			productionText,
			"eval 与生产装配的静态段不相等 ⇒ eval 测的不是生产（这是本单要消灭的漂移）",
		);
		assert.equal(
			evalResult.chars,
			productionText.length,
			"eval 报告的字符数与生产装配量不等 ⇒ 装配量漂移（可能被误读成「模型行为变了」）",
		);
	});

	it("J4：eval 报告显式声明「静态段同源 / 未覆盖动态段」", async () => {
		const runnerSrc = readFileSync(join(SELF_DIR, "runner.ts"), "utf8");
		assert.match(runnerSrc, /静态段与生产同源/, "runner 的 coverageNote 未声明「静态段与生产同源」");
		assert.match(runnerSrc, /未覆盖 Nest 动态段/, "runner 的 coverageNote 未声明剩余盲区是动态段");
	});

	it("P2 不改生产装配语义：非 degraded 时与 renderStatic 逐字节相等", async () => {
		const prod = (await import(
			join(ROOT, "apps/server/src/agent/pi-runtime/prompt-registry.loader.ts")
		)) as {
			assembleStaticSegment: (
				root: string,
				groups: readonly string[],
			) => { text: string; degraded: boolean };
			loadRegistry: (root: string) => { degraded: boolean; entries: unknown[] };
			renderStatic: (snapshot: never, groups: readonly string[]) => string;
			resolveRegistryRoot: () => string;
		};
		const root = prod.resolveRegistryRoot();
		const snapshot = prod.loadRegistry(root);
		assert.equal(snapshot.degraded, false, `registry 未挂载或降级（root=${root}）⇒ 本判据无法验证装配语义`);
		const assembled = prod.assembleStaticSegment(root, GROUPS);
		assert.equal(
			assembled.text,
			prod.renderStatic(snapshot as never, GROUPS),
			"共享入口在非 degraded 时与 renderStatic 不等价 ⇒ 生产装配语义被改了",
		);
	});
});
