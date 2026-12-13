# G-5 交付失败步状态诚实化 —— 实施计划

> 规格：`docs/superpowers/specs/2026-12-13-delivery-honest-retry-status-design.md`
> 分支：`fix/delivery-honest-retry-status`（worktree `.worktrees/g5-honest-retry-status`）
> 基线：`origin/master` = `1f070b49`
> 状态：阶段 0 已完成 · 阶段 1 进行中

## 阶段 0 · 前置核实（已完成）

- [x] **缺陷真实路径核实**：`deliveryExecutionTaskStatus`（`pi-events.ts:696`）对 `needs_repair` 一律投 `retrying`
- [x] **假信号证实**：`resubmit_generate` 的 `autoEligible = false` ⇒ generate 步在 `needs_repair` 态系统零动作
      （服务端口径唯一处：`delivery-runner.service.ts:418`）
- [x] **既有回归锁核实**：`pi-events.delivery-execution.test.ts:58`「`needs_repair` 不得映射 `needs_user`」⇒
      保留不动（`needs_user` 是**终态**：`TERMINAL_STATUSES`）
- [x] **方案否决记录**：`pending` 会触发「正在生成」假信号（E-6）；`needs_user` 是终态（E-7）⇒ 只剩新增值
- [x] **等价物检索 E-1…E-9**（上游零命中；本仓唯一口径 E-4 可复用）
- [x] **命名避坑**：`awaiting_user` 已是事务态名 ⇒ 前端状态值用 `awaiting_action`
- [x] **冲突面核对**：#1133/#1134/#1135 均不碰 `pi-events.ts` 与 `apps/web/src/components/agent/` ⇒ 零文件重叠

## 阶段 1 · RED（判据先行，必须在缺陷形态下转红）✅ 已完成

> 实测：服务端 RED 18 tests / 2 failed（D-1 接线层 + D-1b 纯函数层）；前端 RED 40 tests / 3 failed（D-6a / D-7 / D-8）+ D-10 红。
> D-2 / D-3 / D-3b / D-6b / D-9 保持绿 = **既有行为不回归**。

### 1.1 服务端判据（`apps/server/src/agent/pi-runtime/pi-events.delivery-execution.test.ts`）

**只新增、不改既有 3 条用例**（既有回归锁保持原样）。

| 判据 | 用例 | 打点 |
|---|---|---|
| D-1 | `needs_repair` + `generate` ⇒ `awaiting_action` | **接线层** `deliveryExecutionTaskEvents` 产出的帧 |
| D-2 | `needs_repair` + `render` ⇒ `retrying` | 同上 |
| D-3 | `needs_repair` + `timeline` / `trim` ⇒ `retrying` | 同上 |
| D-4 | 既有：`needs_repair` ⇒ ≠ `needs_user` | **不改** |
| D-5 | 既有：`awaiting_user` ⇒ `needs_user` | **不改** |

⚠️ **接线层优先**：D-1…D-3 必须走 `deliveryExecutionTaskEvents`（真实帧产出路径），
纯函数层另加一条直接断言（双通道互证，防「只测替身」）。

### 1.2 前端判据

| 判据 | 文件 | 断言 |
|---|---|---|
| D-6 | `apps/web/src/components/agent/agentTaskProgress.test.ts` | `awaiting_action` ∈ `KNOWN_ITEM_STATUSES` ∧ ∉ `TERMINAL_STATUSES` |
| D-7 | 同上 | `formatTaskProgressLine` 对含 `awaiting_action` 项的 items ⇒ 行文本**不含**「正在生成」 |
| D-8 | `agentCanvasOutputs` 测试 | `mapTaskStatus('awaiting_action')` ⇒ `'failed'` |
| D-9 | `agentTaskProgress` 测试 | `applyRunInterrupted` **不得**把 `awaiting_action` 收敛成终态（failed/skipped） |
| D-10 | `turnChecklistView` 测试 | `STATUS_LABEL.awaiting_action` = 「等你处理」（**不得**回退成原样状态串） |

> ⚠️ **实施期修订（已执行）**：原 D-9 落在 `shouldFinishTaskCard` ⇒ 变异 M-5（删 `continue`）**不转红**
> ⇒ 追因发现 `continue` 与「不写」行为等价 ⇒ 原 F-7 是**虚假安全感**（且遮蔽真防线）
> ⇒ 已**移除 F-7 代码**（该文件零行为改动，只留注释）+ D-9 改写到 `applyRunInterrupted`
> （真实行为分支）⇒ M-5 改为「并入 running/retrying 分支」⇒ 转红 ✔。详见规格 §4.5。

### 1.3 实施期自审点（判据自身缺陷预防）

- [ ] **A. 判据 D-1 是否在缺陷形态下真红**（不是被短路绕过）
- [ ] **B. `KNOWN_ITEM_STATUSES` 是 `ReadonlySet` 非导出** ⇒ 判据不得直接 import 内部常量
      ⇒ 改为**行为断言**（投喂未知值 vs `awaiting_action` ⇒ 渲染结果不同）
- [ ] **C. `TERMINAL_STATUSES` 未导出** ⇒ 同上，用行为断言（终态判定差异）
- [ ] **D. D-7 的断言串**：`formatTaskProgressLine` 产出「已完成 x/y · 正在生成：…」⇒ 断言**不含**「正在生成」
- [ ] **E. D-8/D-9 的导出面**：`mapTaskStatus` / `shouldFinishTaskCard` 是否导出？未导出则改测公开入口

## 阶段 2 · GREEN（逐文件）✅ 已完成

> 实测：服务端 GREEN 18/18、前端 GREEN 40/40 全绿。

| # | 文件 | 改动 |
|---|---|---|
| 1 | `apps/server/src/agent/pi-runtime/pi-events.ts` | `deliveryExecutionTaskStatus` 加第三参 `stepKey?`；`needs_repair` 分支条件化；`deliveryExecutionTaskEvents` 传 `s.key`；导入 `repairActionsForStep` |
| 2 | `apps/web/src/components/agent/agentTaskProgress.ts` | F-1（类型）+ F-2（`KNOWN_ITEM_STATUSES`） |
| 3 | `apps/web/src/components/agent/turnChecklistView.ts` | F-3（`STATUS_LABEL`）+ F-4（`STATUS_RANK`） |
| 4 | `apps/web/src/components/agent/AgentTaskProgressCard.vue` | F-5（`statusLabel`） |
| 5 | `apps/web/src/components/agent/agentCanvasOutputs.ts` | F-6（`mapTaskStatus` ⇒ `'failed'`） |
| 6 | `apps/web/src/components/agent/taskProgressReconcile.ts` | ⛔ **零行为改动**（仅注释：H-6 语义 + 警告不得把 `awaiting_action` 加进阻挡集） |

⚠️ **禁止改动**：`packages/shared/src/deliveryRepair.ts`、`apps/server/src/agent/delivery-runner.service.ts`（并行 PR 冲突面）。

## 阶段 3 · 验证

- [x] 服务端 vitest（`apps/server`）全绿：**3487 tests / 3448 passed / 0 failed / 39 skipped**（skipped 全在 sqlite integration 等环境性文件，**与本单无关**）
- [x] 前端 vitest（`apps/web`）：**基线对照 = 非回归**
  - 基线（origin/master，独立 worktree）：**638 suites / 148 断言 passed / 0 failed**
  - 改动后：**640 suites / 153 断言 passed / 0 failed** ⇒ 增量恰为本单新增的 5 条判据 + 1 个 describe 块
  - ⚠️ **169 个文件加载失败（`ERR_REQUIRE_ESM`）是既有环境问题**（jsdom 依赖链：
    `html-encoding-sniffer`(CJS) require ESM-only 的 `@exodus/bytes`）⇒
    **主仓基线跑同一文件同样报错**、基线与改动后**数量完全一致** ⇒ 与本单无关；
    本单涉及的 6 个前端文件均带 `@vitest-environment node`（不加载 jsdom）⇒ **全部可跑且全绿**
- [x] `packages/shared` 全绿：**1060 / 1060**（本单未改 shared）
- [x] `tsc --noEmit` ×3（shared / server / web）⇒ **全部 exit=0**（vitest 只转译不类型检查，PR #1134 实证）
  ⚠️ 首次跑出大量 `Cannot find module '@lnkpi/shared'` ⇒ **环境性**（worktree 缺 `@lnkpi/*` 软链 + `packages/shared` 未 build）⇒ 补软链后全绿
- [x] `pnpm verify-spec-figures`（规格配图校验）⇒ **0 错误**（首跑 2 错误：①图 2 实绘 18 节点超限且正文有「实绘 11 节点」的不实陈述 ⇒ 拆成图 2/图 3；②**校验器优先认领「mermaid 后第一个非空行」** ⇒ 图 2 抢走图 3 的图注 ⇒ 两图间插正文隔开）
- [ ] `pnpm design-token` 相关守卫（`design-token.test.ts`，本单不改样式 ⇒ 仅回归保险）
- [x] **变异自检 8/8**（M-1…M-8，见规格 §10.2）⇒ **全部按预期转红**
  ⚠️ 首跑 5/6 ⇒ M-5 未转红暴露「原 F-7 是**无效改动**」（`continue` 与「不写」在循环里等价）⇒ 移除 F-7 + D-9 改写到 `applyRunInterrupted` ⇒ 6/6
  ⚠️ 实施期消费面审计追加 D-12/D-13（§4.6）⇒ 补 M-7/M-8 ⇒ **8/8**（RED 阶段 4 条判据全拿到 `'done'`，坐实假完成）
- [ ] 工作区干净、无 `.mutbak` 残留

**实施期追加（§4.6 消费面审计——两处假「完成」归位）**：
- [x] **RED**：`turnTimeline.test.ts` + `executionTraceReducer.test.ts` 新增 4 条判据 ⇒ **4/4 失败**（全部拿到 `'done'`）
- [x] **GREEN**：`turnTimeline.ts`（`awaiting_action` 并入 `needs_user` 同类 ⇒ `'failed'`）+ `executionTraceReducer.ts`（并入 ⇒ `'waiting_user'`）⇒ **130/130 全绿**
- [x] F-8 刻意**不改** `errorText`（`upsertArtifact` 在 `failed` 时兜底文案 ⇒ 等价噪音，§4.5 教训）
- [x] 可达性取证：delivery `task_list` 无 `gSeq`（不落库）、无 `nodeId`（不进产物分支）、只 `task_update` 调 `trackTaskUpdate` ⇒ **两处当前不可达**，零回归；但映射真错（RED 4/4 证明）⇒ 同单归位

### 变异自检表

| # | 变异 | 预期转红 |
|---|---|---|
| M-1 | 去掉条件化（回到一律 `retrying`） | D-1 |
| M-2 | `awaiting_action` 加进 `TERMINAL_STATUSES` | D-6 |
| M-3 | 从 `KNOWN_ITEM_STATUSES` 删掉 `awaiting_action` | D-6 |
| M-4 | `mapTaskStatus` 把 `awaiting_action` 映射成 `'running'` | D-8 |
| M-5 | 回合中断把 `awaiting_action` 并入 running/retrying 分支 | D-9 |
| M-6 | `formatTaskProgressLine` 的 `current` 选取集加入 `awaiting_action` | D-7 |
| M-7 | `turnTimeline` 归位回滚（落 else ⇒ `'done'`） | D-12 |
| M-8 | `executionTrace` 归位回滚（留 running ⇒ finalize 翻 `'done'`） | D-13 |

⚠️ 变异脚本纪律：挂 SIGTERM/SIGINT 处理器；改完**回读验证**落盘；用 JSON reporter 精确取失败用例名；
**直接执行** `./node_modules/.bin/vitest`（`["node", …]` 包装器零测试执行 ⇒ 误判）。

## 阶段 4 · 合并 / 部署 / 生产取证（**需用户单独授权**）

- [ ] 合并 PR #1XXX（squash）
- [ ] 部署：⚠️ 本单改 `apps/server/**` + `apps/web/**` ⇒ **命中 `deploy.yml` paths** ⇒ api 镜像**需重建**（冷构建 20–25min）
- [ ] 生产取证判据：
  1. `/api/agent/runtime-health` = ok；api 镜像 sha = 合并后 sha
  2. 真实会话走 generate 失败 ⇒ 清单显示「**等你处理**」而非「重试中」
  3. 事务仍在 `needs_repair` ⇒ A1 复活路径未受影响（用户手动重试 clip 后事务复活）
  4. `task_list` 帧的 `items[].status` 出现 `awaiting_action` ⇒ 前端**不得**降级成 `pending`

## 回滚表

| 面 | 回滚方式 | 代价 |
|---|---|---|
| 服务端 | 删第三参与条件化 ⇒ 回到一律 `retrying` | 恢复「假重试中」（缺陷回归，但不破坏既有行为） |
| 前端 | 从 6 处登记面移除 `awaiting_action` | 回到旧词表；⚠️ **必须与服务端同批回滚**，否则服务端投新值 ⇒ 前端按 `pending` 降级（R-3） |
| 整体 | `git revert` squash commit | 一键；前后端原子 | 
