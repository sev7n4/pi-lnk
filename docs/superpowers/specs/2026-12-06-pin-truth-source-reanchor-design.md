# 规格 · 钉版事实源重锚 —— 刀2 正向写入链结构性不可达的根治（立项刀）

> 日期：2026-12-06 · 类型：docs-only 规格，**停审阅 gate 等拍板**（不改产品代码 / 不推 PR / 不部署）
> 父规格：[`2026-12-05-series-git-workflow-design.md`](./2026-12-05-series-git-workflow-design.md)（总纲）、[`2026-12-06-series-knife2-version-unification-design.md`](./2026-12-06-series-knife2-version-unification-design.md)（刀2）、[`2026-12-04-authority-dimension-source-contract-design.md`](./2026-12-04-authority-dimension-source-contract-design.md)（刀3 维度来源）
> 状态：🟡 living（待拍板后出 plan）
> 绑定基线：master `277d6e83`（刀2 #1070 已合入 master）

## 0. 第一原则与等价物检索结论表（AGENTS.md 强制）

| 新增/候选 | 等价物检索结论（全仓 grep + 生产库取证，基线 `277d6e83`） | 判定 |
|---|---|---|
| 「接线 Shot/Material 生产者」复活死层 | Shot 表生产库 14 行全部为 2026-07 种子；`apps/server/src` **零** `prisma.shot.create`；`MaterialService.generateVideo/generateImage`（`material.service.ts:495/396`，唯一 authority 生产者 `runVideoGeneration:1209` 的入口）**零调用方**（`CanvasVideoGenerateInput` 仅在 material.service 自身出现）；agent 视频链路走 `VideoGenerationOrchestrator.start` → `studioService.generateVideo`（`video-generation.orchestrator.ts:73`）只落 `GenerationRecord`，**不建 Material** | ❌ 复活一套无 UI 消费的死上层建筑 = 维持双事实源，重复造轮子嫌疑 |
| 「从 answered 提案派生 pin（零存储）」 | `propose-plan.ts:60-130` 的 plan 载荷仅含 summary/steps/explanation/assumptions/scope/intent，**无 authority/版本声明**；`pinnedVersionId` 全链仅 schema（`assetContract.ts:46`）+ 刀2 投影写者 + T3 读者，无 runtime 生产者 | ❌ 提案不携带版本事实，无法派生 |
| 「generationRecord.referenceImages 作 pin 写目标」 | 字段真实存在且生产实锤（本轮复测：`cmxbt5xby00o…` 的 metadata.referenceImages 精确含图片节点 URL）；但 generationRecord 是**生成事实记录**（不可逆写、每生成一行），pin 是**用户验收事实**（与具体某次生成无关） | ⚠️ 可作 T3 authorities 的推导源；❌ 不可作 pin 写目标（把验收事实写进生成记录=语义错位） |
| 「画布节点版本链作 pin 锚」 | `imageVersions[].id/url + currentVersionId`（`packages/shared/src/canvas/imageVersions.ts`）是节点 data 上的线性版本链，刀2 已统一为字符串 versionId 事实源；pin 本质是「权威节点在验收时刻的版本」=**节点级事实** | ✅ 唯一既有、有活跃写者（seedRefineIfNeeded/生成回写）、语义同构的锚 |
| Material.authority（现契约位置） | 生产库 7 条 Material metadata **全部无 authority**；本轮 image→video 双完成会话 shots=0 materials=0 | ❌ 死面，不可继续作为唯一写目标 |

## 1. 根因：刀2 正向写入链结构性不可达（2026-12-06 多轮复测取证）

刀2 复测（测试账号真实 UI，会话 `cmxbsxq0s00jiqh01ib1jicdq`）两轮视频生成后取得完整链路证据：

**渠道面（已排除）**：Round 1 agnes-video-2.5-flash 上游 503 `video_queue_full`（内部延迟重提 10/10 耗尽，重提机制生产验证 ✓）；Round 2 cogvideox-flash **生成成功**，`generationRecord.metadata.referenceImages` 精确含图片节点 URL（参考图接线 ✓）。**429/渠道不再是阻塞项**。

**结构性根因（本规格要治的病）**——钉版数据面 `Material (via shot.sessionId) → metadata.authority` 在当前生产代码中**无任何生产者**：

| # | 断链证据 | 锚点 |
|---|---|---|
| 1 | `Shot` 无创建路径：全仓零 `prisma.shot.create`；生产 14 行全是 7 月种子 | `apps/server/src` 全局 grep |
| 2 | `Material` 三个创建入口全死：`createFromAgent`（`material.service.ts:304`）要求 `add_node.payload.parentShotId`，该字段全仓**无生产者**（消费点 `agent.service.ts:5123-5126`）；`generateImage/generateVideo`（`:438/:578`）**零调用方** | grep 取证 |
| 3 | authority 唯一生产者 `frameRoles` 投影（`material.service.ts:1326`）只被死入口 `runVideoGeneration` 触达；agent 视频完成只写 generationRecord + 画布节点，不写 Material | `video-generation.orchestrator.ts:73` |
| 4 | 生产库实证：7 条 Material 无一含 authority；本轮完整会话（图片生成→精修播种版本链→视频生成完成→节点写回）终态 `shots=0 materials=0` | 生产 DB 查询 |

**投影实走路径（fail-closed 正确但门不可判）**：本轮 `update_node` 改图片节点标题触发投影 → gate（answered `plan_confirm=['execute']`）✓ → anchors（图片节点、cv∈版本链、URL 唯一）✓ → materials=0 → no-op，零异常零造数。**刀2 已合并代码无回归、无需回滚——它诚实关闭了一个不可达面。**

**受害面清单**：刀2 T2 投影（写者，写不进）→ T3 authority 快照（读者，`agent-canvas-tools.service.ts:3549-3560` 读 shots→materials，恒空）→ `judgeAuthorityRef` pinned 分支（恒拒）→ 刀3 候选 A（三维 authority 生产者的写入目标同为此死面）→ 总纲六阶段「钉版」环节（流水线空转）。

## 2. 方案候选（拍板项）

### 候选 A：接线复活 Shot/Material 生产者

剧本冻结建 Shot；agent 视频 completed 时 `createFromAgent` + 补写 authority/referenceImages/frameRoles。

- **收益**：刀2/T3/刀3 契约按原设计工作，零形状变更。
- **代价/风险**：① 复活一整层无 UI 消费的死结构（前端 `taskKind==='material'` 分支也是防御性死路径 `useNodeGeneration.ts:237`）；② 同一次生成落 generationRecord + Material 双事实源，漂移治理成本长期化；③ Shot 创建时机无既有语义锚（剧本冻结的 Story 锁定≠分镜拆解），需要造新决策。
- **判定**：违背第一原则「接线优先于新建」的反面（新建生产者喂死面）。**不推荐**，除非刀4 成片渲染确认需要 Shot/Material 时序。

### 候选 B（推荐）：钉版事实源重锚画布节点

把 pin 的存储面从 `Material.metadata.authority[dim].pinnedVersionId` 改锚到**图片节点自身**：`node.data.pinnedVersionId`（latest-wins 单值，latest 验收胜出）。

- **写者**：改造刀2 `PinVersionProjectionService.projectOnAccepted`——gate/anchors 判据逻辑**原样保留**（answered gate + 版本链查证 + URL 锚定），写目标从 material metadata 改为画布节点 data，在写画布事务内完成（`agent-canvas-tools.service.ts:5004-5009` 的 hook 已在事务内；二次 `tx.session.update` 或 hook 前移合并写入由 plan 取证，先例：刀1 投影同事务写 Story 表）。
- **读者（T3 快照）**：authorities 推导源从 `shots→materials→authority` 改为 **generationRecord（type=video, sessionId, completed, metadata.referenceImages）× 版本节点锚定**：每条「视频生成记录 × 引用图片节点」输出 `{dimension, accepted: record.status==='completed', pinned: 节点 data.pinnedVersionId ∈ 该节点版本链且 === 验收时锚定版本}`；material 旧数据命中时继续兼容读取（不删旧面）。
- **oracle 零改动**：`judgeAuthorityRef` 消费的仍是组装方传入的 `{dimension, accepted, pinned}` 布尔行；runtime 侧接口形状不变。
- **收益**：① 零死层复活、零双事实源；② 画布=SSOT（与刀1 精神一致：验收事实挂验收对象本身）；③ pin 写点粒度=节点级，语义诚实（验收时刻该节点版本），维度语义（face/scene/prop）本就无生产者，留给刀3 对齐。
- **代价**：T2 写目标换锚（gate/anchors 逻辑保留，非回滚）；T3 推导源重写 + 输出条目的 `materialId` 字段语义改为引用关系标识（plan 取证填充 `generationRecord.id` 还是视频节点 id）。

### 候选 C：维持现状（诚实 fail-closed）

零成本零风险；但 `judgeAuthorityRef` pinned 分支恒拒、T3 authorities 恒空——总纲六阶段「钉版」环节与验收门 V1 的 pinned 维度**结构性空转**，且刀3 候选 A 落地时仍要面对同一断路面。仅当「钉版环节 V1 不需要真实生效」时合法（与刀3 候选 C 同判据）。

## 3. 核心契约（候选 B 拍板后的关键设计决策）

### 3.1 pin 是节点级事实，不是素材级事实

「用户验收方案时，权威节点当前版本被钉住」——这个事实的主语是**节点+版本**，不是 Material+维度。维度（face/firstFrame/…）是**引用方**（视频生成的帧角色）的属性，两者的正确组合方式是「引用关系 × 节点锚」，而不是把维度复制进节点。这也解释了为什么 Material.authority 把两件事捏在一起在无 Material 世界里不可达。

### 3.2 写者纪律不变（刀2 继承）

钉版事实必须来自**用户确认**（answered gate + `plan_confirm=['execute']` + 无 `__note`），写入前查证 `pinnedVersionId ∈ data.imageVersions`（禁造数）；CAS 语义由「画布写事务本身」承载（同一事务内串行），替代 metadata 串比对。

### 3.3 与刀3 的关系

刀3 候选 A（用户 role 声明 → authority 投影）的写入目标同为此面。本刀若拍板 B，刀3 的 authority 存储语义需同步重锚（face/scene/prop 声明落点跟着走）；两刀共享「节点锚 + 引用关系推导」骨架。

## 4. 实施切分（供 plan 拆 task，拍板后启动）

| Task | 内容 | 面 | 依赖 |
|---|---|---|---|
| T1 | 画布节点 pin 锚契约：`node.data.pinnedVersionId?: string`（latest-wins）+ schema/解析单测（zod 可选字段，旧数据兼容） | `packages/shared/src/canvas` | 拍板 B |
| T2 | 改造 `PinVersionProjectionService`：写目标 material→画布节点（gate/anchors 保留）；事务写法取证（二次 update vs hook 前移）；单测改写 | `apps/server/src/agent` | T1 |
| T3 | T3 快照推导源重写：generationRecord.referenceImages × 节点锚，material 旧面兼容读取；输出条目标识字段取证 | `apps/server/src/agent/agent-canvas-tools.service.ts` | T1 |
| T4 | 端到端复测：真实 UI 验收→节点 pinnedVersionId 落值→T3 authorities 出 pinned=true→oracle 分支可判 | 生产取证 | T1-T3 |

## 5. 验收标准与诚实边界

1. **正向可判**：复测会话（image→精修→video 全链）验收确认后，图片节点 `data.pinnedVersionId` 落值且 ∈ 版本链。
2. **门可判**：T3 快照对含引用关系的会话输出非空 authorities，pinned 条目使 `judgeAuthorityRef` 的 pinned 分支真实可过。
3. **零造数**：无引用关系/无版本链/无 answered gate 时投影 no-op（fail-closed 继承）。
4. **零回滚**：刀2 已合并代码的 gate/anchors 判据逻辑保留复用；Material 层零删除（旧数据兼容），死代码清理另行立项。
5. **诚实边界**：本规格不解决 face/scene/prop 维度来源（刀3 范畴）；不解决 Shot/Material 的产品化（若刀4 需要则另立项）。

## 6. 拍板项（需要用户裁决）

1. **A / B / C 三选一**（本规格推荐 **B**：重锚画布节点）。
2. 若拍板 B：pin 粒度确认——节点级 latest-wins 单值（推荐，最小面）vs 版本条目级标记（`imageVersions[].pinned`，可表达历史多次钉版但增加面）。
3. T3 authorities 输出形状适配在本刀内最小改造（推荐）还是与刀3 合并立项一次到位。

## 7. 自审记录

- 本规格由 2026-12-06 多轮复测的直接生产取证驱动（非推测）：四条断链证据全部可 grep/DB 复现。
- 等价物检索覆盖：死层复活（A）、提案派生（否）、generationRecord 写目标（语义错位）、节点版本链（唯一同构锚）、现契约位置（死面）。generationRecord 仅作 T3 推导源不作写目标，避免把验收事实写进生成记录。
- 风险自审：候选 B 的 T3 重写是最大改动面（`agent-canvas-tools.service.ts` 快照段 + 单测），但接口形状不变、runtime 零改动，风险有界。
- 与既有拍板不冲突：刀2 拍板「确认卡验收投影 pinnedVersionId」的本意在本规格下完整保留，仅存储锚从死面换到活面。
