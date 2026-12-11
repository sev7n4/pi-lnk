# A4b-2 交付执行器（计划驱动的自动推进）· 规格

日期：2026-12-11
状态：**已实施（2026-12-11，方案 X 已拍板）** —— 见 §7 实施落地记录
上游：[A4b 执行事务规格](./2026-12-11-delivery-execution-transaction-design.md) §2.7 / §2.8
父计划：[交付物 2 实施计划](../plans/2026-12-10-one-confirm-video-chain.md) §2 阶段 A / A4
已落地：A4a（计划产出方）· A4b-1（事务状态机 + 进度投影，惰性）

---

## 0. 结论摘要

A4b-1 交付的是**事务状态机**（能建、能推进、能投影），但**没有任何代码调用 `advance()`**
⇒ 事务建好后停在 `state='running'` + 首步 `pending`，不会自动发起生成、不编排时间线、不渲染。

A4b-2 补的就是这一层：**执行器（runner）**——按计划决定「现在该执行哪一步」，
执行它，判定它是否真的完成，然后推进到下一步。

> **一句话**：A4b-1 让服务端**能记账**；A4b-2 让服务端**能干活**。

### 0.1 边界

| 做 | 不做 |
|---|---|
| 步骤派发（generate / timeline / trim / render） | 不新建生成链路（复用既有 service/端点） |
| 终态判定（读 SSOT，不信模型自述） | 不新建第二套状态存储（事务仍落 `node.data.deliveryExecution`） |
| 服务端侧 gate 校验（不放宽 `pending_confirm`） | 不写重试/自愈（归交付物 3） |
| 批量授权的**表达**（在计划锚点上） | 不做失败修复选项 UI（归 A4c） |
| 驱动周期（tick） | 不改前端协议（`TaskItemStatus` 已够用） |

---

## 1. 代码核实（本节全部为回代码核实结论，非推测）

> 纪律：父计划 §1「回代码核实一切断言」；记忆教训 #1095（据「既有范式」立论被证伪）。

### 1.1 步骤之间**必然跨进程/跨时间** ⇒ 推进只能读 SSOT

| 事实 | 位置 |
|---|---|
| 视频生成是 fire-and-forget：`this.completeVideo(record.id, …).catch(console.error)` | `apps/server/src/studio/studio.service.ts:2354-2363` |
| 渲染 worker 是**独立进程**（`NestFactory.createApplicationContext` + setInterval 3s） | `apps/server/src/video-timeline.worker.ts` |
| runtime 的 `run_*` 是 job 化：start 即返 `{generationRecordId}`，回合即刻收口 | `services/pi-runtime/src/tools/generation.ts:122-132` |

⇒ **推论**：任何「调用栈驱动」的推进写法都不成立。
⇒ 执行器必须**周期性重读真值**（SSOT），据此决定每一步的状态。

### 1.2 统一的终态信号 = `node.data.status`

| 步骤 | 终态写入点 | 终态值 |
|---|---|---|
| `generate` | `StudioService.completeVideo` → `syncAgentNodeStatus(existing, { status:'completed', url })` | `completed` / `error` / `fallback_pending` |
| `timeline` | 同步返回（`VideoTimelineService.create`） | 立即 |
| `trim` | 同步返回（`VideoTimelineService.edit`） | 立即 |
| `render` | `VideoTimelineWorkerService.processQueuedJob` → 草稿节点 `status:'completed'`（失败 `'failed'`） | `completed` / `failed` |

⇒ **一个读取器覆盖四步** ⇒ 执行器不需要为每步写不同的完成探测。

⚠️ `fallback_pending`（BYOK）**不是失败也不是成功** ⇒ 必须显式处理，不能当 done。

### 1.3 Nest 侧没有 gate ⇒ 执行器必须自带校验（红线）

`AgentCanvasToolsService.startVideoGeneration`（`agent-canvas-tools.service.ts:2851-2898`）：

```
loadOwnedSession → findNode → assertProposalEpoch（可选） → 幂等检查 → resolveCanonicalVideoRequest → videoOrchestrator.start
```

⚠️ **它不检查 `node.data.status === 'pending_confirm'`** —— 那个检查在 **runtime 侧**
（`services/pi-runtime/src/gate/generation-gate.ts`）。

⇒ **服务端执行器直接调 `startVideoGeneration` 等于绕过用户确认**。
⇒ 执行器每一步执行前**必须**自带同款校验（`pending_confirm`；render 另需 `proposalKind`）。

### 1.4 「一次确认授权整批」目前**无处安放**（真实缺口）

- 用户的**一次**确认发生在**成片节点**的确认卡上（该节点携带 `deliveryPlan`）；
- 但计划里的 N 个 clip 是**另外 N 个视频节点**，各自 `pending_confirm`；
- runtime gate 放行的依据是**节点状态**（`generation-gate.ts:119`、`:204`、`:229`）
  ⇒ 没有节点状态 = 没有授权。

⇒ 「一次确认 ⇒ 批内多步」这条语义（父计划 §4 风险表第 1 行）**必须被显式表达**，
否则执行器要么卡住、要么绕过 gate。**这需要一次设计拍板**（见 §2.5）。

### 1.5 时间线链路的真实步骤序列（比 A4b 规格 §2.2 更细）

```
create(sourceNodeIds)  → 草稿节点 vt_<uuid>（status:'draft'，带 timeline）
  ↓
edit(ops)              → applyTimelineOps 产出 reduced.requestsRender
                          为真 ⇒ 置 status:'pending_confirm' + proposalKind:'video_timeline_render' + proposalEpoch+1
  ↓
render()                → 建 generationRecord{type:'video_timeline_render', status:'queued'}（**必须**已 pending_confirm + proposalKind）
  ↓
worker                 → 渲染 ⇒ 草稿 status:'completed' + 新建成片节点 vf_<uuid>（url/title/generationRecordId）
```

⚠️ 两个必须注意的点：

1. **`create` 硬编码 export**（`resolution:'1080p'` / `volume:1` / `muted:false` /
   `keepFullAudioTail:false` / `fileName: title`）⇒ **计划的 `timeline.export` 会被丢弃**
   ⇒ 必须补一步把计划 export **写回** timeline（不能只靠 `create`）。
2. **`render` 端点不会自动 propose-render** ⇒ 必须先 `edit`（带 render 请求）再 `render`
   （与 A4b 规格 §2.2 的 M5 核实结论一致）。

### 1.6 `clip.nodeId` 由模型提供，服务端不推导

`DeliveryClip.nodeId`（`packages/shared/src/deliveryPlan.ts:52`）是**模型**在 propose 时填的。
服务端**不**推导、不兜底新建 ⇒ 缺失即 `needs_repair`（A4b 规格 §2.2「不造节点」）。

### 1.7 ⭐ runtime 侧 gate 的完整判定（2026-12-11 补核，推翻了「必须下沉 shared」的结论）

`services/pi-runtime/src/gate/generation-gate.ts`（`checkGenerationGate`）：

| 层 | 判定 | 位置 |
|---|---|---|
| 工具白名单 | `run_image_generation` / `run_video_generation` / `run_text_generation` / `run_audio_generation` / `video_timeline_render` | `:105-112`（⚠️ **`video_timeline_create` 不在白名单** ⇒ 时间线创建**根本不设门禁**） |
| 层① 同轮自批 | `store.wasProposedThisTurn()` ⇒ 拦截（等用户下一条消息） | `:220-225` |
| 层② 画布 SSOT | `node.data.status === 'pending_confirm'`；render 另需 `proposalKind === 'video_timeline_render'` | `:227-234` |
| V-γ 重试预算 | 第 2 次 run 直接放行（`retry:true`，「用户首次确认已表达该节点生成意图」）；第 3 次需用户重新确认 | `:197-218` |
| fail-closed | 查询异常 ⇒ 拦截 | `:211-213`、`:237-238` |

⇒ **两条关键推论**：

1. ⭐ **服务端执行器根本不走 runtime gate**（它直接调 `AgentCanvasToolsService`）
   ⇒ **执行器要写的 gate 判定是它自己的**，与 runtime 的 gate 是**两套不同的判定**
   （前者管「服务端能不能为这个节点发起生成」，后者管「模型现在能不能发起生成」）
   ⇒ ⭐ **不需要把 gate 下沉到 `@lnkpi/shared`，不需要改 pi-runtime 的依赖，不需要改它的 Dockerfile**
   ⇒ 方案 X 的实施成本从「跨包重构 + 构建面变更」降到「Nest 侧写一条显式授权判定 + 用同一组测试向量锁住语义」。
2. ⭐ **模型插不进来是天然结果**：clip 节点不在 `pending_confirm`（或已被执行器置为 `generating`）
   ⇒ runtime gate 会拦住模型自己发起的 `run_*` ⇒ **执行器成为唯一执行路径**（正合 FR-B4「模型不得插队」）。

⚠️ **残余风险（不消除、只登记）**：`pending_confirm` / `proposalKind` 这两个**词表**在两侧各有一份
⇒ 语义漂移风险存在，但**这是既有状态**（Nest 侧 `VideoTimelineService.render` 已经在读
`status==='pending_confirm'` + `proposalKind`）⇒ 不新增漂移面，只需**用同一组测试向量**把两侧钉住。

---

## 2. 设计

### 2.1 执行器对象

沿用 A4b-1 的事务对象，**只加一个字段**：

```
deliveryExecution: {
  …（A4b-1 的字段）
  draftNodeId?: string,     // ← A4b-2 新增：timeline 步产出的草稿节点 id（后续步的锚点）
}
```

⭐ **为什么不新建表**：与计划同域（A4b 规格 §2.1 的纪律「不新建第二套状态存储」）。

### 2.2 步骤派发表

| step | 目标 | 执行动作 | 同步/异步 | 终态信号 |
|---|---|---|---|---|
| `generate` | `plan.clips[].nodeId`（全部） | 对每个未启动的 clip 节点调 `startVideoGeneration` | 异步（job 化） | 各节点 `status==='completed'` 全齐 ⇒ done |
| `timeline` | 新草稿节点 | `VideoTimelineService.create({ sourceNodeIds })` + **写回计划 export** | 同步 | 立即 done（记 `draftNodeId`） |
| `trim` | 草稿节点 | `VideoTimelineService.edit({ ops: 计划 trims })` | 同步 | 立即 done |
| `render` | 草稿节点 | `edit`(render 请求) ⇒ `render()` | 异步（worker） | 草稿 `status==='completed'` ⇒ done |

⚠️ `trim` 与 `render` 的边界：`timeline.trims` 非空才产生 `trim` 步（A4b-1 的步骤推导规则）。
⇒ `trims` 为空时，`render` 步必须**自己**带上一次 render 请求的 `edit`（否则 `proposalKind` 缺失 ⇒ render 必失败）。

### 2.3 推进算法（每 tick 一次）

```
tick(sessionId, userId, nodeId):
  exec = 读事务；exec.state !== 'running' ⇒ 返回
  plan = 读计划（再校验一次）
  step = 第一个 status ∈ {pending, running} 的步骤

  switch step.key:
    'generate':
      targets = plan.clips.map(nodeId)
      任一缺失 ⇒ advance('generate','failed','缺少镜头节点 id') ⇒ needs_repair
      statuses = targets.map(读节点 status)
      任一 ∈ {error, failed} ⇒ advance('generate','failed', ...) ⇒ needs_repair
      全齐 completed ⇒ advance('generate','done')
      否则 ⇒ 对未启动的（status ∉ {generating, completed}）调 startVideoGeneration
             并先 advance('generate','running')
    'timeline':
      若已有 draftNodeId ⇒ 跳过（幂等）
      draft = create(sourceNodeIds)
      !draft.ok ⇒ advance('timeline','failed', draft.error)
      否则 ⇒ 写回 export + 记 draftNodeId + advance('timeline','done')
    'trim':
      draft = 读 draftNodeId（缺失 ⇒ failed）
      res = edit(ops)
      !res.ok ⇒ advance('trim','failed', res.error)
      否则 ⇒ advance('trim','done')
    'render':
      draft = 读草稿节点 status
      'completed' ⇒ advance('render','done') ⇒ 事务 completed
      'failed' ⇒ advance('render','failed', ...)
      否则（queued/generating/draft）：
        若草稿尚未 pending_confirm ⇒ edit(render 请求)  ⇒ 置 proposalKind
        render() ⇒ 建 queued 记录 ⇒ 保持 running（等 worker）
```

⭐ **幂等**：每一步都必须**可重复执行**（tick 会重复触发）⇒
- `generate` 靠 `startVideoGeneration` 自带的 `status==='generating'` 幂等；
- `timeline` 靠 `draftNodeId` 存在性跳过；
- `trim` 靠 `edit` 的幂等语义（同一 ops 重复应用结果一致）；
- `render` 靠「草稿已是 `pending_confirm` ⇒ 不重复 edit」+ `render()` 重复调用会**再建一条 queued 记录**
  ⇒ ⚠️ **必须防重**（见 §2.6）。

### 2.4 驱动方式（周期 tick，不靠事件）

| 方案 | 评价 |
|---|---|
| **周期 tick（选定）** | 每 N 秒重读 SSOT ⇒ **不漏事件**（进程重启/事件丢失都能自愈）；与仓库既有 worker 范式同款（`video-timeline.worker.ts` / `generation-reaper`） |
| 事件驱动（hook `syncAgentNodeStatus` / worker） | 少一次扫描，但**漏一个事件 ⇒ 事务永久卡死**，且 hook 点跨模块（studio ↔ agent） |

⚠️ **候选发现**：事务落在 `session.canvasData` 的 JSON 里 ⇒ 全表扫不可接受。
⇒ **内存注册表**（`Map<sessionId, Set<nodeId>>`，`start` 时登记）+ **启动/周期恢复扫描**
（`Session.where({ updatedAt: { gte: 截止时间 } })` ⇒ 有界）。

### 2.5 ⚠️ 批量授权：需要一次拍板（**阻塞项**）

§1.4 的缺口必须先解。可选方案：

| 方案 | 做法 | 代价 |
|---|---|---|
| **X（推荐）** | 计划锚点授权：事务建在**成片节点**上，其存在即「用户已确认该计划」；执行器对 clip 节点的授权判定改为「节点在**本事务的 `plan.clips`** 内 **且** 事务 `planDigest` 与节点上计划的指纹一致」⇒ **不放宽** `pending_confirm` 本身，只把授权**来源**从「节点自己的确认」换成「计划的一次确认」 | ⭐ **代价已被 §1.7 降级**：执行器走自己的判定，不碰 pi-runtime ⇒ 不改跨包依赖、不改 Dockerfile；只需在 Nest 侧写显式判定 + 用同一组测试向量钉住语义 |
| Y | 给每个 clip 节点各弹一次确认 | 违背「一次确认」（FR-4） |
| Z | 放宽 gate：只要有活动事务就放行任意节点 | ❌ 违反红线「不得放宽 `pending_confirm` 的 SSOT 校验」 |

⚠️ **X 的边界必须写死**：授权范围**有界** = 本事务 `plan.clips[].nodeId` / `plan.timeline.sourceNodeIds`
⇒ 范围外的节点**仍然**必须自己 `pending_confirm`（执行器不得发起）。
⭐ **X 的额外收益**：clip 节点不在 `pending_confirm` ⇒ runtime gate 会拦住模型自己发起的 `run_*`
⇒ **模型插不进来是天然结果**，执行器成为唯一执行路径（正合 FR-B4）。

### 2.6 防重（render 步）

`render()` 每次调用都会**新建**一条 `generationRecord{type:'video_timeline_render', status:'queued'}`
⇒ tick 重复触发 ⇒ 重复排队 ⇒ 重复渲染（**烧钱**）。

⇒ 必须有一处幂等锚：草稿节点上记 `renderRecordId`（或 `renderRequestedAt`），
tick 时「已有 queued/generating 的 render 记录 ⇒ 不重复调用 render()」。

⚠️ 这是**必须单测 + 变异自检**的一条（等价于 A4b-1 的 AC-B8 幂等，只是作用在 render 步）。

---

## 3. 功能需求

### FR-B9 步骤派发由计划决定

- 执行器只按 `plan` 派发步骤，不得引入计划外步骤；
- 目标节点缺失 ⇒ `needs_repair`（不造节点）；
- 每步执行前**自带 gate 校验**（§1.3 红线）。

### FR-B10 终态判定读 SSOT，不信模型自述

- 每步是否完成**只**由画布节点 `data.status` 与 `generationRecord.status` 判定；
- 不接受任何「模型说完成了」作为依据。

### FR-B11 批量授权不放宽 gate

- 一次确认的授权范围**有界** = 本事务 `plan.clips` / `plan.timeline.sourceNodeIds`；
- 范围外的节点仍然必须自己 `pending_confirm`；
- gate 判定口径**单一来源**（§2.5 X）。

### FR-B12 步骤幂等

- 每步可被 tick 重复触发而不产生重复副作用（§2.3 幂等表 + §2.6 render 防重）。

### FR-B13 驱动自愈

- 进程重启后，事务能靠恢复扫描继续推进，不永久卡死；
- tick 读到 `state !== 'running'` 的事务 ⇒ 不再纳入活跃集合。

### FR-B14 事实可查（FR-8）

- 每步的执行事实（目标节点 id / render record id / 失败原因）落进 `deliveryExecution.steps[].detail`。

---

## 4. 验收判据

| # | 判据 | 验证方式 |
|---|---|---|
| AC-B10 | `generate` 步：所有 clip 节点 `completed` ⇒ 该步 done；任一 error ⇒ `needs_repair` | 单测 + 失败注入 |
| AC-B11 | `timeline` 步：`create` 后事务记下 `draftNodeId`；**计划 export 写回** timeline（分辨率/音量/静音/尾音保留） | 单测（逐字段断言 export） |
| AC-B12 | `trim` 步：`trims` 为空 ⇒ **不产生** trim 步；非空 ⇒ ops 落到草稿 | 单测（口径锁） |
| AC-B13 | `render` 步：重复 tick ⇒ **只排一条** render 记录 | 单测 + 变异自检 |
| AC-B14 | gate：未在本事务计划内的 `pending_confirm` 节点 ⇒ 执行器**不得**发起生成 | 单测 + 变异自检 |
| AC-B15 | 全部步骤 done ⇒ 事务 `completed`；任一步失败 ⇒ `needs_repair`（**不重试**） | 单测 |
| AC-B16 | 进程重启后能恢复推进（恢复扫描能发现活跃事务） | 单测 |

> **变异自检最低集合**（A4b-2 维度）：
> 1. 去掉 gate 校验 ⇒ AC-B14 必须转红；
> 2. render 防重去掉 ⇒ AC-B13 必须转红；
> 3. export 写回去掉 ⇒ AC-B11 必须转红；
> 4. 「全齐 completed」判据改成「任一 completed」⇒ AC-B10 必须转红。

---

## 5. 风险与边界

| 风险 | 对策 |
|---|---|
| 执行器绕过用户确认（烧钱） | 每步自带授权判定（§2.5 X）；授权范围有界（FR-B11） |
| 重复排队 render（重复渲染烧钱） | §2.6 防重 + AC-B13 |
| 计划 export 被丢弃（成片参数不符确认） | AC-B11 逐字段断言 |
| 两套 gate 语义漂移 | ⭐ **已降级**（§1.7）：执行器走**自己的**判定，不碰 pi-runtime ⇒ 不新增漂移面；用**同一组测试向量**钉住 `pending_confirm`/`proposalKind` 词表 |
| 模型插队（模型自己发 `run_*`） | ⭐ **天然规避**（§1.7）：clip 节点不在 `pending_confirm` ⇒ runtime gate 拦截 ⇒ 执行器是唯一执行路径 |
| tick 扫描拖垮 DB | 有界恢复扫描 + 内存注册表 |
| 事务永久卡死 | tick 自愈（FR-B13）；失败即 `needs_repair`（**不重试**，归交付物 3） |
| 与交付物 3 重复实现自愈 | 本步**只置态**，不重试 |

---

## 6. 未闭环项

- ✅ **§2.5 批量授权方案 = X（已拍板并实施）** —— 2026-12-11 用户授权「继续推进 A4b-2」，
  按 X（计划锚点授权）落地；Y 违背「一次确认」、Z 违反安全红线。
- ⚠️ **「授权判定」与 runtime gate 的语义对齐**：已用同一组词表向量
  （`pending_confirm` / `video_timeline_render`）钉住（`delivery-authorization.test.ts`）；
  不消除漂移风险，但不新增漂移面（执行器不碰 runtime gate，见 §1.7）。
- ✅ **`trimOps` 形状已核实并落地**：`TimelineOp.trim` = `{op:'trim', node_id, source_in_sec, source_out_sec}`；
  计划里的 `trims` 是 camelCase ⇒ 经 `timelineTrimOps()` 显式映射（禁自造）。
- ⚠️ **A5 预检未接** ⇒ 执行前无预检闸门（`preflight` 恒空）。
- ⚠️ **A4c 未接** ⇒ `needs_repair` 无用户可选修复项。
- ⚠️ **P2 余额前置校验未接**（本轮**新增登记**）：计划提到的「启动前一次性校验余额 ≥ 计划总额」
  不在既定 R1–R9 实施面内；且 `plan.budget.estimatedCost` 是**模型自报**（禁信），
  权威估价须走 `pricing.quote({capability:'video',…})`——口径需单独设计+拍板，**本轮不硬塞**。
- ⚠️ **真机验证未做**（**保护性设计**）：周期驱动默认关闭
  （`DELIVERY_RUNNER_ENABLED === 'true'` 才起 timer）⇒ 合并/部署后不会未经授权真实扣费。
  授权取证时用 `tickOnce()` 显式驱动（不受 flag 限制）。

---

## 7. 实施落地记录（2026-12-11）

| 步骤 | 落点 | 验证 |
|---|---|---|
| R1 显式授权判定 | `apps/server/src/agent/delivery-authorization.ts` | 15 条单测；变异 **6/6** 精确转红 |
| R2 执行器纯逻辑 | `packages/shared/src/deliveryRunner.ts` | 28 条单测；变异 **8/8** 精确转红 |
| R3 Nest 执行器 | `apps/server/src/agent/delivery-runner.service.ts` | 13 条单测；变异 **4/4** 精确转红 |
| R4 事务加 `draftNodeId` | `packages/shared/src/deliveryExecution.ts` | 含在 R2 单测 |
| R5 周期驱动 | `apps/server/src/agent/delivery-runner.driver.ts` | 10 条单测；变异 **4/4** 精确转红 |
| R6 登记接线 | `agent-canvas-tools.controller.ts`（start 后 register，`@Optional`） | 含在 driver 单测 |
| R7 模块注册 | `agent.module.ts`（provider，默认不开 timer） | 类型检查通过 |

⭐ **变异自检总览 22/22 精确转红**。三条实录教训：
1. **等价变异**：`sourceNodeIds` 与 `clips.nodeId` 完全相同 ⇒ 删掉并集一侧不红 ⇒
   补「只在 sourceNodeIds 出现的节点」口径锁（A6）。
2. **可变量传导**：「全齐 completed ⇒ done」改「任一」⇒ 必须配「另一节点未启动时仍派发」断言（B10）。
3. **防御纵深**：「计划外节点不发起」有**三层**防御（plan.clips 结构有界 / R2 授权过滤 / R3 gate）
   ⇒ 破两层仍不红是**正确的**；该判据已在 R1(A1) 与 R2(B14) 分别检出，
   刻意不在 R3 再造一个「必须转红」的假变异（R3-A2 已移除并在脚本注释登记）。

⭐ **安全默认**：driver 默认关闭（`DELIVERY_RUNNER_ENABLED` opt-in）；
`onModuleDestroy` 清 timer；恢复扫描有界（2h）；tick 单飞（不重叠）。
