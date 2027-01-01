# 逐集粒度影响面与重跑（P2-a）设计规格：`chainImpact` 加 episode 参数 · 集内 hold 防假完成 · 控制器/API/前端

> 状态：已实现（2027-01-01；M1–M3 代码与测试落地，待合并与部署授权）。§14 D6 披露语义按默认实现（用户未另行裁决）
> 前置：逐集剧本流水线 P1 已合并上线（`docs/superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md`，squash `2fae7da99`）
> 决策来源：P1 规格 §12 路线图表（P2-a = 「按集粒度 impact/rerun（`chainImpact` 加 episode 参数、控制器/API/前端）」）；用户 2027-01-01 指令「按建议顺序 1，2，3 依次逐步推进」
> 实施计划：`docs/superpowers/plans/2027-01-01-per-episode-impact-rerun.md`
> 规格基线：origin/master `2ade5fac0`

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档只含结构图，全部以 Mermaid 内嵌；无视觉稿（不涉及空间/比例）。

| 图号 | 章节 | 说明 | 类型 |
|---|---|---|---|
| 图 1 | §5.4 | 逐集影响面确认 → hold → 重写 → 既有闭环的状态流 | 结构图 |

## 1. 目标

用户在逐集流水线（S3/S4 一集一节点）下改**一集**时，影响面预览与确认只作用于**该集**：

- 预览只列该集节点（`EPk 梗概` / `EPk 剧本`），用户看得清「改 EP02 只动 EP02」；
- 确认不把整段 S3/S4 标 `stale`（不触发全量 freeze reconfirm handoff / 全量 autoRerun）；
- 重跑后的既有闭环（S3 自动 done / S4 完成闸与重冻结）**全部复用 P1 机制，零新冻结逻辑**。

## 2. 范围（含明确不做）

**做**：

1. `POST /api/creation-chains/:chainId/impact/preview|confirm` 请求体增加可选 `episode?: number`；
2. shared `chainImpact(plan, fromStage, opts?)` 增加可选 episode 作用域（无 episode ⇒ 输出与现行为**逐字段相同**）；
3. 服务端集内确认：目标阶段行 `status='running'` + `detail='episode_rerun'`（**不**标 `stale`、不动 `autoRerunCount`、不动锚点）；
4. `executeDiscoveredStage` 集内 hold：`detail==='episode_rerun'` 且内容摘要未变 ⇒ noop（防「确认即假完成」）；
5. web：S3/S4 阶段的影响面入口增加按集模式（集号选择 + preview 仅列该集节点 + 下游整段披露）。

**不做**（登记到 §12 路线图）：

1. S5 分镜逐集化（P2-b 依赖分镜结构化包）：本包内 S5..S7 **不做集内切割**，也不标 stale（见 D6 披露语义）；
2. 写手隔离子 run / 专家团（P2-c）；
3. `lockedVersion=1` 存量升级策略（P2-d；本包只在重冻结路径按既有投影机制自然落到 v2，不做主动回填）；
4. 不新增任何 DB 字段 / migration（零 schema 变更）。

## 3. 与既有规格的关系

| 既有资产 | 本包关系 |
|---|---|
| P1 规格（`2027-01-01-per-episode-script-pipeline-design.md`）D2 `classifyEpisodeSet`、D6 清单摘要 v2、D7 按 intent 读批准 | 全部复用，不改语义 |
| `chainImpact` / `applyImpact`（整段影响面，spec 2026-12-27 §6.2.3/§6.2.4） | 无 episode 时行为不变；episode 走新分支 |
| AC-5（冻结后改 EP02 ⇒ `script_modified_after_freeze` ⇒ 新 `script_freeze` 门 + 定稿重写投影 ⇒ done） | S4 集内重写后的恢复闭环**直接复用**，本包不加新 reason |
| `verify-drama-length-profile-contract` / `verify-drama-s3-layer` | 不涉及 skill 文本，无改动 |

## 4. 等价物检索（第一原则：吃满上游、不重复造轮子）

| # | 需求 | 等价物（已存在） | 结论 |
|---|---|---|---|
| E-1 | 「EPk 节点」识别 | `packages/shared/src/creationChainDiscovery.ts` 已导出 `DISCOVERY_S3_SYNOPSIS_PATTERN` / `DISCOVERY_S4_SCRIPT_PATTERN` / `discoveryTitleCandidates` / `discoveryNodeTitle` | **接线**：preview 过滤直接复用，不新写正则 |
| E-2 | 集内容是否变化的判定 | 服务端已有 `computeArtifactHash`（单节点 = 单内容 hash；多节点 = 按 nodeId 排序确定性摘要），`stage.artifactHash` 即上次 done 时摘要 | **接线**：hold 比对复用同一函数，不新造 hash |
| E-3 | 集数权威值 | `Story.episodeCount`（P1 AC-10 已写回；S1 artifactHash 含它） | **接线**：episode 范围校验用它，不新造 N 来源 |
| E-4 | 非运行态重入证据 | `CHAIN_REENTRY_PRECONDITIONS` 闭集 + `ChainStateEvidenceError` / `ChainReentryEvidenceError` | **接线**：episode confirm 走同款校验 |
| E-5 | 影响面确认后 runner 立即活跃（G-3 ≤5s） | `confirmChainImpact` 已 `runner.register` | **接线**：episode confirm 同款 |
| E-6 | 集号解析 | `DISCOVERY_S3_SYNOPSIS_PATTERN` 的 `^EP(\d{2})\s` 捕获组 | **接线**；不改 `matchEpisode*` 任何既有函数 |

**禁造数自查**：本包不新增任何生成指令依赖、不新增无人写入的字段；`episode` 只来自用户显式请求，范围校验锚 `Story.episodeCount`。

## 5. 设计决策

### 5.1 D1 API 形状与校验（episode 可选参数）

`impact/preview` 与 `impact/confirm` 请求体增加 `episode?: unknown`：

- 合法形态：可安全转整数的正整数（`Number.isInteger` 且 ≥1）。
- `fromStage ∈ {S3, S4}` 且无 episode ⇒ 现整段语义，零变化。
- `fromStage ∈ {S3, S4}` 且有 episode ⇒ 集内语义（D3/D4）。
- `fromStage ∉ {S3, S4}` 且带 episode ⇒ **400** `episode_not_scopable`（S1/S2/S5/S6/S7 无逐集载体）。
- `episode > Story.episodeCount`（或 Story 缺失/episodeCount 缺失）⇒ **400** `episode_out_of_range`。
- 集内 confirm 要求目标阶段当前 `status='done'`（或已处于 `running+episode_rerun` ⇒ 幂等返回）；阶段从未 done ⇒ **400** `episode_stage_not_done`（此时该走整段 dispatch，不是回溯）。

### 5.2 D2 shared `chainImpact` episode 作用域

签名扩展：`chainImpact(plan, fromStage, opts?: { episode?: number })`。

- 无 `opts.episode` ⇒ 输出与现实现**逐字段相等**（回归面为零，测试用快照相等断言钉死）。
- 有 `opts.episode`：
  - `fromStage='S3'` ⇒ `affectedStages=['S3','S4']`（S4k 逐集消费 S3k；这是逐集层内的闭包）；
  - `fromStage='S4'` ⇒ `affectedStages=['S4']`；
  - `autoRerunStages=[]`、`manualConfirmStages=[]`（集内重跑的执行者是「agent 重写该集 + 下一 tick」，不是 stale/autoRerun 机制，D4）；
  - `requireReconfirm`：`fromStage='S4'` ⇒ `true`（重写后重冻结，复用 AC-5 闭环）；`fromStage='S3'` ⇒ `false`；
  - 返回值增加可选字段 `episodeScoped?: { episode: number; downstreamUnscopedStages: ChainStageId[] }`。

### 5.3 D3 集内 preview：只列该集节点

`previewImpact(chainId, plan, fromStage, episode?)`：episode-scoped 时 `affectedNodeIds` 只含该集节点——

- 实现走画布快照只读（复用服务内既有画布读取路径）+ E-1 的标题模式，把阶段 `artifactNodeIds` 映射到 `EPk 梗概` / `EPk 剧本`；
- 映射不到该集节点（画布与锚点漂移）⇒ 返回空 `affectedNodeIds` + `episodeScoped.episodeMissing=true`？⛔ 不引入第二个布尔——裁决：映射不到 ⇒ 直接 400 `episode_node_not_found`（防「预览空列表还让用户确认」的点了没反应形态）。

### 5.4 D4 集内 confirm：`running + episode_rerun` hold，而不是 `stale`

整段 confirm 的语义是「标 stale ⇒ autoRerun/门 handoff」。集内重跑的执行者不同（agent 按用户改稿意图重写该集节点），所以：

- confirm(episode) 事务内：目标阶段行 `status='running'`、`detail='episode_rerun'`，**保留** `artifactNodeIds` / `artifactHash`（锚点不动）、**不动** `autoRerunCount` / `staleFromStage`；
- `fromStage='S3'` ⇒ 同时把 S4 行置同款（`running + episode_rerun`）——S4k 依赖 S3k，梗概改了剧本必然要重写；
- chain → `state='running'`、`currentStage=目标阶段`；
- **hold 防假完成**（本包核心新增判据）：`executeDiscoveredStage` 处理 S3/S4 时，若阶段 `detail==='episode_rerun'` 且当前内容摘要（E-2）== `stage.artifactHash` ⇒ **noop hold**（行不变、`updatedAt` 不刷新）；内容已变 ⇒ 清 `detail` 走既有正常路径：
  - S3：classify（complete ⇒ done，partial ⇒ holdPartialStage 既有）；
  - S4：既有完成闸（未批准 ⇒ `awaiting_user + script_freeze_required`；批准+摘要不符 ⇒ `script_modified_after_freeze` repair（AC-5）；批准+摘要一致 ⇒ done）。

**为什么不是「确认即标 stale」**：S4 整段 stale ⇒ `script_freeze_reconfirm_required` handoff ⇒ 用户为没改的 N-1 集也过一遍冻结确认（假阳性整段放大）；S3 整段 stale ⇒ autoRerun 重新收集全部集 ⇒ 同样放大。hold 保证「确认后没改内容 ⇒ 不推进；改了才走既有闭环」。

```mermaid
flowchart LR
  A["用户点按集回溯<br/>confirm(S3/S4, episode=k)"] --> B["目标阶段 running<br/>detail=episode_rerun<br/>锚点/计数不动"]
  B --> C["tick dispatch"]
  C -->|"内容摘要==artifactHash<br/>（还没改）"| D["noop hold<br/>updatedAt 不变"]
  C -->|"内容摘要变化<br/>（用户/agent 已重写）"| E["清 detail 走既有路径"]
  E -->|"S3"| F["classify ⇒ done"]
  E -->|"S4 未冻结"| G["完成闸 ask<br/>script_freeze_required"]
  E -->|"S4 已冻结+摘要不符"| H["repair<br/>script_modified_after_freeze<br/>⇒ AC-5 重冻结闭环"]
  E -->|"S4 已冻结+摘要一致"| I["done"]
```

**图 1 · 逐集影响面确认 → hold → 重写 → 既有闭环的状态流**

### 5.5 D5 幂等与重入

- 目标阶段已是 `running + episode_rerun` ⇒ confirm 返回同一 impact，**零写库**（幂等）；
- `awaiting_user` / `needs_repair` 态的 episode confirm ⇒ 与整段 confirm 同款证据校验（E-4）；重入（needs_repair）⇒ 自愈计数窗口重置规则沿用整段语义（用户主动选择 ⇒ 重置）——但集内分支不动 `autoRerunCount` 字段本身，重置只对整段 stale 路径有意义；集内路径在 needs_repair 下等价于「允许重新推进」，计数器由后续真实 autoRerun tick 维护；
- `completed` / `cancelled` 终态 ⇒ 400（同整段）。

### 5.6 D6 下游整段阶段（S5..S7）的披露语义

EPk 改动使 S5（分镜，整段产物）的**输入**过期，但 S5 无法按集切割（P2-b 前）。裁决：episode-scoped confirm **不**标 S5..S7 stale，并在 `episodeScoped.downstreamUnscopedStages=['S5','S6','S7']` 显式返回，web 披露「下游整段阶段未重算；待重冻结后如需可对 S4 做整段回溯」。

理由：(a) 整段标 stale 会把「改一集」放大成全量重跑（与目标矛盾）；(b) S5 消费的是**冻结剧本**——重冻结完成前 S5 输入并未实际变化；(c) 整段回溯入口原样保留，语义无洞。

### 5.7 D7 v1 存量 Story 的集内重跑

`lockedVersion=1` 的 Story 走集内重跑：hold/重写机制相同；重写后 S4 核验走 v1 `.some`（既有 `verifyScriptFreeze` 分支）⇒ 若用户重写了 EPk 但 EP01/EP03 保持原样，v1 「任一命中」语义下核验**仍通过**（v1 不要求全集摘要）⇒ S4 done、`lockedVersion` 保持 1。这是 v1 语义的既有口径（P1 规格 §5.6 明确保留 v1 存量旧行为），不是本包新洞；统一升级属 P2-d。

### 5.8 D8 web 交互

`CreationChainStrip.vue` 影响面入口：S3/S4 行增加「按集回溯」模式（集号选择器 1..episodeCount，来自链 facts / Story）；选择后 preview 展示该集节点清单 + `downstreamUnscopedStages` 披露；确认按钮文案区分「仅第 k 集」。整段入口保持默认，无 episode 时 UI 不变。`creation-chain-api.ts` 两个方法增加可选 `episode` 参数。

## 6. 契约细节（枚举与常量闭集）

| 契约 | 值 | 说明 |
|---|---|---|
| hold detail 值 | `episode_rerun` | 新 detail 字面量；**不进** `SELF_HEALING_DETAILS`（hold 靠 executeDiscoveredStage 分支，不靠 decideChainStep 自愈白名单——running 态下 detail 不参与决策短路） |
| 400 reason 闭集 | `episode_not_scopable` / `episode_out_of_range` / `episode_stage_not_done` / `episode_node_not_found` | `BadRequestException` 消息即 reason 串，web 直接透传 |
| `episodeScoped` 字段 | `{ episode: number; downstreamUnscopedStages: ChainStageId[] }` | 仅 episode 请求返回；整段请求该字段缺省 |

## 7. 数据与状态变更

- **零 migration**：只写既有列（`status` / `detail` / `confirmed` 不动 / chain `state` / `currentStage`）。
- 阶段行状态机新增一条迁移：`done --confirm(episode)--> running(detail=episode_rerun) --内容变化--> 既有路径`。
- 不写 `Story`、不写画布、不写门。

## 8. 纯函数与单测要求

1. `chainImpact(plan, 'S3')` / `chainImpact(plan, 'S4')`（无 episode）与现实现输出**逐字段相等**（回归钉死）；
2. `chainImpact(plan, 'S3', { episode: 2 })` ⇒ `affectedStages=['S3','S4']` + `episodeScoped.downstreamUnscopedStages=['S5','S6','S7']`；`chainImpact(plan, 'S4', { episode: 2 })` ⇒ `affectedStages=['S4']`、`requireReconfirm=true`；
3. hold 判定用「函数体 + 调用点」两层取证：`executeDiscoveredStage` 的 hold 分支在 S3 与 S4 两个真实调用路径各有一条判据；
4. **变异自检**：删除 hold 分支 ⇒ 「confirm 后未改内容 ⇒ 阶段立即 done（假完成）」用例必须转红（证明判据咬得住）；
5. preview 集内过滤用真实 `DISCOVERY_S3_SYNOPSIS_PATTERN` / `DISCOVERY_S4_SCRIPT_PATTERN`（替身里不得重写生产匹配逻辑——判据假绿教训）。

## 9. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/creationChain.ts` | `ChainImpact` 增加可选 `episodeScoped`；`chainImpact` 加 `opts` 分支 |
| `packages/shared/src/creationChain.test.ts`（或 `creationChainStep.test.ts` 既有落点） | D2 用例 + 无 episode 快照相等回归 |
| `apps/server/src/agent/creation-chain.controller.ts` | body 解析 `episode` + 校验闭集（D1） |
| `apps/server/src/agent/creation-chain.service.ts` | `previewImpact` / `applyImpact` 加 episode 分支（D3/D4/D5）；`executeDiscoveredStage` hold 分支（D4） |
| `apps/server/src/agent/creation-chain.controller.test.ts` / `discovery.test.ts` / `service.test.ts` / `rerun.test.ts` | AC 用例（§10）+ 替身补画布读取 |
| `apps/web/src/services/creation-chain-api.ts` | `previewImpact` / `confirmImpact` 加可选 `episode` |
| `apps/web/src/components/workflow/CreationChainStrip.vue` + 测试 | D8 |
| `docs/README.md` | 登记 spec + plan 两行 |

## 10. 测试策略与验收标准（AC）

| AC | 判据 |
|---|---|
| AC-1 | 无 episode 的 preview/confirm 请求与现行为**逐字段相同**（含响应形状）；既有整段测试零改动全绿 |
| AC-2 | `episode` 打在 S1/S2/S5/S6/S7 ⇒ 400 `episode_not_scopable`；`episode > episodeCount` ⇒ 400 `episode_out_of_range`；阶段未 done ⇒ 400 `episode_stage_not_done`；画布映射不到该集节点 ⇒ 400 `episode_node_not_found` |
| AC-3 | confirm(S3, ep2)：S3 与 S4 两行 = `running + episode_rerun`，`artifactNodeIds`/`artifactHash`/`autoRerunCount`/`staleFromStage` 不变；chain → running/currentStage=S3；runner 已 register |
| AC-4 | confirm(S4, ep2)：仅 S4 行变化；S5..S7 零写库 |
| AC-5 | hold：confirm 后未改内容 ⇒ tick noop、`updatedAt` 不变、detail 保持；改 EP2 内容 ⇒ 下一 tick S3 done（S3 路径）/ S4 走完成闸（S4 路径）；变异（删 hold）⇒ 假完成用例转红 |
| AC-6 | S4 已冻结 + 集内重写 ⇒ `script_modified_after_freeze` repair ⇒ 新批准 + 定稿投影 ⇒ done（复用 AC-5 闭环，零新 reason） |
| AC-7 | 幂等：重复 confirm 同 episode ⇒ 零写库返回相同 impact；needs_repair 凭 `impact_reconfirmed` 可重入，非法证据拒绝 |
| AC-8 | preview(S3, ep2) 的 `affectedNodeIds` 恰为 `EP02 梗概` 节点 id（判别式：同时断言不含 EP01/EP03）；S4 同理 |
| AC-9 | web：api 层传参；Strip 按集模式渲染集号选择 + 披露文案；整段默认路径 UI 不变 |

## 11. 风险

| 风险 | 缓解 |
|---|---|
| hold 依赖 `detail` 与 `artifactHash` 组合，若未来有代码无条件清 `detail` 会静默失效 | hold 用例 + 变异自检钉死；detail 写点审计（grep `detail:` 全部写点入测试注释） |
| 画布快照读取在 preview 新增一次 IO | 只读、无事务；与 `executeDiscoveredStage` 同款读取路径 |
| 用户 confirm 后长期不重写 ⇒ 链停在 `running + episode_rerun`（S5 被阻塞） | 这是**期望语义**（下游输入未定）；web 在该阶段显示「等待第 k 集重写」文案；不设超时（改稿是用户主导） |
| v1 Story 集内重跑后保持 v1 语义（D7） | 显式登记为 P2-d 前的既有口径，不静默 |

## 12. 后续包 / 路线图（本包外登记）

| 包 | 内容 | 前置 |
|---|---|---|
| P0-skill | skill 拆 references、S2/S3 模板、删付费卡点方法论、9 视角 rubric | 独立立项（用户排序第 2） |
| P2-b | S5 分镜 per-episode（S5 可集内切割后，本包 `downstreamUnscopedStages` 收窄为 ['S6','S7']） | 分镜结构化包 |
| P2-c | 写手隔离子 run 与专家团 | 子 run 能力 |
| P2-d | `lockedVersion=1` 存量升级（生产 v1×10，O-1 已统计） | 本包后 |

## 13. 配图规范自检

- 图 1 节点 9 个（≤12）；图注 `**图 N · 说明**` 独立成行；本表登记图号；正文 §5.4 交叉引用「图 1」。`pnpm verify-spec-figures` 改完必跑。

## 14. 待用户确认（一处改变产品语义的建议裁决）

1. **D6 披露语义**：集内回溯不标 S5..S7 stale，只显式披露「下游整段未重算」——是否接受？（替代方案是整段标 stale，会把改一集放大成全量重跑；本规格默认按披露语义实现）
   > **实现期结论（2027-01-01）**：按披露语义实现（web 披露文案 `未按集重算` + `downstreamUnscopedStages` 字段）；如用户后续要求改为整段标 stale，只需改 `applyEpisodeImpact` 的写库集合并同步 AC-4 判据。

### 实现期校正注记

- 400 reason 闭集在实现中增加 `episode_invalid`（episode 形态非法——非正整数/非数值串），由控制器 `parseEpisode` 层拦；§6 原闭集 4 条为 service 层语义校验，两层合计为完整闭集。
- 幂等语义精确化（AC-7 实证）：目标行已 `episode_rerun` ⇒ 阶段行零写；链行仅在「有行变化」或「链不在 running（凭证据重入）」时写 ⇒ 全幂等重入 = **零写库**（测试断言 update 调用数不增）。
- S3/S4 集内 confirm 同时复位 `confirmed=false`：让 S4 完成闸在「批准事实丢失」时也能重新征询（D4 注记，测试 AC-3 断言）。
