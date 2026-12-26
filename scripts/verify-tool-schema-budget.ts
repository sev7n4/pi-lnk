#!/usr/bin/env npx tsx
/**
 * 常驻工具 schema 预算门禁（P2-b，2026-12-26）
 *
 * WHY THIS EXISTS
 * ---------------
 * 生产取证（2026-12-26）：**空画布、10 字用户输入**的首轮 `inputTokens = 20,742`，
 * 其中常驻工具的 schema + 描述实测约 **14.5k approx tokens（占基线 ~70%）**——
 * 成本主体是工具 schema，不是 prompt 规则文本。这类量**只涨不跌**：
 * 每加一个工具 / 每把描述写详细一点，基线就永久抬高一次，而没有任何机检会红。
 *
 * 本脚本把「基线别再涨」变成可执行判据：
 * - 动态注册（与生产同条件：Nest 客户端 + Tavily + registry/coordinator 替身），
 *   取 `buildToolEnsemble(tools, true).activeToolNames` 的**真实常驻集**；
 * - 按 `approxTokens`（与 prompt assembler / skills registry 同口径）求和；
 * - 超预算 exit 1，并列出 top offenders 便于定位该砍谁。
 *
 * ⛔ 不改任何工具定义：本脚本只**测量**，治理动作（瘦身 / 下沉）走各自的规格与评审。
 *
 * Exit codes:
 * - 0: 在预算内
 * - 1: 超预算 / 注册面异常（防「环境缺失导致只注册到 1 个工具」的假绿）
 */

const CJK_CHAR_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/;

/** 与 `apps/server/src/agent/pi-runtime/pi-prompt-assembler.service.ts` 同口径。 */
function approxTokens(s: string): number {
	let cjk = 0;
	let other = 0;
	for (const ch of s) {
		if (CJK_CHAR_RE.test(ch)) cjk += 1;
		else other += 1;
	}
	return Math.ceil(cjk + other / 4);
}

/** 预算（approx tokens）。实测基线 ~14.5k；留 ~10% 余量，超出即视为回归。 */
const BUDGET = Number(process.env.TOOL_SCHEMA_BUDGET_TOKENS ?? 16_000);
/** 注册面下限：低于它说明环境缺失（纯文本模式），测量结果不可信 ⇒ fail-closed。 */
const MIN_REGISTERED = 40;

function toolText(tool: {
	name: string;
	description?: string;
	label?: string;
	summary?: string;
	parameters?: unknown;
}): string {
	return [
		tool.name,
		tool.description ?? "",
		tool.label ?? "",
		tool.summary ?? "",
		JSON.stringify(tool.parameters ?? {}),
	].join("\n");
}

async function main(): Promise<void> {
	// 与生产同条件注册（否则 resolveToolsWithClient 走纯文本模式、只注册 1 个工具 ⇒ 假绿）。
	process.env.NEST_BASE_URL ??= "http://127.0.0.1:1";
	process.env.NEST_SERVICE_TOKEN ??= "tool-schema-budget-probe";
	process.env.TAVILY_API_KEY ??= "tool-schema-budget-probe";

	const cfg = (await import("../services/pi-runtime/src/tools/config.ts")) as {
		resolveToolsWithClient(
			metrics: unknown,
			deps: { registry?: unknown; coordinator?: unknown },
		): { tools: Array<Record<string, unknown>> };
	};
	const tiering = (await import("../services/pi-runtime/src/tools/tiering.ts")) as {
		buildToolEnsemble(
			tools: Array<Record<string, unknown>>,
			enabled: boolean,
		): { registered: Array<Record<string, unknown>>; activeToolNames: string[] };
	};
	const skillsMod = (await import("../services/pi-runtime/src/skills/registry.ts")) as {
		SkillRegistry: new (
			root: string,
			metrics: unknown,
		) => { tools: Array<Record<string, unknown>> };
	};

	// 替身：工具工厂只在**执行**时用到它们，构造期不需要真实实现。
	const metrics = new Proxy({}, { get: () => () => undefined });
	const stub = new Proxy({}, { get: () => () => undefined });

	const { tools } = cfg.resolveToolsWithClient(metrics, { registry: stub, coordinator: stub });
	const skillRegistry = new skillsMod.SkillRegistry("./skills", metrics);
	const all = [...tools, ...skillRegistry.tools];

	if (all.length < MIN_REGISTERED) {
		console.error(
			`✗ 只注册到 ${all.length} 个工具（< ${MIN_REGISTERED}）——环境缺失导致测量不可信，判 fail-closed。`,
		);
		process.exit(1);
	}

	const ensemble = tiering.buildToolEnsemble(all, true);
	const active = new Set(ensemble.activeToolNames);
	const rows = ensemble.registered
		.filter((t) => active.has(String(t.name)))
		.map((t) => {
			const text = toolText(t as never);
			return { name: String(t.name), chars: text.length, tokens: approxTokens(text) };
		})
		.sort((a, b) => b.tokens - a.tokens);

	const total = rows.reduce((sum, r) => sum + r.tokens, 0);
	console.log(`常驻工具 ${rows.length} 个（注册 ${all.length}），schema+描述 ≈ ${total} approx tokens（预算 ${BUDGET}）`);
	console.log("Top 10：");
	for (const r of rows.slice(0, 10)) console.log(`  ${r.name.padEnd(28)} ${String(r.tokens).padStart(6)} tok  ${r.chars} chars`);

	if (total > BUDGET) {
		console.error(`✗ 常驻工具 schema 预算超限：${total} > ${BUDGET}（approx tokens）。`);
		console.error("  处置：瘦身 top offenders 的 description/parameters，或按 tiering 准绳下沉到延迟集。");
		process.exit(1);
	}
	console.log("✓ 常驻工具 schema 预算在限内。");
}

void main();
