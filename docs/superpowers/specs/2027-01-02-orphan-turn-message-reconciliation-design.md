# 孤儿回合消息对账（缺陷1）设计规格

- 状态：已定稿 v1
- 日期：2027-01-02
- 来源：CDP 真实用户 E2E（4 轮对话）实证缺陷 1——api 进程死亡时在跑回合的 assistant chat 消息永久丢失
- 关联：`docs/superpowers/specs/`（回合身份与单一写者、D2 本流结束必落库、P1c 账本投影）

## 0. 配图索引

**摘要**：孤儿回合消息对账——api 进程死亡时 owner 流（assistant 消息唯一写者）随之消失，被遗弃 run 在 pi-runtime 上跑完但 Nest 侧零落库。本规格从 `AgentEvent` 账本（DB、带 runId、text 段已折叠）重建孤儿 run 的助手消息快照，复用 `finalizeTurn` 唯一收束点落库，`(threadId, runId)` 唯一索引做数据库级防重。

| 图号 | 说明 |
|---|---|
| 图 1 | 缺陷形态与修复位置：owner 流唯一写者 → 进程死亡产生孤儿 run → 账本重建对账（§0） |
| 图 2 | 对账扫描流程：候选查询 → 三层过滤 → 纯函数重建 → finalizeTurn 落库（§4.1） |

正文交叉引用：§0（图 1）、§4.1（图 2 为扫描流程断言对象）。

## 0.1. 结论图

```mermaid
flowchart LR
  A["用户回合<br/>owner 流（POST chat）"] --> B["finalizeTurn 落库<br/>finally 前缀兜底"]
  A -. "api 进程被重建<br/>（compose up）" .-> C["owner 随进程死亡<br/>finally 不可达"]
  C --> D["孤儿 run<br/>（pi-runtime 继续跑）"]
  D --> E["旁听流 runs/events<br/>纯读不落库"]
  D --> F["⭐ 本规格：账本重建对账<br/>AgentEvent → AgentMessage"]
  F --> G["finalizeTurn<br/>runId 唯一索引防重"]
```

**图 1 · 缺陷形态与修复位置**：owner 流是 assistant 消息唯一写者，进程死亡产生孤儿 run；对账器从 DB 账本重建落库。

## 1. 问题定义（生产实证）

2027-01-02 E2E R2 回合（486s / 30 LLM turns）：回合中段并行 deploy（`af4623c2e`）05:49:38 UTC `compose up` 重建 lnkpi-api，owner 进程死亡；回合在 pi-runtime 上继续跑完（浏览器经 `runs/events` 重连重放观察），但**刷新后 R2 全部助手消息从历史消失**（两条 user 消息直接相连）。对照：R3/R4 失败轮卡片正常持久化（owner 存活走 finally）。

## 2. 根因（回代码核实，origin/master `93c7cbb0c`）

1. **assistant 消息唯一写者 = owner 流**：`agent.service.ts` `finalizeTurn`（含 D2 finally 前缀兜底，:4700 区域）只在**进程存活**时执行。容器重建 = 进程被杀 ⇒ finally 不可达 ⇒ 零落库。user 消息在 prompt 前即时落库（:1258）⇒ 只丢 assistant，与 R2 现象吻合。
2. **等价物 `projectOutOfTurnRuns` 救不了孤儿 chat run**（:732，注释 :335 自证「无人落库 ⇒ 刷新即失」）：
   - 触发面窄：只挂 `generationReaper.outOfTurnProjectionHook` 与 late-notify `onDelivered`（:4128），chat run 不产生 generation record 终态 ⇒ 无触发；
   - 因果断据不可满足：`createOutOfTurnRunAcceptor` 只记账自己见到 `agent_start` 的 run（防前缀冒充全量），而其订阅用 `live: true`（不重放）⇒ 订阅前已开始的 run 永远看不到起点 ⇒ 即使触发也整轮丢弃。
3. **旁听流 `runs/events`（agent.controller.ts :780）是纯读**：重放 + live 转发，无任何落库副作用。

## 3. 等价物检索（第一原则，逐项）

| # | 检索项 | 结论 | 证据 |
|---|---|---|---|
| 1 | 既有孤儿恢复机制 | `projectOutOfTurnRuns` 存在但触发面 + 因果断据双重不覆盖（见 §2.2），**复用其落库出口**（`persistOutOfTurnTurn`/`finalizeTurn`/runId 唯一索引），不复制其订阅/触发 | agent.service.ts :732/:760/:824 |
| 2 | DB 账本可否重建正文 | **可**：`text` 事件经 `textPersister` 段折叠后以**完整段**进 `pushTraceEvent`，带 `gSeq`（= currentPiEvent.seq）⇒ 落 `AgentEvent`（type='text'）⇒ 按 gSeq 拼接即 assistantText | agent.service.ts :3662/:3714/:3726（pushTraceEvent）、:3734（appendAgentEvent） |
| 3 | 账本是否带 runId | `AgentEvent.runId` 列 + `@@index([threadId, runId])` ⇒ 候选查询廉价 | schema.prisma :496-518 |
| 4 | 落库防重 | `AgentMessage` `@@unique([threadId, runId])`（SQLite NULL 不冲突）⇒ 数据库不变式兜底，双写者竞态安全 | schema.prisma :593-603、finalizeTurn `findTurnByRunId` |
| 5 | runtime lane 重放可否替代 | **不可作主路径**：lane buffer `BUFFER_LIMIT=500`，溢出 `shift()` 丢最旧 ⇒ 长回合（R2 实测 30 turns）`agent_start` 大概率已被丢 ⇒ acceptor 因果断据丢弃；且冷构建部署（20-25min）后 run 多已收束、lane 可能 GC/快照 resync | session-manager.ts :428-439/:633-647 |
| 6 | 终态判据既有词汇 | 账本内 `error` 事件由 `pushTraceEvent('error')` 落账（:4412）；`turn_settled` 被 P1c 排除出账本（metadata 承载）⇒ 终态判定用「error 命中 ⇒ failed；未命中 ⇒ truncated=true」保守口径 | :3738-3748 排除表、:4412 |
| 7 | 启动/周期钩子 | `AgentService.onModuleInit`（:569）已存在（注册投影回调）⇒ 挂点复用；周期扫描对齐 `generationReaper` 模式 | :569 |

## 4. 方案（v1 = 账本重建 + 周期扫描）

### 4.1 数据流

```mermaid
flowchart TD
  S1["扫描（boot+45s 起，每 10min）"] --> S2["AgentEvent 查候选<br/>runId 非空 且 ts >= now-24h"]
  S2 --> S3["按 threadId+runId 分组<br/>排除已有 AgentMessage 行的 runId"]
  S3 --> S4{"quiet ≥ 10min？<br/>（最后事件距 now）"}
  S4 -->|否| S5["跳过（本轮不处理）"]
  S4 -->|是| S6{"该 thread 有活跃 owner？<br/>（进程内 Set）"}
  S6 -->|是| S5
  S6 -->|否| S7["从账本行重建快照<br/>（纯函数 reconstruct）"]
  S7 --> S8["finalizeTurn 落库<br/>runId 透传 + 防重唯一索引"]
```

**图 2 · 对账扫描流程**：候选 → 过滤 → 重建 → 复用 `finalizeTurn` 唯一收束点落库。

（相邻图之间隔正文，满足 verify-spec-figures 相邻图判据。）

### 4.2 重建规则（纯函数，`orphan-run-reconciliation.ts`）

输入 = 该 `(threadId, runId)` 的账本行升序（按 gSeq），输出 = 快照：

| 项 | 规则 | 依据 |
|---|---|---|
| assistantText | 所有 `type==='text'` 行按 gSeq 序拼接 `data.text`（段已折叠，非 delta） | §3.2 |
| executionEvents | 保留 `tool_call`/`tool_result`/`turn_usage` 行原样（metadata 兼容集），`messageIndex` 随行 | P1c metadata 最小兼容集口径 |
| failed | 账本含 `type==='error'` 行 ⇒ true | §3.6 |
| sawTerminalEvent | `failed` 或最后一行 `type==='turn_usage'` ⇒ true；否则 false（metadata.truncated=true） | turn_usage 是回合末位事件；保守不谎称收束 |
| metadata | `buildTurnMetadata` 同源字段 + `reconciled: 'ledger'` | 与 owner 落库同构，前端零改动 |

**刻意不做**（v1 边界）：不重建 `toolCalls`/`linkedOutputs`/画布实体（账本事件是 UI 投影，画布动作提取需裸 `PiRuntimeEvent`，重建会把前缀冒充全量——对齐 N4「不比缺行更糟」纪律）；不做 lane 重放/live 再挂（BUFFER_LIMIT=500 使其对长回合不可靠，§3.5）；不处理「pi-runtime 与 api 同时死亡」（run 本就死了，非本缺陷范畴）。

### 4.3 落库与防重

- 复用 `finalizeTurn`（唯一收束点），`rewriteCanvasData: false`、`runId` 透传、`runStarted: true`。
- 防重三层：① 候选过滤（已有 AgentMessage 行的 runId 不进扫描结果）；② 落库前 `findTurnByRunId` 复查（owner 竞态窗口收窄）；③ `(threadId, runId)` 唯一索引终审。
- 残余竞态（已接受）：扫描期用户在同 thread 发新消息 ⇒ 新 run 不在候选集（扫描起点快照）⇒ 不受影响；扫描起点前已开始、owner 存活中且静默 >10min 的 run 理论可被抢先落前缀——单实例 + owner 活跃守卫 + 10min quiet 窗口下概率可忽略，且索引保证只落一份不重复。

### 4.4 判据（AC）

对照图 2 的流程逐段断言：候选（AC-6）→ 过滤（AC-2/AC-5）→ 重建（AC-1/AC-3）→ 落库（AC-4/AC-7）。图 1 标注的「owner 唯一写者 + finally 不可达」是 AC-1 的缺陷形态前提。

| # | 判据 | 验证 |
|---|---|---|
| AC-1 | 孤儿 run（账本有 runId、无 AgentMessage 行、quiet≥10min）被重建落库，content == 账本 text 段按 gSeq 拼接 | 单测 |
| AC-2 | 已有 AgentMessage 行的 runId 不重复落库 | 单测 |
| AC-3 | 账本含 error 行 ⇒ failed=true 且 metadata.truncated 不写；无终态 ⇒ truncated=true | 单测 |
| AC-4 | 落库走 finalizeTurn 且 runId 透传（同 runId 二次落库被 findTurnByRunId 拦截 no-op） | 单测（service 级） |
| AC-5 | 活跃 owner thread 的候选被跳过 | 单测 |
| AC-6 | 候选查询只取 runId 非空且 24h 窗内（避免全表扫描） | 单测 + 实现断言 where 条件 |
| AC-7 | 变异自检：把「排除已有行」判据反转 ⇒ AC-2 判据必红；把 gSeq 排序改成原序 ⇒ AC-1 必红 | 变异脚本 |

### 4.5 交付语义

零前端改动、零 prompt 改动、零 runtime 改动；纯 api 侧新增对账器。合并/部署需用户单独授权（惯例）。
