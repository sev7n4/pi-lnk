# P2-c 写手隔离子 run 与连续性审校 — 设计规格（v2）

> 日期：2027-01-01 · 状态：草案 v2（待用户裁决 §8 三点后进入实施）
> v1 → v2：D1 从「server 编排派生独立会话」**推翻重选**为「runtime 内 spawn_subagent writer profile（fork 裁剪 + 写面白名单）」，依据与逐条自我否定见 `docs/discussion/2027-01-01-p2c-spec-review-agent-engineering.md`（上游 fork 原语 / C4 二期预留 / runSubagent 工具面定制点 / 行业对标四项取证）。
> 前置事实：C4 spawn_subagent 只读 Explore 型一期；P0-skill 写手协议 0.8.0 会话内权宜；P2-b（#1231）逐集契约。

## 0. 配图索引

**摘要**：写手子 run = `spawn_subagent` 的 **writer profile**——runtime 内干净空会话（既有 P2 机制：build 不传 session ⇒ repo.create，子会话零父 transcript，实测 `session-manager.ts:3757`）+ 写面白名单（todo_write / get_node / set_node_text / upsert_media_node / check_continuity）+ 独立三件套（TTL 10min / turn 40 / 全局共槽并发 2）；上下文最小集由**写作单内联**（主会话组装进 task 文本）；写手直接落画布既有契约节点并自调确定性工具 `check_continuity` 自改一次；终报告 = 结构化回执经 barrier 回注主会话。**server 零新编排服务**（v1 的 writer-run.service / dispatch_writer_episode 整体砍掉）。连续性审校双层 = `check_continuity` 确定性工具（纯函数，锚定既有账本+剧本节点，主会话与写手共用）+ `rubric-continuity.md` LLM 只报不拦。主上下文零膨胀。

| 图号 | 说明 |
|---|---|
| 图 1 | 写手子 run v2 形态：profile 化 fork 派生 → 落画布 → 确定性自检 → 回执回流（§3.1） |

正文交叉引用：§3.1（图 1）。

**图 1 · 写手子 run v2：profile 化派生 → 落画布 → 确定性自检 → 回执回流**

```mermaid
graph TD
    A[主会话<br>skill 写手协议驱动] -- spawn_subagent<br>profile=writer + 写作单内联最小集 --> B[写手子 run<br>干净空会话（独立上下文）]
    B -- 白名单写工具 --> C[(画布<br>EPk 剧本节点 + 本集流水账本节点)]
    B -- check_continuity<br>确定性自检 --> D[结构化差异报告]
    D -- 自改一次 --> C
    B -- 终报告回执<br>barrier 回注 --> A
```

## 1. 背景与问题

竞品工序对标（review 讨论 §1/M4）：「写手独立上下文（自评审改一次）」是竞品最值钱的工序之一。本项现状：

1. **C4 spawn_subagent 是只读 Explore 型一期**：白名单无写工具、20K 报告、300s TTL、并发 2——80 集在主会话写，上下文与「上一集实际结果」失真；「读范围纪律」靠模型自觉。
2. **C4 一期把「可写工具/专家团」列为非目标（§2），是二期预留**；`SUBAGENT_TOOL_WHITELIST` 全局单份是收窄不是终态。
3. **连续性审校只有 LLM rubric**：账本五小节契约已是结构化文本但无人比对；且 LLM 层无法作硬门（既有裁决）。

## 2. 等价物检索（第一原则三条）

| # | 需求 | 检索面 | 结论 |
|---|---|---|---|
| E-1 | 可写子 run 引擎 | 上游 `harness/session/fork.ts`（ForkOptions entry 选择 = 部分分叉原语）+ 本仓 `session-manager.ts:3719 runSubagent`（repo.fork + `lane.setActiveTools` 覆盖）+ C4 三件套/帧透出/D2 单据/barrier/collect_subagent_result | **全部既有，零新引擎**：profile = 白名单 map + 三件套参数绑定 |
| E-2 | 上下文最小集 | 本仓既有「干净子会话」机制（spec 2026-11-15 §6 已落：build 不传 session ⇒ repo.create 全新空会话，子会话零父 transcript；实测 `session-manager.ts:3757` 注释） | 子 run 天然独立上下文；最小集由**写作单内联**承载（主会话组装），无需 fork 裁剪（v2 评审时对「fork 继承全量」的判断**第三次修正**：C4 P2 已用空会话取代 fork） |
| E-3 | 写面白名单 | runtime 注册工具 `set_node_text` / `upsert_media_node`（∩ 已注册面）+ P1-C 写治理机器守卫 | 白名单 = `todo_write` / `get_node` / `set_node_text` / `upsert_media_node` / `check_continuity`；付费生成工具不进 |
| E-4 | 回执结构化 | 子 run 终报告 = 工具返回值（`collect_subagent_result` 既有通道，20K 上限） | 回执 = 终报告本身；**不解析账本 markdown 当数据**（v1 缺陷 ③）；账本五小节保持纯用户面 artifact |
| E-5 | 连续性比对数据面 | 账本五小节固定文本（P0-skill 0.8.0 SKILL.md L101）+ EPk 剧本正文节点 | `packages/shared/src/continuity-check.ts` 纯函数 + `check_continuity` 只读工具（tier=read，主会话与写手共用），零新表字段 |
| E-6 | 审校 rubric | `references/rubric-continuity.md` 已存在（Gate 5 展开） | LLM 层复用，零新 rubric |

**检索取缔的中间方案**（v1 已自我否定，留档防回潮）：server 编排派生独立会话（writer-run.service + chat/conversation 形态）＝重复造轮子 + 第二编排脑 + 违反「专家是产品层打包，子 agent 是执行层载体」裁决（review §9.1）；server 解析账本五小节当数据＝脆解析；`dispatch_writer_episode` server 工具＝与 spawn 平行的第二派发入口。

## 3. 设计

### 3.1 D1 写手子 run = writer profile（图 1）

- **profile 绑定**：`spawn_subagent` 加 `profile` 参数（`"explore"` 缺省 / `"writer"`）。profile = { 工具白名单, 三件套参数, fork 裁剪清单 } 三元绑定，机器面 SSOT 为 `gate/subagent.ts` 的 `WRITER_PROFILE` 常量（与既有 `SUBAGENT_TOOL_WHITELIST` 并列）。
- **上下文最小集 = 写作单内联**（实施期第三次修正）：子会话本就是干净空会话（P2 spec 2026-11-15 §6 既有），**无需 fork 裁剪**。最小集由主会话组装进 task 文本：S2 骨架要点 / 本集梗概全文 / EP(k-1) 账本五小节关键行（k=1 缺省）；写作单同时写明落点契约与终报告要求。声明面在 skill 0.9.0 写手协议（人读面 role-card，见 §3.4）。
- **写手循环**（写手协议 0.9.0，子会话内行为）：读最小集 → 写 EPk 剧本节点 + `本集流水 · EPnn · <剧名>` 账本节点 → 自调 `check_continuity` → 按差异自改一次（只改有问题句）→ 终报告 = 分场清单 + 与大纲出入 + 差异摘要（≤4K）。
- **回流**：终报告经 `subagent-barrier` 回注主会话（`composeBarrierFollowUp` 既有通道）；剧本全文不回主会话。
- **冲突防覆盖**：写面既有治理承担——冻结节点被 P1-C 拦截；重复集号由发现器判 `episode_duplicate`；主会话按 P2-a 确认门语义先行裁决。

### 3.2 D2 连续性审校双层

- **层① `check_continuity`（确定性只读工具）**：入参 `{ storyId, episode }`；server 实现读 EPk 剧本节点 + EP(k-1) 账本节点，调 shared 纯函数（解析五小节 + 文本可判定比对），输出 `{ missingCharacters, brokenPromises, unknownEntities, ledgerMalformed? }`：
  - `missingCharacters`：账本「人物状态」标注在场者，EPk 正文未出现（人名级比对）；
  - `brokenPromises`：账本「待兑现承诺」标注本集兑现者，EPk 正文无可关联文本；
  - `unknownEntities`：EPk 正文首现、不在四清单名录的新人名（提示非错误）；
  - 账本标题误形态 / 五小节缺失 ⇒ `ledgerMalformed` 显式失败（fail-closed，不静默空结果）。
  - 判定不了的（时间线/知情状态）交层②，不造数。
- **层② LLM 审校**：`rubric-continuity.md` 只报不拦，写手终报告附「模型意见」段标注来源。
- **共用性**：`check_continuity` 注册 tier=read 对主会话开放——后续任何审校角色 / S5 分镜集比对可复用，不是写手专用。

### 3.3 D3 触发方式

主会话 agent 按 skill 写手协议自主派发（C4 §3.1 spawn 即模型自主行为的原设计）；链 runner 零改动（不进 A2 红线区）。成本由协议纪律控制（每集一次派发），派发观测走 D2 单据（profile 字段透传）。

### 3.4 D4 角色档案（role card）绑定层

本仓「专家」要素（人设/方法论/目标/流程/工具链/契约）已各有落点但散装（逐项审计见评审文档 §5）。v2 引入**人读面 role card 约定**：`skills/drama-script-writing/references/role-card-writer.md` 绑定 人设 / 目标 / 工具面（引用 `WRITER_PROFILE` 常量名）/ 上下文最小集 / 交付契约 / 触发阶段；机器面 SSOT 仍在 gate 常量。后续角色（审校/分镜师/配音导演）同款登记。零新引擎、零运行时开销。

### 3.5 D5 失败与预算

- 写手 profile 三件套：TTL 10min / turn 40 / **与 explore 共享全局并发槽（全局 2）**（裁决记录：不建独立写手池——YAGNI，写手依赖 EP(k-1) 天然串行）。
- 失败（超时/写治理拦截/缺料回执）⇒ 终报告带 status，主会话重新 spawn 即重入（幂等 = 重派发同一集，冲突由 §3.1 治理面承担）。
- 成本：每集一个子 run ⇒ token 总量 ≈ N ×（最小集 + 单集产出）；主上下文由 O(N·全文) 降为 O(N·4K 回执)。

## 4. 变更面

| 位置 | 改动 |
|---|---|
| `services/pi-runtime/src/gate/subagent.ts` | `WRITER_PROFILE`（白名单 + 三件套参数）+ profile 参数分支 |
| `services/pi-runtime/src/session-manager.ts` | `runSubagent` 支持 profile（ensemble 过滤用 profile 白名单 + per-profile turnBudget/timeout 缺省） |
| `services/pi-runtime/src/tools/*`（新） | `check_continuity` 只读工具注册（tier=read） |
| `packages/shared/src/continuity-check.ts`（新） | 五小节解析 + 三类比对纯函数 |
| `apps/server/src/agent/subagent-task.service.ts` | 单据透传 profile 字段 |
| `skills/drama-script-writing/` | 0.9.0 写手协议升级（profile 派发参数 + trim 清单）+ `references/role-card-writer.md` 新增 |
| web | 零改动 |

## 5. 测试策略与 AC

| AC | 判据 |
|---|---|
| AC-1 | writer profile spawn 后子会话 declared 集 = 写手白名单（无付费工具/无 spawn/无 ask_user），静态契约钉住（幽灵工具用例同 C4 模式） |
| AC-2 | 子会话上下文隔离断言：写手子会话为干净空会话（零父 transcript entry，既有 P2 机制 + task 写作单承载最小集）；per-entry 预算 40 生效 |
| AC-3 | explore profile 缺省行为零回归（白名单/三件套/单据字段逐项不变） |
| AC-4 | `check_continuity` 三类正例 + 零差异负例 + `ledgerMalformed` 显式失败（防 vacuously 通过） |
| AC-5 | 写手自改闭环：注入差异 → 子 transcript 出现自改轮 → 终报告含差异摘要 |
| AC-6 | D2 单据 profile 字段透传；TTL 10min 超时 fail-closed |
| AC-7 | 变异自检：删 `check_continuity` 注册 ⇒ AC-5 转红；profile 白名单塞入付费工具 ⇒ AC-1 转红 |

## 6. 风险

- **fork 裁剪与共享 store 的边界**：裁剪只裁 transcript entry，画布数据面本就共享（fork 天然同语境）——写手读画布走工具（get_node），最小集只装「必须预读的大文本」，避免上下文重复装两份。
- **账本文本形态漂移**：五小节靠 skill 协议维持 ⇒ `check_continuity` 报 `ledgerMalformed` fail-closed，主会话按回执重写账本，不静默跳过。
- **profile 漂移**：白名单机器面常量与 role-card 人读面可能漂移 ⇒ AC-1 静态契约 + role-card 引用常量名（verify-claims 可校验）双锚。
- **模型配额**：写手子 run 与主会话共享配额，429 时失败回执重入（复用既有配额失败分类）。

## 7. 路线图位置

前置 = C4 既有机制（E-1 全命中，无需新引擎）。剩余 roadmap：rubric-localization（出海，独立立项）；`addNodesBatch` storyboard 白名单缺口 follow-up。

## 8. 待用户裁决（三点，v2）

1. **profile 参数进 `spawn_subagent` vs 新工具 `spawn_writer`**：草案倾向 profile 参数（一个工具一种心智，C4 单工具契约延续）。
2. **fork 裁剪清单来源**：~~裁决后实施期第三次修正~~——子会话本就是干净空会话（P2 既有），**无需裁剪**；最小集由写作单内联 + `check_continuity` 兜底（用户 2027-01-01 裁决同意）。
3. **写手三件套**：TTL 10min / turn 40 / 共槽全局并发 2（用户 2027-01-01 裁决同意；并发从草案「1」放宽为共槽——写手天然串行不建独立池）。

**裁决记录**（2027-01-01）：三点均按草案倾向裁决；裁决后实施期修正一处——上下文最小集从「fork 裁剪（trimEntries）」改为「写作单内联」（依据：`session-manager.ts:3757` 干净子会话机制已存在，fork 裁剪无必要）。
