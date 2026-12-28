# 七步全链路创作工作流架构设计规格

状态：**已定稿（2026-12-28，四项用户裁决落定；待编写实施计划）**
前置：
- `2026-12-11-delivery-execution-transaction-design.md`（已上线，服务端计划驱动执行）
- `2026-12-11-delivery-execution-runner-design.md`（已上线，纯逻辑决策层）
- `2026-12-10-one-confirm-video-chain.md`（已上线，一次确认交付链）
- `2026-12-26-storyboard-beat-group-form1-design.md`（已上线，Beat 时间轴 + 节点分组）
- `2026-12-12-commercial-video-planning-gap-design.md`（已上线，**维持**题材硬分流，本规格不改其路由）
- `2026-12-08-bible-knife-anchor-and-refslot-design.md`（已上线，渐进披露入口词）

分支约定：实现走 feature 分支 + PR + squash merge；合并 / 部署 / 生产取证需单独授权。

> 一句话定位：**把用户期望的「七步创作链路」建成「剧情类（短剧/漫剧，含长片篇幅分支）」专属的服务端阶段骨架，既有 `drama-*` skills 下沉为各阶段执行器，由服务端链式事务执行器以计划驱动推进并核验阶段产物锚点；广告/带货/UGC/企业宣传维持既有硬分流独立路径，不进入本链。S7 在本路线图内按降级契约交付草稿 + 说明单，不自动开启渲染开关；非付费阶段（S2–S6）在用户确认回溯影响面后可有界自动重跑，付费阶段（S7）永不自动重跑。**

---

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图均为**结构图**，以 Mermaid 内嵌；无视觉稿（页面布局与组件形状留待 P0 子项目视觉稿规格）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 七步阶段链、题材硬分流边界与服务端推进的关系 | §5.1 | 评审阶段骨架与执行器边界，防止把 skills 当流水线或把商业题材塞进本链 |
| 图 2 | 内嵌 Mermaid | 链式事务状态机、软门/硬门与有界自动重跑 | §5.3 | 评审确认门、产物锚点核验与回溯策略，作为实现状态机判据 |

## 1. 目标

1. **阶段可判定**：7 个阶段各自有明确的输入产物锚点、输出产物锚点与机检判据，服务端能机械判定「这一步真的完成了」，不采信模型自报（对治 `drama-script-writing` 0.5.0 生产事故 `cmxpmwjrh0b4ao201ealwkll2`：空节点被宣称写好）。
2. **链路可接力**：由服务端计划驱动跨越会话推进，仅在立项软门、S4 剧本冻结、S7 执行/渲染三处显式确认门介入；S2/S3/S5/S6 由服务端自动派发下一阶段执行器，不靠模型在每轮对话里自愿按顺序加载 skill。
3. **产物可回溯**：每一步产物沉淀到项目并可定位；修改上游时先展示下游影响面，用户确认后**非付费阶段（S2–S6）有界自动重跑**，**付费阶段（S7）只标记 stale、必须用户显式确认**，不自动触发付费生成。

## 2. 范围（含明确不做）

### 2.1 纳入

- 剧情类七步阶段契约（S1–S7）、ChainPlan 与 ChainExecution 纯逻辑层、项目级链式状态持久化、阶段产物锚点核验、回溯影响面计算与有界自动重跑、链路进度 UI 的契约与接口。
- 对既有 `drama-*` skills 的**接线与边界修订**（不含重写 skill 内容）：`drama-script-writing` 拆出独立 S3 分集梗概层；`drama-storyboard` / `drama-motion-video` / `drama-qc-review` 的成片能力口径与渲染开关关闭现状统一。
- S6 切片的确定性编译器 `storyboardToClips`（镜头表 → `DeliveryPlan.clips[]`）。

### 2.2 明确不做

- **不改动题材硬分流口径**：广告 / 带货 / UGC 口播 / 企业宣传继续走 `commercial-video-planning` 独立路径，纯生图 / 纯生视频继续走既有短链，均不纳入七步链路；不新建题材策略注册表（裁决 1）。
- 不新建生成引擎、不新造视频/音频模型、不重写 `DeliveryPlan` 或 `DeliveryExecution` 的 4 步语义（S7 直接复用）。
- **不在本路线图内开启 `VIDEO_TIMELINE_RENDER_ENABLED`**（不做 worker 扩容与磁盘扩容）；S7 固定按降级契约交付草稿 + 说明单（裁决 3）。
- 不自动重跑付费阶段 S7、不在 S5 自动重跑中触发付费生图（裁决 4 的付费边界）。
- 不在本规格内实现具体 UI 视觉稿、不修改常驻提示词规则（常驻静态段预算 3198/3200，无余量；链路入口判据落 ChainPlan 与 skill description）。
- 不做跨项目资产库、不做多用户协作、不做电影长片的独立制片流程（长片仅作为剧情类篇幅参数分支，复用同一 7 步骨架）。

## 3. 与既有规格的关系

| 既有规格 / 实现 | 关系 | 说明 |
|---|---|---|
| `2026-12-11-delivery-execution-transaction-design.md` | **显式复用** | S7 成片阶段直接复用 `DeliveryExecution` / `DeliveryPlan` / `deliveryRunner`；上层 ChainExecution 复用其「计划指纹 + 纯函数决策 + 服务端 tick + 交回态」范式 |
| `2026-12-10-one-confirm-video-chain.md` | **显式复用** | 一次确认的硬门语义下沉为 S7 的确认门② |
| `2026-12-12-commercial-video-planning-gap-design.md` | **显式维持，零改动** | 裁决 1 确认维持硬分流；商业题材不进入七步链，`commercial-video-planning` 保持独立路径与既有 skill 口径不变 |
| `2026-12-08-bible-knife-anchor-and-refslot-design.md` | **显式复用** | 渐进披露入口词与 anchor 整串逐字复制继续生效；链路入口词补进 ChainPlan 触发条件，不改常驻规则 |
| `2026-12-26-storyboard-beat-group-form1-design.md` | **显式依赖** | S5 镜头表 11 列 + Beat 时间轴 + `V01·Sxx` 分组是 S6 编译器的唯一输入契约 |
| `drama-qc-review 0.3.0` / `drama-motion-video 0.9.0` | **显式修订冲突句** | 两份 skill 内「平台无成片剪辑/合成/导出能力、不得声称已出片」与 `video-timeline-editing 1.1.0` 矛盾；因裁决 3 本路线图内开关保持关闭，按实际状态统一为「交付逐镜素材 + timeline 草稿 + 说明单，不得声称已出片；开关开启且确认后才交付成片节点」 |

## 4. 第一原则：等价物检索与接线优先

| # | 拟建能力 | 已存在等价物（master 实证） | 结论 |
|---|---|---|---|
| 1 | 七步编排状态机 | `packages/shared/src/deliveryExecution.ts` + `deliveryRunner.ts` + `apps/server/src/agent/delivery-runner.service.ts`：**已实现**「计划指纹 / 纯函数 decide / 服务端 tick / `awaiting_user` 交回态 / 活跃集合 / 幂等防重」 | **复用范式**，不另造执行器框架；因其步骤键固定为 `generate/timeline/trim/render` 且绑定单 video 节点，上层新增高阶 ChainExecution 承载 7 阶段 |
| 2 | 结构化计划 | `packages/shared/src/deliveryPlan.ts`（`validateDeliveryPlan` / `deliveryPlanDigest` / `clips[]` / `timeline` / `budget`） | **S6 直接产出 `DeliveryPlan`**；ChainPlan 只定义阶段序列与产物锚点，不复制 clips 语义 |
| 3 | 项目实体与入口 | `prisma/schema.prisma` `model Story`（title/synopsis/episodeCount/contentHash/lockedAt/lockedVersion）；`apps/web/src/pages/StoriesPage.vue`（「我的短片 / 漫剧」+ 新建故事 → `/workflow/:sessionId`）；`useProjectWorkspace.ts`（全站唯一项目 CRUD 源） | **接线**，不新建「项目」概念；扩展 Story 的阶段投影只读既有表 |
| 4 | 阶段产物载体 | `Session.canvasData` 节点与 `edges`；`upsert_media_node`（text/image/video/audio）+ `connect_nodes` + `arrange_nodes` | **接线**，每阶段产物锚定真实画布节点 id + 正文 hash，禁造数；所有正文写入仍走 `transactGovernedCanvasOps` |
| 5 | 确认门与冻结 | `PendingInterruption`（`propose_plan(intent:"script_freeze")`）；`script-freeze-projection.service.ts` | **复用**，S4 剧本冻结继续作为唯一冻结 producer |
| 6 | 跨会话 bible / 基准卡 | `save_memory` / `recall_memory`（IP bible / 风格圣经 / 角色与场景基准卡） | **复用**，S1/S5 不新造资产库 |
| 7 | 工作流模板 | `packages/shared/src/canvas/workflowRecipe.ts` + `recipes/*.json`（4 个模板） | **复用其「槽位填充 + 编译成画布」思路**，S6 编译器落为确定性纯函数，不新建模板体系 |
| 8 | 镜头表校验 | `@lnkpi/shared` `validateStoryboardTable(markdown, {maxDuration})` | **S5 门禁直接调用**，不重写校验器 |
| 9 | 切片 / clip 清单 | `DeliveryClip`（`role/durationSec/nodeId/audio/beats[]`）+ `DeliveryPlan` 校验器 | **S6 复用**，不新造 clip 数据结构 |
| 10 | 成片与渲染 | `video-timeline.service.ts` / `video-timeline.worker.ts` / `DeliveryRunnerService` | **S7 直接复用**，不新建合成通道 |
| 11 | 题材分流 | `skills/drama-script-writing 0.5.0`、`drama-motion-video 0.8.0`、`commercial-video-planning 0.1.0` | **沿用既有硬分流，零接线改动**：七步链只服务剧情类入口；商业入口路由到 `commercial-video-planning`，不改其规格与实现 |

> 结论：剧情类七步全链路的**缺口是编排与阶段契约**，不是生成能力。本规格只新增「阶段编排层 + 两张项目级状态表 + S6 确定性编译器 + 回溯影响面与有界自动重跑」，其余全部接线到既有资产；因裁决 1，连「题材策略注册表」都不需要新建。

## 5. 架构与契约

### 5.1 总体分层

见 图 1。三层职责严格隔离：ChainPlan/ChainExecution 只做阶段准入与状态推进；既有 `drama-*` skills 负责全部内容生成与画布写入；硬分流路由在入口处决定「进不进本链」，链路内部不再做题材策略切换。

```mermaid
flowchart LR
  R["入口硬分流（既有）"] -->|剧情类| A["S1 项目"]
  R -->|商业/纯生成| Z["独立路径，不进本链"]
  A --> B["S2 大纲"] --> C["S3 分集梗概"] --> D["S4 剧本"] --> E["S5 分镜"] --> F["S6 切片"] --> G["S7 成片降级"]
  H["ChainExecution 服务端推进"] -.-> B
  H -.-> E
  H -.-> F
```

**图 1 · 入口硬分流只放行剧情类进入七步阶段链，ChainExecution 逐阶段核验真实产物锚点后推进；既有 skills 是各阶段的执行器而不是流水线本身。**

**分层不变量**：
- 编排层**不得**直接调用 `run_*` 或写画布业务正文（防止「替身里重写生产逻辑」⇒ 判据假绿）。
- 执行器层**不得**自行推进 ChainExecution 状态（防止模型自报完成）。
- 入口硬分流**不得**在链路进行中改变：商业/纯生成请求不进入本链；本链内部只存在剧情类的篇幅参数（短剧/漫剧 vs 长片），不新增题材策略注册表，也不允许模型中途切换题材口径。

### 5.2 七步阶段契约（SSOT）

每步的「输出产物锚点」是服务端推进的**唯一判据**；缺失、空正文或指纹不匹配一律 `needs_repair`，不得进入下一阶段。

| 阶段 | 名称 | 输入锚点 | 输出产物锚点（机检） | 执行器（剧情类） | 确认门 | 付费 | 下游依赖 |
|---|---|---|---|---|---|---|---|
| **S1** | 项目 · 立项与世界观设定 | 用户 brief / 已有 Story | ① `Story` 行（title / synopsis / episodeCount）② 风格圣经与世界观参数 memory ③ 立项 brief text 节点 | `drama-script-writing` 定位 + `drama-scene-worldview` + `drama-character-design` | **软门**（立项确认，可跳过，不挂起事务） | 否 | S2–S7 |
| **S2** | 大纲 · 梳理整体故事脉络 | S1 立项 + bible | `全剧大纲` text 节点（主线 / 人物关系 / 反转轮换表 / 卡点），非空 `content` + sha256 指纹 | `drama-script-writing` 步骤 3 | 无（自动接力） | 否 | S3, S4 |
| **S3** | 分集梗概 · 逐集拆解剧情走向 | S2 大纲节点 | **一集一节点**：`EPnn 梗概` text 节点（一句话带反转钩子 + 情绪目标 / 时长目标） | `drama-script-writing` 拆分出的独立 S3 层 | 无（自动接力） | 否 | S4, S5 |
| **S4** | 剧本 · AI 填写完整剧本 | S3 全部梗概节点 | ① `EPnn 剧本` text 节点（一集一节点，标准影视格式）② `Story.contentHash / lockedAt / lockedVersion` 由 `propose_plan(intent:"script_freeze")` 投影 | `drama-script-writing` 步骤 4 + 步骤 7 | **硬门①：剧本冻结**（唯一冻结 producer；带 note 或 execute 之外一律不得写定稿正文） | 否 | S5–S7 |
| **S5** | 分镜 · 生成镜头级脚本 | S4 剧本 + 角色/场景基准图 | ① `资产表` text 节点 ② `镜头表` text 节点（11 列 + Beat 时间轴 + `V01·Sxx` 分组，通过 `validateStoryboardTable`）③ 已存在的静帧/资产图节点与基准卡引用 | `drama-storyboard` 六阶段（自动重跑时仅限文本锚点，见 §6.2） | 无（自动接力） | 否（自动重跑禁触发付费生图） | S6, S7 |
| **S6** | 切片 · 自动切分拍摄片段 | S5 镜头表 + 静帧/资产节点 | **确定性编译产物**：`DeliveryPlan`（`clips[]` 每项绑定真实 nodeId / durationSec / beats[] / audio / refs，通过 `validateDeliveryPlan`），落 `node.data.deliveryPlan` | 纯函数 `storyboardToClips`（见 §8.3），零模型自由发挥 | 无（自动接力） | 否 | S7 |
| **S7** | 成片 · AI 生图生视频合成 | S6 `DeliveryPlan` + 音频设计 | ① 各 clip 视频节点（`drama-motion-video`，测试档→交付档）② 音频节点（`drama-audio-design`）③ `video_timeline_create/edit` 草稿节点 ④ **降级交付锚点**：`逐镜素材 + timeline 草稿 + 说明单` 节点（开关关闭时）；仅当开关开启且用户确认后才有 ⑤ 渲染后成片节点 ⑥ `审片报告` 节点 | `DeliveryExecution` 服务端 tick + `drama-motion-video` + `drama-audio-design` + `video-timeline-editing` + `drama-qc-review` | **硬门②：执行/渲染确认**（复用 `propose → pending_confirm → 同轮拦截`；本路线图内开关保持关闭，固定降级交付） | **是**（禁止自动重跑） | — |

**关键口径**：
- S3 从 `drama-script-writing` 现有「层二大纲内含分集梗概」中**独立出来**，是本次架构对现有 skill 的核心结构修订；不新增 skill，只新增该 skill 的输出层与阶段锚点。
- S6 的「切片」定义 = **把镜头表编译成可执行拍摄片段清单**，不是后期剪辑（后期 `trim` 仍属 S7 的 `DeliveryExecution`）。这消除了「06 切片」在现有代码中的概念缺位，且直接复用 `DeliveryPlan.clips[]`。
- 三处确认门强度（裁决 2）：**S1 软门**（展示立项确认卡，用户可跳过，不挂起事务）/ **S4 硬门①**（剧本冻结，未经冻结不得推进）/ **S7 硬门②**（执行与渲染确认，未经确认不得调用 `run_*`）；其余 S2/S3/S5/S6 **零人工确认门**，锚点核验通过即自动派发下一阶段执行器。
- 自动接力的含义是**自动派发阶段执行器与自动推进状态**，不是自动调用付费生成；S7 的所有付费动作仍受硬门②约束。

### 5.3 链式事务状态机

见 图 2。ChainExecution 的状态与守卫遵循 `deliveryExecution.ts` 已验证纪律：计划指纹比对、活跃集合、交回态不空转、确认后下一 tick（≤5s）即推进、失败不无限重试而进入 `needs_repair` 交回用户；回溯触发的非付费阶段自动重跑另受有界上界约束（§6.2）。

```mermaid
flowchart TD
  A["阶段待执行"] --> B{"产物锚点核验通过？"}
  B -->|否| C["needs_repair 交回"]
  B -->|是| D{"硬门阶段？"}
  D -->|是| E["awaiting_user 挂起，等用户确认"]
  E -->|用户确认| F["派发阶段执行器"]
  D -->|否| F
  F --> G{"产物已沉淀且指纹一致？"}
  G -->|否| C
  G -->|是| H{"回溯标 stale 且非付费？"}
  H -->|是| I["有界自动重跑，超限转 needs_repair"]
  H -->|否| J["推进下一阶段或 completed"]
```

**图 2 · 每阶段必须由服务端核验真实产物锚点后才推进；仅硬门阶段把事务移入 awaiting_user，软门不挂起；回溯只对非付费阶段有界自动重跑，付费阶段与超限失败交回用户。**

状态定义：`running` / `awaiting_user` / `needs_repair` / `completed` / `cancelled`。
- `awaiting_user` 属活跃集合；用户答复后同一 tick 即推进，不等待 60s 恢复扫描（继承 G-3 硬判据）。S1 软门**不进入** `awaiting_user`，仅展示确认卡并继续推进。
- `needs_repair` 不摘活跃集合，卡片保留可点；修复重入必须携带**前置条件名**作为重入证据键（继承 D-R1），计数事务级且读全部阶段（D-R2）。
- 阶段产物被用户回溯修改时，先置 `staleFromStage` 并展示影响面；用户确认后按 §6.2 分流为「非付费自动重跑」与「付费仅标记 stale」。

### 5.4 入口边界与硬分流路由（不新建题材策略）

裁决 1 下不设题材策略注册表；入口分流完全沿用既有判据，不与本链耦合：

| 入口类型 | 判定依据（既有） | 去向 | 与七步链关系 |
|---|---|---|---|
| 剧情类（短剧 / 漫剧 / 剧情长片） | `drama-*` 既有路由描述与 `StoriesPage` 项目入口 | 进入 S1–S7 | 本链唯一服务对象；长片仅调整篇幅参数（集数/时长目标），不改阶段序列与产物类型 |
| 广告 / 带货 / UGC 口播 / 企业宣传 | `commercial-video-planning` 既有硬分流判据 | 既有商业独立路径 | 不进入本链，本规格零改动 |
| 纯生图 / 纯生视频 | 既有点状生成路径 | 既有短链 | 不进入本链，本规格零改动 |

> 链路入口由 ChainPlan 触发条件声明，服务端校验 `strategy` 字段为闭集 `['drama_short', 'drama_long']`（仅篇幅参数，非题材策略）；**不允许模型在阶段中途切换入口类型或篇幅参数**（切换需回溯 S1 并重新计算影响面）。

## 6. 数据与状态变更

### 6.1 持久化决策

复用与新增严格分离：

| 数据 | 载体 | 理由 |
|---|---|---|
| 项目身份、冻结摘要 | 既有 `Story` 表 | 零迁移；S1 创建/更新，S4 投影冻结指纹 |
| 阶段产物（正文 / 图 / 镜头表 / DeliveryPlan / 说明单 / 审片报告） | 既有 `Session.canvasData` 节点 + `edges` | 画布 SSOT 唯一，节点 id 即产物锚点，画布治理通道不被绕过 |
| 确认门 | 既有 `PendingInterruption` | 复用 `propose_plan` / `pending_confirm` SSOT |
| S7 执行事实 | 既有 `DeliveryExecution` / `GenerationRecord` | 复用 4 步执行器与自愈阶梯 |
| 项目级链式状态 | **新增 `CreationChain`** | 现有 `DeliveryExecution` 绑定单 video 节点与 4 步，无法承载 7 阶段、跨会话恢复与项目级回溯 |
| 阶段事实与依赖 | **新增 `CreationChainStage`** | 需要按 `(chainId, stageId)` 索引阶段状态、产物节点 id、产物 hash、stale 来源与自动重跑计数；靠画布节点反查不可靠且无事务保证 |

表结构（Prisma 草案，字段逐项有消费方，禁造无人写入字段）：

```prisma
model CreationChain {
  id            String   @id @default(cuid())
  storyId       String?
  sessionId     String
  format        String   @default("drama_short")
  planJson      String
  planDigest    String
  state         String   @default("running")
  currentStage  String   @default("S1")
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
}

model CreationChainStage {
  id              String   @id @default(cuid())
  chainId         String
  stageId         String
  status          String   @default("pending")
  artifactNodeId  String?
  artifactHash    String?
  staleFromStage  String?
  autoRerunCount  Int      @default(0)
  detail          String?
  updatedAt       DateTime @updatedAt
  @@unique([chainId, stageId])
}
```

- `planDigest` = `sha256(normalizeChainPlan(plan))` 前 12 位，推进前必须比对（继承 AC6/FR-B3）。
- `artifactHash` = 对该阶段输出产物锚点的确定性摘要（text 节点取 `content.trim()` 的 sha256；DeliveryPlan 取 `deliveryPlanDigest`；节点集取按 id 排序的 id+status 摘要），**禁止**把模型自报文本当 hash。
- `autoRerunCount` 仅服务裁决 4 的有界自动重跑：事务级递增、读全部阶段（继承 D-R2），达到上界即停止自动重跑并转 `needs_repair`。
- 不新增 `Story` 列：Story 已承担项目身份与冻结指纹，阶段状态归 CreationChain，避免第二真相源。

### 6.2 回溯影响传播与有界自动重跑（裁决 4）

- 阶段依赖边由 ChainPlan 声明（见 §5.2 下游依赖列），影响面 = 从被改阶段出发的**传递闭包**，计算函数为纯函数 `chainImpact(plan, fromStage)`。
- 用户修改 S_k 产物 ⇒ UI 先展示受影响阶段与具体产物节点清单（例如「改 S4 EP02 剧本 → 影响 S5 镜头表、S6 4 个 clip、S7 4 个视频节点」），并明确标出哪些将自动重跑、哪些需用户确认。
- **用户确认影响面后**按付费边界分流：
  1. **非付费阶段 S2–S6：允许有界自动重跑**。runner 在下一 tick 自动把受影响阶段标 `stale` 并派发对应执行器；每阶段自动重跑上界为 3 次（事务级 `autoRerunCount`），产物锚点核验不可跳过；若达上界或锚点核验失败 ⇒ 转 `needs_repair` 交回用户，不再自动重试。
  2. **S5 自动重跑的付费隔离**：只重建 `资产表` / `镜头表` 文本锚点，不得自动触发 `run_*` 生图；若所需静帧/基准图节点缺失或失效 ⇒ 直接转 `needs_repair` 交回用户，禁止自动付费补图。
  3. **受影响集合包含 S4 时**：必须重新走硬门①（剧本冻结，不自动越过冻结），其后 S5/S6 自动重跑仍遵守上界。
  4. **付费阶段 S7：永不自动重跑**。只标记 `stale` 并要求用户显式确认后重新走硬门②（复用 `DeliveryExecution` 既有修复/重试门禁）；`chainImpact` ⇒ `decideChainStep` 链路中不得产生针对 S7 的自动 `run_*` 调用。
- S4 冻结后修改须重新走硬门①，`Story.lockedVersion` 递增；旧 hash 保留在历史 `CreationChainStage` 中供审计。
- 防重入继承既有纪律：重入证据键用**前置条件名**（D-R1）、计数事务级且读全部阶段（D-R2）、二次失败合并计数标记而非覆盖（D-R3）。

## 7. 规范与判据（可执行）

### 7.1 通用判据纪律

1. **判据打在真实代码路径**：每条 AC 必须指出它在生产形态下会执行的函数/守卫；有短路早退的路径必须单独覆盖（继承 `decideRunnerStep` / `tick()` / `driver.recover()` 三处短路教训）。
2. **跨阶段写接线断言**：每个阶段的产出方与消费方逐字段写死，禁止「替身里重写生产逻辑」。
3. **变异自检**：每条核心判据做「修复改回缺陷形态 ⇒ 目标判据必红」验证；脚本须挂信号处理器防残留、直接执行 `./node_modules/.bin/vitest`、用 JSON reporter 精确取失败用例名。
4. **类型面独立检查**：vitest 只转译不类型检查，提交前 `tsc --noEmit`（shared/server/web 各一次）。
5. **正常路径零告警**：指标判据不得命中正常态（命中即正常态 = 死指标 + 噪音源）。
6. **有界性判据**：自动重跑判据必须同时验证「上界内确实自动推进」与「达上界转 `needs_repair` 且不再自动调用」，只断言其中一侧为假绿。

### 7.2 验收标准（AC）

| ID | 判据 | 验证方式 |
|---|---|---|
| AC-1 | 7 个阶段各有唯一产物锚点类型；缺锚点/空正文/指纹不符 ⇒ `decideChainStep` 返回 `needs_repair`，不推进 | 纯函数单测 + 变异自检（删锚点核验 ⇒ 必红） |
| AC-2 | S3 分集梗概产出与 S2 大纲在同一会话中为**不同 text 节点**，一集一节点 | 画布节点断言 + 接线断言（S4 消费 S3 节点 id 全集） |
| AC-3 | S4 未经 `propose_plan(intent:"script_freeze")` 且 `execute` 无 note ⇒ 不写定稿正文、Story 无 contentHash | 拒绝路径单测 + 生产探针 |
| AC-4 | S5 镜头表通过 `validateStoryboardTable`，且 `Σbeat == 时长`、`Σ时长 ≤ duration.max` | 调用真实校验器，禁自造口径 |
| AC-5 | S6 `storyboardToClips` 输出的 `clips[]` 与 S5 镜头表逐行对齐：行数、顺序、durationSec、nodeId 真实存在、`validateDeliveryPlan` PASS | 确定性单测 + 跨阶段接线断言 + 变异自检（改一行镜头表 ⇒ 输出必变） |
| AC-6 | S7 复用 `DeliveryExecution`；`awaiting_user` 确认后下一 tick（≤5s）推进；`needs_repair` 不摘活跃集合 | 复用既有 18/18 生产取证口径 + 新链路单测 |
| AC-7 | `chainImpact(plan, S4)` 传递闭包包含 S5/S6/S7，且不含 S1/S2/S3；`autoRerunStages ⊆ {S2,S3,S5,S6}`、`manualConfirmStages` 含 S7；回溯对 S7 零自动 `run_*` 调用 | 纯函数单测 + 副作用 spy 断言 S7 零 `run_*` 调用 |
| AC-8 | `VIDEO_TIMELINE_RENDER_ENABLED` 保持 false 时，S7 交付「逐镜素材 + timeline 草稿 + 说明单」，UI 与审片报告均不得声称已出片；开关开启且确认后才有成片节点 | 双通道取证（DOM + 服务端节点 status）+ 诚实性断言 |
| AC-9 | 入口硬分流：商业/纯生成请求不建链、不产生 `CreationChain` 行；剧情类请求可走完 S1–S7；链内 `format` 在闭集内且阶段中途不可切换 | 计划校验单测 + 入口路由单测 + 剧情端到端回放 |
| AC-10 | 恢复性：中断后按 `CreationChain.planDigest` + `CreationChainStage` 恢复，不重复创建已完成阶段的产物 | 幂等单测 + 跨会话恢复探针 |
| AC-11 | 确认门强度：S1 软门不进入 `awaiting_user` 且可跳过；S4/S7 未经确认不得推进；S2/S3/S5/S6 全程零 `awaiting_user` 挂起 | 状态机单测 + 确认门不可绕过拒绝路径单测 |
| AC-12 | 自动重跑有界且付费隔离：改 S4 后 S5/S6 在用户确认影响面后自动重跑且 `autoRerunCount ≤ 3`；达上界转 `needs_repair` 且零后续自动派发；S5 自动重跑零 `run_*` 生图调用；受影响 S4 不越过硬门① | 有界循环单测 + 变异自检（删上界 ⇒ 必红）+ 副作用 spy 断言零付费调用 |

## 8. 纯函数与算法

### 8.1 `validateChainPlan(raw)`

- 输入：阶段序列、format（`drama_short` / `drama_long`）、每步输入锚点类型、确认门声明。
- 校验：入口为剧情类、format 在闭集；7 阶段顺序单调；每步输出锚点类型与 §5.2 契约一致；确认门声明恰为「S1 软门 + S4 硬门① + S7 硬门②」，其余阶段零确认门；fail-closed（任何非法 ⇒ 不允许建链）。

### 8.2 `decideChainStep(plan, execution, facts)`

- 输入：ChainPlan、ChainExecution、画布事实（节点 id/status/content hash、`PendingInterruption` 状态、`DeliveryExecution` 状态）。
- 输出判别联合：`{kind:'noop'} | {kind:'dispatch', stageId, directive} | {kind:'autoRerun', stageId} | {kind:'handoff', reason} | {kind:'repair', reason} | {kind:'advance', stageId, status} | {kind:'complete'}`。
- 决策顺序：① `planDigest` 比对 → ② `staleFromStage` 检查（按 `autoRerunStages` / `manualConfirmStages` 分流，校验 `autoRerunCount` 上界）→ ③ 产物锚点核验 → ④ 硬门检查（软门不挂起）→ ⑤ 派发/推进。
- **不变量**：同一 `(planDigest, state, facts)` 多次调用返回同一决策（幂等）；`awaiting_user` 时除用户答复外恒返回 `noop`；`manualConfirmStages` 永不产出 `autoRerun`。

### 8.3 `storyboardToClips(storyboardTable, assets, capabilities)`

- 输入：S5 镜头表文本（11 列 + Beat 时间轴 + `V01·Sxx` 分组）、资产节点清单、目标模型 `duration.max`（来自 `@lnkpi/shared` video profile，经「模型选项」读取工具取真值）。
- 算法：按行序解析镜头表 → 按 `Vxx` 分组合并相邻连续镜（遵守语义边界判据）→ 每行/组产出一个 `DeliveryClip`（`role`、`durationSec`、`nodeId` 取真实已存在节点 id、`beats[]` 每行 `0-4s …` 字符串、`audio` 字符串枚举）→ 输出 `DeliveryPlan` 骨架（`version/kind/goal/confirmKind/repairPolicy/clips/timeline/budget`）。
- **禁造数**：`nodeId` 找不到真实画布节点 ⇒ 整链拒绝（`needs_repair`），不生成占位 id；`beats[]` 必须是字符串数组；`timeline.export` 六字段按真值补齐，缺失即拒绝。
- 判据：`validateDeliveryPlan` PASS + 行数/时长/顺序与镜头表逐字段相等。

### 8.4 `chainImpact(plan, fromStage)`

- 输入：ChainPlan 的依赖声明、被修改阶段。
- 输出：`{affectedStages: StageId[], affectedNodeIds: string[], autoRerunStages: StageId[], manualConfirmStages: StageId[], requireReconfirm: boolean}`。
- 算法：依赖图传递闭包 → 由 `CreationChainStage.artifactNodeId` 映射真实节点 id → `autoRerunStages = affectedStages ∩ {S2,S3,S5,S6}`（且若闭包含 S4，S4 移入 `manualConfirmStages` 需重走硬门①）→ `manualConfirmStages = affectedStages \ autoRerunStages`（含 S7 与受影响的 S4）→ 若闭包含 S4 或 S7 则 `requireReconfirm=true`。

## 9. 文件级改动清单（统筹，按子项目落地）

| 层 | 文件 | 职责 |
|---|---|---|
| shared | `packages/shared/src/creationChain.ts`（新增） | `ChainPlan` / `ChainExecution` / `decideChainStep` / `validateChainPlan` / `chainImpact` 纯逻辑 |
| shared | `packages/shared/src/storyboardToClips.ts`（新增） | S6 确定性编译器 + `validateStoryboardTable` 接线 |
| server | `apps/server/prisma/schema.prisma` | 新增 `CreationChain` / `CreationChainStage` |
| server | `apps/server/src/agent/creation-chain.service.ts`（新增） | 计划编译、阶段派发、产物锚点核验、回溯影响面与有界自动重跑 |
| server | `apps/server/src/agent/creation-chain.runner.ts`（新增） | 服务端 tick（5s + 事件触发）、活跃集合、恢复判定、重跑计数 |
| server | `apps/server/src/agent/creation-chain.controller.ts`（新增） | 读链路状态、确认/修复/回溯影响面预览端点 |
| skills | `skills/drama-script-writing/SKILL.md` | 拆出独立 S3 分集梗概层 + 阶段锚点交接契约 |
| skills | `skills/drama-storyboard/SKILL.md`、`drama-motion-video/SKILL.md`、`drama-qc-review/SKILL.md` | 统一 S6/S7 降级口径，修订「平台无成片能力」冲突句 |
| web | `apps/web/src/services/creation-chain-api.ts`（新增） | 链路状态、确认、影响面预览 API |
| web | `apps/web/src/components/workflow/CreationChainStrip.vue`（新增） | 七步链路进度条、当前阶段、产物定位、回溯入口与自动重跑提示 |
| web | `apps/web/src/pages/StoriesPage.vue` / `CanvasPage.vue` | 项目入口接入链路条；移动端编排归 `MobileCanvasShell`（遵守 AGENTS.md 移动端规则） |
| docs | `docs/README.md` | 登记本规格与后续子项目规格 |

> `skills/commercial-video-planning/SKILL.md` **不在改动清单内**（裁决 1 维持硬分流、零改动）。

## 10. 测试策略与验收标准

- **纯函数层**：`creationChain.test.ts` / `storyboardToClips.test.ts` 覆盖 AC-1/2/4/5/7/9/10/11/12 + 每个核心判据的变异自检；测试执行用 `NODE_OPTIONS= ./node_modules/.bin/vitest`，并加 `tsc --noEmit` 三包检查。
- **服务层**：`creation-chain.service.integration.test.ts` 覆盖确认门不可绕过、产物核验短路、跨会话恢复、回溯有界自动重跑与 S7 零自动付费。
- **生产取证**：按「部署前基线 → 部署后翻转 → CDP 只读复核」三段式；DOM 与服务端双通道互证（画布读端点 `GET /api/sessions/:id`）；探针 fixture 须逐个断言前提场（防 fixture 自身假红）。
- **目视验收**：七步链路条在 PC / 移动端各截屏核对令牌（墨流 Ink Flow，L2/L3 令牌，不直引 L1），跑 `design-token.test.ts`。

## 11. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 阶段产物核验过严 ⇒ 正常创意流程被卡死 | 用户觉得「点了没反应」 | 核验只查结构锚点（节点存在/非空/指纹一致），不判审美；失败卡片给明确下一步 |
| 新增两张表与既有画布治理通道冲突 | 丢更新 / 事务不一致 | Chain 表只存状态与锚点 id，所有正文写入仍走 `transactGovernedCanvasOps`；阶段状态更新与锚点写入同事务 |
| 自动重跑失控（无限循环或穿透付费边界） | 重复生成、付费损失 | `autoRerunCount ≤ 3` 事务级上界 + 变异自检 + S7/`run_*` 副作用 spy 零调用断言（AC-12） |
| 渲染开关关闭使 S7 无法交付成片 | 用户期望落空（已裁决接受） | S7 显式降级契约（逐镜素材 + timeline 草稿 + 说明单），UI 明示开关状态，不声称已出片 |
| 编排层诱导模型「替身里重写生产逻辑」 | 判据假绿 | 不变量 §5.1 + AC-5 逐字段接线断言强制执行器真消费上游产物 |

## 12. 后续包 / 路线图（每包独立 spec → plan → 实现）

| 包 | 范围 | 独立可验收交付 |
|---|---|---|
| **P0 · 阶段契约与 S1–S4 骨架** | `creationChain.ts` 纯函数 + 两张表 + S1–S4 接线 + `drama-script-writing` 拆出 S3 + 链路条 UI 骨架 | 立项→大纲→分集梗概→剧本冻结可由服务端核验推进，AC-1/2/3/9/10/11 |
| **P1 · 分镜与切片** | S5 镜头表机检接线 + `storyboardToClips.ts` + S6 阶段接入 + 资产/基准卡核验 | 镜头表确定性编译成合法 `DeliveryPlan.clips[]`，AC-4/5 |
| **P2 · 成片降级与回溯** | S7 复用 `DeliveryExecution` tick + 渲染关闭降级口径统一 + `chainImpact` 与有界自动重跑 + UI 影响面预览 + 审片报告 | 单镜→降级交付链路与回溯影响面可取证，AC-6/7/8/12 |
| **P3 · 剧情篇幅分支与生产取证** | `drama_long` 篇幅参数分支、全链路生产探针、入口硬分流回归验证 | 剧情短剧端到端通过且商业路径零回归，AC-9 全量 |

## 13. 用户裁决记录（2026-12-28，已闭环）

| # | 裁决 | 对本规格的影响 |
|---|---|---|
| 1 | **维持硬分流、7 步仅覆盖剧情类** | 删除题材策略注册表与四分支映射；`commercial-video-planning` 零改动；§3/§4/§5.1/§5.2/§5.4/§9/§12 全面收敛；AC-9 改为入口硬分流判据 |
| 2 | **立项软门 + S4 剧本冻结 + S7 执行/渲染三处硬门、其余自动接力** | §5.2 确认门列、§5.3 状态机软门不挂起、§8.1 门声明闭集、新增 AC-11 |
| 3 | **渲染开关本路线图内不开，S7 先走降级交付** | §2.2/§3/§5.2 S7 锚点改为「逐镜素材 + timeline 草稿 + 说明单」，AC-8 固定降级验收，§11 风险标注已裁决接受 |
| 4 | **允许自动重跑非付费阶段（S2–S6）** | §6.2 重写为「用户确认影响面 → 非付费有界自动重跑 / 付费仅标 stale」，新增 `autoRerunCount`、§8.4 输出分流、§8.2 决策分支、新增 AC-12；S5 自动重跑禁付费生图 |

## 14. 配图规范自检

已运行 `pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md`：**1 篇在范围内，0 个错误，0 个警告**（R1–R8 全通过）。
