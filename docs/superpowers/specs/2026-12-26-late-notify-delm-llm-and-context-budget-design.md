# 回合外终态通报去 LLM 化与上下文预算治理（P1/P2/P3）设计规格

> 状态：待评审（2026-12-26）· 待实施
> 起因：生产会话 `cmy44kj67003hpk01tupj1z1h` 撞平台共享文本模型日配额 429。
> 二轮只读取证确认根因不在该会话，而在**同一账号另一会话的「终态通知风暴 + 上下文雪球」**：
> 315 条回合外终态通报 → 730 次 LLM 调用 → 占该会话 prompt token 的 **62.5%**；
> 其中 **291 条源自视频日配额墙失败**（跨能力级联）。
> 取证方式：只读 SSH（`lnkpi-api` 容器 sqlite + pi-runtime pod transcript/events.jsonl），未改生产数据/配置。
> 分支约定：实现走 feature 分支 + PR + squash merge；**合并 / 部署 / 生产取证需单独授权**。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 回合外终态通报的三条投递路径（限流失败确定性落库 / 合并后一轮 / 逐条旧行为） | §5.1 | 锚定 P1 的分支判据与 kill switch 回退面 |

## 1. 目标与完成定义

本单是配额墙治本方案的 **P1/P2/P3 层**（P0 属用户主权决策，本单不做，见 §2.2）。

- **P1 通报去 LLM 化**：同线程多条终态**合并为一次投递**；**全为「失败且原因是上游限流/配额」**的批次**不开 LLM 轮**，改走确定性系统事件落库。
- **P2 上下文体积治理**：`tool_result.details` 体积上限（只治理磁盘/账本，**不进模型**）；常驻工具 schema 预算机检防回归。
- **P3 可观测与压缩预算**：压缩摘要预算约束 + 摘要体积指标；`turn_usage` 携带**触发来源**（user / notification / system_event），把本次手工归因变成常驻指标。

完成定义：§8 全部判据转绿，且四包 `tsc --noEmit` 全 0。

## 2. 范围

### 2.1 本单做

1. **P1-a 限流失败免 LLM**（`apps/server/src/agent/pi-runtime/late-generation-notify.ts`）：
   命中「`status==='failed'` 且失败原因匹配限流/配额谓词」的记录，**不调** `client.notifyGeneration`，
   改由注入的 `deliverSystemEvent` 端口落确定性系统事件消息 + marker `system-event:<recordId>`。
2. **P1-b 单记录确定性写库出口**（`apps/server/src/agent/out-of-turn-fallback.ts`）：
   从既有轨道 B 抽出 `deliverSystemEventForRecord`（幂等查重 + `runWithMessageSeq` + 清洗 + marker），供 P1-a 复用。
3. **P1-c 合并投递（前沿触发）**（`services/pi-runtime/src/notify-coalesce.ts` + `session-manager.ts`）：
   `notifyGenerationTerminal` 增加每会话窗口：窗口内**第一条立即投递**（零延迟、逐字节等于旧行为，
   保住「`await` 返回时 followUp 已入队」的既有契约），**后续条目进缓冲**、窗口到期合并成**一条** followUp、只开一轮。
   ⚠️ 合并是**突发保护**，不是风暴主修复——稀疏到达（每 tick 一条）时合并不产生收益，主修复是 P1-a。
4. **P2-a details 体积上限**（`services/pi-runtime/src/tool-result-budget.ts` + `index.ts`）：`after_tool` 对 `details` 做 JSON 体积上限，超限替换为截断占位；**不动 `content`**。
5. **P2-b 常驻工具 schema 预算机检**（`scripts/verify-tool-schema-budget.ts`）：断言常驻工具 schema+描述的 `approxTokens` ≤ 预算，超限 exit 1 并列出 top offenders。**不改任何工具定义**。
6. **P3-a 压缩摘要预算**（`services/pi-runtime/src/compaction-retention.ts` + `session-manager.ts`）：保留段指令增加摘要总长硬预算；压缩审计处记录摘要字符数与超预算指标。
7. **P3-b turn 触发来源归因**（`services/pi-runtime/src/session-manager.ts` → `apps/server/src/agent/pi-runtime/pi-events.ts`）：
   run 起点记录 `trigger`，`agent_end` 事件 data 带上，`turn_usage` 折叠时透出。

### 2.2 本单明确不做

- ⛔ **不做任何自动切模型 / 切渠道**（P0）：换渠道意味着改用用户自己的 key 记账、数据发往不同供应商，
  属**用户决策**。本单不动 `resolveQuotaSafeAlternative`（L3 软路由）与 `defaultTextModel`。
- ⛔ **不改 vendor**（`vendor/earendil-works/**`）、不改 `prompt-registry` 正文、不动计费与积分语义。
- ⛔ **不做压缩摘要硬截断**：摘要需保 `missingSummarySections` 必需段，硬截断会破坏结构；本单只做预算指令 + 指标。
- ⛔ **不新增事件类型 / 不新增 observer 注入契约键**（冻结注入契约 G3 棘轮）：`trigger` 只作为既有 `agent_end` / `turn_usage` 的 **data 字段**。
- ⛔ **不改 `content` 截断口径**（`capToolResult` 24k 现状保持）。

## 3. 与既有规格的关系

- 复用 `late-generation-notify.ts`（轨道 A）、`out-of-turn-fallback.ts`（轨道 B）、`tool-result-budget.ts`、
  `compaction-retention.ts`、`pi-events.ts` 的既有链路；**只接线与加门，不新建引擎**。
- 显式修订：轨道 A 的「每条终态各开一轮」在**限流失败**与**同窗口多条**两种形态下改为合并/确定性落库；
  单条、非限流形态保持逐字节旧行为（§8 判据 P1-3）。

## 4. 规范与判据（后续同类需求直接套）

1. **系统事件不得默认走 LLM**：能在服务端确定性表达的事实（节点终态、失败原因），优先写结构化事实 + 画布状态；
   只有「需要模型决策/措辞」时才开轮。
2. **同源事件必须可合并**：同一线程、同一时间窗内的同类通知，合并为一次投递；合并窗口必须是可关的 kill switch。
3. **治理面与模型面分开**：只影响磁盘/账本的字段（如 `details`）与影响模型上下文的字段（`content`）必须分开治理，
   不得用同一把尺子（否则会误以为改了 `details` 就能省 token）。
4. **预算必须有机器判据**：常驻工具 schema、摘要长度这类「只涨不跌」的量，必须有 CI 可跑的断言，而不是注释里的自觉。

## 5. 架构与契约

### 5.1 通报投递决策（P1）

三条投递路径（限流失败确定性落库 / 合并后一轮 / 逐条旧行为）的分支判据见 图 1；kill switch 的回退面也在图上标出。

```mermaid
flowchart TD
  A["reaper / L1 扫到未通报终态"] --> B{"记录是 failed 且原因命中限流/配额？"}
  B -->|是| C["P1-a 确定性系统事件落库 + marker system-event"]
  B -->|否| D["调 runtime notify-generation"]
  C --> E["零 LLM 轮 · 画布节点状态已由既有写者更新"]
  D --> F{"该会话窗口内已有条目？"}
  F -->|否| H["前沿触发：立即单条开一轮（逐字节旧行为）"]
  F -->|是| G["进缓冲，等窗口到期"]
  G --> I["窗口到期：其余合并成一条 followUp 开一轮"]
```

**图 1 · 回合外终态通报的三条投递路径：限流失败走确定性落库（零 LLM）；其余按前沿触发——窗口内首条立即投递、后续条目合并为一次投递；窗口关闭时退回逐条旧行为。**

### 5.2 契约变更

- `LateNotifyClient.notifyGeneration` 签名不变（单条 payload）；P1-a 在**调用前**分流，故无跨服务契约变更。
- `notifyLateGenerationTerminals` / `notifyPendingForSession` 新增**可选** `opts.deliverSystemEvent` 端口
  （缺省 = 不启用 P1-a，逐字节旧行为）。
- runtime `agent_end` 事件 `data` 新增可选 `trigger?: 'user' | 'notification' | 'system_event'`；
  Nest `turn_usage` 事件 `data` 新增可选 `trigger`（缺省不带，向后兼容）。

## 6. 纯函数与算法

- `isRateLimitedFailureReason(text)`：`/限流|配额|额度|\b429\b|rate.?limit|too many requests|quota/i`。
  刻意**不复用** `parseQuotaFailure`（其正则只覆盖英文措辞，生产视频失败文案是中文「上游生成服务限流」）。
- `renderNoticeText(items)`：`items.length === 1` 时返回与旧实现**逐字节相同**的文案；多条时输出「共 N 条」列表。
- `capToolDetails(details, maxChars)`：JSON 序列化体积超限时返回 `{ __truncated: true, originalChars, preview }`，否则原样返回。

## 7. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `apps/server/src/agent/pi-runtime/late-generation-notify.ts` | 限流失败谓词 + flag + `deliverSystemEvent` 分流 |
| `apps/server/src/agent/out-of-turn-fallback.ts` | 抽出并导出 `deliverSystemEventForRecord` |
| `apps/server/src/studio/generation-reaper.service.ts` | 注入 `deliverSystemEvent` 端口 |
| `apps/server/src/agent/pi-runtime/pi-events.ts` | `turn_usage` 透出 `trigger` |
| `services/pi-runtime/src/notify-coalesce.ts`（新） | 纯函数文案 + 去抖合并器 |
| `services/pi-runtime/src/session-manager.ts` | 接线合并器；`trigger` 记录与 `agent_end` 透出；压缩摘要指标 |
| `services/pi-runtime/src/tool-result-budget.ts` | `capToolDetails` |
| `services/pi-runtime/src/index.ts` | `after_tool` 接线 details 上限 |
| `services/pi-runtime/src/compaction-retention.ts` | 摘要预算指令 |
| `services/pi-runtime/src/metrics.ts` | 三个新观测口（details 截断 / 通报合并 / 摘要体积） |
| `scripts/verify-tool-schema-budget.ts`（新）+ `package.json` | 常驻 schema 预算机检 |

## 8. 测试策略与验收标准

| 判据 | 内容 |
|---|---|
| **P1-1** | 全为限流失败的 N 条记录 ⇒ `notifyGeneration` 调用 **0** 次、系统事件落库 **N** 条、marker 全为 `system-event:<id>` |
| **P1-2** | 前沿触发：窗口内第 1 条**立即**入队（`await` 返回时已入队）；后续 2 条进缓冲，窗口到期合并为 **1** 条 followUp（文案含这 2 个节点） |
| **P1-2b** | 稀疏到达（每条之间窗口都已到期）⇒ 逐条投递（合并**不产生收益**，如实记录而非假装收敛） |
| **P1-3** | 窗口关闭（`PI_RUNTIME_NOTIFY_COALESCE_MS=0`）或单条 ⇒ 文案与旧实现**逐字节相同** |
| **P1-4** | flag 关闭 ⇒ P1-a 不生效（回退逐条 LLM 通报） |
| **P2-1** | `details` 超限时 `content` 逐字节不变、`details` 被替换为截断占位 |
| **P2-2** | `verify-tool-schema-budget` 在当前 master 绿；人为把某常驻工具描述加长越过预算 ⇒ exit 1 |
| **P3-1** | 保留段指令含摘要预算；压缩审计产出摘要字符数指标（超预算计 `over_budget`） |
| **P3-2** | `agent_end.data.trigger='notification'` ⇒ `turn_usage.data.trigger==='notification'`；无 trigger ⇒ 不带该键 |
| **零回归** | 现有 `late-generation-notify.test.ts`（34 例）、`tool-result-budget` 相关测试、`compaction-retention` 测试全绿 |

每条判据须做**变异自检**（把实现改回缺陷形态 ⇒ 判据必红），并在提交前补 `tsc --noEmit`（shared/server/web/runtime 各一次）。

## 9. 第一原则：等价物检索结论

| 需求 | 上游 / 既有等价物 | 结论 |
|---|---|---|
| 确定性系统事件落库 | `out-of-turn-fallback.ts`（轨道 B，已上线） | **接线**：抽出单记录出口复用，不新建 |
| 事件合并 | vendor `followUp` 队列 + `queueFreshnessMs` 门禁 | **接线**：在宿主侧加去抖窗口，不改 vendor 队列语义 |
| 限流语义判定 | `packages/shared/src/quotaFailure.ts` | **部分复用**：其正则不覆盖中文文案 ⇒ 本单补一个本地谓词，不改 shared |
| 工具结果体积治理 | `tool-result-budget.ts`（`capToolResult`） | **扩展**：新增 `capToolDetails`，与 `content` 分治 |
| 压缩摘要定制 | vendor `customInstructions` 通道 + `compaction-retention.ts` | **接线**：追加预算指令，不 fork vendor |
| turn 归因 | `turn_usage` 既有折叠（`pi-events.ts`） | **接线**：加一个 data 字段，零新事件类型 |
