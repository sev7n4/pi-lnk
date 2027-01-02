# 七步链建链回扫（Rescue Scan）设计规格

状态：待评审（2027-01-02，源于 s3 复测遗留事项「链为显式补建」的缺陷化收口）
前置：`2026-12-29-creation-chain-m3-*.md`（建链单一 producer 裁决）、#1240/#1243/#1244（D6 触发判据三轮收敛，均已上线）
分支约定：实现走 feature 分支 + PR + squash merge。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分一类：**结构图**以 Mermaid 内嵌；无需视觉稿（无空间/比例诉求）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 回扫候选筛选与建链流程 | §5 | 实现接线与判据映射的自检锚点 |

## 1. 目标

1. 关闭 D6 残余缺口：**合格门作答发生在触发判据部署窗口之前、且线程内此后再无作答**的会话，从「永远漏建链（只能手动显式补建）」变为「≤60s 内被回扫自动补建」。实证：s3 冻结门作答 04:52 早于 #1244 部署 06:03，此后线程无新作答 ⇒ 自动建链永未触发，只能走 `?create=true` 补建。
2. 关闭第二个形态：`POST /answers` 的自动建链被 `.catch(() => null)` **静默吞掉**（瞬时 DB 错误 ⇒ 无日志、无自愈）——补 warn 日志 + 回扫兜底。
3. 判据零新增：回扫完全复用 `autoCreateFromParameterAnswer` 的全量既有判据，本包不写任何一条新的「什么算短剧意图」判定。

## 2. 范围（含明确不做）

**做**：`CreationChainService.rescueMissingChains()`（服务方法）+ `CreationChainRunner` 在 recover 节奏接线 + controller 吞异常补 warn 日志 + 服务端测试。

**不做**：
- **GET 端点副作用建链**（会话加载时顺手建）：GET 语义污染 + 无界触发面，否决。
- **改触发判据**：三审收敛后的结构化判据不动；回扫只是**同一判据晚一点执行**。
- **全量历史回扫**：有界窗口（默认 2h，与 runner `recover()` 同窗）；更早的存量会话继续走显式建链门（产品合法路径），不做一次性迁移。
- **前端改动**：链缺失的呈现不在本包。

## 3. 与既有规格的关系

- 继承 2026-12-29 裁决「建链单一 producer」：`createForSession` 仍是唯一 producer，回扫经 `autoCreateFromParameterAnswer` 间接调用它，零旁路。
- 继承 AC-9「不静默建链」：回扫不放宽判据——无合格门、无 Story 可归属的会话依旧零建链（C4/C6 判据）。
- 显式修订：自动建链触发点从「仅作答时刻」扩展为「作答时刻 ∪ runner 周期回扫」，判据集合不变。原裁决的动机（零关键词猜测、零模型判断）在回扫路径下同样成立。

## 4. 规范与判据（第一原则执行记录）

**等价物检索结论表**：

| 需求 | 等价物（已存在） | 结论 |
|---|---|---|
| 建链 producer | `createForSession`（事务内 Story 归属门 + S1 即 done） | 复用（回扫经 autoCreate 间接调用） |
| 触发判据全集 | `autoCreateFromParameterAnswer`：format 题 / 短剧语义 / `script_freeze` intent / 同线程近期门遍历（#1244） | 复用，零复制 |
| threadId→session 映射 | `AgentThread` 表（`id = threadId` → `sessionId`）；legacy 线程 `threadId === sessionId`（与 autoCreate 的 `threadId?.trim() \|\| sessionId` 同口径） | 复用 |
| 周期驱动纪律 | `CreationChainRunner`：单飞 tick、recover 每 12 tick ≈ 60s、catch warn 不炸主循环、`CREATION_CHAIN_RUNNER_ENABLED` flag 门控 | 复用（回扫挂同一节奏） |
| 有界扫描先例 | `recover()` 的 `RECOVER_LOOKBACK_MS = 2h` | 同窗复用 |

**触发点现状取证**：`autoCreateFromParameterAnswer` 唯一调用点 = `agent.controller.ts` 的 `POST /sessions/:sessionId/answers`（:936）；`creation-chain.runner.ts` 只扫描**已存在**的链（无建链回扫）；`git grep` 全库无其他 backfill/sweep 等价物。

**残余缺口推导**：近期门遍历（#1244）虽然能补「部署前作答」，但它**只在下一次作答时执行** ⇒ 「此后再无作答」的会话（s3 实证形态）永远漏；controller 静默吞错 ⇒ 第二形态无自愈也无观测。

## 5. 架构与契约

见图 1。

```mermaid
flowchart TD
    A["recover 节奏触发回扫"] --> B["扫描 2h 内 answered 门 · take 50 · 按 threadId 去重"]
    B --> C{"候选为空？"}
    C -->|是| L["返回本轮新建数"]
    C -->|否| D["threadId → AgentThread.sessionId · 缺行退 threadId 本身"]
    D --> E{"Session.userId 存在？"}
    E -->|否| F["跳过该候选"]
    E -->|是| G["调用 autoCreateFromParameterAnswer · 全量既有判据"]
    G -->|新建成功| I["计数 +1"]
    G -->|抛错| J["catch warn · 不炸整轮"]
    F --> K{"还有候选？"}
    I --> K
    J --> K
    K -->|是| D
    K -->|否| L
```

**图 1 · 回扫候选筛选与建链流程**：候选资格只看「窗口内有 answered 门」这一结构化事实；建不建链完全交给既有判据，回扫自身零判定逻辑。

**契约细节**：

- `CreationChainService.rescueMissingChains(now = new Date(), opts?: { lookbackMs?: number; take?: number }): Promise<number>`
  - 默认 `lookbackMs = 2h`（复用 runner 常量语义）、`take = 50`；
  - 扫描：`pendingInterruption.findMany({ where: { status: 'answered', updatedAt: { gte: cutoff } }, orderBy: { updatedAt: 'desc' }, take })`，按 `threadId` 去重保序；
  - 映射：`agentThread.findUnique({ where: { id: threadId } })` → `sessionId`；无行 ⇒ 退 `threadId` 本身（legacy 口径）；`session.findUnique` 取 `userId`，缺失 ⇒ 跳过；
  - 扫前快照候选会话的既有链集合（`creationChain.findMany({ where: { sessionId: { in } } })`）；逐候选 `await this.autoCreateFromParameterAnswer(sessionId, userId, threadId)`，单候选 `catch` + `console.warn` 不中断；
  - 返回「本轮新建成链数」= 扫后存在而扫前不存在的会话数（幂等可重入）。
- `CreationChainRunner.tickOnce()`：recover 分支内、`recover()` 之后追加 `await this.service.rescueMissingChains().catch((err) => console.warn('[creation-chain] rescue failed', err))`（启动首 tick 即跑 ⇒ 部署窗口漏建在重启后 60s 内自愈）。
- `agent.controller.ts`：`.catch(() => null)` 改为 `.catch((err) => this.logger.warn(...))`（响应行为不变，仍不影响作答主流程）。

## 6. 打样/主场景规格

s3 形态回放（测试夹具级）：`PendingInterruption`（`intent: 'script_freeze'`，answered，`updatedAt` 在窗口内）+ 该 threadId 的 `AgentThread` 行 + 无 `CreationChain` 行 ⇒ `rescueMissingChains()` 返回 1，且落库链 `currentStage = 'S2'`、S1 `done`（与作答时刻路径产物逐字段一致）。

## 7. 数据与状态变更

无迁移、无新表、无新列。写入面 = 既有 `CreationChain/CreationChainStage/Story`（全部经由既有 producer）。

## 8. 纯函数与算法（含单测要求）

`rescueMissingChains` 本体是 IO 编排（无纯函数抽取点）；其判定全部下沉在既有 `autoCreateFromParameterAnswer`（已有 17 个判据测试守护）。本包测试全部打在**回扫自身的真实行为分支**上（见 §10）。

## 9. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `apps/server/src/agent/creation-chain.service.ts` | 新增 `rescueMissingChains()` |
| `apps/server/src/agent/creation-chain.runner.ts` | recover 分支接线回扫调用 |
| `apps/server/src/agent/agent.controller.ts` | 自动建链 catch 补 warn 日志 |
| `apps/server/src/agent/creation-chain.rescue.test.ts` | 新增：回扫行为测试（TDD 先写先红） |

## 10. 测试策略与验收标准

| 判据 | 内容 | 变异自检 |
|---|---|---|
| C1 | **s3 形态**：窗口内 answered `script_freeze` 门 + AgentThread 映射 + 无链 ⇒ 建链成功、返回 1、S1 done/cur=S2 | 去掉回扫对 autoCreate 的调用 ⇒ 红 |
| C2 | 已有链 ⇒ 返回 0、`creationChain.create` 零调用（幂等） | 去掉扫前快照判重 ⇒ create 可能重复调用 ⇒ 红 |
| C3 | 门 `updatedAt` 早于 lookback ⇒ 不进候选、返回 0 | 改 where 恒真 ⇒ C3 红 |
| C4 | threadId 无 AgentThread 行且按 threadId 查无 Session ⇒ 跳过、零建链 | 去掉 userId 守卫 ⇒ 红 |
| C5 | 候选一 autoCreate 抛错 ⇒ 候选二仍被处理（隔离），返回部分计数 | 去掉单候选 catch ⇒ 整轮 reject ⇒ 红 |
| C6 | 窗口内只有非 qualifying 门（plan_confirm 无短剧信号无 freeze intent）⇒ 返回 0、零 create | 依赖既有判据，回扫层断言零写入 |
| C7 | runner 接线：recover 节奏（首 tick + 每 12 tick）调用 `rescueMissingChains`，且异常不影响 tick 主循环 | 删 runner 调用 ⇒ C7 红 |

配套：`tsc --noEmit`（shared/server）提交前必跑；既有 `creation-chain.auto-create.test.ts`（17 例）全绿 = 判据零漂移回归门。

## 11. 风险

- **回扫建链的「迟到突变」**：用户作答 2h 后链才出现（相比作答即建）。产品语义可接受（链是记账观察者，非交付前置）；UI 会显示链面板出现，无破坏性。
- **ensureStory 副作用放大**：候选窗口内的 qualifying 会话若本无 Story，回扫会补建 Story——与作答时刻路径行为一致（D6 裁决），非新语义。
- **性能**：每 60s 一次 take-50 有界查询 + 至多 50 次候选处理（绝大多数被「已有链」短路），4 核 CVM 负载可忽略。

## 12. 后续包 / 路线图

- 存量会话（>2h 窗口外）的链缺失：维持显式建链门 `?create=true`（产品合法路径），不做批量迁移。
- 链缺失的前端可见性（「这个会话本可以有链」提示）：独立事项，不在本包。

## 13. 配图规范自检

`pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-02-creation-chain-rescue-scan-design.md`：✓ 通过（0 错误 0 警告，2027-01-02 实跑）。
