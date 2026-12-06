# 实施计划：刷新恢复丢活门确认卡（2026-12-06）

> 规格：`docs/superpowers/specs/2026-12-06-refresh-restore-live-pending-card-design.md`
> 基线 master `17637355`。唯一产品改动文件：`apps/web/src/stores/agent.ts`（+ 测试）。
> 纪律：TDD 红→绿；每个 task 后 fresh reviewer 反证；禁止顺带重构。

## 全局约束
- 只改 `applyInterruptionState` 及其测试；**不动**服务端、`replayTimelineEvents`、`pendingQuestion` 查询侧。
- 合成消息 id 用 `restore:${callId}`；建卡前按 callId 去重（全列最多一张活卡）。
- 仅 live pending 建卡；终态/null 不新建消息。
- vitest: nvm node24 + `--maxWorkers=1 --no-file-parallelism`；`vue-tsc -b`（勿加 `--noEmit`）；`env -u NODE_OPTIONS`。

---

## Task 1：RED——补三个失败测试（不写实现）

**文件**：`apps/web/src/stores/agent.interruptionState.test.ts`

新增用例（在现有 describe 内）：
1. `R-1 空消息列 + live pending ⇒ 建出可点卡`：
   `useAgentStore()` 初始 `messages=[]`；summary = `{callId:'call-live', kind:'ask_user',
   questions:[{id:'q1',question:'确认？',options:[]}], expiresAt:Date.now()+120000, status:'pending'}`；
   断言 `agent.applyInterruptionState(summary)===true`、
   `agent.pendingQuestion?.callId==='call-live'`、card 可点（`status==='pending_answer'`）。
2. `R-2 空消息列 + 终态 summary ⇒ 不造占位`：
   summary `status:'expired', expiresAt:Date.now()-1`；断言返回 false、`messages.length===0`、无卡。
3. `R-3 同 callId 去重`：预置一条 assistant（timeline 含 callId `call-live` 的 pending part），
   再对空列场景外的 store 调 live summary（经新分支路径）；断言全列 `question:${call-live}` part 恰好 1 张。

**验证**：`R-1/R-2/R-3` 全部 RED（当前代码 R-1 failed、R-2 误绿则调整断言、R-3 failed）。
**Reviewer**：fresh reviewer 确认三测确实针对 §6.1 判据、非自证。

## Task 2：GREEN——实现兜底分支

**文件**：`apps/web/src/stores/agent.ts` `applyInterruptionState`

实现（伪码）：
```
if (!target || !target.timeline) {
  const isLive = summary?.status === 'pending' && summary.expiresAt > now
  if (!isLive) return false
  const callId = summary!.callId
  // 去重：全列任意消息已有该 callId 的 question part ⇒ 只校正不新建
  for (const m of messages.value) {
    const p = m.timeline?.parts.find(x => x.kind==='question' && x.callId===callId)
    if (p) return reconcileTimelineInterruption(m.timeline!, summary, now)
  }
  const tl = createTurnTimeline()
  const m = { id:`restore:${callId}`, role:'assistant', content:'', timeline:tl } as AgentStreamMessage
  messages.value.push(m)
  reconcileTimelineInterruption(tl, summary, now)
  return true
}
```

**验证**：Task 1 三测 GREEN；既有 `agent.interruptionState.test.ts` 7 用例零回归。
**Reviewer**：fresh reviewer 反证——是否落 `!target` 分支之外？是否造数？是否破坏单门/幂等/过期不复活？

## Task 3：门禁与规格回填

- `verify-spec-figures` 0 错误（node24）；`vue-tsc -b` 全绿；web vitest 相关文件全绿。
- 规格 §状态回填为「已实施，待合并授权」。
- **Reviewer**：fresh reviewer 审改动面是否仅 `agent.ts` + 测试 + 文档。

---

## 提交与 gate
- Task 1-3 全绿后提交本地分支 `fix/refresh-restore-pending-card`。
- **停 gate**：推 PR / 合并 / 部署 / 生产取证 / UI 复测均需用户单独授权。
- UI 复测沿用 `/tmp/cdp-helper.cjs` + 极简 prompt 强制 `propose_plan` 模式（历史验证有效），
  判据见规格 §6.2；注意 120s 窗口内刷新 + 刷新后先点开 agent 侧栏。
