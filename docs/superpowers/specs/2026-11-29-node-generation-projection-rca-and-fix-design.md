# 画布节点生成状态投影：根因分析与修复设计（RCA v1）

> 2026-11-29 · 生产会话 `cmx05m9d200a6pb01n0dxfvd7` · 节点 `video-1795925583522-10`
> 权威代码基准：master `7c37d154bc6a28ab0af321c9f8875ce37b86e565`（= 生产镜像 tag，gh api 核实）。
> 本文只做归因与设计，未改任何代码。

## 1. 症状与生产取证

用户对"生成失败·可重试"的视频节点点击重试（底部生成按钮 + 右上角重试图标，间隔 8s），
UI 瞬间回到失败态，疑似"没执行"。取证结论：

| 时间 (UTC) | 事件 | 证据 |
|---|---|---|
| 04:16:40 | 旧记录 `cmx1buoq9...` 创建 | 节点绑定的 `generationRecordId` |
| 04:28:32 | 旧记录 failed | 节点画布持久化 `status:failed, failureScope:historical` |
| 04:48:45 | 点击① → 新记录 `cmx1czy400...`，扣 315 | GenerationRecord + PointTransaction |
| 04:48:53 | 点击② → 新记录 `cmx1d043p...`，扣 315 | 同上（双扣，见 §2.4） |
| 04:49:01 | 用户截图：节点显示"生成失败·可重试" | 两条新记录此刻均 generating |
| 04:48:50→04:58:24 | 服务端对两条新记录做 90s×N 延迟重提 | 日志 `[completeVideo] 上游队列满，第 N/10 次重提` |

**重试执行了、扣费了、新任务在服务端跑了**——瞬间失败纯属前端/持久层的状态投影错误。

## 2. 根因分析（分层）

### 2.1 第 1 层（代码缺陷）：重试不换绑

`retryNodeGeneration`（`CanvasPage.vue:5435-5460`，已部署版本核实）只清 `errorMessage`，
不清 `generationRecordId`。`generateImageOrVideo`（`useNodeGeneration.ts:858-862`）把 status
patch 成 `generating` 时，节点仍指向旧失败记录。随后：

- `resolveStudioRecord` → `shouldApplyGenerationPoll`（`generationPollGate.ts:28-30`）：
  「nodeRecordId ≠ incomingRecordId ⇒ 拒绝」。**该门禁没有方向性**——它想拦"旧记录踩新绑定"，
  却把"新记录接管旧绑定"（重试的本意）也一并拦死。新 id 不写回、新任务不挂轮询。
- `generationPollSignature` watcher（`CanvasPage.vue:811-816`）看到 generating + 旧 id，
  用旧 id 启动轮询 → 旧记录早已 failed → 1-2 秒内把节点写回失败。

### 2.2 第 2 层（架构根因）：「记录→节点状态」投影缺所有权契约，多写者各持矛盾裁决规则

这不是单函数 bug。节点生成状态共有 **5 个写者**，各自对"哪条记录说了算"有不同答案：

| 写者 | 位置 | 裁决规则 | 本次事故中的角色 |
|---|---|---|---|
| ① start 响应回填 | `useNodeGeneration.resolveStudioRecord` | gate：id 不同即拒 | **拒收新记录**（主因） |
| ② 轮询回调 | `CanvasPage.vue:691-748` | 同上 gate | 旧记录失败写回（瞬间失败执行者） |
| ③ loadSession 对账 | `reconcileMissingGenerationRecords`（`CanvasPage.vue:5661-5743`） | **无 gate**；`byNodeId.set` 后写覆盖先写 ⇒ desc 列表下**最老记录赢** | 放大器：可把最老失败贴回节点 |
| ④ 服务端 B2 对账 | `CanvasNodeStatusService.reconcileTerminal`（`sessions-canvas-node-status.service.ts:132-155`） | 节点 pre-terminal 即合并**任意** 15min 内终态记录，**无新旧排序** | 同族踩踏洞（见 §2.3） |
| ⑤ 轮询墙钟 | `onTimeout`（22min） | 有 `nodeHasUsableOutput` 守卫 | 不参与瞬间失败 |

三个写者三套裁决规则（方向不分的 id 门禁 / 最老赢 / 任意终态赢），
**没有任何一层定义过"记录新旧"的排序语义**。这是经典的
multi-writer without ordering / last-writer-wins 病灶：谁后写谁赢，与因果无关。

### 2.3 服务端同族踩踏洞（比前端更隐蔽）

B3 迁移表（`NODE_STATUS_TRANSITIONS`）只管**状态词法合法性**：`generating → failed`
是合法迁移，所以 B2 完全可以在"节点已绑定新记录 generating"时，把 15min 窗口内
**任意一条更老的失败记录**（含延迟重提耗尽才落终态的老记录）写进 canvasData，
同时覆盖 `generationRecordId` 为旧 id——在**持久层**杀死新绑定的可见性。
本次事故中节点持久态恰好停在 failed（terminal）而侥幸未触发，但形态成立：
延迟重提功能（已在 master `7c37d154`）让老记录的终态 `updatedAt` 变得更新鲜，
反而**增大**了 B2 踩中窗口的概率。

### 2.4 下游后果：双击双扣

两次点击各扣 315 积分，看似是"无幂等"问题，实为同一根因的下游后果：
第一次点击后 1-2s 内节点被旧记录轮询写回 failed ⇒ `isNodeBusy` 守卫失效 ⇒
第二次点击不被视为重复操作，新建第二条记录再扣费。**修好 §2.1/§2.2，
本场景的双扣即消失**（通用幂等防护另列 P1，见 §4）。

### 2.5 第 3 层（产品/建模根因）：生命周期建模塌缩

- 前端无 `queued` 状态；服务端队列满时记录保持 `generating` 并在内部 90s×10 延迟重提，
  「排队中」「第 N 次重提」「下次时间」对用户完全不可见（排队语义存在但无投影）。
- 节点 ↔ 生成任务是 **1:N** 关系，却被建模成节点上的 **1:1 可变指针**
  （`generationRecordId`），所有写者围绕这个指针各自补判据——指针一旦换绑失败，
  整条投影链断裂。

## 3. 行业最佳实践对照

| 实践 | 本案对应 | 采纳方式 |
|---|---|---|
| **Single source of truth + 单写者投影**（event sourcing / versioned projection；etcd、Linear/Figma 同步模型） | 记录是权威事实，节点状态是投影；投影必须经**一个**带排序守卫的 choke point | §4 P0：三端共用同一排序裁决语义 |
| **Intent token / 乐观 UI 携带新键**（React Query/Apollo mutation 模式；Stripe idempotency key） | 发起重试 = 新意图，乐观 patch 必须先解绑旧记录，服务端确认后绑定新 id | §4 P0：start 时清 `generationRecordId` |
| **显式状态机 + backpressure 可见性**（Temporal 重试策略面、队列系统 position/attempt 上浮） | 队列满重提已是事实，attempt/nextAt 已写进 metadata，但 UI 不消费 | §4 P1：节点角标/诊断抽屉消费既有 `queuedRetryAttempt`/`queuedRetryNextAt` |
| **幂等键防双扣**（Stripe） | `/studio/video/start` 无幂等防护（B1 propose 的 409 守卫是同族先例） | §4 P1：start 前置 in-flight 409 守卫，复用 B1 形态 |
| **排序键而非指针判新旧**（Kafka offset / LWW+version） | 记录天然有服务端权威 `createdAt`，零新增字段 | §4 P0：排序函数锚 `createdAt`（+id 定序） |

## 4. 修复设计

### 4.0 第一原则：等价物检索结论表

| 拟新增物 | 等价物检索结论 | 处置 |
|---|---|---|
| "记录新旧"排序函数 | 全仓无 `isNewer/newerThan/createdAt 比较` 等价物（grep 取证，shared/server/web 均无）；数据面 `GenerationRecord.createdAt` 已存在且服务端权威 | **新建纯函数**（shared），零 migration |
| `queued` 状态 | 服务端无 queued 记录状态；但 `queuedRetryAttempt/queuedRetryNextAt` metadata 已由延迟重提写入（生产取证） | **不新增状态**，UI 消费既有 metadata |
| start 幂等守卫 | B1 `proposeGeneration` 409 守卫是同族先例（`NODE_STATUS_TRANSITIONS` 注释引用）；`/studio/video/start` 无 in-flight 判定 | 复用 B1 形态，P1 落地 |
| 客户端 record→createdAt 注册表 | poll/list/start 三条路径客户端均持有完整 record 对象，无需新建注册表 | gate 采用 intent-window 规则替代 |

### 4.1 P0：三端统一排序裁决（治本）

**D1 · 客户端 gate 无需改动（实施期推演修正）**
- 逐条推演发现：现行 gate 的「isNodeGenerating(nodeStatus) || pending ⇒ true」（`generationPollGate.ts:47-49`）
  对**未绑定**记录的 pre-terminal 节点本就放行采纳——intent-window 采纳语义已存在，
  缺的只是「旧绑定未清」这一前置条件（D2）。给 gate 加显式 intent-window 分支是
  等价无操作；而放宽「已绑定 + id 不同」会破坏 SSE 新绑定保护（§5 已否决）。
- ⇒ **gate 保持原样**，修改集中于 D2–D4。`generationPollGate.test.ts` 现有用例
  （含「拒收更新 id」）全部保持绿，作为纯 gate 语义的回归锚。

**D2 · 发起生成时解绑旧记录（`useNodeGeneration.ts` 各 start patch 点）**
- text/audio/image/video 四个分支的 `status: generating` 乐观 patch 统一带
  `generationRecordId: null`（抽一个 `startGenerationPatch()` helper，单一出处）。
- 覆盖全部入口：右上角重试、底部生成、诊断抽屉换模型重试（顺带治 §4.3 P2-a 的 stale-object）。
- 效果链：解绑 → gate 采纳新记录 → 新 id 写回 → 新任务挂轮询；旧记录轮询因 id 不等被拒。
- **意图窗口收尾（实施期补充，既有行为测试对撞后定稿）**：解绑是窗口语义而非销毁——
  尝试在拿到新记录前死亡（HTTP 4xx / 网络错）时，`patchGenerationError` 恢复
  `previousRecordId`（仅当节点当前确实无绑定；taskId 权威分支优先）。
  依据：既有测试 `keeps existing generationRecordId when structured error omits taskId`
  钉死的保护语义「再生成失败不得抹掉上一条记录的绑定」（诊断连贯性 + 画布已展示
  旧产物与绑定一致）。该测试已更新为新契约：
  `restores previous generationRecordId when structured error omits taskId`。

**D3 · 客户端对账改"新者赢 + pre-terminal 跳过"（`reconcileMissingGenerationRecords`）**
- 状态/错误/绑定类 patch：仅当节点**非 pre-terminal** 时应用；候选记录按 `createdAt`
  取**最新**（修 `byNodeId.set` 后写覆盖=最老赢的 bug）。
- 保留既有职责：inflight 记录启动轮询、completed 媒体回填（`resolveHistoricalFailurePatch`
  仍最先执行，dismissed 语义不变）。

**D4 · 服务端 B2 加排序守卫（`reconcileTerminal`）**
- 事务内按节点当前 `generationRecordId` 做**一次键读**取 bound 记录 `createdAt`；
  bound 比 incoming 新 ⇒ `skipped_current`。其余语义（迁移表、staged 退让、fail-soft）不变。

**D2–D4 合力**：四个写者收敛为两套一致语义——"发起即解绑 + 未绑定可采纳"
（意图窗口，采纳分支由既有 gate rule 5 承担）与"已绑定则 `createdAt` 新者赢"
（排序守卫）。任何一层单独修都会被其余写者绕过。

### 4.2 P1：排队可见性 + 通用幂等

- **P1-a 排队可见**：节点任务角标/诊断抽屉消费 metadata 既有
  `queuedRetryAttempt`/`queuedRetryNextAt`（零新字段、零状态枚举改动）。
- **P1-b start 幂等守卫**：`/studio/video/start` 对同 `(sessionId, nodeId)` 存在
  generating 记录时 409（复用 B1 形态），杜绝非本事故链路的双扣
  （如双开标签页）。P0 落地后本事故形态的双扣已消失，此项为纵深防御。

### 4.3 P2：同族遗留（独立立项，不混入本轮）

- **P2-a 换模型重试 stale-object**：`retryNodeGeneration` 先 `patchNodeMediaById` 再把
  **patch 前的 node 对象**传给 `generateForNode` ⇒ 换模型重试仍用旧模型（不可变更新陷阱）。
- **P2-b start 前持久化时序**：重试路径 POST 前不 flush/save，服务端
  `resolveCanonicalVideoRequest` 从持久化画布重解析参数 ⇒ 可能用旧参数启动
  （底部生成路径有 `flush()`，重试路径没有；且 `saveCanvas` 可被 overwrite 守卫拦下）。

## 5. 被否决的方案（对抗性复审）

| 方案 | 否决理由 |
|---|---|
| 仅在 retry 处清 `generationRecordId`（最小补丁） | 治标：③ reconcile 最老赢与 ④ B2 无排序照旧踩踏；换模型重试入口同样漏；不解决排队不可见 |
| gate 无条件放宽为"generating 即采纳" | **引入回归**：SSE 服务端发起生成时节点已绑新记录，旧记录终态会踩掉新绑定——正是 gate 要拦的方向 |
| 端到端新增 `queued` 状态 | 大改动（状态枚举/测试/UI 文案全链路）且**不解决写回竞态**；既有 metadata 已承载排队事实，消费即可 |
| 只修服务端 B2 | 前端 gate 方向性缺陷仍在，瞬间失败主链路原样复发 |

## 6. 回归影响矩阵

| 改动 | 波及面 | 回归风险 | 守卫 |
|---|---|---|---|
| D1 gate 不改 | — | 无改动面；既有 gate 用例作为回归锚 | `generationPollGate.test.ts` 全部保持绿 |
| D2 start 解绑 | 四个生成分支 + 三类入口 | 解绑窗口内诊断抽屉短暂无 recordId（展示层降级可接受）；run-group settled 循环用轮询不受影响 | 静态契约测试：unbind patch 单一出处、先于四分支 dispatch；**变异验证**（删行须转红） |
| D3 对账新者赢 | loadSession 对账、媒体回填、历史失败 dismissed | completed 回填路径不变（非 pre-terminal 节点照旧）；dismissed 由 `resolveHistoricalFailurePatch` 先行短路，不变 | 行为测试：最老失败不得回贴、generating 节点不被对账写回、dismissed 不复活 |
| D4 B2 排序守卫 | reaper B2 扫描、全部生成介质终态 | bound 记录缺失/解析失败 ⇒ 保守放行（维持现行为，不引入新的静默丢写） | `sessions-canvas-node-status.service.test.ts` + `generation-reaper.service.test.ts`：bound newer → skip；bound older/无绑定 → apply |
| 全局 | 移动端/PC 状态机同源、无 UI 结构改动 | 无视觉回归面 | 既有静态契约测试（gesture/mobileEntry 等）照跑 |

**验证纪律**（仓库完成定义）：`pnpm -r build`；web 定向 vitest（勿跑全量，4 核纪律）；
server 定向 vitest；每条新断言做变异自检；`git status` 干净后按 `gh api` 权威树推 PR；
合并-部署-生产取证-复测单独授权。

## 7. 生产复测判据（合并部署后）

1. 同一失败节点点重试：节点进入 generating 且诊断抽屉显示**新** record id；
2. 旧失败记录不再在 2s 内把节点打回失败（前端日志无 stale-poll 写回）；
3. 连续两次点击只产生一条记录、一次扣费（busy 守卫恢复效力）；
4. agnes 队列满时，节点角标/抽屉可见"第 N 次重提"；
5. 服务端日志无 B2 用旧记录覆盖 generating 节点的 `applied` 写点。
