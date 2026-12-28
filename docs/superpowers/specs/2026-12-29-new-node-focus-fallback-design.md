# 新建节点自动聚焦静默失败修复设计规格

> 状态：待评审（2026-12-29）· 待实施
> 起因：生产 CDP 三入口实测（Dock「＋添加节点」、空白处右键选类型、从节点连线新建）显示
> `focusNodeById` 已执行到末尾（`selected=true` + `neo-node-locate-flash=true`），
> 但 `.vue-flow__transformationpane.style.transform` 全程不变；连线新建节点落在视口外。
> 分支约定：实现走 feature 分支 + PR + squash merge；**合并 / 部署 / 生产取证需单独授权**。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 聚焦调用链与 `fitView` 静默失败后的确定性兜底分支 | §5 | 锚定判据落点与失效条件 |

## 1. 目标与完成定义

- **目标**：新建节点（文本 / 图片 / 视频 / 音频）与其余显式定位入口，在节点测量盒尚未就绪时仍能**真实改变主画布视口**并把目标节点带入视口；不再出现「闪烁高亮说已定位、视口却没动」的假信号。
- **完成定义**：§7 全部判据转绿；`vue-tsc -b` exit 0；生产 CDP 三入口复测 `transform` 改变且新节点进入视口。

## 2. 根因（代码实证）

1. `CanvasPage.vue:2070` `focusNodeById` 在 `await nextTick()` 后立刻调 `vueFlowRef.value?.fitView({ nodes:[id], padding:0.45, duration:320, maxZoom:1.05 })`。
2. `@vue-flow/core` 1.48.2 `fitView`（`vue-flow-core.mjs:5683`）遍历 `state.nodes`，仅把 `node.dimensions.width && node.dimensions.height` 的节点纳入 `nodesToFit`；为空时 `return Promise.resolve(false)`，**不抛错、不告警**。
3. 新建节点的 `dimensions` 由 `Nodes` 组件的 `ResizeObserver`（`vue-flow-core.mjs:9780`）异步回填，`nextTick()` 时刻仍为 `{width:0,height:0}` ⇒ `nodesToFit=[]` ⇒ 静默返回 false。
4. `focusNodeById` 未检查返回值，仍执行 `triggerLocateFlash([id])` ⇒ 1.2s 定位闪烁制造了「已定位」的**假信号**。
5. 同族路径：`focusNodesByIds`（`:2090`）、`handleAgentTurnComplete`（`:1968`）同样直接 `fitView({nodes})`。
6. `useCanvasViewport.ts:29` 已有生产实证记录同一现象：「loadSession 的 nextTick 窗口内节点测量盒尚未就绪，fitView({nodes}) 静默返回 false」，已用 `computeContentViewport` + `setViewport` 解决脏视口恢复。

## 3. 第一原则：吃满上游、不重复造轮子

**声明**：本单不新增视口计算引擎、不新增数据字段，只复用上游公开 helper 与本项目既有尺寸表做接线。

| 候选 / 等价物 | 位置 | 结论 |
|---|---|---|
| `getTransformForBounds` | `@vue-flow/core` 1.48.2 公开出口（`dist/index.d.ts:34`） | ✅ **复用**：`fitView` 自身使用的同一函数，保证兜底视口与正常 `fitView` 逐值同构 |
| `getNodeSize` | `apps/web/src/composables/useCanvasGrouping.ts:23` | ✅ **复用**：既有 `text/image/video/audio` 尺寸表，已被 `computeNewNodePosition` 用作布局真源 |
| `computeContentViewport` | `apps/web/src/composables/useCanvasViewport.ts:31` | ⚠️ 不复用：按**全部节点**包围盒算视口，无法满足「只聚焦新节点」；同族思路参考 |
| `useNodesInitialized` / `nodesInitialized` 事件 | `@vue-flow/core` 1.48.2 | ⚠️ 不采用：要求**全画布**节点均测量完成，任一存量节点零尺寸即永不就绪；且需等待未知时长 |
| `updateNodeInternals` | `@vue-flow/core` 1.48.2 | ⚠️ 不采用：触发内部测量但不保证同步完成，仍需轮询；确定性不如直接用既有尺寸表 |

## 4. 范围

### 4.1 本单做

1. 新增纯函数 `computeFocusViewport(nodes, viewSize, options)` 与接线函数 `focusNodesInViewport(flow, allNodes, ids, viewSize, options)`（`apps/web/src/composables/useCanvasNodeFocus.ts`）：
   - 先调用 `flow.fitView({ nodes: ids, ... })`（正常路径逐字节保持旧行为）；
   - 仅当返回 falsy 时，用 `getNodeSize` 取目标节点确定性尺寸算包围盒，再交给 `getTransformForBounds` 算视口，调 `flow.setViewport(vp, { duration })`。
2. `CanvasPage.vue` 三处调用改为 `focusNodesInViewport`：`focusNodeById`、`focusNodesByIds`、`handleAgentTurnComplete`；`viewSize` 取 `canvasAreaRef.value?.clientWidth/clientHeight`。
3. `triggerLocateFlash` 仅在聚焦确实成功后触发（消除假信号）。
4. 行为级单测 `useCanvasNodeFocus.test.ts`（`fitView` 返回 false 时兜底 `setViewport` 的视口确有把目标带入中心、四类节点尺寸覆盖、fitView 成功时不重复 setViewport），以及 `CanvasPage` 静态接线断言 + 变异自检。

### 4.2 本单明确不做

- ⛔ 不改普通点击节点 `onNodeClick` 的视口行为（SP-C：视口是用户的状态，点选不移动视口）。
- ⛔ 不改 `restoreContentViewport`（全览恢复已自有 `computeContentViewport` 兜底）。
- ⛔ 不改节点尺寸表、不改 `computeNewNodePosition` 布局算法。
- ⛔ 不引入轮询 / 定时器等待 `nodesInitialized`。

## 5. 决策流

见 图 1：正常 `fitView` 成功时零额外动作，只有它静默失败才走确定性兜底，两条路径都能把目标节点中心带到画布中心。

```mermaid
flowchart TD
  A[focusNodeById / focusNodesByIds / handleAgentTurnComplete] --> B[selectOnlyNode + nextTick]
  B --> C[flow.fitView nodes=ids]
  C --> D{fitView 返回 true?}
  D -->|是| F[triggerLocateFlash]
  D -->|否: dimensions 未就绪| E[getNodeSize 取确定性包围盒]
  E --> G[getTransformForBounds 算视口]
  G --> H[flow.setViewport vp duration]
  H --> I{返回 true?}
  I -->|是| F
  I -->|否| J[不触发闪烁: 不造假信号]
```

**图 1 · 聚焦调用链与 fitView 静默失败后的确定性兜底分支**

## 6. 不变量与风险

- `fitView` 成功分支**逐字节等价**于现状（无回归面）。
- 兜底用 `getNodeSize` 的类型默认尺寸，与 `computeNewNodePosition`  Placement 所用尺寸一致，因此新节点在创建瞬间与测量完成后的视口目标一致。
- `setViewport` 与 `fitView` 共用 `transformViewport`（含 `translateExtent` clamp 与 d3 transition），因此 duration 动画语义一致。
- 若 `canvasAreaRef` 宽高为 0（画布隐藏）则 `computeFocusViewport` 返回 null，不触发闪烁，不抛错。

## 7. 判据与变异自检

| # | 判据 | 落点 | 变异自检 |
|---|---|---|---|
| B-1 | `fitView` 返回 false 时必调用 `setViewport`，且视口把目标节点中心映射到画布中心 | `useCanvasNodeFocus.test.ts` | 删兜底分支 ⇒ B-1 转红 |
| B-2 | 文本/图片/视频/音频四类节点均用 `getNodeSize` 兜底尺寸 | `useCanvasNodeFocus.test.ts` | 尺寸改固定值 ⇒ B-2 转红 |
| B-3 | `fitView` 返回 true 时**不**调用 `setViewport` | `useCanvasNodeFocus.test.ts` | 去掉早退 ⇒ B-3 转红 |
| B-4 | `focusNodeById` / `focusNodesByIds` / `handleAgentTurnComplete` 均经 `focusNodesInViewport` | `CanvasPage` 静态契约 | 回退任一处 ⇒ B-4 转红 |
| B-5 | `triggerLocateFlash` 仅在聚焦成功后触发 | `CanvasPage` 静态契约 + 单测 | 无条件闪烁 ⇒ B-5 转红 |
