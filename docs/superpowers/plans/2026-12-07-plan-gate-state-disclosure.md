# 实施方案：方案确认门状态披露与工具搜索诚实性（P0+P1）

- **规格**：`docs/superpowers/specs/2026-12-07-plan-gate-state-disclosure-design.md`
- **基线**：权威 HEAD `d104775c`；worktree `fix/plan-gate-disclosure`（基于本地 `4b552f20`，6 个核心文件 sha 已与权威树逐字节核对一致）
- **原则**：第一原则（吃满上游、接线优先于新建、禁造数）+ TDD + 单写者纪律 + fail-soft/fail-open

---

## 阶段 0 · 前置（已完成）
- [x] 生产事件流取证，确认模型「工具不可用」是事实陈述而非幻觉
- [x] 上游 plan-mode / tool-search 等价物检索，确认照搬模式而非造轮子
- [x] 开隔离 worktree，核对 6 个核心文件 sha 与权威树一致
- [x] 排查 `fix/propose-gate-hardening` 等既有分支，无重复劳动

## 阶段 1 · 失败测试先行（RED）

### 1.1 P0-1 状态披露纯函数（新文件 `gate/plan-disclosure.ts`）
新增纯函数 `buildPlanDisclosure(opts)`：输入 `{ pending: boolean; narrowed: boolean; removed?: readonly string[] }`，输出 `string | undefined`。
- 测试 A：`{pending:true, narrowed:true}` ⇒ 返回串含「方案待确认」「临时不可用」「重新 propose_plan」「不要反复搜索」。
- 测试 B：`{pending:false}` ⇒ `undefined`（零注入）。
- 测试 C：`{pending:true, narrowed:false}` ⇒ `undefined`（未收缩不注入）。
- 变异：把 B 的 `pending` 判断去掉 ⇒ A/B 断言应转红。

### 1.2 P0-1 接线（`index.ts` 的 `transform_context`）
- 测试 D：pending 会话，`transform_context` 返回的 messages 末条含状态串；非 pending 会话 messages 逐字节不变。
- 测试 E：与既有 sanitizer + trust boundary 链式共存——先注册两个既有 handler，再注册注入 handler，断言三者 patch 都在（不被吞）。
- 变异：把注入 handler 返回值丢掉 ⇒ D 转红。

### 1.3 P1-1 tool_search 诚实文案（`tools/tiering.ts`）
- 测试 F：pending miss ⇒ 文案含「常驻工具」「被临时从工具列表移除」「tool_search 无法找回」。
- 测试 G：非 pending miss ⇒ 文案**不含**「完整目录」+「直接调用会报 unavailable」的误导组合，改含「不含常驻工具」。
- 测试 H：hit / empty 分支文案逐字节不变（回归保护）。
- 变异：把 pending 分支文案复制成非 pending ⇒ F 转红。

### 1.4 P1-2 观测（`metrics.ts`）
- 测试 I：pending miss 一次 ⇒ 对应 counter +1；非 pending miss ⇒ 另一维度 +1；render 输出含新指标行。
- 变异：把计数维度写反 ⇒ I 转红。

## 阶段 2 · 实现（GREEN）

### 2.1 `gate/plan-disclosure.ts`（P0-1 纯函数，零新数据字段）
- 内容锚定：文案由调用方从 `isPlanPending` / `getToolsetNarrow` 派生后传入，**模块本身不 import store、不读 DB、不碰模型自报**。
- kill switch：`planStateDisclosureEnabled()`（复用 `runtime-config.ts` 形态，env 一行关），off ⇒ 返回 `undefined`。
- fail-soft：纯函数无副作用，不 throw。

### 2.2 `index.ts` 接线（P0-1）
- 在 `transform_context` 两个既有 handler（sanitizer / trust boundary）**之后**注册第三个：
  ```
  const key = manager.getCanvasSessionId(sessionId) ?? sessionId;   // 与 planKey 同一个现算公式
  const msg = buildPlanDisclosure({ pending: isPlanPending(key), narrowed: getToolsetNarrow(key).narrowed });
  if (!msg) return undefined;
  return { messages: [...event.messages, { role: "user", content: msg, timestamp: Date.now() }] };
  ```
- 幂等：`buildPlanDisclosure` 检查末条消息已有 marker ⇒ 返回 undefined（防长上下文重复注入）。
- 注册位置：`if (!isSubagentSessionKey(sessionId))` 内、与 `registerPlanGateHooks` 同域（子会话跳过）。
- fail-soft：`try/catch` 包住，异常原样放行。

### 2.3 `tools/tiering.ts`（P1-1）
- 给 `ToolVisibility` 增一个可选钩子 `getGateState?: (sessionId) => { pending: boolean }`（默认值缺失 ⇒ 老行为逐字节不变）。
- `createLoadToolsTool.execute` 的 miss 分支读 `visibility.getGateState?.(sessionId)`：
  - pending=true ⇒ 追加「被门禁临时隐藏的常驻工具」说明（点名 `upsert_media_node`/`set_node_text` 作示例）；
  - pending=false ⇒ 去掉「完整目录 + 未激活」误导组合，改「延迟工具目录（不含常驻工具）」。
- `onSearch?.("miss", ...)` 增加维度参数或新增 `observeToolSearchGateMiss`，由 metrics 承接（见 2.4）。
- 打分 / 阈值 / catalog 构造 / 激活语义**零改动**。

### 2.4 `index.ts` 的 `setToolVisibility` 装配（P1-1 接线）
- 在既有 `setToolVisibility({isToolVisible, onBeforeSearch})` 里补 `getGateState: (sessionId) => ({ pending: isPlanPending(sessionId) })`。
- 键域：`getGateState` 收到的 sessionId 是 toolContext.sessionId = `canvasSessionId ?? pi 键`，与 plan-gate 键域**同公式**（types.ts:56 印证），直接可用。
- 若 connector bootstrap 失败未走到 setToolVisibility，确保默认 visibility 仍含 getGateState（钩子在 `buildTools` 之外独立注册，避免条件覆盖）。

### 2.5 `metrics.ts`（P1-2）
- 新增 `pi_runtime_tool_search_gate_miss_total`（counter，label 可选 `reason=plan_pending`），复用 Map/counter 形态。
- `observeToolSearchGateMiss()` 方法；render 输出加 `# HELP`/`# TYPE` 两行 + 数据行（Map 空时不渲染数据行，与既有 counter 一致）。

## 阶段 3 · 验证
- [ ] pi-runtime 定向测试：`node --import tsx --test src/gate/plan-disclosure.test.ts src/gate/plan-gate-wiring.test.ts src/tools/tiering.test.ts src/metrics.test.ts`（4 核限制，顺序跑）
- [ ] 变异自检：阶段 1 每个变异点确认测试转红、exit≠0
- [ ] `tsc --noEmit`（pi-runtime tsconfig）或仓库既定 build 命令
- [ ] `git status --short` 在 worktree 内确认仅本次改动文件

## 阶段 4 · 提交与 PR（本轮做到此为止）
- [ ] worktree 内 `git add` + `git commit`（message: `fix(runtime): 方案确认门状态披露 + tool_search 诚实性（P0+P1）`）
- [ ] 按 `delivery.md` 的 `gh api` 权威树流程构建 PR（**禁止本地磁盘文件直接入 PR**）：6 个核心文件本地 sha 已与权威一致 ⇒ 取权威 blob 叠加改动 → blob → tree(base_tree=权威 HEAD 只列改动路径) → commit(parent=权威 HEAD) → ref → PR
- [ ] `gh pr checks` 盯到三个 required check 全绿；下钻 Build monorepo 的测试 step 确认 `Exit status 0`
- [ ] 读 `mergeStateStatus` 确认非 DIRTY/CONFLICTING

## 阶段 5 · 不在本轮授权范围（等用户单独批准）
- 合并 PR
- 手工发 `runtime-deploy.yml`（pi-runtime 改动必须手工发，tag=master commit 短 SHA）
- 生产取证（healthz version + 容器内 dist 断言新文案/新指标）
- 用户会话复测（构造 plan pending + tool_search miss 场景，确认模型不再输出「工具不可用」）

---

## 风险与回滚
- **多 handler 吞 patch**：transform_context 链式 replace——新 handler 注册在最后，返回基于 `event.messages`（已含前序 patch），不会吞；测试 E 钉死。
- **键域漂移**：`getCanvasSessionId(sessionId) ?? sessionId` 必须与 plan-gate 同步现算（终审 Important #2 教训）——测试 D 用真实 manager stub 验证。
- **上下文膨胀**：状态消息仅 pending 期注入一次（marker 幂等），<300 字。
- **回滚**：`PI_RUNTIME_PLAN_STATE_DISCLOSURE=off` 一行关 P0；P1 文案/观测为纯增强，revert 单文件即可逐字节恢复。
