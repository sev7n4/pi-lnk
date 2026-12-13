# G-1 素材替换：契约层（G-1a）设计规格

状态：已实施（2026-12-13）
关联缺口单：`docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` §12.3.4 **G-1**
拍板：2026-12-13 用户选定「**零付费：用户上传素材替换该 clip**」

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | Mermaid flowchart | 素材替换闭环的三段（契约层 / 执行层 / 交互层）与本单边界 |

## 1. 目标

G-1「素材级重生成无通路」：`resubmit_generate` 兑现不了（前端 `retryNodeGeneration` 生成的是**新节点**，接不回计划里固定的 `clip[].nodeId`）⇒ 用户在「素材坏了」场景下拿不到出路。

**本单（G-1a）只落契约层**：由服务端判定「**哪些素材节点可被零付费替换**」并把该事实写进交回件（`RepairHandoff.replaceableNodeIds`）。

⛔ **本单不含**：替换端点、时间线重建、前端 UI（G-1b）⇒ **零用户可见行为变更**、**前端零改动**、**零回归面**。

## 2. 范围（含明确不做）

### 2.1 本单做

1. **契约**：`RepairHandoff.replaceableNodeIds?: string[]`（交回件的**独立字段**，非 `repairOptions` 一员）。
2. **产出**：判定层（`handoffDecision`）在**仅 `render` 步**交回时携带该字段；服务端 `buildRepairContext` 逐字段填入。
3. **口径**：`replaceableMaterialNodeIds(plan, canvas, failedStepKey)`（服务端唯一事实源）。
4. **fail-closed 解析**：`parseRepairHandoff` 对该字段做严格校验，非法 ⇒ **整块交回件不解析**。

### 2.2 本单不做（明确排除）

- ❌ **不做替换端点 / 时间线重建 / 前端 UI**（G-1b）。
- ❌ **不改 `repairOptions` / `REARM_EXECUTABLE_KINDS`**：替换素材是**前置动作**（用户先换素材、再点重试），不是 rearm 的一种 ⇒ 混进选项集会逼服务端白名单为它开特例 ⇒ 违反「卡片只渲染服务端真能兑现的选项」纪律。
- ❌ **不改计划 / 事务指纹**：替换**不改 `nodeId`** ⇒ `planDigest` 不变 ⇒ 事务可继续推进。

## 3. 与既有规格的关系

- 不改 A2 三重上界、A2-3 白名单与重新武装语义。
- 母规格 §12.3.4 的 G-1 行在 G-1b 完成后才改写为「已闭环」；本单只在规格中登记**已落地的契约层**。

## 4. 关键事实（回代码核实）

| 事实 | 位置 | 影响 |
|---|---|---|
| ⭐ **时间线是快照**：`timelines.create` 把源节点 `url` **拷贝**进轨道 | `video-timeline.service.ts`（`url: String(node.data.url ?? '')`） | ⇒ **只替换源节点素材对「已建成的时间线」无效** ⇒ G-1b 必须**重建时间线** |
| 时间线 ops **无现成**「更新轨道素材 url」的动作 | `packages/shared/src/canvas/videoTimeline.ts` `TimelineOp` | ⇒ G-1b 需新增**一条最小 op**（`replace_source`，登记见 G-1b 规格） |
| ⭐ `timelines.edit` 的 `sources` 取**当前画布节点**的 `url`（非时间线快照） | `video-timeline.service.ts`（`sources = read.nodes.map(... url: node.data.url)`） | ⇒ 「刷新轨道素材」**存在事实面**，且 `add_visual` 取到的就是新 url |
| ⭐ **渲染会快照时间线**：`timelines.render()` 把 timeline 写进 `generationRecord.metadata` | `video-timeline.service.ts` | ⇒ 渲染**已排队/已消费**旧素材后，换素材无效 ⇒ 必须加「草稿已失败」门槛 |
| 素材回写节点的既有通路：`update_node` op + `transactGovernedCanvasOps` | `assets/persist-remote.service.ts` `rewriteNodeUrl` | ⇒ G-1b 可复用（**零付费**） |
| 前端替换素材的既有能力：`useNodeMediaUpload` 的 `applyFile` = 上传后 `patchNode(nodeId, { url })` | `apps/web/src/composables/useNodeMediaUpload.ts` | ⇒ G-1b 的 UI 可复用（**零新素材机制**） |
| 事务重置能力：既有 `rearmDeliveryExecution` 重置**失败步** | `packages/shared/src/deliveryRepair.ts` | ⇒ G-1b 需额外重置 `trim`/`render`（重建时间线后） |

## 5. 契约与口径（见 图 1）

```mermaid
flowchart TD
    A["render 步失败"] --> B["服务端算口径<br/>replaceableMaterialNodeIds"]
    B --> C["进入时间线 ∩ clip 节点 ∩ 画布存在"]
    C --> D["交回件 replaceableNodeIds"]
    D --> E["G-1b：前端渲染「替换素材」入口"]
    E --> F["上传新素材 ⇒ patch 源节点 url"]
    F --> G["⭐ 刷新时间线轨道素材<br/>（replace_source op ⇒ 原地更新 url）"]
    G --> H["重置 render 步 ⇒ 事务回 running"]
```

**图 1 · 这张图说明了「契约层为什么必须先于交互层」**：可替换素材节点是**服务端的事实**（哪些节点真的进得了时间线、真的在画布上），必须先有这一层事实，前端才可能渲染一个「点了真能替换」的入口；而「替换后必须让时间线轨道指向新素材」这一步是**快照事实**决定的硬约束，漏掉它 ⇒ 用户换完素材重渲仍是旧画面。

> ⚠️ **2026-12-13 实施期修正**：初稿写「必须**重建**时间线（产生新 `draftNodeId`）」。回代码核实后发现 `timelines.edit` 的 `sources` 取**当前画布节点**的 url ⇒ **原地刷新轨道素材**即可（`replace_source` op），**不必重建** ⇒ 不产生新草稿、不留孤儿草稿、不动事务指纹 ⇒ G-1b 按此实现。

**⭐ 口径四条**（`replaceableMaterialNodeIds`）：

1. **仅 `render` 步**：素材坏了 ⇒ 渲染失败 ⇒ 换素材重渲。
   ⛔ `generate` 步不给（换素材后重试 generate = **再生成一次 = 新增付费** ⇒ 与「零付费」承诺冲突）；`timeline`/`trim` 失败与素材无关。
2. ⭐⭐ **草稿必须已失败**（`status ∈ {failed, error}`）：render 步失败的事实来源就是「草稿节点状态 ∈ {failed, error}」（`decideRunnerStep` 的 render 分支）⇒ **未产出任何成片** ⇒ 换素材安全。
   ⛔ 草稿仍在 `generating` / `pending_confirm` ⇒ 渲染**已消费**旧素材（`timelines.render()` 把 timeline **快照**进 `generationRecord.metadata`）⇒ 此时换素材只会造成「已排队渲染 vs 新素材」不一致 ⇒ 不给入口。
3. **取值** = `plan.timeline.sourceNodeIds` ∩ `plan.clips[].nodeId` ∩ **画布上真实存在**。
4. **替换不改 `nodeId`** ⇒ 计划指纹不变。

**⭐ 为什么是交回件的独立字段而不是一个 `repairOption`**：`repairOptions` 是「**重新武装**选项集」（点了会推进事务）；「替换素材」是**前置动作** ⇒ 混进去会逼白名单开特例 ⇒ 破坏 A2-3 的「每个按钮点了都有结果」纪律。

## 6. 判据

| 编号 | 判据 | 落在哪 |
|---|---|---|
| AC-D26-a | 交回件带 `replaceableNodeIds` ⇒ 原样带出 | `packages/shared/src/deliveryMaterialReplace.test.ts` |
| AC-D26-b | 空数组 ⇒ **不产出**该字段（交回件保持最小） | 同上 |
| AC-D26-c | 判定层：**仅 `render` 步**带该字段（**双向**：其它三步 + 无失败步均不带） | 同上 |
| AC-D26-d | fail-closed 解析：非数组 / 含非字符串 / 空串 ⇒ **整块交回件不解析**；字段缺失 ⇒ 正常解析 | 同上 |
| AC-D26-e | `render` 步 ⇒ 给出「进入时间线 ∩ clip 节点 ∩ 画布存在」的节点 | `apps/server/src/agent/delivery-runner.replaceable-materials.test.ts` |
| AC-D26-f | ⛔ 非 `render` 步（含无失败步）⇒ **一律为空**（防越界给出替换入口） | 同上 |
| AC-D26-g | 画布上不存在的节点 ⇒ 不给出（防「替换不存在的素材」） | 同上 |
| AC-D26-h | 时间线里混入的**非 clip** 源节点 ⇒ 不给出 | 同上 |
| AC-D26-i | ⛔ 草稿**未失败**（`generating` / `pending_confirm` / `completed` / 空 / 缺省）⇒ **一律为空**（防「旧素材已被渲染消费却仍给替换入口」） | 同上 |
| AC-D26-j | ⭐ **接线断言**：`buildRepairContext` 真的把草稿状态透传进口径（草稿 failed ⇒ 非空 / generating ⇒ 空 / 草稿视图缺失 ⇒ 空） | 同上 |

**⚠️ 判据纪律**：AC-D26-c/f/i 是**双向**判据；AC-D26-j 是**接线**判据（口径函数本身正确 ≠ 判定层真的调了它）（只测「render 给」会漏掉「其它步越界给」「未失败时越界给」）⇒ 防「用户看到一个替换不了素材的入口」。

## 7. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/deliveryRepair.ts` | `RepairHandoff.replaceableNodeIds`；`BuildRepairHandoffInput.replaceableNodeIds`；`buildRepairHandoff` 产出；`RepairContext.replaceableNodeIds`；`handoffDecision` 仅 render 步携带；`parseRepairHandoff` fail-closed 解析 |
| `apps/server/src/agent/delivery-runner.service.ts` | 新增并导出 `replaceableMaterialNodeIds`（口径唯一事实源）；`buildRepairContext` 填充；两处手工构造交回件同步携带 |
| `packages/shared/src/deliveryMaterialReplace.test.ts` | **新增**：AC-D26-a~d |
| `apps/server/src/agent/delivery-runner.replaceable-materials.test.ts` | **新增**：AC-D26-e~j |

## 8. 验证

- shared 全量 / server 全量 / `pnpm verify-spec-figures`（见 PR）。
- **变异自检**：见 §9。

## 9. 变异自检

| 变异 | 期望变红 |
|---|---|
| 判定层去掉「仅 render 步」限制 | AC-D26-c 红 |
| 口径去掉「画布上真实存在」过滤 | AC-D26-g 红 |
| 口径去掉「clip 节点」过滤 | AC-D26-h 红 |
| `parseRepairHandoff` 放宽该字段校验 | AC-D26-d 红 |
| `buildRepairHandoff` 空数组也产出字段 | AC-D26-b 红 |
| 口径去掉「草稿已失败」门槛 | AC-D26-i 红 |
| 判定层不传草稿状态（接线断链） | AC-D26-j 红 |

## 10. 后续包（G-1b：替换执行与交互）

1. **服务端端点** `POST /agent/delivery-execution/replace-material`：校验目标 ∈ 本单交回件的 `replaceableNodeIds`（fail-closed）⇒ **原地刷新时间线轨道素材**（新增最小 op `replace_source`；`sources` 取当前画布 url ⇒ 无需重建、无需新 `draftNodeId`、不留孤儿草稿）⇒ 重置 `render` 步 ⇒ 事务回 `running`（复用既有 `rearmDeliveryExecution`，`choiceKind='retry_render'`）。
2. **前端**：卡片渲染「替换素材」区块（复用 `useNodeMediaUpload` 的 `applyFile`）⇒ 成功后提示继续。
3. ⛔ **不做**：付费「系统重生成该 clip」另立项（用户拍板：G-1 只做零付费替换）。

## 11. 配图规范自检

- 图号连续：图 1；图注说明「这张图说明了什么」；正文 §5 引用图 1；§0 索引登记。
- 校验：`pnpm verify-spec-figures`。
