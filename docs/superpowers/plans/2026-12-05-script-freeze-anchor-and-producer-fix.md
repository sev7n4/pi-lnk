# 剧本冻结终审修订（正文锚 `data.content` + drama skill producer）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把终审拦下的两处契约缺口在同一刀补齐：冻结指纹锚从 `text-1.data.prompt` 改为 `text-1.data.content`，并给 `drama-script-writing` skill 补上唯一的冻结 producer（QA PASS 后带 `intent:'script_freeze'` 征确认，execute 无 note 才落正文）。

**Architecture:** 三个改动面同刀提交——规格 §3.1/§3.3/§4/§5/§6/§8 改稿（docs-only 先行）；服务端投影服务把正文读取字段从 `prompt` 改 `content` 并补反例；drama skill 加「剧本冻结征确认」步骤（含 note 重提议语义与 `set_node_text(node_id:'text-1', content:...)` 落笔），最后回填状态与索引。runtime 的 `propose_plan(intent)`、门穿透、事务内投影接线均沿用前版已提交代码（`946c277` / `ca60443` / `d0fed06`），本计划不重做。

**Tech Stack:** TypeScript / Node 24 / vitest（server）/ NestJS DI / Prisma `$transaction` / Markdown skill 文案 / GitHub REST Git Data API（推 PR）

**Spec:** `docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md`

## Global Constraints

- 零 schema 变更：`git diff` 不得含 `prisma/schema.prisma` 或任何 migration。
- `intent` 闭集仍只含 `"script_freeze"`；runtime参数与 question 构造（`services/pi-runtime/src/tools/propose-plan.ts`）本刀不动。
- 门查询仍为「该会话最近一条 answered 门」：`where { threadId: sessionId, status:'answered' }`，`orderBy createdAt desc`；fork 线程严格等值不冻结。
- 正文锚：`id === 'text-1' && type === 'text'`，正文只取 `node.data.content`（`CanvasNodeText.vue:149` 是唯一渲染字段）；`data.prompt` 仅标题/旧字段，**不得参与指纹**，只有 prompt 没有 content 时 fail-closed。
- 正文指纹：`sha256(content.trim())` 前 12 位 hex；禁采信模型自报。
- 幂等：`Story.lockedVersion` 已有值即跳过，不覆盖、不递增。
- 意见≠授权：`answerJson.__note` 存在即不冻结；带 note 的 execute 必须重提议。
- producer 唯一性：`skills/drama-script-writing/SKILL.md` 是本契约唯一 producer；runtime 有参数但 skill 不调用 = 契约未完成。
- 测试命令固定：server `./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism`；Node 24（`~/.nvm/versions/node/v24.13.0/bin`）；文档门禁 `node --import tsx scripts/verify-claims.ts --quiet` + `node --import tsx scripts/verify-links.ts`。
- 注释禁出现受看守 token 字面量（CI 棘轮按裸计数含注释）。
- 合并/部署/生产取证不在本计划内，须另行授权。

## Review Focus

1. 用户带 `note` 回复 `execute`（"把结局改掉"）→ 不得冻结：Task 2 保留 Task 2 既有纯函数反例（前版已覆盖，本刀不得弱化）。
2. 种子节点只有 `data.prompt`（新建剧的默认形状）→ 不得冻结；只有 `data.content` 才能落指纹：Task 2 新反例 `只有 prompt 无 content 不冻结`。
3. drama skill QA 通过后不调 `propose_plan(intent:'script_freeze')`，或调了但不写 `text-1.content` → 契约无写者：Task 3 的 SKILL.md 显式两步 + Task 3 Step 4 的 grep 断言。
4. 冻结后再次改 `text-1.content` → 不自动重锁、`lockedVersion` 不递增：Task 2 保留 `已有 lockedVersion 不覆盖` 用例。
5. 非 `text-1`（含 drama skill 产出的 EP01 新 text 节点）→ 不冻结：Task 2 保留 `非 text-1 节点 / 空白正文不冻结` 用例。

---

### Task 1: 规格改稿（终审修订契约固化）

**Files:**
- Modify: `docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md`

**Interfaces:**
- Consumes: 终审取证结论（前版无 producer、正文锚字段错配）。
- Produces: 修订后的唯一权威规格；Task 2/3/4 均以此为准。

- [ ] **Step 1: 核对规格改稿（已在计划审阅前完成 docs-only 提交）**

当前分支 `feat/series-git-workflow-spec`（worktree `.worktrees/series-git-workflow`）已含以下七处改动并在审阅前与本计划一起 docs-only 提交（`docs(script-freeze): 修订正文锚为 content 并补 skill producer 契约`）；执行者先逐条核对，缺哪条补哪条后再继续 Task 2：

1. 顶部状态行改为 `🟢 living（终审修订待实施：正文锚 data.content + drama skill producer；前版 data.prompt 实施结果保留在 §8，不得当作最终交付）`。
2. §3.1 在「Skill 引导」处改为 **producer 契约**：`drama-script-writing` 为唯一 producer，QA 全 PASS 后才调用 `propose_plan(intent:"script_freeze")`，execute 且无 note 才落 `text-1.data.content`；并追加「只加 runtime 参数、不改 skill = 无写者」一句。
3. §3.3 正文锚 `data.prompt` → `data.content`，补 `CanvasNodeText.vue:149` / `stories.service.ts:28` 的行内取证，并写明门取「最近一条 answered 门」。
4. §4 失败模式表把「写点不是 text-1」一行扩成两行（EP01 新节点 / 只有 prompt 没有 content）。
5. §5 诚实边界把冻结内容锚改为 `text-1.data.content`，追加「客户端直改 content 不触发」和「skill 无 intent 或不写 content = 违约」两条。
6. §6 正例改 `text-1.data.content`、反例数改八种、追加第 7 条「producer 存在性」验收。
7. §8 开头追加终审修订说明（前版数字不作最终证据），把「已知边界」段改写为「前版已知缺口（契约未完成）」。

核对命令：

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow && git log -1 --format='%h %s' -- docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md && git grep -n 'data.content\|producer 契约\|终审修订' -- docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md | head -20
```

Expected: 提交标题为 `docs(script-freeze): 修订正文锚为 content 并补 skill producer 契约`，grep 同时命中锚、producer 与终审修订字样；若有缺项，按本节列出的原文补上。

---

### Task 2: server — 冻结指纹锚改 `data.content`（TDD）

**Files:**
- Modify: `apps/server/src/agent/script-freeze-projection.service.ts:67-71`
- Test: `apps/server/src/agent/script-freeze-projection.service.test.ts`

**Interfaces:**
- Consumes: `isScriptFreezeApproved`（前版 `ca60443`，本刀不动）；`projectOnTextWrite(tx, sessionId, canvas): Promise<boolean>`（前版 `d0fed06` 接线，本刀只改正文读取字段）。
- Produces: 同一签名，正文从 `node.data.content` 读；只有 prompt 的节点返回 false。

- [ ] **Step 1: 写失败测试（把正例锚改 content + 新增 prompt-only 反例）**

在 `apps/server/src/agent/script-freeze-projection.service.test.ts` 做三处精确替换：

(a) `scriptCanvas` 改为：

```ts
const scriptCanvas = {
  nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '第一集剧本正文' } }],
  edges: [],
} as never
```

(b) 正例用例标题 `指纹=sha256(prompt) 前12位` 改为 `指纹=sha256(content) 前12位`（断言体保持 `createHash('sha256').update('第一集剧本正文', 'utf8')`，文本不变）。

(c) `it('非 text-1 节点 / 空白正文不冻结', ...)` 用例内追加以下四条（prompt-only 与空白 content 两条反例）：

```ts
    const promptOnly = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '梗概标题' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', promptOnly)).toBe(false)
    const blankContent = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '  ' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', blankContent)).toBe(false)
```

同时把该用例里 `other` 与 `blank` 的 `data` 从 `{ prompt: '正文' }` / `{ prompt: '  ' }` 改为 `{ content: '正文' }` / `{ content: '  ' }`，保证反例测的是 content 字段。

(d) 在 `describe('ScriptFreezeProjectionService.projectOnTextWrite', ...)` 内再新增一个用例，覆盖规格 §4「找不到 Story 不冻结」：

```ts
  it('找不到 Story 不冻结（sessionId 关联缺失）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, update })
    expect(await svc.projectOnTextWrite(tx, 's1', scriptCanvas)).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })
```

- [ ] **Step 2: 跑测试确认失败**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -20
```

Expected: FAIL（正例 `projectOnTextWrite` 返回 false，因为旧实现仍读 `data.prompt`；说明新断言真的咬住了字段迁移）。

- [ ] **Step 3: 最小实现（只读 content，绝不 fallback prompt）**

`apps/server/src/agent/script-freeze-projection.service.ts` 把：

```ts
      const prompt = typeof node?.data?.prompt === 'string' ? node.data.prompt.trim() : ''
      if (!prompt) return false

      const hash = createHash('sha256').update(prompt, 'utf8').digest('hex').slice(0, 12)
```

替换为：

```ts
      const content = typeof node?.data?.content === 'string' ? node.data.content.trim() : ''
      if (!content) return false

      const hash = createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
```

- [ ] **Step 4: 跑测试确认通过 + 画布回归**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -12
```

Expected: PASS（纯函数 5 例 + 投影 5 例，共 10/10）。已有用例 4 条，本任务新增 1 条（`找不到 Story 不冻结`）；prompt-only 与空白 content 作为既有 `非 text-1 节点 / 空白正文不冻结` 用例内的额外断言，不单列 it。

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/agent-canvas-tools.set-node-content.test.ts src/agent/agent-canvas-tools.service.test.ts 2>&1 | tail -12
```

Expected: PASS（前版 159/159 基线，投影可选注入未装配时行为不变）。

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && ./node_modules/typescript/bin/tsc --noEmit -p tsconfig.json 2>&1 | tail -5
```

Expected: exit 0，无输出。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/agent/script-freeze-projection.service.ts apps/server/src/agent/script-freeze-projection.service.test.ts && git commit -m "fix(script-freeze): 冻结指纹锚改用 text-1.data.content"
```

---

### Task 3: drama skill — 补唯一 producer（确认卡 + 冻结落笔）

**Files:**
- Modify: `skills/drama-script-writing/SKILL.md`

**Interfaces:**
- Consumes: `propose_plan` 的可选参数 `intent:"script_freeze"`（runtime `946c277` 已上线）；`set_node_text(node_id, content)`（既有画布工具）。
- Produces: skill 文案中显式两步 producer；版本号 `0.2.0`（流程性变更，按文件末尾版本号语义 MAJOR 位递增）。

- [ ] **Step 1: 写失败断言（先证明 producer 缺失）**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow && ! grep -q 'intent:"script_freeze"' skills/drama-script-writing/SKILL.md && ! grep -q 'set_node_text(node_id:"text-1", content:' skills/drama-script-writing/SKILL.md
```

Expected: exit 0（两条都尚不存在，证明缺口真实）。

- [ ] **Step 2: 修改 skill 文案**

(a) 顶部 frontmatter `version: "0.1.1"` → `version: "0.2.0"`。

(b) 「输出物分层（画布节点）」段首行下面追加一段：

```md
**冻结锚例外**：分集节点用于阅读与后续分镜，但「剧本冻结」只认种子 `text-1` 的 `data.content`（`prompt` 是标题、不入指纹）。定稿时须把定稿全文同步写入 `text-1.content`，否则确认卡走了也不会产生冻结事实。
```

(c) 「执行步骤」原步骤 7（登记 IP bible）之前插入新步骤 7，原 7 顺延为 8：

```md
7. **剧本冻结征确认（确认①，唯一的冻结 producer）**：QA 闸门全 PASS 后才可发起，**禁止提前或跳过**。用 `propose_plan` 提案，显式传 `intent:"script_freeze"`（其余 `propose_plan` 调用不传此参数）；确认卡会带「这是剧本冻结」标识。
   - 用户回复 `execute` 且**未附修改意见**，才用 `set_node_text(node_id:"text-1", content:<定稿全文>)` 把定稿正文写入种子节点；服务端在落盘同一事务写入 `Story.contentHash / lockedAt / lockedVersion`。
   - 用户回复带任何修改意见（前端以 `note` 透传）或选非 `execute`：**不得**写 `text-1.content`、**不得**声称已冻结；按意见修订后重新调用 `propose_plan(intent:"script_freeze")` 再征确认。
   - `prompt` 只作标题；只写 `prompt` 或只写新建的 EP01 节点都不会冻结。冻结后改稿要再次走本步骤，服务端不会自动重锁。
```

(d) 文件末尾「变更记录」最上方（版本号语义行之后）追加：

```md
- **0.2.0** (2026-12-05)：新增确认①剧本冻结 producer——QA 全 PASS 后 `propose_plan(intent:"script_freeze")` 征确认，execute 且无 note 才写 `text-1.content`；带 note 重提议。明确 `prompt` 是标题、`content` 才是冻结指纹锚。
```

- [ ] **Step 3: 跑断言确认通过 + 文档门禁**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow && grep -q 'intent:"script_freeze"' skills/drama-script-writing/SKILL.md && grep -q 'set_node_text(node_id:"text-1", content:' skills/drama-script-writing/SKILL.md && grep -q '^version: "0.2.0"$' skills/drama-script-writing/SKILL.md
```

Expected: exit 0（三条同时命中）。

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow && node --import tsx scripts/verify-claims.ts --quiet 2>&1 | tail -3 && node --import tsx scripts/verify-links.ts 2>&1 | tail -3
```

Expected: `verify-claims: 7/7`、`verify-links` exit 0。

- [ ] **Step 4: 提交**

```bash
git add skills/drama-script-writing/SKILL.md && git commit -m "feat(drama-script-writing): 补剧本冻结确认 producer"
```

---

### Task 4: 规格状态回填、索引同源与终审自证

**Files:**
- Modify: `docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md`（§8 追加修订实施结果）
- Modify: `docs/superpowers/INDEX.md`、`scripts/docs/index_data.json`（脚本同源重生成）

**Interfaces:**
- Consumes: Task 1–3 的提交哈希与实测数字。
- Produces: 可推 PR 的干净分支（无 WIP、索引一致、文档门禁绿、冷读终审可逐条对账）。

- [ ] **Step 1: 回填 §8 修订实施结果**

在 §8 末尾追加「终审修订实施结果」子段，逐条写实 Task 1–3 的提交短 SHA 与测试数字（Task 2 的 10/10、159/159、tsc exit 0；Task 3 的三条 grep 断言、verify-claims 7/7、verify-links exit 0），并把顶部状态行由「终审修订待实施」改为「🟢 living（已实施，待 PR / CI / 合并）」。禁止写未跑过的 CI / 生产数字。

- [ ] **Step 2: 脚本同源重生成索引**

```bash
WT=/Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow; cd "$WT" && python3 scripts/docs/gen_index.py > /tmp/freeze-fix-index.json && cp /tmp/freeze-fix-index.json scripts/docs/index_data.json && python3 scripts/docs/gen_index_md.py && python3 scripts/docs/gen_index.py | diff -q - scripts/docs/index_data.json
```

Expected: 输出 `已生成 ...`，diff 无输出。

- [ ] **Step 3: 文档门禁 + 全链差异自检**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow && node --import tsx scripts/verify-claims.ts --quiet 2>&1 | tail -3 && node --import tsx scripts/verify-links.ts 2>&1 | tail -3 && git diff --name-only 7804f660..HEAD | sort
```

Expected: `verify-claims: 7/7`、`verify-links` exit 0；文件清单含 runtime intent（前版）、投影服务、drama skill、规格与索引，**不含** `prisma/schema.prisma` 与任何 migration。

- [ ] **Step 4: 提交**

```bash
git add docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md docs/superpowers/INDEX.md scripts/docs/index_data.json && git commit -m "docs(script-freeze): 回填终审修订实施状态与索引"
```
