# 门禁能力/可见性解耦（L1）实施计划

> 规格：`docs/superpowers/specs/2026-12-13-gate-before-tool-only-design.md`
> 分支：`fix/gate-toolset-schema-retention`（worktree `.worktrees/l1-gate-schema-retention`，基线 `916a6f59`）

## 阶段 0 · 前置（已完成）

- [x] **勘察**：确认 `before_tool` 门禁**已存在**且 fail-closed（`plan-gate-wiring.ts:8` 注释自述
      「声明集收缩是优化不是正确性（fail-open）」）⇒ L1 = 删除优化路径，门禁升级为唯一防线。
- [x] **上游等价物检索**（规格 §4.1，E1–E11）：
      - 上游 `ToolExposure` 五态 + "active tool set = declared to the model"（E1/E2）
      - 上游 `before_tool` hook 原生支持 `block`（E3）⇒ 不新建机制
      - 上游 tool_search 只认 `codemode`/`deferred`（E4）⇒ 常驻工具摘了就真没了
      - 上游 plan-mode = **模式切换**语义（E5）⇒ 前提在本仓不成立（规格 §4.1.1）
      - Codex 双正交开关（E6）/ Claude Code reason code 纪律（E7）
- [x] **token 代价实测**（规格 §4.3）：gated 27 工具 / 25898 字符 / 占 57.7% / ~7399 token·请求。
- [x] **L6 预算澄清**：`STATIC_BUDGET_CHARS=3200` 是 **prompt-registry 规则文案**预算，与工具 schema 无关。
- [x] **影响面排查**：`isPlanPending` 下游仅 3 处（披露 / gateHint / before_tool），无其它依赖。
- [x] **开分支 + worktree + 依赖借用**（基线 `916a6f59`）。

## 阶段 1 · RED（先写失败测试）

新建 `services/pi-runtime/src/gate/gate-before-tool-only.test.ts`，逐条覆盖 §4.4 判据：

| 判据 | 用例要点 | 目标失败原因 |
|---|---|---|
| L1-1 | pending 态 gated 工具**仍在**声明集，且 `setActiveTools` **零调用** | 现实现会摘除 |
| L1-2 | pending 态调 gated 工具 ⇒ `before_tool` block，reason 含恢复路径 | 现 reason 措辞不含 |
| L1-3 | execute 后调 gated 工具 ⇒ **不 block** | 现实现会 block（pending 未清） |
| L1-4 | 豁免工具（`todo_write`/`spawn_subagent`）pending 态不 block | 现实现已通过（回归护栏） |
| L1-5 | 盘上窄化集 ⇒ resume 后收敛到 `base ∪ activated` | 现实现已通过（回归护栏） |
| L1-6 | 披露含「仍在列表/被阻断」且不含「移除」；`pending=false` ⇒ undefined | 现条件 `pending && narrowed` ⇒ 不产出 |
| L1-7 | gateHint 不含「临时隐藏/搜不到」 | 现文案含 |
| L1-8 | 窄化开关 `=true` ⇒ 恢复旧窄化行为 | 现无开关 |
| L1-9 | 窄化开关缺省 ⇒ 全程零 `setActiveTools` | 现会调用 |
| L1-10 | **多轮序列** `keep→execute→keep→execute→timeout→execute` ⇒ 零写盘 | 现会写 |
| L1-11 | execute 后注入「门禁已解除」披露（接线层，走**生产派生函数**） | 现无解除信号 |

**纪律**：
- 判据必须打在 `before_tool` / `after_tool` / resume 生产形态上（**不得**打在有短路的路径）。
- 复用既有测试桩（`plan-gate-wiring.test.ts` 的 stub harness + lane 计数器）。
- **RED 文件不 import 任何本单新增符号**（新增符号尚不存在 ⇒ import 会让整个文件加载失败 ⇒ 看不到逐条红）。
- ⭐ **状态派生下沉**：`derivePlanDisclosureState` 放在接线层，**index.ts 与单测共用**——
  否则单测只能复制一份实现（替身）⇒ 替身漂移时判据仍绿 ⇒ **假绿**（L0 单 M4 教训）。

**实测 RED**：12 项 / 5 pass / 7 fail，失败原因逐条符合预期。

### 1.1 实施期自审抓到的两处「判据自身的缺陷」

1. **L1-6c 假绿**：正则 `/恢复到你的可用工具列表/` 匹配不到实际文案（中间夹 markdown `**`）⇒
   判据**根本没咬住**。修正后又撞上第二个坑：宽匹配 `/恢复/` 会撞上 marker「【方案已恢复】」
   （说的是**方案**恢复，语义正确且须保留）⇒ 假红。
   ⇒ 最终断言「工具列表恢复」这一**具体**错误措辞。
2. **既有判据被 L1 显式推翻**：`plan-disclosure.test.ts` 的「pending=true 但未收缩 ⇒ 零注入」
   与 L1 直接冲突（L1 要求 pending 就注入，否则模型收不到「为何被拒」）。
   ⇒ 改写为新判据 + 在文件头注明推翻理由（**不静默删判据**）。

## 阶段 2 · GREEN（按文件）

### 2.1 `gate/plan-gate.ts`
- 新增 `planGateBlockReason(toolName: string): string`——reason code 纪律：
  说清「为何被拒（门禁在，工具在列表里）」「如何恢复（等用户确认 / 重新 propose_plan）」
  「恢复后会告知你」。**禁造数**：不得出现编造计数。
- 记账 API 注释标注「仅窄化回滚态使用」。

### 2.2 `gate/plan-gate-wiring.ts`
- `before_tool`：改用 `planGateBlockReason`。
- `after_tool`：**删除** `applyToolsetOverlay` 调用，只保留 B-2 任务账本写入。
- 删除 `before_run` 收敛钩子（窄化下线 ⇒ 无收敛目标）。
- 删除 `applyToolsetOverlay` 函数（窄化开关关闭时完全不可达）。
- **保留** `healToolsetOnResume`（存量迁移）。
- 窄化开关分支：`planToolsetNarrowEnabled()` 为 true 时走旧窄化路径（复用既有实现，标注为回滚态）。

### 2.3 `gate/plan-disclosure.ts` + `plan-disclosure-wiring.ts`
- `buildPlanDisclosure`：条件 `pending && narrowed` → `pending`；措辞按 `narrowed` 分支：
  - `narrowed=true`（回滚态）⇒ 旧措辞「已被临时移除」
  - `narrowed=false`（L1 常态）⇒ 新措辞「工具仍在列表、被门禁阻断」
- `buildRestoreDisclosure`：措辞改为「门禁已解除，现在可以直接调用」。
- 接线层：`stateOf` 适配（`narrowed` 语义变化 ⇒ 解锁态披露的触发条件也要适配）。

### 2.4 `tools/tiering.ts`
- gateHint miss 文案改写：阻断语义（不再说「临时隐藏」「搜不到」）。

### 2.5 `runtime-config.ts`
- 新增 `planToolsetNarrowEnabled(env)`：`PI_RUNTIME_PLAN_TOOLSET_NARROW`，默认 **false**。

### 2.6 `index.ts`
- 披露 `stateOf` 适配 + 窄化开关接线。

### 2.7 `metrics.ts`
- 窄化指标注释更新：窄化默认下线 ⇒ 指标恒 0 是**正常态**；`plan_gate_blocked` 为主力门禁指标。

## 阶段 3 · 验证

- [x] L1 判据单测全绿：**15 项**（新增文件 `gate/gate-before-tool-only.test.ts` 15 项 + tiering 净 +1）
- [x] `services/pi-runtime` 全量 `node --test` 绿：**2327 pass / 0 fail**（基线 2312 ⇒ +15）
      ⚠️ 全量**一次性跑**会把本机沙箱 broker 打到耗尽（`operation not permitted: /dev/null`），
      产生「568 tests / 164 fail」的**假回归**（大量文件根本没被执行）⇒ **必须分批跑**
      （本次分 5 批：gate+tools / 顶层 / eval+evals / connectors+graph+scripts+skills / graph/layout）。
- [x] `tsc --noEmit` 绿（0 错误）
- [x] `pnpm verify-spec-figures` **0 错误**（494 篇在范围内）
- [x] **变异自检 8/8 按预期转红**（脚本 `~/.workbuddy/probes/l1_mutation_check.py`）
      | # | 变异 | 期望转红 |
      |---|---|---|
      | M1 | 窄化门控移除（窄化总是发生） | L1-10 |
      | M2 | 披露条件退回 `pending && narrowed` | L1-12 |
      | M3 | L1 常态披露文案回退「移除」措辞 | L1-6 |
      | M4 | gateHint 去掉 `narrowed` 分支 | L1-7 |
      | M5 | 撤销 `healToolsetOnResume` 保留 | L1-5 |
      | M6 | 窄化开关默认值反转（默认 on） | L1-10 |
      | M7 | block reason 退化 | L1-2 |
      | M8 | 门禁解除信号不置位 | L1-11 |
- [x] **静态审计**：`setActiveTools` 在非测试代码的调用点 = `plan-gate-wiring.ts` 三处
      （窄化 199 / 还原 227：**窄化回滚态，默认不可达**；heal 390：**存量迁移治愈，L1 保留**）
      + `session-manager.ts` 一处（子代理工具白名单，与门禁无关）⇒
      **门禁的动态声明集写点在 L1 常态下为 0**。
- [x] 提交 + push + 开 PR + 盯 CI 全绿
- [ ] **合并/部署/生产取证需用户单独授权**

### 3.1 变异自检抓到的判据缺陷（第二次自审）

**M2 首轮未转红 ⇒ L1-6 是假绿**：L1-6 打在**纯函数层**（`buildPlanDisclosure`），
而「是否注入」的条件判断在**接线层**（`plan-disclosure-wiring`）⇒ 只测纯函数时，
接线层退化成 `pending && narrowed` 也**测不到**。
⇒ 补 **L1-12 接线层断言**（走 `transform_context` + 生产派生函数）⇒ M2 转红。
（呼应「跨阶段须写**接线断言**」：测被测单元的行为 ≠ 测跨阶段接线。）

## 阶段 4 · 生产取证（需授权）

1. 合并（squash）⇒ 取合并后 sha。
2. `runtime-deploy.yml`（`workflow_dispatch`，tag = 合并后 sha）⇒ 本单只改 `services/pi-runtime/**`
   ⇒ **不命中 `deploy.yml` paths** ⇒ api 镜像不重建。
3. 生产复测「pending → execute → 写画布」：
   - 判据 A：`pi.lane.config` **零新写入**（声明集恒定）
   - 判据 B：pending 态调用写工具被 block（reason 含恢复路径）
   - 判据 C：execute 后调用写工具**成功**
   - 判据 D：`pi_runtime_toolset_gate_narrow_total` 增量 = 0；`pi_runtime_plan_gate_blocked_total` 递增
4. 存量窄化态迁移验证：resume 一个旧窄化会话 ⇒ 声明集收敛到 `base ∪ activated`。

## 回滚

| 场景 | 动作 |
|---|---|
| L1 行为不合预期 | `PI_RUNTIME_PLAN_TOOLSET_NARROW=true` ⇒ 回到旧窄化行为（L0 已修对，无事故面） |
| 整个门禁需停 | `PI_RUNTIME_PLAN_GATE=off` ⇒ 三钩子不注册（逐字节旧行为） |
| 披露造成噪音 | `PI_RUNTIME_PLAN_STATE_DISCLOSURE=off` ⇒ 零注入 |
| 代码级回滚 | revert 合并 commit ⇒ 无状态迁移（仅 env 开关，无数据面变更） |
