# 角色卡编辑态 · SSE 状态变体 · 锁定边噪音开关 · 管理台重设计

状态：待实施（2026-12-31）
前置：`2026-12-29-character-card-lock-design.md`（已上线）、`2026-12-30-character-card-canvas-lock-edge-design.md`（已上线，含 B′）、`assets/character-card-ux/v2/README.md`（定稿裁决）、`assets/character-card-ux/S5-角色卡管理台.png`（管理台视觉稿）
分支约定：实现走 feature 分支 + PR + squash merge；合并 / 部署 / 生产取证需单独授权。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；**视觉稿**沿用已落盘的 `assets/character-card-ux/S5-角色卡管理台.png`（本次不新增像素级视觉稿）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 编辑态提交与版本冻结 / 节点升级判定流 | §5.1 | 验收「每次更新必追加版本」与「旧绑定不自动升级」两条不变量 |
| 图 2 | 内嵌 Mermaid | SSE 角色卡 part 状态变体派生流 | §5.2 | 验收 live 与历史重放同源、失败/中断不悬挂「生成中」 |

## 1. 目标

1. **编辑态**：在画布角色卡复合节点与 SSE B′ 卡上提供「编辑三视图 / 更换音色」两个子元素级独立入口，每次提交只追加不可变 `CharacterCardVersion`，不原地覆盖。
2. **SSE 状态变体**：B′ 卡具备「生成中 / 失败 / 已归档」三态，全部由既有 `executionEvents` 与 `card.status` 派生，live 与历史重放同源。
3. **锁定边噪音开关**：画布设置浮层提供「显示锁定边」开关，仅折叠锁定边的视图投影，不动 `CharacterCardBinding` SSOT 与节点锁标记。
4. **管理台重设计**：`/character-cards` 按 S5 稿面表格化，提供统计、搜索、版本链、影响面与批量操作告知。

## 2. 范围（含明确不做）

**做**：E 编辑态、S SSE 状态变体、N 锁定边噪音开关、M 管理台重设计，以及管理台/编辑态共用的两个服务端补口（`GET /api/voice-profiles` 与 `GET /api/character-cards` 列表项的使用计数）。

**不做**（用户显式裁决或既有约定）：
- 编辑态内**不新建付费生成 studio**：不调 `studioApi.generateImage` / `generateAudio`、不引入积分预扣与声音权利合规新链路。图片侧复用既有 `RefineWorkbench` 与资产/上传替换，音色侧复用 `VoiceProfileRecord` 台账选择；新音色仍由 agent 的 `clone_voice` / `design_voice` 登记。
- 不做「一键把旧镜头升级到新版本」；旧 `CharacterCardBinding` 永久锁原版本，重跑必须付费生成。
- 不做角色卡删除/归档的二次确认弹窗重设计（沿用服务端 `impact` 文案逐字展示）。
- 不做 SSE 产物卡的「编辑」弹层内嵌 studio 工作台（SSE 侧只提供显现态入口，路由到同一编辑表单）。

## 3. 与既有规格的关系

- **显式修订**：`2026-12-30-character-card-canvas-lock-edge-design.md` §10「非目标」中的四项（编辑态 / SSE 状态变体 / 锁定边噪音开关 / 管理台重设计）由本规格承接落地；§4「版本冻结点：节点升级操作本轮不做」中的「本轮不做」由本规格的「升级此节点」显式动作取代。
- **显式保留**：`2026-12-30-character-card-ux-design.md` §5.2 的 G1（用户侧音色列表端点）与 G2（列表带使用计数）在本规格落地；G3（模型 `maxImageRefs` 同源）仍沿用 `@lnkpi/shared` 既有口径，本轮不改。
- **不推翻**：乙方案（`CharacterCardBinding` 为 SSOT、连线是视图）、C6 零遮挡、紫/琥珀/灰颜色分工、B′ 尺寸与单源快照口径全部保持。

## 4. 规范与判据（吃满上游三关）

### 4.1 第一原则：等价物检索结论表

| 能力 | 上游 / 既有等价物 | 结论 |
|---|---|---|
| E 长按 / hover 显现态 | `composables/useLongPress.ts` + `components/agent/AgentDeliveryLongCard.vue`（PC hover / 移动端长按显现编辑按钮、吞合成 click） | **接线**：角色卡组件复用同一显现范式与手势，零新手势实现 |
| E 图片 studio | `components/canvas/refine/RefineWorkbench.vue` + `services/studio-api.ts` + `composables/useRefineApply.ts` | **接线**：三视图编辑直接打开既有工作台，以 `@apply` 产物回填新版本 URL |
| E 音色台账 | `prisma.voiceProfileRecord` 表 + `agent/voice-profile-registry.ts` 写入口径 + `CharacterCardService.assertVoiceOwner` | **接线**：补只读 `GET /api/voice-profiles`，不新建音色表、不复制归属校验 |
| E 每次更新产生新版本 | `CharacterCardService.update` → `CharacterCardRepository.appendVersion`（只追加，版本行不可变）+ `canonicalCharacterSnapshot` 去重 | **接线**：编辑态提交完整快照调既有 `update`，零新版本机制 |
| S 状态变体 | `executionEvents` 既有 `tool_call` / `tool_result` / `error` 事件 + `CharacterCardStatus`（`draft/active/archived`） | **接线**：在 `turnTimeline.ts` 派生 `status`，零新事件、零新 DB 字段 |
| N 噪音开关 | `composables/useCanvasViewportSettings.ts`（localStorage 持久化）+ `CanvasBottomLeftControls.vue` 连线设置栏 + `annotateEdgesWithCharacterLocks` | **接线**：加一个布尔设置项，在 `flowEdges` 装配处设 VueFlow `hidden` |
| M 管理台统计 | `CharacterCardRepository.countBindingsByCard` + `findBindingsForSession` + `describeCharacterCardImpact` | **接线**：`list` 复用绑定表算 `bindingCount` / `staleBindingCount`，零新字段 |

### 4.2 不变量与判据纪律

1. **版本不可变**：`CharacterCardVersion` 只能 `create`，不许 `update/delete`；编辑态任何路径都必须走 `appendVersion`。判据打在「提交后 `versions` 长度 +1、旧版本快照逐字段不变」上，而非打在「按钮存在」上。
2. **旧绑定不自动升级**：编辑态提交后，已有 `CharacterCardBinding.cardVersionId` 一律不变；仅「升级此节点」显式动作改画布节点定格版本，且**不写任何绑定行**。判据要同时断言「节点版本已升」与「绑定行未变」。
3. **N 只影响投影**：`showCharacterLockEdges=false` 时 `characterCardBindings` 长度与每条 `stale` 值不变、非锁定边集合不变、节点锁标记仍在。变异自检：把开关接成清空绑定 ⇒ 判据必红。
4. **S 不制造假卡**：`generating` 与 `failed` 态不得出现三视图 `<img>`、音色播放按钮或「锁定到节点」CTA；`error` 事件必须把悬挂的 `generating` 收敛为 `failed`。
5. **设计令牌**：新增样式一律 `--lnk-*`，零裸 hex / `rgba(` / `bg-[#`，由既有 `design-token.test.ts` 与页面级测试守卫。
6. **类型面**：vitest 只转译不类型检查 ⇒ 提交前必须 `tsc --noEmit`（shared / server / web 各一次）。

## 5. 架构与契约

### 5.1 编辑态：显现态入口 → 独立子编辑器 → 追加版本

见 图 1。编辑态入口落在**卡片内的具体子元素**上（三视图图 / 音色胶囊），而不是整卡一个「编辑」按钮——因为两者的 studio 不同。

```mermaid
flowchart TD
  A["PC hover / 移动端长按"] --> B{"点击子元素"}
  B -->|三视图图| C["打开既有 RefineWorkbench<br/>或资产/上传替换"]
  B -->|音色胶囊| D["打开音色台账选择器<br/>GET /api/voice-profiles"]
  C --> E["组装完整快照<br/>继承其余字段"]
  D --> E
  E --> F["characterCardsApi.update"]
  F --> G["appendVersion 只追加<br/>旧版本行不可变"]
  G --> H{"画布节点版本"}
  H -->|默认| I["节点定格旧版不变<br/>旧绑定仍锁旧版"]
  H -->|显式升级此节点| J["更新节点定格版本<br/>不改任何绑定行"]
```

**图 1 · 编辑态两条独立入口都收敛到 appendVersion，节点版本升级与绑定升级严格分离。**

画布角色卡节点 `CanvasNodeCharacterCard.vue` 与 SSE B′ `AgentCharacterCardB2.vue` 共用同一套编辑态契约：

| 契约 | 值 |
|---|---|
| 显现触发 | PC `hover` / 移动端长按（`useLongPress` 单一实现，吞合成 click） |
| 子入口 1 | `edit-turnaround`：三视图图 → 打开 `RefineWorkbench` 或替换 URL / 上传 |
| 子入口 2 | `edit-voice`：音色胶囊 → 从 `VoiceProfileRecord` 台账选择已登记音色 |
| 提交 | 完整快照（继承当前版本未改字段）+ `characterCardsApi.update` |
| C6 零遮挡 | 编辑按钮放在信息栏 / 底条，不浮于三视图画面区 |

**服务端补口（零新表）**：
- `GET /api/voice-profiles` → `{ code:0, data: Array<{ profileId, source, refUrl, createdAt }> }`，按 `req.user.sub` 过滤 `VoiceProfileRecord`；`cloned` 且无合规 `refUrl` 的不下发（与 `assertVoiceOwner` 同源）。
- `GET /api/character-cards` 列表项增加 `bindingCount`（该卡全部绑定数）与 `staleBindingCount`（绑定钉住版本 < 当前版本的条数），供管理台与编辑态角标使用。

### 5.2 SSE 状态变体：事件流同源派生

见 图 2。`character_card` part 新增 `status: 'generating' | 'ready' | 'failed' | 'archived'` 与可选 `errorText`，全部由 `executionEvents` 与 `card.status` 派生，不引入新事件或新字段。

```mermaid
flowchart TD
  A["tool_call: character_card_create / update"] --> B["派生 generating 占位<br/>id=character-card:pending:toolCallId"]
  B --> C{"tool_result"}
  C -->|成功 + 有效 cardId| D["收敛为正式 part<br/>status=ready / archived<br/>移除占位"]
  C -->|isError 或畸形回执| E["占位转 failed<br/>带 errorText"]
  B --> F["error / 中断事件"] --> E
  D --> G["B′ 正常态：图 + 音色 + CTA"]
  E --> H["B′ 失败态：无假图无 CTA"]
```

**图 2 · 状态变体由既有工具事件派生，失败与中断都会把生成中占位收敛，杜绝永久悬挂。**

| 状态 | 渲染 | CTA「锁定到节点」 |
|---|---|---|
| `generating` | 骨架脉冲 + 「生成中…」，无图、无音色胶囊 | 禁用 |
| `failed` | 错误文案 + 「生成失败」，无图、无音色胶囊 | 禁用 |
| `archived` | 卡片置灰 + 「已归档」角标，保留历史内容可见 | 禁用 |
| `ready`（默认） | 现有 B′ 原貌（440×188 内容 + 边框） | 可用 |

### 5.3 锁定边噪音开关

- `CanvasViewportSettings` 新增 `showCharacterLockEdges: boolean`（默认 `true`），沿用 `localStorage` 键 `lnkpi-canvas-viewport-settings` 与深 watch 持久化 ⇒ 旧配置自动补默认值。
- `CanvasBottomLeftControls.vue` 设置浮层「连线设置」栏新增一行「显示锁定边」，与 `edgeAnimated` 同款 toggle。
- `CanvasPage.vue` 的 `flowEdges` 装配：在 `annotateEdgesWithCharacterLocks(...)` 之后，若 `!viewportSettings.showCharacterLockEdges`，对带 `neo-edge-lock` class 的边设 `hidden: true`（VueFlow 原生隐藏），其余边原样返回。
- 节点标题栏锁标记与 tooltip **不受开关影响**：隐藏边是降噪，不是解除锁定语义。

### 5.4 管理台重设计（对齐 S5 视觉稿）

`/character-cards` 表格化，列顺序固定：`角色卡 / 当前版本 / 音色 / 在用镜头 / 旧版在用 / 状态 / 操作`。

- 顶部：标题「角色卡管理台」+ 统计「共 N 张角色卡 · X 处旧版在用 · Y 张已归档」；搜索框（按角色名/别名过滤）、「导出清单」（导出当前筛选结果的 CSV）、「+ 新建角色卡」。
- 行：首字头像 + 角色名、`vN`、音色 profileId、`bindingCount`、`staleBindingCount`、状态胶囊（生效中 / 已归档）、操作「详情 / 追加版本 / 归档」。
- 详情抽屉：版本链 + 影响面（逐字展示后端 `impact` 文案）。
- 追加版本 / 新建角色卡：复用编辑态同一套表单组件与 `characterCardsApi.create/update`，零规则复刻。
- 底部告知条逐字展示：「批量操作：不提供『一键把旧镜头升级到新版本』——旧镜头永久锁旧版，重跑必须付费生成。」

## 6. 打样/主场景规格（逐项可验收）

| 场景 | 操作 | 验收 |
|---|---|---|
| E1 换图追加版本 | 画布角色卡节点长按 → 点三视图 → 替换 2:1 新图 → 保存 | `versions` +1，旧版图 URL 不变，角色卡 `currentVersion` 指向新版 |
| E2 换音色追加版本 | 点音色胶囊 → 从台账选已登记音色 → 保存 | `versions` +1，音色校验走 `assertVoiceOwner`，未登记音色不可选 |
| E3 节点版本冻结与升级 | E1 后不点升级 | 画布节点仍显示 `v1`、旧 `CharacterCardBinding` 仍锁 `v1`；点「升级到 v2」后节点显示 `v2`，绑定行仍锁 `v1` |
| S1 生成中 | `tool_call` 已到、`tool_result` 未到 | B′ 显示生成中骨架，CTA 禁用，无 `<img>` |
| S2 失败 | `tool_result.isError=true` 或 `error` 事件 | 占位收敛为失败，错误文案可见，CTA 禁用 |
| S3 已归档 | 历史 `tool_result` 的 `status='archived'` | B′ 置灰 + 「已归档」，CTA 禁用，历史内容保留 |
| N1 隐藏锁定边 | 设置浮层关闭「显示锁定边」 | 紫虚线与标签消失；节点锁标记、绑定事实、非锁定边全部不变 |
| M1 管理台审计 | 打开 `/character-cards` | 表格列与统计与后端 `bindingCount`/`staleBindingCount` 逐字一致；搜索与导出只作用于筛选结果 |

## 7. 数据与状态变更

- **数据库**：零新表、零新列、零 migration。全部复用 `CharacterCard`、`CharacterCardVersion`（只追加）、`CharacterCardBinding`、`VoiceProfileRecord`。
- **新增本地 UI 态**：`showCharacterLockEdges`（localStorage）、编辑态抽屉/表单开合、管理台筛选词（会话内，不落库）。
- **API 契约增量（向后兼容）**：新增 `GET /api/voice-profiles`；`GET /api/character-cards` 列表项增 `bindingCount` / `staleBindingCount`；`character_card` timeline part 增 `status` / `errorText`。

## 8. 纯函数与算法（含单测要求）

| 函数 | 位置 | 要求 |
|---|---|---|
| `applyCharacterLockEdgeVisibility(edges, show)` | `utils/characterCardBindings.ts` | 纯函数：仅对带 `neo-edge-lock` class 的边设 `hidden: !show`；输入不改；单测覆盖开关两态与非锁定边不被改 |
| `upsertCharacterCardPart(timeline, data)` | `components/agent/turnTimeline.ts` | 扩展支持 `generating` 占位收敛、同 `toolCallId` 幂等、失败/中断收敛；单测覆盖 live 与历史重放 |
| `resolveCharacterCardEditSnapshot(current, patch)` | `utils/characterCardEdit.ts`（新建） | 从当前版本继承未改字段，产出完整 `CharacterCardVersionInput`；单测覆盖只换图 / 只换音色 / 锚点短语保留 |

## 9. 文件级改动清单

**后端**：
- `apps/server/src/agent/character-card/character-card.service.ts`（`list` 补使用计数）
- `apps/server/src/agent/voice-profiles.controller.ts`（新增只读 `GET /api/voice-profiles`）
- `apps/server/src/agent/character-card/character-card.service.test.ts`、`apps/server/src/agent/voice-profiles.controller.test.ts`（新增）

**前端**：
- `composables/useCanvasViewportSettings.ts`、`components/canvas/CanvasBottomLeftControls.vue`、`pages/CanvasPage.vue`、`utils/characterCardBindings.ts`（+ `.test.ts`）
- `components/agent/turnTimeline.ts`、`components/agent/AgentCharacterCardB2.vue`、`components/agent/AgentTurnTimeline.vue`（+ 对应 `.test.ts`）
- `components/canvas/CanvasNodeCharacterCard.vue`、`utils/characterCardEdit.ts`（+ `.test.ts`）、`components/canvas/CharacterCardEditDialog.vue`（新建，音色台账表单）
- `pages/CharacterCardsPage.vue`（+ `.test.ts`）、`services/character-cards-api.ts`、`services/voice-profiles-api.ts`（新建）

**规格 / 日志**：`docs/superpowers/specs/2026-12-30-character-card-canvas-lock-edge-design.md` §10 非目标回填、`.workbuddy/memory/2026-12-31.md`。

## 10. 测试策略与验收标准（含目视验收）

1. **单元**：§8 三个纯函数 + 组件状态变体 / 显现态 / 管理台表格断言；判据打在真实行为分支（追加版本、绑定不变、隐藏投影、禁用 CTA）。
2. **类型面**：`pnpm --filter @lnkpi/shared exec tsc --noEmit`、`pnpm --filter @lnkpi/server exec tsc --noEmit`、`pnpm --filter @lnkpi/web exec vue-tsc --noEmit` 全过。
3. **变异自检**：对 N 与 E 的关键判据各做一次「把修复改回缺陷形态 ⇒ 目标判据必红」，确认判据咬得住。
4. **棘轮门禁**：`verify-pc-canvas-legacy-scope.py`、`verify-spec-figures`、`design-token.test.ts` 全过；`CanvasPage.vue` 若行数变化，定点更新 manifest `lines` 字段（禁止整体重算）。
5. **目视验收**：生产部署后浏览器验证编辑态显现、SSE 三态、锁定边开关、管理台表格（合并/部署需单独授权）。

### 10.1 生产取证实况（PR #1198 合并 `0489b223` + P0 修复 #1201 合并 `bc6dc017`，2026-12-31）

> ⚠️ **部署事故与根因**：#1198 首次部署（`52902669129`）failure —— `voice-profiles.controller.ts` 误用
> `import type { PrismaService }` ⇒ `emitDecoratorMetadata` 反射拿不到类引用 ⇒ Nest 启动即报
> "Nest can't resolve dependencies of the VoiceProfilesController (Function at index [0])" ⇒ 容器崩溃循环。
> 本地 vitest（mock 不走真实 DI 容器）与 CI build（只编译不启动）均无法暴露 ⇒ **新增判据缺口 =
> 「Nest app 真实 boot 冒烟」**。修复：PR #1201 改值导入 + 新增守卫
> `apps/server/src/agent/nest-di-type-import.guard.test.ts`（棘轮：新 controller/service 构造注入类必须值导入）。
> 修复部署 `52910831792` success，生产 `lnkpi-api:bc6dc017b...` healthy、RestartCount=0。

| 层 | 取证方式 | 结果 |
| --- | --- | --- |
| 后端真实 dist | 容器内读 `/app/apps/server/dist/agent/**` + 生产库副本：`voice-profiles.controller.js` 在位且含路由、repository 含 `countBindingsByCard`、service 含 `presentationSnapshotOf`（B′ 零回归）/`voiceSource`/`voiceRefUrl` | **8/8 PASS**（路由挂载以外部入口 401 与既有 `/api/character-cards` 对照） |
| 前端产物 | 入口枚举 61 个 chunk 逐个 grep：`AgentTurnTimeline`（B′ + 锁定到节点）、`CanvasPage`（`showCharacterLockEdges`×2 + `CharacterCardEditDialog` + `cc-node-edit`）、`CharacterCardEditDialog`（`voice-profiles`）、`CharacterCardsPage`、`useNodeWaveform`（`character-card:pending:`） | 6 chunk HIT |
| 浏览器 DOM（S + N） | 测试会话历史重放：B′ 卡 `data-status="ready"`、CTA 可用、内容零回归（简宁 v3 / 18 波形）；设置浮层「显示锁定边」默认开 → 点击变关 → 复位回开 | **7/7 PASS** |
| 浏览器 DOM（M） | `/character-cards`：表格列（在用镜头/旧版在用/状态徽标）、占位徽标、操作钮、「详情」内联版本链面板渲染（v1 · digest · 音色） | **6/6 PASS** |
| E 编辑态 | 真实会话画布无角色卡节点（不写入）⇒ 以三层证据收口：组件测试 3/3（hover 显现双入口 + C6 零遮挡 + 升级判别式）、`CanvasPage` chunk 命中 `cc-node-edit`、编辑弹窗 chunk 命中 `voice-profiles` 接线 | 收口 |

## 11. 风险

| 风险 | 缓解 |
|---|---|
| 编辑态表单允许改 `anchorPhrase` 导致旧版本与新图不符 | 默认继承当前版本锚点短语，只在用户显式编辑时改；仍强制 ≥50 字整串校验（shared 同源） |
| 用户误以为「升级节点版本」会让已锁镜头跟上 | 节点升级只改画布节点定格版本，不写绑定；tooltip 明确「旧镜头仍锁旧版，重跑需付费生成」 |
| `CanvasPage.vue` 行数变化触发 legacy 棘轮 V2 | 定点更新 `scripts/fixtures/pc-canvas-legacy-manifest.json` 的 `lines`，不整体重算 |
| 音色台账 `cloned` 无合规 `refUrl` 被下发后建卡失败 | 列表端点复用 `assertVoiceOwner` 同一校验口径，不合规的不下发 |

## 12. 后续包 / 路线图

- 编辑态内直接发起付费生成（2:1 三视图 studio + 语音克隆/设计）及其积分预扣/合规同意，留待下一轮独立立项。
- 资产库「角色卡」tab 与详情抽屉（P3-1/P3-2）仍未落地，本轮只做管理台表格化与编辑态。
- 锁定边噪音治理的「批量折叠 / 按角色筛选」留待短剧规模实测后再评估。

## 13. 配图规范自检

- 图 1、图 2 均为内嵌 Mermaid，节点数 ≤ 12，§0 索引登记且正文交叉引用；图注独立行 `**图 N · …**`。
- 校验命令已执行：`npx tsx scripts/verify-spec-figures.ts --file docs/superpowers/specs/2026-12-31-character-card-edit-state-and-governance-design.md` ⇒ 0 错误、0 警告。
