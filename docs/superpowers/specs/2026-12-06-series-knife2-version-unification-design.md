# 规格 · 刀2 版本统一与引用钉版写者（剧集版 Git 工作流的「lock + review 签字」齿轮）

- **状态**：已实现（2026-12-06，T1–T4 本地分支落地；未推 PR / 未合并 / 未部署）
- **定位**：`2026-12-05-series-git-workflow-design.md` 总纲的**刀2**。承接刀1（流程骨架 + 剧本冻结写者，#1064–#1068 全链闭环），把总纲 §3.2「版本统一」和门④「引用钉版」从设计措辞落成可实施的工程契约。刀3（role 维度来源）、刀4（成片渲染）不在本规格范围。
- **已拍板前提**（用户 2026-12-06 认可的产品建议）：
  1. 钉版方案 = **候选 A**：确认卡验收通过后，服务端投影 `authority[dim].pinnedVersionId`；不新增显式「设为母版」交互（候选 B 留作后续改钉需求）。
  2. 版本标识 = **统一字符串 `versionId`**：钉住锚定 `imageVersions[].id`；int `pinnedVersion` 标记 deprecated 但保留兼容（不删、不改历史规格文本）。
  3. 复测中发现的「刷新后 pending 卡不重建」疑点**另开小刀**，不并入本刀。
- **取证基准**：真实 master `176373554aafebf4c579f87970d6d1d39b381850`（#1068 合并后，`gh api` 于 2026-12-06 取得）；本规格 worktree 由该 master 建立。所有代码事实绑定该 SHA。
- **判据口径**：判「不存在 / 零命中」一律用 `grep -E` + 已知词**反向对照**（AGENTS.md 第一原则判据 1），避免工具故障伪装成「零命中」；每条结论给锚点，不写恒真断言。
- **前置**：`AGENTS.md`（第一原则）、`2026-12-05-series-git-workflow-design.md`（总纲）、`2026-12-04-pinned-version-producer-contract-design.md`（候选方案原始规格）、`2026-12-04-authority-dimension-source-contract-design.md`（刀3 维度来源，本刀不实施）、`2026-12-03-creative-harness-evidence-failclosed-design.md`（方案 B 单一写者）。

---

## 0. 第一原则与等价物检索结论表（AGENTS.md 强制）

任何新增判据 / 工具 / 数据字段 / 引擎，立项前先过三判据：①等价物检索 ②接线优先于新建 ③禁造数 / 禁自报。

| 候选命题（可能重复造轮子处） | 等价物（master `17637355`，给锚点） | 结论 | 依据 |
|---|---|---|---|
| 新建「版本表 / pinnedVersion 计数器」做钉住 | `ImageVersionEntry{id,url,parentVersionId,generationRecordId}`（`packages/shared/src/canvas/imageVersions.ts:5-13`）+ `currentVersionId`（:17）+ `seedImageVersions`（:31-51）已是节点 `data` 上的线性版本链；`pinnedVersion`(int)、`Shot.pinnedAssetId`、`Story.lockedVersion` 字段均在 | **零新增字段**；统一到字符串 `versionId`，int 退役兼容 | `UserAsset`（`schema.prisma:112-125`）无 version 列，int 版本号在数据面无对应物；造 int 计数器=给数据面造对应物=造轮子 |
| 新建「钉版服务端写者通道」 | 刀1 `ScriptFreezeProjectionService.projectOnTextWrite(tx, sessionId, canvas, changedNodeIds)`（`apps/server/src/agent/script-freeze-projection.service.ts`）已在**服务端事务内**读 answered gate + canvas 节点数据并落权限内列；P1 `allowServerProjection` + `SERVER_PROJECTED_IDENTITY_FIELDS` 已含 pinnedVersion 键（`agent-canvas-tools.service.ts:203-211`） | **复用同型投影**，只新增一个钉版投影服务/方法，不新增通道 | 单向写者纪律：`2026-12-03-...failclosed-design.md` 方案 B；刀1 已实证该模式可在生产跑通（#1067/#1068） |
| `appendEditVersion`/`revertImageVersion` 在服务端造版本 | 两函数是纯函数（`imageVersions.ts:53-74/76-85`）；服务端 `apps/server/src`（非 test）对它们**零调用**，仅前端 seed 链路间接产生版本 | **不在服务端调用**；服务端只读版本链事实、不改写链 | 版本链真值来自用户画布编辑；服务端造版本=造数 |
| 让 oracle 自己判断「是否钉版」 | `judgeAuthorityRef`（`packages/shared/src/canvas/asset-oracle.ts`）已是确定性纯函数、空证据 fail-closed | **oracle 零改动或仅注释更新**；`pinned` 布尔由组装方传入（复用 `agent-canvas-tools.service.ts:3834-3845` 的组装模式） | 纯函数不该读 DB / 不该自证；补事实源而非改门 |
| 新增「验收」端点 / 状态机 | `PendingInterruption`（`schema.prisma`）的 `status` 闭集 + `answerJson`；`propose_plan` 确认即写 `answered`；刀1 `isScriptFreezeApproved` 已从 gate 判定冻结 | **复用 answered gate**，不新增端点/状态 | 六确认卡语义同构（总纲 §3.6）；新增状态=重复造轮子 |

---

## 1. 原始需求与问题陈述

总纲（用户 2026-12-05 原话，逐字纳入见 `2026-12-05-series-git-workflow-design.md` §1）要求给画布装「剧集版 Git 工作流」：`PRD→commit→lock→CI→review→build→release` 对应 `剧本→资产→钉版→门→确认卡→生成→成片`。刀1 已打通「剧本（PRD）→冻结（lock）」；刀2 要解决下一个齿轮——**资产钉版（lock 文件里的版本指针）**。

当前断点（master `17637355` 取证）：

| 断点 | 证据 |
|---|---|
| `pinnedVersion`（int）全链无生产者 | `assetContract.ts:16,43` 定义字段；`video-refs.ts` 明示「不写 pinnedVersion：无版本事实」；grep 全仓写者不存在 |
| `pinnedVersionId`（字符串）字段尚不存在 | `AuthorityEntrySchema`（`assetContract.ts:41-44`）只有 `level` + `pinnedVersion(int)` |
| `Shot.pinnedAssetId` 只读孤儿 | schema 列存在，`apps/server/src` 零写点 |
| 版本链只在前端、服务端不消费 | `grep "currentVersionId\|imageVersions" apps/server/src`（非 test）**零命中于 apps/server**；版本链仅 `useRefineApply.ts:50` / `CanvasPage.vue:3868` 两处调用 `seedImageVersions` 产生（`import` 与注释另计，非消费点） |
| authority 只写帧维度 | `material.service.ts:1325-1326` 仅 `deriveFrameAuthority(built.meta.frameRoles)` → face/firstFrame/lastFrame；钉版维度无写者 |
| oracle 钉版分支结构性不可 pass | `judgeAuthorityRef`：`!a.accepted \|\| !a.pinned ⇒ reject`；`pinned=false` 恒真 ⇒ 门恒拒（诚实 fail-closed，非缺陷） |

---

## 2. 目标与非目标

**目标：**
1. 定义 `pinnedVersionId?: string` 数据契约（取值域 = 该节点 `imageVersions[].id`），int `pinnedVersion` 退役但兼容。
2. 定义钉版写者：确认卡验收通过后，服务端把权威节点的 `currentVersionId` 投影到对应 `authority[dim].pinnedVersionId`，**写入前查证 versionId ∈ 节点版本链**（禁造数）。
3. 让 `judgeAuthorityRef` 的 `pinned` 事实在真实生产数据上可判（组装方传布尔，oracle 纯函数不动）。
4. 全程零新表、零 migration、零新端点、零新工具。

**非目标（明确不做）：**
- 不做候选 B 的「设为母版」UI 交互与端点（留作后续改钉需求）。
- 不在服务端调用 `appendEditVersion`/`revertImageVersion` 造版本。
- 不做 face/scene/prop 维度来源（刀3 范围）。
- 不改 oracle 判据逻辑、不引入 VLM 打分硬门。
- 不动 `Shot.pinnedAssetId`（列保留，本刀不接线；它是冗余指针不是事实源）。
- 不碰复测疑点「刷新后 pending 卡不重建」（另开小刀）。

---

## 3. 核心契约（本规格的关键设计决策）

### 3.1 钉版落点：`Material.metadata.authority[dim].pinnedVersionId`

权威事实源 = 节点 `data.imageVersions[].id`（字符串）。`authority[dim]` 是每维一条 `{level, pinnedVersion?, pinnedVersionId?}` 的条目（`assetContract.ts:41-44`）。本刀：

- `AuthorityEntrySchema` 增 `pinnedVersionId: z.string().min(1).optional()`；`pinnedVersion(int)` 保留但加注释 `deprecated`。
- `pinnedVersionId` 合法取值域 = **同一 material 引用节点的 `imageVersions[].id` 之一**；写入前由服务端查证，不在域内则拒绝写入（fail-closed，禁造数）。

### 3.2 ⭐ 验收时机契约（本刀最需厘清的设计点）

取证发现一个必须在 spec 里讲清的张力：

- authority 的帧维度由 `material.service.ts` 在**生成 completed 时**写入（`frameAuthority`），这是「生成事实」。
- 钉版语义是「用户验收：就用这一版」，属**用户承诺**，不能由生成流程自己写（否则 agent 自证、违反纸上的「指代≠授权」纪律）。

**决策：钉版写者挂在「确认卡验收通过」的服务端结算点，与生成 completed 解耦。**

落点候选（实施时二选一，plan 阶段按取证定）：
- **(a) 复用刀1 投影模式**：新建 `PinVersionProjectionService.projectOnAccepted(tx, sessionId, canvas, changedNodeIds)`，在确认卡 `answered` 且 `plan_confirm=['execute']` 结算时，对参与该确认的权威节点读 `data.currentVersionId`，校验 ∈ `data.imageVersions`，投影到对应 material 的 `metadata.authority[dim].pinnedVersionId`。
- **(b) 若确认结算点无法拿到 material 关联**：则退一步，在**下一次引用该 material 的生成请求组装时**（`buildVideoReferenceBundle` / authority 组装处）读 answered gate 补投影——但这会让 pinned 晚一拍生效，需在 plan 里显式说明并验证。

> 这不是拍板遗留——两种落点都满足「用户验收才钉版」的核心纪律。plan 阶段用真实代码取证选定其一，并在 plan 里写明为何选它。规格层只锁定纪律：**钉版事实必须来自用户确认，不得来自生成自报**。

### 3.3 oracle 接口（纯函数零改动）

`judgeAuthorityRef` 接收的 `pinned` 布尔由组装方计算（复用 `agent-canvas-tools.service.ts:3834-3845` 的模式）：

```
pinned = entry.pinnedVersionId !== undefined
          && entry.pinnedVersionId ∈ 该节点 imageVersions[].id
```

组装方负责查证 versionId 在链内（DB/canvas 事实）；oracle 只读布尔、不解 JSON、不查链。这样 oracle 判定仍是确定性纯函数与空证据 fail-closed。

---

## 4. 实施切分（供 plan 拆 task）

| 刀2-Task | 内容 | 改动面 | 依赖 |
|---|---|---|---|
| T1 | `AuthorityEntrySchema` 增 `pinnedVersionId?`；`pinnedVersion` 注释 deprecated；补 zod 单测（合法字符串放行 / 空串拒 / int 旧值兼容） | `packages/shared/src/canvas/assetContract.ts` + test | 无 |
| T2 | 钉版投影写者（§3.2 二选一取证后定）：从 answered gate + 节点 versionId 投影到 material.authority，写入前查证版本链 | server 新 service + test + 接线 | T1 |
| T3 | authority 组装方传 `pinned` 布尔（查证 pinnedVersionId ∈ 链）；oracle 注释更新 | `agent-canvas-tools.service.ts` + `asset-oracle.ts` 注释 | T1,T2 |
| T4 | 门禁/索引/规格状态回填；`INDEX.md` 登记 | docs | T1–T3 |

---

## 5. 验收标准与诚实边界

1. **零重复造轮子**：改动清单不得出现新版本表、新钉住计数器、新端点、新工具、oracle 逻辑改动。
2. **事实可追溯**：`pinnedVersionId` 只能由用户确认结算写入，且写入前查证 ∈ 节点版本链；任何「生成自报 pinned」路径判违约。
3. **门可判**：真实生产数据上，带 `pinnedVersionId` 的 authority 条目使 `judgeAuthorityRef` 的 pinned 分支不再恒拒（组装方传 true）。
4. **兼容**：旧 `pinnedVersion(int)` 数据仍能解析（deprecated 不删），不破坏历史规格文本与 D-1 spec §8。
5. **测试**：T1–T3 各有红→绿 TDD 证据；`vue-tsc -b` 通过；相关单测全绿（vitest nvm node24 + `--maxWorkers=1 --no-file-parallelism`）。
6. **诚实边界**：face/scene/prop 维度来源属刀3，本刀落地后这三维度仍因缺事实源而 fail-closed（正确行为）；成片渲染开关属刀4，不动。

**不宣告 ALL_PASS**：本规格为设计稿，刀2 四个 task 均未实施；oracle 在钉版事实补齐前保持 fail-closed 是正确行为。

---

## 6. 待 plan 阶段取证确定的两点（非拍板，属工程决策）

1. **§3.2 落点 (a) vs (b)**：确认结算点能否直接拿到 material 关联（决定钉版是否需等下一次生成组装）。plan 里必须给出真实代码取证结论。
2. **「参与该确认的权威节点」如何界定**：按 `changedNodeIds` / 按确认卡 plan 里的节点引用 / 按 session 下全部 image 节点——三种口径的取舍在 plan 里定，原则是**最小必要且可查证**，不从模型自报。

---

## 7. 自审记录

- 是否重复造轮子：已过 §0 等价物检索，复用 imageVersions 链 + 刀1 投影模式 + 现成 oracle，零新表/端点/工具。
- 是否造数：钉版事实锚用户确认 + 版本链查证，禁生成自报、禁服务端造版本。
- 是否违反单一写者：钉版写者挂服务端事务投影，与 frame 维度生产者（`material.service.ts`）分维度、不冲突。
- 是否诚实：§3.2 张力已显式呈现、§5 边界不夸大；不把「让门变绿」当目标。
