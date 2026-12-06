# 短剧工业流水线规格 — 剧集版 Git 工作流（从剧本到成片的可版本化创作流水线）

- **状态**：设计稿·待评审（docs-only；**未改产品代码 / 未推 PR / 未部署**；本地 worktree 已提交，停在用户审阅 gate，用户明确要求「待规格梳理清晰后再逐步动刀」）
- **定位**：**独立立项的总纲级规格**。回答用户的核心问题「短剧流水线应该如何构建？哪些地方做版本管理、哪些做 harness、哪些做业务流程？」。不修订冻结路标 `2026-11-11-task-planning-engineering-roadmap-design.md` v1.3，不回写 `2026-12-03-creative-harness-evidence-failclosed-design.md` 正文；本规格把此前两份「拍板项规格」（版本钉住生产者 / face-scene-prop 维度来源）**重新定位为流水线的门④/门③写者**，而非孤立字段问题。
- **触发依据**：用户 2026-12-05 明确提出「以上都和我的预期不一样」——此前对话把两个拍板项当作孤立字段写者，用户真实诉求是先回答**短剧流水线整体的工业化管理方式**，字段问题只是其中一个齿轮。
- **取证基准**：真实 master `03631232b48f4b7cf71e7d7a4b38e058d94ffda6`（#1063，`gh api` 于 2026-12-05 14:37 取得）；规格 worktree 由该 master tarball 建立（本地主工作树 HEAD 停在旧基线 `99a71371` 且有用户其他任务未提交改动，故**不取工作树代码**）。
- **判据口径**：判「不存在 / 零命中」一律 `grep -E` + 已知词反向对照（AGENTS.md 第一原则判据 1，见 §0）；所有代码事实绑定 master `03631232`，不写恒真断言。
- **前置**：`AGENTS.md`（第一原则 :67–86）、`docs/agent/{delivery,docs,architecture}.md`、`2026-11-15-d1-creative-asset-contract-design.md` 附录 D.7、`2026-12-03-creative-harness-evidence-failclosed-design.md`、`2026-12-04-pinned-version-producer-contract-design.md`、`2026-12-04-authority-dimension-source-contract-design.md`。

---

## 0. 第一原则与等价物检索结论表（AGENTS.md:83–86 强制）

**任何新增判据 / 工具 / 数据字段 / 引擎，立项前必须先回答三条，缺一即驳回**：①等价物检索 ②接线优先于新建 ③禁造数 / 禁自报。本规格每一条动作先过这三判据。

| 候选命题（可能重复造轮子处） | 等价物（master `03631232`，给锚点） | 结论 | 依据 |
|---|---|---|---|
| 建「短剧工作流引擎 / 模板库」串六阶段 | `propose-plan.ts:31-44` + `todo.ts:66-106`（`propose_plan` 写清单+等确认、`todo_write` 状态机）；`task-decomposition/SKILL.md:24-56` 已有 ≥3 子目标先 plan 规范 | **驳回新建**；用现成软编排，阶段状态落 text 节点+边 | §4.2；`recipeCatalog.ts:40-42` 的 `matchPlatformRecipes` 是空实现、`prompt-registry.fallback.ts:26` 规则 14 明确声明无模板能力 |
| 建 `Episode` / `Scene` Prisma model | `Story` 已有 `episodeCount/contentHash/lockedAt/lockedVersion`（`schema.prisma:331-336`）；`NodeType = image\|video\|audio\|text`（`shared/index.ts:10`），`group`/`shot`/`prompt` 已下线（`agentContract.ts:46-53`） | **驳回新表**；EP 用 text 节点+边表达，复用 `episodeCount` | §5.1；建表需 migration+新端点，违反接线优先 |
| 新造版本号字段做钉住 | `ImageVersionEntry.id`（`imageVersions.ts:5-13`，UUID）；`pinnedVersion`(int)、`Shot.pinnedAssetId`、`Story.lockedVersion` 均已存在 | **零新增字段**；统一到既有字符串 `versionId`，int 版本废弃不删 | §5.2；`UserAsset` 无 version 列（`schema.prisma:112-125`），int 版本号在数据面无对应物 |
| 新造 harness 门引擎 | `asset-oracle.ts:9/26/46` 三 judge 已是确定性纯函数、空证据 fail-closed | **驳回新建**；补事实源让既有门可判 | §5.3；不引入 VLM 相似度硬门（历史规格已驳回） |
| 用 VLM / face embedding 打一致性分 | 生成时条件注入已有：`buildVideoReferenceBundle` + `mergeRefsToPrompt('verbatim')` + `first_last_frame` | **维持否决**；身份靠生成时注入，不靠事后打分 | `2026-12-03-creative-harness-evidence-failclosed-design.md` §4.1 C-4 |
| 新增「全能参考」VideoMode | `VideoGenerationMode` 4 值闭集（`videoGeneration/types.ts:8-12`）；`omni_reference_task_type` 已在 `6435f623` 合入为上游参数（非第五模式） | **不新增模式**；`reference_to_video` + `first_last_frame` 已覆盖可落地形态 | §5.4；网关分组未开通，不承诺真实全能参考出片 |
| 从模型自报数字派生 `dialogueChars` | 剧本/分镜已是结构化 text 节点（`data.content` / `data.prompt`，`nodeRefs.ts:62-83`） | **禁自报**；从 text 节点确定性派生，不采信模型输出数字 | §5.3；#815 教训：prompt 是生成指令不是事实 |
| 为每个确认卡新建 `feedback`/`revise` 工具或端点 | `propose-plan.ts:20-29` 已把自由输入解析成 `feedback` 并由 `:159-171` 的 tool_result 要求「修改步骤后再次 propose_plan」；`AgentSideRail.vue:1869-1900` 已有「pending 期间普通消息即 answer」；`canvas-write.ts:740-763` 已有 decline+note 的「等用户消息后再改」防抢跑语义 | **驳回新建**；复用这三条通道，只补三处断点（§3.6） | §3.6；`revise` / `topo_revise` 仅见于历史设计稿，代码中零实现 |
| 引入结构化 patch / JSON Patch 作为修改意见载荷 | `AnswerPendingDto.answers: Record<string,string[]>`（`agent.controller.ts:211-213`）、`PendingResolution {status,answers?,note?}`（`pending-registry.ts:16-17`）、`PlanDecision` 5 值闭集（`plan-gate.ts:14-22`） | **V1 不做**；自然语言意见走 `answers`/`note`，字段级局部修改由刀 2/3 的钉版与 role 契约承载 | §3.6；新增 patch schema 会动端点契约与事件面，零等价物可接 |

---

## 1. 原始需求（用户原话，逐字纳入）

> 我理解以上都和我的预期不一样，我期望针对短剧这条工业流水线，期望对比 coding agent 的工业流水线来实现类似的版本化管理。比如先出规格说明书（agent 写短剧的剧本，用户确认后写入文本节点）->代码实现（agent 通过对剧本进行解析，拆分出每一集，EP01，EP02....
> 以 EP01 为例，agent 可以逐集从剧本 EP01 里面拆解出角色、场景、道具，分别写入图片节点,分镜提示词写入文本节点，然后通过提议卡片生成对应的图片和文本节点分别生成角色图、场景图、道具图、分镜提示词文本。分镜视频节点是引用场景图，角色图，道具图，分镜提示词节点作为上游节点，按全能参考模式/首尾帧方式生成分镜视频，分镜视频合成为 EP01 一集。最终画布上的上线的产物就是视频。）
> 这个流水线应该如何构建？以及那些地方需要做版本管理，哪些地方需要做harness，哪些地方需要设计业务流程，请你作为顶尖的产品经理和架构师，基于行业最佳实践和重复吃满上游能力的原则，给我建议方案

用户随后要求：

> 请你把以上对我的需求的理解和类比coding流水线的整体内容形成规格，包括我的原始需求，以及你的需求分析都写到规格，通过对需求的拆解都一并纳入规格：「给画布装一套「剧集版的 Git 工作流」——代码世界里 PRD→commit→lock 文件→CI→review→build→release，对应到短剧就是剧本→资产→钉版→门→确认卡→生成→成片……」，待规格梳理清晰后再逐步动刀。

用户随后就审核机制追加两条要求（逐字纳入）：

> 6个节点的审核是否可以都由agent自主完成审核？

> 好，以上的审核及确认环节，都需要支持用户对话 answer回复和提出修改意见。

第二条是对第一条的收敛：不追求「六节点无人值守」，而是要求**六个审核点都能用对话方式回答，并且能带着修改意见回给 agent 迭代**。这两条分别落到 §3.5（自主性边界与预填/分级授权）与 §3.6（对话式审核回路）。

---

## 2. 需求分析与拆解

### 2.1 用户真实诉求

用户要的**不是**再补几个字段写者，而是先回答**整个短剧流水线如何像 coding agent 那样工业化管理**。此前对话把「版本钉住生产者」「face/scene/prop 维度来源」当作孤立字段问题拍板，用户认为「和我的预期不一样」——因为它们只有在流水线的上下文里才有意义：它们是门④和门③的写者，没有确认卡写事实，质量门永远判不出结果。

### 2.2 核心类比：把画布当成一座 Git 仓库来运营

**这是本规格的主轴**。代码世界的工业流水线本质是「不可变制品 + 显式引用 + 分层验证 + 冻结发布点」；映射到短剧：

| 代码世界 | 短剧流水线 | 本项目现成物 | 缺口 |
|---|---|---|---|
| PRD / issue | 剧本（冻结的规格） | `drama-script-writing` skill、`Story.lockedVersion` 列 | 列存在无写者 |
| commit + SHA | 资产版本 | `imageVersions` 链（含 `parentVersionId`） | append/revert 是死代码，没接线 |
| lock 文件钉依赖 | 引用钉版 | `Shot.pinnedAssetId`、`pinnedVersion` 字段 | 两个字段都无写者 |
| CI gate | 资产质量门 | `asset-oracle` 三 judge（已 fail-closed） | 事实源没生产，门恒拒 |
| code review | 确认卡 | `propose_plan` / `propose_generation` + answers | 六个卡点未串成阶段机 |
| build artifact | 分镜视频 | `GenerationRecord`、`video-timeline` render | 渲染开关默认关 |
| release tag | 成片 EP01 | `videoTimeline.version` + 渲染记录 | 无 EP 级发布入口 |

### 2.3 用户描述的六阶段流程（拆解为可落地的阶段机）

| 阶段 | 用户描述 | 画布载体 | 阶段出口确认卡 |
|---|---|---|---|
| ① 剧本 Spec | agent 写短剧剧本，用户确认后写入文本节点 | text 节点（`drama-script-writing`） | **确认① 冻结剧本** |
| ② 拆集 | agent 解析剧本，拆 EP01/EP02… | text 节点+边（EP 容器） | **确认② 拆集方案** |
| ③ 资产清单 | 从 EP01 拆角色/场景/道具写图片节点，分镜提示词写文本节点 | image/text 节点 + `SidebarAttachment.role` | **确认③ 映射与角色标注** |
| ④ 资产生成 | 提议卡片生成角色图/场景图/道具图、分镜提示词文本 | `propose_generation` → run_* | **确认④ 验收并钉版本** |
| ⑤ 分镜视频 | 引用场景图/角色图/道具图/分镜提示词作上游，全能参考/首尾帧生成 | video 节点（边+refOrder） | **确认⑤ 分镜验收** |
| ⑥ 成片 | 分镜视频合成为 EP01，画布最终产物是视频 | `video-timeline` render | 发布上线（可再确认） |

**关键设计判断**：每个阶段结束必须过一张确认卡，确认即冻结上一阶段产物——这是 code review 的类比，也是「不可变历史」的落点。阶段状态不建新表，落在 text 节点 + 边上。

### 2.4 家底盘点（吃满上游，避免重复造轮子）

| 流水线段 | 现成能力（接线即可） | 真实缺口 |
|---|---|---|
| 剧本 | 7 个短剧 skill（`drama-script-writing`/`drama-storyboard`/`drama-character-design`/`drama-scene-worldview`/`drama-motion-video`/`drama-audio-design`/`drama-qc-review`）、`propose_plan`+`todo` 软编排 | 剧本冻结无写者（`Story.lockedVersion` 列存在但没人写） |
| 拆集 | text 节点 + 边、`episodeCount` 字段 | **没有 EP 实体**，Story 与 Shot 平行挂 Session（`schema.prisma:354-357`） |
| 资产 | 图片生成、`applyAssetToNode`、素材节点、`SidebarAttachment` | role 只有 `product/model`（`sidebarAttachments.ts:5`），没有 face/scene/prop |
| 分镜视频 | 4 种模式（含首尾帧）、`assetContract` 权威维度 5 维 | `pinnedVersion` 无写者；分镜视频无版本链 |
| 成片 | `video-timeline` create/edit/render + editly worker（`video-timeline.service.ts:57-205`） | 渲染开关默认 `false`（`Dockerfile.api:94`），worker 默认不启动 |

**结论**：方案主轴不是「新建引擎」，而是「**补三个写者 + 一个 EP 容器 + 打开一个开关**」。

### 2.5 审核回路需求拆解（本轮追加）

用户要求六个审核/确认环节都支持「对话 answer 回复 + 提出修改意见」。落到 §2.3 的六个卡点，它们并非同一种卡：

| 卡点 | 现有卡型 | 等待态呈现 | 对话 answer 现状 | 修改意见现状 |
|---|---|---|---|---|
| ① 冻结剧本 | `propose_plan` / `ask_user` | `question` part | 已支持（普通消息自动转 answer，`AgentSideRail.vue:1869-1900`） | 已支持：`refine`/自由输入 → `feedback` → tool_result 要求重提（`propose-plan.ts:20-29,159-171`） |
| ② 拆集方案 | `propose_plan` | `question` part | 同上 | 同上 |
| ③ 角色/场景/道具标注 | `ask_user`（多问题） | `question` part | 同上（首题填充） | 部分：`AskUserCard.vue`「其他」自由文本；无字段级 patch |
| ④ 验收并钉版本 | `propose_generation` / `ask_user` | **`proposal` part** | **不支持**（前端路由只认 `question` part） | **不支持**：无 refine 分支，只有 approve/decline/timeout（`canvas-write.ts:737-772`） |
| ⑤ 分镜视频验收 | `propose_generation` | **`proposal` part** | **不支持**（同上） | **不支持**（同上）；批注 note 在正常 `/answers` 路径被剥 |
| ⑥ 成片发布 | `propose_plan` / `ask_user` | `question` part | 已支持 | 已支持（同 ①/②） |

**因此本轮要求的真实工作量不是「建一个反馈系统」，而是把 ④⑤ 两个 `propose_generation` 卡点的对话回复与意见回流通，并把已有的 `note` 链路接通。** ①② ③ ⑥ 基本是现成能力接线。

---

## 3. 四条设计主线

### 3.1 业务流程（优先做）——把六阶段做成阶段机

每个阶段结束必须过一张确认卡，确认即冻结上一阶段产物（code review 类比）。

**明确不做 workflow 引擎**：`recipeCatalog.ts:40-42` 的 `matchPlatformRecipes` 是空实现（永远返回空数组）；`apps/server/src/agent/pi-runtime/prompt-registry.fallback.ts:26` 规则 14 明确声明「无工作流模板能力（无库/匹配/实例化/存为）：如实说明并用节点+连线替代，禁虚构名」；服务端 recipe 端点前端零调用、agent 不可达。用现成的 `propose_plan` + `todo_write` 软编排即可，阶段状态落在 text 节点 + 边上。

### 3.2 版本管理——统一到一个标识，别让三套并存

当前三套互不相通的版本：`imageVersions`（字符串 UUID 链）、`pinnedVersion`（int）、`Shot.version`（Prisma 列）。`pinnedVersion(int)` 与 UUID 链语义错配，在数据面没有对应物（`UserAsset` 无 version 列）。

**建议**：统一用字符串 `versionId` 做钉住标识，int 版本废弃不删（保留兼容、避免动历史规格文本）；
- 剧本冻结走 `Story.lockedVersion` + `lockedAt` + `contentHash`
- 资产版本把死代码 `appendEditVersion` / `revertImageVersion`（`imageVersions.ts:57/76`）接上
- 引用钉版由确认④投影到 `Shot.pinnedAssetId` + `assetContract.pinnedVersion`

### 3.3 Harness——别新造门，补事实源

三 judge（`judgeIdClosure` / `judgeAuthorityRef` / `judgeDurationBudget`，`asset-oracle.ts:9/26/46`）已是确定性纯函数且空证据硬拒，问题只是没数据可判（`insufficient_registry` / `insufficient_authority` / `insufficient_rows`）。

- 门③（角色权威脸）的事实源来自确认③写的 role 标注 → 让 `AUTHORITY_DIMENSIONS`（`assetContract.ts:40`）的 face/scene/prop 三维可判
- 门④（钉版）来自确认④写的 versionId → 让 `judgeAuthorityRef` 的 `!pinned` 分支不再恒拒
- 门⑤（时长预算）的 `dialogueChars` 应从分镜 text 节点确定性派生——**这不是造数，是从已存在的结构化文本读取**（`nodeRefs.ts:62-83` 的 text 取 `data.content` / `data.prompt`）

**明确不做 VLM 打分硬门**：行业共识（Anthropic/Codex/一手源）与项目历史规格均驳回相似度阈值硬门，身份靠生成时 `mergeRefsToPrompt('verbatim')` 注入。

### 3.4 边界——两件事现在做不到，必须如实说

1. **「全能参考模式」**：主线 `VideoGenerationMode` 是 4 值闭集（`text_to_video`/`image_to_video`/`first_last_frame`/`reference_to_video`），`reference_to_video` 仅官方 MiniMax H3 支持多模态参考。Seedance 2.5 的 `omni_reference_task_type` 虽已在 `6435f623` 合入为上游参数，但**网关分组未开通**，真实出片待上游——现阶段能落地的是「首尾帧 + 多图入 prompt」，不能承诺全能参考。
2. **成片渲染**：`VIDEO_TIMELINE_RENDER_ENABLED=false`（`Dockerfile.api:94`）且 worker 默认不启动，要开需扩容授权。

### 3.5 六节点审核的自主性边界——预填 + 分级授权，不做「全自主开关」

**结论：不能六节点全自主，但可自主的远多于人工。** 系统已有「授权自动生成」机制（`apps/server/src/agent/generation-approval.ts:8-11` 三层合取；`2026-11-22-generation-auto-approve-gate-design.md`），它明确只覆盖**生成动作**，不覆盖承诺与主观质量判断：

| 卡点 | 审核性质 | 能否 agent 自主 | 人的最小动作 |
|---|---|---|---|
| ① 冻结剧本 | 结构 + 用户意图（PRD 冻结） | 技术上能（text 免确认），**但应保留人确认** | 确认一次；否则后续全建立在未经认可的规格上 |
| ② 拆集方案 | 结构性（集数/每集梗概完整） | **能**：确定性 judge 可判 | 无需逐项审，异常时提意见 |
| ③ 角色/场景/道具标注 | 事实标注（I1=角色脸） | **不能自主定稿** | agent 预填建议，人只纠错 |
| ④ 验收并钉版本 | 「就用这一版」的不可逆承诺 | **不能** | 人点一次「就用这版」；agent 自报等于自发证 |
| ⑤ 分镜视频验收 | 画面质量/角色一致性 | **不能** | 人看片确认；不做 VLM 打分硬门（§3.3） |
| ⑥ 成片发布 | release 签字 | **不能** | 人签，同 coding agent 的 merge 权限 |

与现有 tier 对齐（`generation-approval.ts:34-38`）：`text` 默认免确认；`image/audio` 用户可授权自动；`video` 仅系统 `auto_all` 可放开（成本放大）；`missing_refs`/配额/生成中硬门禁任何模式 fail-closed。**不新增「六节点全自主」开关**——它会把承诺类节点变成 agent 自报，破坏「指代 ≠ 授权」与 user-owned 写权限两条原生纪律。用「agent 预填 + 分级授权 + 人只做③④⑥纠错/签字」把人的打断从 6 次降到 1–2 次。

### 3.6 对话式审核回路——支持 answer 回复与修改意见（本轮新增主线）

**三条可复用通道（吃满上游）**：

1. `propose_plan` 的 `refine` + `allowOther` 自由文本 → `parsePlanAnswer`（`propose-plan.ts:20-29`）解析为 `feedback` → tool_result 明确「修改步骤后再次 propose_plan」（`:159-171`）。这是唯一已在生产运行的「意见 → 迭代重提」闭环。
2. 前端「pending 期间普通消息即 answer」路由（`AgentSideRail.vue:1869-1900`）：把自由文本填进首个未答问题；卡已结算则降级为普通新轮。单一真相来自时间线 `question` part。
3. 批注 decline + `note` 的防抢跑语义：`canvas-write.ts:740-763` 提示模型「带意见的批注正从对话发来，等用户消息后再改提示词并重新提议，不要盲目重试」。

**三处必须接通的断点**：

- **note 被静默剥离**：前端已发（`agentAnswers.ts:33,77`）、runtime 已消费（`app.ts:542-544` → `pending-registry.ts:259-266`），但 Nest `AnswerPendingDto` 无 `note` 字段（`agent.controller.ts:203-224`），`ValidationPipe({whitelist:true})`（`main.ts:31`）将其剥掉，service 也不转发（`agent.service.ts:2334-2352`）。修法：DTO 加 `@IsOptional @IsString note?: string` + service 透传——**零新字段**（字段在前端与 runtime 已存在），纯接线。
- **`propose_generation` 无反馈分支**：`canvas-write.ts:737-772` 的未确认分支只有 `timeout/aborted/stale_status`；需把「带意见的 answer」结算为 `{status:'answered', note}`，并在 tool_result 中带出意见与「下一轮重新提议」指令，与 `plan` 的 refine 语义对齐。**不新增端点、不新增第三态到 `PlanDecision`**（那是 plan 门的 5 值闭集）。
- **`proposal` part 无对话 answer 路由**：④⑤ 的等待态是 `proposal` part（`turnTimeline.ts:157-167`），`sendMessage` 只检查 `pendingQuestion`，用户在④⑤卡点直接发消息会走 `streamConversation` → 409 → steer/followUp，不会被当作 answer。修法：把同一「pending 期自由文本即 answer」规则扩展到 `pendingProposal`（复用 `submitAnswers`，不新建消息类型）。

**统一的三种回复形态**（六个卡点语义一致）：

| 形态 | 用户动作 | 载荷 | agent 侧语义 | 门状态 |
|---|---|---|---|---|
| 同意 | 点确认 / 回「可以」 | `answers:{}` 或 `plan_confirm:['execute']` | 冻结阶段产物、推进下一阶段 | `execute` 解锁 plan-gate；生成门结算 `answered` |
| 带修改意见 | 选「调整/其他」或**直接对话输入意见** | `answers:{[qid]:['<意见>']}` 或 `note` | 解析为 `feedback` 写进 tool_result；**下一轮**重新提议同一卡点 | plan-gate 保持 pending；生成门结算为带意见答复 |
| 驳回 | 点取消 / 带批注取消 | `decision:'decline'`, `note` | tool_result 提示等用户消息后再改，不盲目重试 | 结算 `aborted`；不解锁任何门 |

**四条不变量（不可为「支持修改意见」而放宽）**：

1. **意见 ≠ 授权**：feedback 本身不解锁 `plan-gate`（`plan-gate.ts:54-62` 只有 `execute` 解锁）与 generation gate；必须 agent 新轮重新 propose 并由人再确认。
2. **原文落服务端事实**：意见必须存进 `PendingInterruption.answerJson`（`schema.prisma:488-504`）并可由 `GET /api/agent/threads/:threadId/state` 查回，不能只留在模型上下文里。
3. **同轮重提仍拦**：`propose-gate.ts:70-76` 的三臂拦截（latch/pending/SSOT）保留——它是防生成风暴的硬门；迭代重提走新轮，不放宽同轮。
4. **V1 不造新载荷/新事件**：不引入 patch schema、不新建 feedback 工具、`AgentEvent` 不新增事件类型；取证用现成的 `waiting_user{status:'resolved', reason}` + `answerJson` + tool_result 文本（feedback 在事件层不可见是既有事实，不靠它做硬判据）。

---

## 4. 分刀落地（按风险递增；本规格不实施任何一刀）

| 刀 | 主题 | 改动性质 | 依赖拍板 |
|---|---|---|---|
| **刀 1** | 流程骨架：EP 容器（text 节点+边）+ 串六个确认卡 + 剧本冻结写者 | 纯接线、零 schema 变更 | 否（可先做） |
| **刀 2** | 版本统一：接线 `imageVersions`，统一字符串 versionId，补引用钉版写者 | 字段语义收敛 + 写者 | **是**（versionId 方案） |
| **刀 3** | 事实源：扩展 role 枚举、authority 三维生产、`dialogueChars` 派生 | 契约扩展 + 派生逻辑 | **是**（role 枚举扩展） |
| **刀 4** | 成片：开渲染开关 + 启动 worker + EP01 级成片入口 | 部署形态变更 | **是**（扩容授权） |

> **刀2 状态回填（2026-12-06，仅此一刀）**：刀2 已在本地分支 `feat/series-knife2-version` 完成 T1–T4（版本统一 + 引用钉版写者），**未推 PR / 未合并 / 未部署**；实施契约见 `2026-12-06-series-knife2-version-unification-design.md` 与 `2026-12-06-series-knife2-version-unification.md`。上表保留立项时原文，不回写历史正文。

### 4.1 刀 1 详细范围（建议优先，唯一不需要拍板即可动的一刀）

- EP 容器：`text` 节点 + 边表达 EP01/EP02，复用 `Story.episodeCount`，**不建 Episode 表**
- 六确认卡：复用 `propose_plan` / `propose_generation` / `ask_user`，卡点走 `POST sessions/:id/answers`
- 剧本冻结写者：确认①通过时写 `Story.lockedVersion / lockedAt / contentHash`
- **审核回路接线（批次 A 已实施：`2026-12-05-series-git-workflow-knife1-review-loop.md` 计划，三个提交＝note 透传／revise 结算／对话路由，见本 PR；仍零 schema 变更）**：
  1. ✅ `AnswerPendingDto` 加 `note?` 装饰 + `answerPiPending` 透传（前端/runtime 已支持，只补服务端断裂）；意见原文落 `PendingInterruption.answerJson.__note`；
  2. ✅ `propose_generation` 的带意见 answer 结算为 `confirmed:false / reason:'revise' / feedback`，tool_result 带「下一轮重新提议、本轮不执行 run_*」指令（**意见 ≠ 授权**）；无 note 的 answered 仍 `confirmed:true`；
  3. ✅ 前端 pending 对话路由从 `question` part 扩到 `proposal` part（question 优先），④⑤ 可直接对话回复；
  4. ⏸ 预填策略：③ 预填 role 建议、④ 预填推荐版本，人只纠错/点卯（§3.5）——依赖刀 3 的 role 契约与刀 2 的版本链，未随批次 A 落地。
- **剧本冻结写者（批次 B，待拍板）**：`StoriesService` 只有 `create/findOne`（`stories.service.ts:15-52`），`propose_plan` 的 `execute` 是通用确认，无法确定性识别「这是剧本冻结确认」；触发点与 Story 关联方式须先定契约，另立计划（不在批次 A）。EP 容器用 text 节点+边表达是 agent 用现有工具的流程约定，无需产品代码改动。
- 验收：批次 A 已覆盖「六卡点均可用对话 answer 与带意见回复」（§5.6）；批次 B 完成后才可验收「每阶段产物可溯源到上一阶段确认事实」的剧本段。

### 4.2 刀 2/3 与既有拍板项的关系

`2026-12-04-pinned-version-producer-contract-design.md`（版本钉住生产者）= 刀 2 的核心写者设计；
`2026-12-04-authority-dimension-source-contract-design.md`（face/scene/prop 维度来源）= 刀 3 的 role 契约设计。
二者不再是孤立字段拍板，而是流水线阶段机里的确认④/确认③产物。

---

## 5. 验收标准与诚实边界

1. **可构建性**：六阶段均可在画布上以既有的 image/video/audio/text 四类节点 + 边表达，无需新增节点类型或 Prisma model。
2. **零重复造轮子**：改动清单不得出现新增 workflow 引擎、Episode 表、第五种 VideoMode、VLM 硬门。
3. **事实可追溯**：每个确认卡通过都产生可查询的服务端事实（节点 `data` / `Story` 列 / `GenerationRecord`），不依赖模型自报。
4. **门可判**：刀 2/3 完成后，三 judge 在真实生产数据上不再恒拒（`authorityRef` 的 pinned 分支、`durationBudget` 的 dialogueChars 分支有真实事实）。
5. **诚实边界**：全能参考与成片渲染能力按 §3.4 如实表述，不承诺上游未开通的能力。
6. **对话式审核回路**：六个卡点均可通过普通对话消息 answer；带意见回复原文落 `PendingInterruption.answerJson` 且 `waiting_user` 事件可见结算；agent 在**新轮**重提（同轮重提仍被 `propose-gate` 拦）；③④⑤ 的人工最小动作符合 §3.5 边界。
7. **零新增审核设施**：不得新增 feedback/revise 工具、`/answers` 之外的端点、`AgentEvent` 新类型或 patch schema；`note` 是既有字段穿透（§3.6）。

**不宣告 ALL_PASS**：本规格为设计稿，刀 1–4 均未实施；harness 门在未补事实源前保持诚实 fail-closed 是正确行为而非缺陷。

---

## 6. 拍板项（待用户裁决后才推进刀 2/3/4）

1. **刀 1 是否先开工**（我的建议：先做，纯接线零 schema 变更，能把流水线真正跑起来验证）。
2. **版本统一方案**（我的建议：统一字符串 `versionId`，废弃 int 版本但保留兼容）。
3. **role 枚举扩展**（我的建议：扩展 `SidebarAttachment.role` 加 face/scene/prop，作为确认③的唯一事实源）。
4. **成片开关与扩容**（我的建议：等刀 1–3 跑通、短剧线对成片有硬性验收需求时再开）。

**本轮追加的审核回路要求不构成新拍板项**：用户已明确「六个审核点都要支持对话 answer 与修改意见」，落点是刀 1 内三条通道接线 + 一条预填策略（§4.1）；「是否全自主」已由 §3.5 收敛为「预填 + 分级授权」，无需另开开关供裁决。

**批次 B 新增拍板项**：剧本冻结写者的触发方式——① agent 在 `propose_plan` 通过后显式调用冻结工具（需新工具+skill 引导），或 ② 服务端在剧本 text 节点写点按 Story 关联自动投影（需确定性识别规则）。两者都动契约，须拍板后另立计划；批次 A 不动此写者。

---

## 7. 自审记录

- **第一原则**：§0 逐项检索等价物，9 个候选命题全部判为「接线/驳回/不做」，零新表、零新引擎、零新字段；本轮新增的两行明确驳回「feedback 工具」与「patch schema」。
- **需求覆盖**：用户原始需求（§1 逐字）、六阶段拆解（§2.3）、「哪些做版本管理/harness/业务流程」三问（§3 三条主线）、coding 流水线对标（§2.2）、四刀落地（§4）全部纳入；本轮追加的「六节点能否全自主」（§3.5）与「对话 answer + 修改意见」（§2.5/§3.6/§4.1/§5.6）逐字纳入并给出接线落点。
- **事实纪律**：所有「不存在」判断（EP 实体、写者、网关、模板引擎）均给 master `03631232` 锚点 + 已知词反向对照；生产能力的两处边界（§3.4）如实标注，不造数、不承诺。
- **未决**：刀 1–4 均未实施；四个拍板项待裁决；本规格未推 PR、未部署。

---

## 8. 一手来源索引（master `03631232`）

- `AGENTS.md:67-86` 第一原则
- `packages/shared/src/index.ts:10`、`agentContract.ts:46-53` 节点类型
- `apps/server/prisma/schema.prisma:322-381` Story/Shot/Material；`:112-125` UserAsset
- `packages/shared/src/canvas/imageVersions.ts:5-13/57/76` 版本链与死代码
- `packages/shared/src/canvas/assetContract.ts:11-48` 资产契约与权威维度
- `services/pi-runtime/src/tools/asset-oracle.ts:9/26/46` 三 judge
- `packages/shared/src/videoGeneration/types.ts:8-12` VideoMode
- `packages/shared/src/sidebarAttachments.ts:5/16` role 枚举
- `packages/shared/src/canvas/recipeCatalog.ts:40-42` recipe 空实现
- `apps/server/src/agent/pi-runtime/prompt-registry.fallback.ts:26` 规则 14 无工作流模板能力
- `deploy/docker/Dockerfile.api:94` 渲染开关
- `services/pi-runtime/src/tools/propose-plan.ts:31-44`、`todo.ts:66-106` 软编排
- `skills/drama-*` 7 个短剧 skill
- **审核回路（本轮新增取证锚点）**：`services/pi-runtime/src/tools/propose-plan.ts:20-29/159-171` 自由文本→feedback→重提；`apps/web/src/components/agent/AgentSideRail.vue:1869-1900` pending 消息即 answer；`apps/web/src/utils/agentAnswers.ts:33,77` note 发送；`apps/server/src/agent/agent.controller.ts:203-224` DTO 缺 note；`apps/server/src/agent/agent.service.ts:2334-2352` 不透传；`apps/server/src/main.ts:31` whitelist；`services/pi-runtime/src/app.ts:542-544` note 消费；`services/pi-runtime/src/pending-registry.ts:259-266` decline note；`services/pi-runtime/src/tools/canvas-write.ts:737-772` propose_generation 三态；`apps/web/src/components/agent/turnTimeline.ts:157-167` proposal part；`services/pi-runtime/src/gate/propose-gate.ts:70-76` 同轮重提拦截；`services/pi-runtime/src/gate/plan-gate.ts:54-62` execute 唯一解锁；`apps/server/src/agent/generation-approval.ts:8-11/34-38` 授权分层；`apps/server/prisma/schema.prisma:488-504` `PendingInterruption.answerJson`
