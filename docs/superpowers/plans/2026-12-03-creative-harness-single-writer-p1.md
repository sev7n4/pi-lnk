# P1 实施计划：单一写者投影 + 边界解析（方案 B · 规格 2026-12-03-creative-harness-evidence-failclosed-design.md §5.2）

## Global Constraints

- 基线：PR #1055 合入后的 master `b78ac75b`；本 worktree 从 `ba4787b0` 开出，5 个目标文件 blob 已逐一核对与 `b78ac75b` 相同（见等价物表）。
- **零新增**：Prisma model / migration / 工具 / 事件类型 / 门引擎 / 指标 / verdict。只改既有写点与既有 parser。
- 事实来源必须是服务端已验证结果：`assetId` 只能来自 `findFirst` 成功的 `UserAsset`；`derivedFrom` 只能来自画布源节点的 `data.assetId`；不得从 prompt / 标题 / 模型自报解析。
- 客户端与 agent 载荷的同名键一律剥除（双端名单同步）。
- 测试：vitest，`env -u NODE_OPTIONS` + node24；每 task 先 RED 后 GREEN；每处新条件至少一次 mutant 自检（恒 falsy）证明可证伪。
- 合并/部署/生产取证另行授权，本计划只到 implementation + 全量绿灯。

## 等价物检索结论表（第一原则）

| 候选新增 | 仓库等价物（路径） | 结论 |
|---|---|---|
| 新的资产字段 | `packages/shared/src/canvas/assetContract.ts:10–23` 已有 assetId/version/pinnedVersion/derivedFrom/stale | 不新增，只投影 |
| 新的写通道 | `apps/server/src/agent/agent-canvas-tools.service.ts` 的 `persist` / `applyCanvasActions` / `transactGovernedCanvasOps` | 不新建，只在既有成功写点并入数据 |
| 新的剥除逻辑 | 同文件 `stripServerOwnedAssetFields`（188）+ 服务端/前端 `CLIENT_FORBIDDEN_NODE_DATA_KEYS` | 只扩白名单，不重复实现 |
| 新的 metadata parser | `parseMaterialMeta`（assetContract.ts:52–60） | 只改严格度（passthrough + 只摘 authority），不新造 parser |
| 新的 hook | vendor 0.99.2 `before_tool` + `after_tool` 已注册 | 不新增 listener |
| 新的血统字段 | `lineage.server.ts` propagateStale / computeNodeContentHash | P1 不碰，归 P2 |

## Task 1 — 契约边界（parser + 双端白名单）

1. RED：在 `packages/shared/src/canvas/assetContract.test.ts` 加测试——真实 metadata（`model`/`chargedPoints`/`referenceImages`/`mediaInfo` 等诊断键 + authority）必须 `parseMaterialMeta` 成功且只返回 authority；非法 authority 维度/level 仍 reject（不放宽语义门）。在 `apps/server/src/sessions/sessions-patch.service.test.ts` 加测试——三新键被剥除。
2. 实现：`MaterialMetaSchema` 改 `.passthrough()`，`parseMaterialMeta` 成功分支只 `pick` authority；`SERVER_OWNED_ASSET_FIELDS` 增 `assetId`/`pinnedVersion`/`derivedFrom`；服务端与 `apps/web/src/utils/canvasDiff.ts` 的 `CLIENT_FORBIDDEN_NODE_DATA_KEYS` 同增三键（ratchet 测试读 web 源文件，必须同改）。
3. GREEN：shared + server 定向测试全绿；`parseAssetNodeData` 仍 strict（负例不回退）。
4. Mutant：把 `.passthrough()` 临时改回 strict，确认新测试 RED；恢复 GREEN。

## Task 2 — 成功写点投影

1. RED：`applyAssetToNode` 测试——`source:'user'` 且 `findFirst` 命中时，落盘 `data.assetId` 等于已验证 `UserAsset.id`；`source:'public'` 与未命中路径不得伪造。`attachRefs` 测试——源节点带服务端 `assetId` 时目标节点落盘 `derivedFrom` 为该 ID；源节点无 assetId 时不写该键（不造数）。
2. 实现：仅改这两处 `update_node` data 构造；`applyAssetToNode` 复用已验证的 `input.assetId`；`attachRefs` 从 `loadSession` 得到的 `canvas.nodes` 读源节点 `data.assetId`。
3. GREEN：server 定向测试全绿；既有 attachRefs/refOrder 测试不回退。
4. Mutant：把 `derivedFrom` 投影临时改成写死字符串，确认新测试 RED；恢复 GREEN。

## Review Focus

1. 服务端白名单与前端名单必须逐字一致（ratchet 测试）。
2. `AssetNodeDataSchema` 保持 strict——只为 material metadata 放行，不为画布节点数据放行。
3. `derivedFrom` 取值必须是已登记 assetId 命名空间，不带版本后缀（`assetContract.ts` 注释契约）。
4. 零副作用：拒绝路径不落库；本刀不改 vendor、不抛错、不新增事件。
5. 全量回归：shared `vitest run`、server `vitest run`（串行，后台跑），typecheck 只认改动文件零错误（基线漂移另记）。

## 实施决策与残留风险（fresh review 后回填）

1. **剥除开关的必要性**：`persist()` 在 applier 前无条件调用 `stripServerOwnedAssetFields`；把三键直接加入白名单会把服务端自己的投影也剥掉。因此新增显式 `allowServerProjection` 开关，只有 `attachRefs` / `applyAssetToNode` 两处「已查证事实」传 `true`，其余 30 处调用（含 agent `applyOrStage`、`commitStage`）默认全剥。
2. **add_node 绕过已堵**：`sanitizeClientOps` 原先只剥 `update_node.data`，`add_node.payload.data` 可伪造三键；已改为双类型同剥并加回归负例。
3. **历史伪造 assetId 不再传播**：`attachRefs` 投影前再经 `PUBLIC_ASSETS` / `userAsset.findFirst({id,userId})` 查证，零事实不写 `derivedFrom`（fail-closed，不抛错）。
4. **authority 生产者缺口（未闭环，禁止造数）**：spec §5.2 第 3 行要求 material metadata 并入 `authority`，但现有 `GenerationRefPayload` 只有 `refKey/mediaType/label/text/url`，**没有权威维度语义**；从 label/prompt 解析会违反第一原则「禁造数」。本刀只完成 parser 侧放行诊断键 + 只摘 authority，`authorities=[]` 时 judge 仍 fail-closed（reject），属预期诚实边界，不宣告该门达标。后续需先立项定义「维度来源」契约（可能涉及新增字段），再补生产者。
5. **mutant 实跑记录（6 处，均转 RED 后恢复、零残留）**：① `MaterialMetaSchema.passthrough→strict`；② `SERVER_OWNED_ASSET_FIELDS` 去掉三键；③ `applyAssetToNode` 的 `serverProjection=true→false`；④ `derivedFrom` 投影改硬编码；⑤ `sanitizeClientOps` 去掉 `add_node` 分支；⑥ 血统查证改恒真。
6. **全量测试口径**：shared 804/804；server 实测曾出现两次不同结果（一次 3198/3198、另一次 3 个 SQLite 集成文件因 10s hook timeout 失败，与改动无关）。以最终一次实跑输出为准，基线 flaky 不写成 ALL_PASS。

## 交付边界

完成后停在 implementation + 本地提交，开 PR / 合并 / 部署 / 生产取证按用户另行授权。
