# 生成失败诊断保真 —— prompt 超长被误译为「参数不支持」的修复

> 状态：评审通过（2026-12-22，修正修复②落点）· 待实施
> 起因：生产会话 `cmxyed08l0pvnma01boqpf5sv`（`/workflow/...`），6 张图五轮 40 次全失败，
> 上游真因是 `prompt exceeds 10000 characters`，agent 却始终收到「生成参数不被该模型支持（如一次只能生成 1 张）」。
> 用户裁决：先出规格（本单）；2026-12-22 用户已授权「评审后开 PR—盯 CI—合并—部署—生产取证—复测」全链路。
> 立项前现场取证：只读 SSH 进 `lnkpi-api` 容器查 `lnkpi.db`（未改任何生产数据）。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 诊断信息从上游到 agent 的四段链路与两处断裂点 | §1 | 定位修复落点，验收判据 D-3/D-4 的锚点 |
| 图 2 | 内嵌 Mermaid | 分类优先级决策树（新增 prompt 超长专属分支） | §4.2 | 判据 D-1/D-2 的优先级验收基准 |

## 1. 目标与完成定义

修复「**错误信号在产品层被掉包**」——上游返回的真实原因，在抵达 agent 之前被替换成一句与真因无关的通用文案，导致 agent 在错误方向上连续五轮调参（2K→1K、16:9→1:1、场景预设、换模型、删节点重建），40 次全败。

**完成定义**（判据 D-1…D-7 全绿）：

- 上游 `prompt exceeds N characters` 类错误，产生**专属、可操作**的中文文案（指向「精简 prompt」），不再冒用「一次只能生成 1 张」。
- 「让 Agent 诊断」按钮预填文本里能看到**脱敏后的真实错误片段**（`providerSnippet`），不再只看到翻译后的一句话。
- 既有错误分类（欠费 / 限流 / 超时 / `n must be 1` / 关键帧）行为逐字不变。

见 图 1：两处红色断裂就是本单的全部修复面。

```mermaid
flowchart TD
    A["上游 400: prompt exceeds 10000 characters"] --> B["studio.service 落库: errorRaw + errorCode + userMessage"]
    B --> C["分类层: mapMessageToErrorCode"]
    C --> D["翻译层: translateUpstreamFailure"]
    D -->|"断裂① 通用 invalid_input 文案"| E["诊断按钮预填: 只有 userMessage"]
    B -.->|"断裂② providerSnippet 三处接线未消费"| E
    E --> F["agent 五轮调参全败"]
    D -->|"修复① 专属 prompt 文案"| G["精准指向精简 prompt"]
    B -.->|"修复② 接通已有 providerSnippet"| G
```

**图 1 · 诊断信息从上游到 agent 的四段链路，标出「分类/翻译掉包」与「providerSnippet 未接通」两处断裂及对应修复。**

## 2. 范围

### 2.1 本单做

1. **修复①·文案专属化**：在 `packages/shared/src/generationDiagnostics.ts` 的 `translateUpstreamFailure` 中，新增「prompt 超长」字面量识别 + 专属中文文案，**排在通用 `invalid_input` 文案之前**。
2. **修复②·errorRaw 透传**：让「让 Agent 诊断」按钮预填文本携带脱敏后的 `providerSnippet` 片段。**关键事实**：`getGenerationDiagnostic`（`studio.service.ts:1084`）已把 `GenerationRecord.metadata.errorRaw` 经 `redactProviderSnippet` 脱敏后作为 `providerSnippet` 返回，`GenerationDiagnostic` 契约已含该字段，前端抽屉也已显示它——**脱敏已就位，本单只补三处接线**（info 类型 + 调用点 + provide 回调），零新增脱敏实现、零新增 API。

### 2.2 本单明确不做

- ⛔ **不改 `ErrorCode` 枚举、不改 `mapMessageToErrorCode` 的归类**：本例 `errorCode=invalid_input` 分类本身正确（确属参数类 4xx），错的是文案。**不复用 `context_overflow`**（见 §4.1 E-3：其 retry_hint 是「对话上下文超窗，请开启新对话」，生图 prompt 超长复用会制造第二次误导）。
- ⛔ **不改 `providerError.ts` 的 `PROVIDER_ERROR_PATTERNS`**：上游字面识别正则族不改，避免波及三套分类器（生图 / 对话 / pi-runtime 信号）。
- ⛔ **不碰服务端生成失败回注路径（`GenerationRecoveryService` / `emitGenerationFailure`）**：该服务 feature flag `GENERATION_RECOVERY_ENABLED` 默认 off；发射点只在 `waitVideoGeneration`（视频）失败终态且只读 `CanvasAction.errorMessage`、不读 `metadata.errorRaw`；本次生产会话是**图片**生成，根本不经过这条路径。把判据挂在这里会 vacuous 通过却不覆盖真因（评审修正点）。
- ⛔ **不在上游模型侧做 prompt 截断**：改 prompt 内容是创作语义，交回用户决定；本单只保证「错误信息如实可达」。
- ⛔ **不改提示词规则（prompt-registry）**：不新增 `GEN_TOOLS_RULES` 条款；agent 的纠错能力靠拿到真因，不靠背更多规则。
- ⛔ **不动生成 / 退款 / 积分流转**：纯诊断信息面，零业务行为变更。

## 3. 现场取证（本单判据的事实来源）

| 证据 | 内容 |
|---|---|
| 上游真因 | 40 条 `GenerationRecord.metadata.errorRaw` 全为 `Image API 400: {"error":{"message":"prompt exceeds 10000 characters (...)","type":"invalid_request","code":"invalid_request"}}` |
| prompt 长度 | 失败节点 `prompt` 12112–12215 字符；同会话成功记录 `prompt` 仅 13 字符 |
| 掉包点 | `errorCode=invalid_input` + `userMessage=生成参数不被该模型支持（如一次只能生成 1 张），请按模型限制调整后重试` |
| agent 实际输入 | 两条注入消息：`生成参数不被该模型支持…` / `生成失败了（原因：…错误码：invalid_input），帮我诊断并给下一步建议`——均无 `errorRaw`；后者正是 `CanvasPage.vue:5616` 诊断按钮预填文本 |
| 透传现状 | `getGenerationDiagnostic`（`studio.service.ts:1084`）已返回 `providerSnippet: redactProviderSnippet(errRaw)`；`GenerationDiagnostic` 契约已含该字段；前端抽屉 `MediaInspectorDrawer.vue:259` 已显示——仅「让 Agent 诊断」按钮三处接线未消费 |
| 已有先例 | 2026-12-03 `keyframe mode cannot set aspect_ratio`：同一 `invalid_input` 族，靠专属文案分支修复（现 `generationDiagnostics.ts:191-197`）|

## 4. 规范与判据

### 4.1 等价物检索（吃满上游三关）

| # | 检索项 | 结论 | 取证 |
|---|---|---|---|
| E-1 | 上游 pi 是否有「prompt 字符数超限」识别 | ⚠️ **有但是 token 溢出语义，不可直接复用** | `vendor/earendil-works/pi/packages/ai/src/utils/overflow.ts:38-58`：`/prompt (?:is )?too long/` `/prompt exceeds max length/` `/maximum prompt length is \d+/` 等——均为 **LLM token 上下文溢出**，产出的是 compaction 提示；本例是**生图 API 字符数上限**，是不同对象 |
| E-2 | 本仓是否已有「错误专属文案」机制 | ✅ **存在且唯一，直接复用** | `generationDiagnostics.ts:191-197` keyframe 分支：同属 `invalid_input` 族，专属文案排在通用文案前，已有生产验证 |
| E-3 | 是否可复用 `context_overflow` 分类 | ❌ **不可** | `pi-events.ts:428-429` 其 `retry_hint` = 「本轮上下文超出模型窗口，请开启新对话或精简素材后重试」——指向对话上下文，生图 prompt 超长复用会二次误导 |
| E-4 | 是否已有脱敏透传通道 | ✅ **存在且已接好服务端半程** | `redactProviderSnippet(raw, maxLen=2048)`（`generationDiagnostics.ts:58`）已接 `getGenerationDiagnostic`（`studio.service.ts:1084`）的 `providerSnippet` 返回；`GenerationDiagnostic` 契约已含该字段，前端抽屉 `MediaInspectorDrawer.vue:259` 已显示。缺的只是「让 Agent 诊断」按钮的 info 类型（无该字段）+ 调用点未传 + provide 回调未拼——**纯三处接线，零新增实现** |
| E-5 | `errorRaw` 是否已落库 | ✅ **已落** | `studio.service.ts:376` `errorRaw: errMsg.slice(0, 8000)` 写入 `GenerationRecord.metadata`；生产 40 条记录实证存在 |
| E-6 | 上游是否已有分类正则族可挂 | ⚠️ **有字面相近但语义不符** | `providerError.ts:34` `context_overflow: /context length\|maximum context\|token.*exceed/` 不匹配 `prompt exceeds … characters`（措辞是 characters 非 token）⇒ 不改正则族，走 E-2 文案分支 |
| E-7 | 是否可让 agent 查官方文档解决 | ❌ **不可（上一轮结论的实证）** | 官方文档只说「上限多少」，不能告诉 agent「本次调用实际返回了什么」；真因在 `errorRaw`，不在模型能力文档 |

**第一原则声明**：本单不新增判据字段、不新增数据面、不造数自报；全部落在既有结构化数据面（`GenerationRecord.metadata.errorRaw` → 已脱敏的 `providerSnippet`）与既有文案机制（`translateUpstreamFailure` 专属分支）上，是纯接线修复。

### 4.2 分类与文案优先级（见 图 2）

```mermaid
flowchart TD
    A["translateUpstreamFailure 输入: 上游错误原文"] --> B{"命中 prompt exceeds N characters?"}
    B -->|"是"| C["专属文案: 提示词过长，请精简 prompt"]
    B -->|"否"| D{"命中 keyframe mode cannot set?"}
    D -->|"是"| E["关键帧画幅文案（既有）"]
    D -->|"否"| F{"命中 invalid_input 族?"}
    F -->|"是"| G["通用参数文案（既有）"]
    F -->|"否"| H["返回 undefined 回落"]
```

**图 2 · 专属文案分支必须排在通用 `invalid_input` 之前，与 2026-12-03 关键帧修复同构；未命中保持原行为。**

| 优先级 | 字面量 | 文案归属 | 状态 |
|---|---|---|---|
| 1 | `prompt exceeds \d+ characters` | 新专属文案（指向精简 prompt） | 本单新增 |
| 2 | `keyframe mode cannot set …` | 关键帧画幅文案 | 既有，不动 |
| 3 | `invalid_request` / `n must be 1` / … | 通用参数文案 | 既有，不动 |

### 4.3 判据清单

| ID | 判据 | 咬在哪条真实代码路径 | 变异自检（改回缺陷形态后必红） |
|---|---|---|---|
| D-1 | `prompt exceeds 10000 characters` 生产原文 → `translateUpstreamFailure` 返回含「精简 / prompt / 过长」的文案，且**不含**「一次只能生成」 | `generationDiagnostics.ts` 新专属分支 | 删掉新分支 ⇒ 回落通用文案 ⇒ 命中「一次只能生成」⇒ 红 |
| D-2 | 该原文 `mapMessageToErrorCode` 仍为 `invalid_input`（分类不改） | `generationDiagnostics.ts:150` | 若误改成 `context_overflow` ⇒ 红 |
| D-3 | 既有 `n must be 1` 原文 → 文案仍为通用参数文案，逐字不变 | `generationDiagnostics.ts:202-204` | 新分支正则过宽吃掉 `n must be 1` ⇒ 红 |
| D-4 | 既有 `keyframe mode cannot set aspect_ratio` 原文 → 文案仍为关键帧文案，逐字不变 | `generationDiagnostics.ts:191-197` | 新分支排到 keyframe 之前且误命中 ⇒ 红 |
| D-5 | 「让 Agent 诊断」预填文本含脱敏后 `providerSnippet` 片段；`Bearer`/`sk-`/邮箱/手机号被 `redactProviderSnippet` 遮蔽（脱敏在服务端既有半程，回归保护） | `canvasNodeActions.ts` info 类型 + `MediaInspectorDrawer.vue:700` 调用点 + `CanvasPage.vue:5612` provide 回调三处接线 | 任一接线不传 ⇒ 预填文本不含原文 ⇒ 红 |
| D-6 | `providerSnippet` 缺失/null 时预填文本退化为原行为（不新增空 `providerSnippet=` 段） | 三处接线中 provide 回调的条件拼接分支 | 无 snippet 时输出空段 ⇒ 红 |
| D-7 | 全量 `tsc --noEmit`（shared/server/web）+ vitest 无新增失败 | CI | — |

> ⚠️ **判据纪律**：vitest 只转译不类型检查，「测试全绿」≠「可构建」，提交前必须补 `tsc --noEmit`（shared/server/web 各一次）——本仓已有 PR #1134 首跑 CI 红的教训。

## 5. 实施要点（供计划阶段拆解）

1. **修复①落点**：`packages/shared/src/generationDiagnostics.ts` 的 `translateUpstreamFailure`，在 keyframe 分支**之前**插入新分支；正则用 `/prompt exceeds \d+ characters/i`；专属文案建议：「生成提示词超过模型上限（N 字符），请精简 prompt 后重试；与分辨率、画幅、张数无关。」（末句刻意堵死 agent 的调参方向）。
2. **修复②落点（服务端回注）——本单明确不做**：`GenerationRecoveryService` 默认 off、`emitGenerationFailure` 只覆盖视频且只读 `CanvasAction.errorMessage`，本次图片生成不经过；不为其新增 `errorRaw` 字段（会制造 vacuous 判据）。
3. **修复②落点（前端诊断按钮）——唯一真实落点，三处接线**：
   - `apps/web/src/composables/canvasNodeActions.ts:49-54`：`CanvasNodeAgentDiagnoseFn` 的 info 类型加 `providerSnippet?: string | null`。
   - `apps/web/src/components/media/MediaInspectorDrawer.vue:700-705`：调用点传 `providerSnippet: providerSnippet`（已有 computed，259 行）。
   - `apps/web/src/pages/CanvasPage.vue:5612-5617`：provide 回调在 `text` 后条件拼接脱敏片段（如 `（上游原文：${info.providerSnippet}）`），null/空时退化为原文本。
   - ⚠️ `providerSnippet` 已是服务端脱敏产物，前端**不得再自行脱敏**（避免二次处理失真）；本单零新增脱敏实现、零新增 API。
4. **零回归**：`ErrorCode` 枚举、`providerError.ts` 正则族、退款 / 积分流转、`prompt-registry` 规则一律不动。

## 6. 验收方式

- 本地：判据 D-1…D-7（含变异自检脚本，改回缺陷形态后目标判据必红）。
- 生产取证（**已授权**）：部署后用同一会话 fixture 重放一次 `prompt exceeds` 错误，断言注入 agent 的诊断消息含专属文案 + `providerSnippet` 片段；对照部署前基线（2 FAIL）→ 部署后全 PASS 才是真翻转证据。前端部分用生产 bundle 取证（新文案字面量 + 诊断按钮新字段）。
- 复核：不新增 observer 注入契约键（冻结注入契约 G3 棘轮），复用既有 `handleEvent` 键合成事件。
- 部署范围：本单只改 `apps/web` + `packages/shared` ⇒ 触发 `deploy.yml`（api + web），**不碰 pi-runtime**，无需 `runtime-deploy.yml`。

## 7. 已知边界与非目标

- 本单不保证 agent「一定一次改对」——它保证 agent **拿到真因**；是否据此精简 prompt 属推理层，不在本单承诺范围。
- 上游 agnes-image 的 10000 字符上限是**模型侧契约**，本单不内置该数字为校验常量（避免模型升级后硬编码失效）；提示词规则里的「按模型限制调整」保持通用表述。
- 若未来出现更多「同 `invalid_input` 族但文案不同」的错误，沿用本单 §4.2 的专属分支模式，不新增错误码。

## 8. 评审记录（2026-12-22）

| # | 评审发现 | 处置 |
|---|---|---|
| R-1 | 原 §5.2 把「服务端回注」列为修复②落点 A，但 `GenerationRecoveryService` flag 默认 off、`emitGenerationFailure` 只覆盖视频且只读 `CanvasAction.errorMessage`——本次图片生成不经过，判据 vacuous | §2.2 明确不碰该路径；§5 改为只做前端三处接线；D-5/D-6 改咬前端真实路径 |
| R-2 | 原假设「前端契约可能未带 errorRaw，需另开 API」，实测 `getGenerationDiagnostic:1084` 已返回脱敏 `providerSnippet`、契约已含字段、抽屉已显示 | §2.1/§4.1 E-4/§5 更新为「脱敏已就位，纯三处接线，零新增 API」；D-5 明确脱敏是服务端既有半程、前端不再脱敏 |
