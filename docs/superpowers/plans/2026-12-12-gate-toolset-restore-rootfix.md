# 实施方案：门禁声明集还原根治（L0/L2/L3/L4）

- **规格**：`docs/superpowers/specs/2026-12-12-gate-toolset-restore-rootfix-design.md`
- **基线**：`origin/master` = `e4d2288d`；worktree `fix/gate-toolset-restore`
- **原则**：第一原则（吃满上游、接线优先于新建、禁造数）+ TDD + 单写者纪律 + fail-soft/fail-open
- **本单不做**：L1（门禁改 `before_tool` 阻断 + schema 保留）——单开一单

---

## 阶段 0 · 前置（已完成）

- [x] 生产取证：`pi.lane.config` 声明集变更全史（8 次写入逐次 diff），抓到 `seq=12520 identicalToPrev=true` 决定性物证
- [x] 精确竞态对齐：`seq 12518 decision=execute` → `12520 lane.config=27` → `12521 toolResult execute`
- [x] 上游/生态等价物检索：上游 plan-mode（快照替换 / 对称注入 / 过期过滤）、上游 tool-search（实时候选池）、Codex（双正交开关）、Claude Code（reason code 措辞）
- [x] 本仓等价物确认：`computeConverged` / `pickActivatedBySearch` / `healToolsetOnResume` **已存在**且生产验证（seq 11551 ⇒ 46 = base 44 + activated 2）
- [x] 开隔离 worktree `fix/gate-toolset-restore`（主仓有 A2-2 未提交改动，不污染）
- [x] 借依赖（`node_modules` 软链 + `.bin`），`src/gate/*.test.ts` 基线 **144 pass / 0 fail**
- [x] 排查远端 `fix/plan-gate-disclosure`(#1075 已合) / `fix/propose-gate-hardening`(#1050 已合) ⇒ 无重复劳动

## 阶段 1 · 失败测试先行（RED）

### 1.1 L0 窄化分支禁覆写名单（`gate/plan-gate-wiring.test.ts`）
- 测试 A：先让一次窄化摘掉 ≥1 个 gated 工具（记账 `removed=[x]`）；再触发第二次窄化且当前集已无 gated
  ⇒ 断言**记账名单仍含 `x`**（现状会转红：`setToolsetNarrow(key,true,[])` 覆写为空）。
- 测试 B：纯读会话（当前集本就无 gated）首次窄化 ⇒ 记账 `narrowed=true`、名单为空（防 before_run 每轮重试差分的既有语义**不变**）。
- 变异：把窄化分支改回 `setToolsetNarrow(key, true, [])` ⇒ A 转红。

### 1.2 L0 还原幂等投影（`gate/toolset-overlay.test.ts` + wiring）
- 测试 C：`computeRestored(base, activated)` ⇒ 等于 `base ∪ activated`（去重保序），且**与 `removed` 无关**。
- 测试 D：**记账被清空后仍能还原**——窄化 → 手工清空记账 → execute ⇒ 声明集恢复为 `base ∪ activated`（现状会转红：`computeRestore(current, [])` = current）。
- 测试 E：还原幂等——连续两次还原，目标集相同且第二次**不产生** `setActiveTools` 写入（零偏差不写盘）。
- 测试 F：`activated` 为空 ⇒ 还原集 = `base`（不引入模型自报、不造数）。
- 变异：把还原改回 `computeRestore(current, removed)` ⇒ D 转红。

### 1.3 L2 披露对称化与过期过滤（`gate/plan-disclosure.test.ts` + `plan-disclosure-wiring.test.ts`）
- 测试 G：pending+narrowed ⇒ 注入「临时不可用」串（既有行为不回归）。
- 测试 H：解锁态（`pending=false` 且**本会话曾窄化过**）⇒ 注入「已恢复」串且**含恢复的工具清单**（现状会转红：只产出 pending 串）。
- 测试 I：**非**解锁态（从未窄化的普通会话）⇒ 零注入（不制造噪音）。
- 测试 J：过期披露过滤——上下文里存在旧的 `【方案确认态】` 消息且当前非 pending ⇒ 该消息被**滤掉**。
- 测试 K：文案纪律——注入串**不含**任何硬编码搜索次数（断言不含「18 次」；现状会转红）。
- 变异：把解锁态构造函数的 pending 判断写反 ⇒ H 转红。

### 1.4 L3 指标去假绿（`metrics.test.ts`）
- 测试 L：还原时 `restoredCount === 0` ⇒ 计 `restore/noop` 而**非** `restore/applied`（现状会转红：`observeToolsetGateNarrow("restore")` 无条件计成功）。
- 测试 M：异常态探测——`narrowed !== pending` ⇒ 异常计数 +1（现状无此指标，转红）。
- 测试 N：既有 `kind` 标签保留（Prometheus 契约不破）。

### 1.5 L4 压缩摘要纪律（`compaction-summary.test.ts`）
- 测试 O：`COMPACTION_RETENTION_INSTRUCTIONS` 含「工具可用性」纪律句，且**长度仍 ≤ 800 字符**。
- 测试 P：纪律句明确「不得升格为已确认事实」。

## 阶段 2 · 实现（GREEN）

### 2.1 `gate/toolset-overlay.ts`（L0 纯函数）
- 新增 `computeRestored(base, activated)`：语义 = `base ∪ activated`（去重保序）。
  实现上**直接复用**既有 `computeConverged`（零新算法），仅补语义注释与 `base`/`activated` 的口径说明。
- 保留 `computeNarrow` / `computeRestore`（旧路径与既有测试仍需要；`computeRestore` 不再被还原路径调用）。

### 2.2 `gate/plan-gate.ts`（L0 记账语义）
- `setToolsetNarrow(key, narrowed, removed?)`：`removed` 省略 ⇒ **保留原名单**（既有语义已是如此，本单在注释中显式化）。
- 新增**显式** API `markToolsetNarrowed(key)`（只翻 `toolsetNarrowed` 状态位、**不动** `narrowedRemoved`）——
  窄化分支专用，避免调用方误传空数组把有效名单抹掉（即生产 seq=11732 的动作）。
- 新增 L2 用的一次性恢复信号：`markToolsetRestored(key, tools)` / `consumeRestoreSignal(key)`（消费即清）。
- 新增 `consumeEverNarrowed(key)`（读即清）：区分「门禁摘过工具后的恢复」与「纯读会话本来就无 gated 工具」——
  只有前者播报恢复事件（避免噪音）。`setToolsetNarrow(narrowed=true)` 自动置该位。

### 2.3 `gate/plan-gate-wiring.ts`（L0 核心）
- 窄化分支：
  ```ts
  const removed = computeNarrow(current, tiers);
  if (removed.length === 0) {
    // 已窄化过（gated 已摘）vs 纯读会话——两者都**不得**覆写已有摘除名单。
    markToolsetNarrowed(planKey);   // 只翻状态位，保留原名单
    metrics.observeToolsetGateNarrow?.("narrow", 0);   // 零差异 ⇒ noop
    return;
  }
  ```
- 还原分支（**合并加回**，非纯替换——保住 D4 语义）：
  ```ts
  const desired = computeRestore(current, computeRestored(baseNames, activatedNames));
  const added = desired.filter((n) => !current.includes(n));
  if (added.length === 0) {
    // 零偏差 ⇒ 不写盘（cache 零扰动）
    if (baseNames.filter((n) => PLAN_GATED_TIERS.has(tiers.get(n) ?? "")).length > 0) {
      metrics.observeToolsetGateAnomaly?.("state_mismatch");   // 解锁后写工具仍不在声明集
    }
    metrics.observeToolsetGateNarrow?.("restore", 0);            // noop，消掉假绿
    return;
  }
  await lane.setActiveTools(desired, context);
  metrics.observeToolsetGateNarrow?.("restore", added.length);   // applied
  ```
- `base`（**必填**，TS 强制）/ `activated`（可选，缺省由本模块从 lane 的 transcript 现算）由 `opts` 注入。
- 单写者纪律不变：本文件仍是 declared set 的**唯一**写点。

### 2.4 `index.ts` + `session-manager.ts`（L0 接线）
- `session-manager.ts` 新增 **public 只读** `getBaseToolNames()`（= `getToolEnsemble().activeToolNames`）——
  与 #914 `healToolsetOnResume` 的 base 参数**同源**（口径不一致会导致声明集在两条路径间漂移）。
- `index.ts` 注入 `base: () => manager.getBaseToolNames()`（惰性、现算）。
- `activated` **不注入**：缺省由 wiring 从 `lane.findEntries` + `pickActivatedBySearch` 现算（与 heal 同源）。

### 2.5 `gate/plan-disclosure.ts` + `plan-disclosure-wiring.ts`（L2）
- 新增解锁态披露构造（纯函数）：输入 `{ restoredTools?: readonly string[] }` ⇒ `buildRestoreDisclosure`。
- 删除 `plan-disclosure.ts:58` 硬编码「本轮已发生过 18 次无效搜索」⇒ 改为定性表述（禁造数）。
- 接线层：pending ⇒ 注入「临时不可用 + 恢复路径」；解锁态 ⇒ 注入「已恢复 + 工具清单」（互斥成对）；
  非 pending ⇒ **过滤**上下文里仍含 `【方案确认态】` 的旧披露（防御式：本仓注入的 user 消息实测未持久化）。
- `stateOf` 扩展 `restored`/`restoredTools`（消费一次性恢复信号 ⇒ 每轮不重复注入）。

### 2.6 `metrics.ts`（L3）
- `observeToolsetGateNarrow(kind, restoredCount?)`：`restoredCount === 0` ⇒ 计 `noop`，否则 `applied`；
  第二参省略 ⇒ 按 `applied` 计（**向后兼容**既有调用）。Prometheus 行：`{kind="…",outcome="…"}`（`kind` 标签保留，契约不破）。
- 新增异常态计数：`observeToolsetGateAnomaly(kind)`，kind ∈ `state_mismatch`
  （判据 = **写盘之后**重读 lane，`base ∩ gated` 仍有工具不在声明集 ⇒ 打点）。
  ⚠️ 初版判据写成「零差异 + base∩gated≠∅」**方向反了**（零差异 ⇒ 声明集反而是完整的 ⇒ 误报），
  真正的异常形态打不出来 ⇒ 已改为「写盘后仍缺」，并加判据 `L0-5`（vendor 裁剪写工具 ⇒ 必须打点）
  与 `L0-5 b`（正常还原 ⇒ 零告警）。
- Prometheus 行沿用既有 `Map` + 有限 key 范式（**不引入高基数标签**）。

### 2.7 `compaction-summary.ts`（L4）
- `COMPACTION_RETENTION_INSTRUCTIONS` 追加第 5 类保留项「工具可用性事实」+ 纪律句
  （模型自报的会话约束**不得**升格为 confirmed 事实；工具可用性以门禁状态为准）。
- 追加后总长仍 ≤ 800 字符（既有约束）。

## 阶段 3 · 验证（已执行）

- [x] `services/pi-runtime` 全量 `node --test` 绿：**2312 pass / 0 fail**（含新增 29 项；`# cancelled 0` / `# skipped 0` ⇒ 无用例被取消掩盖）
- [x] `services/pi-runtime` typecheck 绿（`tsc --noEmit` exit 0）
- [x] `pnpm verify-spec-figures` 绿（本规格 2 张 Mermaid 图已登记图号与图注 ⇒ **0 错误**）
- [x] 变更自审：declared set 写点仍唯一
      （`grep -rn setActiveTools services/pi-runtime/src --include="*.ts" | grep -v test`
      ⇒ `plan-gate-wiring.ts` 3 处 + `session-manager.ts:3554`（子代理白名单收敛，**既有**、不同上下文）；新增的 `getBaseToolNames()` 是**只读**访问器）
- [x] 变异自检 **9/9 按预期转红**（脚本 `~/.workbuddy/probes/l0_l2_l3_l4_mutation_check.py`）
- [x] 提交 + push + 开 PR + 盯 CI 全绿
- [ ] **合并/部署/生产取证需用户单独授权**

### 3.1 判据自身缺陷的修订（实施期自审 —— 与代码缺陷同等重要）

> **原 L0-1/L0-2/L0-3 判据打在 `before_run` 路径上 ⇒ 假绿，已改打 `after_tool`。**
> 原因：`before_run` 有 `pending === narrowed` 短路 ⇒ 二次 `before_run` **根本不会进窄化分支**
> ⇒ 「二次窄化覆写记账」这条生产缺陷**从未被触发**；「还原幂等」亦因 `if (!narrowed) return` 短路
> 而**因错误原因通过**。生产覆写发生在 **after_tool**（`propose_plan` 终态触发，无短路）。
> ⇒ 三条判据全部改打 after_tool 路径，并在测试头部写明该理由（防后人再踩）。

### 3.2 变异自检明细（每条只改一个变量 ⇒ 目标判据必须转红）

| # | 变异 | 期望转红 |
|---|---|---|
| M1 | 窄化分支改回 `setToolsetNarrow(key,true,[])`（生产 seq=11732 形态） | L0-1 |
| M2 | 还原改回 `computeRestore(current, 记账.removed)`（还原绑回进程内存态） | L0-2 / L0-2b / L0-2c |
| M3 | `outcome` 恒 `applied`（空转也计成功＝生产假绿） | L3-1 |
| M4 | `observeToolsetGateAnomaly` 不计数 | L3-2 |
| M4b | 去掉写盘后校验（真异常形态打不出来＝死指标） | L0-5 |
| M5 | 删压缩纪律句 | L4-1 |
| M6 | 解锁态不注入「已恢复」（披露不对称） | L2-a c |
| M7 | 去掉过期披露过滤 | L2-b |
| M8 | 恢复编造计数「18 次」 | L2-c |

### 3.3 实施期第二处「判据自身缺陷」（方向反了 ⇒ 会误报 + 打不出真异常）

初版 `state_mismatch` 判据 = 「还原**零差异** 且 `base ∩ gated ≠ ∅`」。
推演发现**方向反了**：零差异 ⇒ `current == desired` ⇒ `desired ⊇ base` ⇒ `current` 已含全部 gated 工具
⇒ **声明集是完整的** ⇒ 该条件命中时恰恰是**没有事故** ⇒ ① 会在声明集完整时误报（指标变噪音）
② 真正的异常形态（「写盘成功但写工具仍不可见」）**打不出来**。
⇒ 改为「**写盘之后**重读 lane，仍缺 `base ∩ gated` ⇒ 打点」，并补两条判据：
`L0-5`（vendor 裁剪写工具 ⇒ 必须打点）与 `L0-5 b`（正常还原 ⇒ 零告警，防假绿变假红）。

### 3.3 既有测试的适配（`base` 必填 ⇒ 15 处调用点补权威面）

`plan-gate-wiring.test.ts` 8 处 / `session-manager.plan-gate.test.ts` 4 处 /
`session-manager.toolset-heal.test.ts` 1 处 / `session-manager.turn-budget.integration.test.ts` 1 处 /
`index.ts` 1 处（生产接线）。**必填是刻意的**：漏注入 ⇒ 静默退回缺陷路径 ⇒ 编译期即红。

## 阶段 4 · 生产取证（授权后）

- [ ] 本单改 `services/pi-runtime/**` ⇒ **不命中** `deploy.yml` paths ⇒ api 镜像**不重建**（正确行为）；
      runtime 须走 `runtime-deploy.yml`（`workflow_dispatch`，tag = 合并后 sha）
- [ ] 生产造「确认方案 → 写工具仍不可见」场景复测：确认后声明集应恢复 `base ∪ activated`（生产基线 46）
- [ ] 核对 `pi.lane.config` 写入：**还原写入值 ≠ 窄化态值**（`identicalToPrev=false`）
