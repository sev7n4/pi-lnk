# 立项评估：Character Bible / Location Bible 资产层（战略决策 B 项）

日期：2026-12-07
状态：**B-0 等价物接线已落地（skill 文案 + 静态门禁，待 PR/部署）；B-1 平台立项条件未触发、当前不启动**——用户 2026-12-07 拍板「A→B」，本文 = B；A = `2026-12-07-longshot-default-and-ref-duty-design.md`
基线：权威 HEAD `2a48d981`（本地 worktree `470f32ef` 树 sha `5451592d` 一致）
关联：A 项本规格、B-1 `2026-12-07-multi-beat-long-shot-design.md`、B-2 `2026-12-07-multi-role-voice-design.md`

> 本文回答一个问题：用户战略判断中「角色一致性/场景一致性是质量竞争核心」是否值得**新立项 Character/Location Bible 资产层**？
> 结论先行：**目标成立，但「新建资产层」在当前不成立——等价物已分散存在，缺的是聚合与强制引用纪律。建议不新立项平台能力，改走零成本的 skill/memory 接线（B-0）；只有在真实出片 QC 暴露缺口时再升级为平台立项（B-1，附触发条件）。**

## 1. 诉求来源（战略讨论原文归纳）

> 「视频质量比拼的核心是角色一致性、场景一致性、多角色参考、多音色参考——高质量分镜提示词 + 参考准确性。
> 角色图指定人物定妆图、通过参考引用指定清楚。行业最佳实践是多 beat 分段 + 精确参考。」

代理战略裁决的硬约束：项目最大的空白是 **Character Bible / Location Bible 资产层**（一致性竞争核心），需「单独评估投入产出」。

## 2. 第一原则：等价物检索结论表（决定性）

| # | 候选新增物 | 检索到的等价物（回代码核实，权威树） | 结论 |
|---|---|---|---|
| 1 | Character Bible 资产（角色身份卡：定妆图 + 音色 + 性格） | **分散存在且已接线**：①`memory-scope-classify.ts:38` 已把「角色设定/角色档案/角色 bible/主角/配角」分类为 canvas scope，`agent-memory.service` 可跨节点检索；②`character-turnaround` prompt-mode（`packages/agent/src/prompt-modes/modes/character-turnaround.ts`）能出「角色设定图/定妆参考图/多视图」；③audio skill 角色→voice/`profile_id` 表（B-2 已上线）；④storyboard §阶段五「同一角色多镜复用同一张基准图」 | **不新建资产表**。Bible 的四个字段（身份图/音色/性格/复用纪律）都有等价物，缺的是**聚合视图 + 强制引用**，不是存储 |
| 2 | Location Bible 资产（场景定场图） | **已存在**：storyboard §阶段五「场景还原镜头必挂定场图」「连续性参考：场景定场图」；`Shot.pinnedAssetId` + `UserAsset(kind=image)` + `derivedFrom` 资产快照（`agent-canvas-tools.service.ts:3791`）；定妆/定场图可作视频 `referenceImages` | **不新建**。定场图复用现有 UserAsset + ref 接线，Bible 只需引用它 |
| 3 | 一致性链 / 多视图身份锁 | **已有完整立项与实现**：`2026-07-25-agent-consistency-chains-design.md`（产品链 + 模特链 + 3 视频节点，manifest `chain`/`role`，出图前同链 ref）；`2026-08-05-turnaround-image-pipeline-design.md`（多视图二段式出图，已开发）；`2026-10-21-multi-device-consistency-design.md`（多设备一致性） | **不重造**。身份一致性链是平台既有能力，Bible 只编排、不重实现 |
| 4 | 引用槽位 + 提示词指代纪律 | **已上线**：`2026-12-01-reference-slot-prompt-design.md`（refKey `T1/I1/V1/A1` 升级为跨 skill 规范 + 机器门禁 `videoPromptSlotContract.ts`），A 项刚补「一图一职责 + 保留/忽略 + anchor phrase 逐 beat 复制」 | **不重造**。A-2 已把「精确引用职责」写进 skill，Bible 缺的是让 agent 从 Bible 取 anchor phrase |
| 5 | 资产契约 / 可执行判定 | **已有立项**：`2026-11-15-d1-creative-asset-contract-design.md`（D-1 创作资产契约与判定层） | **接线，不新建**。Bible 若需判定层，复用 D-1 契约而非另建 |

**决定性结论**：Bible 的**每一个字段与能力都有等价物**，且大多已上线。真正缺口只有两个：
- **缺口 A（聚合）**：角色/场景身份信息散落在 canvas memory、UserAsset、audio roles、storyboard 纪律里，没有一个「一角色/一场景一张卡」的可检索聚合视图。
- **缺口 B（强制）**：A-2 的「一图一职责 + anchor phrase 逐 beat」靠 agent 自觉，没有从 Bible 自动取锚定短语的确定性链路。

## 3. 裁决：不新立项平台能力，走 B-0 接线方案

### 3.1 B-0（已按本评估接线，零成本）

**范围**：纯 skill 文案 + memory 用法纪律，零平台代码、零 DB、零 migration。

1. 在 `drama-storyboard` 增加「角色/场景基准卡」纪律：出图前先在 canvas memory 里检索/固化该角色的**身份锚点**（定妆图 refKey + anchor phrase + 音色 profile_id + 性格），一剧一卡、跨镜复用；写进 §阶段五参考绑定。
2. 在 `drama-motion-video` 第 0 段补「anchor phrase 从基准卡取」——把 A-2 的逐 beat 复制锚定短语与 storyboard 基准卡打通，避免每镜重新编锚定短语。
3. 复用既有 `character-turnaround` 出定妆图、`agent-memory` canvas scope 存卡、`refKey` 引用、`VoiceStudio profile_id` 音色——**不新建任何表/工具/UI**。
4. 静态门禁断言基准卡纪律存在（复用 `verify-drama-*-docs.ts` 模式）。

**验收**：skill 文案门禁全绿 + 变异自检；不触发部署（如需上线另授权）。

### 3.2 B-1（条件立项，当前不启动）

**触发条件**（任一满足才升级为平台立项）：
1. 真实出片 QC（通道恢复后）证明「从 canvas memory/UserAsset 取身份锚点」仍导致跨镜身份漂移，且 A-2 anchor phrase 纪律无效；
2. 用户明确要求可视化 Bible 编辑器（一角色一卡的 CRUD UI）；
3. 多剧集/跨会话复用成为刚需，canvas scope memory 已不够（需要 user/workspace 级持久化）。

**若触发**：走独立 `spec → plan → implementation`，评估新表 `CharacterBible`/`LocationBible` + 与 D-1 asset contract 的接线 + 与 consistency chain 的编排，投入产出与迁移成本单独立项评估。

## 4. 投入产出分析（为什么不现在建）

| 维度 | 新建 Bible 平台能力 | B-0 接线方案 |
|---|---|---|
| 平台代码 | 新表 + CRUD API + UI + 与生成链路接线（估 3–5 刀） | 零 |
| 与既有能力关系 | 与 memory/turnaround/consistency/D-1 重叠，需消歧 | 复用，无重叠 |
| 通道依赖 | 真实出片 QC 才能验证价值（当前 apimart 被墙 / agnes 队列满） | 不依赖通道，文案级可立即验证 |
| 用户价值兑现 | 慢（平台立项周期长） | 快（skill 文案立即生效） |
| 风险 | 重复造轮子、与既有契约打架 | 低（只改文案） |

**第一原则裁决**：在等价物已存在、通道未恢复、真实出片 QC 未做之前，新建 Bible 资产层属于「重复造轮子 + 未经价值验证的提前投入」，**否决**。

## 5. 不变量与风险

- 本文先评估后按用户授权落地 B-0；B-0 仅动 skill 文案 + 静态门禁，零平台代码/DB/migration，部署后仍不替代真实出片一致性 QC。
- 不臆断「Bible 一定需要」——缺口 A/B 是否真实存在，须真实出片 QC 取证后定；当前判断基于代码等价物检索。
- 一致性链/turnaround/D-1 是既有立项，本文不重述其状态、不回写其 SSOT。
- 若 B-0 落地，仍遵守 A 项时长纪律、B-2 音频分工、tiering A1 红线。

## 6. 与 A 项的关系

- A 项（本轮已落 skill 文案待授权上线）：解决了「精确引用职责」的**提示词层**——一图一职责 + anchor phrase 逐 beat。
- B 项（本文）：解决「身份锚点从哪来、怎么聚合」的**资产层**——结论是已有等价物，B-0 接线即可。
- 两者合起来 = 用户战略判断的「高质量分镜提示词 + 参考准确性」闭环：A 管提示词写法，B 管参考来源。通道（apimart/agnes）是最后一公里，不由本规格解决。
