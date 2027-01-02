import type { RuntimeReconcileResult } from './streamRecovery'

/**
 * D11（2027-01-02 s3 实证）：回合 error / SSE 断流后前端 busy 是残留态，
 * 用户再发消息会被 queueDraftAsPending 静默吞进本地队列（零网络请求、零提示）。
 * 本判定把「是否接管」收敛为纯真值表：只有服务端权威证伪 busy（settled/missing）
 * 才接管；probe 失败（null）⇒ 无法证伪 ⇒ 保守不接管（行为不劣于今天）；
 * outcome=active ⇒ 服务端真活跃 ⇒ 不接管（挂队列语义原样）。
 */
export function isStaleBusyTurn(rt: RuntimeReconcileResult | null): boolean {
  return rt !== null && rt.outcome !== 'active'
}

/** 接管成功的一次性 toast 文案（两处发送入口共用，禁止各自另写）。 */
export const STALE_BUSY_TAKEOVER_HINT = '后台回合已结束，正在直接发送你的消息'
