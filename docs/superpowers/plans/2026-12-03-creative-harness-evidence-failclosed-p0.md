# 创作域 Harness 证据 fail-closed · P0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native, this plan is small and tightly coupled). Steps use checkbox (`- [ ]`) syntax.

**Goal:** 让三个资产契约 judge 在「证据为空」时从 `pass` 改为 `reject`（fail-closed），消除 vacuous pass 根因；正例不回退。

**Architecture:** 纯函数改造，只动 `services/pi-runtime/src/tools/asset-oracle.ts` 三个 judge 的空输入分支；不改 verdict 枚举、不新增字段、不新增事件类型、不碰 todo/after_tool 装配层（那些在 P1/P2）。空证据 reason 用闭集字面量，evidence 带计数，供回执与指标消费。

**Tech Stack:** Node 24.13.0 + `node --import tsx --test`（pi-runtime 用 node:test，**不是 vitest**）；TypeScript 5.6。

**Spec:** `docs/superpowers/specs/2026-12-03-creative-harness-evidence-failclosed-design.md` §5.1 / §7.1 / §7.2，基准 master `ba4787b0`。

## Global Constraints（逐字来自 spec）

- **零新增**：不新增 Prisma model / migration / 工具 / 事件类型 / 门引擎 / verdict 枚举 / OracleVerdict 字段（spec §5.1、§6）。
- **禁造数/禁自报**：evidence 只放「证据条数」这类可数事实，不放模型自报数字（AGENTS.md 第一原则判据 3；#815 教训）。
- **正例不回退**：有登记且无孤儿、有已验收钉版权威、有完整时长与台词行仍 `pass`（spec §5.1 约束③、§7.1）。
- **只改判据入口**：不改 `todo.ts` 的 `rejectionResult()` / `after_tool` 零副作用路径（spec §5.1 约束②）；不改 `declared`/`kind` 计数时点（那是 P2）。
- **反 fake-0**：判「空」的断言必须负例先行、变异自检来自完整 stdout 的 `AssertionError` / `failing tests`，不得 `| tail` 吞退出码（spec §7.5、AGENTS.md）。
- **分支纪律**：worktree `feat/harness-evidence-failclosed`（HEAD `ba4787b0`），主工作树 dirty 不触碰。

## 等价物检索结论表（AGENTS.md:83–86 强制）

| 候选命题 | 等价物（本仓 master `ba4787b0`） | 结论 | 依据 |
|---|---|---|---|
| 新建「空证据拒绝」判定引擎 | 三个纯函数 `asset-oracle.ts:9/23/40` 已存在，且是 golden-cases 与 todo.execute 的单一真相源 | **驳回新建**，只改空输入分支 | `git grep -E 'judgeIdClosure\|judgeAuthorityRef\|judgeDurationBudget' ba4787b0 -- services/pi-runtime/src` |
| 新增 verdict 变体（如 `unavailable`） | `OracleVerdict = { verdict:"pass"\|"reject"; reason?; evidence? }`（`:5`）已闭合；pi evals 用 `blocked` 语义但本项目 verdict 只需二值 | **零新增枚举**，用 `reject` + reason 闭集 | `asset-oracle.ts:5`；§12 pi evals |
| 在 after_tool / before_tool 加空证据拦截 hook | 三 judge 是纯函数、已被 `todo.ts:275/282/285` 在验收声明时调用；hook 层无 assets 输入 | **不动 hook**，改判据入口即可覆盖所有调用方 | `todo.ts:24,275-285` |
| 给 reason 加指标计数 | `pi_runtime_acceptance_total{outcome}` / `acceptance_kind_total` 已注册 | **本刀不加指标**，reason 先落 verdict.reason（P2 再决定是否计数） | `metrics.ts`；spec §5.1 |

## Review Focus（spec 隐含、任务测试覆盖的重点输入）

1. **两侧集合皆空**（`registeredIds:[] && referencedIds:[]`）：合理人期待 reject 而非「最强通过信号」——Task 1 负例钉住。
2. **空 authorities / 空 rows**：声明了权威/时长谓词却零证据，应 reject——Task 1 负例钉住。
3. **只有一侧空**（`registeredIds:["x"], referencedIds:[]`）：不是「零证据」，应保持 pass（不扩大改造面）——Task 2 正例钉住。
4. **畸形/超长证据形态**：任意空数组变体不得漏出 pass——Task 2 属性/表格测试钉住。
5. **正例回退**：既有 7 条正例（含恰好等于上限、合法唯一权威）不得变红——Task 2 全量回归钉住。

---

### Task 1: 三个 judge 空证据 fail-closed（先红后绿）

**Files:**
- Modify: `services/pi-runtime/src/tools/asset-oracle.ts:9-21,23-38,40-56`
- Test: `services/pi-runtime/src/tools/asset-oracle.test.ts:16-19`（替换空 pass 断言，新增 3 负例）

**Interfaces:**
- Consumes: `OracleVerdict`（`:5`），`judgeIdClosure/judgeAuthorityRef/judgeDurationBudget` 现有签名（`:9/23/40`）——签名不变。
- Produces: 同三函数，仅空输入分支返回 `{ verdict:"reject", reason:"insufficient_registry"|"insufficient_authority"|"insufficient_rows", evidence:{...} }`；`todo.ts:275/282/285` 与 golden-cases 无需改动即可消费。

- [ ] **Step 1: 改测试——把「空引用 pass」替换为 3 条负例（先写期望行为）**

将 `asset-oracle.test.ts` 第 16–19 行的整个 `test("idClosure: 全部引用已登记 ⇒ pass；空引用 ⇒ pass（非故障）", ...)` **替换**为下列 4 条 test（保留原正例断言，翻转空断言，新增 2 条）：

```ts
test("idClosure: 全部引用已登记 ⇒ pass；只有一侧空不是零证据 ⇒ pass（不扩大改造面）", () => {
  assert.equal(judgeIdClosure({ registeredIds: ["hero"], referencedIds: ["hero"] }).verdict, "pass");
  assert.equal(judgeIdClosure({ registeredIds: ["hero"], referencedIds: [] }).verdict, "pass");
});
test("idClosure: 两侧皆空 ⇒ reject insufficient_registry（禁 vacuous pass）", () => {
  const v = judgeIdClosure({ registeredIds: [], referencedIds: [] });
  assert.equal(v.verdict, "reject");
  assert.equal(v.reason, "insufficient_registry");
  assert.deepEqual(v.evidence, { registered: 0, referenced: 0 });
});
test("authorityRef: 零权威 ⇒ reject insufficient_authority（禁 vacuous pass）", () => {
  const v = judgeAuthorityRef({ authorities: [] });
  assert.equal(v.verdict, "reject");
  assert.equal(v.reason, "insufficient_authority");
  assert.deepEqual(v.evidence, { authorities: 0 });
});
test("durationBudget: 零时长行 ⇒ reject insufficient_rows（禁 vacuous pass）", () => {
  const v = judgeDurationBudget({ rows: [] });
  assert.equal(v.verdict, "reject");
  assert.equal(v.reason, "insufficient_rows");
  assert.deepEqual(v.evidence, { rows: 0 });
});
```

- [ ] **Step 2: 跑测试确认 RED（3 条新负例失败，正例仍绿）**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/harness-evidence-failclosed/services/pi-runtime && \
  env -u NODE_OPTIONS "$HOME/.nvm/versions/node/v24.13.0/bin/node" --import tsx --test src/tools/asset-oracle.test.ts
```

Expected: `fail 3`（insufficient_registry / insufficient_authority / insufficient_rows 各一条），`pass ≥ 4`；退出码非 0。**不要 `| tail` 吞退出码。**

- [ ] **Step 3: 实现最小改动——三个 judge 空输入分支**

`asset-oracle.ts`：

`judgeIdClosure` 在 `const registered = input.registeredIds;` 之后插入（`:10` 之后）：

```ts
  if (registered.length === 0 && input.referencedIds.length === 0) {
    return { verdict: "reject", reason: "insufficient_registry", evidence: { registered: 0, referenced: 0 } };
  }
```

`judgeAuthorityRef` 在 `const byDim = new Map<string, number>();` 之前（`:26` 之前）插入：

```ts
  if (input.authorities.length === 0) {
    return { verdict: "reject", reason: "insufficient_authority", evidence: { authorities: 0 } };
  }
```

`judgeDurationBudget` 在 `const overshoot...` 之前（`:43` 之前）插入：

```ts
  if (input.rows.length === 0) {
    return { verdict: "reject", reason: "insufficient_rows", evidence: { rows: 0 } };
  }
```

- [ ] **Step 4: 跑测试确认 GREEN（含全部原正例）**

同 Step 2 命令。Expected: `tests 10 / pass 10 / fail 0`，退出码 0。

- [ ] **Step 5: typecheck**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/harness-evidence-failclosed/services/pi-runtime && \
  env -u NODE_OPTIONS "$HOME/.nvm/versions/node/v24.13.0/bin/node" \
  /Users/4seven/workspace/pi-lnk/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
```
（tsc 从主仓借用的 node_modules；若路径解析失败则用 `node_modules/.bin/tsc --noEmit`，以 pi-runtime 的 `typecheck` script 为准。）

Expected: 0 errors。

- [ ] **Step 6: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/harness-evidence-failclosed && \
  git add services/pi-runtime/src/tools/asset-oracle.ts services/pi-runtime/src/tools/asset-oracle.test.ts && \
  git commit -m "fix(runtime): 三资产 judge 空证据 fail-closed（禁 vacuous pass）"
```

---

### Task 2: 属性/边界回归 + 变异自检（钉住不回退）

**Files:**
- Test: `services/pi-runtime/src/tools/asset-oracle.test.ts`（追加表格驱动边界测试）

**Interfaces:**
- Consumes: Task 1 的三函数新契约（reason 闭集 + evidence 计数）。
- Produces: 无（纯测试，钉住 Task 1 行为）。

- [ ] **Step 1: 追加表格驱动的空/边界负例**

在 `asset-oracle.test.ts` 末尾追加：

```ts
test("空证据闭集：任意空/缺失证据形态，三 judge 永不返回 pass（对齐 pi evals blocked 语义）", () => {
  // 每个用例 = [描述, 实际 verdict]；空证据形态的全部变体必须 reject
  const cases: Array<[string, "pass" | "reject"]> = [
    ["idClosure 双空", judgeIdClosure({ registeredIds: [], referencedIds: [] }).verdict],
    ["authorityRef 空", judgeAuthorityRef({ authorities: [] }).verdict],
    ["durationBudget 空", judgeDurationBudget({ rows: [] }).verdict],
    ["idClosure 空登记+孤儿", judgeIdClosure({ registeredIds: [], referencedIds: ["ghost"] }).verdict],
    ["durationBudget 仅缺字段行", judgeDurationBudget({ rows: [{ shotId: "s1", dialogueChars: 5 }] }).verdict],
  ];
  for (const [label, verdict] of cases) {
    assert.notEqual(verdict, "pass", `${label} 不得 vacuous pass`);
  }
});
```

- [ ] **Step 2: 跑测试确认 GREEN**

同 Task 1 Step 2 命令。Expected: `tests 11 / pass 11 / fail 0`，退出码 0。

- [ ] **Step 3: 变异自检（证明新增断言可证伪）**

临时把 `asset-oracle.ts` 的 `judgeAuthorityRef` 空判断条件改为恒 falsy：

```ts
  if (input.authorities.length === 0 && false) { // MUTANT
```

跑同 Step 2 命令（**完整 stdout，不管道吞码**）。Expected: 至少 `insufficient_authority` 与属性测试两条 RED，出现 `AssertionError` / `failing tests`，退出码非 0。随后把该行改回原样，重跑确认 GREEN。

- [ ] **Step 4: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/harness-evidence-failclosed && \
  git add services/pi-runtime/src/tools/asset-oracle.test.ts && \
  git commit -m "test(runtime): 空证据闭集属性测试 + 变异自检锚点"
```

---

## 全量回归（Task 2 之后，单次串行）

pi-runtime 全套 `node --import tsx --test "src/**/*.test.ts"`（约 1–3 分钟，本机 4 核串行）：

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/harness-evidence-failclosed/services/pi-runtime && \
  env -u NODE_OPTIONS "$HOME/.nvm/versions/node/v24.13.0/bin/node" --import tsx --test "src/**/*.test.ts" > /tmp/p0-full.log 2>&1; \
  echo "EXIT=$?"; grep -E '^ℹ (tests|pass|fail|cancelled)' /tmp/p0-full.log | tail -5
```

Expected: `fail 0`（若有用例因「空证据 pass」旧假设变红，逐条核对是否为合法语义变更，不得直接改断言掩盖）。

## 完成定义（DoD）

- [ ] Task 1/2 各 commit 落地，`git log --oneline origin/master..HEAD` 仅含本刀提交。
- [ ] 单文件测试 11/11、全量回归 fail 0、typecheck 0 errors。
- [ ] 变异自检 RED 来自完整 stdout，非伪造。
- [ ] **未推 PR / 未合并 / 未部署 / 未做生产复测**——这些需单独授权（spec §9 执行纪律）。
- [ ] 旧规格正文与附录 A–F 未改；新 spec 状态回填留到 P1–P3 完成后统一处理。
