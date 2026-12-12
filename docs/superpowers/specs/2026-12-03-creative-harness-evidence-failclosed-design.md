# 创作域 Harness 根因型解决方案规格 — 证据非空的单一写者与前置验收

- **状态**：设计稿·待评审（brainstorming architectural 路径；docs-only，**未改产品代码 / 未 commit / 未推 PR / 未部署**；停在用户审阅 gate）
- **定位**：**独立立项规格（决策门）**。不修订冻结路标 `2026-11-11-task-planning-engineering-roadmap-design.md` v1.3，不回写 `2026-11-15-creative-domain-harness-quality-gates-design.md` 正文；后者以「附录 F 勘误」指向本文的裁决。本文是**对上一版规格的对抗性审核 + 根因型方案**，不是第二份体系总纲。
- **触发依据**：路标 §19.5「新证据（生产数据 / 上游大版本 / 部署形态变化）触发重审」。本轮新证据 = master 前移至 #1053、生产验收 `declared=1 / kind 零行`、三 judge 空证据 pass 的代码事实、上游 main 已到 1.7.0 且 harness 换轨。
- **取证基准**：真实 master `ba4787b066dedb1ea505bee6b3044786ae65f44e`（#1053，`2026-12-03T11:01:11Z`，`gh api`）；生产 `2026-12-03T11:50:21Z`：Nest `lnkpi-api:ba4787b066dedb1ea505bee6b3044786ae65f44e`、K3s `127.0.0.1:5000/pi-runtime:ce877265`（`build_info=ce877265`、`uptime 88280.5s`）。主工作树停在 `99a71371` 且有用户其他任务的未提交改动；**所有代码事实取自 `git show <SHA>:<path>` / `git grep -E <pat> <SHA> -- <path>`，不取工作树**。
- **判据口径**：判「不存在 / 零命中」一律 `grep -E` + 已知词反向对照（AGENTS.md 第一原则判据 1；本文 §8 列出命令）。所有生产数字绑定时点与部署版本，不写恒真事实。
- **前置**：`AGENTS.md`（第一原则 :67–86）、路标 v1.3（§5.3 No-Go / §19.5 冻结）、`2026-11-15-creative-domain-harness-quality-gates-design.md`（含附录 E）、`2026-11-15-d1-creative-asset-contract-design.md` 附录 D.7、`2026-12-01-reference-slot-prompt-design.md`、`2026-12-02-video-text-ref-verbatim-design.md`、`docs/agent/{delivery,docs,architecture}.md`。

---

## 0. 第一原则与等价物检索结论表（AGENTS.md:83–86 强制）

**任何新增判据 / 工具 / 数据字段 / 引擎，立项前必须先回答三条，缺一即驳回。** 本方案的每一条动作先过「等价物检索 → 只接线 → 禁造数 / 禁自报」：

| 候选命题 | 等价物（上游或本仓 master，均给锚点） | 结论 | 依据 |
|---|---|---|---|
| 给「空证据也 pass」加一个新 judge 引擎 | 三个纯函数 `asset-oracle.ts:9/23/40` 已存在；pi evals 已有 `Missing telemetry remains unavailable rather than being treated as zero`；Anthropic 已有 `Fail loudly … excluded instead of silently scored or dropped` | **驳回新建**；只改既有 judge 的空输入语义 | 本文 §2 / §3.1；一手源 §12 |
| 给资产身份 / 血统新增字段 | `assetContract.ts:10–23` 已有 `assetId/version/contentHash/pinnedVersion/derivedFrom/stale`；`Story`/`Shot` 已加列；`UserAsset.id` 已产生真实 assetId | **零新增字段**；缺的是投影与写权限 | `schema.prisma:335–337,371–377`；`applyAssetToNode:3603–3616` |
| 给 `Material.metadata.authority` 新增表或字段 | `AuthorityEntrySchema` 已有；真实 `material.service.ts` 成功路径已在写 metadata（计费 / 诊断键） | **零新增**；修边界解析器与既有写入点 | `assetContract.ts:41–60`；`material.service.ts:1323–1345` |
| 给 acceptance 加 `kind` 默认值 / 补声明率指标 | `propose-plan.ts:88–96` 已有 `steps` 结构；Anthropic `feature_list.json` 只允许改 `passes` 字段 | **驳回默认值**（会造出 vacuous pass）；从既有 steps 派生，不新造数字 | `todo.ts:66–82,173–193`；`acceptance.ts:22–31` |
| 新增 hook / 权限系统 | vendor `before_tool` `{args?,block?}`、`after_tool` patch、`setActiveTools` 已消费；Claude Code `PreToolUse permissionDecision:"deny"`；官方 pi **无内建权限系统** | **不新增钩子**；扩展既有 strip / ratchet 与既有 `before_tool` 域 | `agent-harness.ts:464–487`；`plan-gate-wiring.ts:197`；`docs/extensions.md` |
| 新增 VLM / 人脸相似度硬门 | 生成时条件注入已有机制：`buildVideoReferenceBundle` + `mergeRefsToPrompt(strategy:'verbatim')` + `first_last_frame`；InstantID / PuLID / IP-Adapter / Runway `@Reference` 为成熟路径 | **维持否决**；身份靠生成时注入，不靠事后打分 | §4.1 C-4、§12 |
| 新增 eval runner / 指标族 | `eval/{golden-cases,runner,driver,registry,transcript,cli}.ts` 与 `metrics.ts` 已存在；`pi_runtime_acceptance_total/kind_total` 已注册 | **不新建**；只补负例 fixture 与诚实计数 | `metrics.ts:912–920`；`eval/golden-cases.ts` |

---

## 1. 意图与成功标准（3 条，均可验收）

1. **证伪上一版结论**：对 `2026-11-15-creative-domain-harness-quality-gates-design.md` 与附录 E 的每条硬断言给出「成立 / 已过期 / 错误 / 过度推断」裁决，并给可复现命令（§2）。验收：P0 级错误全部给出权威修正值。
2. **治根因而非补指标**：让「资产 / 权威 / 时长」三类判据在**证据为空时不再 pass**，并把已经在别的数据面发生的事实投影到判据输入；验收：三条负例 fixture 从 `pass` 变 `reject`，且真实生产 metadata 不再被 strict parser 拒收。
3. **零重复造轮子**：所有动作复用既有纯函数、写点、字段、hook、指标；验收：改动清单（§8）无新增 Prisma model / 工具 / 事件类型 / 门引擎，且每刀有可证伪判据与负例。

---

## 2. 对上一版规格的审核裁决（把规格当被审对象）

> 基准权威：master `ba4787b0`（#1053），生产 `2026-12-03T11:50:21Z`。下表「错误」项由旧规格附录 F 回填勘误；本文裁决优先。

| # | 上一版断言 | verdict | 权威修正值 / 理由 |
|---|---|---|---|
| A-1 | 权威 master `2eac9f51`、生产 Nest 固定 tag `2eac9f51` | **错误 + 时点误用** | master `ba4787b0`；生产 Nest tag 在 11:26Z 曾为 `latest`、11:50Z 为 `ba4787b0` ⇒ **tag 不稳定，不能用它反查 commit**；用 `/healthz`、`build_info`、镜像 digest |
| A-2 | `git diff --stat ce877265..2eac9f51` 9 文件全为 CI/docs/scripts | **区间成立、构成已错** | 到 `ba4787b0` 为 18 文件，含 `packages/agent/src/studio/generation-adapter.ts`、`packages/agent/src/tools/video-provider.ts`、`packages/shared/src/videoModelProfiles.ts`；但**仍零 `services/pi-runtime/src` / `skills/` 差异**，runtime 停在 `ce877265` 非漏部署 |
| A-3 | 工具常驻 44 / 注册 63 / 延迟 19 | **错误** | 按 `scripts/verify-tool-tiering.ts:88–97` 同口径：**常驻 44 / 注册 66 / 延迟 22**；且源码扫描是上界，env 门（TAVILY / OMNIVOICE / CONNECTORS / kill switch）决定实际注册数 |
| A-4 | HookMap 8/11 已注册 | **成立但口径未披露** | 17 注册点 / 8 类；第 8 类 `before_compaction` 是 `hooks?.on?.(...)` 可选链（失败即未注册），非无条件注册；`before_drive/after_response/before_navigation` 仍零 |
| A-5 | `acceptance` 零声明 ⇒ 补声明率 / 门覆盖率观测 | **根因错位** | `declared=1` 但 `acceptance_kind` 零行；根因是 `todo.ts:175` 先计 `declared`、`:192` 解析成功才计 `kind` ⇒ `declared=1/kind=0` 是**解析拒绝签名**，不是没埋点；且 `acceptance` 仅模型自填、plan/propose 不产出 |
| A-6 | 新 L0 门「生产真实拦截 11 次」⇒ 观测高拦截镜头分布 | **过度推断** | 11 = 四类 reason 的**被拒 propose 调用数**；`propose_outcome` 只有 `reason` label，无 shot/session 维度，无法得出镜头分布；分母还应计入 `aborted 2 / answered 14 / auto_approved 47 / timeout 5` |
| A-7 | 三 oracle「无写者」是根因 | **只说中表征的一部分** | 真根因：三个 judge 空输入一律 `pass`（`asset-oracle.ts:20/37/55`）；且 `contentHash/version/stale` 有写者（3/5 通道），`Material.metadata` 有写者但 strict parser 拒收，事实在 `UserAsset.metadata` 未投影 |
| A-8 | 「无人写 ⇒ 造字段 / 补指标」类建议 | **驳回** | 字段已存在、事实已产生；正确动作是投影 + 写权限 ratchet + fail-closed，不是新增字段或计数器 |
| A-9 | 12-02 两份 spec 工作树 `??` = master 没有 | **错误** | 两份均在 master（第三份 `propose-gate-hardening` 也在）；工作树只是 HEAD 落后 |
| A-10 | `setToolVisibility` / ffprobe 时长检查可能重复造轮子 | **不成立** | `setToolVisibility` 只过滤 `tool_search` 候选池；ffprobe 是渲染防溢出，非质检；均与既有机制不同层 |

**时点快照**（只读，绑定 `ce877265` / `11:50:21Z`）：`acceptance_total{declared}=1`；`acceptance_kind_total` 零数据行；`plan_decisions{execute}=1` 且 `plan_assumptions{present="absent"}=1`；`propose_outcome`：`invalid_ref_slots 4 / missing_object_slot_section 3 / invalid_prompt_preset 2 / missing_prompt_preset_marker 2 / aborted 2 / answered 14 / auto_approved 47 / timeout 5`；`propose_gate_blocked{latch}=29`；`skills_loaded=12`。

---

## 3. 根因链（代码级，不是推测）

### 3.1 根因 1：空证据 vacuous pass（第一根因）

`services/pi-runtime/src/tools/asset-oracle.ts`（master `ba4787b0`）：

- `judgeIdClosure`：两侧集合皆空 ⇒ `unknownIds=[]` ⇒ `return { verdict: "pass" }`（`:9–21`）。
- `judgeAuthorityRef`：`authorities=[]` ⇒ for 循环零次 ⇒ `return { verdict: "pass" }`（`:23–38`）。
- `judgeDurationBudget`：`rows=[]` ⇒ `missing=[] && overshoot=[]` ⇒ `return { verdict: "pass" }`（`:40–56`）。

⇒ **零生产者、零输入时门不会报警，反而给出最强的「通过」信号**。对照一手：`pi evals` 明写 `Missing telemetry remains unavailable rather than being treated as zero`；Anthropic 明写 `Fail loudly … flagged and excluded instead of silently scored or dropped`；OpenAI Codex 明写解析 / 审查失败 `fail-closed`；CodeBuddy 明写 `任何配置错误或异常都会回退到需要用户批准`。四家同构，本项目反其道而行。

### 3.2 根因 2：事实在别的数据面，未被投影

| 事实 | 产生点 | 丢失点 | 判定 |
|---|---|---|---|
| `assetId` | `saveNodeToAssetLibrary` 返回 `result.assetId`（`agent-canvas-tools.service.ts:3517–3541`），`persist-remote.service.ts:112–115` 落 `UserAsset.id` | `applyAssetToNode:3603–3616` 只写 `url/status/label`，`input.assetId` 仅用于 `findFirst` 查库 | 有生产者、无投影 |
| `derivedFrom` | 画布连线 `add_edge` + `refOrder`（`:2270–2287`） | `attachRefs` 不写 `derivedFrom`；`connectNodes:1815–1840` 只写边 | 有等价事实、无投影 |
| `authority` | `Material.metadata` 在 `material.service.ts:1323–1345` 有真实写入（计费 / 诊断 / 引用键） | `assetContract.ts:52–60` 的 `MaterialMetaSchema.strict()` 拒收所有含未知键的 metadata；装配侧 `agent-canvas-tools.service.ts:3803–3804` `if (!meta.ok) continue` ⇒ `authorities=[]` | A（无 authority 写）+ C（写了也解析不出） |
| `acceptance.kind` | 只有 `todo_write` 模型自填（`todo.ts:66–82`） | `propose-plan.ts:88–96` 落 todo 时不带 acceptance；`declared` 计数在 parse 前、`kind` 在 parse 后 | C（装配路径未跑 / 解析拒绝） |

### 3.3 根因 3：写权限「无人写而人人可写」

`agent-canvas-tools.service.ts:188–206` 的 `SERVER_OWNED_ASSET_FIELDS` 只含 `stale/contentHash/version`；`sessions-canvas-patch.ts:32–44` 的 `CLIENT_FORBIDDEN_NODE_DATA_KEYS` 同样不含 `assetId/pinnedVersion/derivedFrom`。⇒ 这三个字段**没有服务端签发者，也未禁止客户端伪造**。CQRS 一手原文要求 `write model … includes validation and domain logic` / `single source of truth`；PROV 要求 `prov:wasGeneratedBy / wasDerivedFrom` 为一等关系。当前实现两者皆违。

### 3.4 根因 4：血统传播覆盖 3/5 通道

`lineage.server.ts:54–96` 的 `propagateStale` 是既有纯函数，但只在 `agent-canvas-tools.persist`（`:4912`）、`commitStage`（`:4671`）、`sessions.service.patchCanvas`（`:186`）调用；`transactGovernedCanvasOps:75–104` 与 `sessions-canvas-node-status.service.ts:140–174` 直接 `tx.session.update` 绕过。不是「无机制」，是**接线不完整**。

### 3.5 不是根因、维持现状的部分

- 身份一致性：`buildVideoReferenceBundle` + `mergeRefsToPrompt(strategy:'verbatim')` + `first_last_frame` 与 #1047/#1052 已把 T 槽内容确定性送达；不该再上 VLM / face embedding 硬门（InstantID / PuLID / IP-Adapter / Runway 一手均表明身份靠生成时条件注入）。
- 生产「失败率 25.5%」：`GenerationRecord 7064 / failed 1432 / fallback_pending 368` 是**结果**，不是质量门根因；归 C-2c 归因观测，不在本刀加门。

---

## 4. 方案取舍（3 个，推荐 B）

| 方案 | 内容 | 优点 | 代价 / 风险 | 裁决 |
|---|---|---|---|---|
| A · 观测补丁 | 补声明率、门覆盖率、`acceptance_kind` 埋点、拦截分布指标 | 改动最小、无行为风险 | **不治本**：三个 judge 仍空证据 pass，事实仍不投影；用户明确否决「只给指标不治本」 | **驳回** |
| **B · 空证据 fail-closed + 既有写点投影 + 单一写者 ratchet（推荐）** | 改三个纯函数空输入语义；在 `applyAssetToNode` / `attachRefs` / `material.service` 的既有成功写点并入已验证事实；扩展两处服务端拥有字段白名单；从 `propose_plan.steps` 派生 acceptance；补齐 lineage 两通道 | 零新增表 / 工具 / 字段 / 钩子；同时消除 vacuous pass、事实断链、伪造面；与四家一手实践同构 | 会让存量「无声明但误传 acceptance」的调用被拒（诚实 fail-closed）；需负例 fixture 与部署后复测 | **推荐** |
| C · 上游换轨 | 升级到 `@earendil-works/pi-coding-agent@1.7.0` / pi-durable | 理论上一劳永逸 | npm 一手证实当前 1.7.0；`VENDORED.md` 明写 v1.0.0 起 `AgentHarness/Lane/drive` 整体移除、改由 experimental `pi-durable` 承接 ⇒ 本仓 0.99.2 harness 代码无法平移；且不解决数据写者 | **本刀不立项**，另开上游调研 |

**为什么 B 是最佳匹配**：它把「不可表示」放在**写入边界**（服务端单一写者 + 白名单），把「不可通过」放在**判据入口**（空证据 fail-closed），把「必须执行」交给**既有 before_tool / plan-gate / acceptance 装配面**，把「回归」交给**既有 eval + 负例 fixture**——没有一个环节需要新造轮子，也没有一个环节依赖模型自觉。

---

## 5. 推荐方案详细契约（B）

### 5.1 判据空证据契约（P0，纯函数）

`services/pi-runtime/src/tools/asset-oracle.ts`：保持 `OracleVerdict = { verdict: "pass" | "reject"; reason?; evidence? }`，**不新增 verdict 枚举、不新增字段**（避免新事件类型）：

| 函数 | 空输入现行为 | 目标行为 | reason（闭集，供回执与指标） |
|---|---|---|---|
| `judgeIdClosure` | `registeredIds=[] && referencedIds=[]` ⇒ pass | reject | `insufficient_registry`，`evidence={registered:0,referenced:0}` |
| `judgeAuthorityRef` | `authorities=[]` ⇒ pass | reject | `insufficient_authority`，`evidence={authorities:0}` |
| `judgeDurationBudget` | `rows=[]` ⇒ pass | reject | `insufficient_rows`，`evidence={rows:0}` |

**约束**：① 不改「声明即校验不强制」——`todo.ts:188–194` 无 acceptance 仍 `skip`；② 只把「已声明但证据为空」从 pass 改为 reject，零副作用路径沿用 `rejectionResult()`（`todo.ts:150–155`）+ `after_tool` patch（`tool-rejection-flag.ts:37–56`），禁抛错、禁 patch vendor；③ 正例不得回退（有登记且无孤儿、有已验收钉版权威、有完整时长与台词行仍 pass）。

### 5.2 单一写者投影契约（P1）

只改**已存在的成功写点**，字段已在 schema 中，零 migration：

| 写点 | 并入的数据（来源必须是服务端已验证事实） | 服务端 ratchet |
|---|---|---|
| `applyAssetToNode`（`agent-canvas-tools.service.ts:3603–3616`） | `assetId: input.assetId`（`:3584–3587` 已 `findFirst` 验证 UserAsset 存在）；不采用模型自报 | `SERVER_OWNED_ASSET_FIELDS` 加 `assetId`、`pinnedVersion`、`derivedFrom` |
| `attachRefs`（同文件 `:2270–2287`） | `derivedFrom`: 从连线源节点的服务端 `assetId` 派生（不是从 prompt / 标题解析） | 同上；客户端 PATCH 侧 `CLIENT_FORBIDDEN_NODE_DATA_KEYS` 同步加三键 |
| `material.service.ts:1323–1345`（图生成同型点 `:1108–1115`） | 在既有 metadata JSON 中并入 `authority`（`pinnedVersion` 从已物化的 refs/bundle 派生） | `parseMaterialMeta`（`assetContract.ts:52–60`）改为**只摘取 authority、放行既有诊断键**（可用 `.passthrough()` 后 pick），不放宽 `AssetNodeDataSchema` |

**负例**：客户端 PATCH `data:{assetId:"forged"}` 被剥除；agent 载荷携带同名键被 `stripServerOwnedAssetFields` 剥除；含 `model/chargedPoints/referenceImages` 的真实 metadata 必须解析成功且产出 authority。

### 5.3 acceptance 派生契约（P2）

- 在 `propose-plan.ts:88–96` 的既有 `overwriteTodos(...)` 调用点，从 `steps[].content/activeForm` 中**显式出现**的工具 / skill 语义派生 `acceptance.kind`（`generation | canvas_state | asset_contract`）；无显式语义 ⇒ 保持 absent，`skip` 不强制。
- **禁止**：给 `kind` 加默认值、按步骤数伪造 `canvasState.nodeCount`、从 `prompt` 派生台词字数（#815 教训；AGENTS.md 第一原则判据 3）。
- 顺带修正诚实计数：`declared` 应在解析成功后与 `kind` 同点计数，或新增 `parse_rejected` 结果标签；这是配套，不是主方案。

### 5.4 血统覆盖契约（P2）

把 `propagateStale` 的调用**收敛到单一出处**：优先移入共享 applier（两处调用方已共用 `applyCanvasActions`），并移除 `persist` / `commitStage` / `patchCanvas` 的重复调用；若拆分风险过高，退而求其次在 `transactGovernedCanvasOps` 与 `mergeNodeData` 补齐并加「每批只传播一次」的版本幂等判据。验收：`version` 每次 op 批只 +1，不存在双计。

### 5.5 生成时身份契约（已具备，钉住不新造）

把 #1047/#1052 的既有事实写成 D-1 契约：T 槽为「内容来源」、`mergeRefsToPrompt(strategy:'verbatim')` 逐字送达、身份 / 首帧 / 尾帧以具名 ref 在生成时注入、`first_last_frame` 至少 2 图；L0 只核引用与模板一致性，L1–L4 仍人工审片。不新增 VLM 硬门、不新增 face embedding（§12 一手）。

### 5.6 前置校验边界（复用，不新增）

- 模型侧：`before_tool` 已由 `plan-gate-wiring.ts:197` / `propose-gate.ts:127` / `index.ts:328` 消费；发现模型传入 `assetId/pinnedVersion/derivedFrom/authority` 时，由**既有** `stripServerOwnedAssetFields` 剥除而非新建 listener。
- 服务端侧：`transactGovernedCanvasOps` / `applyCanvasActions` 是唯一合法画布写通道（AGENTS.md「改服务端画布写必须走治理合规通道」）；所有投影在事务内完成。
- 边界：vendor 0.99.2 **无内建权限系统**；`after_tool` listener 抛错被吞（fail-open），`before_tool` 抛错转 block（fail-closed）⇒ 约束放 before / 服务端写边界，观测放 after。

---

## 6. 数据与状态变更

**本刀：零新增 Prisma model / migration / 工具 / 事件类型 / 门引擎。**

| 项 | 现状 | 目标 |
|---|---|---|
| Prisma model | master 53 model / 52 migration；`Shot` 七列、`Story` 三列已存在 | 不变；不复活 D-1 作废的「给 Shot 加列 / dialogueChars 新字段」方案 |
| 节点 data 字段 | `assetId/version/contentHash/pinnedVersion/derivedFrom/stale` 已在 `assetContract.ts:10–23` 定义 | 不变；补写者 + 白名单 |
| Material.metadata | 有真实写入但无 authority；strict parser 拒收 | 解析器放行诊断键并摘取 authority；不新增列 |
| acceptance | 只有模型自填 | 从 `propose_plan.steps` 确定性派生；不加默认值 |
| 指标 | `acceptance_total/kind_total` 等已注册 | 不改指标名；只修正计数时点与语义 |

---

## 7. 测试策略（每刀必须带负例）

1. **纯函数负例**（`asset-oracle.test.ts`）：`{registeredIds:[],referencedIds:[]}` / `{authorities:[]}` / `{rows:[]}` 三例必须由 `pass` 变 `reject`；正例不回退。
2. **属性测试**：对任意空 / 畸形 / 超长输入，断言三 judge **永不返回 pass**（对齐 `pi evals` 的 blocked 语义与 Hypothesis 的随机边界覆盖）。
3. **集成负例**（`agent-canvas-tools.asset-snapshot.test.ts`、`sessions-patch.service.test.ts`、`agent-canvas-tools.lineage.test.ts`）：伪造 assetId 被剥除；`apply_asset_to_node` 后快照 registeredIds 非空；`attach_refs` 后 referencedIds 含源 assetId；真实诊断 metadata 解析成功。
4. **零副作用**：验收失败必须 `diff.updates=[]`、`rejected:true`，且 `overwriteTodos` 未执行（沿用 `todo.acceptance-asset.test.ts` 同型）。
5. **变异自检**：把每个新断言的条件字面量改为恒 falsy，RED 必须来自完整 stdout 的 `AssertionError` / `failing tests`，不得用 `| tail` 吞退出码（§8 纪律）。
6. **生产复测**：部署后核 `build_info` 与 `date -u`；观察 `acceptance_kind` 有数据行、`getAssetContractSnapshot` 返回非空 registeredIds；在观察到之前不写「门生效」。

---

## 8. 文件级改动清单（候选；本刀不改）

| # | 文件 | 改动 | 归属刀 |
|---|---|---|---|
| 1 | `services/pi-runtime/src/tools/asset-oracle.ts` + `asset-oracle.test.ts` | 空证据 fail-closed + 负例 / 属性测试 | P0（独立小刀） |
| 2 | `apps/server/src/agent/agent-canvas-tools.service.ts`（`:188,3603–3616,2270–2287,3750–3829`） | 投影 assetId / derivedFrom；扩服务端拥有字段；保持快照只读 | P1 |
| 3 | `apps/server/src/sessions/sessions-canvas-patch.ts`（`:32–44`） | 客户端禁止键同步 | P1 |
| 4 | `packages/shared/src/canvas/assetContract.ts`（`:52–60`）+ `apps/server/src/canvas/material.service.ts`（`:1108–1115,1323–1345`） | metadata 边界解析与 authority 投影 | P1 |
| 5 | `services/pi-runtime/src/tools/propose-plan.ts`（`:88–96`）+ `todo.ts`（计数时点） | acceptance 派生与诚实计数 | P2 |
| 6 | `packages/shared/src/canvas/lineage.server.ts` + `apps/server/src/sessions/canvas-op-write.ts` / `sessions-canvas-node-status.service.ts` | 血统传播单一出处 | P2 |
| 7 | `docs/superpowers/specs/2026-11-15-creative-domain-harness-quality-gates-design.md`（附录 F） | 本文审核裁决的勘误回填 | 本刀（docs-only） |

**反 fake-0 / 反误判命令（可原样重跑）**：

```bash
REV=ba4787b066dedb1ea505bee6b3044786ae65f44e
git grep -n -E 'SERVER_OWNED_ASSET_FIELDS|CLIENT_FORBIDDEN_NODE_DATA_KEYS' ${REV} -- apps/server/src
git grep -n -E 'assetId|derivedFrom|pinnedVersion' ${REV} -- packages/shared/src/canvas/assetContract.ts
git grep -n -E 'verdict: "pass"' ${REV} -- services/pi-runtime/src/tools/asset-oracle.ts
git grep -n -E 'return \{ verdict: "pass" \}' ${REV} -- services/pi-runtime/src/tools/asset-oracle.ts
git grep -n -E 'appendCustomEntry|setActiveTools|before_tool' ${REV} -- services/pi-runtime/src/gate/plan-gate-wiring.ts
```

---

## 9. 立项分流与优先级

| 优先级 | 刀 | 落点 | 前置 |
|---|---|---|---|
| **P0** | 空证据 fail-closed | 独立小刀，spec = 本文 §5.1；plan 另写 | 无 429 依赖；先变红再变绿；零部署即可单测 |
| **P1** | 单一写者投影 + 边界解析 | 归 D-1 既有立项（附录 D.7 锚点表）的**补线**，不新建数据面刀 | P0 之后；需服务端单测 + 生产快照复测 |
| **P2** | acceptance 派生 + 血统单一出处 | 归 C-2c / 任务管理主线的既有 spec；不新建 eval runner | P1 之后；`declared/kind` 计数语义先统一 |
| **P3** | 生成时身份契约钉住 | 归 `12-01-reference-slot` / `12-02-video-text-ref-verbatim` 既有 spec | 已实现，只做契约回填与负例 |
| **不立项** | 观测补丁作为主方案 / 新质量门引擎 / VLM 硬门 / 新增 Prisma model / 升级 pi 1.7.0 换轨 | 路标 §5.3 No-Go、§19.5 冻结、本文 §4 A/C 裁决 | — |

**执行纪律**：每刀独立 `spec → plan → implementation`；合并 / 部署 / 生产取证 / 复测需**单独授权**；docs-only 勘误也停在合并前确认。

---

## 10. 验收标准与诚实边界

- [ ] §2 每条 P0 勘误有权威值与可复现命令；本文不沿用 `2eac9f51` / `63/19` / 「11 次内容缺陷」旧值。
- [ ] §5.1 三条负例由 pass 变 reject；属性测试无 pass 漏洞；正例不回退。
- [ ] §5.2 三个字段只有服务端写者；客户端 / agent 伪造被剥除；真实 metadata 解析成功。
- [ ] §5.3 acceptance 有确定性生产者，无 `kind` 默认值、无造数。
- [ ] §5.4 血统每批只传播一次；无双计。
- [ ] `pnpm verify-spec-figures --file <本文>` 与 `pnpm verify-claims` 通过；`verify-links` 留到入库 PR 的干净 checkout。
- [ ] **不宣告 ALL_PASS**：429 墙（agnes 实名）、C-2c 四 gate、judge 人工校准、`lip-sync`、成片合成 / 导出下线等欠账不受本刀影响；生产数字绑定 `ce877265` / `11:50:21Z`，随部署滚动。

---

## 11. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| fail-closed 误伤存量会话 | 已声明但无证据的旧 todo 被拒 | 只在 acceptance 已声明时启用；回执带 reason + evidence；部署前用真实记录重放求值（#815 教训） |
| 白名单扩展导致客户端合法字段被剥 | UI 展示异常 | 三键本就无合法客户端写入路径；同型测试先加负例再改白名单 |
| `parseMaterialMeta` 放行未知键可能掩盖新字段漂移 | schema 退化 | 只 pick `authority`，不放宽 `AssetNodeDataSchema`；属性测试断言未知键不进 oracle |
| 上游 1.7.0 harness 换轨 | 未来升级不可平移 | 本刀只复用 0.99.2 既有原语；升级另开调研（方案 C） |
| 工作树陈旧且 dirty | 误把用户改动当基线 | 全部取证用字面量 SHA，未触碰未提交改动 |
| 「只补指标」回潮 | 根因未除却被宣布闭环 | §4 A 方案明确驳回；§10 每条验收都指行为变化而非计数器增长 |

---

## 12. 一手来源索引（只列本轮实读）

- Pi 官方扩展文档：https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md —— `tool_call Can block`；`event.input` 改动影响真实执行且 `No re-validation is performed after your mutation`；`pi.appendEntry` 不进 LLM context；`pi.setActiveTools`；扩展拥有完整系统权限（无内建沙箱 / 权限系统）。
- Pi evals README：https://github.com/earendil-works/pi/raw/refs/heads/main/packages/evals/README.md —— `Missing telemetry remains unavailable rather than being treated as zero`；`blocked pair withholds headline lift`；`One repetition cannot establish stability`。
- npm `@earendil-works/pi-coding-agent`：https://www.npmjs.com/package/@earendil-works/pi-coding-agent —— 当前 `1.7.0`；vendored `VENDORED.md` 记 0.99.2 为 harness 存续末版，v1.0.0 起移出。
- OpenAI harness engineering：https://openai.com/index/harness-engineering/ —— `parse data structures at boundaries` / `typed SDKs` / `invariants centralized` / `minimal blocking merge gates` 前提。
- OpenAI Codex approvals：https://openai.com/index/running-codex-safely/ 、https://developers.openai.com/codex/agent-approvals-security —— 解析 / 审查失败 fail-closed；deny by default。
- Anthropic Claude Code hooks / best practices：https://code.claude.com/docs/en/hooks 、https://www.anthropic.com/engineering/claude-code-best-practices —— `PreToolUse Can block`；`The hook can deny the call, but staying silent doesn't approve it`；`If something has to happen every time, make it a hook, a deny rule, or a managed setting`；`ask Claude for evidence`。
- Anthropic evals / harness：https://www.anthropic.com/research/demystifying-evals-for-ai-agents 、https://www.anthropic.com/research/building-strong-safety-evaluations 、https://www.anthropic.com/research/effective-harnesses-for-long-running-agents —— `return "Unknown" when it doesn't have enough information`；`Fail loudly`；`only by changing the status of a passes field`；`JSON over Markdown`。
- WorkBuddy / CodeBuddy 官方文档：https://www.codebuddy.cn/docs/cli/bash-sandboxing 、https://www.workbuddy.cn/docs/cli/best-practices 、https://www.workbuddy.cn/docs/cli/env-vars —— `任何配置错误或异常都会回退到需要用户批准`；`CODEBUDDY_IS_SANDBOX`；`CODEBUDDY_SKILL_TIERS` 固定 10000 字符预算。**artifact contract 未找到一手来源**，不臆造。
- 工程模式：https://blog.janestreet.com/effective-ml-revisited/ （`Make illegal states unrepresentable`）；https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs （write model / single source of truth）；https://www.w3.org/TR/prov-o/ （`wasGeneratedBy / wasDerivedFrom`）；https://martinfowler.com/eaaDev/EventSourcing.html （all changes initiated by events）；https://hypothesis.readthedocs.io/en/latest/ （property-based tests）。
- 生成时身份：https://arxiv.org/abs/2401.07519 （InstantID）、https://arxiv.org/abs/2404.16022 （PuLID）、https://arxiv.org/abs/2308.06721 （IP-Adapter）、https://docs.runwayml.com/hc/en-us/articles/40042718905875-Creating-with-Gen-4-Image-References （`@Reference` / up to three）。**未找到一手来源**直接断言「VLM 打分作身份硬门必然失效」，本文只作跨源推论。

---

## 13. 自审记录

- 占位符扫描：无 `TBD` / `TODO` / 「待补」；所有命令与路径均给出。
- 内部一致性：§4 A 驳回观测补丁、§5.1 改判据语义、§9 P0 只做行为变化，三处不冲突；§2 A-7 与 §3.1 同一根因表述一致。
- 范围检查：聚焦「空证据 + 写者投影 + 单一写者」三条，不扩成第二份体系总纲；VLM / judge 校准 / 429 墙保持既有边界。
- 校验结果（落盘后实跑回填）：见下方执行记录。

**执行记录（2026-12-03）**：

```bash
cd /Users/4seven/workspace/pi-lnk && \
  env -u NODE_OPTIONS PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH" \
  pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-03-creative-harness-evidence-failclosed-design.md
```

实跑输出：`✓ docs/superpowers/specs/2026-12-03-creative-harness-evidence-failclosed-design.md` / `校验完成：1 篇在范围内，0 篇历史文档跳过（< 2026-09-22），0 个错误，0 个警告` / `EXIT=0`。

另：`pnpm verify-spec-figures --file docs/superpowers/specs/2026-11-15-creative-domain-harness-quality-gates-design.md`（含新增附录 F）同为 0 错 0 警 / EXIT 0；`pnpm verify-claims` 7/7 判据通过 / EXIT 0。本规格**无 Mermaid / SVG 附件**，3 张既有结构图仍在旧规格，配图索引不变。

**未做（等审阅批准后入库前补）**：`docs/README.md` 登记新 spec、索引生成器重跑（禁手改 `INDEX.md`）、`verify-links` 在干净 checkout 下的复核、docs 分支 PR + 三个 required check、合并树核验与单独授权。本文不宣告任何未闭环项 `ALL_PASS`。
