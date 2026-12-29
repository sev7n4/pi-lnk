# 规格：角色卡（三视图 + 音色）资产与生成锁定注入设计

日期：2026-12-29
状态：**规格（待用户评审）** —— 评审通过后另起实施计划；合并 / 部署 / 生产取证均需单独授权
基线：权威 HEAD `e2f83fcbf`（分支 `docs/character-card-lock-design`，worktree `.worktrees/character-card-lock-design`）
上游：`2026-12-07-character-bible-asset-evaluation.md`（B-1 触发条件 2/3 已由本需求触发）、`2026-12-07-multi-role-voice-design.md`（P1 采纳 / P2 否决）、`2026-12-08-bible-knife-anchor-and-refslot-design.md`（anchor 整串逐字 + 槽位契约）、`2026-12-27-seven-step-creation-chain-architecture-design.md`（S5 资产表 / S7 DeliveryPlan）、`2026-08-05-turnaround-image-pipeline-design.md`（三视图 = 单 image 节点、一张 2:1 四格横排图）

> 一句话定位：**把散落在画布记忆、UserAsset、VoiceProfileRecord 与 drama skill 里的「角色身份锚点」收敛为一张用户级、可版本化、由 agent 维护 CRUD 的角色卡；一张角色卡的身份输入契约就是「1 张三视图合成图 + 1 个音色 profileId」。当节点显式绑定某版本后，平台在生成请求组装处确定性注入这一张图和这一个音色并禁止 agent 覆盖，从而把「挂卡＝锁脸锁声」做成平台能力而不是模型自觉。**

## 0. 配图索引

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 角色卡四表与既有资产/项目实体的关系 | §4.1 | 评审数据归属与引用粒度 |
| 图 2 | 内嵌 Mermaid | 生成请求的锁定注入与覆盖守卫链路 | §5.2 | 评审强制点与不可绕过口径 |
| 图 3 | 内嵌 Mermaid | 角色卡生命周期与版本不可变状态机 | §7.1 | 评审 CRUD 与锁定兼容方式 |

## 1. 目标、范围与四项已拍板口径

### 1.1 目标

1. **可维护**：agent 可通过工具完成角色卡的创建、查询、更新、删除与绑定；三视图图与音色均可由 agent 代建，也支持单项替换。
2. **可锁定**：角色卡被节点/镜头绑定后，图片、视频、音频生成必须使用所绑定版本的**那一张三视图图**与**那一个音色**，agent 不得替换为其它图或音色。
3. **可复现**：改卡产生新版本，历史绑定仍指向旧版本，已生成镜头可追溯当时的输入身份快照。
4. **不重复造轮子**：三视图单图生成、音色资产、参考图注入、槽位契约、anchor 逐字校验全部复用既有实现（见 §2）。

### 1.2 四项用户裁决（2026-12-29）

| # | 议题 | 裁决 | 直接后果 |
|---|---|---|---|
| D1 | 锁定强度 | **确定性绑定注入**（非硬门禁、非纯契约） | 强制点落在生成请求组装层；未绑定角色卡时自由创作不受影响 |
| D2 | 归属范围 | **用户级资产库 + 项目引用** | 角色卡跨画布 / 跨 Story 复用；Story 只记「本剧角色名录」，节点只记「绑定哪个版本」 |
| D3 | 变更语义 | **版本化不可变快照** + 生命周期态 + 影响面告知 | 锁的是绑定版本，不禁止编辑；只告知影响面，不自动标 stale、不自动付费重跑 |
| D4 | 成形方式 | **Agent 全流程代建 + 单项替换** | 复用 `character-turnaround` 出三视图单图 + VoiceStudio clone/design 出 `profileId`，经 `propose` 确认后组装成卡 |

### 1.3 三视图与角色卡的核心口径（用户 2026-12-29 修正）

> **三视图是「一张图上有多个图像」，不是多张图。** 既有 `character_turnaround` 已把近景特写 + 正 / 90° 侧 / 背全身四格横排到**一张 2:1 合成图**上（T2「用户仍见单 image 节点」、T4「多视图出图画幅 2:1」）。因此：

- **角色卡 = 1 张图 + 1 个音色**。版本快照只存**一个 `turnaroundUrl`** 与**一个 `voiceProfileId`**，不存视角数组、不切图、不派生 front/side/back 多张资产。
- 平台对这张图的职责是**原样作为一条参考图注入**；不做多视角拆分、不做按视角优先级裁剪、不产出 `droppedViews`——这些都会重造既有的 turnaround 管线且制造假信号。
- 身份锁定的权威输入就是这个二元组 `(turnaroundUrl, voiceProfileId)`；`anchorPhrase` / `immutableTraits` 是**文本描述补充**（供 prompt 与音色设计引用），不是另一个身份 SSOT，也不替代图片。

### 1.4 明确不做

- 不把三视图拆成多张独立图片、不做拼图切分、不做多视角参考图排序与裁剪。
- 不新建音色库、不新建文件存储、不新建生成引擎、不新建角色识别引擎。
- 不做「未挂卡即拒绝生成」的 fail-closed 硬门禁（触发条件见 §10）。
- 不自动把下游镜头标 stale、不自动重跑付费生成。
- 不做跨用户共享 / 协作、不改题材硬分流、不从视频反产音色（B-2 P2 已否决）。

## 2. 第一原则：等价物检索结论表

按 `AGENTS.md`「第一原则」逐项核对，结论均为**接线而非新建**：

| # | 拟建能力 | 已存在等价物（回代码核实，基线 `e2f83fcbf`） | 结论 |
|---|---|---|---|
| 1 | 三视图单图生成 | `2026-08-05-turnaround-image-pipeline-design.md` T1/T2/T4（单 image 节点 + 2:1 四格横排）+ `skills/drama-character-design/SKILL.md`「设定集类型与基准图策略」+ `packages/agent/src/prompt-modes/modes/character-turnaround.ts` + `packages/shared/src/promptContent.ts` `TURNAROUND_PIPELINE_USER_NOTE` | **复用**，不新造 prompt-mode、不拆图 |
| 2 | 三视图资产存储 | `UserAsset(kind='image')` + `Session.canvasData` 节点 `data.url`；URL 指向不可变产物 | **版本只存 1 个 URL 引用**，不复制图片字节 |
| 3 | 音色资产与克隆 | `VoiceProfileRecord`（`@@unique([userId, profileId])`，含 `source`/`refUrl` 合规留痕）+ `services/pi-runtime/src/tools/voicestudio-mcp.ts` 的 `clone_voice` / `design_voice` / `list_voices` | **复用 `profileId`**，零新建音色库 |
| 4 | 身份锚点纪律 | `drama-character-design` §Identity Anchor + `packages/shared/src/anchorPhraseContract.ts`（`extractAnchorPhrases` / `checkAnchorPhraseCoverage`） | **复用整串逐字校验**，不重写判定器 |
| 5 | 参考图与槽位 | `packages/shared/src/nodeRefs.ts` 的 `LocalRefBinding(sourceKind='asset')` / `refOrder` / `resolveNodeRefs` + `packages/shared/src/videoPromptSlotContract.ts` | **接线到既有数据面**，不新建引用体系 |
| 6 | 图/视频参考注入 | `packages/agent/src/studio/generation-adapter.ts` 的 `referenceImages` / `imageWithRoles` + `videoModelProfiles.ts` 的 `maxImageRefs`（仅用于**多角色镜头**上限校验，不用于单卡多视角裁剪） | **接线**，单卡固定 1 条参考图 |
| 7 | 音频角色→音色 | `services/pi-runtime/src/tools/generation.ts` 的 `run_audio_generation(voice, roles[])` + `agent-canvas-tools.service.ts:1550` `proposeGeneration(params)` 落节点 data + `start-audio-generation` 读节点参数 | **接线**，服务端覆盖 `voice`/`roles[].voice` |
| 8 | 角色基准卡（B-0） | `save_memory` / `recall_memory` + `drama-storyboard` §基准卡 + `drama-motion-video` §anchor 来源 | **升级为结构化 SSOT**；memory 降级为叙事补充，禁止双写冲突（见 §6.3） |
| 9 | 项目实体与交付计划 | `prisma/schema.prisma` `model Story` + `packages/shared/src/deliveryPlan.ts` `DeliveryClip` | **接线**，不新建项目概念 |
| 10 | 版本与冻结范式 | `Story.lockedAt` / `lockedVersion` + `CreationChainStage.staleFromStage` + `deliveryPlanDigest` | **复用范式**，不重做状态机 |

> 决定性结论：缺口不是「生成能力」或「音色资产」，而是**身份锚点的聚合、版本化与确定性注入**。本规格只新增「卡 / 版本 / 项目名录 / 节点绑定」四张表、一个 canonical digest 纯函数、一组 agent 工具与一个服务端注入守卫。

## 3. 产品模型与用户体验

### 3.1 角色卡字段（SSOT）

| 字段 | 类型 | 约束与语义 |
|---|---|---|
| `name` / `alias` | string | 用户级唯一（`@@unique([userId, name])`）；角色名与别名用于 agent 检索和剧本人物表对齐 |
| `status` | enum string | `draft` / `active` / `archived`；仅 `active` 可被新绑定，已有绑定不受后续归档影响 |
| `currentVersionId` | string? | 指向最新可用版本；绑定记录的是**具体 versionId**，不随它漂移 |
| 版本 `turnaroundUrl` | string | **唯一一张三视图合成图 URL**（`http(s)://` 或 `data:image/`），必填；含四格横排（近景特写 + 正 / 90° 侧 / 背全身） |
| 版本 `turnaroundSource` | JSON | `{ source: generated\|upload, sourceNodeId?, assetId? }`；仅作来源留痕，不参与身份注入 |
| 版本 `anchorPhrase` | string | 不可拆的整串，≥50 字；由 `drama-character-design` 锚点规则产出，生成时整串逐字注入，属文本补充说明 |
| 版本 `immutableTraits` | JSON | 辨识度三件套、不可变项清单、色板 hex、头身比、画风关键词（继承 `drama-character-design` §Identity Anchor） |
| 版本 `voiceProfileId` | string | 必须命中同 `userId` 的 `VoiceProfileRecord`；`source` 与 `refUrl` 留痕随版本冻结 |
| 版本 `digest` | string | `sha256(canonicalJson(turnaroundUrl, anchorPhrase, immutableTraits, voiceProfileId))`；版本不可变、同一卡内不重复 |

**为什么是一张图**：平台既有 `turnaround_image` 管线已把多视角合成为单张 2:1 四格设定图，用户与画布都只面对一个 image 节点。角色卡沿用这一产物口径，保证「卡里的图」与「画布上的三视图」是同一个东西，避免引入平台不存在的切图 / 多视图资产概念。

### 3.2 用户旅程（Agent 全流程代建）

1. **建卡意图**：用户说「建一个角色卡：林晚，二十五六岁、茶褐色齐耳短发、左眼下泪痣、米色风衣……」或附参考图；agent 先 `tool_search` 搜「角色卡」加载 CRUD 工具。
2. **定位与锚点**：按 `drama-character-design` 完成定位与辨识度三件套、锁 `anchorPhrase`（不脑补，信息不足先 `ask_user`）。
3. **三视图代建**：复用 `character-turnaround` / `turnaround_image` 出**一张四格横排设定图**（单 image 节点）并 `propose_generation`；用户确认后才执行付费出图；QA 通过后登记这唯一一个 URL。
4. **音色代建**：复用 VoiceStudio `clone_voice`（用户自有音频，合规三件套）或 `design_voice`（角色气质描述），产出 `profileId` 并经 `register_voice_profile` 登记审计台账。
5. **组装成卡**：agent 调 `character_card_create` 提交 `{ turnaroundUrl, voiceProfileId, anchorPhrase, immutableTraits }`；服务端校验图片 URL 与 `VoiceProfileRecord` 归属后生成 v1（digest），状态置 `active`。
6. **绑定与锁定**：用户在画布选中节点并挂「林晚」卡（或 agent 按剧本角色名录绑定）；节点写入 `CharacterCardBinding(cardVersionId)`。此后该节点的图/视频/音频生成都被确定性注入 v1 的**这一张三视图图**与**这一个音色**。
7. **改卡与单项替换**：用户说「给林晚换冬季造型」→ agent 重出一张四格图并调 `character_card_update` 生成 v2；说「换更沉稳的声线」→ 只换 `voiceProfileId` 生成 v2。界面告知「N 个节点仍锁 v1，新生成默认用 v2」，不自动改写历史。
8. **删除**：被任何绑定引用的卡只能 `archived`；零引用才可物理删除，删除前二次确认。

### 3.3 UI 落点（本规格只定契约，视觉稿另立）

- **用户级角色卡库**：与 `StoriesPage.vue` 同级的入口，展示卡片三视图缩略图（单张四格图）、音色试听、版本号、引用计数，支持新建 / 编辑 / 归档 / 版本对比。
- **画布节点绑定条**：节点级显示「已锁定：林晚 v1 · 三视图设定图 1 张 · 音色已绑定」，支持换卡 / 解锁；绑定状态是服务端事实，不由 agent 文案自报。
- **Story 角色名录**：项目内登记「本剧角色 → 角色卡」，供 S5 资产表与 S7 计划引用（见 §5.4）。

## 4. 数据模型与契约

### 4.1 四表与既有实体关系

见 图 1。四张新表只保存引用与快照元数据，不保存图片字节、不复制音色资产。

```mermaid
erDiagram
  USER ||--o{ CHARACTER_CARD : owns
  CHARACTER_CARD ||--o{ CHARACTER_CARD_VERSION : has
  CHARACTER_CARD_VERSION }o--|| VOICE_PROFILE_RECORD : references
  CHARACTER_CARD_VERSION }o--o{ USER_ASSET : cites
  STORY ||--o{ STORY_CHARACTER_REF : lists
  CHARACTER_CARD ||--o{ STORY_CHARACTER_REF : appears_in
  CHARACTER_CARD_VERSION ||--o{ CHARACTER_CARD_BINDING : locked_by
  SESSION ||--o{ CHARACTER_CARD_BINDING : scopes
  CHARACTER_CARD {
    string id PK
    string userId FK
    string name
    string alias
    string status
    string currentVersionId
  }
  CHARACTER_CARD_VERSION {
    string id PK
    string cardId FK
    int versionNo
    string digest
    string turnaroundUrl
    string turnaroundSource
    string anchorPhrase
    string immutableTraits
    string voiceProfileId FK
  }
  STORY_CHARACTER_REF {
    string id PK
    string storyId FK
    string cardId FK
    string roleName
  }
  CHARACTER_CARD_BINDING {
    string id PK
    string sessionId FK
    string nodeId
    string slot
    string cardVersionId FK
  }
```

**图 1 · 角色卡是用户级身份资产，版本冻结「1 张三视图图 URL + 1 个音色 profileId」；Story 只登记角色名录，节点绑定只指向不可变版本。**

### 4.2 Prisma 表定义（SQLite，无标量列表）

```prisma
/// 用户级角色身份资产（spec 2026-12-29-character-card-lock-design §4.2）
model CharacterCard {
  id               String   @id @default(cuid())
  userId           String
  user             User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  name             String
  alias            String   @default("")
  status           String   @default("draft") // draft | active | archived
  currentVersionId String?
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt

  @@unique([userId, name])
  @@index([userId, status, updatedAt])
}

/// 不可变身份快照：每次 CRUD 变更追加一行，禁止原地改写已生成版本
model CharacterCardVersion {
  id                String   @id @default(cuid())
  cardId            String
  card              CharacterCard @relation(fields: [cardId], references: [id], onDelete: Cascade)
  versionNo         Int
  digest            String
  turnaroundUrl     String   // 唯一一张三视图合成图 URL（四格横排，2:1）
  turnaroundSource  String   // JSON：{source: generated|upload, sourceNodeId?, assetId?} 仅来源留痕
  anchorPhrase      String
  immutableTraits   String   // JSON：辨识度三件套 / 不可变项清单 / 色板 hex / 头身比 / 画风
  voiceProfileId    String
  voiceSource       String   // cloned | designed（冻结自 VoiceProfileRecord）
  voiceRefUrl       String?  // cloned 时的合规留痕快照
  createdAt         DateTime @default(now())

  @@unique([cardId, versionNo])
  @@unique([cardId, digest])
  @@index([cardId, createdAt])
  @@index([voiceProfileId])
}

/// 项目级角色名录：Story 引用用户级角色卡，roleName 对齐剧本人物表
model StoryCharacterRef {
  id        String   @id @default(cuid())
  storyId   String
  story     Story    @relation(fields: [storyId], references: [id], onDelete: Cascade)
  cardId    String
  card      CharacterCard @relation(fields: [cardId], references: [id], onDelete: Cascade)
  roleName  String
  createdAt DateTime @default(now())

  @@unique([storyId, roleName])
  @@index([cardId])
}

/// 节点级锁定绑定：生成请求组装的唯一权威来源
model CharacterCardBinding {
  id            String   @id @default(cuid())
  userId        String
  sessionId     String
  nodeId        String
  slot          String   @default("primary") // primary | cast:<roleName>
  cardVersionId String
  cardVersion   CharacterCardVersion @relation(fields: [cardVersionId], references: [id], onDelete: Restrict)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@unique([sessionId, nodeId, slot])
  @@index([userId, sessionId])
  @@index([cardVersionId])
}
```

Prisma 实施时须同步在 `User` / `Story` / `Session` 三个既有 model 补反向关系字段（`characterCards` / `characterRefs` / `characterBindings`）；`CharacterCardVersion` 的不可变性由仓储层**只暴露 create 与 read、不暴露 update/delete** 保证，并由 AC3 变异自检守卫。

### 4.3 shared 纯函数契约（新增 `packages/shared/src/characterCardContract.ts`）

零 IO、零 DB，供 Nest 与 pi-runtime 共用（防止「替身里重写生产逻辑」导致判据假绿）：

| 函数 | 契约 |
|---|---|
| `canonicalCharacterSnapshot(input)` | 固定字段顺序、去空值、URL 去尾斜杠；身份二元组 `turnaroundUrl` + `voiceProfileId` 为必填主字段 |
| `characterSnapshotDigest(input)` | 对 `canonicalCharacterSnapshot` 取 `sha256` 前 16 位；同快照同摘要 |
| `validateCharacterCardVersion(input)` | 校验 `turnaroundUrl` 为 `http(s)://` 或 `data:image/`、anchorPhrase ≥50 字、immutableTraits 可解析、voiceProfileId 非空；返回 `{ok, reason?}` |
| `resolveCharacterLockInjection({ bindings, turnaroundUrl, voiceProfileId, prompt, beats, slot, modelCaps })` | 产出 `{ referenceImages, anchorPhrase, voice, roles, promptWithAnchor }`；**每个绑定版本只产出 1 条参考图**（= `turnaroundUrl`），不接受 agent 传入的参考图/voice 覆盖；多角色镜头角色数超过 `modelCaps.maxImageRefs` 时返回显式拒绝而非静默丢弃 |
| `describeCharacterCardImpact({ cardVersionId, bindingCount, storyNames })` | 产出面向用户的影响面告知文案（只告知，不触发 stale / 重跑） |

`promptWithAnchor` 的构造必须复用 `anchorPhraseContract.ts` 的 `checkAnchorPhraseCoverage` 判定「整串逐 beat 覆盖」，禁截断、禁标点改写；anchor 前置段由服务端确定性拼接，模型只能追加动作/镜头/光线变量。

## 5. 架构与锁定注入链路

### 5.1 分层不变量

- **权威源**：`CharacterCardBinding.cardVersionId` → `CharacterCardVersion` 快照是唯一身份输入，具体即 `(turnaroundUrl, voiceProfileId)`；agent 的工具参数、prompt 文本、画布记忆均**不可**覆盖它。
- **强制点**：Nest `proposeGeneration` 归一化 + `start-*-generation` 二次校验（双层，防绕过）；pi-runtime 只负责发起请求，不持有锁定裁决权。
- **消费面零改**：`resolveNodeRefs` / `videoPromptSlotContract` / `generation-adapter` / `start-audio-generation` 的既有契约不变，注入结果以 `LocalRefBinding` 与节点 `audio*` 参数形态进入既有管线。

### 5.2 注入链路

见 图 2。两个强制点分别对应「提议时把锁定写进节点」与「执行时从 DB 重新核验」，确保即使 agent 跳过 propose 直接调 `run_*` 或伪造 `voice`/`localRefs`，服务端仍以绑定版本为准。

```mermaid
flowchart LR
  A["Agent 提议生成"] --> B["Nest proposeGeneration"]
  C["CharacterCardBinding 与版本快照"] --> D["锁定注入解析器"]
  B --> D
  D -->|"覆盖 agent 参数"| E["节点 localRefs 与 audio 参数"]
  D -->|"版本缺失或不合规"| F["显式拒绝并交回"]
  E --> G["start-*-generation 二次校验"]
  C --> G
  G --> H["generation-adapter 与 TTS provider"]
```

**图 2 · 锁定注入以数据库绑定为唯一权威，在提议与执行两处覆盖 agent 参数；缺失或违规即显式拒绝，不静默退回自由生成。**

### 5.3 三类生成的注入细则

| 生成类型 | 三视图注入 | 音色注入 | 降级与边界 |
|---|---|---|---|
| **图片** | 注入**唯一 1 条** `LocalRefBinding(sourceKind='asset')`，URL = v1 `turnaroundUrl`；prompt 前置 `anchorPhrase` 整串 | 不涉及 | 无视角裁剪、无 `droppedViews`；若 URL 校验失败则显式拒绝并交回，不退回自由参考图 |
| **视频** | 同样只注入这 1 条参考图，适配 `referenceImages` / `imageWithRoles`；每个 beat 的 prompt 整串含 `anchorPhrase`（复用 `checkAnchorPhraseCoverage`） | 若开启 `generateAudio` 则按既有二选一纪律**禁止**同时挂 TTS 音色；视频自带音频与角色卡音色冲突时显式报错，不双重人声 | 单图模型（如 agnes）与多图模型消费**同一张四格图**；UI 如实标注「以四格设定图作参考」，不冒充平台自动拆出正/侧/背三张参考 |
| **音频** | 不涉及 | 单角色覆盖 `voice`；多角色 `kind='design'` 覆盖 `roles[].voice`（按 `slot='cast:<roleName>'` 匹配）；校验 `VoiceProfileRecord.userId` 与 `refUrl` 留痕 | VoiceStudio 不可用时显式报错指路云端，**禁静默换云端音色冒充**（继承 `voice-studio-tts.ts` 契约） |

**多角色镜头**：一个节点可有多条 `CharacterCardBinding`（`slot='primary'` 与 `slot='cast:<roleName>'`）；每个角色仍只贡献 1 张图 + 1 个音色，注入解析器按角色名把 `roles[].voice` 与参考图职责分配到对应槽位；若角色卡数超过模型 `maxImageRefs`，**显式拒绝并指出超出角色**，不随机丢弃某角色、不静默退化。

### 5.4 与七步链的接线

- **S5 资产表**：`StoryCharacterRef` 提供本剧角色名录；`drama-storyboard` 基准卡纪律从「memory 文本」改读角色卡版本（anchorPhrase 与 immutableTraits 直接取快照），memory 不再作为身份 SSOT。
- **S7 DeliveryPlan**：`DeliveryClip` 增补可选字段 `characterCardVersionIds?: string[]`（或由 `refNodeIds` 对应节点的绑定在服务端解析），使交付执行器在付费生成前从 DB 解析锁定快照；**不改 `validateDeliveryPlan` 的既有必填项，向后兼容**。
- **入口不改**：常驻静态段预算 3198/3200 无余量，角色卡入口判据落 skill description 与 `tool_search`，不改常驻提示词规则。

## 6. Agent 工具与分层纪律

### 6.1 工具集（pi-runtime → Nest `/agent/internal/*`）

| 工具 | 读写 | tier | 作用 |
|---|---|---|---|
| `character_card_list` | 读 | read | 按 `status`/名称检索用户级角色卡及版本摘要 |
| `character_card_get` | 读 | read | 取指定卡或版本的完整快照（含 anchorPhrase、三视图图 URL、音色来源） |
| `character_card_create` | 写 | write_light | 由已就绪的 1 张图与 `profileId` 组装 v1；不直接触发生成 |
| `character_card_update` | 写 | write_light | 替换三视图图或音色（单项或多项）→ 追加新版本，不改旧版本 |
| `character_card_delete` | 写 | destructive | 有绑定则转 `archived`，零绑定且二次确认才可物理删除 |
| `character_card_bind` | 写 | write_light | 写/改/解指定节点与槽位的 `CharacterCardBinding` |

**收费动作仍走既有入口**：三视图出图走 `upsert_media_node` + `propose_generation` + 用户确认 + `run_image_generation`；音色走 VoiceStudio MCP 四工具（延迟集、env 门）；角色卡 CRUD 工具本身**不触发付费生成**，从而不新增审批面。

### 6.2 工具分层与可达性

- 六个工具全部进**延迟集**，检索关键词「角色卡 / character card」；`skills/*.md` 与 `prompt-registry/**` **禁止点名其字面量**，统一写「先 `tool_search` 搜角色卡能力」——遵守 `verify-tool-tiering` A1 判据，与 `voicestudio-mcp` 四工具同款模式。
- 生产可达性由 `tool_search` 命中率保障（R5 实验已证实无常驻替代品时模型 4/4 主动搜索命中）；若上线行为探针显示搜索命中率 < 50%，按 `tiering.ts` 纪律提回常驻并同步撤掉点名检查，不得静默留死工具。

### 6.3 与 B-0 记忆纪律的关系（防双写）

- `CharacterCardVersion` 是身份锚点唯一 SSOT；`save_memory` 里旧的「角色基准卡」文本降级为叙事补充（人设、关系、剧情功能）。
- `drama-character-design` step 11 与 `drama-storyboard` §基准卡、 `drama-motion-video` §anchor 来源同步修订：**先查角色卡库，无卡才回退 memory 文本，且不得把卡内容再抄一份进 memory**。静态门禁 `scripts/verify-drama-b-docs.ts` 与 `verify-tool-tiering` 同步加断言。

### 6.4 合规与权限边界

- 所有端点按 `userId` 强隔离：跨用户引用 `VoiceProfileRecord.profileId`、三视图图 URL 或 `CharacterCardVersion.id` 一律拒绝（404/403，不泄露存在性）。
- `source='cloned'` 音色必须存在 `refUrl` 留痕，且保留 VoiceStudio 合规三件套（自有参考音频 + 权利确认 + AI 水印）；`source='designed'` 不要求 `refUrl`。
- 角色卡不得用于冒充真实人物；提示词规则沿用现有合规约束。

## 7. 变更语义与影响面

### 7.1 生命周期与版本状态机

见 图 3。编辑任何身份字段（三视图图 / anchorPhrase / immutableTraits / voiceProfileId）都必须追加新版本；已存在的 `CharacterCardVersion` 行**禁止 UPDATE 与 DELETE**（由服务端守卫 + 单测双重保证）。

```mermaid
flowchart TD
  A["draft 草稿"] -->|"三视图图与音色就绪"| B["active v1"]
  B -->|"修改图或音色"| C["追加 vN 与 digest"]
  C -->|"新绑定默认选 vN"| B
  B -->|"旧绑定仍指向 v1"| D["历史镜头保持 v1"]
  B -->|"无新绑定需求"| E["archived 归档"]
  E -->|"零绑定且二次确认"| F["物理删除"]
```

**图 3 · 卡片可随时编辑并追加不可变版本，绑定只指向具体版本；归档不破坏历史，物理删除仅限零绑定。**

### 7.2 影响面告知（非自动重跑）

- 改卡或归档前，服务端按 `CharacterCardBinding.cardVersionId` 与 `StoryCharacterRef.cardId` 统计引用数并展示「N 个节点 / M 个 Story 仍锁定旧版本」。
- **不自动标 stale、不自动重跑付费生成**：与七步链 `staleFromStage` 的区别是下游跨 Story、跨画布且多为已付费镜头，自动重跑会触发不可控费用。用户如需统一换脸/换声，显式选择具体节点重新绑定并重新生成。
- 删除保护：`CharacterCardBinding.cardVersionId` 外键 `onDelete: Restrict`；有关联绑定时 `character_card_delete` 只能改 `status='archived'`。

## 8. 验收判据

全部判据必须**能因实现变更而转红**，每条附变异自检方式（遵循 `docs/agent/delivery.md`「判据必须能真的失败」）：

| # | 判据 | 可执行形式 | 变异自检 |
|---|---|---|---|
| AC1 | 三视图图与音色注入 | 构造已绑定 v1 的图/视频/音频请求，断言 `referenceImages` **恰好 1 条且等于 v1 `turnaroundUrl`**、`anchorPhrase` 整串逐 beat 命中、`voice`/`roles[].voice` 等于 v1 `profileId` | 把注入层改成采纳 agent 传入值或多视图数组 ⇒ AC1 必红 |
| AC2 | 覆盖守卫 | 已绑定节点在 `proposeGeneration` 与 `start-*-generation` 故意传不同 `localRefs`/`voice`，断言结果仍为 v1 或显式拒绝，不静默采纳 | 去掉任一层的覆盖逻辑 ⇒ 对应用例转红 |
| AC3 | 版本不可变 | 替换三视图图或音色生成 v2 + 新 digest；断言 v1 快照逐字段不变、v1 绑定不自动改写、`digest` 变化 | 把 update 改成原地 UPDATE v1 ⇒ AC3 必红 |
| AC4 | 归属与合规 | 跨 `userId` 引用 `profileId`/URL/versionId 一律拒绝；`cloned` 无 `refUrl` 拒绝绑定 | 去掉 userId 过滤 ⇒ AC4 必红 |
| AC5 | 删除保护 | 有绑定时删除只置 `archived`；零绑定才可物理删 | 放开物理删 ⇒ AC5 必红 |
| AC6 | 单图契约与多角色上限 | 断言单角色绑定下 `resolveCharacterLockInjection` 只产出 1 条参考图且无视角裁剪/`droppedViews` 字段；多角色镜头角色卡数 > `maxImageRefs` 时显式拒绝并列出超出角色 | 引入视角数组裁剪或去掉多角色超限拒绝 ⇒ AC6 必红 |
| AC7 | 工具可达性与静态门禁 | `pnpm verify-tool-tiering` / `verify-spec-figures` / `verify-claims` / `verify-drama-b-docs` 全绿；python `os.walk` 核实六个工具各有生产调用方且延迟集零字面点名 | 在 skill 点名一个延迟工具 ⇒ `verify-tool-tiering` 转红 |
| AC8 | 类型与构建 | `pnpm -r build`（含 `tsc --noEmit` / `vue-tsc -b`）+ 变更相关单测全绿；`vitest` 绿不替代 `tsc` 绿 | 引入 `ErrorCode` 类型不匹配 ⇒ 构建必红 |

**生产行为探针（上线后，需单独授权）**：真实账号 UI CDP，按「建卡 → 出三视图图与音色 → 绑定节点 → 生成 → 改卡出 v2 → 验证旧镜头仍锁 v1」跑 n≥6 轮；判据只认服务端事实（绑定表、生成请求诊断、节点参数），带 n 与失败样本，禁止单样本外推 100%。

## 9. 分阶段落地（每阶段独立规格→计划→PR）

| 阶段 | 范围 | 交付判据 |
|---|---|---|
| **P0 数据面与 CRUD** | 四表 Prisma migration、`characterCardContract` 纯函数、Nest 内部 CRUD 端点、pi-runtime 六工具、tiering 登记、B-0 memory 文案修订 | AC3 / AC4 / AC5 / AC7 / AC8 |
| **P1 锁定注入与守卫** | `proposeGeneration` 归一化、`start-*-generation` 二次校验、`resolveCharacterLockInjection` 接线到图/视频/音频、anchor 整串注入、多角色上限显式拒绝 | AC1 / AC2 / AC6 / AC8 |
| **P2 UI 与链路接线** | 角色卡库页面、画布节点绑定条、Story 角色名录、`S5` 基准卡与 `S7 DeliveryClip` 接线、影响面告知 | AC1 端到端 + 生产行为探针 |

**后续可选增强（本规格不实施）**：剧情链 S5/S7 内的 fail-closed 硬门禁。重触发条件 = 真实出片 QC 证明「显式挂卡仍发生身份漂移」或「agent 反复绕过绑定」，与 B-1 的「先看真实 QC 再升级」纪律一致。

## 10. 风险与不变量

| 风险 | 处置 |
|---|---|
| 四格合成图被单图模型当作首帧直接消费，画面可能出现四格拼贴 | UI 如实标注「以四格设定图作参考」，平台不冒充自动切分正/侧/背；若后续模型支持多图且确需拆格，另立规格，本版不引入 |
| 多角色镜头参考图超出模型 `maxImageRefs` | 显式拒绝并指出超出角色，不随机丢弃、不静默退化；每角色仍固定只贡献 1 张图 |
| 常驻提示词静态段无余量（3198/3200） | 入口落 skill description + `tool_search`；若命中率不达标按 `tiering.ts` 纪律提回常驻，不改常驻段 |
| VoiceStudio CPU 慢或停机 | 显式报错指路云端模型，禁静默换音色冒充；探活 60s 双向缓存沿用 |
| 三视图图与音色分开生成导致身份观感不统一 | 三视图图与 anchorPhrase 先定稿再出音色；`design_voice` 指导语引用 immutableTraits，cloned 走合规自有音频 |
| 服务端画布写治理（P1-C） | 角色卡四表写入是独立领域表，**不写 `session.canvasData`**；若 P2 需要把角色卡产物落画布节点，仍走 `transactGovernedCanvasOps` 合规通道，禁事务外 read-modify-write |
| 「有代码无调用方」 | 六个工具与四个表的每个写点均须有生产调用方；`docs/agent/delivery.md` §必须先做的事第 5 条逐项复核 |
