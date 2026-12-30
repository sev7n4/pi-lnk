# 角色卡 UI/UX 设计规格

> 状态：设计稿（待评审）　｜　上游规格：`2026-12-29-character-card-lock-design.md`（P0/P1/P2 已上线，后端契约不变）
> 本规格**只修订 P2 的前端呈现层**，不改后端契约、不改锁定语义。

## 0. 配图索引

- 图 1 · 角色卡信息架构：三处入口，一个数据源（Mermaid 结构图）
- 图 2 · 资产库「角色卡」tab 的卡片结构（Mermaid 结构图）
- 图 3 · 节点锁定表达：卡片锁标记 + 底部工具条锁定区（Mermaid 结构图）
- 图 4 · 建卡向导：四步与产出（Mermaid 流程图）
- 图 5 · 绑定流程与超上限预检（Mermaid 流程图）
- 图 6 · 追加版本的影响面语义（Mermaid 流程图）

### 0.1 视觉稿（Ardot 可编辑设计文件）

- 设计文件：**Ardot · 角色卡 UI/UX 设计稿** — https://ardot.tencent.com/file/763528910047584
- 视觉稿 PNG 落盘：`assets/character-card-ux/`（深色主题，与线上 `design-tokens.css` 令牌逐值一致）

| 稿 | 覆盖场景 | 文件 |
|---|---|---|
| S1 | 画布 + 资产库「角色卡」tab（库卡网格 / 节点锁标记 / 底部工具条锁定区 / 超上限预检） | `assets/character-card-ux/S1-画布-资产库角色卡tab.png` |
| S2 | 角色卡详情抽屉（1×4 三视图 / 锚点 / 音色试听 / 版本链 / 在用情况 / 影响面） | `assets/character-card-ux/S2-角色卡详情抽屉.png` |
| S3 | 建卡向导（四步 · 全程零手填 / 预览确认） | `assets/character-card-ux/S3-建卡向导.png` |
| S4 | Agent 回合产物卡 + 删除状态变更行 + 落点对照 | `assets/character-card-ux/S4-Agent回合产物卡.png` |
| S5 | `/character-cards` 管理台（表格化 · 版本链与影响面批量审计） | `assets/character-card-ux/S5-角色卡管理台.png` |

### 0.2 结构图（Mermaid）

图 1–图 6 见上方 §0 索引，均为 Mermaid 结构图。

## 1. 目标（可验收）

1. **用户不必离开画布**就能建卡、选卡、挂卡、看版本影响面（角色卡库进资产库面板，绑定进节点底部工具条）。
2. **全程零手填**：三视图图与音色一律走选择器，用户不接触 `turnaroundUrl` / `voiceProfileId` 字符串。
3. **绑定与版本一眼可分**：任一节点上都能一眼看出「锁的是哪张卡的哪一版」，改卡后旧镜头仍显示旧版本号。

## 2. 范围（含明确不做）

**做**：资产库「角色卡」tab、角色卡详情抽屉、节点锁标记、底部工具条锁定区、聊天回合角色卡产物卡、`/character-cards` 管理台表格化。

**不做（明确）**：
- 不做「角色卡节点」类型（理由见 D1）。
- 不做角色卡跨会话绑定（资产全局，**绑定是会话内**的）。
- 不做「一键把旧镜头升级到新版本」（必然触发付费重跑，与「旧镜头永久锁旧版」语义冲突）。
- 不为角色卡引入专属主题色（复用 `--lnk-accent`）。

## 3. 与既有规格的关系

- **显式修订**：`2026-12-29-character-card-lock-design.md` 的 P2 UI 部分（`CharacterCardsPage.vue` / `CharacterCardBindingBar.vue`）按本文档重做。理由见 §4 诊断 D-1～D-3。
- **不变**：P0/P1 的后端契约、锁定语义、版本不可变、影响面文案口径，逐字保留。

## 4. 现状诊断与设计决策

### 4.1 诊断（已上线 P2 的三处硬伤）

| # | 现状 | 后果 |
|---|---|---|
| D-1 | 角色卡库在独立路由页 `/character-cards`，**画布上零入口** | 用户不知道它存在；创作流被打断 |
| D-2 | 建卡表单手填 `turnaroundUrl` + `voiceProfileId` | 普通用户填不出来（后端还要求音色已登记） |
| D-3 | 绑定条挂在 `CanvasPage` 页面**顶部**（与所选节点无视觉归属），且只支持 `primary` 单角色 | 看不出谁被锁；多角色同框无法表达 |

### 4.2 设计宪法（可复用规则）

1. **身份唯一**：角色卡 = 1 张四格三视图合成图 + 1 个音色。UI 不给「第二个身份源」留位置（`anchorPhrase` 只作锚点补充，不作视觉主源）。
2. **版本与绑定分开展示**：卡「当前版本」≠ 某镜头「被锁版本」。任何一处在展示绑定时都必须显示 `versionNo`，不得只显示卡名。
3. **零手填**：所有引用走选择器。
4. **事实源唯一**：绑定/版本/影响面只读服务端（`CharacterCard` / `CharacterCardVersion` / `CharacterCardBinding` + 端点返回体），**不让模型自述**（复刻 `AgentSelectionBindingChip` 的 `confirmed` 范式）。
5. **半成品显式**：三视图生成中 / 已归档的卡显式标态并禁用新绑定，历史绑定不受影响。

### 4.3 关键决策

- **D1 画布上不做「角色卡节点」**：角色卡是**约束**不是**产物**。做成节点会污染画布、引入第二套绑定语义（节点↔节点 vs 节点↔槽位）、并让用户维护两份关系。它在画布上的存在形式 = **节点卡片锁标记 + 底部工具条锁定区**。
- **D2 主战场是资产库面板的第三个 tab**（`我的资产 / 公共资产 / 角色卡`），不是独立路由页：创作流不跳出画布，且角色卡本质是「资产的一种」。`/character-cards` 保留为**管理台**（版本链与影响面批量审计），从面板「管理」入口跳转。
- **D3 三视图必须专用可视化**：四格横排图压成 240px 缩略无法辨识一致性 ⇒ 库卡用 **2×2 四格矩阵缩略 + 棋盘格透明底**（对齐 `neo-checkerboard`），详情抽屉给 1×4 完整图 + 逐格放大。
- **D4 音色必须可听**：库卡与抽屉给 ♪ 试听（`voiceRefUrl` 存在时可试听；`designed` 给平台合成音说明）。建卡时音色是**必填**（与后端 `assertVoiceOwner` 一致），UI 只需保证「好选」，不设「无音色」态。
- **D5 版本升级是「追加」不是「覆盖」**：UI 文案统一用「追加新版本」，禁止「更新/覆盖」字样；影响面提示与后端 `impact` 文案**逐字一致**。
- **D6 绑定是槽位制**：主角色 `primary` + 配角 `cast:<角色名>`，底部工具条按槽位列表呈现。
- **D7 agent 产物必须有独立形态**：`character_card_create/update` 成功后回合一��**角色卡产物卡**；`delete` 渲染为**状态变更行**（含影响面），不是产物卡。
- **D8 事实源唯一**：同宪法 4。

### 4.4 信息架构

三处入口、一个数据源的整体取舍见图 1。**对应视觉稿：S1（资产库 tab）、S2（详情抽屉）、S5（管理台）三屏**，Ardot 链接见 §0.1。

```mermaid
flowchart LR
  subgraph 数据源
    DB[服务端事实<br/>CharacterCard / Version / Binding]
  end
  subgraph 写
    A1[资产库面板<br/>角色卡 tab]
    A2[聊天回合<br/>产物卡 + 工具调用]
    A3[管理台 /character-cards]
  end
  subgraph 读与绑定
    B1[节点卡片锁标记]
    B2[底部工具条<br/>角色锁定区]
    B3[角色卡详情抽屉]
  end
  A1 --> DB
  A2 --> DB
  A3 --> DB
  DB --> B1
  DB --> B2
  DB --> B3
  B2 -->|挂卡/换卡/解绑| DB
```

**图 1 · 角色卡信息架构：三处入口，一个数据源**

### 4.5 资产库「角色卡」tab

库卡单元的字段与操作收敛见图 2；整体画布落地见视觉稿 S1。

```mermaid
flowchart TD
  T["资产库面板 312px<br/>tab: 我的资产 / 公共资产 / 角色卡"]
  T --> F["搜索 + 筛选<br/>全部 / 有旧版在用 / 已归档"]
  F --> G["2 列网格 gap 8"]
  G --> C1["角色卡单元"]
  C1 --> C1a["四格 2x2 缩略 124px<br/>棋盘格透明底"]
  C1 --> C1b["名称 1 行 truncate"]
  C1 --> C1c["v2 徽标 + 音色芯片"]
  C1 --> C1d["角标: N 处在用旧版 / 已归档"]
  C1 --> C1e["hover: 锁定 / 详情 / 新版本"]
  C1e --> D["角色卡详情抽屉<br/>大图 + 锚点 + 音色 + 版本链 + 在用情况"]
```

**图 2 · 资产库「角色卡」tab 的卡片结构**

- 单元宽 ≈ 148px（312 − 2×12 padding − 8 gap），高 ≈ 190px。
- 空态：「还没有角色卡」+ 两个引导按钮：「让 Agent 建卡」「从资产里选一张三视图图」。

### 4.6 节点锁定表达

节点卡片锁标记与底部工具条锁定区的分工见图 3；画布上的实际呈现见视觉稿 S1。

```mermaid
flowchart TD
  N["节点卡片 (NeoBaseNode)<br/>external-title 行右侧"]
  N --> L["锁标记 🔒 角色名 vN<br/>多角色时 +N 计数"]
  L --> TT["tooltip: 已锁定 林晚 v2 / 阿岐 v1"]
  N --> T2["底部工具条 NodeEditorToolbar"]
  T2 --> R["角色锁定区(槽位列表)"]
  R --> R1["🔒 林晚 v2  [换] [解]"]
  R --> R2["🔒 阿岐 v1  [换] [解]"]
  R --> R3["+ 添加配角(cast)"]
  R3 --> R4["超上限预检<br/>模型只允许 1 张参考图 → 禁用并提示"]
```

**图 3 · 节点锁定表达：卡片锁标记 + 底部工具条锁定区**

- 锁标记显示的版本号**必须来自绑定行**（`CharacterCardBinding.cardVersionId` → 版本号），**不得**显示卡当前版本。
- 现状的 `CharacterCardBindingBar`（挂 `CanvasPage` 顶部）**下线**，其能力迁入上述两处。

### 4.7 建卡 / 绑定 / 改卡流程

建卡四步见图 4；绑定与超上限预检见图 5；追加版本的影响面语义见图 6。向导界面见视觉稿 S3。

```mermaid
flowchart TD
  S1["1 选三视图图<br/>资产选择器 或 Agent 生成"] --> S2["2 选音色<br/>我的音色台账列表"]
  S2 --> S3["3 写锚点短语<br/>≥50 字 整串不可拆"]
  S3 --> S4["4 预览确认<br/>四格图 + 音色 + 锚点"]
  S4 --> C["保存 → 角色卡 v1"]
  S2 -.-> X["未登记音色不可选<br/>须先经 VoiceStudio 登记"]
```

**图 4 · 建卡向导：四步与产出**

```mermaid
flowchart TD
  B1["节点选中 → 底部工具条 角色锁定区"] --> B2["选角色卡(可多选)"]
  B2 --> B3{"槽位数 ≤ 模型 maxImageRefs ?"}
  B3 -->|是| B4["绑定 primary / cast:角色名"]
  B3 -->|否| B5["禁用并提示<br/>角色卡数 N 超过模型参考图上限 M<br/>超出角色: 乙"]
  B4 --> B6["节点锁标记出现"]
```

**图 5 · 绑定流程与超上限预检**

```mermaid
flowchart TD
  U1["详情抽屉 → 追加新版本"] --> U2["提交新 snapshot"]
  U2 --> U3["服务端追加 vN+1<br/>vN 逐字不变"]
  U3 --> U4["影响面提示(逐字沿用后端文案)<br/>旧绑定保持原版本，不自动标记过期、不自动重跑付费生成"]
  U4 --> U5["旧节点锁标记仍显示 vN"]
```

**图 6 · 追加版本的影响面语义**

## 5. 架构与契约

### 5.1 组件清单

| 组件 | 位置 | 职责 |
|---|---|---|
| `CharacterCardLibraryTab.vue` | `components/canvas/` | 资产库面板第三个 tab（网格 + 搜索 + 筛选） |
| `CharacterCardCell.vue` | `components/canvas/` | 库卡单元（四格缩略 + 徽标 + hover 操作） |
| `CharacterCardDrawer.vue` | `components/media/` | 详情抽屉（复用 `MediaInspectorDrawer` 模式） |
| `CharacterCardVersionChain.vue` | `components/canvas/` | 版本链 + 在用情况 |
| `CharacterCardLockMark.vue` | `components/canvas/` | 节点卡片锁标记（替代绑定条） |
| `CharacterCardLockPanel.vue` | `components/canvas/` | 底部工具条锁定区（槽位列表） |
| `CharacterCardArtifactCard.vue` | `components/agent/` | 回合角色卡产物卡 |

### 5.1.1 视觉规格（对齐视觉稿，禁止自造色值）

全部取值来自线上 `apps/web/src/styles/design-tokens.css`（深色主题 `data-theme='dark'`）：

| 用途 | 令牌 | 值 |
|---|---|---|
| 画布底 | `--lnk-surface-canvas` | `#131318` |
| 面板 / 抽屉底 | `--lnk-surface-base` | `#1a1a21` |
| 抬升面（卡片 / 输入框） | `--lnk-surface-raised` | `#1f2430` |
| 品牌主色（主按钮 / 选中 tab） | `--lnk-accent` | `#6d5dfc` |
| 品牌悬停 | `--lnk-accent-hover` | `#5b4ce6` |
| 表面积上的品牌文字 | `--lnk-accent-text` | `#a89dff` |
| 品牌弱底（徽标底） | `--lnk-accent-strong` / `--lnk-purple-700` | `#4a3bc4` |
| 分隔线 | `--lnk-border-default` | `rgba(255,255,255,.12)` |
| 主文字 | `--lnk-ink-50` | `#f7f8fa` |
| 次文字 | `--lnk-ink-400` | `#9aa3b2` |
| 弱文字 | `--lnk-ink-500` | `#7a8391` |
| 警告（超上限 / 旧版在用） | `--lnk-amber-400` | `#fbbf24` |
| 危险（归档 / 删除） | `--lnk-red-400` | `#f87171` |
| 透明区棋盘格 | `--neo-checker-a/b` | `#101013` / `#2e2e35` |

字号与圆角：标题 `20/16px SemiBold`、正文 `13px`、辅助 `11–12px`、徽标 `10px`；
圆角用 `--lnk-radius-sm/md/lg/xl`（6/8/12/16）；库卡单元宽 `140px`、缩略高 `80px`；
面板宽 `312px`；详情抽屉宽 `480px`；向导宽 `720px`。

字体：`Inter`（数字与拉丁，`JetBrains Mono` 承载版本号 v1/v2）+ `Noto Sans SC`（中文）。

**禁止**：为角色卡引入专属主题色、禁止 `rgba(0,0,0,#000)` 纯黑、禁止在卡片内出现三行以上信息层。

### 5.2 API 缺口（后端需补，均为小增量）

| # | 缺口 | 为什么必需 | 建议 |
|---|---|---|---|
| G1 | **用户侧音色列表端点缺失**（现仅 internal `POST /api/agent/internal/voice-profiles`） | 建卡向导第 2 步必须选音色 | `GET /api/voice-profiles` → 当前用户 `VoiceProfileRecord`（含 `source`/`refUrl`） |
| G2 | 角色卡「在用数 / 旧版在用数」未随列表返回 | 库卡角标与详情「在用情况」需要 | `GET /api/character-cards` 每项带 `bindingCount`、`staleBindingCount`；或加 `GET /api/character-cards/:id/usage` |
| G3 | 每模型 `maxImageRefs` 前端不可见（服务端有 `defaultMaxImageRefsForModel`） | 超上限预检要在**选卡时**禁用，而不是等 400 | 随模型列表下发 `maxImageRefs`，或前端复用共享包函数 |

> G3 复用共享包 `packages/shared/src/characterCardContract.ts` 的口径，保证前端提示与后端拒绝文案**同源**。

### 5.3 复用既有资产（不重造）

- 资产选择器：`/assets/mine`、`/assets/public`（`assets-api.ts`）。
- 抽屉范式：`MediaInspectorDrawer.vue`。
- 底部工具条：`NodeEditorToolbar.vue`。
- 节点外壳与角标：`NeoBaseNode.vue` + `NodeTaskCornerActions` + `NodeStatusInfoButton`。
- hover 收敛范式：`asset-hover-btn`。
- 确定性绑定回执范式：`AgentSelectionBindingChip.vue`（`confirmed` 唯一数据源）。
- 聊天产物卡范式：`AgentCanvasOutputs.vue` / `turnTimeline.ts` 的 `artifact` part。

## 6. 打样场景规格（逐项可验收）

### S1 建卡（零手填）
- 入口：资产库面板「角色卡」tab → 「新建角色卡」。
- 四步：选三视图图（资产选择器）/ 选音色（音色台账）/ 写锚点短语 / 预览确认。
- 验收：全程无自由文本 URL、无自由文本 profileId 输入框；未登记音色不出现在可选列表。

### S2 库卡浏览
- 验收：卡片显示四格 2×2 缩略、名称、`vN`、音色芯片；「有旧版在用」时角标可见；归档卡置灰且不可新绑定。

### S3 挂卡
- 入口：选中节点 → 底部工具条「角色锁定」区 → 「锁定角色卡」。
- 验收：挂卡后节点卡片出现锁标记，标记上的版本号与 `GET /api/character-cards/binding` 返回的 `versionNo` **逐字一致**。

### S4 多角色与超限
- 验收：选第 2 个角色且模型 `maxImageRefs=1` 时，该角色**不可选**，提示文案与后端拒绝文案同源（`角色卡数 N 超过模型参考图上限 M，超出角色：乙`）。

### S5 追加版本后的版本分离
- 验收：卡追加 v2 后，**仍绑定 v1 的节点锁标记继续显示 v1**；详情抽屉版本链标出「被 N 处使用」。

### S6 归档的影响面
- 验收：归档有绑定的卡时，弹窗逐字展示后端 `impact` 文案（含「不自动标记过期」「不自动重跑付费生成」）。

### S7 agent 产物卡
- 验收：agent `character_card_create` 成功后，回合出现角色卡产物卡（缩略 + 名称 + `vN` + 「锁定到节点」/「查看」）；`character_card_delete` 出现状态变更行并含影响面摘要。

## 7. 数据与状态变更

- 前端**不新增**持久化字段；全部状态来自服务端三处事实 + 端点返回体。
- 新增的本地状态仅：抽屉开合、筛选词、选择中的库卡 id（会话内 UI 态，不落库）。
- 角色卡产物卡需要新的 part 判别：复用 `artifact` part 并以 `metadata.kind === 'characterCard'` 区分（**不**按 nodeId upsert，角色卡不是节点）。

## 8. 纯函数与算法（含单测要求）

| 函数 | 位置 | 要求 |
|---|---|---|
| `characterCardSlotLabel(slot)` | `utils/characterCard.ts` | `primary`→`主角色`；`cast:乙`→`配角·乙`；单测覆盖 |
| `resolveLockedVersionNo(binding, versions)` | `utils/characterCard.ts` | 从绑定行解析版本号；**不得**回退到卡当前版本；缺版本返回 `null` |
| `canBindMoreRoles(current, maxImageRefs)` | `utils/characterCard.ts` | 超限判定与「超出角色」文案拼装，与共享包口径一致 |
| `isCharacterCardStale(card, bindings)` | `utils/characterCard.ts` | 判定「有旧版在用」角标 |
| `turnaroundCells(url)` | `utils/characterCard.ts` | 四格 2×2 裁切坐标（4 宫格），供库卡缩略 |

## 9. 文件级改动清单

**新增**：`components/canvas/CharacterCardLibraryTab.vue`、`CharacterCardCell.vue`、`CharacterCardVersionChain.vue`、`CharacterCardLockMark.vue`、`CharacterCardLockPanel.vue`、`components/media/CharacterCardDrawer.vue`、`components/agent/CharacterCardArtifactCard.vue`、`utils/characterCard.ts`（+ 对应 `.test.ts`）。

**修改**：`components/canvas/CanvasAssetPanel.vue`（加 tab）、`components/canvas/NodeEditorToolbar.vue`（加锁定区）、`components/canvas/NeoBaseNode.vue`（标题行加锁标记插槽）、`components/agent/turnTimeline.ts`（角色卡 part）、`services/character-cards-api.ts`（补 usage / 音色列表）、`pages/CharacterCardsPage.vue`（改管理台表格）。

**下线**：`components/canvas/CharacterCardBindingBar.vue` 及其在 `CanvasPage.vue` 的挂载。

**服务端补口**：G1/G2/G3（§5.2）。

## 10. 测试策略与验收标准

- 单元：§8 全部函数的 `.test.ts`（含 slot 解析、版本号不回退、超限文案与共享包一致）。
- 组件：`CharacterCardCell`（角标/置灰/hover 收敛）、`CharacterCardLockMark`（版本号取自绑定）、`CharacterCardDrawer`（版本链顺序与在用数）。
- 契约测试：角色卡端点返回形状（`cardId/versionId/versionNo`）与列表项 `bindingCount` 字段存在性。
- 目视验收：资产库 tab 展开态、节点锁标记 + 底部工具条锁定区、抽屉三段、回合产物卡、归档影响面弹窗。
- 回归门禁：现有 `CharacterCardsPage.test.ts` / `CharacterCardBindingBar.test.ts` 随下线同步调整或移除。

## 11. 风险

| 风险 | 缓解 |
|---|---|
| 绑定条下线导致既有用户找不到入口 | 资产库 tab 顶部给一条一次性的「角色卡」引导；管理台保留 |
| 前端超限预检与后端口径漂移 | 前端**复用共享包**函数，不复制常量（G3 同源） |
| 大量旧绑定在改卡后显示旧版本，用户以为「没生效」 | 锁标记 tooltip 明确「旧镜头仍锁 v1」；详情给「追加版本 ≠ 重跑旧镜头」说明 |
| 三视图缩略仍不足以辨识一致性 | 库卡提供点击放大到抽屉的 1×4 原图 |

## 12. 后续包 / 路线图

- **P3-1**（只读）：资产库 tab + 详情抽屉 —— 依赖 G1、G2。
- **P3-2**（读写）：节点锁标记 + 底部工具条锁定区 —— 依赖 G3。
- **P3-3**：聊天回合角色卡产物卡 + 状态变更行。
- **P3-4**：`/character-cards` 管理台表格化 + 批量追加版本/归档。
- **P3-5（可选）**：从资产一键「生成三视图」（接 `turnaround-image-pipeline` 既有规格）。

## 13. 配图规范自检

- 文档含 6 张 Mermaid 结构图，图号 1–6 连续且唯一；每图均有图注（位于图上一行）；均在正文被引用。
- 视觉稿已由 Ardot 出稿：5 张 PNG 落盘 `assets/character-card-ux/`（S1–S5），可编辑设计文件见 §0.1。
- 校验命令：`pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-30-character-card-ux-design.md`。
