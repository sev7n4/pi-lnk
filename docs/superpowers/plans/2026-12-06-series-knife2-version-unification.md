# 实施计划 · 刀2 版本统一与引用钉版写者

- **规格**：`docs/superpowers/specs/2026-12-06-series-knife2-version-unification-design.md`（已拍板：候选 A + 字符串 versionId；复测疑点另开小刀）
- **基线**：master `176373554aafebf4c579f87970d6d1d39b381850`；隔离 worktree `.worktrees/series-knife2-version`，分支 `feat/series-knife2-version`
- **执行方式**：Subagent 驱动（implementer + fresh reviewer 逐 task）；TDD 红→绿
- **验证环境**：`env -u NODE_OPTIONS`；vitest 用 nvm node24 + `--maxWorkers=1 --no-file-parallelism`；`vue-tsc -b`（勿加 `--noEmit`）
- **注意**：注释禁出现受看守 token 字面量（CI 棘轮按裸计数含注释）

---

## T0 — 写者落点取证（docs-only，先于一切代码）

**目标**：锁定规格 §3.2 的落点 (a)/(b)，把"钉版事实来自用户确认"落成可执行位置。

**取证命令**（已在 spec 基线跑过，实施时复核）：
```bash
# 1. 确认结算点能拿到什么
grep -n "answerPiPending\|settleGate" apps/server/src/agent/agent.service.ts
#    事实：settle 只有 sessionKey/callId/answers，无 canvas、无 material 关联 ⇒ 落点 (a) 需额外读 DB
# 2. material 与 session/node 关联
grep -n "model Material\|model Shot\|pinnedAssetId\|sessionId" apps/server/prisma/schema.prisma
#    事实：Material.sessionId 有、Shot.pinnedAssetId 列在但零写点
# 3. 版本链服务端消费
grep -rn "imageVersions\|currentVersionId" apps/server/src --include="*.ts" | grep -v test
#    事实：零命中 ⇒ 服务端目前不读版本链
```

**交付结论**（T0 取证裁定，2026-12-06；不是新拍板，规格 §3.2 已授权二选一）：**选 (a) —— 写画布事务内投影**，理由与可查证口径如下。

**证据（绑定 master 17637355，反向对照已核）**：
1. 确认结算点 `agent.service.ts#answerPiPending`（:2334）的 settle（`settleGate`）只拿 `sessionKey/callId/answers`，**无 canvas、无 material 关联** ⇒ 不能直接在 answer 结算回调里投影。
2. 但刀1 `ScriptFreezeProjectionService.projectOnTextWrite(tx, sessionId, canvas, changedNodeIds)`（`script-freeze-projection.service.ts:52`）已在**写画布事务内**同时握有 answered gate（`tx.pendingInterruption.findFirst({threadId:sessionId,status:'answered'})`）+ 完整 canvas + changedNodeIds，并在生产跑通（#1067/#1068）。钉版与之完全同型。
3. `Material` 表有 `sessionId` 列（`schema.prisma:399`）⇒ 从 sessionId 可反查目标 material（material.service.ts 既有 `material.findFirst({where:{sessionId}})` 用法，:635/842/901/938）。
4. `authority` 存储形态 = `Material.metadata` JSON 内的 `Record<dim,{level,pinnedVersion?}>`（`assetContract.ts:41-49`）；`Shot.pinnedAssetId` 列在（:377）但服务端零写点（仅只读消费于 `agent-canvas-tools.service.ts:3794/3855`）。
5. server 对 `imageVersions/currentVersionId` 零消费 ⇒ 版本链真值只在前端节点 data，服务端必须**读取并查证**、不得改写。

**裁定**：新建 `PinVersionProjectionService.projectOnAccepted(tx, sessionId, canvas, changedNodeIds)`，挂在写画布事务内（与刀1 同一接线点），不新建端点/状态。逻辑：
- gate：`tx.pendingInterruption.findFirst({threadId:sessionId,status:'answered'})` + `plan_confirm=['execute']`（复用刀1 answered gate）；
- 节点界定（最小必要）：**只取 `changedNodeIds` 中 type=image/含 imageVersions 的节点**，取 `data.currentVersionId`；查证 `∈ data.imageVersions[].id`，不在域内 fail-closed 不写；
- 落列：按 sessionId 反查 material，投影到 `metadata.authority[dim].pinnedVersionId`（dim 锚该 image 节点的既有 authority 维度，无既有维度则不造维度）；int `pinnedVersion` 不动。

**为何不选 (b)**：生成组装处补投影会让 pinned「晚一拍生效」——验收通过那一刻 authority 仍无钉版事实，门④ 可能误判；且要改 `material.service.ts` 生成 completed 写点（生成流程自写钉版有「自报」嫌疑，违反"钉版事实必须来自用户确认"纪律）。(a) 把钉版与生成 completed 彻底解耦，符合规格 §3.2 核心约束。

---

## T1 — 契约字段 + zod 单测（红→绿）

**改**：`packages/shared/src/canvas/assetContract.ts`
- `AuthorityEntrySchema` 增 `pinnedVersionId: z.string().min(1).optional()`。
- `pinnedVersion(int)` 保留，加 `deprecated` 注释（不动历史 spec 文本）。
- 不碰 `AssetNodeDataSchema`（那是节点 content hash 字段，非 authority 维度）。

**测试**（`assetContract.test.ts`，先红后绿）：
- 合法：`{level:'primary', pinnedVersionId:'ver-uuid'}` 解析通过；
- 拒绝：`pinnedVersionId:''`（空串）、`pinnedVersionId:123`（非字符串）；
- 兼容：旧 `{level:'primary', pinnedVersion:2}` 仍解析通过（deprecated 不删）。

**门禁**：`pnpm vitest run packages/shared/src/canvas/assetContract.test.ts`（nvm node24, maxWorkers=1）。

---

## T2 — 钉版投影写者（T0 落点定后实施）

**改**（按 T0 裁定择一）：
- 新建 `apps/server/src/agent/pin-version-projection.service.ts`，参照 `script-freeze-projection.service.ts` 的同型事务投影模式：
  - 读 answered gate（复用 `isScriptFreezeApproved` 同型的 gate 判定，但识别的是「资产验收」确认——按 T0 定义的 intent / plan 语义锚）；
  - 从 `canvas.nodes` 找权威节点，取 `data.currentVersionId`；
  - **查证 `currentVersionId ∈ data.imageVersions[].id`**，不在域内则 fail-closed 不写；
  - 投影到目标 material 的 `metadata.authority[dim].pinnedVersionId`（dim 按 T0 界定，默认锚该确认涉及的 image 节点维度）。
- 在选定写点接线（确认结算后 或 生成组装处）。

**测试**（新 test，红→绿）：
- gate 未 answered ⇒ 不写；
- versionId 不在链内 ⇒ 不写（禁造数核心断言）；
- 合法 ⇒ 写入 pinnedVersionId 且 int 字段不动；
- 幂等：重复调用不产生重复写 / 不覆盖已钉值。

**门禁**：对应单测全绿。

---

## T3 — authority 组装方传 pinned 布尔 + oracle 注释

**改**：
- `apps/server/src/agent/agent-canvas-tools.service.ts` 的 authority 组装处（用标题/函数定位，不用行号）：`pinned` 由 `entry.pinnedVersionId !== undefined && ∈ 节点 imageVersions 链` 计算（查证责任在组装方），与现有 `accepted` 同型。
- `packages/shared/src/canvas/asset-oracle.ts` 的 `judgeAuthorityRef`：仅更新注释说明 pinned 现在可由字符串 versionId 满足；**判据逻辑零改动**。

**测试**：组装方单测加「带合法 pinnedVersionId ⇒ pinned=true」「versionId 不在链 ⇒ pinned=false」两例。

**门禁**：相关单测全绿 + `vue-tsc -b`。

---

## T4 — 门禁 / 索引 / 规格回填

**改**：
- `docs/superpowers/INDEX.md` 登记本 spec + plan（参照 `2026-12-04-pinned-version-producer-contract-design.md` 的登记格式）。
- 总纲 `2026-12-05-series-git-workflow-design.md` §4 状态回填刀2（不回写历史正文，只加"刀2 已立项/状态"）。
- 规格状态从「设计稿·待评审」按实施进度回填。

**门禁**：
```bash
pnpm verify-spec-figures   # 已在 CI required check，本地先跑
git diff --check
```

---

## Fresh Reviewer（每 task 完成后）

- implementer 完成后派 fresh reviewer，按 spec §5 六条验收逐条核；重点反证：
  - 是否出现"生成自报 pinned"路径（违反用户承诺纪律）？
  - pinnedVersionId 写入是否真的查证 ∈ 版本链（禁造数）？
  - oracle 逻辑是否被动过（应零改动）？
  - 是否新增了表/端点/工具（应零新增）？
- reviewer 不通过 ⇒ implementer 修复重审，不进下一 task。

---

## 收尾验证（全 task 完成后）

```bash
# 全量静门禁
env -u NODE_OPTIONS pnpm vue-tsc -b
env -u NODE_OPTIONS pnpm vitest run --maxWorkers=1 --no-file-parallelism  # web 全量约 22min，后台跑
pnpm verify-spec-figures
```
- 全部绿 ⇒ 提交 + REST 推分支 + 开 PR（git push 502，走 gh api Git Data API；blob 用 `-F content=@file`）。
- **合并 / 部署 / 生产取证 / UI 复测 = 单独授权**，本计划不含该动作。

---

## Ruling 记录

- plan 脚本可用性：`writing-plans`/`subagent-driven-development` 的技能脚本若有缺，用等效手动步骤（SDD ledger + task-brief + review-package），并在 ledger 记一条 ruling（spec-driven-doc-hardening §七）。
- T0 落点属工程决策（取证后定），不是产品拍板——用户已拍板候选 A + 字符串 versionId 的纪律层。
