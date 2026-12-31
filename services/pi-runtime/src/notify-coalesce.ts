/**
 * 回合外终态通报的**合并投递**（P1-c，2026-12-26）。
 *
 * ## 为什么需要
 *
 * 生产取证（会话 `cmy2obdy2030umz014f3xkzap`，只读）：315 条回合外终态通报
 * 产生 **730 次 LLM 调用**、占该会话 prompt token 的 **62.5%**——每条终态各开一轮，
 * 每轮都要重放 ~40k 前缀上下文。视频日配额墙期间 291 条失败通报连续涌入，
 * 把文本模型日配额一并打穿（跨能力级联）。
 *
 * ## 边界
 *
 * - **纯函数 + 可注入定时器**：`renderNoticeText` 单条时与旧实现**逐字节相同**；
 *   `createNoticeCoalescer` 的 `windowMs <= 0` 时逐条立即 flush（= 旧行为）。
 * - 不改 vendor 队列语义：合并只发生在**宿主侧入队之前**（多条终态 → 一条 followUp 文案）。
 * - 抑制（工具仍在等）由调用方在 push 之前判定，**不进缓冲**（否则会延后抑制语义）。
 */

/** 与 `session-manager.ts` 的 `GenerationTerminalNotice` 结构对齐（此处独立声明避免循环 import）。 */
export interface CoalescableNotice {
	nodeId: string;
	recordId?: string;
	kind?: string;
	status: "completed" | "failed" | "cancelled";
	url?: string;
	error?: string;
	/** 失败时脱敏后的上游原文片段（P0，2026-12-31）；缺省/空白时文案与旧实现逐字节相同。 */
	providerSnippet?: string;
	refundedPoints?: number;
}

/** 失败行的上游原文后缀；仅在 failed 且 snippet 非空时追加，避免给 completed/cancelled 带噪音。 */
function providerSnippetSuffix(data: CoalescableNotice): string {
	const snippet = typeof data.providerSnippet === "string" ? data.providerSnippet.trim() : "";
	return snippet ? `（上游原文：${snippet}）` : "";
}

/** 单条状态行（无 providerSnippet 时与旧实现逐字相同）。 */
function stateLine(data: CoalescableNotice): string {
	if (data.status === "completed") return `已完成${data.url ? `，产物 url：${data.url}` : ""}`;
	if (data.status === "cancelled") return `已取消${data.refundedPoints ? `，${data.refundedPoints} 积分已返回` : ""}`;
	return `失败${data.error ? `，原因：${data.error}` : ""}${providerSnippetSuffix(data)}`;
}

/**
 * 通报文案。
 *
 * ⚠️ **单条必须与旧实现逐字节相同**（判据 P1-3）：旧文案见
 * `session-manager.notifyGenerationTerminal`（2026-10-18 起）。
 * 多条时输出「共 N 条」列表，要求模型**一次汇总简报**而不是逐条复述。
 */
export function renderNoticeText(items: readonly CoalescableNotice[]): string {
	if (items.length === 0) return "";
	if (items.length === 1) {
		const data = items[0]!;
		const kindLabel = data.kind ?? "生成";
		return (
			`[系统通报 · 回合外生成终态] 画布节点 ${data.nodeId} 的${kindLabel}生成${stateLine(data)}。` +
			"这条生成是在本回合之外落定终态的：请先用画布工具核实节点当前状态，再向用户一句话简报结果；" +
			"不要重新触发生成，也不要虚构产物内容。"
		);
	}
	const lines = items.map((data) => {
		const kindLabel = data.kind ?? "生成";
		return `- 画布节点 ${data.nodeId} 的${kindLabel}生成${stateLine(data)}`;
	});
	return (
		`[系统通报 · 回合外生成终态] 本回合之外共有 ${items.length} 条生成落定终态：\n` +
		lines.join("\n") +
		"\n这些生成都是在回合之外落定终态的：请先用画布工具核实这些节点的当前状态，" +
		"再向用户**一句话汇总**简报结果；不要逐条复述，不要重新触发生成，也不要虚构产物内容。"
	);
}

/** 可注入的定时器句柄（单测用假实现，生产用 `setTimeout`）。 */
export interface CoalesceTimer {
	cancel(): void;
}

export interface NoticeCoalescer<T> {
	/**
	 * 入队。前沿触发命中（首条 / `windowMs<=0`）时**返回 Promise**——调用方 `await` 它即可
	 * 保持「返回时 followUp 已入队」的既有契约；进缓冲（窗口内后续条目）时返回 `undefined`。
	 */
	push(item: T): Promise<void> | undefined;
	/** 立即排空并回调（幂等：无积压时 no-op）。 */
	flush(): void;
	/** 当前积压条数（观测用）。 */
	pending(): number;
	/** 丢弃积压且不再回调（会话回收时用）。 */
	dispose(): void;
}

/**
 * **前沿触发（leading-edge）** 合并器：窗口内第一条**立即** flush（零延迟、逐字节等于旧行为），
 * 窗口内**后续**条目进缓冲，窗口到期一次性合并 flush。
 *
 * 为什么是前沿触发而不是纯去抖（trailing-only）：
 * - 纯去抖会给「单条完成通知」凭空加 3s 延迟，并破坏既有契约
 *   （`session-manager.test.ts` 断言 `await notifyGenerationTerminal` 返回时 followUp **已入队**）；
 * - 稀疏到达（每 tick 一条）时合并**本来就不产生收益**——真正解决风暴的是 P1-a
 *   （限流失败走确定性系统事件，零 LLM 轮）。本合并器是**突发保护**，不是主修复。
 *
 * - `windowMs <= 0` ⇒ 逐条立即 flush（关闭合并 = 旧行为）；
 * - 固定窗口（不做滑动），避免持续涌入时无限延后；
 * - `onFlush` 抛错由调用方处理（此处不吞）。
 */
export function createNoticeCoalescer<T>(opts: {
	windowMs: number;
	/** 抛错由调用方处理（此处不吞）。返回 Promise 时前沿触发会把它交回调用方 await。 */
	onFlush: (items: T[]) => void | Promise<void>;
	setTimer?: (fn: () => void, ms: number) => CoalesceTimer;
}): NoticeCoalescer<T> {
	const setTimer =
		opts.setTimer ??
		((fn: () => void, ms: number): CoalesceTimer => {
			const handle = setTimeout(fn, ms);
			// 与既有 quota 定时器同款：不应阻止进程退出。
			(handle as unknown as { unref?: () => void }).unref?.();
			return { cancel: () => clearTimeout(handle) };
		});
	let buffer: T[] = [];
	let timer: CoalesceTimer | null = null;
	let disposed = false;

	const flush = (): void => {
		if (timer) {
			timer.cancel();
			timer = null;
		}
		if (buffer.length === 0) return;
		const items = buffer;
		buffer = [];
		if (disposed) return;
		opts.onFlush(items);
	};

	return {
		push(item: T): Promise<void> | undefined {
			if (disposed) return undefined;
			if (opts.windowMs <= 0) {
				return Promise.resolve(opts.onFlush([item])).then(() => undefined);
			}
			// 前沿触发：窗口内第一条立即发（零延迟 = 旧行为），并开启窗口。
			if (!timer) {
				const maybe = opts.onFlush([item]);
				timer = setTimer(() => flush(), opts.windowMs);
				return Promise.resolve(maybe).then(() => undefined);
			}
			// 窗口内后续条目进缓冲，窗口到期合并成一轮（调用方无法 await，由 onFlush 内部兜错）。
			buffer.push(item);
			return undefined;
		},
		flush,
		pending: () => buffer.length,
		dispose(): void {
			disposed = true;
			if (timer) {
				timer.cancel();
				timer = null;
			}
			buffer = [];
		},
	};
}
