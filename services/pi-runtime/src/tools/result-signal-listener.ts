/**
 * 信号 listener 纯函数（P1 · spec docs/superpowers/specs/2026-10-12-tool-details-contract-design.md §4/§5/§6）。
 *
 * 职责边界（§4 注入纪律）：
 * - 成功（status=ok 且无 truncated/coverage 告警且无对账差异）→ **零注入**（成功静默）；
 * - 异常才注入一行自解释短告警（15-30 token 预算），格式 `⚠️[<tier>] <现象> <模型可考虑的动作>`；
 * - 注入位置 = 尾部追加（评审拍板，与 tool-result-budget.ts 截断 marker 同通道），
 *   叠加顺序固定：「正文 → 截断 marker → 信号行」——截断在合并 listener 先发生，
 *   本函数追加在最后，顺序天然成立；
 * - ⭐ details patch 必须 `{...details, _signal}` 展开合并：vendor 聚合是整字段替换
 *   （hooks.ts:315），直接 `{_signal}` 会抹掉前序 listener 的 details patch（actions 等）。
 * - patch 面纪律：只改 content + details，**禁止触碰 isError/usage/terminate**（§4）。
 *
 * 纯函数不 import vendor 类型：接线层（result-signal-wiring.ts）传窄化后的字段；
 * _signal 的形态校验复用 Task 1 的 isToolResultSignal（本仓单点，非 vendor）。
 */
import { isToolResultSignal, type ToolResultSignal } from "./result-signal.js";
import { GATE_REJECT_ERROR_CODES } from "../gate/generation-gate.js";

/** content 块窄形态（对齐 AgentToolResult["content"] 的文本/图片子集，避免 import vendor 类型）。 */
export type SignalContentBlock = { type: string; text?: string };

export interface SignalPatch {
	content: SignalContentBlock[];
	details: Record<string, unknown>;
}

/**
 * details._signal 窄化：非对象 details（契约外形态）或无有效 _signal（非契约工具）→ undefined。
 * 非契约工具（ask_user/load_skill 等）不在注入纪律覆盖范围内：isError 裸真不触发注入
 * （RB-D4 例外：nest 形态错误文本可经 signalFromErrorContent 合成，见 appendSignalLine）。
 * 其错误表现归事件层与既有链路（Ruling 2026-10-12，见 SDD 台账）。
 * 供接线层读信号打 metrics（活性探针不依赖注入发生）。
 */
export function readSignal(details: unknown): ToolResultSignal | undefined {
	if (typeof details !== "object" || details === null || Array.isArray(details)) return undefined;
	const raw = (details as Record<string, unknown>)._signal;
	return isToolResultSignal(raw) ? raw : undefined;
}

function isTextBlock(b: SignalContentBlock): b is { type: "text"; text: string } {
	return b.type === "text" && typeof b.text === "string";
}

/**
 * RB-D4（spec 2026-10-13-sidebar-ref-bind-invariant-design.md）：信号层 throw 路径分支。
 * NestToolError 文本模式（nest-client.ts:124）：`nest <path> http <status>: <msg>`。
 * 4xx ⇒ invalid_params（参数错不可重试）；5xx ⇒ upstream_5xx（退避）。
 * envelope(code=)/timeout/network 无状态码 ⇒ undefined 不妄言；非 nest 消息不匹配 ⇒
 * 维持 10-12 Ruling「契约外工具零注入」。
 */
export function signalFromErrorContent(content: SignalContentBlock[]): ToolResultSignal | undefined {
	let text = "";
	for (const b of content) {
		if (isTextBlock(b)) text += `${b.text}\n`;
	}
	const m = /\bhttp ([1-5]\d{2})\b/.exec(text);
	if (!m) return undefined;
	const status = Number(m[1]);
	if (status >= 500) return { status: "failed", retryable: true, errorCode: "upstream_5xx" };
	if (status >= 400) return { status: "failed", retryable: false, errorCode: "invalid_params" };
	return undefined;
}

/**
 * 无副作用的门禁拒绝码（提议**没落盘**：节点状态未转移、无确认卡、无生成记录）。
 *
 * spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2：
 * 这一类拒绝**不是「结算」**，模型修好节点后可以在同一轮重提（受 propose-gate 的拒绝预算约束）。
 * ⭐ 信号行与闸必须同一口径（A2 原纪律）：闸已放宽为「预算内可重提」，信号行就**不能**再说
 * 「不要再次 propose_generation」——否则模型被文案劝退，即使闸放行也不会重提
 * （生产实证 S1：第一次被 `invalid_prompt_preset` 拒 → 修好 preset 后重提 → 信号行劝退 +
 *   latch 锁死 ⇒ 节点停在 draft，用户拿不到任何提议卡）。
 */
const NO_SIDE_EFFECT_REJECT_CODES: ReadonlySet<string> = new Set([
	// A1（2026-11-02）既有语义：missing_refs 一直是「无副作用失败」，可同轮重提。
	"missing_refs",
	...GATE_REJECT_ERROR_CODES,
]);

/** 按信号内容组装告警行（15-30 token 预算；自解释——prompt 预算仅剩 3 字符，禁止外加解读规则）。
 *  A2（2026-11-02 死循环护栏 RCA v2 §4-A2）：propose_generation 的**结算类**非 ok 一律替换为
 *  「终局引导」行——旧的「调整参数后重试 / 可退避重试」正是事故循环燃料（模型照办重提议 ×5）。
 *  重提议闸由 propose-gate latch 兜底，信号行与闸必须同一口径：不重试，交还用户。
 *  ⚠️ 刀 2 例外：**无副作用的门禁拒绝**（NO_SIDE_EFFECT_REJECT_CODES）不是结算，闸已放宽为
 *  「拒绝预算内可重提」⇒ 这里必须同步改成「修正后可重提」，否则闸放行而模型被文案劝退。 */
function signalLines(sig: ToolResultSignal, tier: string, extraLine: string | undefined, toolName?: string): string[] {
	const lines: string[] = [];
	const tag = `⚠️[${tier}]`;
	if (sig.status !== "ok") {
		if (toolName === "propose_generation") {
			const noSideEffect = sig.errorCode !== undefined && NO_SIDE_EFFECT_REJECT_CODES.has(sig.errorCode);
			lines.push(
				noSideEffect
					? `${tag} 提议未生效（门禁拒绝，无副作用）：按上面给出的原因修正节点内容后，可再次 propose_generation；勿同参反复重提，若提示上游未出图则等上游出图后再提。`
					: `${tag} 提议未获用户确认或未生效：不要再次 propose_generation，结束本轮等待用户指示`,
			);
		} else if (sig.retryable === true) {
			// §5 三态：确知可重试（vendor 判 429 限流/5xx/timeout 类）→ 退避提示。
			lines.push(`${tag} ${sig.errorCode ?? "上游请求失败"}：瞬时失败，可退避重试`);
		} else if (sig.retryable === false) {
			// §5 三态：确知不可重试（本地域 invalid_params/empty_result 等）→ 改参提示，不鼓励盲重试。
			lines.push(`${tag} ${sig.errorCode ?? "请求失败"}：重试同参无意义，请调整参数后重试`);
		} else {
			// 缺省 = 未判明：hedge 文本（spec §5 原文），既不断言不可重试也不鼓励盲重试。
			lines.push(`${tag} 上游失败原因未判明；若是瞬时故障，退避重试或换模型通常有效`);
		}
	}
	if (sig.truncated === true) {
		lines.push(`${tag} 结果已截断，仅返回部分内容`);
	}
	if (sig.coverage === "partial") {
		lines.push(`${tag} coverage=partial：数据为局部采样，非全量结果`);
	} else if (sig.coverage === "empty") {
		lines.push(`${tag} coverage=empty：未采样到数据`);
	}
	if (extraLine !== undefined && extraLine !== "") {
		lines.push(extraLine);
	}
	return lines;
}

/**
 * 尾部追加信号行 + details 展开合并。零告警 → undefined（调用方不返回 patch）。
 *
 * 信号来源（RB-D4）：details._signal（readSignal）优先；throw 路径（vendor
 * createErrorToolResult：details=undefined）无 _signal，isError=true 时回退
 * signalFromErrorContent 从错误文本合成——details 已有合法 _signal 时提取不生效。
 *
 * @param isError throw 路径分支开关：true 且无 _signal 时从 content 合成信号。
 * @param extraLine 对账告警（reconcileAffected 产物），与信号行一起统一追加。
 */
export function appendSignalLine(
	toolName: string,
	tier: string,
	isError: boolean,
	content: SignalContentBlock[],
	details: unknown,
	extraLine?: string,
): SignalPatch | undefined {
	const sig = readSignal(details) ?? (isError ? signalFromErrorContent(content) : undefined);
	if (!sig) return undefined;
	const lines = signalLines(sig, tier, extraLine, toolName);
	if (lines.length === 0) return undefined;

	const signalText = `\n${lines.join("\n")}`;
	const out = [...content];
	// 找最后一个文本块（ES2022 无 findLastIndex，手写倒序）。
	let lastTextIdx = -1;
	for (let i = out.length - 1; i >= 0; i--) {
		if (isTextBlock(out[i])) {
			lastTextIdx = i;
			break;
		}
	}
	if (lastTextIdx >= 0) {
		// 不改原对象（纯函数）；替换为新块，正文原样保留在信号行之前。
		const last = out[lastTextIdx] as { type: "text"; text: string };
		out[lastTextIdx] = { type: "text", text: `${last.text}${signalText}` };
	} else {
		// 无文本块（如纯图片/JSON 块）：追加独立文本块，不破坏原块可解析性。
		out.push({ type: "text", text: lines.join("\n") });
	}

	// ⭐ 展开合并（整字段替换陷阱的护栏）：details 的全部既有键（actions/confirmed 等）保留。
	const mergedDetails: Record<string, unknown> =
		typeof details === "object" && details !== null && !Array.isArray(details)
			? { ...(details as Record<string, unknown>), _signal: sig }
			: { _signal: sig };

	return { content: out, details: mergedDetails };
}

/**
 * 副作用对账（§4 ⭐ 判据）：请求数 vs 生效数。请求 5 生效 3 = 部分生效 → 告警行；
 * 完全生效 / 缺任一侧（无法对账）→ undefined 不妄言。
 * requestedCount 由接线层按工具语义从 args 派生（映射表见 result-signal-wiring.ts）。
 */
export function reconcileAffected(
	requestedCount: number | undefined,
	affectedCount: number | undefined,
): string | undefined {
	if (typeof requestedCount !== "number" || typeof affectedCount !== "number") return undefined;
	if (requestedCount === affectedCount) return undefined;
	return `⚠️ 部分生效：请求 ${requestedCount} 项，实际生效 ${affectedCount} 项，建议核对画布实际状态`;
}
