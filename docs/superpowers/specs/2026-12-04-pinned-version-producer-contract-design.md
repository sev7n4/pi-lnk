# 规格 · 遗留① 版本钉住生产者契约（pinnedVersion / pinnedAssetId 无写者根因）

> 日期：2026-12-04 · 类型：docs-only 规格，**停审阅 gate 等拍板**
> 父规格：`2026-12-03-creative-harness-evidence-failclosed-design.md`（方案 B）；前序刀：P0 #1055 / P1 #1057 / P2 #1059
> 状态：🟢 living（待拍板后出 plan）

## 1. 根因（master `5d0baaf0` 取证）

P2 落地后 authority 的**帧维度生产者已闭环**（adapter `frameRoles` 投影 → `deriveFrameAuthority` → `material.service` completed 块写入），但 `AuthorityEntrySchema.pinnedVersion` 全链**仍无任何生产者**：

| 缺口 | 证据 |
|---|---|
| `pinnedVersion`（int）无人写 | `video-refs.ts:84` 明示「不写 pinnedVersion：无版本事实」；grep 全仓唯一写者不存在 |
| oracle `pinned` 恒 false | `asset-oracle.ts` `judgeAuthorityRef`：`!a.accepted \|\| !a.pinned ⇒ reject（未验收或未钉版本）` ⇒ **authorityRef 门在版本钉住落地前结构性不可能 pass**（诚实 fail-closed，非缺陷） |
| `Shot.pinnedAssetId` 只读孤儿 | `schema.prisma:377` 列存在；grep `apps/server/src` 零写点 |
| **语义错配（关键）** | `pinnedVersion: z.number().int().positive()`（int），而既有版本链 `ImageVersionEntry.id` 是**字符串 versionId**（`imageVersions.ts`）——int 版本号在现有数据面**没有对应物** |

## 2. 第一原则：等价物检索结论表

| 候选事实源 | 检索结论 | 判定 |
|---|---|---|
| `imageVersions.ts`（`ImageVersionEntry{id,url,parentVersionId,generationRecordId}` + `currentVersionId` + `revertImageVersion`） | ✅ **版本链已存在**：每节点自带 versionId 线性链 + 当前指针；「切版本」动作已有纯函数 | ✅ 唯一可用版本事实源，钉住语义应锚它 |
| `Shot.pinnedAssetId`（schema 列） | 列在、写者无 | ⚠️ 可作冗余指针，但不是事实源本身 |
| `SERVER_OWNED_ASSET_FIELDS` + `allowServerProjection`（P1 #1057） | ✅ 服务端已验证投影通道已闭环（含 pinnedVersion 键） | ✅ 钉住写点直接复用，零新通道 |
| `UserAsset` 表 | 无 version 列（id/url/label/metadata） | ❌ 不能承载版本；给它加版本=造轮子 |
| 节点 `version`（int，contentHash/stale 簿记） | 服务端事务专属写的**节点内容计数器**，每次写都变 | ❌ 非资产版本语义，禁止混用 |

## 3. 方案候选（拍板项）

### 候选 A（推荐）：钉住 = 版本链上的显式验收指针

- **契约**：`AuthorityEntrySchema` 增 `pinnedVersionId?: string`（取值域 = 该节点 `imageVersions[].id`）；`pinnedVersion(int)` 标记 deprecated（解析放行但不作 oracle 输入）。
- **生产者**：「验收动作」发生的服务端写点（见拍板项 1）投影 `authority[dim].pinnedVersionId = currentVersionId`——走 P1 `allowServerProjection` 单一写者通道，写入前查证 versionId ∈ 节点链（与 assetId 查证同型，禁造数）。
- **oracle 判据演进**：`judgeAuthorityRef` 的 `pinned` 事实 = entry 带 `pinnedVersionId` 且 ∈ 节点 imageVersions 链（由组装方传入布尔，纯函数零改动或仅注释更新）。
- **代价**：schema 小改 + 一处服务端写点；零新表、零新工具、零 migration（`Session.canvasData` JSON 面）。

### 候选 B：显式「钉住」产品交互 + `Shot.pinnedAssetId` 写者

- 用户在画布/素材卡显式点「设为权威母版」→ 写 `Shot.pinnedAssetId` + authority。
- 代价：新 UI 交互 + 新端点；收益是语义最显式。**是否值得在 V1 做 = 产品拍板**。可与候选 A 并存（A 是数据契约，B 是其中一种生产者）。

### 候选 C（驳回）：completed + 时间窗自动验收

- 违反第一原则第 3 条（把「时间流逝」当验收事实=造数）；「用户未拒绝」≠「已验收」。

## 4. 拍板项（需要用户裁决）

1. **「验收」的生产者是谁**：① 确认卡（propose→confirmed）通过即视为该产物版本验收；② 用户显式钉住动作（候选 B 交互）；③ 两者并存（确认卡=默认验收，显式钉住=改钉）。
2. **`pinnedVersion(int)` 字段处置**：deprecated 保留兼容（推荐）vs 直接删除（breaking，需同步 D-1 spec §8 文本）。

## 5. 诚实边界

- 本 spec 不实现代码。拍板前 oracle `pinned=false` 拒绝路径是**正确行为**，任何「让门变绿」的速通（伪造 version、复用 int 计数器）都判违约。
- 帧维度（firstFrame/lastFrame）在候选 A 落地后即可真实 pass；face/scene/prop 依赖遗留② 的维度来源契约，不属本 spec 承诺。
