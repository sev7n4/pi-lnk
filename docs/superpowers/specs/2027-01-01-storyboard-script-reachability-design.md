# 规格：分镜脚本结构化表单的写入通路与常驻入口（解死锁）

日期：2027-01-01
状态：**已拍板（2027-01-01 用户裁决「按推荐」：B 为主 + A 兜底 + 编辑器内选目标模型）· 可进入实施**
前置：
- `2026-12-31-drama-storyboard-structured-script-form-design.md`（结构化分镜脚本表单，已上线 #1209）
- `2026-12-28-seven-step-chain-p3-design.md`（S5 发现走 `data.storyboard` 数据驱动）
- 2026-12-29 用户裁决「**画布零新增入口**」：画布不承载起步链路 UI，链只由 skill 参数卡回答自动建立

## 1. 背景（2026-12-31 生产验收实证）

验收会话 `cmybijiqx000tmv01t9vo7mrj`（3 轮对话，5 份产物已落画布）实测到两处**结构性不可达**与一处**按裁决不修**：

| # | 断点 | 实证 |
|---|---|---|
| D-1 | **表单入口死锁** | `CreationChainStrip.vue` 的「编辑分镜脚本」只在 `stage.stageId === 'S5' && stage.artifactNodeId` 渲染；`artifactNodeId` 来自 `executeDiscoveredStage` 的 S5 发现；`discoverS5` 只认带 `data.storyboard` 对象的 `text` 节点；而 `data.storyboard` 的**唯一写者是这张表单**（客户端 `update_node`）。⇒ 没有第一个写者，入口永远不出现 |
| D-2 | **模型闸死锁** | 编辑器可保存的前提是 `capabilities` 非空，它只由 `modelKey` 解析（`useStoryboardScript`）；`modelKey` 只来自 `data.storyboard.modelKey` —— 但全仓**没有任何生产者**：UI 无模型选择器、`directive.storyboard` 无注入方、agent 工具白名单（`upsert_media_node`: target_type/prompt/title/node_id/content/format）写不了 `data.storyboard`。⇒ `canSave` 恒 false |
| D-3 | 无链不可达（**不修**） | 链路条只在有链时渲染；链由 `autoCreateFromParameterAnswer`（skill 参数卡 `format/duration` 回答）建立。2026-12-29 裁决「画布零新增入口」⇒ 本次**不**在画布上新增任何起步/编辑入口；产品路径 = 标准创作流程答参数卡 ⇒ 有链 |

## 2. 目标与范围（本次实施）

**B（主）**：给 agent 一条合规的 `data.storyboard` 写入通道，只写**机检输入元数据**（`modelKey` / `gatewayModelId`）：

- `upsert_media_node` 新增可选参数 `storyboard: { model_key?: string; gateway_model_id?: string }`（仅 `target_type === 'text'`）；
- 服务端 `upsertMediaNode` 把 `model_key` 用 `normalizeModelRef('video', …)` 归一，并校验在用户可选视频模型清单内（`selectableModels(userId).video`，与 `update_node` 的 R-2 / R-3 同口径、同真源），写 `data.storyboard = { ...原有 meta, modelKey, gatewayModelId? }`；
- 非 `text` 节点携带 `storyboard` ⇒ 400 fail-closed；白名单外键（`script` / `table` / `assetNodeIds` / `nodeBindings`）⇒ 400 fail-closed（不静默丢弃）；
- `skills/drama-storyboard/SKILL.md` 同步：创建「分镜表」文本节点时带 `storyboard: { model_key: <目标视频模型 ref> }`（ref 取自 `list_model_options(modality="video")`）。

**A（兜底）**：S5 入口常驻 + 无节点保存可新建节点：

- `CreationChainStrip.vue`：S5 行**无论有无 `artifactNodeId`** 都渲染「编辑分镜脚本」；无锚点时 emit `''`，有锚点时行为逐字节不变；
- `CanvasPage.vue`：编辑器浮层由 `storyboardEditorOpen` 驱动（不再要求节点存在）；`openStoryboardEditor(nodeId)` 允许空串（新建模式）；新建保存成功后 `loadSession()` 回拉新节点；
- `StoryboardScriptEditor.vue` / `useStoryboardScript.ts`：`nodeId` 可选；无节点时保存改发 `add_node`（`type: 'text'`、`title = EPnn 分镜脚本`、`data = { content, storyboard }`，id 由 `randomId()` 派生），**不写 server-owned 键**；有节点时仍只发 `update_node`。

**C（模型可选）**：编辑器表头新增「目标视频模型」下拉（`data-testid="target-model"`）：

- 选项来自 `listModels('video')`（`@/constants/studioModels`，与服务端 `/provider/bootstrap`、`list_model_options` 同一个目录真源）；
- 选中后 `useStoryboardScript` 以该 entry 的 `modelKey/gatewayModelId` 重算 `capabilities` / `validation`，保存时一并写入 `data.storyboard.modelKey/gatewayModelId`；
- 未选模型仍禁用保存（2026-12-31 Q7 口径不变）；从 `meta.modelKey` 进入时下拉预选该项；
- 实现上 `useStoryboardScript` 的 `modelKey` / `gatewayModelId` 接受 `string | Ref<string | undefined>`（`toValue` 归一），既有传字符串的调用方零改动。

## 3. 明确不做

- 不改 `discoverS5` 判据（仍只认 `data.storyboard`，不猜标题、不按 `manifestKey` 猜）；
- 不放宽 `storyboard_asset_anchor_missing`（保存 ≠ S5 完成，资产回填归 H-2）；
- 不新增 API 端点 / 不新增 Prisma 表列 / 不新增节点类型；
- 不做 markdown 镜头表 → `StoryboardScript` 的反向解析（打开旧表节点时按 `initStoryboardScript` 既有兜底；旧纯 markdown 路径继续合法）；
- 不新增画布入口（不违反 2026-12-29 裁决）；无链会话仍不可达（D-3）；
- 不启形态 2 / 不动 H-1、H-2。

## 4. 判据（可机检）

| # | 判据 | 落点 |
|---|---|---|
| AC-1 | `upsert_media_node`（text）带 `storyboard.model_key` ⇒ 节点 `data.storyboard.modelKey` 等于归一后的 ref；`discoverStageArtifacts(canvas, 'S5')` 对该节点 `discovered` | server 测试 + shared 发现函数 |
| AC-2 | 非 text 目标带 `storyboard` ⇒ 400；带白名单外键（`script` / `table` / `assetNodeIds` / `nodeBindings`）⇒ 400 | server 测试 |
| AC-3 | `model_key` 不在用户可选视频模型清单 ⇒ 400（与 `update_node` R-3 同口径） | server 测试 |
| AC-4 | 有链时 S5 行**恒**渲染「编辑分镜脚本」；无锚点 emit `''`、有锚点 emit 节点 id | CreationChainStrip interaction 测试 |
| AC-5 | 编辑器无 `nodeId` 保存 ⇒ PATCH 只含 `add_node`（`data.content === serialize(...)`、`data.storyboard.script` 存在、不含任何 `SERVER_OWNED_NODE_DATA_KEYS`）；有 `nodeId` ⇒ 仍只含 `update_node` | useStoryboardScript 测试 + 组件测试 |
| AC-6 | 编辑器未传 `modelKey` 时可从下拉选择视频模型并使其可保存；未选时 `canSave=false` 且不发 PATCH | StoryboardScriptEditor 测试 |
| AC-7 | 回归：既有 `useStoryboardScript` / `StoryboardScriptEditor` / `CreationChainStrip` 断言（除 AC-4 改判的那一条）仍绿；`verifyStoryboardMachineCheck` 无 `script` 路径逐字节不变 | 定向测试 |

## 5. 风险

- agent 写错 `model_key`：被 AC-3 清单校验拦截（与 `update_node` 同口径，不静默回落到默认模型）。
- 新建节点保存后本地画布未同步：保存成功回调里 `loadSession()` 回拉（服务端 SSOT 已落库）。
- 打开旧表节点（有 `content` 无 `script`）以 `initStoryboardScript` 兜底生成空白方案：属既有行为（规格 §2.1「录入即结构化」），非本次范围，保存前用户可见表单内容。
