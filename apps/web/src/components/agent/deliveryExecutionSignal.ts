/**
 * A2-3 · 交付执行事务的「交回信号」判定（**纯函数**，可单测）。
 *
 * ⭐ 为什么抽成纯函数：这段判定住在 `AgentSideRail` 的 SSE 处理里（组件极重、难单测），
 * 抽出来才能**真的测到**它 —— 否则只能写「源码里含某个字符串」的静态断言，
 * 而静态断言**证明不了**它在生产形态下会触发。
 *
 * ⚠️ **为什么只在 `needs_user` 时通知**（而不是「有 `dexec:` 项就通知」）：
 * 自愈期间 tick 每 5s 一帧、每帧都带交付执行项 ⇒ 无条件通知 ⇒ 画布每秒被回拉数次
 * （`GET /sessions/:id`）⇒ 无谓负载。
 * 而「交回」那一帧的失败步状态**必为** `needs_user`
 * （服务端 `deliveryExecutionTaskStatus`：`awaiting_user → needs_user`）⇒ 单点触发即可覆盖。
 */

/**
 * 交付交回态在**前端任务词表**里的值。
 *
 * ⭐ 口径来源：服务端 `deliveryExecutionTaskStatus`（`apps/server/src/agent/pi-runtime/pi-events.ts`）
 * 把事务态 `awaiting_user` 映射为任务状态 `needs_user`；前端词表里 `needs_user` 的既有含义是
 * 「终态 · 等你处理」（`turnChecklistView.ts` / `agentTaskProgress.ts`）。
 */
export const DELIVERY_HANDOFF_TASK_STATUS = 'needs_user'

/**
 * 任务列表变化后，是否应当通知画布「交付执行事务变了」。
 *
 * ⚠️ 判据只看**任务状态**（不看 id 前缀）：`needs_user` 在前端词表里**只**由交付交回产生
 * （其余任务域不产出该值）⇒ 单一信号点 ⇒ 零误报。
 */
export function shouldNotifyDeliveryExecutionChanged(
	items: ReadonlyArray<{ status?: unknown }> | null | undefined,
): boolean {
	if (!Array.isArray(items)) return false
	return items.some((it) => it?.status === DELIVERY_HANDOFF_TASK_STATUS)
}
