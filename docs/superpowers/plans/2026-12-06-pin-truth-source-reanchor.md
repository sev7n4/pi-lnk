# 计划 · 钉版事实源重锚（候选 B 拍板执行）

> 日期：2026-12-06 · 规格见 [`2026-12-06-pin-truth-source-reanchor-design.md`](../specs/2026-12-06-pin-truth-source-reanchor-design.md)
> 拍板：**候选 B**（画布节点锚）+ 节点级 latest-wins 单值 + T3 本刀内最小改造（维度语义留刀3 对齐）
> 分支：`feat/pin-truth-reanchor-design` · 基线 master `277d6e83` · 停合并 gate（PR/CI/合并/部署另授权）

## 拍板记录（2026-12-06，用户授权代理决策）

- **B 的裁决理由**：唯一同时满足「不复活死层（A）」「不把验收事实写进生成记录」「不保留恒拒空转（C）」的方案；写者/读者判据逻辑 100% 继承刀2（非回滚）；oracle 与 runtime 接口形状零改动。
- 粒度：`node.data.pinnedVersionId` 单值 latest-wins（最近一次验收胜出；验收历史可经 PendingInterruption 审计，不在节点上堆历史）。
- T3 适配：dimension=引用图片节点 id（行唯一性=引用关系，oracle 的同维度唯一约束天然满足）；materialId 字段承载「最近一次 completed 视频生成记录 id」（引用关系标识，runtime 仅校验字符串形状）。

## 任务切分

### T1 契约字段（packages/shared）

- `ImageVersionState`（`packages/shared/src/canvas/imageVersions.ts`）增 `pinnedVersionId?: string`：
  - 注释写明三纪律：写者唯一=服务端投影（用户确认事实，禁模型自报 #815）；latest-wins；写前必须查证 ∈ 版本链。
- 无 zod 变更（节点 data 为 TS 接口面），行为测试由 T2/T3 承载。

### T2 投影写者改造（apps/server）

- `pin-version-projection.service.ts`：
  - **保留**：`isPinVersionApproved`（gate 判据）、`collectAnchors`（changedNodeIds ∩ image 节点、cv∈链、URL 唯一）——刀2 判据零改动。
  - **替换写目标**：删除 `tx.material.findMany/updateMany`；改为对每个 anchor 节点写 `data.pinnedVersionId = anchor.versionId`（已同值跳过），有任何变更 ⇒ `tx.session.update`（同事务二次写，先例=刀1 投影同事务写 Story 表）并返回 true。
  - 并发/CAS 语义：由画布写事务本身串行化承载（同 tx 内投影后写，无第三写者）；删除 metadata 串比对。
  - latest-wins：已钉不同值 ⇒ 覆盖（新验收胜出）；已钉同值 ⇒ no-op false。
- 测试 `pin-version-projection.service.test.ts` 重写：gate 拒绝/伪造版本/合法写入（画布含 pinnedVersionId 且其余字段不变）/幂等同值/覆盖异值/域外节点不参与；多节点各钉各版本（原 material 歧义 case 语义消亡）。

### T3 快照推导源重写（apps/server）

- `getAssetContractSnapshot`（`agent-canvas-tools.service.ts:3791`）：
  - **保留**：versionNodes 收集、shots 查询（durationRows/pinnedIds）、registeredIds/skippedNodes、**legacy material 分支**（有 material.authority 的旧数据照旧出行，兼容承诺）。
  - **新增活面推导**：`generationRecord.findMany({sessionId, type:'video'})` → `metadata.referenceImages` → URL 归属映射（同 URL 命中多节点 ⇒ 歧义不背书）→ 每个被引用节点一行：
    `{dimension: 节点id, materialId: 最近 completed 记录id（无 completed 则最近一条）, accepted: ∃completed, pinned: node.data.pinnedVersionId ∈ 该节点 versionIds}`。
  - 生成记录解析失败/无引用 ⇒ 跳过（不造数）。
- 测试 `agent-canvas-tools.asset-snapshot.test.ts` 增补：无记录 ⇒ authorities 走 legacy（空）；记录引用节点 + 未钉 ⇒ pinned=false；投影钉版后 ⇒ pinned=true；跨节点 URL 歧义 ⇒ 不出行；accepted 按 completed；同节点多记录取最近 completed。

### T4 文档回填 + 全量门禁

- spec 状态回填（已拍板 B / 实施完成）；INDEX/index_data 重生成；`verify-spec-figures` 0 错误。
- 门禁：shared + server 全量 vitest（nvm node24 单 worker）、`git diff --check`；runtime 零改动（oracle/acceptance 不动）。

## 验收判据

1. 投影：合法确认后画布节点 `data.pinnedVersionId` 落值 ∈ 版本链；无 gate/伪造/域外一律 no-op。
2. 快照：未钉 ⇒ pinned=false（门拒得诚实）；钉后 ⇒ pinned=true（judgeAuthorityRef 可 pass）；旧 material 数据行为不变。
3. runtime 零 diff；shared/server 门禁全绿。

## 诚实边界

- face/scene/prop 维度语义不在本刀（刀3）；dimension=nodeId 是引用级诚实锚。
- Shot/Material 死层零删除（另有 UI 面），仅不再作为 pin 事实源。
- 生产复测（真实 UI 验收→落值取证）在合并部署后按惯例单独授权执行。
