# 规格 · 遗留② face/scene/prop 权威维度来源契约

> 日期：2026-12-04 · 类型：docs-only 规格
> 父规格：`2026-12-03-creative-harness-evidence-failclosed-design.md`（方案 B）；配套：`2026-12-04-pinned-version-producer-contract-design.md`（遗留①）
> 状态：✅ closed-by-decision（2026-12-06 拍板候选 C，见 §6；三维维持诚实 fail-closed = 合法终态）

## 1. 根因（master `5d0baaf0` 取证）

`AUTHORITY_DIMENSIONS = ["face", "firstFrame", "lastFrame", "scene", "prop"]`（`assetContract.ts:40`）五维中，P2 只打通了帧维度（adapter 赋值点真实锚定）；**face/scene/prop 三维全链无结构化事实源**：

| 维度 | 现状 | 证据 |
|---|---|---|
| firstFrame / lastFrame | ✅ 生产者已闭环（`meta.frameRoles` 投影） | P2 #1059，生产 dist 断言 8/8 |
| face / scene / prop | ❌ 无事实源，P2 明确不派生 | P2 计划：「SidebarAttachment.role 只有 product\|model，无 face/scene/prop 语义，❌ 不派生（禁造数）」 |

若从 label/prompt/模型自报派生这三维 ⇒ 违反第一原则第 3 条（#815 同族：把生成指令/自由文本冒充判据证据）。**本 spec 回答：这三维的事实源应该是什么、谁来写。**

## 2. 第一原则：等价物检索结论表

| 候选事实源 | 检索结论 | 判定 |
|---|---|---|
| `SidebarAttachmentRoleSchema`（`sidebarAttachments.ts:5`） | 闭集 `'product' \| 'model'`，注释明示「product_visual Phase 1: QA / routing 用」——电商语义 | ✅ **结构最贴近**（用户显式声明的参考语义），扩枚举即可承载；语义外扩需拍板 |
| `UserAsset.kind` | `image\|video\|audio`，媒体类型语义，无角色/场景/道具维度 | ❌ |
| 画布节点类型 | 现有节点类型无「角色卡/场景卡/道具卡」分类 | ❌ 无既有承载 |
| P2 `frameRoles` 模式（赋值点投影） | 帧维度之所以可行，是 wire 协议里**物理上存在** `first_frame/last_frame` 赋值；face/scene/prop 在任何 provider wire 里都无对应物理位 | ❌ 无 wire 级等价物——**这是三维与帧维度的本质差异，必须由用户语义声明补位** |

## 3. 方案候选（拍板项）

### 候选 A（推荐）：扩展侧栏附件 role 枚举，用户显式声明为唯一事实源

- **契约**：`SidebarAttachmentRoleSchema` 扩为 `'product' \| 'model' \| 'face' \| 'scene' \| 'prop'`。
- **生产者**：用户挂参考芯片时选择参考语义（UI role 选择器；不选=无权威声明，保持现状）。生成路径上，服务端把带 role 的附件投影为 `authority[role]`（锚定「用户显式声明」，与帧维度的「wire 物理锚定」并列，都是**既有写点投影**，零造数）。
- **oracle 面**：face/scene/prop 权威 = accepted（钉住，走遗留①契约）+ 唯一性。与帧维度同一 judge，零改动。
- **风险**：① role 语义从「电商 QA 分流」扩为「通用参考语义」，既有 product/model 消费方（QA/routing）需回归确认不受扰；② UI 增选择成本——**可只对短剧/多参考场景放开选择器**，电商线默认不变。
- **回滚面**：枚举扩展向后兼容（旧数据无新 role 即无 authority 投影）。

### 候选 B：新增角色卡/场景卡/道具卡节点类型

- 结构化最强，但是全新产品面（节点类型 + 卡片 UI + 数据模型），**重复造轮子嫌疑**——除非产品线本就规划了资产卡体系，否则驳回。

### 候选 C（维持现状）：三维保持诚实 fail-closed

- 零成本零风险；authorityRef 门 V1 只覆盖帧维度。短剧六门如果 V1 不要求 face/scene/prop 权威，这是合法终态而非欠账。
- **判据**：若短剧创作线 V1 验收标准不含三维权威门 ⇒ 选 C；若含 ⇒ 选 A。

## 4. 拍板项（需要用户裁决）

1. 短剧创作线 V1 是否需要 face/scene/prop 权威门真实生效？（决定 A vs C）
2. 若选 A：role 语义外扩是否接受？role 选择器放哪些场景（短剧线 only / 全局）？
3. 三维权威的「验收」是否复用遗留① 的验收生产者（推荐：复用，不另设第二套验收语义）。

## 5. 诚实边界

- 本 spec 不实现代码；拍板前三维不派生是**正确行为**。
- 无论选哪个候选，都禁止从 prompt/label/模型自报派生三维权威（#815 红线，不设例外）。

## 6. 拍板记录（2026-12-06，候选 C）

**裁决：候选 C（维持现状）**。依据 §4 判据「短剧创作线 V1 验收标准不含 face/scene/prop 权威门 ⇒ 选 C 是合法终态而非欠账」，四条证据链全部命中 C：

1. **V1 验收面不含三维权威门**：已采纳并闭环的方案 B / D-1 契约（`2026-12-03-creative-harness-evidence-failclosed-design.md`）明确：身份一致性走生成时条件注入（T 槽 `mergeRefsToPrompt(strategy:'verbatim')` + 具名 ref），L0 只核引用与模板一致性，L1–L4 人工审片；明确「不新增 VLM 硬门、不新增 face embedding」。
2. **oracle 判据维度无关**：`judgeAuthorityRef`（pi-runtime `asset-oracle.ts`）只消费 authorities 布尔数组；三维不派生即不进数组，门天然只覆盖帧维度，fail-closed 语义诚实。
3. **前置目的已达成**：本规格停拍板期间发现的 pin 写入链断路（Material 死面）已由钉版事实源重锚刀（PR #1071，master `4b552f20`）根治并生产实锤（正向 pin：节点 `data.pinnedVersionId` 落值 + internal 快照 `pinned:true`）；帧维度钉版全链真实生效，V1 钉版环节闭环。
4. **第一原则否决 A/B**：A（扩 role 枚举 + UI role 选择器 + 服务端投影）为当前不需要的门增加产品面（枚举语义外扩 + 电商 QA/routing 回归 + 选择器交互成本），重复投入；B 已被 §2 等价物检索判「重复造轮子嫌疑」。

**重触发条件**（C ≠ 砍掉）：若短剧线后续产品决策引入多参考角色一致性验收（V1 之后），再启候选 A；届时三维 authority 存储语义按重锚刀交接结论落**节点锚**（`2026-12-06-pin-truth-source-reanchor-design.md` §3.3：「两刀共享节点锚 + 引用关系推导骨架」），face/scene/prop 声明落点跟画布节点走，不复活 Material 写面。
