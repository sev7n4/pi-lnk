# 短剧逐集剧本流水线（per-episode）设计规格：S3/S4 逐集 · C2 首集样片 · 冻结清单摘要 · 叙事账本

> 状态：已确认并实现（2027-01-01 用户确认 §14 三项：S4 完成闸 / 独立账本文本节点 / 集数写回 `Story.episodeCount`；M1–M5 代码、skill 0.7.0 与门禁已落地，待合并与部署授权）
> 前置：七步链 P0–P3 已合并（`docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md`、`docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`）；冻结投影裁决 2026-12-29（`docs/superpowers/specs/2026-12-29-creation-chain-auto-create-liveness-freeze-design.md`）
> 决策来源：`docs/discussion/2026-12-31-script-writing-skill-benchmark-review-discussion.md` §9（用户 2027-01-01 七点裁决）与 §10（自审）
> 实施计划：`docs/superpowers/plans/2027-01-01-per-episode-script-pipeline.md`
> 规格基线：origin/master `5dddfcb07`

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档只含结构图，全部以 Mermaid 内嵌；无视觉稿（不涉及空间/比例）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 集级流水线与检查点时序（S3_k → S4_k → 账本 → C2 → 下一集 → 冻结） | §5.1 | 定义「逐集」的先后约束与 C2 位置，验收 skill 协议 |
| 图 2 | 内嵌 Mermaid | S4 完成闸判定与冻结核验分支 | §5.5 | 实现与测试的判定表对照，防止 partial 被误判 repair |

---

## 1. 目标

1. **单集闭环**：第 K 集开工才写第 K 集梗概（S3_k），写完即写第 K 集剧本（S4_k），下一集（K+1）的承接**只读第 K 集实际结果账本**，不回读大纲猜事实；首集完成后有 C2 软检查点向用户确认风格节奏。
2. **冻结可信**：剧本冻结指纹从「单个节点 hash」升级为「全 N 集清单摘要（`lockedVersion=2`）」；冻结后**任何一集**被改/被删/被增都报 `script_modified_after_freeze`。
3. **链事实正确**：逐集写作期间 S3/S4 的阶段事实是 `running`（进行中）而不是 `needs_repair`；S4 硬门只在「N 集草稿齐」之后要求冻结确认，不在第一集之前抢答。

## 2. 范围（含明确不做）

**做（P1 本包）**：
- shared：集号集合判定纯函数、S4 完成闸判定下移、`verifyScriptFreeze` v2、锁 v2 摘要函数；
- server：`executeDiscoveredStage` 的 S3/S4 partial/invalid 处理、S4 完成闸、冻结投影写路径改为收集全 N 集、冻结批准事实按 `intent` 查、参数卡集数写回 `Story.episodeCount`；
- skill：`drama-script-writing` 0.7.0 逐集协议 + C2 + 账本节点 + 冻结口径文案，并同改门禁 `scripts/verify-drama-s3-layer.ts`；
- 门禁/测试：shared/server/skill 门禁同步更新，含变异自检。

**明确不做**：
- **按集粒度 impact/rerun**（`chainImpact` / `applyImpact` 现为阶段闭包；按集需新 API 与控制器契约）⇒ P2（§12）。
- **S5 分镜 per-episode**（仍等 S4 全剧冻结后整段发现）⇒ §12。
- **S2–S4 结构化内容契约（A-1）**、**写手子 run / 专家团（A-2）**、**P0 skill 重构（协议 + references）** ⇒ 各自独立包（§12）。
- **付费卡点方法论清理、商业模式参数**（用户 2027-01-01 已裁决不进参数卡）⇒ P0 独立小包，不在本包混改。
- **新增链阶段 / 新增 `ChainConfirmation` 枚举值**：`validateChainPlan` 的 S1..S7 与 gates 不动（C2 无枚举载体，见 D10）。

## 3. 与既有规格的关系

| 既有文档 | 关系 | 说明 |
|---|---|---|
| `2026-12-27-seven-step-creation-chain-architecture-design.md` §5.2 | **显式修订** | S3/S4「一次 N 集齐」的完成定义 → 「逐集累计、集号集合判定」；阶段 id / 锚点 kind 不变 |
| `2026-12-28-seven-step-chain-p3-design.md` D10（集数 SSOT = `Story.episodeCount`） | **沿用并补写入源** | 列不变；补「S1 参数卡集数结构化答案写回该列」，否则 `episodeCount<=1` 时核验是死代码（自审 F-11） |
| 同上 D5/D5b/D11/D14（发现器） | **沿用** | S3/S4 标题正则、旧形态 fail-closed、双字段容错全部不动；只新增集号集合判定 |
| 2026-12-29 auto-create-liveness-freeze 裁决（冻结投影 = 唯一 producer、读事实核验） | **沿用并修订 hash 口径** | producer/读事实结构不动；`contentHash` 语义升 v2；批准事实读取按 intent 修（F-4） |
| `skills/drama-script-writing/SKILL.md` 0.6.0 与 `scripts/verify-drama-s3-layer.ts` | **显式修订** | 删「S4 剧本消费 S3 节点 id 全集」「先回读全部 EPnn 梗概」「全部梗概落盘后自动接力 S4」，版本升 0.7.0，门禁同改 |
| 本讨论稿 §9.7 | **本规格是其正式化** | §4 列出 §9 中 12 处被修正的地方 |

## 4. 自审结论：§9 规格包的冲突 / 缺口 / 错误（12 项，逐条带证据）

| # | 类型 | §9 原稿表述 | 问题（回代码核实） | 本规格修正 |
|---|---|---|---|---|
| F-1 | **冲突** | 「硬冻结闸留 N 集齐后一次 approve」 | `decideChainStep` 对 `hard_freeze` 在**进入 S4 前**（stage pending 且未批准）直接 handoff `script_freeze_required`（`packages/shared/src/creationChainStep.ts:128-130`），服务发现路径又在 discovery 之前查同一闸（`creation-chain.service.ts:901-907`）。逐集后 S3 在全部 N 集梗概写齐时才 done，此刻 EP_N 未写、用户未看到定稿 ⇒ 闸跑在事实前面 | S4 硬门改**完成闸**：ts 判定下移到 discovery 之后；shared ③ 删 `hard_freeze` 前置 handoff（§5.4/§5.5，D4） |
| F-2 | **错误** | 「`found.length !== episodeCount → markRepair` 改为中间态」 | ①已有语义错：只比**数量**不比集号集合 ⇒ N=2 时 `EP01+EP03` 仍通过（漏集/重号可骗过）；②中间态落 `needs_repair`，而 `episode_count_mismatch` 不在 `SELF_HEALING_DETAILS`（`creationChainStep.ts:64-70`）⇒ 永久卡死 | 新增 shared 纯函数 `classifyEpisodeSet`（D2）：`empty / partial / complete / invalid`；`invalid` 才 repair，`partial` 是 `running` |
| F-3 | **缺口** | 「中间态 = 进行中（running/partial，非 repair）」一句话 | 阶段状态机 `ChainStageStatus` 只有 `pending/running/done/stale/failed`，没有 partial 的判定与写库纪律：每 5s tick 重复写库、停滞判活是否适用、`decideChainStep` 对 `running` 的行为都未定义 | 定义 partial 落 `stage.status='running'` + `chain.state='running'`，仅状态变化时写库；沿用 `readLiveness` 停滞 ⇒ `awaiting_user` + `stage_artifact_stalled`（D3） |
| F-4 | **错误** | 「C2 是 soft 检查点（ask_user）」 | `readFacts` 取「**最近一条已答闸**」判定冻结批准（`creation-chain.service.ts:396-400`）。逐集后闸答次数变多：C2 被答、或冻结后 S7 执行确认被答，都会把 `pendingScriptFreezeApproved` 翻回 false；若 S4 因此变 stale，`confirmHardStage` 直接抛 `script_freeze_approval_required`（`creation-chain.service.ts:502-506`） | `readFacts` 改为按 `intent==='script_freeze'` 查最近一条已答闸（D7） |
| F-5 | **缺口** | 「批准后定稿写入即冻结」未定义与草稿共存 | 冻结 producer 只在「批准后首笔文本写入」触发（`agent-canvas-tools.service.ts:5331-5333` → `projectOnTextWrite`）。逐集后 N 集草稿已存在：批准后若不再写文本 ⇒ `contentHash` 为空 ⇒ `script_not_frozen`；若首笔写了 EP01 后 EP02 又被改写 ⇒ 摘要变 ⇒ 假「冻结后被改」。此外批准到定稿写入之间的 tick 会把 `script_not_frozen` 落成 `needs_repair` 抖动 | 定稿写入协议：批准后逐集**原样**重写，首笔即快照（D6）；`contentHash` 未落窗口判 `running`（detail `script_finalize_pending`）不判 repair（D4） |
| F-6 | **冲突** | 「账本挂在正文节点 `data` 上（类比 `data.storyboard`）」 | 对话工具面只有 `set_node_text / upsert_media_node / update_node`（`services/pi-runtime/src/tools/canvas-write.ts`），**没有写任意 node.data 字段的通道**；`data.storyboard` 仅由链 directive 路径落库（`creation-chain.service.ts:629-634`），生产发现路径的 agent 写不出来。另：任何 `EP\d{2} ` 开头的节点标题会被判旧形态 fail-closed（`creationChainDiscovery.ts:43,133-136`；`creation-chain.service.ts:925-928`） | 账本改为**独立文本节点** `本集流水 · EPnn · <剧名>`（不以 `EPnn ` 开头）；不参与 S3/S4 发现与冻结摘要（D8） |
| F-7 | **冲突** | 「skill 删旧文案」未提门禁 | `scripts/verify-drama-s3-layer.ts:58` 锁 `version "0.6.0"`，`:79-83` 锁「S4 剧本消费 S3 节点 id 全集」「先回读全部 EPnn 梗概 节点 id 全集」「逐集建 EPnn 梗概 text 节点」「3b. 分集梗概」；改 skill 文案必红 | skill 0.7.0 与门禁脚本同 PR 改，含变异自检（D11、§9 文件清单） |
| F-8 | **缺口** | 「C2 用 ask_user」未说明为何不进链 | `ChainConfirmation` 是闭集且 `validateChainPlan` 写死阶段→确认映射（`creationChain.ts:15,204-250`）；新增枚举会改 plan 摘要 ⇒ 既有链全量 `needs_repair` | 明确 C2 = **skill 级软检查点**（ask_user），链不建模、不改阶段、不写冻结（D10） |
| F-9 | **重复** | 三处各说「N 集齐」 | 链发现校验、S4 完成闸、冻结读写三处若各自比集数，会出现三份口径（第一原则：一个判据一处实现） | 唯一纯函数 `classifyEpisodeSet` 供三处共用；冻结写路径复用 `discoverStageArtifacts(canvas,'S4')` 识别节点（D2/D5） |
| F-10 | **超额** | §9.2「impact/rerun 按集粒度，不再整段重来」 | `chainImpact(plan, fromStage)` 是阶段依赖闭包、`applyImpact` 把受影响阶段全部标 stale（`creationChain.ts:255-283`；`creation-chain.service.ts:450-498`），无「集」参数，控制器也只收 `fromStage`（`creation-chain.controller.ts:162,190`）⇒ 是新能力不是接线 | 移出本包，降 P2（§12）；本包 impact 维持阶段粒度 |
| F-11 | **错误（既有）** | 「集数 SSOT = `Story.episodeCount`」被当作可靠 | `episodeCount` 只由 `StoriesPage.vue:81-88` 创建 story 时填，Prisma 缺省 1（`schema.prisma:332`）；S1 参数卡集数只是选项话术（`SKILL.md:108` 非结构化数字）。⇒ 多集链多为 1 ⇒ `episodeCount<=1` 不核验是**死代码**；逐集 `partial` 则离不开可靠的 N | P1 前置：参数卡「集数」改结构化数字题，`autoCreateFromParameterAnswer` 同入口写回 `Story.episodeCount`（既有列，零迁移）；N 未知（≤1）时回退旧整段语义（D9） |
| F-12 | **错误/文档** | §9.6 行号；行号引用 | §9.6 曾把 `:109` 写成全角冒号（已修）；另 §9 的行号以 `2ecac08b0` 为基准，本规格全部改按 origin/master `5dddfcb07` 复核 | 本规格证据行号已按基线复核；后续引用行号一律注明基线 |

## 5. 设计决策

### 5.1 D1 集级流水线与 C2（skill 协议，见 图 1）

**约束**：`S3_k < S4_k`；`S4_k < S3_(k+1)`；EP(k+1) 梗概的「承接」只读 EPk 的流水账本（D8），不读 EPk 正文全文、不读 EPk 大纲原文。

```mermaid
flowchart TD
  A["S2 全剧大纲落盘"] --> B["EPk 单集梗概 / EPk 剧本草稿"]
  B --> C["写本集流水账本"]
  C --> D{"k 等于 1？"}
  D -->|是| E["C2 软检查点提问"]
  D -->|否| F{"还有下一集？"}
  E --> F
  F -->|有| B
  F -->|无| G["QA 五闸自检"]
  G --> H["冻结征确认 propose_plan"]
  H --> I["定稿写入 逐集原样重写"]
  I --> J["S4 完成闸 冻结清单摘要校验"]
  J --> K["S5 分镜"]
```

**图 1 · 集级流水线与检查点时序**

这张图给出逐集写作的**先后约束与检查点位置**：k 从 1 走到 N，每集先梗概后剧本再账本；C2 只在 k=1 之后出现一次；全部 N 集草稿写完后才进入 QA、冻结征确认与定稿写入；S4 完成闸在定稿之后由链发现（§5.5），不早于 EP_N。

**C2 形态**：`ask_user` 一道短问（例如「第 1 集按这个风格与节奏继续写后面的集，还是要先调？」+ 两个短选项），不写冻结、不改阶段、不阻断；用户答即回复，回复后连写 EP02..N。链侧无感知（见 F-8）。

### 5.2 D2 集号集合判定（shared 唯一口径）

新增纯函数（放 `packages/shared/src/creationChainDiscovery.ts`，与发现器同文件，避免跨模块循环）：

```ts
export interface EpisodeSetInput { episode?: number }
export type EpisodeSetVerdict =
  | { kind: 'empty' }
  | { kind: 'partial'; present: number[]; missing: number[] }
  | { kind: 'complete'; present: number[] }
  | { kind: 'invalid'; reason: 'episode_duplicate' | 'episode_sequence_gap' | 'episode_exceeds_expected'; }
export function classifyEpisodeSet(items: readonly EpisodeSetInput[], expected: number): EpisodeSetVerdict
```

判定序：
1. 无 `episode` 项 ⇒ `empty`；
2. 同集号出现两次及以上 ⇒ `invalid:episode_duplicate`；
3. `expected > 1` 且存在 `episode > expected` ⇒ `invalid:episode_exceeds_expected`；
4. 排序后存在缺口（含不从 1 起） ⇒ `invalid:episode_sequence_gap`；
5. `expected > 1`：连续前缀 `1..k`，`k === expected` ⇒ `complete`，否则 `partial`（`missing = k+1..expected`）；
6. `expected <= 1`（N 未知，见 D9 回退）：非空且为连续前缀 ⇒ `complete`（保旧行为不假红）。

> **实施期校正（2027-01-01，按 AC-2）**：原稿把「缺口」排在「超 N」之前，会导致 `EP05` 当 N=2 时报 `episode_sequence_gap` 而非 AC-2 要求的 `episode_exceeds_expected`。实现改为**超 N 先于缺口**（重号仍最优先），与 AC-2 三条判据逐条对齐。

### 5.3 D3 服务端 partial / invalid 处理（取代 F-2 的单条判据）

`executeDiscoveredStage` 的 ④ 集数核验替换为 `classifyEpisodeSet(discovery.found.map(f => ({ episode: f.episode })), episodeCount)`：

| verdict | 链动作 | 写库 |
|---|---|---|
| `invalid` | `markRepair` + reason = `episode_sequence_gap` / `episode_duplicate` / `episode_exceeds_expected`（**不进** `SELF_HEALING_DETAILS`，判死） | 变化时写 |
| `partial` | 阶段行 `status='running'`，链 `state='running'`；**先过 `readLiveness`**：停滞 ⇒ 沿用 `awaiting_user` + `stage_artifact_stalled`（自愈闭集已有）；有活动 ⇒ 保持 running | **仅当行状态变化时写**（避免 5s tick 刷 updatedAt 与写放大） |
| `complete` | 走既有 done 汇总（锚点/hash 同现有逻辑；hash 复用现有「按 nodeId 排序确定性摘要」） | 既有 |
| `empty` | 走既有「产物未到位」路径（活性等待 / 停滞交回，现有代码） | 既有 |

`decideChainStep` 不需新增分支：`running` 既非 `stale/failed/done`，会落到 ③ 再 `dispatch` 进入 `executeDiscoveredStage`，判定由 D3 表收敛（幂等）。

### 5.4 D4 S4 硬门 = 完成闸（shared 语义修订）

- `packages/shared/src/creationChainStep.ts` ③：**删除** `confirmation === 'hard_freeze'` 的 `handoff script_freeze_required` 分支（`hard_execute` 的 S7 前置闸保留不动）。
- `stale` 分支（①）保留：S4 stale 不可自动重跑 ⇒ `script_freeze_reconfirm_required`，经 `POST /confirm`（`confirmHardStage`）清 stale。
- 服务侧 `executeDirective` 的 S4 冻结守卫（directive 注入路径）保留原语义，不入本包改造；**发现路径**由 §5.5 的完成闸取代。
- ⚠️ **判据变更须同步改测试**：`creationChainStep.test.ts` 中「S4 pending 且未批准 ⇒ handoff script_freeze_required」的用例按新语义翻转为「dispatch」；新增用例钉住「S7 hard_execute 前置闸不受影响」。理由记录：旧判据把「冻结」建模成进入闸，在逐集形态下是假绿前提。

### 5.5 D5 S4 完成闸判定表（见 图 2）

```mermaid
flowchart TD
  A["S4 画布发现"] --> B{"集号判定"}
  B -->|invalid| C["repair 集号非法"]
  B -->|empty 或 partial| D["running 等待，停滞后交回"]
  B -->|complete| E{"冻结批准？"}
  E -->|否| F["handoff 需确认冻结"]
  E -->|是| G{"contentHash 已落？"}
  G -->|否| H["running 等定稿写入"]
  G -->|是| I{"v2 摘要与发现集相等？"}
  I -->|否| J["repair 冻结后被改"]
  I -->|是| K["done"]
```

**图 2 · S4 完成闸判定与冻结核验分支**

这张图是 S4 从「发现到结束」的完整判定表：只有集号 `complete` 才问冻结批准；批准后 `contentHash` 未落是**等待**不是修复；摘要不符才是真失败。实现与单测按此图逐分支写。

要点：
- `complete` + 未批准 ⇒ `awaiting_user` + `script_freeze_required`（此时 `readFacts.pendingScriptFreezeApproved` 走 D7 的按 intent 查法）；
- `complete` + 已批准 + `contentHash==null` ⇒ `running` + `detail='script_finalize_pending'`（不写 `needs_repair`，避免 F-5 抖动）；
- `complete` + 已批准 + 摘要不符 ⇒ `needs_repair` + `script_modified_after_freeze`（自愈闭集已有）；
- `empty` ⇒ 既有等待/停滞路径。

### 5.6 D6 冻结清单摘要 v2（A-3 修复）与定稿写入协议

**指纹**（`apps/server/src/agent/script-freeze-projection.service.ts`，仍为唯一 hash 模块）：
```ts
export function computeScriptFreezeManifestHash(episodes: readonly { episode: number; content: string }[]): string
```
= `computeScriptFreezeHash(JSON.stringify([...episodes].sort((a,b)=>a.episode-b.episode).map(e => [e.episode, e.content.trim()])))`（沿用 12 hex 截断）。

**写路径 `projectOnTextWrite`**（批准与事务条件不变）：
- 用 `discoverStageArtifacts(canvas, 'S4')` 取 S4 节点集（**复用唯一识别规则**，不再看 `changedNodeIds` 里「首个非空 text」）；
- `classifyEpisodeSet(..., story.episodeCount)` 非 `complete` ⇒ `return false`（不冻）；
- 写 `Story.contentHash = manifestHash` 且 `lockedVersion = 2`；`lockedVersion !== null` 时仍 `return false`（已冻不重锁）。

**核验 `verifyScriptFreeze(story, discoveredArtifacts, expectedCount)`**：
- `lockedVersion == null || contentHash == null` ⇒ `script_not_frozen`；
- `lockedVersion >= 2`：`classifyEpisodeSet(discovered, expectedCount)` 必须 `complete` 且 `manifestHash === contentHash`，否则 `script_modified_after_freeze`；
- `lockedVersion === 1`：保留旧 `.some` 语义（旧 Story 不误杀）。
- 调用点：`creation-chain.service.ts` 两处（directive 路径 `~756`、发现路径 `~985`）改为传 `discovery.found` 与 `episodeCount`。

**定稿写入协议（skill 文案 + 验收）**：`propose_plan(intent:"script_freeze")` 应答 `execute` 且无 note 后，agent **逐集 `set_node_text` 原样重写** EP01..N（正文与批准前草稿逐字一致）；首笔写入触发投影，对**当时画布上的全部 S4 集节点**取摘要。若带 note 或选非 execute ⇒ 先改草稿再重新 propose（既有规则不变）。冻结后任何一集文本变化 ⇒ D5 摘要不符 ⇒ `script_modified_after_freeze`（覆盖旧「改 EP02 不报」的洞）。

### 5.7 D7 冻结批准事实按 intent 查（修 F-4）

`CreationChainService.readFacts`：不再 `findFirst({ where: { threadId, status:'answered' }, orderBy createdAt desc })` 后直接判 `isScriptFreezeApproved`；改为取该 session/thread 下**已答闸**中 `questionsJson` 含 `intent === 'script_freeze'` 的**最近一条**（查询后在服务内按解析结果筛，或 where 加 `questionsJson contains '"script_freeze"'` 初筛 + 解析复核），再套 `isScriptFreezeApproved`。`isScriptFreezeApproved` 的判定逻辑不变（`plan_confirm` 含 `execute` 且无 `__note`）。`confirmHardStage` 走同一读法。

### 5.8 D8 叙事账本载体（否决 §9.4 的 `node.data` 落点）

- **节点**：独立 `text` 节点，标题 `本集流水 · EPnn · <剧名>`（**硬禁令**：标题不得以 `EP\d{2}\s` 开头，否则被 S3/S4 发现器判旧形态 `stage_artifact_legacy_ep_title` 打坏链；用「本集流水」作前缀即可安全避开三条正则）。
- **写入**：既有 `upsert_media_node(target_type="text")` / `set_node_text`（agent 有通道）；**不写 node.data**。
- **读取**：既有 `get_node`（`canvas-read.ts` 工具面）；EP(k+1) 只读 EPk 账本。
- **正文固定小节**（skill 协议，非机检契约）：`分场清单 / 与大纲出入 / 人物状态 / 已发生事件 / 待兑现承诺`。
- **边界**：不参与 S3/S4 发现、不参与 `artifactHash`、不参与冻结摘要；不入 `S3`/`S4` 的 `artifactNodeIds`。

### 5.9 D9 集数 N 的写入源（修 F-11）

- skill 步骤 1 的「集数」改**结构化数字**题（`ask_user`，题 id 约定 `episode_count`，选项为数字集数，可自由输入整数）；
- `CreationChainService.autoCreateFromParameterAnswer`（已负责从参数卡回答建链）同入口解析该题数字答案并 `story.update({ episodeCount: n })`（**既有列，零迁移**；仅当答案可解析为 2..99 整数时写）；
- 既有链/未解析到 N（`episodeCount <= 1`）：`classifyEpisodeSet` 走「连续前缀非空即 complete」回退，即**不启用 partial 判定**，行为与旧整段语义兼容；
- 生产核验项（Open Item O-1）：上线前在生产 sqlite 只读统计既有链 `Story.episodeCount` 分布，确认「缺省 1」的实际占比后再决定是否要回填历史故事。

### 5.10 D10 C2 = skill 级软检查点

不入 `ChainPlan`（`validateChainPlan` 的 gates/stage confirmation 不动），不改链状态机；只作为 skill 第 4 步之后的 `ask_user` 动作。风险与缓解：软检查点靠 skill 行为纪律 ⇒ 由静态契约测试（skill 门禁扩展断言「C2 提问」「逐集三步」文案存在）钉住，不承诺链级强制。

### 5.11 D11 skill 0.7.0 与门禁同改

`skills/drama-script-writing/SKILL.md`：
- 版本 0.7.0；「独立 S3 层」段改写：逐集 `EPnn 梗概`（S3_k）→ 同集 `EPnn 剧本`（S4_k 草稿）→ `本集流水 · EPnn · <剧名>`；**删**「S4 剧本消费 S3 节点 id 全集 / 先回读全部 EPnn 梗概 节点 id 全集 / 全部梗概节点非空正文落盘后自动接力 S4」；
- 步骤 4：改为逐集循环，写明 EP(k+1) 承接只读 EPk 流水账本；k=1 完成后 C2 提问；
- 步骤 7（冻结）：锚说明改为「全 N 集清单摘要（v2）」；写明批准后逐集原样重写定稿；
- 节点组织：`EPnn 梗概 → EPnn 剧本` 逐集连边，账本不连线（或单向虚线，非必需）。
- 门禁 `scripts/verify-drama-s3-layer.ts`：版本断言改 `0.7.0`；把被删的三条交接句断言替换为逐集协议断言（`本集流水`、`EPk 承接只读上一集流水`、`原样重写`等），**并同步其变异自检文本**。⚠️ 该门禁有 `DRAMA_S3_LAYER_MUTATION_SELFTEST` 自检路径，改断言后必须重跑并确认变异仍能转红。

## 6. 契约细节（枚举与常量闭集）

- 新增 repair/详情 reason（服务端字符串闭集，写进测试常量）：
  `episode_sequence_gap`、`episode_duplicate`、`episode_exceeds_expected`（真失败，非自愈）；`script_finalize_pending`（running 详情，非 repair）。
- 保留不动：`episode_count_mismatch` 现有文案只在旧语义（N 未知）路径保留？**否**：统一由 D2 取代；若既有测试/前端依赖 `episode_count_mismatch`，则把「集号集合非法（旧 count 不等于 N）」映射为新 reason 并在前端标签表补译名（`CreationChainStrip.vue:154-165` 一带的 reason → 中文映射，需同步加三个新键）。
- 冻结：`Story.lockedVersion` 语义 `1 = 单节点旧口径，2 = 清单摘要`；`contentHash` 12 hex 不变。

## 7. 数据与状态变更

- **零 DB 迁移**：不加列、不加表。`lockedVersion` 充当口径版本位；`Story.episodeCount` 既有列补写入源。
- **旧数据兼容**：`lockedVersion=1` 的 Story 核验仍走旧 `.some`；`episodeCount<=1` 的旧链不启用 partial。
- **不变量**：`Story.contentHash` 仍只由 `projectOnTextWrite` 写（唯一 producer）；`verifyScriptFreeze` 仍只读。

## 8. 纯函数与单测要求

| 函数 | 位置 | 必备用例（含变异自检） |
|---|---|---|
| `classifyEpisodeSet` | `packages/shared/src/creationChainDiscovery.ts` | 空/部分/齐/重号/断号/超 N/expected≤1 回退；变异：去掉去重判重 ⇒ 指定用例必红 |
| `computeScriptFreezeManifestHash` | `script-freeze-projection.service.ts` | 同集合不同顺序同 hash；改任一集一字 hash 变化；加一集 hash 变化 |
| `verifyScriptFreeze` v2 | 同上 | v2：缺集/多集/改 EP02/删 EP03 全红；只改 EP02 且 EP01 不动必红（旧洞）；v1 旧行为不变 |
| `decideChainStep` | `creationChainStep.ts` | S4 pending 未批准 ⇒ `dispatch`（新）；S7 未确认仍 `handoff execution_confirm_required`；S4 stale 仍 `script_freeze_reconfirm_required` |

## 9. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/creationChainDiscovery.ts` | 新增 `classifyEpisodeSet` |
| `packages/shared/src/creationChainStep.ts` | ③ 删 `hard_freeze` 前置 handoff；注释更新 |
| `apps/server/src/agent/script-freeze-projection.service.ts` | manifest hash、写路径收集全 S4 集、`verifyScriptFreeze` v1/v2 |
| `apps/server/src/agent/creation-chain.service.ts` | D3 partial/invalid、D5 完成闸、D6 调用点传发现集、D7 批准事实按 intent、D9 参数卡集数写回 |
| `apps/server/src/agent/creation-chain.service.test.ts` / `creationChainStep.test.ts` / `creationChainDiscovery.test.ts` / `script-freeze-projection.service` 相关测试 | 按新判据翻新旧用例 + 新增用例 |
| `apps/web/src/components/workflow/CreationChainStrip.vue`（+ 测试） | 新 reason 的中文标签（如新增三条） |
| `skills/drama-script-writing/SKILL.md` | 0.7.0 逐集协议、C2、账本、冻结口径 |
| `scripts/verify-drama-s3-layer.ts` | 版本与交接句断言同改（含变异自检文本） |

## 10. 测试策略与验收标准（AC）

| AC | 判据（怎么测） | 对应问题 |
|---|---|---|
| AC-1 | 画布写入 `EP01 梗概` 后（N≥2）`: S3 阶段 status=running、chain.state=running，**非** needs_repair；再写 `EP01 剧本` 仍 running | F-2/F-3 |
| AC-2 | 写 `EP01 梗概` + `EP03 梗概`（缺 EP02）⇒ `needs_repair` + `episode_sequence_gap`；重复 EP01 节点 ⇒ `episode_duplicate`；`EP05` 当 N=2 ⇒ `episode_exceeds_expected` | F-2 |
| AC-3 | S4 草稿写到 `1..N-1` 时链不弹 `script_freeze_required` 也不 done；写到 N 且未批准 ⇒ `awaiting_user` + `script_freeze_required` | F-1 |
| AC-4 | 批准后 `contentHash==null` 窗口判 `running`（`script_finalize_pending`）而非 needs_repair；首次定稿写入后 `lockedVersion=2` 且 S4 done | F-5 |
| AC-5 | v2 冻结后：改 EP02 一字、删 EP03、加 EP04 均 ⇒ `script_modified_after_freeze`；v1 旧 Story 仍按 `.some` 通过 | A-3/F-6 |
| AC-6 | 回答 C2（ask_user）后，`readFacts.pendingScriptFreezeApproved` 对之前已批准的 script_freeze 闸仍为 true；`confirmHardStage('S4')` 不抛错 | F-4 |
| AC-7 | skill 门禁通过且变异自检转红（把「逐集」关键句改坏 ⇒ exit 1） | F-7 |
| AC-8 | 链在逐集期间不写库（二次 tick 幂等：行未变时 `updatedAt` 不变） | F-3 |
| AC-9 | 账本节点 `本集流水 · EP01 · x` 不被 S3/S4 发现器命中，不进 `artifactNodeIds`/摘要；标题误写成 `EP01 流水 · x` 时发现器报旧形态（作为负例断言） | F-6 |
| AC-10 | 参数卡集数回答 `8` ⇒ `Story.episodeCount=8`；未答/非数字 ⇒ 保持原值且不报错 | F-11 |

**测试策略**：shared 纯函数用例在 `packages/shared`；服务端用既有 `creation-chain.*.test.ts` 的 mock prisma 风格；门禁跑 `pnpm verify-drama-s3-layer` 与 `verify-drama-length-profile-contract`（后者不能被字数改动误伤）；提交前 `tsc --noEmit`（shared/server）与变更相关 vitest。**变异自检**清单见 §8 表。

## 11. 风险

- **共享决策函数改动面**：`decideChainStep` 的 hard_freeze 前置闸被删，`creationChainStep.test.ts` 与依赖该 handoff 的调用方（web 文案/测试）需同步；以 AC-3 钉住替代语义。
- **N 不可信时的回退**：`episodeCount<=1` 的链走旧语义，逐集只对 N 已知链生效；上线前先取 O-1 生产统计。
- **冻结写入时序竞态**：批准后首次写入前若有其他 text 写入（如账本节点）会触发投影——D6 用「收集全部 S4 集」而非 `changedNodeIds`，故触发节点是谁不影响摘要正确性；但要求批准时草稿已齐（由 D5 完成闸保证）。
- **agent 行为依赖**：C2、账本、定稿原样重写都是 skill 协议（无链级强制）；以新 reason + 门禁断言 + 生产探针（逐集事件观察）兜底，不承诺强一致。

## 12. 后续包 / 路线图（本包外登记）

| 包 | 内容 | 前置 |
|---|---|---|
| P0-skill | skill 拆分协议 + references、S2/S3 模板、删付费卡点方法论、9 视角 rubric | 独立立项 |
| P2-a | 按集粒度 impact/rerun（`chainImpact` 加 episode 参数、控制器/API/前端） | 本包合并后 |
| P2-b | S5 分镜 per-episode（首批冻结即可先出 EP01 分镜） | 本包 + 分镜结构化包 |
| P2-c | 写手隔离子 run 与专家团（写手 EPk / 连续性审校 2 角色） | 子 run 能力 |
| P2-d | `LockedVersion=1` 历史 Story 回填/升级策略 | 生产分布统计（O-1） |

## 13. 配图规范自检

`pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md` 结果：见提交说明（本包提交前执行，图 1/图 2 各 ≤12 节点、图注独立成行、§0 索引登记、正文各引用一次）。

## 14. 待用户确认（三处改变产品语义的建议裁决）

1. **S4 硬门从「进入闸」改「完成闸」**（D4/D5）：链不再在进入 S4 前要冻结确认，改为 N 集草稿齐后要确认；这是修 F-1 的必要改动，但翻转了既有阶段语义与测试。
2. **账本载体 = 独立文本节点** `本集流水 · EPnn · <剧名>`（D8）：用户侧可见每集多一个节点（节点数从 N 变 2N）；替代方案（写进正文末尾）会污染字数和冻结摘要。
3. **参数卡集数写回 `Story.episodeCount`**（D9）：让 N 成为机器可读事实；否则逐集判定对「缺省 1」的链无效。
