# 交付执行事务被客户端 PATCH 抹为 null 的修复设计

> 日期：2026-12-11
> 触发：用户要求「生产 UI 用户行为侧验证一次确认 → 完整 timeline/render/mp4 闭环」。
> 干净会话一次确认成功（`waiting_user resolved reason=answered`），但随后
> `deliveryExecution` 从 `running` 变为 `null`，执行器读不到事务，链路不推进。
> 关联规格：`2026-12-11-delivery-execution-runner-design.md`、`2026-12-11-delivery-execution-transaction-design.md`、
> `2026-12-11-delivery-plan-nodeid-contract-fix-design.md`（后者 §2.2 曾把该现象误判为多轮污染，本文推翻）。

## 1. 真机事实（生产 SSOT 取证）

干净会话 `cmxixky8a00o7p201c5klw86e`，单 clip 8s（已含 #1110 的 clips[].nodeId）：

1. 模型产出合法 plan：`clips[0].nodeId = video-1796990380789-3`（画布真实节点），
   `timeline.sourceNodeIds` 一致，export 六字段齐全 ⇒ #1110 契约修复在生产生效。
2. 一次确认成功：`waiting_user resolved reason=answered`；
   `deliveryExecution = { state:running, steps:[generate:pending,timeline:pending,render:pending] }`
   （12:06:35.681Z，键存在、值为事务对象）。
3. 约 1 分钟后（12:07:43Z）：`deliveryPlan` 完整保留，但 `deliveryExecution = null`（**键存在、值为 null**）。
   节点 status=generating，`generationRecordId` 已写入。
4. 副作用：周期执行器 `tick()` 读 `node.data.deliveryExecution` 得 null ⇒ `readExecution` 返回 null ⇒
   `tick` 直接 noop ⇒ 永远不推进 timeline/render。整条「一次确认自动成片」链断裂。

结论：这是**稳定可复现的架构缺陷**，与前一轮的「多轮交互污染」猜测无关；#1110 修好的 nodeId 契约
被这个缺陷兜头盖住，两者叠加导致端到端始终跑不通。

## 2. 根因分析（systematic-debugging Phase 1）

逐层排除服务端写路径（全部在最新 master `11c7930c` 源码核实）：

| 层 | 位置 | 事实 |
|---|---|---|
| 执行事务写入 | `delivery-execution.service.ts:224-239 writeExecution` | `transactGovernedCanvasOps` 局部 `update_node`，只写 `deliveryExecution` 键，浅合并 |
| 常规生成启动 | `video-generation.orchestrator.ts:56-68` | `update_node` payload 仅 `status/generationStartedAt/prompt`，浅合并 |
| 确认时事件 | 生产 `AgentEvent` 12:06:35.692-694 共 4 条 `canvas_action` | 全部是局部 `update_node`，**无一条**含 `deliveryExecution:null` |
| 服务端字段剥离 | `sessions-canvas-patch.ts CLIENT_FORBIDDEN_NODE_DATA_KEYS` | 白名单**不含** `deliveryExecution`/`deliveryPlan` |

⇒ 服务端从未显式写 null。null 来自**客户端 PATCH**：

- `apps/web/src/utils/canvasDiff.ts` 的 `diffCanvasData`：
  ```
  // saved 独有键 ⇒ null 覆盖
  for (const key of Object.keys(savedData)) {
    if (key in curData) continue
    if (CLIENT_FORBIDDEN_NODE_DATA_KEYS.has(key)) { droppedKeys++; continue }
    dataChanges[key] = null
  }
  ```
- `deliveryExecution` 在**前端代码里零字面量引用**（`git grep deliveryExecution apps/web/**` 无结果）——
  前端 store 不认识该字段：服务端 start 写入并同步后，`lastSaved` 有 exec，但前端某路径重建节点时
  `current` 丢了 exec ⇒ diff 判「有→无」⇒ 下发 `deliveryExecution: null`。
- 服务端 `sanitizeClientOps`（`sessions.service.ts:144` 客户端 PATCH 唯一入口）白名单也未保护该键
  ⇒ null 落库。
- `deliveryPlan` 同理（旧多轮 session 里也观察到被抹 null），只是本次干净会话里前端恰好保留到取证时。

这是 `status` / `generationRecordId` / `digest*` 同类问题的**遗漏**：
A4b 新增的两个服务端单一写者字段没有同步进既有的双端 ratchet 白名单。

## 3. 第一原则：吃满上游、不重复造轮子

| # | 等价物检索 | 结论 |
|---|---|---|
| 1 | 上游 pi-agent-core / 既有代码是否已有「服务端字段禁客户端回写」机制 | **有**：`CLIENT_FORBIDDEN_NODE_DATA_KEYS` 双端 ratchet（`apps/web/src/utils/canvasDiff.ts` 与 `apps/server/src/sessions/sessions-canvas-patch.ts`），已保护 `status/generationRecordId/digest*/stale/contentHash/version/assetId/...` |
| 2 | 能否只做接线而非新建 | **能**：不新增任何机制/字段/常量，只把两个既有字段登记进既有白名单，前端 diff 自动丢弃、服务端 sanitize 自动剥离，双保险 |
| 3 | 禁造数 / 禁自报 | 遵守：不新增判据字段，不把模型自述当证据；缺陷与修复均用生产 DB 快照 + 源码 + TDD 红灯取证 |

⇒ 修复是「接线优先于新建」的范例：零 migration、零新字段、零新依赖。

## 4. 修复

在两端 `CLIENT_FORBIDDEN_NODE_DATA_KEYS` 同步加入：

- `deliveryExecution`：服务端 `DeliveryExecutionService` 单一写者持有的事务状态。
- `deliveryPlan`：服务端写侧校验后落库的归一化计划（A3 收据唯一权威来源）。

效果：
- 前端 `diffCanvasData` 对这两个键的任何变化（含「有→无」）一律丢弃并计入 `droppedKeys`；
- 服务端 `sanitizeClientOps` 即使收到客户端误发的这两个键也剥除 + warn；
- 服务端 `agent-canvas-tools` 写 plan 与 `delivery-execution.service` 写 exec 走的是 governed canvas op，
  **不经过**客户端白名单，写入不受影响（已核实 `sanitizeClientOps` 仅 `sessions.service.ts:144` 调用）。

## 5. 验证

TDD 红灯→绿灯：
- 红灯：未改白名单时新增测试断言 `CLIENT_FORBIDDEN_NODE_DATA_KEYS.has('deliveryExecution')` 失败
  （`expected false to be true`），且 `saved` 有 exec / `current` 无 exec 的 diff 会产生 null 覆盖。
- 绿灯：加入两键后 `canvasDiff.test.ts` 15/15、`sessions-patch.service.test.ts` 17/17（含双端 ratchet
  逐字一致断言）、`canvas-patch-metrics.test.ts` 9/9、`canvas-write-governance.test.ts` 1/1 全绿。

待补：web 全量测试；合并/部署/生产真机复测（一次确认 → generate/timeline/render → MP4）需单独授权。

## 6. 未覆盖 / 风险

- 本次只修「字段被抹 null」这一个稳定缺陷。agnes-video 的 `video_queue_full` 503 限流是外部条件，
  不在本次范围；但单 clip 8s 的生产请求已在正常处理（本次 GenerationRecord=generating）。
- timeline/render/mp4 后两步仍**未经真机跑通**（此前每次都在 generate 步断裂）。修复后需部署 + 真机复测
  才能真正验证完整闭环；本规格不声称端到端已 ALL_PASS。
