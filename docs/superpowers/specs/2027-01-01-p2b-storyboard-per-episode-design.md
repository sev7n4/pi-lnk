# S5 分镜逐集化（P2-b）设计规格：S5 集号锚点零新字段 · 集内作用域收窄 · hold/confirm 全复用

> 状态：**规格已裁决推进**（用户 2027-01-01 指令「复测验证后继续推进」；集号锚点走等价物接线，零交付语义收紧——旧纯 markdown 形态继续合法）。合并/部署需单独授权。
> 范式：`docs/superpowers/SPEC-CONVENTIONS.md`（等价物检索表 + 判据打在真实路径 + 变异自检）。
> 上游：本规格是 [`2027-01-01-per-episode-impact-rerun-design.md`](./2027-01-01-per-episode-impact-rerun-design.md)（P2-a）§12 P2-b 的落地；前置「分镜结构化包」第一包已于 PR #1221 / #1225 合并上线。

## 0. 配图索引

| 图号 | 主题 | 类型 |
|---|---|---|
| 图 1 | S5 集内回溯链路（发现 → 校验 → confirm → hold → 完成） | 结构图（mermaid） |

**图 1** 见 §5.1；本规格全文仅此一张结构图，节点数 11（≤12）。

## 1. 目标

把 P2-a 建立的「集内影响面与重跑」机制覆盖到 **S5（分镜）**：

1. S5 产物获得**集号锚点**——从结构化分镜契约既有字段派生（零新字段，见 §4 检索表）；
2. S3/S4 的集内 confirm 级联自动收窄 S5（`CHAIN_PER_EPISODE_STAGES` 扩一位）；
3. S5 自身可按集回溯（EPk 分镜重写不放大到整段）；
4. `episodeScoped.downstreamUnscopedStages` 从 `['S5','S6','S7']` 自动收窄为 `['S6','S7']`（派生逻辑零改动，P2-a §5.2 D2 的预留设计兑现）。

## 2. 范围（含明确不做）

**做**：

- shared：`discoverS5` 填 `found[].episode`；`CHAIN_PER_EPISODE_STAGES` 扩 `'S5'`；
- server：`assertEpisodeScope` 的 S5 分支（锚点校验/节点映射）、hold 内容摘要按集过滤、S5 机检与集内完成闸共存；
- skill：`drama-storyboard` 补「按集产出」可选引导（增量能力，旧单节点形态不变）；
- web：`isPerEpisodeStage` 加 `'S5'`（按集回溯按钮出现于 S5 行），披露文案零改动（`downstreamUnscopedStages` 服务端派生下发）。

**不做**（明确出界）：

- S6/S7 逐集化（S6 = 确定性编译、S7 = 计划执行，产物天然整段；留待后续若有真实诉求再立项）；
- S5 冻结门（S4 `hardFreeze` 是唯一冻结闸，S5 完成闸仍是机检 `verifyStoryboardMachineCheck`，无新增确认面）；
- 旧纯 markdown 镜头表路径的改造（缺 `script` ⇒ 集号 undefined ⇒ `episode_not_scopable` fail-closed，与 P2-a 口径一致；旧形态整段回溯继续合法）。

## 3. 与既有规格的关系

| 既有规格 | 关系 |
|---|---|
| P2-a（per-episode-impact-rerun） | 本包是其 §12 P2-b 路线图项；全部机制（episode 作用域 / confirm 语义 / hold 防假完成 / 400 闭集）**直接复用**，本规格只补 S5 特有分支 |
| 逐集剧本流水线（P1，PR #1221） | `StoryboardScript.episode`（集号 1..99）已在其契约内，本包只做**派生接线** |
| 分镜可达性（PR #1225） | `upsert_media_node.storyboard` 元数据通道已上线，`data.storyboard` 落库形态是本包锚点的载体 |
| storyboardScriptContract | `StoryboardScript.episode` / `STORYBOARD_SCRIPT_VERSION` 为 SSOT，本包不改该契约 |

## 4. 等价物检索（第一原则：吃满上游、不重复造轮子）

| # | 需求 | 检索结论 | 证据 |
|---|---|---|---|
| 1 | S5 集号来源 | **命中**：`StoryboardScript.episode: number`（集号 1..99）已存在 | `packages/shared/src/storyboardScriptContract.ts:68` |
| 2 | 发现产物集号槽位 | **命中**：`DiscoveredArtifact.episode?` 已存在（S3/S4 在用） | `packages/shared/src/creationChainDiscovery.ts:53` |
| 3 | 逐集阶段闭集机制 | **命中**：`CHAIN_PER_EPISODE_STAGES`（当前 `['S3','S4']`）+ 闭包派生函数，扩一位即自动收窄下游 | `packages/shared/src/creationChain.ts:88,304-320` |
| 4 | 集内 confirm / hold 防假完成 | **命中**：P2-a 已实现（`applyEpisodeImpact` / `executeDiscoveredStage` hold 分支），S5 无需新写点 | `creation-chain.service.ts:538,590-620,1157` |
| 5 | 400 reason 闭集 | **命中**：`episode_not_scopable` / `episode_out_of_range` / `episode_stage_not_done` / `episode_node_not_found` 全部复用，S5 只补「节点匹配」的匹配源 | P2-a 规格 §6 |
| 6 | S5 完成闸 | **命中**：`verifyStoryboardMachineCheck` 无条件机检（与画布发现路径共用口径，禁双真源），集内重跑后完成核验照旧走它 | `creation-chain.service.ts:800-811` |
| 7 | 按集产出引导 | **命中（先例）**：`drama-script-writing` references 的逐集协议（P0-skill 包）；`drama-storyboard` 补同构小节 | `skills/drama-script-writing/SKILL.md`（0.8.0 写手协议） |

**判「不存在」无需项**：上表 7 项全部命中既有等价物，本包零新字段、零新端点、零新 reason、零 migration。

## 5. 设计决策

### 5.1 集内回溯链路（结构总览）

**图 1 · S5 集内回溯链路：发现填集号 → 校验闭集 → confirm 落 episode_rerun → hold 防假完成 → 机检完成闸**

```mermaid
flowchart TD
    A["用户点 S5「按集回溯」输入 EPk"] --> B["previewImpact(episode=k)"]
    B --> C["discoverS5 填 found[].episode<br/>(来源 data.storyboard.script.episode)"]
    C --> D{"assertEpisodeScope S5 分支"}
    D -- "缺 script / 集号不齐" --> E["400 episode_not_scopable<br/>(旧 markdown 形态 fail-closed)"]
    D -- "k 超出 episodeCount" --> F["400 episode_out_of_range"]
    D -- "无该集节点 / 行未 done" --> G["400 episode_node_not_found<br/>episode_stage_not_done"]
    D -- "通过" --> H["confirm: S5 行 running+episode_rerun<br/>confirmed=false · 不动锚点"]
    H --> I["tick 到 S5: hold 判据<br/>该集内容摘要==artifactHash ⇒ noop"]
    I -- "内容已变" --> J["清 detail 走既有路径<br/>机检 verifyStoryboardMachineCheck ⇒ done"]
    J --> K["S6/S7 保持整段<br/>downstreamUnscopedStages=['S6','S7']"]
```

节点数 11；S6/S7 逐集化不在本图范围（§2 出界）。

### 5.2 D1：集号锚点 = `data.storyboard.script.episode`（零新字段）

S5 发现产物节点的集号**唯一来源**是节点 `data.storyboard.script.episode`（结构化分镜真源字段）。要点：

- `discoverS5` 在 push `found` 时携带 `episode: meta.script?.episode`（`episode` 为 1..99 合法整数才填，否则 undefined）——`DiscoveredArtifact.episode?` 槽位复用，不改契约；
- 缺 `script`（旧纯 markdown 镜头表）⇒ `episode: undefined` ⇒ 整段形态。此时用户带 episode 请求 ⇒ `episode_not_scopable`（400），**不猜、不补**；
- 一个画布允许混合形态：部分节点结构化（带集号）、部分节点旧 markdown（不带）——按集回溯只作用于带集号节点子集，`classifyEpisodeSet` 对「全集集号集合」的判定沿用 S3/S4 同款闭集（partial ⇒ hold 不升级 / 不放行，见 D4）。

**为什么不是标题 pattern**：S5 发现「绝不按标题」是既有 D 级裁决（`isStoryboardMarked` 注释 ⛔），本包不推翻；`script.episode` 是结构化真源，接线即可。

### 5.3 D2：`CHAIN_PER_EPISODE_STAGES` 扩 `'S5'`

一行改动触发三处派生收窄（零硬编码下游）：

1. `chainImpact` episode 分支：S5 ⇒ 集内闭包 `[S5]`（S5 之后 S6/S7 非逐集阶段，自动出闭包）；S3 ⇒ `[S3,S4,S5]`、S4 ⇒ `[S4,S5]`——S3/S4 集内重写后该集 S5 分镜输入过期，级联纳入；
2. `requireReconfirm`：仅 S4 episode 时 `true`（冻结门语义，不变）；S3/S5 episode 均 `false`；
3. `downstreamUnscopedStages`：整段闭包 ∩ 非逐集阶段 = `['S6','S7']`（此前 `['S5','S6','S7']`）——web 披露自动收窄，前端零改动。

### 5.4 D3：S5 集内 confirm 语义（全复用 P2-a D4/D5）

目标行 `running + detail='episode_rerun' + confirmed=false`，`artifactHash` / `artifactNodeIds` / `autoRerunCount` / `staleFromStage` 全部不动；幂等重入零写库；S3 集内 confirm 同时置 S4、S5 同款（级联闭包 `[S3,S4,S5]` 的行集）。S5 无冻结门 ⇒ confirm 后直接进 hold 等待，无重批准步骤。

### 5.5 D4：hold 防假完成按集过滤（S5 分支）

`executeDiscoveredStage` 既有 hold 分支（P2-a ③'）扩 S5：目标行 `running + episode_rerun` 时，取**该集**发现产物（`found.filter(f => f.episode === k)`）按同口径算内容摘要：

- 单节点 ⇒ `computeArtifactHash(content)`；多节点 ⇒ `computeArtifactHash(JSON.stringify(sorted([nodeId, content])))`；
- 摘要 == `stage.artifactHash` ⇒ noop（零写库）；内容已变 ⇒ 清 detail 走既有路径（机检 → done）；
- `artifactHash` 的写入方：confirm 时不写（保持 P2-a 语义）⇒ S5 集内 hold 的对比基准沿用该行**既有** done 时 hash——与 S3/S4 完全同构。

### 5.6 D5：S5 校验闭集（映射源差异，reason 零新增）

`assertEpisodeScope` S5 分支与 S3/S4 唯一差异是**节点映射源**：

| reason | S3/S4 映射源 | S5 映射源 |
|---|---|---|
| `episode_node_not_found` | 标题 `EPnn 梗概/剧本 ·` pattern | `found[].episode === k`（`data.storyboard.script.episode`） |

其余（`episode_not_scopable` / `episode_out_of_range` / `episode_stage_not_done`）判定逻辑逐字段复用，`ChainEpisodeError` → 400 通道不变。

### 5.7 D6：`drama-storyboard` 按集产出引导（增量能力）

SKILL.md 补「按集分镜协议」小节：用户要求重写 EPk 分镜时，产出**单集结构化分镜节点**（`data.storyboard.script.episode = k`），旧整段节点不删除不覆盖（新节点追加，发现面按集号子集工作）。只加引导、不改既有章节、不动数字判据。门禁：`verify-drama-s3-layer` 不涉及本 skill ⇒ 无门禁改动；skill 变更记录 +1。

### 5.8 D7：变异自检（判据咬点纪律）

- M1：删 `discoverS5` 的 episode 派生行 ⇒ AC-2（S5 集内 preview）转红（`episode_not_scopable`）；
- M2：`CHAIN_PER_EPISODE_STAGES` 移除 `'S5'` ⇒ AC-3（downstreamUnscopedStages 收窄断言）转红 + AC-1（S5 集内闭包）转红；
- M3：删 hold S5 集内过滤 ⇒ AC-5（hold noop）用例转红。

## 6. 契约细节（枚举与常量闭集）

- `CHAIN_PER_EPISODE_STAGES = ['S3', 'S4', 'S5']`（唯一常量变更）；
- 400 reason 闭集不变（4 条）；`ChainImpact.episodeScoped` 结构不变；
- `ChainStoryboardMeta` 不改（`script?.episode` 已在契约内）。

## 7. 数据与状态变更

零 migration、零新 DB 字段、零新表。状态迁移全部复用 P2-a（`running + episode_rerun + confirmed=false`）。

## 8. 纯函数与单测要求

- `discoverS5` episode 派生为**纯函数行为**（读 canvas 快照，零 IO）⇒ 单测直接构造节点 fixture 断言 `found[].episode`；
- `chainImpact` S5 闭包 / 收窄为 shared 纯函数快照回归 + 新增 S5 用例；
- `assertEpisodeScope` S5 分支服务层单测（fixture 沿用 P2-a 的 `makeFakePrisma` / `makeState` 体系）。

## 9. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/creationChainDiscovery.ts` | `discoverS5` 填 `found[].episode`（派生自 `meta.script?.episode`，合法整数才填） |
| `packages/shared/src/creationChain.ts` | `CHAIN_PER_EPISODE_STAGES` 加 `'S5'`；episode 闭包注释更新 |
| `packages/shared/src/creationChain.test.ts` | S5 闭包 / 收窄 / 快照回归用例 |
| `packages/shared/src/creationChainDiscovery.test.ts` | `discoverS5` episode 派生用例（含缺 script / 非法集号 / 混合形态） |
| `apps/server/src/agent/creation-chain.service.ts` | `assertEpisodeScope` S5 分支（映射源 `found[].episode`）；hold 分支 S5 集内过滤 |
| `apps/server/src/agent/creation-chain.discovery.test.ts` | AC-1–AC-6 用例（§10）+ 变异自检 |
| `apps/web/src/components/workflow/CreationChainStrip.vue` | `isPerEpisodeStage` 加 `'S5'` |
| `apps/web/src/components/workflow/CreationChainStrip.test.ts` | S5 入口断言 |
| `skills/drama-storyboard/SKILL.md` | 「按集分镜协议」小节 + 变更记录 |
| `docs/README.md` | 本规格/计划登记两行 |

## 10. 测试策略与验收标准（AC）

| AC | 断言 |
|---|---|
| AC-1 | `chainImpact(S5, episode=k)` ⇒ 集内闭包恰 `[S5]`、`requireReconfirm=false`、`downstreamUnscopedStages=['S6','S7']`；S3 episode ⇒ 闭包 `[S3,S4,S5]` |
| AC-2 | S5 带集号节点 preview/confirm 全链路成功；无 `script` 节点带 episode 请求 ⇒ 400 `episode_not_scopable` |
| AC-3 | S5 集内 confirm 后 S5 行 `running+episode_rerun`，S6/S7 行与链行零变化（幂等重入零写库） |
| AC-4 | `episode_node_not_found`：episode=k 但画布无 `script.episode===k` 节点 ⇒ 400 |
| AC-5 | hold 三相：done → hold noop（updatedAt 不变）→ 改该集分镜内容后走机检 done+hash 更新 |
| AC-6 | S5 集内重写后 S6 编译输入取该集新表（`storyboard_table_drift` 防线仍咬住整段一致性） |

每条 AC 落 §5.8 对应变异自检。

## 11. 风险

| 风险 | 缓解 |
|---|---|
| S5 产物多节点混合形态（有集号 / 无集号并存） | `classifyEpisodeSet` 沿用 S3/S4 闭集判定；无集号节点不参与集号集合 ⇒ partial 时 fail-closed |
| 集内重跑后 S6 整段编译用了旧集表 | AC-6 显式断言 `storyboard_table_drift` 防线；S6 编译只读画布 SSOT（既有机制） |
| skill 引导与执行器（drama-storyboard 执行器注入）口径漂移 | 机检口径唯一（`verifyStoryboardMachineCheck` 双路径共用），skill 只改引导不改契约 |

## 12. 后续包 / 路线图（本包外登记）

- P2-c（写手子 run 与专家团）：独立立项，与本包无阻塞；
- rubric-localization（出海）：维持 P2 登记；
- S6/S7 逐集化：本包 §2 出界项，无排期。

## 13. 配图规范自检

图 1 节点数 11 ≤ 12；图注独立行且被 §0 表格登记；正文 §5.1 交叉引用「见 §5.1」；两图之间无需隔断正文（全文仅一图）。

## 14. 实现期校正注记（2027-01-01 实现中三处校正，均已落测试）

1. **D1 补 D8（工具面缺口）**：实现时发现 `upsert_media_node` 的 `storyboard` 白名单只有 `modelKey`/`gatewayModelId`（#1225），`script.episode` 由表单维护、agent 通道不可写 ⇒ 按集重写后的新节点**没有集号锚点**（与 #1225 修的入口死锁同族）。补 D8：白名单加可选 `episode`（1..99 整数，非法 400 fail-closed），落 `data.storyboard.episode` 顶层；`storyboardEpisodeOf` 派生顺序 = `script.episode`（表单真源）优先、缺省读顶层 episode（agent 锚点通道），两来源同口径闭集。`addNodesBatch` 对 `item.storyboard` 原样透传（无白名单）是 #1225 既有缺口，不在本包扩大，已登记待办。
2. **D4 校正（hold 口径）**：hold 内容摘要**不做按集过滤**——done 时 `artifactHash` 是该阶段全部产物节点的全集口径，按集 hash 与其不同源 ⇒ 永不相等 ⇒ 防假完成失效。全集口径天然涵盖集内语义（confirm 未改 ⇒ 相等 ⇒ noop；改任一集 ⇒ 走既有路径）。
3. **级联语义校正（D3 延伸）**：闭包含 S5 后，S3/S4 集内 confirm 在 S5 未 done 的存量链上会 400 `episode_stage_not_done`（行为回归）。修正 = **级联行集 = 闭包 ∩ {行 done 或 holding}**（fromStage 恒在）：未 done 下游不级联也不 400（自然推进）；preview 返回的 `affectedStages` 与 confirm 写行集同口径（前端披露一致）。

## 15. 待用户确认

无（本包零交付语义收紧：旧形态 fail-closed 保留、集号锚点为等价物接线、S5 无新确认面、级联校正只放宽「对未完成下游的误 400」）。合并/部署按纪律单独授权。
