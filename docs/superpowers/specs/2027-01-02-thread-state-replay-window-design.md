# 线程状态滞留 `in_progress`（409 重放窗口过期快照 resync 被误计为增量）

- 日期：2027-01-02
- 状态：已实施
- 触发来源：s3 普通用户复测（`cmydu8y2t013soi01lhzkrmc6`，事件 6000+，12 集全写完后冻结）

## 1. 现象（s3 生产实测）

冻结确认（`propose_plan intent=script_freeze` → 「开始执行」）后，会话事件数超过 pi-runtime 重放缓冲：

- `GET /api/agent/threads/:sid/state` 返回 `status:'in_progress'`、`lastGSeq` 停在 6007，**持续 20+ 分钟不变**；
- `POST /api/agent/runs/cancel` 返回 `{ok:false,skipped:true}`（运行时**无**活跃 run）；
- runtime `/snapshot`：`operation:null, queues:[]`（已空闲），transcript 已到 seq 7089；
- 页面输入框文字可输入但 `primaryDisabled=true` ⇒ **无法发送任何消息，会话永久卡死**。

## 2. 根因链

1. `getThreadResumeState` 的 `status` 来自 `reconcileLatestAssistant(threadId, 0)`：有 `processing` 幂等记录 ⇒ active；否则 `probeRunEventStream` 流探测。
2. `probeRunEventStream` 以 `lastEventId='0'` 全量重放探测。事件数 > 缓冲（本例 `droppedFromSeq=5510`）⇒ runtime 返回 **HTTP 409** `replay window expired`。
3. `pi-runtime.client.streamEvents` 的 409 分支按快照重连范式**合成一帧 `{type:'snapshot'}` resync 事件**后转 live（设计用于前端断线自愈，非增量）。
4. 旧 `probeRunEventStream` 把该帧记入 `sawAny=true`，`snapshot` 不是 `PROBE_TERMINAL_TYPES` ⇒ 转 live 后 5s 超时 ⇒ `return { outcome: sawAny ? 'active' : 'none' }` ⇒ **active** ⇒ `/state` 永久 `in_progress`。
5. 前端 `primaryDisabled` 绑定该状态 ⇒ 输入被永久禁用（`runs/cancel` 又无 run 可取消 ⇒ 用户无自救路径）。

## 3. 修法（最小，仅改 server；runtime/client 零改动）

`probeRunEventStream` 把 `snapshot` 帧视为**非增量证据**（与「零增量」同类）：跳过不计 `sawDelta`，探测 outcome 语义不变：

- 收到真实增量帧（非 snapshot）但超时无终态 ⇒ `active`（原语义）；
- 仅收到 snapshot 帧 / 零增量 ⇒ `none` ⇒ 交 `IdempotencyRecord` 兜底（`completed ⇒ settled`，缺席 ⇒ `missing`）。

对 `sinceSeq=0` 且重放窗口未过期的正常会话：全部是真实事件（含终态）⇒ 行为与改前逐字节一致。
对重放窗口已过期且确有活跃 run 的会话：`IdempotencyRecord` 近窗 `processing` 会在探测前短路 ⇒ `active` 不受影响。

## 4. 判据与测试映射

| 判据 | 测试 |
|---|---|
| 409 resync 仅 snapshot 帧 ⇒ 不判 active（completed ⇒ settled） | `apps/server/src/agent/turn-reconciliation.test.ts`「⭐ 2027-01-02 s3 实证…」 |
| snapshot 后仍有真实增量 ⇒ 仍判 active（防修复过宽） | 同文件「snapshot resync 后紧跟真实增量帧…」 |
| 既有三态裁决全部回归 | 同文件 10 cases |

变异自检：去掉 `if (type === 'snapshot') continue` ⇒ 目标判据红（1 failed / 9 passed）；恢复后 10/10 绿。

## 5. 吃满上游（第一原则）

- 等价物检索：`PROBE_TERMINAL_TYPES` 与三态裁决语义既有；`snapshot` 帧语义在 `pi-runtime.client.streamEvents` 409 分支既有注释已定义（非增量 resync）。无新造协议/字段/状态。
- 接线优先：只在既有 `probeRunEventStream` 循环内加 `type==='snapshot'` 分流，未新增端点、未改 runtime、未改前端。

## 6. 回滚

单 commit revert（`agent.service.ts` 两处 + 测试）；无 DB migration、无新增持久化字段。
