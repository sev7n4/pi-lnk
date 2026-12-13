# G-2 规格降级（D-1）：硬编码 1080p→720p 自动降级设计规格

> 母缺口单：`docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` §12.3.4 **G-2**（降级执行路径不存在）。
> 用户拍板（2026-12-13）：G-2 = **D-1 规格降级**，硬编码规则「渲染重试耗尽后 1080p→720p 重渲」；**自动降级**（无需用户确认）；不改交付语义（`altersSemantics:false`）。
> 本单明确**不做** D-2 内容降级（换素材，属 G-1 已另立通路 / `altersSemantics:true` ⇒ 永不自动）。

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | Mermaid flowchart | 降级在 `decideRepair` 判定序列中的位置（状态→上界→重试→降级→交回） |
| 图 2 | Mermaid sequenceDiagram | 自动降级的执行链（判定→set_export→草稿重置→步重置→下一 tick） |

## 1. 目标

让「渲染反复失败」有**无需用户在线**的退出路径：渲染步的重试类动作（含 G-1 的换素材）都不可用时，系统**自动**把成片导出分辨率从 1080p 降到 720p 重渲一次，并在事务/画布上留下**可观测的降级标注**。全程**零付费**、**不改交付语义**（画面内容/镜头/时长不变，仅分辨率档位下降）、**不改 `nodeId`**（计划指纹不变）。

## 2. 范围（含明确不做）

### 2.1 本单做

1. **硬编码降级规则**：`degradableSpec` 由服务端 `buildRepairContext` 按**固定规则**填值，不新增计划字段、不造无人写入的数据面（第一原则 §2）。
2. **自动降级执行通路**：执行器把 `degrade` 决策**真的执行**（而非转交回）：`set_export(resolution:'720p')` → 草稿重置 → 失败步回 `pending` → 事务回 `running`。
3. **降级标注持久化**：`degradedArtifact.note` 落到事务步 `detail`（既有结构化字段，非新字段），可被卡片/进度读取。
4. **判据 + 变异自检**：shared 判定层 + server 执行层 + 变异脚本，证明判据真咬得住。

### 2.2 本单不做（明确排除）

- ❌ **D-2 内容降级**（换素材出片）：`altersSemantics:true`，永不自动；素材替换由 G-1 通路承担。
- ❌ 新增任何计划/画布字段（`degradableSpec` 复用既有输入字段，标注复用 `step.detail`）。
- ❌ 改 `resubmit_generate`（付费）路径。
- ❌ 生产部署 / 合并 / 取证（需单独授权）。

## 3. 与既有规格的关系

| 规格 | 关系 |
|---|---|
| 母单 §12.3.4 G-2 | 本单闭合该缺口 |
| A2-1 降级分级（母单 §5.6 / AC-C7/C19/C20） | 复用 `degrade_spec` 动作定义与 `decideRepair` 第 8 步；本单补**执行通路** |
| G-1a/G-1b 素材替换 | 降级是「换素材也不行」之后的最后自动退路；二者共用草稿重置 op |
| A2-2 三重上界 | 降级受上界约束（第 5 步先于第 8 步），不会突破 `REPAIR_MAX_COUNT=3` |

## 4. 关键事实（回代码核实，禁凭印象）

| # | 事实 | 代码位置 |
|---|---|---|
| F1 | `degradableSpec` 是 `RepairContext` 的**既有输入字段**，`decideRepair` 第 8 步读它 | `deliveryRepair.ts:366,460` |
| F2 | 服务端 `buildRepairContext` ⑪ **恒 `undefined`** ⇒ 第 8 步永不可达 | `delivery-runner.service.ts:664-665` |
| F3 | 执行器把 `degrade` 决策**一律转 handoff**（注释「本轮不做自动降级 §2.3」），两处 | `delivery-runner.service.ts:440-462, 578-603` |
| F4 | `degradedArtifact` 在 shared 判定层产出，但**全仓无消费点**（0 处落库/上屏） | grep `degradedArtifact` 仅 `deliveryRepair.ts` 自身 |
| F5 | `degrade_spec` **被排除**出 `repairActionsForStep`（只 ret.. 类），只在第 8 步触发 ⇒ 天然「重试耗尽后」 | `deliveryRepair.ts:200-214,459` |
| F6 | 三重上界（第 5 步）**先于**降级（第 8 步）⇒ 降级不突破 `REPAIR_MAX_COUNT=3` / `TOTAL_MS` / `SINGLE_MS` | `deliveryRepair.ts:420-433,459` |
| F7 | `set_export` op **已支持** `resolution:'720p'\|'1080p'`（allowlist），且草稿默认 `1080p` ⇒ 现成执行通路，零新建（实施期核实订正路径：op 定义在 `packages/shared/src/canvas/videoTimeline.ts:51`，reducer 在 `:102`；默认值在 `apps/server/src/.../video-timeline.service.ts:99`） | `packages/shared/src/canvas/videoTimeline.ts:51,102`、`video-timeline.service.ts:99` |
| F8 | `degrade_spec` 声明 `altersSemantics:false / autoEligible:true / reentry:'none' / idempotent:true` | `deliveryRepair.ts:128-140` |
| F9 | 步 `detail` 是既有结构化字段，重试计数标记（`repair#N`）即写在此 ⇒ 降级标注复用它不造字段 | `deliveryRepair.ts` `stripRepairWindowMarks` / `repair#N` 机制 |
| F10 | `RunnerDraftView.exportSnapshot?: TimelineExport` **已存在**，`readDraftView` 已从画布读出 ⇒ 降级判定零新读取 | `deliveryRunner.ts:24-32`、`delivery-runner.service.ts:112-130` |
| F11 | `stripRepairWindowMarks` 只清 `repair#N`/`repairAt=`，`degraded:720p` 标记可存活（rearm 时不被抹） | `deliveryRepair.ts:628-634` |

## 5. 第一原则：吃满上游三关（等价物检索结论表）

| 需求 | 上游/既有等价物 | 结论 |
|---|---|---|
| 「降分辨率」的执行动作 | `TimelineOp.set_export{resolution}`（`videoTimeline.ts` 既有 op，allowlist 含 720p） | ✅ **直接接线**，不新建 op |
| 降级触发规则 | `RepairContext.degradableSpec` + `decideRepair` 第 8 步（既有判定分支） | ✅ **填值即可**，不改判定逻辑 |
| 降级动作定义 | `REPAIR_ACTIONS` 的 `degrade_spec`（既有，`autoEligible:true`） | ✅ 复用，不新增动作 |
| 降级标注落点 | `DeliveryExecutionStep.detail`（既有，已承载 `repair#N` 计数标记） | ✅ 复用，不新增字段 |
| 草稿重置 | G-1b/prepare 共用的 `timelines.edit({ops:[{op:'request_render'}]})` | ✅ 同一 service 同一 op，零新建 |
| 失败步回可执行态 | `execution.repair({key})`（A2 既有，`repairDeliveryExecution`） | ✅ 复用，与自动修复同族 |
| 计划指纹不变 | 全链不改 `nodeId`、不改 plan ⇒ `planDigest` 恒定 | ✅ 无需重建事务 |

⇒ **零新建数据面 / 零新字段 / 零新 op**。本单是**接线 + 填值 + 打通执行分支**，符合「接线优先于新建」。

## 6. 契约与口径（见 图 1、图 2）

### 6.1 硬编码降级规则（唯一口径）

```
degradableSpec =
  （当且仅当 失败步 key === 'render'
           且 当前草稿 export.resolution === '1080p'
           且 该失败步的 deliveryRepairCount >= REPAIR_MAX_COUNT - 1（即已重试 2 次））
    ? { resolution: '720p', note: '渲染多次失败，已自动降为 720p 出片' }
    : undefined
```

- ⭐⭐ **次数闸不可省（实施期 reachability 修正）**：`decideRepair` **预判不带证据**（`reentryReady:{}`），
  `retry_render` 在第 7a 条因缺 `reset_draft_status` 正向证据被滤掉 ⇒ 若 `degradableSpec` 只按「render+1080p」填，
  第 8 步会在**首次**渲染失败就降级，**跳过正常重试**，违背「渲染重试耗尽后降级」的用户拍板。
  ⇒ 填值层加次数闸（`deliveryRepairCount(该失败步) >= REPAIR_MAX_COUNT - 1`，复用 shared 单一口径）；
  **不改 `decideRepair` 判定逻辑**（本单仍零改判定）。判据 AC-G2-e / 次数闸用例锁死这一点（变异⑥证明咬得住）。
- ⭐ **只降一档**（1080p→720p），720p 已失败则不再降（allowlist 无更低档，防死循环）。
- ⭐ **只对 render 步**：timeline/trim/generate 步的失败不触发规格降级（语义不匹配：它们不是渲染分辨率问题）。
- ⭐ **口径在服务端判定层** `buildRepairContext` 填值：分辨率取 `RunnerDraftView.exportSnapshot?.resolution`（**既有字段**，`readDraftView` 已从草稿节点 `data.timeline.export` 读出，零新读取）；前端/模型零参与。

### 6.2 自动降级执行链

当 `decideRepair` 返回 `{kind:'degrade', action:degrade_spec, stepKey:'render', degradedArtifact}`：

1. `set_export(resolution:'720p')` 到草稿节点（幂等：已是 720p 则 no-op）。
2. `request_render` 重置草稿到就绪态（与 prepare 同源）。
3. `execution.repair({key:'render'})` 把失败步回 `pending`、事务回 `running`、消耗一次 `repair#N`（纳入上界）。
4. 步 `detail` 追加降级标注 `degraded:720p`（复用既有字段；`stripRepairWindowMarks` 需保留该标记，不被下次重试清掉）。
5. 下一 tick 由既有 `decideRunnerStep` 用 720p 草稿推进渲染。

### 6.3 幂等与终止

- 同一事务最多降一次：720p 下 `degradableSpec` 为 `undefined` ⇒ 第 8 步不再触发 ⇒ 后续失败走交回。
- 降级消耗一次 `repair#N`，计入 `REPAIR_MAX_COUNT=3` ⇒ 不会无限降级/重渲。
- `set_export` 已是 720p 时幂等（reducer 同值写回），不产生副作用。

## 7. 判据

### 7.1 shared（判定层）

| ID | 判据 | 文件 |
|---|---|---|
| AC-G2-a | `degradableSpec` 有值时，重试不可用的 render 步 ⇒ `decideRepair` 返回 `degrade` + `degradedArtifact.note` | `deliveryRepair.test.ts`（复用既有 AC-C7 用例，补断言 note 口径） |
| AC-G2-b | ⛔ 720p 草稿（无更低档）⇒ 即使 `degradableSpec` 传入也不降级（本层口径由调用方保证，判据锁「note 缺失不降级」） | 同上 |
| AC-G2-c | ⛔ 上界触发（count≥3）时优先交回，**不降级**（第 5 步先于第 8 步） | 同上 |

### 7.2 server（执行层）

| ID | 判据 | 文件 |
|---|---|---|
| AC-G2-d | ⭐ happy path：degrade 决策 ⇒ `set_export(720p)` + `request_render` + `repair(render)` + `detail` 带降级标注 + 事务回 `running` | 新增 `delivery-runner.spec-degrade.test.ts` |
| AC-G2-e | ⭐⭐ `buildRepairContext` ⑪：render 步 + 1080p 草稿 + **重试已耗尽（该步 `repair#>=2`）** ⇒ `degradableSpec={resolution:'720p',note}`；非 render / 非 1080p / 无草稿 / **重试未耗尽** ⇒ `undefined` | `delivery-runner.service.test.ts` 追加 |
| AC-G2-f | ⛔ 720p 草稿 ⇒ 不再降级（无更低档可降；已有重试能力仍可正常走），画布 export 不被 `set_export` 改写 | 新增测试 |
| AC-G2-g | ⛔ 降级执行中途失败（set_export / repair 失败）⇒ fail-closed，不谎报成功、不推进事务 | 新增测试 |
| AC-G2-h | ⭐ 降级标注在下一 tick 的 `stripRepairWindowMarks` 后**仍保留**（不被计数标记清理抹掉） | 新增测试 |

### 7.3 覆盖说明

- AC-G2-d/e 锁 happy path + 口径来源；AC-G2-c/f/g 是失败/边界路径（只测 happy 会漏「720p 仍降」「上界被绕」「失败谎报」）。
- AC-G2-h 专门锁「标注被后续清理抹掉」这个静默丢失形态。

## 8. 变异自检（详见实施计划 §9）

6 条，实测 **6/6 按预期转红 + 基线双绿**（`~/.workbuddy/probes/g2_spec_degrade_mutation.py`，2026-12-13）：
1. shared：第 8 步降级分支删除 ⇒ AC-C7/AC-G2-a 红。
2. server：degrade 仍转 handoff（不改执行分支）⇒ AC-G2-d / g / g2 红。
3. server：`buildRepairContext` ⑪ 仍恒 undefined ⇒ AC-G2-e 红。
4. server：`set_export` 改为 1080p（不真的降）⇒ AC-G2-d 红。
5. server：降级不写 `degraded:720p` 标注 ⇒ AC-G2-d 红。
6. **server：次数闸去掉（首次失败就降级）⇒ AC-G2-gate 红**（实施期新增，锁 §6.1 的 reachability 修正）。

⚠️ 变异脚本框架教训：多会话同时跑各自变异脚本会互相把对方的变异态写回源码（`// MUTANT` 残留）
⇒ 跑前/跑后必须扫描 `MUTANT` 标记并确认源码干净，否则「基线红」会被误判为代码回归。

## 9. 验证

- shared / server 全量 vitest + `tsc --noEmit`（vitest 不查类型）。
- 变异脚本挂信号处理器 + 回读验证 + JSON reporter + 还原后基线绿（`~/.workbuddy/probes/g2_spec_degrade_mutation.py`）。
- 规格配图 `pnpm verify-spec-figures`。
- ⚠️ 本单改 apps/server + packages/shared ⇒ 命中 deploy paths，但**合并/部署/取证需单独授权**。

## 10. 图

**图 1 · `decideRepair` 判定序列中降级的位置**

```mermaid
flowchart TD
    A[needs_repair] --> B{指纹一致?}
    B -->|否| Z[noop: plan_changed]
    B -->|是| C{有失败步?}
    C -->|否| Z
    C -->|是| D{policy=ask_only?}
    D -->|是| H[handoff]
    D -->|否| E{三重上界触发?}
    E -->|是| H
    E -->|否| F{有可执行重试动作?}
    F -->|是| R[repair: 重试]
    F -->|否| G{degradableSpec 有值?}
    G -->|是| DG[degrade: 自动降 720p]
    G -->|否| H
```

图 1 说明：降级位于重试之后、交回之前；三重上界先于降级 ⇒ 自动降级不突破重试预算。

**图 2 · 自动降级执行链**

```mermaid
sequenceDiagram
    participant T as tick
    participant S as decideRepair(shared)
    participant E as 执行器(server)
    participant TL as 时间线 service
    participant DB as 事务画布
    T->>E: tick(needs_repair, render failed)
    E->>S: decideRepair(ctx + degradableSpec)
    S-->>E: degrade(720p, note)
    E->>TL: set_export(resolution=720p)
    E->>TL: request_render (草稿就绪)
    E->>DB: repair(render) + detail 标注 degraded:720p
    DB-->>E: state=running, step=pending
    Note over T: 下一 tick 用 720p 草稿渲染
```

图 2 说明：降级在**一次 tick 内**完成「改分辨率 + 重置草稿 + 重置步」，避免与 runner 抢跑；标注落 `step.detail` 供观测。

## 11. 配图规范自检

- 图 1/2 为 Mermaid 内嵌，节点 ≤ 12，图注为 `**图 N · 说明**` 独立行，§0 已登记图号，正文 §6 交叉引用（见 图 1、图 2）。
- 收尾跑 `pnpm verify-spec-figures`。
