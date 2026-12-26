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
	refundedPoints?: number;
}

/** 单条状态行（与旧实现逐字相同）。 */
function stateLine(data: CoalescableNotice): string {
	if (data.status === "completed") return `已完成${data.url ? `，产物 url：${data.url}` : ""}`;
	if (data.status === "cancelled") return `已取消${data.refundedPoints ? `，${data.refundedPoints} 积分已返回` : ""}`;
	return `失败${data.error ? `，原因：${data.error}` : ""}`;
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
	/** 入缓冲；`windowMs <= 0` 时当场 flush。 */
	push(item: T): void;
	/** 立即排空并回调（幂等：无积压时 no-op）。 */
	flush(): void;
	/** 当前积压条数（观测用）。 */
	pending(): number;
	/** 丢弃积压且不再回调（会话回收时用）。 */
	dispose(): void;
}

/**
 * 去抖合并器：窗口内多条 → 一次 `onFlush(items)`。
 *
 * - `windowMs <= 0` ⇒ 逐条立即 flush（**逐字节旧行为**的开关面）；
 * - 定时器在**第一条** push 时挂起，窗口到期一次性排空（不做滑动窗口，避免持续涌入时无限延后）；
 * - `onFlush` 抛错由调用方处理（此处不吞）。
 */
export function createNoticeCoalescer<T>(opts: {
	windowMs: number;
	onFlush: (items: T[]) => void;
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
		push(item: T): void {
			if (disposed) return;
			if (opts.windowMs <= 0) {
				opts.onFlush([item]);
				return;
			}
			buffer.push(item);
			if (!timer) timer = setTimer(() => flush(), opts.windowMs);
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
