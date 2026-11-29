# 回合外生成终态通报：store-and-forward 治本设计（L1+L2+L3）

> 2026-11-29 · 产线实证：会话 `cmx05m9d200a6pb01n0dxfvd7` 的 video 记录 `cmx1leh110024p201loeso9gm`
> 失败通报每轮 `session not found`（pi-runtime 404），重试到 lookback 窗口滑出后静默永久丢失。

## 1. 生产取证（根因链，逐跳实锤）

| # | 事实 | 证据 |
|---|---|---|
| 1 | 画布会话不传 threadId ⇒ `AgentThread.id == 画布会话 id` | `agent.service.ts:1039` `effectiveThreadId = threadId?.trim() \|\| sessionId` |
| 2 | pi-runtime notify-generation **只查内存 Map**（`require()`），磁盘重载 `ensureLoaded` 只接在 events 端点 | `app.ts:423` handler vs `app.ts:654`（唯一 ensureLoaded 调用点） |
| 3 | 该会话为 BYOK（`meta.json: provider=byok-ea8288a2e48b`）+ pod 3 次重启 + 30min TTL ⇒ 内存会话必丢 | 生产 pod/磁盘取证 |
| 4 | `ensureLoaded` 身份预检对 BYOK **设计上必 false**（apiKey 不落盘红线）⇒ 离线会话在 runtime 侧永远无法重活 | `session-manager.ts:1193` 注释明示 |
| 5 | Nest 侧 10min lookback 滑出后**静默永久丢失**：不落 marker、无降级面、无观测；`late-generation-notify.ts:292` 注释「会话不在本实例 ⇒ delivered:false」与实现（404 throw）不符 | 代码 + 生产日志 |

**架构定性**：通报是推送式，却耦合「runtime 会话存活」这一不可保证的瞬态。pi-agent-core 的
lane/followUp 是活体语义，跨重启投递属宿主职责——治本必须在 Nest 层。

## 2. 等价物检索结论表（第一原则）

| 需求 | 等价物 | 结论 |
|---|---|---|
| 会话复活后的投递通道 | `notifyGeneration` push 全链路（reaper scan → thread lookup → onBeforeNotify arm → markNotified） | ✅ 复用，零新建 |
| 「迟到事实注入」先例 | P1-A 迟到答案注入（pi-runtime session-manager followUp +「迟到+仅作参考」文案纪律） | ✅ 语义模板复用 |
| 回合外简报的投影落库 | `armOutOfTurnProjection` / `projectOutOfTurnRuns`（agent.service 公有方法，reaper 经钩子使用） | ✅ 直接调用 |
| 持久去重键 | `GenerationRecord.metadata.agentTurnNotified`（durable，进程重启不重发） | ✅ 扩展语义，零 migration |
| 投递失败兜底 | 无（现状=静默丢失） | ⇒ 本刀新增（见下） |
| pi 侧离线通知机制 | 上游 pi-agent-core 无（lane/followUp 均活体语义） | ✅ 宿主层职责判定成立 |

## 3. 设计

### L1 store-and-forward（治本）：deferred push

**核心洞察**：不必做 prompt 注入改造——会话在**下一轮用户发言时必然复活**（create/resume 由
本轮请求自带身份），此时把「未投递的终态简报」重新走一遍既有 push 通道即可，简报轮以
followUp 排在用户本轮之后。零新 prompt 机制、零 runtime 改动。

- 新增 `notifyPendingForSession(prisma, client, logger, sessionId, opts)`（late-generation-notify.ts）：
  - 查 pending：`status ∈ {completed,failed}` + `nodeId 非空` + `updatedAt ≥ now-maxAge`
    （默认 24h，env `LATE_NOTIFY_INJECT_MAX_AGE_HOURS`）+ `isBriefPendingOutcome(meta.agentTurnNotified)`；
  - pending 判定：marker **未设置** 或 **`undeliverable:*`** ⇒ pending；`delivered/suppressed:*/no-target/no-thread` ⇒ 非pending；
  - 投递：与 reaper scan 逐字节同形（thread 解析 → onBeforeNotify arm → notifyGeneration → markNotified）；
  - 抛错不落 marker ⇒ 下一轮再试（终态记录不消失）。
- 挂钩点：`agent.service.ts` turn 主块 `client.prompt` **接受后**（`turnMode = 'run'`，会话已复活、
  followUp 队列在用户本轮之后）fire-and-forget，`piLateNotifyEnabled()` 把门；
  `onBeforeNotify = armOutOfTurnProjection` / `onDelivered = projectOutOfTurnRuns`（与 reaper 钩子同源）。
- **已知取舍**：多 pending 记录逐条 followUp（N 条 = N 个排队简报轮；N 通常 1-2，批量化端点列为
  follow-up 不入本刀）；并发 turn 极小概率双简报（claim 竞态窗口 < 1s，可容忍，注明）。

### L2 opportunistic push（现状保留为加速路径）

reaper 5min 巡检 push 原样保留：会话恰好存活 ⇒ 即时简报。与 L1 共用 `agentTurnNotified` 去重键，
先到先得、后到跳过。

### L3 卫生修复（止血）

1. **pi-runtime**：notify-generation handler 在 `notifyGenerationTerminal` 前 `await manager.ensureLoaded(sessionId)`
   （false ⇒ 404 语义不变）——platform 会话离线后 reaper 可救活；BYOK 照旧 404（红线不动）。
2. **Nest**：scan 重试封顶——`metadata.agentTurnNotifyAttempts` 计数，≥6（30min）落
   `agentTurnNotified: 'undeliverable:session-gone'`（停止刷屏；L1 仍视为 pending）。
3. **注释纠偏**：`late-generation-notify.ts:292` 旧行为注释改为如实描述（404 throw ⇒ 重试/封顶）。

### 边界（明确不做）

- 不为通知重建 BYOK 会话（apiKey 不落盘红线不动）；
- 不新增任何「无人写入」字段——全部复用 metadata 既有键；
- 不做批量简报端点（follow-up）。

## 4. 验收判据

- 单测：pending 判定矩阵（unset/undeliverable=可投；delivered/suppressed/no-target/no-thread=跳过）、
  封顶落 marker、L1 投递同形（arm→notify→mark）、抛错不落 marker；
- 变异：删 pending 判定 / 删封顶 ⇒ 对应用例红；
- 生产复测：BYOK 会话离线 → 记录落终态（无 push 通路）→ 用户下一轮发言 ⇒ 简报在用户轮后出现。
