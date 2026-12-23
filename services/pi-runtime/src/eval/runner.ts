/**
 * L1 行为回归 runner（W1b · Round 2 §07.1）。
 *
 * ## L1 runner 到底做什么（一句话）
 *
 * 把 `golden-cases.ts` 里的 12 条 case 逐条**真的发给模型跑一遍**，
 * 收回来的行为与 `evaluateCase()` 的判据比对，产出一份**可 diff 的通过率 + 失败明细**。
 *
 * ## 为什么必须有它（没有它会怎样）
 *
 * 现状是「改了提示词 → CI绿 → 上线」，但**没有任何机制回答「这次改动让模型行为变好了还是变坏了」**。
 * 后果具体表现为：
 *
 * - W4（规则重写）只能靠人肉感觉决定怎么写 ⇒ 改完不知道有没有反复；
 * - 出了「假称已出图」类事故，事后无法判断是提示词退化还是模型抖动；
 * - 规则越加越多（M3 口径），**没有任何数据说明它们是否真的生效**。
 *
 * ⭐ L1 runner 的价值不是「自动判对错」，而是**给「改提示词」这件事装上回滚依据**：
 * 改前跑一次拿到 baseline，改后再跑一次做对比。没有它，改提示词就是赌博。
 *
 * ## 三条设计红线
 *
 * 1. ⭐ **`error` 与 `fail` 严格分离**。上游 503 / 超时是**环境问题**，
 *    混进通过率会让「网络抖了」看起来像「模型行为变坏」⇒ **诱导人去改不该改的提示词**。
 * 2. ⭐ **passRate 分母只含 pass+fail**。error 不进分母（理由同上）。
 *    error 占比高时报告自报 `degraded`，一眼看出「这轮环境不对，别信这个数」。
 * 3. ⭐ **一条 case 的失败信息必须能直接定位**（期望调 A、实际调了 B），
 *    让人不翻日志就知道该改什么。
 *
 * ## 为什么首批不接 `vitest-evals`
 *
 * `evalHarnessTable` 的 pass-rate lift 需要 **baseline vs candidate 两次运行**才成立。
 * 首批更重要的是「先能跑出可信的单次结果」，故本模块只产出结构化报告，
 * baseline/candidate 的对比留给下一层（判据与报告形态已为此预留：`usage` 汇总 + 可 diff 报告）。
 */
import {
	runEvalCase,
	fetchCanvasNodeCount,
	fetchCanvasState,
	type RuntimeDriverOptions,
	type RuntimeRunResult,
} from "./driver.js";
import {
	GOLDEN_CASES,
	evaluateCase,
	evaluateStep,
	evaluateMultiStep,
	type GoldenCase,
	type GoldenStep,
	type CanvasSnapshot,
	type IdentityObservation,
	type PlanSnapshot,
} from "./golden-cases.js";
import { loadStaticPromptForEval, type StaticPromptResult } from "./registry.js";
import type { EvalTranscript } from "./transcript.js";

/**
 * usage 取数单源（2026-11-16 生产复测修复）：driver 的 snapshot 投影落在 `run.usage`，
 * 历史 SSE usage 事件落在 `run.transcript.usage`；顶层优先、transcript 回落。
 * 生产复测实证：snapshot `{cacheRead:31872}` 真实存在，但旧 runner 只读 transcript
 * ⇒ 报告无 cache 字段，成本对照链静默断裂。
 */
export function pickRunUsage(
	run: Pick<RuntimeRunResult, "usage" | "transcript">,
): EvalTranscript["usage"] | undefined {
	return run.usage ?? run.transcript.usage;
}

/**
 * 多次执行（含 error 补跑）的 usage 汇总：成本按**真实执行次数**计费，
 * 多数表决后的 CaseResult 必须带全部 attempt 的消耗，否则报告 token 归零。
 */
export function collectAttemptUsage(
	results: readonly Pick<CaseResult, "usage">[],
): EvalTranscript["usage"] | undefined {
	return sumUsage(results.map((r) => r.usage));
}

/**
 * 单条 case 的判定。
 *
 * ⭐ `error` / `fail` / `skipped` **三态分离**，每一态都对应完全不同的处置：
 *
 * | 态 | 含义 | 处置 |
 * |---|---|---|
 * | `pass` | 行为符合预期 | 无 |
 * | `fail` | 行为不符（真问题） | 改提示词 / 修工具 |
 * | `error` | 环境问题（上游/凭据/网络） | 重跑或修环境，**别改提示词** |
 * | `skipped` | **本 runner 跑不了这条**（需外部动作） | 补环境后单跑，**不计入通过率** |
 *
 * `skipped` 与 `error` 必须分开：前者是「主动不跑」（harness 能力边界），
 * 后者是「跑了但挂了」（环境故障）。混为一谈会让「4 条跑不了」看起来像
 * 「4 条环境坏了」—— 而正确处置完全不同。
 */
export type Verdict = "pass" | "fail" | "error" | "skipped";

export interface CaseResult {
	caseId: string;
	verdict: Verdict;
	/** 失败明细（verdict=fail 时是行为问题；=error 时是运行错误；=skipped 时是跳过原因）。 */
	failures: string[];
	/** verdict=skipped 时的原因（人话，能直接贴进报告）。 */
	skipReason?: string;
	durationMs: number;
	/** 实际调用的工具名序列（供人工核对，也便于报告 diff）。 */
	toolNames: string[];
	/**
	 * ⭐ 本条 case实际跑了几次（`repeat` 默认 1；设了 repeat>1 时等于它）。
	 * 单次结果 = 抽签，repeat 是把它变成「多数表决」。见 `GoldenCase.repeat`。
	 */
	attempts?: number;
	/**
	 * ⭐ 各次 attempt 的判定序列（`["pass","fail","pass"]`）。
	 * ⭐ **必须记进报告**：只报最终 verdict 会让人以为「一次就定了」，
	 * 而真相是「3 次里过了 2 次」—— 这两者的排查含义完全不同。
	 */
	attemptVerdicts?: Verdict[];
	/**
	 * ⭐ **因 `error`（限流/网络等环境问题）而废弃、未进表决**的 attempt 次数。
	 *
	 * 为什么必须记：`attemptVerdicts` 只有真实票，不写这个数就看不出
	 * 「2/3 通过」到底是跑了 3 次还是跑了 5 次（含 2 次被限流）。
	 */
	errorAttempts?: number;
	usage?: EvalTranscript["usage"];
	/**
	 * ⭐ C-1b（§8.7）：本条 case 实际使用的模型 id（/sessions 响应透传）。
	 * 报告固定展示——跨 run 基线对比前先核一致，模型静默升级 otherwise 不可见。
	 */
	model?: string;
	/**
	 * ⭐ P0 观测修复（2026-11-15，D3）：provider id（/sessions 响应透传，与 model 同构）。
	 * 纯报告元信息、不参与判据——BYOK 多渠道对比（如 deepseek-v4-flash vs deepseek-chat）
	 * 与「静默回落 platform」归因靠它区分（byok-<sha1> vs agnes）。
	 */
	provider?: string;
	/** C-1b：identity 断裂观测——断裂次数（§8.6，只观测不计分）。 */
	identityBroken?: number;
	/** C-1b：identity 断裂观测——观测次数（每个标注计一次）。 */
	identityObserved?: number;
	/** C-1b：多轮 case 的步数（单轮 case 无此字段）。 */
	stepCount?: number;
	/** C-1b：各步 verdict 序列（多轮 case；与 attemptVerdicts 语义区分——这是步内维度）。 */
	stepVerdicts?: Verdict[];
}

export interface RunSummary {
	total: number;
	pass: number;
	fail: number;
	error: number;
	/** ⭐ 本runner 跑不了的case 数（需外部动作，如「用户点确认」）。 */
	skipped: number;
	/** pass / (pass + fail)。⭐ error 不进分母；空集为 0（不是 NaN）。 */
	passRate: number;
	/** ⭐ error 占比过半 ⇒ 标记「这轮环境不对」，报告需自报避免误读。 */
	degraded: boolean;
	totalTokens: number;
	totalOutputTokens: number;
	/** B-1 cache 对照（小刀 2026-11-16）：全 run cache_read 汇总；无数据省略为 undefined。 */
	totalCacheReadTokens?: number;
	totalCacheWriteTokens?: number;
	/** 人类可读报告。 */
	report: string;
	/** 结构化明细，供 baseline vs candidate 对比。 */
	results: CaseResult[];
	/** 所有失败明细（每行带 caseId，便于直接贴 issue）。 */
	failures: string[];
	/**
	 * ⭐ 本轮用的静态段来源信息（方案 A）。
	 *
	 * **必须记进 baseline**：只存通过率而不存「测的是哪版权限」，
	 * 三天后没人说得清这份数据对应的是哪个规则集。
	 */
	staticPrompt?: StaticPromptResult;
	/**
	 * ⭐ 方案 A 的**已知盲区**，写进报告而不只是注释 ——
	 * 否则会有人拿「方案 A 跑通了」论证「装配层没问题」。
	 */
	coverageNote?: string;
	/** 本轮用的真实画布 id（方案 B）。 */
	canvasSessionId?: string;
	/** C-1b：identity 断裂观测汇总（broken/observed——§8.6 只观测不计分）。 */
	identity?: IdentityObservation;
}

/**
 * 判一条 case 的 verdict。
 *
 * ⭐ `error` 优先于 `fail`：跑挂了就没有「行为对不对」这回事。
 * 若顺序反过来，上游 503 会让报告出现「应该调 propose_generation 却调了别的」
 * 这类**凭空捏造的失败原因** —— 而实际根因是网络。
 *
 * 返回结构化对象而非 `"pass"` / `"fail: xxx"` 字符串：字符串前缀解析容易在
 * 改文案时静默出错（`fail:` 与 `failure:` 只差一个字母），而 verdict 是
 * 要进报告并驱动 passRate 计算的关键字段，**不该靠字符串约定承载**。
 */
export function verdictOf(
	testCase: GoldenCase,
	transcript: EvalTranscript,
	canvas?: CanvasSnapshot,
): { verdict: Verdict; failures: string[] } {
	if (transcript.errors.length > 0) {
		return { verdict: "error", failures: [...transcript.errors] };
	}
	const { passed, failures } = evaluateCase(testCase, transcript, canvas ? { canvas } : undefined);
	return { verdict: passed ? "pass" : "fail", failures: passed ? [] : [...failures] };
}

/**
 * 多轮 steps case 的整链判定（C-1b §3.1）。
 *
 * ⭐ error 优先红线与单轮同构：**任一步** transcript.errors 非空 ⇒ 整条 error
 * （3 步跑到第 2 步限流，第 3 步的「没拆」是环境连带，不是行为问题——
 * 把它读成 fail 会诱导改提示词，正是三红线要防的事）。
 * error 时 identity 观测不计（没跑成就没有观测意义）。
 */
export function verdictOfSteps(
	steps: readonly GoldenStep[],
	transcripts: readonly EvalTranscript[],
	canvas?: CanvasSnapshot,
): {
	verdict: Verdict;
	failures: string[];
	identity: IdentityObservation;
	stepVerdicts: Verdict[];
} {
	// ① error 优先：逐步检查运行错误
	const stepErrors: string[] = [];
	for (const [i, t] of transcripts.entries()) {
		if (t && t.errors.length > 0) for (const e of t.errors) stepErrors.push(`step[${i}] ${e}`);
	}
	if (stepErrors.length > 0) {
		// 任一步运行错误 ⇒ 全链 error（未跑到的步连带 error——它们不是行为问题）
		const errs: Verdict[] = transcripts.map(() => "error");
		return {
			verdict: "error",
			failures: stepErrors,
			identity: { broken: 0, observed: 0 },
			stepVerdicts: errs,
		};
	}
	// ② 行为判定（evaluateMultiStep：failures 带 step[N] 前缀 + identity 观测）
	const r = evaluateMultiStep(steps, transcripts, canvas ? { canvas } : undefined);
	// ③ per-step verdict（报告粒度；用 evaluateStep 重算一次——纯函数零成本）
	const stepVerdicts: Verdict[] = [];
	const snapshots: (PlanSnapshot | null)[] = [];
	for (const [i, step] of steps.entries()) {
		const t = transcripts[i];
		const prev = i > 0 ? snapshots[i - 1] : null;
		const isLast = i === steps.length - 1;
		const j = evaluateStep(step, t, prev, isLast && canvas ? { canvas } : undefined);
		snapshots.push(j.snapshot);
		stepVerdicts[i] = j.failures.length === 0 ? "pass" : "fail";
	}
	return {
		verdict: r.passed ? "pass" : "fail",
		failures: r.passed ? [] : r.failures,
		identity: r.identity,
		stepVerdicts,
	};
}

/**
 * error 占比过半 ⇒ degraded。
 *
 * ⭐ 分母是 **total**（含 error），不是 `pass + fail`。这个区别是本函数
 * 存在的全部意义（实测踩到）：`judged > 0` 的写法在「**全部 error**」时
 * `judged === 0` ⇒ 返回 false ⇒ **最该报警的场景反而不报**。
 * 而「全部 error」恰恰是最典型的环境故障（凭据失效/上游全挂）。
 *
 * 另：`error === total` 时通过率已无意义（0/0），必须显式降级而不是给 0%。
 */
function isDegraded(pass: number, fail: number, error: number): boolean {
	const total = pass + fail + error;
	if (total === 0) return false;
	return error / total > 0.5;
}

/** 汇总一份报告。纯函数（可单测）。 */
export function summarize(
	results: CaseResult[],
	meta?: { staticPrompt?: StaticPromptResult; coverageNote?: string; canvasSessionId?: string },
): RunSummary {
	const pass = results.filter((r) => r.verdict === "pass").length;
	const fail = results.filter((r) => r.verdict === "fail").length;
	const error = results.filter((r) => r.verdict === "error").length;
	// ⭐ skipped 不进passRate 分母，也不算 error —— 它是「没跑」，不是「跑坏了」。
	const skipped = results.filter((r) => r.verdict === "skipped").length;
	const judged = pass + fail;
	// ⭐ 分母只取 judged：error 是环境问题，混进分母会把网络抖动
	// 呈现成「模型行为变坏」⇒ 诱导改提示词。
	const passRate = judged === 0 ? 0 : pass / judged;
	const totalTokens = results.reduce((sum, r) => sum + (r.usage?.total ?? 0), 0);
	const totalOutputTokens = results.reduce((sum, r) => sum + (r.usage?.output ?? 0), 0);
	// cache 汇总（可选字段聚合：任一 case 带数据即产出，全无则 undefined 不进报告）
	const withCache = results.filter((r) => r.usage?.cacheRead !== undefined || r.usage?.cacheWrite !== undefined);
	const totalCacheReadTokens = withCache.some((r) => r.usage?.cacheRead !== undefined)
		? withCache.reduce((sum, r) => sum + (r.usage?.cacheRead ?? 0), 0)
		: undefined;
	const totalCacheWriteTokens = withCache.some((r) => r.usage?.cacheWrite !== undefined)
		? withCache.reduce((sum, r) => sum + (r.usage?.cacheWrite ?? 0), 0)
		: undefined;
	const degraded = isDegraded(pass, fail, error);
	const failures = results
		.filter((r) => r.failures.length > 0)
		.map((r) => `${r.caseId}: ${r.failures.join("; ")}`);

	const header = degraded
		? `⚠️ **degraded**：${error}/${results.length} 条因运行错误未参与判定，本轮通过率不代表模型行为（先查上游/凭据）`
		: "";
	// ⭐ skipped 单列一节：让「这轮没覆盖什么」显式可见，而不是悄悄从分母里消失。
	const skipSection =
		skipped > 0
			? [
					`skip ${skipped} 条（本 harness 跑不了，需外部动作；未计入通过率）：`,
					...results
						.filter((r) => r.verdict === "skipped")
						.map((r) => `  - ${r.caseId}：${r.skipReason ?? r.failures.join("; ")}`),
				]
			: [];
	// ⭐⭐ 多次执行的 case 单列一节：**只报最终 verdict 会让人以为「一次就定了」**，
	// 而真相是「3 次里过了 2 次」—— 这两者排查含义完全不同。
	// 例：「3次里 2 次过」是抖动；「3 次全不过」是真问题。
	const repeatedSection = results
		// ⭐ 含「有废票（补跑）」的 case 也要进这一节：否则「1/1 通过」看起来像一次定论，
		// 实际是「补跑 2 次仍被限流，只剩 1 张真实票」。
		.filter((r) => (r.attempts ?? 1) > 1 || (r.errorAttempts ?? 0) > 0)
		.map(
			(r) =>
				`  ${r.caseId}：${r.attemptVerdicts?.join(" / ") || "(无有效票)"} ⇒ ${r.verdict}` +
				`（${(r.attemptVerdicts ?? []).filter((v) => v === "pass").length}/${r.attempts} 通过` +
				((r.errorAttempts ?? 0) > 0 ? `；另有 ${r.errorAttempts} 次环境 error 已补跑、不计票` : "") +
				`）`,
		);
	const repeatSection =
		repeatedSection.length > 0
			? [`多数表决明细（行为有随机性，单次 pass/fail 不构成结论）：`, ...repeatedSection]
			: [];
	// ⭐ C-1b：identity 断裂观测区块（§8.6，只观测不计分）。
	// 口径必须在报告里写明：content 逐字不存活即计断裂（保守口径，宁可高估——
	// 措辞变但意图同也会计入；数字含义是「断裂率上界」）。
	const identityAgg = results.reduce(
		(acc, r) => ({
			broken: acc.broken + (r.identityBroken ?? 0),
			observed: acc.observed + (r.identityObserved ?? 0),
		}),
		{ broken: 0, observed: 0 },
	);
	const identitySection =
		identityAgg.observed > 0
			? [
					`identity 断裂观测（§8.6，**只观测不计分**；保守口径=content 逐字不存活即计，数字是断裂率上界）：` +
						`${identityAgg.broken}/${identityAgg.observed} 断裂`,
					...results
						.filter((r) => (r.identityObserved ?? 0) > 0)
						.map((r) => `  - ${r.caseId}：${r.identityBroken}/${r.identityObserved}`),
				]
			: [];
	// ⭐ C-1b（§8.7）：本轮实际模型 id 集合——跨 run 基线对比前先核一致。
	const modelsUsed = [...new Set(results.map((r) => r.model).filter(Boolean))] as string[];
	const modelLine = modelsUsed.length > 0 ? [`模型：${modelsUsed.join(", ")}（§8.7 跨 run 对比前先核一致）`] : [];
	// ⭐ P0 D3：provider 集合（byok-<sha1> vs agnes）——多渠道对比 / 静默回落归因。
	const providersUsed = [...new Set(results.map((r) => r.provider).filter(Boolean))] as string[];
	const providerLine = providersUsed.length > 0 ? [`provider：${providersUsed.join(", ")}（P0 D3；byok-<sha1>=自建渠道 / agnes=platform）`] : [];
	const lines = [
		header,
		`L1 行为回归：${pass}/${judged} 通过（${(passRate * 100).toFixed(1)}%）· fail ${fail} · error ${error} · skip ${skipped}`,
		`token：total ${totalTokens}（output ${totalOutputTokens}）` +
			(totalCacheReadTokens !== undefined ? `；cache_read ${totalCacheReadTokens}` : ""),
		...(meta?.staticPrompt
			? [
					`规则集：registry ${meta.staticPrompt.registryVersion} hash=${meta.staticPrompt.registryHash} ` +
						`chars=${meta.staticPrompt.chars}` +
						(meta.staticPrompt.degraded ? " ⚠️**degraded（读不到磁盘，用了内嵌回退常量）**" : "") +
						` | 生效规则：${meta.staticPrompt.appliedIds.join(", ")}`,
				]
			: []),
			...(meta?.canvasSessionId
			? [`画布：canvasSessionId=${meta.canvasSessionId}（真实 Nest 画布，工具可回查）`]
			: []),
		...modelLine,
		...providerLine,
		...identitySection,
		...(meta?.coverageNote ? [`⚠️ 覆盖盲区：${meta.coverageNote}`] : []),
		...skipSection,
		...repeatSection,
		...results
			.filter((r) => r.verdict === "fail" || r.verdict === "error")
			.map(
				(r) =>
					`  [${r.verdict}] ${r.caseId} (${r.durationMs}ms${(r.attempts ?? 1) > 1 ? `, ${r.attempts} 次` : ""}${r.model ? `, model=${r.model}` : ""}${r.provider ? `, provider=${r.provider}` : ""}${r.stepVerdicts ? `, steps=${r.stepVerdicts.join("/")}` : ""})：${r.failures.join("; ")}`,
			),
	]
		.filter(Boolean)
		.map((l) => String(l));

	return {
		total: results.length,
		pass,
		fail,
		error,
		skipped,
		passRate,
		degraded,
		totalTokens,
		totalOutputTokens,
		...(totalCacheReadTokens !== undefined ? { totalCacheReadTokens } : {}),
		...(totalCacheWriteTokens !== undefined ? { totalCacheWriteTokens } : {}),
		report: lines.join("\n"),
		results,
		failures,
		...(identityAgg.observed > 0 ? { identity: identityAgg } : {}),
		...(meta?.staticPrompt ? { staticPrompt: meta.staticPrompt } : {}),
		...(meta?.coverageNote ? { coverageNote: meta.coverageNote } : {}),
		...(meta?.canvasSessionId ? { canvasSessionId: meta.canvasSessionId } : {}),
	};
}

/**
 * `--json` 报告序列化（唯一实现点；cli.ts 与单测共用，保证报告与退出码同源）。
 *
 * ⚠️ 顶层 `degraded` = 本轮环境退化（`isDegraded`），与 cli 的 exit 2 同源；
 *    staticPrompt 的降级另记 `staticPromptDegraded`，**绝不可复用同名键**：
 *    `JSON.stringify` 对重复键只保留最后一个，旧实现里静态段 `degraded:false`
 *    会静默覆盖顶层 `degraded:true`，产出「报告写 false、退出码却是 2」的自相矛盾。
 */
export function formatJsonReport(
	summary: RunSummary,
	provisioned?: { title: string; seeded: number; archiveTitle: string },
): string {
	return `${JSON.stringify(
		{
			pass: summary.pass,
			fail: summary.fail,
			error: summary.error,
			total: summary.total,
			passRate: summary.passRate,
			degraded: summary.degraded,
			totalTokens: summary.totalTokens,
			...(summary.canvasSessionId ? { canvasSessionId: summary.canvasSessionId } : {}),
			...(provisioned
				? {
						canvasProvisioned: true,
						canvasTitle: provisioned.title,
						canvasSeeded: provisioned.seeded,
						canvasArchivedAs: provisioned.archiveTitle,
					}
				: {}),
			...(summary.staticPrompt
				? {
						registryHash: summary.staticPrompt.registryHash,
						registryVersion: summary.staticPrompt.registryVersion,
						chars: summary.staticPrompt.chars,
						appliedIds: summary.staticPrompt.appliedIds,
						staticPromptDegraded: summary.staticPrompt.degraded,
					}
				: {}),
			results: summary.results,
		},
		null,
		2,
	)}\n`;
}

export interface L1RunOptions extends RuntimeDriverOptions {
	/** 只跑这些 case id（缺省跑全部）。用于快速迭代单条。 */
	only?: string[];
	/** 单条 case 之间的间隔（ms）。⚠️ 默认给 500：连续打模型容易被限流，
	 * 而限流会伪装成「模型行为不符」。 */
	intervalMs?: number;
	/**
	 * ⭐⭐ 某个 attempt 判 `error` 时**补跑**的上限（缺省 2）。
	 *
	 * 为什么需要：`error`（限流/网络）不参与表决，但它**占掉一次尝试**。
	 * 实测（2026-10-06）`tool-discovery-001` 三次里两次撞 429
	 * ⇒ 「多数表决」退化成**一票定生死**，而报告里仍写着「3 次」——
	 * 判据可信度被环境噪声偷走却不显形。
	 * 补跑把票补满，并把废票数如实记进 `errorAttempts`。
	 *
	 * ⚠️ 置 0 = 关闭补跑（保持旧的「error 直接占票」行为）。
	 */
	errorRetries?: number;
	/** 进度回调（每条跑完触发，便于长跑时看进度）。 */
	onProgress?: (done: number, total: number, result: CaseResult) => void;
	/** 单条 case 的超时（覆盖 driver 默认）。 */
	caseTimeoutMs?: number;
	/**
	 * ⭐ 静态段（systemPrompt）。**不给就用真实规则集现装配**（方案 A）。
	 *
	 * 为什么不给默认值是错的：首跑时driver 传的是一句极简提示词，
	 * 模型在无规则环境里对每条 case 都反复探索工具、跑满超时
	 * ⇒ **测到的是「另一个 prompt 的行为」**，不是生产行为。
	 */
	staticPrompt?: string;
	/** 跳过 requiresConfirm 的 case（缺省 true）。置 false 可用来验证「跳过是否合理」。 */
	skipBlocking?: boolean;
	/** 规则集装配信息，仅用于报告（由 runL1 内部填）。 */
	registryInfo?: StaticPromptResult;
	/**
	 * ⭐ 真实 Nest userId（画布工具做归属校验）。
	 * **不传 = 每条 case 都会 4xx 超时**（见 `EvalCaseInput.userId` 的说明）。
	 */
	userId?: string;
	/**
	 * ⭐ 真实画布会话 id。
	 *
	 * ⚠️⚠️ **不传就不该跑**：`canvasSessionId` 缺省会回落到 pi 会话键
	 * （`eval-xxx`），而那是**不存在的 id** ⇒ 查画布必然 4xx ⇒ 模型反复重试、
	 * 评测只能拿到超时。首跑 7 条全超时就是这个原因。
	 *
	 * ⇒ 未传时 `runL1` **直接抛错**而不是跑一遍拿超时 ——
	 * 「拿不到数据」和「数据说明行为不符」必须区分，否则会误判成行为问题。
	 */
	canvasSessionId?: string;

	/**
	 * ⭐ Nest 侧连接信息，**仅用于跑之前的画布规模预检**（见 `requiresCanvasNodes`）。
	 *
	 * 为什么要预检：2026-10-05 实测发现同一条 case 换个画布就 1/3 → 3/3
	 * ⇒ 「模型不行」与「环境不对」在结果里长得一模一样。
	 *
	 * 典型来源（pi-runtime pod 内）：
	 * - `baseUrl`: `process.env.NEST_BASE_URL`（如 `http://10.1.0.12:5100/api`）
	 * - `token`:   `process.env.NEST_SERVICE_TOKEN`
	 */
	nest?: { baseUrl: string; token: string };
}

/**
 * 跑一轮 L1 行为回归。
 *
 * ⭐ **串行执行，不并发**。理由：并发会让限流/超时互相污染，
 * 一次「上游 503」到底是模型波动还是自己打太猛造成的，无从区分 ——
 * 而这正是 `error` 判定要保护的边界。
 */
export async function runL1(options: L1RunOptions): Promise<RunSummary> {
	const cases = options.only?.length
		? GOLDEN_CASES.filter((c) => options.only?.includes(c.id))
		: GOLDEN_CASES;
	if (cases.length === 0) {
		throw new Error(`no golden cases matched: only=${JSON.stringify(options.only ?? null)}`);
	}
	// ⭐⭐ 没有真实画布就**直接抛**，不跑一遍拿超时。
	// 为什么：缺 `canvasSessionId` 时 driver 会回落到 pi 会话键（`eval-xxx`），
	// 那是**不存在的 id** ⇒ 模型每次查画布都 4xx ⇒ 反复重试直到超时。
	// 实测 7 条全 120s 超时、`get_canvas_summary` 22 次 4xx。
	// ⇒ 「拿不到数据」必须与「数据说明行为不符」严格区分，否则会误判成
	// 「模型行为退化」—— 而正确处置是传对参数重跑。
	const needsCanvas = cases.some((c) => !c.requiresConfirm);
	// ⭐⭐ 环境预检：画布规模不够就**直接抛**，不跑一遍产出误导数据。
	// 判据来自各 case 的 `requiresCanvasNodes`（未声明 = 不检查）。
	//
	// 为什么必须前置：2026-10-05 实测 `tool-discovery-001` 在 2 节点画布上
	// 3 次只过 1 次（模型「先查数量、发现对不上就问用户」——此环境下是**合理行为**），
	// 换 63 节点画布则 3/3 通过。**仅换画布就 1/3 → 3/3**。
	// ⇒ 不预检就会把「环境不对」读成「模型不行」，进而改本来正确的 prompt。
	const needNodes = cases
		.filter((c) => typeof c.requiresCanvasNodes === "number")
		.map((c) => ({ id: c.id, min: c.requiresCanvasNodes as number }));
	if (needNodes.length > 0) {
		if (!options.nest) {
			throw new Error(
				`以下 case 声明了画布规模前提，但没传 nest 连接信息：\n` +
					needNodes.map((n) => `  ${n.id}：需要 ≥ ${n.min} 个节点`).join("\n") +
					`\n怎么传：{ nest: { baseUrl: process.env.NEST_BASE_URL, ` +
					`token: process.env.NEST_SERVICE_TOKEN } }（pi-runtime pod 内可直接取到）。\n` +
					`不传会怎样：跑出来的通过率会因「画布太小、模型合理地先确认」而虚低，` +
					`看起来像模型行为有问题—— 实测 2 节点画布 1/3、63 节点画布 3/3。`,
			);
		}
		const probe = await fetchCanvasNodeCount(options.nest, {
			canvasSessionId: options.canvasSessionId ?? "",
		});
		if ("error" in probe) {
			throw new Error(
				`画布规模预检失败（无法判断环境是否满足前提）：\n  ${probe.error}\n` +
					`受影响 case：${needNodes.map((n) => `${n.id}(需≥${n.min})`).join("、")}\n` +
					`⚠️ 这属于**环境问题**，不是模型问题 —— 不要据此改提示词。`,
			);
		}
		const tooSmall = needNodes.filter((n) => probe.nodeCount < n.min);
		if (tooSmall.length > 0) {
			throw new Error(
				`画布节点数不满足 case 前提：实际 ${probe.nodeCount} 个\n` +
					tooSmall.map((n) => `  ${n.id}：需要 ≥ ${n.min} 个`).join("\n") +
					`\n⚠️ 这是**环境问题**，不是模型问题。\n` +
					`实测对照（同一份prompt、同一模型）：2 节点 ⇒ 1/3 通过；63 节点 ⇒ 3/3 通过。\n` +
					`怎么修：换一个节点数达标的画布重跑（别放宽判据 —— 那是把环境问题` +
					`伪装成模型不行）。`,
			);
		}
	}
	if (needsCanvas && (!options.canvasSessionId || !options.userId)) {
		throw new Error(
			`L1 需要真实画布上下文才能跑（非 requiresConfirm 的 case 会调画布工具）：\n` +
				`  canvasSessionId = ${options.canvasSessionId ?? "（未传）"}\n` +
				`  userId          = ${options.userId ?? "（未传）"}\n` +
				`不传会怎样：driver 回落到 pi 会话键（不存在的 id）⇒ 画布工具全 4xx ` +
				`⇒ 模型反复重试 ⇒ 每条 case 跑满超时。\n` +
				`怎么拿：见 docs 里 L1 评测说明（用测试账号登录 Nest 换一个已有画布 / 新建画布）。`,
		);
	}
	const intervalMs = options.intervalMs ?? 500;
	const results: CaseResult[] = [];

	// ⭐ 方案 A：用**真实规则集**装配静态段。给显式 staticPrompt 才用之，
	// 否则现装（读prompt-registry + 生产的共享装配入口，见 registry.ts）。
	// 装配失败**直接抛**不降级：拿不到规则集就跑出来的行为数据
	// 对应的是「不知道是哪个 prompt」⇒ 不该产出 baseline。
	// 只装一次，两个用途（给 driver 的 prompt + 报告里的元信息）。
	// ⚠️ 显式给了 staticPrompt 就**不装** registry：装配要读磁盘 + import 生产 loader，
	// 那是「跑真实回归」才需要的；测试传prompt 是为了**隔离**这两件事。
	// ⭐ P2 后**不再传任何尾部**：此前本行传 `extraTail: PLAN_CONVENTION_TAIL`
	// （生产已于 C1 删除该教学段 ⇒ eval 测的是生产不存在的 prompt）⇒ 现已消除。
	const registryInfo = options.staticPrompt ? undefined : await loadStaticPromptForEval();
	const staticPrompt = options.staticPrompt ?? registryInfo!.prompt;
	// ⚠️ 覆盖盲区：方案 A 绕过了 Nest 的 PiPromptAssembler 的**动态段**部分。
	// 这句会进baseline 报告 —— 不写的话会有人拿「A 跑通了」论证装配层没问题。
	// ⭐ P2 后**静态段**已与生产同源（同一 `assembleStaticSegment` 函数），
	// 剩余盲区只有动态段（画布快照 / 侧栏素材 / skills index / `<tool_guidelines>`）。
	const coverageNote =
		"方案 A 的**静态段与生产同源**（P2：共用 `assembleStaticSegment`，逐字节相等）；" +
		"**未覆盖 Nest 动态段**（画布快照 / 侧栏素材 / skills index / `<tool_guidelines>` 段）。" +
		"补齐需方案 B（runner 经 Nest 跑）。";

	for (const [i, testCase] of cases.entries()) {
		const started = Date.now();
		// ── C-1b：requiresCleanCanvas 预检（实施 spec §4 画布污染裁决）──
		// 画布无重置能力 ⇒ 需要「精确初始态」的 case 在跑之前核画布当前规模：
		// 已超过收尾判据允许的上界 ⇒ 直接 error（环境问题），绝不静默跑脏画布
		// 产出误导数据。预检失败同样归 error（探针失效 ≠ 画布超限）。
		if (testCase.requiresCleanCanvas) {
			const cleanErr = await precheckCleanCanvas(testCase, options);
			if (cleanErr) {
				const pre: CaseResult = {
					caseId: testCase.id,
					verdict: "error",
					failures: [cleanErr],
					durationMs: Date.now() - started,
					toolNames: [],
				};
				results.push(pre);
				options.onProgress?.(i + 1, cases.length, pre);
				continue;
			}
		}
		// ⭐⭐ 行为类 case 的「抽签」问题：同一 prompt 同一话术，模型行为本身随机。
		// A/B 实测（arrange_nodes）：改过 desc 7/10、现状 3/11⇒ B 组不是 0%，
		// 说明**单次 pass/fail 表达的是「抽中没抽中」而不是「行为对不对」**。
		// ⇒ 跑 `repeat` 次按多数表决；`error` 不参与投票（环境问题不是行为问题，
		// 理由同verdictOf 的 error 优先原则）。
		// ⭐ C-1b：steps case 强制 repeat=1（3 步 × 2–4 次 LLM 调用/步，repeat 3
		// 成本不可接受；抖动兜底改由「全集跑通 ≥2 轮跨 run 对比」——实施 spec §3.1
		// 显式例外，登记在案；L0 校验同时锁结构，这里兜底防程序化构造绕过）。
		const repeat = testCase.steps ? 1 : Math.max(1, testCase.repeat ?? 1);
		// ⭐ skipped 必须**在重复之前**判定：requiresConfirm 的 case 跑 N 次
		// 毫无意义（每次都会立刻返回 skipped），却要白等 N 个 interval。
		if (testCase.requiresConfirm) {
			const one = await runOneAttempt(testCase, options, staticPrompt);
			results.push({ ...one, attempts: 1, attemptVerdicts: [one.verdict] });
			options.onProgress?.(i + 1, cases.length, results[results.length - 1]);
			if (i < cases.length - 1 && intervalMs > 0) await sleep(intervalMs);
			continue;
		}
		const attemptVerdicts: Verdict[] = [];
		const attemptResults: CaseResult[] = [];
		// ⭐⭐ error 补跑：`error` 不投票但**占票位** ⇒ 不补跑就等于让环境噪声
		// 直接决定判据强度（实测 3 次里 2 次 429 ⇒ 实际只有 1 票）。
		// 只对 `error` 补；`pass/fail` 是真实票，不重跑（重跑会洗掉抖动这一测量对象）。
		const errorRetries = Math.max(0, options.errorRetries ?? 2);
		let errorAttempts = 0;
		const errorResults: CaseResult[] = [];
		let attempt = 0;
		// 目标：拿满 `repeat` 张**真实票**；上界 = repeat + errorRetries（总尝试次数）。
		// ⭐ 语义要清楚：`error` **永不投票**，只消耗尝试预算。
		//（若让「预算用尽的 error 去占票位」，就退回成本次要修的毛病：
		//  票数看着是 3，实际只有 1 张真实票 —— 判据强度被偷走却不显形。）
		// 拿不满时如实报 `attempts`（真实票数）+ `errorAttempts`（废票数），由报告呈现。
		const maxAttempts = repeat + errorRetries;
		while (attemptVerdicts.length < repeat && attempt < maxAttempts) {
			attempt++;
			if (attempt > 1 && intervalMs > 0) await sleep(intervalMs);
			const r = await runOneAttempt(testCase, options, staticPrompt);
			if (r.verdict === "error") {
				// 废票：如实记录，但不占表决票位
				errorAttempts++;
				errorResults.push(r);
				continue;
			}
			attemptVerdicts.push(r.verdict);
			attemptResults.push(r);
		}
		// ⭐ 多数表决：只在pass / fail 之间比，error 不投票。
		// 理由：error 是「环境挂了」而非「行为不符」，把它算成fail 会把限流
		// 伪装成行为退化（= 本 runner 三条红线之一要防的事）。
		// 全error ⇒ verdict=error（环境问题，如实报）。
		// ⚠️ 走到这里还全 error，说明**连补跑都失败**（errorRetries 用尽）——
		// 报告里必须同时给出废票数，否则「error」看不出严重程度。
		const passN = attemptVerdicts.filter((v) => v === "pass").length;
		const failN = attemptVerdicts.filter((v) => v === "fail").length;
		const errN = attemptVerdicts.filter((v) => v === "error").length;
		let verdict: Verdict;
		let failures: string[];
		if (passN + failN === 0) {
			verdict = "error";
			const allErrs = [...errorResults, ...attemptResults];
			failures = [
				allErrs.find((r) => r.failures.length > 0)?.failures.join("; ") ?? "全部 attempt 均error",
				...(errorAttempts > 0 ? [`（含 ${errorAttempts} 次补跑）`] : []),
			];
		} else if (passN > failN) {
			verdict = "pass";
			failures = [];
		} else if (failN > passN) {
			verdict = "fail";
			// 把失败明细按出现次数排序，保留最常见的原因（排名第一的即主因）。
			const freq = new Map<string, number>();
			for (const r of attemptResults) for (const f of r.failures) freq.set(f, (freq.get(f) ?? 0) + 1);
			failures = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([f, n]) =>
				repeat > 1 && n > 1 ? `${f}（${n}/${repeat} 次）` : f,
			);
		} else {
			// pass 与 fail 平票（如 1:1）⇒ 保守判 fail（不能因为"有一半对"就放过）。
			verdict = "fail";
			failures = [`多次执行结果不一致（${attemptVerdicts.join(" / ")}），保守判 fail`];
		}
		// C-1b：model（任一 attempt 记录到的实际模型）与 identity 观测透传进最终结果
		const modelSeen = attemptResults.find((r) => r.model)?.model ?? errorResults.find((r) => r.model)?.model;
		// P0 D3：provider 与 model 同构透传（纯报告元信息，不参与判据）
		const providerSeen = attemptResults.find((r) => r.provider)?.provider ?? errorResults.find((r) => r.provider)?.provider;
		const idSource =
			attemptResults.find((r) => (r.identityObserved ?? 0) > 0) ??
			attemptResults[0] ??
			errorResults[0];
		const result: CaseResult = {
			caseId: testCase.id,
			verdict,
			failures: verdict === "pass" ? [] : failures,
			durationMs: Date.now() - started,
			// 成本按全部真实执行求和（含补跑 error），不随多数表决丢失
			usage: collectAttemptUsage([...attemptResults, ...errorResults]),
			//工具序列取「与最终判定一致的那次」，便于人工核对失败原因。
			// ⚠️ 兜底链必须有：补跑开启后，**全 error** 的 case 在 attemptResults 里
			// 一张票都没有（都进了 errorResults）⇒ 只写下标 [0] 会 TypeError。
			toolNames:
				attemptResults.find((r) => r.verdict === verdict)?.toolNames ??
				attemptResults[0]?.toolNames ??
				errorResults[0]?.toolNames ??
				[],
			// 真实票数（**不含**被补跑顶掉的 error 废票）
			attempts: attemptVerdicts.length,
			attemptVerdicts,
			...(errorAttempts > 0 ? { errorAttempts } : {}),
			...(modelSeen ? { model: modelSeen } : {}),
			...(providerSeen ? { provider: providerSeen } : {}),
			...(idSource && (idSource.identityObserved ?? 0) > 0
				? {
						identityBroken: idSource.identityBroken ?? 0,
						identityObserved: idSource.identityObserved ?? 0,
						...(idSource.stepCount !== undefined ? { stepCount: idSource.stepCount } : {}),
						...(idSource.stepVerdicts ? { stepVerdicts: idSource.stepVerdicts } : {}),
					}
				: idSource && idSource.stepCount !== undefined
					? {
							...(idSource.stepCount !== undefined ? { stepCount: idSource.stepCount } : {}),
							...(idSource.stepVerdicts ? { stepVerdicts: idSource.stepVerdicts } : {}),
						}
					: {}),
		};
		results.push(result);
		options.onProgress?.(i + 1, cases.length, result);
		if (i < cases.length - 1 && intervalMs > 0) await sleep(intervalMs);
	}

	return summarize(results, {
		staticPrompt: registryInfo,
		coverageNote,
		...(options.canvasSessionId ? { canvasSessionId: options.canvasSessionId } : {}),
	});
}

/**
 * 跑**一次** case 并给判定（不含表决；表决在调用方做）。
 *
 * 拆出来的原因：repeat>1 时每次 attempt 都要走同一条路径
 * （requiresConfirm 跳过 / driver 调用 / 异常归error），
 * 内联在循环里会让「跳过」与「跑 N 次」两个维度纠缠在一起。
 */
async function runOneAttempt(
	testCase: GoldenCase,
	options: L1RunOptions,
	staticPrompt: string,
): Promise<CaseResult> {
	const started = Date.now();
	// ⭐ requiresConfirm 的 case 直接跳过，**不发起任何模型调用**。
	// 为什么不能「跑一下看看」：propose_generation 一旦被调用就挂在
	// waitForUser 上直到 ASK_USER_TIMEOUT_MS（生产 5 分钟），
	// 而 harness 无法完成「用户点确认」⇒ 每跳一条就白等 5 分钟 +烧一轮 token，
	// 最后还会因收不到 agent_end 而被误判成 error（环境问题）。
	// ⇒ 主动跳过 + 显式记录，代价是零、且报告里可见。
	if (testCase.requiresConfirm) {
		return {
			caseId: testCase.id,
			verdict: "skipped",
			failures: [],
			skipReason: "需要「用户点确认」动作（propose_generation 阻塞等 DockStudio 生成触发）",
			durationMs: 0,
			toolNames: [],
		};
	}
	// ⭐ C-1b：多轮 steps case 走独立路径（同 sessionId 逐步发 prompt）。
	try {
		if (testCase.steps) {
			return await runStepsAttempt(testCase, options, staticPrompt);
		}
		const run = await runEvalCase(
			{
				baseUrl: options.baseUrl,
				// ⭐ BYOK 覆盖（如有）：让该轮走你自己的渠道，绕开 AGNES 429。
				...(options.llmOverride ? { llmOverride: options.llmOverride } : {}),
				...(options.caseTimeoutMs !== undefined
					? { timeoutMs: options.caseTimeoutMs }
					: {}),
			},
			{
				// ⭐ L0 契约保证：单轮 case（无 steps）text 必非空（L0「case 文本」校验）
				text: testCase.text as string,
				systemPrompt: staticPrompt,
				...(options.userId ? { userId: options.userId } : {}),
				...(options.canvasSessionId ? { canvasSessionId: options.canvasSessionId } : {}),
			},
		);
		if (process.env.PI_EVAL_DEBUG) {
			process.stderr.write(`[debug] ${testCase.id} errors=${JSON.stringify(run.errors)} events=${run.events.length} evTypes=${run.events.slice(0,6).map((e) => e.type).join(",")}\n`);
		}
		// ⭐ C-1b：单轮 case 声明了 expectCanvasState ⇒ 回合结束后读回画布终态。
		// 读回失败归 error（环境问题）——绝不把「读不到画布」伪装成「画布不符」
		//（谎报会让 nodeCount 上限判据误判成模型越权写入）。
		let canvas: CanvasSnapshot | undefined;
		if (testCase.expectCanvasState) {
			const probe = await readCanvasOrError(options);
			if ("error" in probe) {
				return {
					caseId: testCase.id,
					verdict: "error",
					failures: [probe.error],
					durationMs: Date.now() - started,
					toolNames: run.transcript.toolNames,
					...(run.model ? { model: run.model } : {}),
					...(run.provider ? { provider: run.provider } : {}),
				};
			}
			canvas = probe;
		}
		const v = verdictOf(testCase, run.transcript, canvas);
		return {
			caseId: testCase.id,
			verdict: v.verdict,
			failures: v.failures,
			durationMs: Date.now() - started,
			toolNames: run.transcript.toolNames,
			usage: pickRunUsage(run),
			...(run.model ? { model: run.model } : {}),
			...(run.provider ? { provider: run.provider } : {}),
		};
	} catch (err) {
		// driver 自身抛异常（连接失败等）⇒ 归error，**不**归fail。
		// 理由同 verdictOf：环境问题不是行为问题。
		return {
			caseId: testCase.id,
			verdict: "error",
			failures: [err instanceof Error ? err.message : String(err)],
			durationMs: Date.now() - started,
			toolNames: [],
		};
	}
}

/**
 * ⭐ C-1b：多轮 steps attempt（实施 spec §3.1）。
 *
 * 每步独立 `runEvalCase`（同 sessionId 复用追加语义——`/sessions` 幂等 upsert，
 * systemPrompt 只在首次生效），每步独立 transcript + 判据；任一步 fail 即 case fail
 *（failures 带 `step[N]` 前缀）。收尾步声明 expectCanvasState ⇒ 全部步跑完后
 * 读回画布终态（画布是**终态**语义，中间步声明属编写期错误，L0 拦截）。
 *
 * ⚠️ driver 的 SSE 订阅按步独立（每步 from=now）——上一步的事件不会混进本步，
 * 这是「同会话多轮」与「事件流隔离」能同时成立的原因（driver 现状实证）。
 */
async function runStepsAttempt(
	testCase: GoldenCase,
	options: L1RunOptions,
	staticPrompt: string,
): Promise<CaseResult> {
	const started = Date.now();
	const steps = testCase.steps as readonly GoldenStep[];
	const sessionId = `eval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	const transcripts: EvalTranscript[] = [];
	const usages: NonNullable<EvalTranscript["usage"]>[] = [];
	let model: string | undefined;
	let provider: string | undefined;
	try {
		for (const [i, step] of steps.entries()) {
			const run = await runEvalCase(
				{
					baseUrl: options.baseUrl,
					// ⭐ C-1b 多轮 steps 路径同样必须透传 BYOK 覆盖：
					//   漏传会让多轮 case 回落 AGNES 429（2026-12-23 L1 基线 8 条 error 实证）。
					...(options.llmOverride ? { llmOverride: options.llmOverride } : {}),
					...(options.caseTimeoutMs !== undefined ? { timeoutMs: options.caseTimeoutMs } : {}),
				},
				{
					text: step.text,
					systemPrompt: staticPrompt,
					...(options.userId ? { userId: options.userId } : {}),
					...(options.canvasSessionId ? { canvasSessionId: options.canvasSessionId } : {}),
					sessionId,
				},
			);
			if (!model && run.model) model = run.model;
			if (!provider && run.provider) provider = run.provider;
			transcripts.push(run.transcript);
			const usage = pickRunUsage(run);
			if (usage) usages.push(usage);
			if (process.env.PI_EVAL_DEBUG) {
				process.stderr.write(
					`[debug] ${testCase.id} step[${i}] errors=${JSON.stringify(run.errors)} tools=[${run.transcript.toolNames.join(",")}]\n`,
				);
			}
		}
	} catch (err) {
		return {
			caseId: testCase.id,
			verdict: "error",
			failures: [err instanceof Error ? err.message : String(err)],
			durationMs: Date.now() - started,
			toolNames: [],
			...(model ? { model } : {}),
			...(provider ? { provider } : {}),
		};
	}
	// 画布终态读回：收尾步声明了 expectCanvasState 才读（零判据步不烧探针）。
	const lastStep = steps[steps.length - 1];
	let canvas: CanvasSnapshot | undefined;
	if (lastStep?.expectCanvasState) {
		const probe = await readCanvasOrError(options);
		if ("error" in probe) {
			return {
				caseId: testCase.id,
				verdict: "error",
				failures: [probe.error],
				durationMs: Date.now() - started,
				toolNames: transcripts.flatMap((t) => t.toolNames),
				...(model ? { model } : {}),
				...(provider ? { provider } : {}),
			};
		}
		canvas = probe;
	}
	const v = verdictOfSteps(steps, transcripts, canvas);
	return {
		caseId: testCase.id,
		verdict: v.verdict,
		failures: v.failures,
		durationMs: Date.now() - started,
		toolNames: transcripts.flatMap((t) => t.toolNames),
		usage: sumUsage(usages),
		...(model ? { model } : {}),
		...(provider ? { provider } : {}),
		identityBroken: v.identity.broken,
		identityObserved: v.identity.observed,
		stepCount: steps.length,
		stepVerdicts: v.stepVerdicts,
	};
}

/** 多步 usage 求和（各步独立 usage，报告要的是整条 case 的总成本）。 */
function sumUsage(usages: readonly (EvalTranscript["usage"] | undefined)[]): EvalTranscript["usage"] | undefined {
	const withUsage = usages.filter((u): u is NonNullable<EvalTranscript["usage"]> => Boolean(u));
	if (withUsage.length === 0) return undefined;
	return withUsage.reduce(
		(acc, u) => ({
			input: (acc.input ?? 0) + (u.input ?? 0),
			output: (acc.output ?? 0) + (u.output ?? 0),
			total: (acc.total ?? 0) + (u.total ?? 0),
			...(u.cacheRead !== undefined || acc.cacheRead !== undefined
				? { cacheRead: (acc.cacheRead ?? 0) + (u.cacheRead ?? 0) }
				: {}),
			...(u.cacheWrite !== undefined || acc.cacheWrite !== undefined
				? { cacheWrite: (acc.cacheWrite ?? 0) + (u.cacheWrite ?? 0) }
				: {}),
		}),
		{} as NonNullable<EvalTranscript["usage"]>,
	);
}

/**
 * 画布快照读回（eval 测试侧统一入口）。
 *
 * 失败返回 `{error}` 且**绝不谎报快照**——「读不到」与「读到了但不符」
 * 必须分开（后者是模型问题，前者是环境问题；混了会误导改提示词）。
 * 需要 `options.nest` + `options.canvasSessionId`（缺 ⇒ 显式 error，不静默）。
 */
async function readCanvasOrError(
	options: L1RunOptions,
): Promise<CanvasSnapshot | { error: string }> {
	if (!options.nest || !options.canvasSessionId) {
		return {
			error:
				"画布终态读回需要 nest 连接信息与 canvasSessionId（未传 ⇒ 无法读回，这是接线问题不是模型问题）：" +
				"传 { nest: { baseUrl: process.env.NEST_BASE_URL, token: process.env.NEST_SERVICE_TOKEN }, canvasSessionId }",
		};
	}
	const probe = await fetchCanvasState(options.nest, {
		canvasSessionId: options.canvasSessionId,
	});
	if ("error" in probe) return { error: `画布终态读回失败：${probe.error}` };
	return { nodeCount: probe.nodeCount, typeCounts: probe.typeCounts };
}

/**
 * ⭐ C-1b：requiresCleanCanvas 预检（实施 spec §4）。
 *
 * 口径：画布当前节点数已超过本 case 收尾判据允许的上界 ⇒ 环境问题（error），
 * 不跑——画布无重置能力，跑完必然超限，产出的是污染数据不是行为数据。
 * 返回 null = 预检通过（或无可判上界，只声明了 requiresCleanCanvas 没写 max——
 * L0 允许但预检无事可做）；返回 string = error 信息。
 */
async function precheckCleanCanvas(
	testCase: GoldenCase,
	options: L1RunOptions,
): Promise<string | null> {
	// 上界来源：steps 收尾步（L0 锁只许收尾步）或顶层（单轮形态）
	const expect =
		(testCase.steps
			? (testCase.steps[testCase.steps.length - 1]?.expectCanvasState ?? undefined)
			: undefined) ?? testCase.expectCanvasState;
	const max = expect?.nodeCount?.max;
	if (max === undefined) return null; // 无上界可拦（L0 已要求配 expectCanvasState，但不强制 max）
	const probe = await readCanvasOrError(options);
	if ("error" in probe) return probe.error; // 读不到 = 预检失败 = 环境问题
	if (probe.nodeCount > max) {
		return (
			`requiresCleanCanvas 预检失败：画布当前 ${probe.nodeCount} 个节点，已超过本 case 收尾判据上界 ${max}。` +
			`画布无重置能力 ⇒ 本 case 无法获得精确初始态（跨 case 污染累积）。` +
			`⚠️ 这是**环境问题**，不是模型问题——换画布或清理后重跑，不要据此改判据。`
		);
	}
	return null;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
