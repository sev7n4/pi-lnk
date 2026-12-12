/**
 * plan-pending 状态披露（spec docs/superpowers/specs/2026-12-07-plan-gate-state-disclosure-design.md §3 P0-1）。
 *
 * 动机（2026-12-07 会话 cmxcr3jkh005fn701jzmz9ah4 生产取证）：
 * B-1 门禁在 propose_plan 非 execute 后把 gated 写工具从 declared set 物理摘掉——模型
 * 看到工具真的消失、`tool_search` 也真的找不到，于是推断「平台没有此工具」。这是
 * 门禁状态机**未向模型披露**造成的，不是模型幻觉。本模块把状态显式进上下文，
 * 照搬上游 plan-mode extension 的 `[PLAN MODE ACTIVE]` 披露模式，落点换成本仓
 * 现成的 transform_context hook（不新建机制）。
 *
 * 纪律：
 * - 纯函数：不 import store、不读 DB、不碰模型自报；状态由调用方从 isPlanPending /
 *   getToolsetNarrow 两个既有数据面派生后传入（第一原则②接线优先 + ③禁造数）。
 * - 只披露不自动确认（用户 2026-12-07 拍板）：execute 仍是唯一解锁路径；本模块
 *   只告诉模型「被临时隐藏 + 如何合规恢复」，绝不代替用户确认。
 * - fail-soft：无副作用、不 throw；kill switch off ⇒ undefined（逐字节旧行为）。
 */
import { parseBool } from "../runtime-config.js";

/** 幂等 marker：注入前检查末条消息是否已含，防止长会话每轮重复注入膨胀上下文。 */
export const DISCLOSURE_MARKER = "【方案确认态】";

/**
 * L2（spec 2026-12-12-gate-toolset-restore-rootfix-design.md §3-L2）：解锁态披露 marker。
 *
 * 上游对照：vendor plan-mode extension 的 `[PLAN MODE ACTIVE]` ↔
 * `[EXECUTING PLAN - Full tool access enabled]` **对称注入**——进入待确认时告知「工具被
 * 临时隐藏」，解锁时告知「工具已恢复」。本仓旧实现只有前半截 ⇒ execute 后披露**立即消失**
 * ⇒ 模型持有「工具被移除」的旧认知却收不到任何恢复信号 ⇒ 生产实测 8 次 tool_search miss
 * **全部 gateHint=false**（完全沉默的失败）。
 */
export const RESTORE_MARKER = "【方案已恢复】";

export interface PlanDisclosureInput {
	/** isPlanPending(planKey) —— 调用方现算，本模块不读 store。 */
	pending: boolean;
	/** getToolsetNarrow(planKey).narrowed —— 工具集是否真被收缩。 */
	narrowed: boolean;
	/** getToolsetNarrow(planKey).removed —— 可选，点名帮助模型定位。 */
	removed?: readonly string[];
}

/** kill switch：PI_RUNTIME_PLAN_STATE_DISCLOSURE=off ⇒ 零注入（回滚止血）。 */
export function planStateDisclosureEnabled(
	env: Record<string, string | undefined> = process.env,
): boolean {
	return parseBool(env.PI_RUNTIME_PLAN_STATE_DISCLOSURE, true);
}

/**
 * 构造状态披露消息。
 *
 * ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md §4.2）：
 * 条件从「`pending && narrowed`」改为「**`pending`**」——
 * L1 下工具**不再被物理摘除**（声明集恒定），`narrowed` 恒 false ⇒ 若仍要求 `narrowed`，
 * 模型将**完全收不到**「为何被拒」的说明 ⇒ 认知反而更差（门禁阻断却无解释）。
 *
 * 措辞按 `narrowed` 分支（**不硬编码单一措辞**）：
 * - `narrowed=false`（L1 常态）：工具**仍在列表**，只是被门禁**挡住**；
 * - `narrowed=true`（窄化回滚态）：工具**确实**被移除 ⇒ 旧措辞（说「已移除」才是事实）。
 *
 * 纯函数：同输入同输出，不读任何全局可变状态（env 显式参数化供测试）。
 */
export function buildPlanDisclosure(
	input: PlanDisclosureInput,
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	if (!planStateDisclosureEnabled(env)) return undefined;
	if (!input.pending) return undefined;

	const recovery =
		`恢复路径：等待用户在确认卡点「开始执行」，或重新 propose_plan 提交方案征求确认；` +
		`在确认前请勿写画布、勿调生成类工具。`;

	if (input.narrowed) {
		// 窄化回滚态：工具真的不在列表里 ⇒ 说「已移除」是事实。
		const removed = input.removed?.length
			? `\n当前被临时移除的工具：${input.removed.map((n) => `\`${n}\``).join("、")}。`
			: "";
		return (
			`${DISCLOSURE_MARKER}当前方案待确认（待用户确认），写画布与生成类工具临时不可用——已被**临时**从你的可用工具列表移除` +
			`（不是平台没有这些工具，恢复确认后会重新出现）。${removed}\n` +
			`这些工具是常驻工具，` +
			`tool_search 只搜索延迟工具目录、找不到它们——不要反复搜索。\n` +
			recovery
		);
	}

	// L1 常态：工具**仍在**模型可见列表，只是调用被门禁拒绝。
	return (
		`${DISCLOSURE_MARKER}当前方案待确认（待用户确认），写画布与生成类工具当前**被门禁挡住**——` +
		`工具**仍在你的可用工具列表里**，只是此刻调用会被拒绝（不是平台没有这些工具）。\n` +
		`这些工具是常驻工具，tool_search 只搜索延迟工具目录、找不到它们——` +
		`它们本来就在你的列表里，**不需要搜索**，不要反复搜索。\n` +
		recovery
	);
}

/**
 * L2/L1：构造**解锁态**披露。
 *
 * 对称性义务（spec §3-L2）：进入待确认时告知「被门禁挡住 + 如何合规恢复」，
 * 解锁时**必须**对称告知「现在可以直接调用」——否则模型会守着已经失效的
 * 「工具不可用」认知继续绕路（上游 plan-mode extension 的 EXECUTING PLAN 披露同款义务）。
 *
 * ⭐ L1 分支（spec 2026-12-13 §4.2）：按「是否真发生过物理摘除」分两种措辞——
 * - **无 `restoredTools`**（L1 常态：工具从未被移除）⇒ 说「**门禁已解除**、现在可以直接调用」，
 *   **不得**说「恢复到你的可用工具列表」（工具本就在列表）、**不得**列「已恢复的工具」（不存在这回事）。
 * - **有 `restoredTools`**（窄化回滚态：工具真被摘过又加回）⇒ 旧措辞 + **真实**的恢复清单
 *   （清单是事实，不是编造）。
 *
 * 措辞纪律（禁造数）：只说「已解除/已恢复」这一**事实**，
 * **不得**编造「本轮发生过 N 次无效搜索」之类的计数。
 */
export function buildRestoreDisclosure(
	input: { restoredTools?: readonly string[] },
	env: Record<string, string | undefined> = process.env,
): string | undefined {
	if (!planStateDisclosureEnabled(env)) return undefined;
	if (input.restoredTools?.length) {
		// 窄化回滚态：工具真的被摘过又加回 ⇒ 旧措辞 + 真实清单。
		const restored = `\n已恢复的工具：${input.restoredTools.map((n) => `\`${n}\``).join("、")}。`;
		return (
			`${RESTORE_MARKER}方案已确认，写画布与生成类工具**已恢复**到你的可用工具列表，可以直接调用。${restored}\n` +
			`这些是常驻工具，tool_search 只搜索延迟工具目录——无需再搜索它们，直接调用即可。`
		);
	}
	// L1 常态：工具从未被移除 ⇒ 只讲「门禁解除」。
	return (
		`${RESTORE_MARKER}方案已确认，**门禁已解除**，写画布与生成类工具现在可以直接调用。\n` +
		`这些工具本就在你的可用列表里，无需再搜索，直接调用即可。`
	);
}

/** 判断消息列表末条（或任一条）是否已注入过披露——供接线层幂等检查。 */
export function hasPlanDisclosure(text: string): boolean {
	return text.includes(DISCLOSURE_MARKER);
}
