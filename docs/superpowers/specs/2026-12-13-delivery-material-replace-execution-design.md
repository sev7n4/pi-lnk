# G-1b 素材替换：执行与交互层设计规格

> 母缺口单：`docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` §12.3.4 **G-1**（素材级重生成无通路）。
> 前包（契约层）：`docs/superpowers/specs/2026-12-13-delivery-material-replace-contract-design.md`（G-1a，PR #1135）。
> 用户拍板（2026-12-13）：G-1 = **零付费**「用户上传素材替换该 clip」；付费「系统重生成该 clip」另立项。

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | Mermaid flowchart | 「替换素材」端到端序列（上传 → 回写 → 刷新轨道 → 重新武装） |

## 1. 目标

让「素材坏了」有出路：**用户上传一张新素材替换该 clip ⇒ 时间线轨道指向新素材 ⇒ 重新渲染成片**。全程**零付费**、**不改 `nodeId`**（计划指纹不变）、**不新建草稿**（事务 `draftNodeId` 不变）。

## 2. 范围（含明确不做）

### 2.1 本单做

1. **一条最小时间线 op**：`replace_source`（刷新轨道素材指针，**不动**裁剪/顺序/时长）。
2. **一条服务端端点** `POST /agent/delivery-execution/replace-material`：一次调用完成「素材回写节点 ⇒ 轨道刷新 ⇒ 草稿重置 ⇒ 重新武装」。
3. **前端卡片入口**：交回卡片渲染「替换素材」按钮（仅当交回件声明了可替换节点）。

### 2.2 本单不做（明确排除）

- ⛔ **付费「系统重生成该 clip」**（另立项）。
- ⛔ 不改 `plan.clips[].nodeId`、不改计划 ⇒ 事务指纹不变（复用既有 `rearmDeliveryExecution`）。
- ⛔ 不重建时间线草稿 ⇒ 不产生孤儿草稿、不产生新 `draftNodeId`。
- ⛔ 不改「自动修复路径」：本单只服务**用户手动点选**（`awaiting_user` 态）。

## 3. 与既有规格的关系

- 承接 G-1a 的 `RepairHandoff.replaceableNodeIds`（服务端声明的「可替换素材节点」集合）。
- 复用 A2-3 的 `rearm` 端点语义（同款 fail-closed 原因码风格、同款 `{code:0,message,data}` 契约）。
- 复用 A2-2 执行器的「草稿重置」范式（同一 service、同一 `request_render` op）。

## 4. 关键事实（回代码核实）

| 事实 | 位置 | 影响 |
|---|---|---|
| ⭐ 时间线轨道里的 `url` 是**创建时的快照** | `video-timeline.service.ts` `create()`（`url: String(node.data.url ?? '')`） | ⇒ 只换源节点素材对**已建成**的时间线无效 ⇒ 必须刷新轨道 |
| ⭐ `timelines.edit` 的 `sources` 取**当前画布节点**的 `url` | `video-timeline.service.ts` `edit()` | ⇒ 轨道刷新取到的就是**新** url ⇒ **原地刷新**即可 |
| 时间线 op 集合**无现成**「刷新轨道素材」的动作 | `packages/shared/src/canvas/videoTimeline.ts` `TimelineOp` | ⇒ 本单新增**一条最小 op** `replace_source`（登记见 §5.1） |
| 素材回写节点的既有通路 | `assets/persist-remote.service.ts` `rewriteNodeUrl`（`transactGovernedCanvasOps` + `update_node`） | ⇒ **零付费、零新增写点**；前端已有 `assetsApi.persistRemote({replaceNodeUrl:true})` |
| 渲染会把时间线**快照**进 `generationRecord.metadata` | `video-timeline.service.ts` `render()` | ⇒ 渲染**已排队/已消费**旧素材后换素材无效 ⇒ 靠 G-1a 的「草稿已失败」门槛挡住 |
| 草稿重置的既有范式 | `delivery-runner.service.ts` `prepareRepair()`（`timelines.edit` + `request_render`） | ⇒ 本单**同一 service、同一 op** ⇒ 成功语义一致 |
| ⭐⭐ 素材回写遇**暂存区**会**退让**（`rewriteNodeUrl` 用 `onStaged:'skip'`） | `assets/persist-remote.service.ts` `rewriteNodeUrl` → `transactGovernedCanvasOps` | ⇒ 节点 url **可能没变** ⇒ 必须**回读画布核对**，否则「用户换完素材重渲仍是旧素材」且系统报成功 |
| 节点 `data.url` 的合并守卫 | `packages/shared/src/canvasActionApplier.ts` `mergeNodeData` | ⇒ 回写载荷**不带 status** ⇒ 守卫 1/2 均不触发 ⇒ 终态（`failed`）节点也能被换 url（这正是本单要的） |
| ⭐ 「重置草稿」只在草稿处于**失败终态**时做 | `delivery-runner.service.ts` `prepareRepair()`（`status ∈ {failed,error}` 才 `request_render`） | ⇒ 本单**同款**：否则 `proposalEpoch` 徒增、用户确认被反复作废 |

## 5. 契约与口径（见 图 1）

```mermaid
flowchart TD
    A["交回件声明 replaceableNodeIds"] --> B["用户点「替换素材」并选文件"]
    B --> C["前端上传 ⇒ 得到新素材地址"]
    C --> D["POST /agent/delivery-execution/replace-material"]
    D --> E["fail-closed 校验<br/>目标 ∈ replaceableNodeIds"]
    E --> F["persistRemote 回写源节点 url<br/>（既有通路，零付费）"]
    F --> G["replace_source op 刷新轨道素材<br/>（原地，不动裁剪/顺序）"]
    G --> H["request_render 重置草稿<br/>（仅 failed/error 时）"]
    H --> I["rearmDeliveryExecution<br/>render 步回 pending ⇒ running"]
    I --> J["下一 tick ⇒ render 派发<br/>（新素材进成片）"]
```

**图 1 · 这张图说明了「为什么必须整条链在服务端一次完成」**：素材回写与轨道刷新之间若留客户端空窗，runner 的 tick 可能抢先用**旧**素材渲染 ⇒ 用户换完素材看到的仍是旧画面；把「回写 → 刷新 → 重置 → 重新武装」收进**一次**服务端调用，则中途事务处于 `awaiting_user`（runner 不会派发 render）⇒ 无空窗、无竞态。

### 5.1 新增 op 登记（`TimelineOp.replace_source`）

| 项 | 结论 |
|---|---|
| 幂等吗 | ✅ 幂等（同一素材重复刷新 = 同值） |
| 新增付费吗 | ❌ 不新增 |
| 改变交付语义吗 | ❌ 不改（只换素材来源，不改裁剪/顺序/导出参数） |
| 重入前置 | 无（幂等 ⇒ 重复调用无副作用） |
| 语义 | 把轨道 `url` 刷新为**当前画布源节点**的 `url`；`title` **仅在源节点确有标题时**才覆盖（⛔ 源节点无标题 ⇒ 保留轨道原标题 ⇒ 不把用户可见的镜头名抹成空串）；**不动** `durationSec` / `sourceInSec` / `sourceOutSec` / `startSec` / `trackOrder`（保住用户的裁剪与排序意图） |
| 失败语义 | 轨道不存在 ⇒ `unknown_track:<node_id>`；画布无该节点 ⇒ `unknown_source_node`（**fail-closed**） |

### 5.2 端点契约

`POST /api/agent/delivery-execution/replace-material`

```json
{ "sessionId": "...", "nodeId": "<交付事务所在节点>", "replaceNodeId": "<要换素材的节点>", "url": "<前端已上传的新素材地址>" }
```

**fail-closed 原因码**（前端可给精确提示）：

| reason | 含义 |
|---|---|
| `node_not_replaceable` | 目标节点**不在**本交回件的 `replaceableNodeIds` ⇒ 拒绝（不猜、不兜底） |
| `no_execution` / `not_rearmable` / `no_handoff` | 与 `rearm` 端点同款 |
| `plan_changed` | 计划指纹已变 ⇒ 交回件失效 |
| `source_node_missing` | 目标节点不在画布上 |
| `material_persist_failed` | 素材回写失败（存储/网络/权限——例如上传文件不属于当前用户） |
| ⭐ `material_write_skipped` | 素材回写被**暂存区守卫**退让（画布有未保存的暂存改动）⇒ 节点 url 未变 ⇒ **必须 fail-closed**（不刷新轨道、不改事务） |
| `timeline_refresh_failed` | 轨道刷新失败（草稿缺失 / op 非法） |
| `draft_reset_failed` | 草稿重置失败 |
| `option_not_in_handoff` / `option_not_executable` / `step_not_failed` | 重新武装守卫拒绝（同 `rearm` 端点） |

### 5.3 前端入口

- 交回卡片在 `handoff.replaceableNodeIds` 非空时渲染「替换素材」区块（**每个节点一行**）。
- ⛔ **不显示内部节点 id** 给用户：行标题用**画布节点的标题**（`节点.title`，缺失时退化为「素材」），按钮文案「选择文件」。
- ⭐ **文件类型受节点类型约束**（`accept` = `image/*` / `video/*` / `audio/*`）：服务端按**源节点类型**落素材 ⇒ 前端必须拦类型不符（否则「视频槽位存了图片」静默错配）。
- 文件选择 → 上传（既有 `uploadApi.upload`，**取原始上传引用路径**，不经 `resolveMediaUrl` 避免变成绝对地址）→ 调端点 → 成功 ⇒ 卡片消失（事务回 `running`）。
- ⛔ **上传失败 ⇒ 不调端点**（不得拿空地址去改画布）。
- ⛔ 同一时刻只允许一个替换在进行（并发改画布会产生竞态）。

## 6. 判据

> 编号按**实施期实际落点**编排（spec 同步纪律：判据编号必须与代码里的判据名一致 ⇒ 否则「按规格查」会查空）。

### 6.1 契约层（shared · `replace_source` op）

| 编号 | 判据 | 落在哪 |
|---|---|---|
| AC-D27-a | 轨道 `url` / `title` 刷新为**当前画布源节点**的值；**其余轨道不受影响** | `packages/shared/src/canvas/videoTimeline.test.ts` |
| AC-D27-b | ⛔ **不动**裁剪/顺序/时长（`durationSec`/`sourceInSec`/`sourceOutSec`/`startSec`/`durationEstimated`/`trackOrder`/`clipCount`/`export` 逐项不变） | 同上 |
| AC-D27-c | ⛔ fail-closed：轨道不存在 ⇒ `unknown_track:<id>`；画布无该节点 ⇒ `unknown_source_node`；失败**不产出半份时间线** | 同上 |
| AC-D27-d | 幂等：同一素材重复刷新 = 同值（重复调用无副作用） | 同上 |
| AC-D27-e | ⛔ **不触发**渲染提议（`replace_source ≠ request_render`） | 同上 |
| AC-D27-f | ⭐ 源节点**无标题** ⇒ **保留轨道原标题**（不得把镜头名抹成空串） | 同上 |

### 6.2 服务端（`DeliveryExecutionService.replaceMaterial`）

| 编号 | 判据 | 落在哪 |
|---|---|---|
| AC-D28-a | ⭐ happy path：素材回写 + **轨道刷新** + 事务回 `running` + 失败步回 `pending` + 交回件清除 | `apps/server/src/agent/delivery-execution.replace-material.test.ts` |
| AC-D28-b | ⭐ 草稿被重置为就绪态（`pending_confirm` + `video_timeline_render`）⇒ 下一 tick 可直接派发 render | 同上 |
| AC-D28-c | ⛔ 目标 ∉ 交回件 `replaceableNodeIds` ⇒ 拒绝且**画布零改动** | 同上 |
| AC-D28-d | ⛔ 不在 `awaiting_user` 态 ⇒ 拒绝（不得从自动修复路径抢活） | 同上 |
| AC-D28-e | ⛔ 计划已被改写 ⇒ 拒绝（交回件描述的是旧计划） | 同上 |
| AC-D28-f | ⭐⭐ 素材回写被**暂存区守卫**退让 ⇒ fail-closed（`material_write_skipped`）：**轨道不得刷新**、事务不得被推着走 | 同上 |
| AC-D28-g | ⛔ 素材 url 不属当前用户 ⇒ 拒绝（持久化层权限守卫） | 同上 |
| AC-D28-h | ⭐ 幂等/边界：事务已回 `running` 后重复替换 ⇒ **明确的拒绝**（不是「点了没反应」），画布不被搅乱 | 同上 |
| AC-D28-i | ⭐⭐ **DI 装配冒烟**：`DeliveryExecutionService` 在**生产同款模块图**里可解析（`PrismaModule` + `StorageModule` + `MediaModule` + `PointsModule` + `AssetsModule`）⇒ 缺 `exports` / 成环在 CI 暴露，**不在生产暴露**（`payment.di-smoke.test.ts` 同款事故教训） | `apps/server/src/agent/delivery-execution.di-smoke.test.ts` |

### 6.3 前端（卡片「替换素材」区块）

| 编号 | 判据 | 落在哪 |
|---|---|---|
| AC-D29-a | 服务端声明了可替换节点 ⇒ 渲染区块 + 文件输入的 `accept` 与**节点类型**一致 + 显示节点标题 | `apps/web/src/components/canvas/DeliveryRepairCard.replaceMaterial.test.ts` |
| AC-D29-b | ⭐ 服务端未声明 ⇒ **不渲染**该区块（不给点了没反应的入口） | 同上 |
| AC-D29-c | ⭐ 选文件 ⇒ **真的上传 + 真的调替换端点**（参数逐字段写死：`sessionId`/`nodeId`/`replaceNodeId`/`url`）+ emit `done` | 同上 |
| AC-D29-d | ⛔ 文件类型与源节点类型不符 ⇒ **不发任何请求** + 精确提示 | 同上 |
| AC-D29-e | ⭐ 替换失败 ⇒ 展示**精确**原因（不是「操作失败」）+ emit `failed` | 同上 |
| AC-D29-f | ⛔ 上传失败 ⇒ **不调替换端点**（不得拿空地址去改画布） | 同上 |

**⚠️ 判据纪律**：
- AC-D28-c/d/e/f/g 与 AC-D29-d/f 是**失败路径**判据（只测 happy path ⇒ 「失败时不推进」无保障）。
- ⭐ **服务端判据装配的是「真服务」**：`PersistRemoteService` + `VideoTimelineService` 用**真实现**，只把 `prisma` / `media` / `storage` 换成最小替身 ⇒ 判据打在真实代码路径上（**替身里重写生产逻辑 ⇒ 判据必然假绿**）。
- ⭐ **AC-D28-f 是本单最关键的一条**：它证明「素材回写被暂存区退让」这条**真实分支**下，系统会 fail-closed 而不是「报告成功但画面没变」。
- ⭐ **AC-D28-a 同时断言轨道 url**：只断言「事务回 running」会漏掉「轨道没刷新 ⇒ 重渲仍是旧素材」这个真正要命的失败模式。

## 7. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/canvas/videoTimeline.ts` | `TimelineOp` 新增 `replace_source`；`applyTimelineOps` 实现（**无标题时保留原标题**） |
| `packages/shared/src/canvas/videoTimeline.test.ts` | AC-D27-a~f |
| `apps/server/src/agent/delivery-execution.service.ts` | 新增 `replaceMaterial()`；构造函数加 `VideoTimelineService` + `PersistRemoteService`（**叶子服务，零成环**；⛔ 既有测试的构造参数需同步补位） |
| `apps/server/src/agent/delivery-execution.replace-material.test.ts` | **新增**：AC-D28-a~h（装配**真** `PersistRemoteService` + **真** `VideoTimelineService`） |
| `apps/server/src/agent/delivery-execution.di-smoke.test.ts` | **新增**：AC-D28-i（DI 装配冒烟） |
| `apps/server/src/agent/agent.controller.ts` | `POST delivery-execution/replace-material` + DTO（`url` 必填非空 ⇒ 协议层零付费） |
| `apps/web/src/services/canvas-api.ts` | `replaceDeliveryMaterial()` |
| `apps/web/src/components/canvas/DeliveryRepairCard.vue` | 「替换素材」区块（文件选择 + 上传 + 调端点）+ 精确原因码文案 |
| `apps/web/src/components/canvas/DeliveryRepairCard.replaceMaterial.test.ts` | **新增**：AC-D29-a~f |
| `apps/web/src/pages/CanvasPage.vue` | `activeReplaceableNodes`（交回件声明的 id ⇒ 画布元数据装配：标题 + 类型） |

## 8. 验证

- shared / server / web 全量 + `tsc --noEmit` / `vue-tsc --noEmit`（⚠️ **vitest 不做类型检查** ⇒ 必补类型面通道；本日实证：PR #1134 首跑 CI 红在 `packages/shared build` 的 TS2345）+ `pnpm verify-spec-figures`。
- **变异自检**：见 §9。

## 9. 变异自检（9 条，全部实测转红）

| 变异 | 期望变红 |
|---|---|
| shared：`replace_source` 不刷新 `url`（只改标题） | AC-D27-a |
| shared：`replace_source` 无标题时也覆盖标题（抹掉镜头名） | AC-D27-f |
| server：去掉「目标 ∈ 交回件可替换集合」的 fail-closed 校验 | AC-D28-c |
| server：去掉「素材回写是否真的生效」的回读校验 | AC-D28-f |
| server：不刷新时间线轨道素材（重渲仍是旧素材） | AC-D28-a |
| server：不重置渲染草稿（下一 tick 无法直接渲染） | AC-D28-b |
| server：`AssetsModule` 不再 `exports` `PersistRemoteService`（DI 解析不到） | AC-D28-i |
| web：只上传、不调替换端点（点了没反应） | AC-D29-c |
| web：不校验文件类型（服务端会按源节点类型静默存错） | AC-D29-d |

> ⚠️ 脚本纪律：变异脚本**必须**挂信号处理器（被 SIGTERM 杀掉 ⇒ 变异残留源码 ⇒ 后续锚点「0 命中」会得出「判据不成立」的**错误结论**）+ 改完**回读验证** + 直接跑 vitest 可执行文件 + JSON reporter 精确取失败用例名 + 还原后基线必须绿。

## 10. 配图规范自检

- 图号连续：图 1；图注说明「这张图说明了什么」；正文 §5 引用图 1；§0 索引登记。
- 校验：`pnpm verify-spec-figures`。
