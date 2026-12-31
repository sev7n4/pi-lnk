# 角色卡画布复合节点 · 锁定边落地规格（乙方案 / V1）

状态：待实施（本轮已拍板的部分：乙方案 + D1 推翻 + V1 信息承载 + 颜色分工 + 节点侧胶囊去留）
日期：2026-12-30
前序规格：`2026-12-29-character-card-lock-design.md`（P0/P1/P2 已上线）、`2026-12-30-character-card-ux-design.md`（第 2 轮 UI/UX 设计稿，已被本规格部分取代）
讨论材料：`docs/superpowers/specs/assets/character-card-ux/v2/`（12+4 张截图稿、README 多轮裁决记录）

---

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | ER 图 | 角色卡版本链与绑定记录的新增字段 |
| 图 2 | 结构图 | 连线建绑定 / 解绑 / 落后告警的完整链路 |
| 图 3 | 结构图 | 画布上角色卡复合节点与锁定边的空间关系 |

---

## 1. 背景与本轮裁决

### 1.1 已生效的产品裁决（第 3/5 轮对话）

| # | 裁决 | 状态 |
|---|---|---|
| C1 | SSE 对话流产物卡 = **B′ 分栏精简版**（左图 288×144 = 2:1 原比例零裁切 / 右栏仅名称 + 音色胶囊 + 当前版本 / 底条 🔒 + 🕐 图标） | ✅ 已定稿并落地（见 §8.1.2） |
| C2 | 绑定机制 = **乙方案**：绑定是 SSOT，连线是视图 | ✅ 已确认 |
| C3 | **正式推翻 D1**「画布不做角色卡节点类型」⇒ 画布角色卡 = **复合节点** | ✅ 已确认 |
| C4 | 锁定边信息承载 = **V1**（线上小锁徽标 + 节点侧锁标记） | ✅ 本轮确认 |
| C5 | 颜色分工：**紫 = 锁定 / 琥珀 = 版本落后 / 灰 = 普通引用** | ✅ 本轮确认 |

### 1.2 本轮新增裁决

| # | 裁决 | 理由 |
|---|---|---|
| **C6** | **视频/图片节点上的浮层锁胶囊取消**。锁标记改放**节点标题栏内**（`neo-node-external-title`，节点外部，不压画面） | 用户反馈浮层胶囊遮挡分镜画面（截图：S-012 三视图左下角被压）。视频节点的核心信息是画面本身，任何浮层都是污染；标题栏是既有元信息区，已有 icon / title / status / incomplete badge / repair badge，加锁标记与既有模式一致 |
| **C7** | 编辑态（长按 → 图片/语音 studio → 每次更新产生新版本）**本轮不做** | 用户明确「编辑态先不着急」 |

### 1.3 为什么节点侧只需要「锁 + 版本」

浮层胶囊原本承载「角色名 + 版本 + 槽位」三段信息。取消浮层后信息不丢，而是分流到三个零遮挡位置：

| 位置 | 承载 | 何时可见 |
|---|---|---|
| 节点标题栏锁标记 | 🔒 + 版本号（多角色时 `🔒 2`） | 常驻 |
| 节点标题栏锁标记 tooltip | 角色名 + 版本 + 槽位 + 落后原因 | 悬停 |
| 边上的锁定徽标（V1） | 🔒 + 版本号 | 常驻（连线时） |
| 选中节点后的 dock 参考芯片 | 图芯片 + 声芯片（对应角色卡的参考图与音色） | 选中时 |

---

## 2. 数据模型变更

### 2.1 `CharacterCardBinding` 新增两个可空字段

```
model CharacterCardBinding {
  // …既有字段：id / userId / sessionId / nodeId / slot / cardVersionId / createdAt / updatedAt
  sourceNodeId  String?   // 画布上「角色卡复合节点」的 id（角色卡不在画布时为空）
  edgeId        String?   // 对应的画布边 id（边是绑定的视图，不是真相）
  @@unique([sessionId, nodeId, slot])   // 既有唯一键不变
}
```

**语义分工（乙方案的落地口径，见 图 1）**：

- `cardVersionId` = **真相**：绑定钉住的是角色的**某一个版本**，不是「卡当前版本」。卡片后续更新产生新版本时，旧绑定仍钉旧版 ⇒ 角色不漂移。
- `sourceNodeId` = **来源**：这条绑定是把「哪个角色卡节点」钉到「哪个目标节点」。
- `edgeId` = **视图锚点**：画布边用它把绑定渲染成锁定边；边被删除时用于级联解绑。

> ⚠️ **不变量**：绑定的存在**不依赖**边存在。反之不成立——边存在但绑定缺失 ⇒ 只是普通输入引用（灰实线）。这保证「先绑后连边」「边在画布外」（SSE 侧绑定、管理台侧绑定）两种情形都能成立。

### 2.2 `NodeType` 新增 `characterCard`

> ⭐ **agent 工具已存在**（`services/pi-runtime/src/tools/character-card.ts`：`character_card_list/get/create/update/delete/bind`）⇒ 本轮**零改动**。它们走既有 REST 端点，参数面不变。

```
export type NodeType = 'image' | 'video' | 'audio' | 'text' | 'characterCard'
```

`packages/shared/src/index.ts` 的 `NodeType` 与 `packages/shared/src/agentContract.ts` 的 `NODE_TYPES` 文件头互相注明「改一处必须改另一处，否则画布动作会被静默丢弃」——**但本轮只改 `NodeType`**：

- `NODE_TYPES` 是 **agent 计划变更集**的白名单。加 `characterCard` ⇒ agent 可以凭空造出
  一个**没有角色卡版本、没有三视图、没有音色**的空壳节点（角色卡节点的数据必须来自真实角色卡资产）。
- 故本轮**不加** `NODE_TYPES`。角色卡节点的数据来源只有一条合法路径：
  用户在画布「添加节点 → 角色卡」里**选一张已有角色卡** ⇒ 节点定格该卡的当前版本。

（这与「保留 ≠ 允许新建」的既有纪律一致：`nodeRefs.ts` / `selectionBatchGenerate.ts` 的注释已写明
「⛔ 保留 ≠ 允许新建：新建侧由 Nest 的 CREATABLE_NODE_TYPES 把闸」。）

**图 1 · 角色卡版本链与绑定记录的新增字段。左侧是只追加的版本链（v1/v2/v3 永不原地改写），右侧是绑定记录新增的两个可空字段；`cardVersionId` 是唯一的真相来源，绑定指向哪一版就锁哪一版。**

```mermaid
erDiagram
    CharacterCard ||--o{ CharacterCardVersion : "只追加"
    CharacterCardVersion ||--o{ CharacterCardBinding : "被绑定"
    Session ||--o{ CharacterCardBinding : "会话作用域"

    CharacterCard {
        string id PK
        string userId
        string name
        string status
        string currentVersionId "当前版本指针"
    }
    CharacterCardVersion {
        string id PK
        string cardId FK
        int versionNo
        string turnaroundUrl "唯一一张三视图 2:1"
        string anchorPhrase
        string voiceProfileId
    }
    CharacterCardBinding {
        string id PK
        string sessionId FK
        string nodeId "目标节点=被锁定的镜头"
        string slot "primary | cast:role"
        string cardVersionId FK "真相：钉住哪一版"
        string sourceNodeId "NEW 角色卡复合节点 id"
        string edgeId "NEW 对应画布边 id"
    }
```

### 2.3 角色卡复合节点的节点数据

画布节点 `type = 'characterCard'`，`data` 字段：

| 字段 | 类型 | 含义 |
|---|---|---|
| `characterCardId` | string | 角色卡 id（user 级资产） |
| `characterCardVersionId` | string | **节点创建时定格**的版本 id ⇒ 节点本身就是版本冻结点 |
| `versionNo` | number | 冗余的版本号（渲染用，避免二次请求） |
| `turnaroundUrl` | string | 三视图图 URL（2:1 单张） |
| `voiceProfileId` | string | 音色 id |
| `voiceRefUrl` | string? | 音色试听 URL |
| `anchorPhrase` | string | 锚定短语（注入用） |
| `label` | string | 显示名（角色名） |

> **版本冻结点**：节点定格版本 ⇒ 后续角色卡更新到 v2 时，节点仍显示 v3（即节点自己钉的那版）。要让新版本生效，需显式「升级节点版本」操作（属编辑态，本轮不做）。

---

## 3. 锁定边：语义与渲染

### 3.1 语义

锁定边 = **一条普通画布连线 + 锁定语义徽标**。它不是新的连线类型，而是 `CharacterCardBinding` 的视图投影。

| 边 | 判定 | 线型 | 颜色 | 徽标 |
|---|---|---|---|---|
| 普通输入引用 | 无绑定记录 | 2.5px 实线 | 中性灰 `--lnk-canvas-edge-strong` | 无 |
| **锁定边（最新）** | 有绑定，且绑定版本 == 角色卡当前版本 | 2.5px **虚线 6/6** | **紫** `--lnk-accent` | 🔒 + 版本号（线上小徽标） |
| **锁定边（版本落后）** | 有绑定，且绑定版本 < 角色卡当前版本 | 2.5px 虚线 6/6 | **琥珀** `--lnk-warning` | 🔒 + 版本号（琥珀描边） |

### 3.2 视觉规格

| 元素 | 规格 |
|---|---|
| 锁定边线 | `stroke-width: 2.5px`（继承 `.vue-flow__edge-path`）、`stroke-dasharray: 6 6`、`stroke: var(--lnk-accent)` |
| 落后态线 | 同线型，`stroke: var(--lnk-warning)` |
| 线上徽标（V1） | 高 20、padding `0 7px 0 5px`、radius-full、实心 `--lnk-accent-strong` + 白字；落后态改 `--lnk-warning-bg` 底 + `--lnk-warning` 字 + 描边；含 🔒 图标（11px）+ 版本号（mono） |
| 节点标题栏锁标记 | 高 18、padding `0 6px 0 4px`、radius-full、**表面色系**（`--lnk-surface-raised` + `--lnk-border-default`，因它不在图上，不需要恒深底）；落后态边框/图标转 `--lnk-warning`；多角色时显示 `🔒 2` |
| 图标 | 🔒 11px；文案 10–11px |

### 3.3 颜色分工（C5 确认）

- **紫** = 角色锁定语义族（锁定边、锁定徽标、锁定芯片）
- **琥珀** = 版本落后告警
- **中性灰** = 普通引用（既有 `--lnk-canvas-edge-strong`）

与既有 `--lnk-canvas-edge-selected`（选中边紫实线）靠**线型 + 粗细**区分：选中 = 实线加粗，锁定 = 虚线。

---

## 4. 画布角色卡复合节点

### 4.1 形态

三视图图（2:1，`object-fit: contain` 零裁切）+ 右侧信息栏 + 底部状态行，与 SSE 产物卡 B′ **同一套尺寸口径**（空间关系见 图 3）：

| 区域 | 规格 |
|---|---|
| 节点总宽 | 280（与图片节点一致） |
| 三视图区 | 280 × 140（2:1 原比例，`contain`） |
| 信息栏 | 角色名（15px）+ 音色胶囊（播放键 22px + 声纹 + 时长） |
| 底部状态行 | 「🔒 被 N 处锁定」+ 版本徽标 `v3` |
| 被锁定数角标 | 由**该节点作为 sourceNodeId 被多少条绑定引用**决定 |

### 4.2 音色胶囊的波形约束（实测硬约束）

线上 `MobileNodeWaveform` = **64 根条 / gap 2px / min-width 2px ⇒ 最小宽 ≈254px**。角色卡节点的紧凑胶囊放不下 64 根（会溢出并压住时长文本）。真实实现支持 `useNodeWaveform({ count })` 自定义峰值数 ⇒ 紧凑胶囊按宽度取 **18 根**，形状同源。

**图 3 · 画布上角色卡复合节点与锁定边的空间关系。角色卡节点是绑定关系的来源（sourceNodeId），目标镜头节点是接收方；两者之间由一条锁定边连接，边上的小锁徽标标明被钉住的版本；目标节点在标题栏内显示自己的锁标记，画面本身不留任何浮层。**

```mermaid
flowchart LR
    subgraph CC["角色卡复合节点（source）"]
        A1["三视图图 280x140"]
        A2["音色胶囊"]
        A3["v3 · 被 N 处锁定"]
    end
    subgraph TG["目标镜头节点（target）"]
        B1["画面"]
        B2["标题栏：🔒 v3"]
    end
    CC -->|"锁定边：紫虚线 + 🔒 v3"| TG
    TG -->|"dock 参考芯片"| C1["图芯片"]
    TG -->|"dock 参考芯片"| C2["声芯片"]
```

---

## 5. 交互契约：连线即绑定

### 5.1 建绑定

用户在画布上从**角色卡节点**的 source handle 拖线到**目标节点**的 target handle：

1. 画布按既有流程创建边（`add_edge` 走 `transactGovernedCanvasOps` 落 `canvasData`）；
2. 前端同步调用 `POST /character-cards/bind`，携带
   `{ sessionId, nodeId: 目标节点, slot: 'primary', cardVersionId: 节点定格版本, sourceNodeId: 角色卡节点 id, edgeId: 新边 id }`；
3. 绑定失败时**回滚该边**（删除刚创建的边），避免出现「有边无绑定」的幽灵锁定边。

**图 2 · 连线建绑定、解绑与版本落后告警的完整链路。上半是建绑定的三步（建边 → 落绑定 → 失败回滚），下半是解绑与落后告警两条支路；版本冻结发生在绑定写入的那一刻，之后角色卡更新不影响已有绑定。**

```mermaid
flowchart TD
    A["用户从角色卡节点拖线到目标节点"] --> B["画布创建边 add_edge"]
    B --> C["POST /character-cards/bind<br/>sourceNodeId + edgeId + cardVersionId + slot"]
    C -->|成功| D["绑定落库 = 真相<br/>锁定边渲染为紫虚线 + 🔒 版本"]
    C -->|失败| E["回滚刚创建的边<br/>不留幽灵锁定边"]
    F["删除锁定边"] --> G["按 edgeId 解绑<br/>目标节点不再被注入"]
    H["角色卡更新产生新版本 vN+1"] --> I["既有绑定仍钉旧版<br/>不动"]
    I --> J["锁定边转琥珀 + 节点锁标记转琥珀<br/>= 版本落后告警"]
```

### 5.2 解绑

删除一条锁定边 ⇒ 按 `edgeId` 解绑（`DELETE` 语义复用既有 `bind` 端点的 `action: 'unbind'` 路径 + `edgeId` 定位）。

⚠️ **普通边删除不得误伤绑定**：只有「存在绑定且 `edgeId` 匹配」的边才触发解绑。

### 5.3 生成期注入不变式（**本轮零改动**）

绑定建立后，平台在图片/视频/音频生成时自动注入三样东西，三处强制点保持不变：

1. 该版本三视图 URL 作参考图；
2. `anchorPhrase` 逐 beat 写入提示词并校验整串命中；
3. `voiceProfileId` 作音色（`cast:<role>` 覆盖该角色对白音色）。

强制点：`proposeGeneration` 归一化注入 + `startImageGeneration` / `startVideoGeneration` / `startAudioGeneration` 三处 provider 调用前二次校验。

**本轮只改「绑定怎么来 / 怎么显示」，不改「绑定怎么生效」** ⇒ 生成链路的既有测试全部应保持绿。

---

## 6. 清理旧实现

| 文件 | 处置 | 理由 |
|---|---|---|
| `apps/web/src/components/canvas/CharacterCardBindingBar.vue` | **删除**（含 `.test.ts`） | 第 2 轮方案的「节点级锁定绑定条」（页面底部浮条），与 C2/C3/C6 冲突：锁定信息已由锁定边 + 标题栏锁标记承载，保留会出现两套并存的锁定入口 |
| `apps/web/src/pages/CanvasPage.vue` 中 `CharacterCardBindingBar` 挂载 | **删除** | 随组件删除 |
| `apps/web/src/pages/CharacterCardsPage.vue`（+ `.test.ts`）+ `/character-cards` 路由 | **保留，本轮不动** | 它是角色卡的**用户级管理入口**（库/详情/影响面），与「画布角色卡 = 复合节点」不冲突；本轮新方案未提供等价的 CRUD 入口，删除会让角色卡失去唯一的 UI 创建/查看路径。⚠️ 若后续做编辑态，此页应与编辑态一并重设计，而非现在删 |

**保留不动**：`packages/shared/src/characterCardContract.ts`、后端 `character-card/*` 全部、`character-cards-api.ts`（新实现仍调用同一批 REST 端点）。

---

## 7. 令牌要求

| 用途 | 令牌 | 备注 |
|---|---|---|
| 锁定边线 | `--lnk-accent` / `--lnk-warning` | 主题成对，L2 已有 |
| 线上锁定徽标底/字 | `--lnk-accent-strong` / `--lnk-text-on-accent` | L2 已有 |
| 落后态徽标 | `--lnk-warning-bg` / `--lnk-warning` / `--lnk-warning-border` | L2 已有 |
| 节点标题栏锁标记 | `--lnk-surface-raised` + `--lnk-border-default` + `--lnk-text-secondary` | **表面色系**（不在图上，不需要恒深底） |

> ✅ **本轮无新增令牌**。特别是：锁标记已从「浮在图片上」移入标题栏 ⇒ **不再需要**恒深底浮层令牌（`--lnk-media-overlay-scrim` 那条令牌缺口自然消解）。`design-token.test.ts` 无需改动。

---

## 8. 验收判据

| # | 判据 | 落点 |
|---|---|---|
| A1 | `CharacterCardBinding` 新增两字段且可空；既有唯一键不变 | migration + repository |
| A2 | `POST /character-cards/bind` 接受 `sourceNodeId` / `edgeId` 并落库 | service + repository |
| A3 | 新增会话级绑定查询端点，返回每条绑定的：slot / 角色名 / 绑定版本号 / 角色卡当前版本号 / **是否落后** / sourceNodeId / edgeId | controller + service |
| A4 | `NodeType` 含 `characterCard`；**`agentContract.NODE_TYPES` 本轮刻意不加** ⇒ agent 不得凭空造角色卡节点（会造出无绑定的空壳）。角色卡节点由用户在画布「添加节点 → 角色卡」显式创建 | shared |
| A5 | 角色卡复合节点能渲染（三视图 + 音色胶囊 + 版本 + 被锁定数） | 新组件 + NodeRenderer 映射 + neoNodeMeta |
| A6 | 锁定边 = 紫虚线 + 线上小锁徽标；版本落后时转琥珀 | 边样式 + 徽标渲染 |
| A7 | 目标节点**画面上无任何浮层锁胶囊**；锁标记在标题栏内 | NeoBaseNode 标题栏 |
| A8 | 从角色卡节点拖线 ⇒ 自动建绑定；建绑定失败 ⇒ 边被回滚 | 画布连线 hook |
| A9 | 删除锁定边 ⇒ 解绑；删除普通边 ⇒ 不误伤绑定 | 同上 |
| A10 | 生成期注入行为**零变化**（既有 lock service / contract 测试全绿） | 既有测试 |
| A11 | `CharacterCardBindingBar.vue` 及其引用已从代码库移除 | 清理 |
| A12 | 令牌零新增；`design-token.test.ts` 绿 | 令牌 |

---

## 8.1 落地实况（实现完成后回填）

| 规格条目 | 实际落点 |
|---|---|
| A1 绑定两字段 | `apps/server/prisma/schema.prisma` + migration `20261230220000_character_card_binding_edge` |
| A2 bind 接受新字段 | `character-card.repository.ts: upsertBinding(userId, sessionId, nodeId, slot, cardVersionId, sourceNodeId?, edgeId?)`（**只在显式传入时覆盖**，避免历史绑定锚点被写空） |
| A3 会话绑定查询 | `GET /character-cards/session-bindings?sessionId=` ⇒ `CharacterCardService.getSessionBindings`（返回 boundVersionNo / currentVersionNo / stale） |
| A4 节点类型 | `packages/shared/src/index.ts` 的 `NodeType` 加 `characterCard`；`NODE_TYPES` **不加**（见上） |
| A5 复合节点       | `CanvasNodeCharacterCard.vue` + `neoNodeMeta.ts` 注册；创建入口 = `NodePanelDock` 菜单 → `CharacterCardPickerDialog.vue`（**不走 `NodeRenderer`**：该文件是「PC 画布 legacy 分派点」，其 legacy 成员被架构裁决冻结为 4 个媒体节点，角色卡属新架构复合节点 ⇒ 与 `group` 节点同款，在 vue-flow 的 `node-types` 层直接登记） |
| A6 锁定边 | `utils/edgeHighlight.ts: annotateEdgesWithCharacterLocks`（class + VueFlow edge label 胶囊）+ `styles/neo-node.css` 的 `.neo-edge-lock` |
| A7 零遮挡锁标记 | `NeoBaseNode.vue` 标题栏内 `data-testid="node-character-card-lock"`；判据断言它**不在 `.neo-node` 内** |
| A8 连线建绑定 | `CanvasPage.onConnect` ⇒ `bindCharacterCardEdge(source, target, edgeId)`；失败**回滚该边** |
| A9 删边解绑 | `CanvasPage.deleteEdgeById` 按 `edgeId` 解绑；`handleDeleteSelection` 按 nodeId/sourceNodeId 级联解绑 |
| A10 生成期注入零变化 | `character-card-lock.service.ts` 与 `characterCardContract.ts` **本轮零改动** |
| A11 旧实现清理 | 删除 `CharacterCardBindingBar.vue` + `.test.ts` + CanvasPage 挂载 |
| A12 令牌零新增 | 本轮**无新令牌**（锁标记已移入标题栏 ⇒ 不再需要「浮图恒深底」令牌，§7 那条缺口自然消解） |

⚠️ **边 id 一致性**（实现关键）：前端 `onConnect` 用 `e-${source}-${target}`，服务端
`edgeIdOf(source, target)` 同规则 ⇒ 两端算出同一个边 id，绑定才能反查到边。
（这是「绑定 = SSOT、边 = 视图」能成立的前提。）

⚠️ **移动端**：角色卡节点在移动端**沿用同一组件**（不做磁贴降级）⇒ 它不参与
移动端的 viewer/editor 意图判定（`MobileNodeViewableType` 不含 `characterCard`）。
移动端的 viewer/editor 意图判定（`MobileNodeViewableType` 不含 `characterCard`）。

### 8.1.1 生产取证（PR #1191 · merge `4dd270401`）

**部署**：master 合并 ⇒ `deploy.yml` 自动跑（api + web）；`services/pi-runtime` **未触及** ⇒ 不发 runtime
（线上 runtime tag 仍为 `8ec6e7ce4`，`healthz` ok；该镜像内容与本 PR 无关）。
生产 api 容器 = `lnkpi-api:4dd270401`（healthy）。

| 取证层 | 手段 | 结果 |
| --- | --- | --- |
| **migration** | 先按生产形态（db-push 库 + 历史 migration 全 resolve）演练 `migrate deploy`，再在生产库读 `PRAGMA table_info` | `sourceNodeId` / `edgeId` 两列 + 两索引已落地；既有唯一约束 `CharacterCardBinding_sessionId_nodeId_slot_key` 完好 |
| **真实 dist 行为** | 容器内 import 镜像里的 `character-card.service.js`，在**生产库副本**上跑 bind → 读事实 → 落后判定 → 两路解绑 | **31/31 PASS**（含 stale 口径、版本冻结不被破坏、跨用户解绑 Forbidden、老口径 `nodeId+slot` 向后兼容） |
| **API 路由** | `GET /api/character-cards/session-bindings` | 401（AuthGuard 拦住 = 路由存在）；反向对照不存在的路径返 404 |
| **前端产物** | 从线上 `index-*.js` 枚举全部懒加载 chunk 后逐个取回 grep（**只看主入口会漏**） | `CanvasPage-*.js` 同时命中新串（`cc-node-wave` / `正在读取角色卡`）与**改动前就有**的对照串（`duplicate-upstream`）⇒ 确认是承载画布页的 chunk 且带新代码；CSS 含 `neo-edge-lock` / `neo-node-card-lock` |
| **端到端** | `deploy/prod-character-card-lock-verify.py`：登录 → 建角色卡 → 建画布 → ops 通道写角色卡节点 + 锁定边 → 建绑定 → 读事实 | **13/13 PASS** |
| **浏览器目视** | 无头 Chrome（CDP，零依赖）打开生产画布做**程序化 DOM 断言** + 截图 | **12/12 PASS** |

**浏览器目视断言明细**（这是 C6「零遮挡」唯一的硬证据）：

| 断言 | 实测 |
| --- | --- |
| 角色卡节点渲染 | 标题栏「锁定取证卡-1798642985」/ 底栏「已锁定 1 处」/ 版本徽标 `v1` |
| 三视图 2:1 零裁切 | `natural=800×400`（2:1）+ `object-fit:contain` + 渲染盒 `210×105`（2:1）⇒ 无裁切无留白 |
| 音色胶囊不溢出 | 波形 **18 根**（紧凑胶囊按宽度取峰，非线上 64 根） |
| **节点标题栏锁标记** | `data-testid="node-character-card-lock"` **仅 1 个**，归属 `shot-01`（目标节点），文案 `🔒 v1`，tooltip `锁定取证卡-1798642985 v1 · 主角` |
| **C6 零遮挡** | 画面区（`.cc-node-media`）内匹配 `lock/capsule/badge/overlay/scrim` 的元素数 = **0**；锁标记不在画面区内 ⇒ 视频/图片节点上的浮层锁胶囊已彻底去除 |
| 锁定边 | `neo-edge-lock` 边 1 条，`stroke-dasharray = 6px, 6px`（紫虚线），线上徽标 `🔒 v1` |

⚠️ **角色卡节点自己不带锁标记**：它是绑定的**来源**，标题栏只有类型图标 + 名称；
「被锁定」信息走节点底栏的「已锁定 N 处」。目标节点才带标题栏锁标记。

⚠️ **角色卡节点落库走 ops 通道**：带 `canvasData` 的 `PUT /sessions/:id` 已进入弃用期（只打点不落库），
客户端写面 = `PATCH /sessions/:id/canvas`（`add_node` / `add_edge` / `set_viewport`）。
`add_node` 的 `nodeType` **不**受 `agentContract.NODE_TYPES` 约束（那个白名单只管 agent 动作）⇒
`characterCard` 可正常落库；但 `status` 属服务端专属键（`SERVER_OWNED_NODE_DATA_KEYS`）会被客户端 PATCH 剥除（对本功能无影响）。

### 8.1.2 SSE 产物卡 B′ 落地（第 7 轮）

**裁决**：C1 定稿的 **B′ 分栏精简版**正式落地（从 §10 非目标移至已实现）。

| 层 | 落点 | 口径 |
| --- | --- | --- |
| 自包含快照 | `CharacterCardService.create` / `update` 返回附 `name` / `turnaroundUrl` / `voiceProfileId` / `voiceRefUrl` / `voiceSource` | 角色卡是 user 级资产、无 `node_status`/`artifact` 事件 ⇒ 让 `tool_result` 单帧自包含，**live SSE 与历史 executionEvents 重放同源**、零异步回读、零第二份真相 |
| 时间线派生 | `turnTimeline.ts` 新增 `kind:'character_card'` part + `parseCharacterCardToolResult` | 由 `character_card_create`/`character_card_update` 的成功 `tool_result` 派生；稳定 id `character-card:<cardId>` ⇒ update 追加版本时原地刷新；失败回执不派生；不计入「已生成 N 个产物」 |
| 渲染 | `AgentCharacterCardB2.vue` + `AgentTurnTimeline.vue` | PC 440×188（左图 288×144 = 2:1 `contain` 零裁切 / 右栏 152 仅类型徽标 + vN + 名称 + 18 根波形音色胶囊 / 底条 🔒+🕐 纯图标 + tooltip + 唯一 CTA）；窄栏/移动端用 container query 切上下结构（图上 2:1 整张 + 紧凑信息条） |
| CTA 接线 | `CANVAS_ADD_CHARACTER_CARD_BY_ID_KEY` → `CanvasPage` | 「锁定到节点」按 cardId 回读角色卡并投影成画布角色卡复合节点；**只投影、不建绑定** —— 绑定仍由用户拖线完成（乙方案不变式） |
| 令牌 / 零遮挡 | 全 `--lnk-*` 令牌；音色胶囊在右栏内（不压图面） | 与画布角色卡节点 `CanvasNodeCharacterCard.vue` 同一套尺寸语言；无 `voiceRefUrl` 时禁用播放、时长保持 `00:00`（不造假） |

⚠️ **pi-runtime 零改动**：runtime 原本就透传 `res.data`（`services/pi-runtime/src/tools/character-card.ts` 的 `call()`），服务端扩展返回值即自动进入 `tool_result` ⇒ 无需发版 runtime。

**生产取证（PR #1193 合并 `19bc13bff` + PR #1195 合并 `55670c7a1`）**：

| 层 | 取证方式 | 结果 |
| --- | --- | --- |
| 后端真实 dist 行为断言 | 容器内 import `/app/apps/server/dist/agent/character-card/character-card.service.js` + 生产库副本，断言 `presentationSnapshotOf` 与 `create`/`update` 返回 B′ 快照字段 | **12/12 PASS** |
| 前端产物 | 从入口枚举全量懒加载 chunk 逐个 grep（`AgentTurnTimeline-*.js` 命中 `sse-cc-b2__split` / `sse-cc-turnaround` / `锁定到节点`；`useNodeWaveform-*.js` 命中 `character-card:`），CSS 产物 `AgentTurnTimeline-*.css` 命中 `sse-cc-b2__duration` / `sse-cc-b2__wave i` | HIT |
| 浏览器历史重放 DOM + 目视 | 零依赖 CDP 打开测试会话（侧栏默认关闭 ⇒ 先点 `.agent-fab` 展开 AgentSideRail），由 `character_card_create tool_result` 历史重放渲染 B′ 卡 | **10/10 PASS**：440×190（稿面 440×188 内容 + 上下 1px 边框；实测定稿稿面 `B2-sse-desktop.html` 同为 440×190）、`简宁 v3`、18 根波形、2:1 `contain` 零裁切（400×200 → 287×144）、底条 🔒/🕐 tooltip、唯一 CTA、画面区零浮层、波形零溢出且时长单行 |


---

## 9. 风险与不变式

| 风险 | 处置 |
|---|---|
| **双写不一致**：边（canvasData）与绑定（DB 表）两个存储 | 绑定是真相；边缺失不丢绑定；边存在无绑定 ⇒ 普通引用（灰实线）。建立时绑定失败 ⇒ 回滚边（双向都不留残影） |
| **版本落后误报**：卡片更新 v2 后，所有旧绑定都成「落后」 | 这是**预期语义**（旧镜头仍用旧版，是不变式而非缺陷）。琥珀只提示、不自动改绑 |
| **边 id 与 canvasData 边 id 不一致** | 建绑定时由前端把**实际创建出的边 id** 传给后端，两侧同源 |
| **多角色同框**：同框双人各一条锁定边 | 靠 `slot` 区分（`primary` / `cast:<role>`）；建边时选槽位，默认 `primary` |
| **删除角色卡节点导致绑定悬空** | 绑定 `sourceNodeId` 可空 + 删节点时按 `sourceNodeId` 级联解绑（须显式实现，不得留悬空绑定） |

---

## 10. 非目标（本轮明确不做）

> 📌 **2026-12-31 续接**：下表前三项（编辑态 / 管理台重设计 / 锁定边噪音开关）已由 `2026-12-31-character-card-edit-state-and-governance-design.md` 承接落地；SSE 状态变体同在该规格。原「本轮不做」作为历史裁决保留。

| 项 | 理由 |
|---|---|
| 编辑态（长按 → 图片/语音 studio → 每次更新产生新版本） | C7 用户明确暂缓 |
| 角色卡管理台（`CharacterCardsPage`）重设计 | 本轮不动（见 §6） |
| 锁定边噪音治理开关（「显示锁定边」） | 短剧规模下的真实需求，但属画布工具栏增强，可在锁定边落地后单独一轮 |
| 角色卡 agent 工具的**参数面**扩展 | 工具**已存在**于 `services/pi-runtime/src/tools/character-card.ts`（6 个：`character_card_list/get/create/update/delete/bind`）⇒ 本轮**零改动**。⚠️ 但 agent 的 `character_card_bind` 只传 `sessionId/nodeId/slot/cardVersionId`，**不经连线** ⇒ 该绑定没有 `edgeId` ⇒ 画布上**不出现锁定边**，只在**节点标题栏锁标记**上可见（锁标记来自绑定事实，不依赖边）。这是乙方案的必然结果：边是视图，agent 不连线就没有边；agent 若要产生锁定边视图，需它同时在画布上 `add_edge`（属独立增量） |
