# 实施计划：B-0 收口刀（anchor 逐字判据 + `invalid_ref_slots` 平台层根治）

> 对应规格：`docs/superpowers/specs/2026-12-08-bible-knife-anchor-and-refslot-design.md`
> 纪律：先规格+计划再动手；分支开发；零 DB / 零 migration / 零新工具；本地门禁 + 变异自检 → PR → CI → 合并 → runtime-deploy → 生产取证 → UI CDP 复测。

## 阶段 0 · 前置（已完成）

- [x] 生产取证（修复前基线）：**16 轮真实账号 UI CDP**（用户语言气泡），证据写入 `docs/ops/2026-12-08-drama-ux-probe-evidence.md`
  - **无胶囊路径 n=10**（U1–U10）：A-1 8/9 可适用轮次通过（88.9%）；A-2 **0/10 有载体**（全零参考图链）；`load_skill` 调用 **0/10** ⇒ A-1 在该路径**无载体**，合规是模型自发行为而非文案效力。
  - **带胶囊路径 n=6**（S1–S6）：参数层 A-1 4/6 达标（skill 规则确实生效）；**用户拿到提议卡 0/6**（节点全 `draft`）；诚实性 1/6。
  - ⭐ 探针故障轮次**单独记账不计入 n**（FAB 双击、发送按钮不可见、Chrome 渲染器堆积 ⇒ CDP timeout，见证据 §1）。
- [x] 根因定位（四条 + 一条配套）：
  - **A** skill 正文从未进上下文 ⇒ **不是注入缺口，是匹配缺口**（真实用户说「短剧/短片/剧情片段」，旧 description 入口全是「拆分镜/剧本转分镜」⇒ 零命中）
  - **B** `nodeRefs.ts` 的 `visible = drafts.filter(d => !d.stale)`（image 的 stale＝「上游无 url」）⇒ 上游出图期间整条 ref 被丢弃 ⇒ `refs=[]` ⇒ **谎报「请先在画布连线」**（边一直都在 ⇒ **不是边 handle 口径问题**）
  - **C** 被门禁拒绝也算「结算」⇒ latch 锁死本轮 ⇒ 模型修好节点后同轮重提被拦
  - **C′** 工具结果尾部信号行劝退重提（「不要再次 propose_generation」）
  - **D** 节点 `draft` 却宣称「确认卡」

## 阶段 1 · 刀 1：anchor phrase 逐字判据（skill + 可执行校验器）

1. `packages/shared/src/anchorPhraseContract.ts`（新，纯函数）
   - `ANCHOR_MARKER`（基准卡里的固定标记）
   - `extractAnchorPhrases(cardText): string[]`
   - `checkAnchorPhraseCoverage({ cardText, prompt, segments }): AnchorCoverageReport`
   - `isVerbatimAnchor(phrase, beatText): boolean`（整串连续子串）
2. `packages/shared/src/anchorPhraseContract.test.ts`（新）——覆盖：整串命中 / 截断 / 标点漂移 / 分段缺失 / 无基准卡
3. `packages/shared/src/index.ts` 导出
4. `skills/drama-motion-video/SKILL.md`：
   - 「anchor phrase 从基准卡取」升级为**整串逐字复制契约**（含禁止截断/省略/同义改写/标点替换）
   - Gate 0 软判据补「整串逐 beat 检索」的可执行步骤
5. `skills/drama-qc-review/SKILL.md`：新增可执行检查步骤（读卡 → 读 prompt → 逐 beat 整串检索 → 缺失即 FAIL 指名缺哪个 beat）
6. `scripts/verify-drama-b-docs.ts`：扩展断言（契约关键句 + QC 步骤）
7. 门禁：六项本地静态门禁 + 新单测 + 两处关键句变异自检（删句转红 / 恢复转绿）

## 阶段 2 · 刀 2：`invalid_ref_slots` 平台层根治

### 2.1 诊断分型

1. `packages/shared/src/nodeRefs.ts`
   - 抽 `collectNodeRefDrafts(input)`（内部共用），**`resolveNodeRefs` 现有签名与行为逐字节不变**（既有调用方零改动）
   - 新增 `resolveNodeRefBindings(input): { refs: NodeRef[]; pending: PendingNodeRefBinding[] }`
     - `pending` = **已连线但上游未就绪**的 ref（含 `refKey` / `mediaType` / `label` / `sourceNodeId` / `edgeId` / `sourceNodeLabel`）
     - `pending[].refKey` 用「**全部上游就绪后**」的编号规则 ⇒ 与模型 prompt 里写的槽位号一致（避免「I1 到底是哪一个」的歧义）
2. `packages/shared/src/videoPromptSlotContract.ts`
   - `VideoSlotReason` 增 `ref_upstream_not_ready`；`VideoPromptSlotAnalysis` 增 `pendingSlots`
   - `analyzeVideoPromptSlotContract(prompt, refs, pendingRefs = [])`：`orphanSlots` = 既不在 refs 也不在 pending 的槽位 ⇒ 真孤儿才报 `invalid_ref_slots`
   - 诊断消息分型：`formatRefState(refs, pending)` 统一四类；**pending 消息不再含「请先在画布连线」**，改为「I1 已连到本节点，但上游参考尚未出图……等上游出图完成后重新 propose_generation，**不要重新连线、不要改 refKey**」
   - **fail-closed 不变**：pending 不进可用 refs
3. `apps/server/src/agent/agent-canvas-tools.service.ts`（propose 分支）：改用 `resolveNodeRefBindings`，并行传 `refs` 与 `pendingRefs` 入门禁；被拒返回体附 `nodeStatus` / `pendingConfirmExists`

### 2.2 latch 放宽（不破老黄牛护栏）+ 拒绝预算

1. `services/pi-runtime/src/gate/generation-gate.ts`
   - 新增导出 `GATE_REJECT_ERROR_CODES`（白名单：`invalid_ref_slots` / `missing_object_slot_section` / `invalid_mode_or_capability` / `invalid_prompt_preset` / `missing_prompt_preset_marker` / `invalid_time_segments` / `incompatible_preset_combination` / `ref_upstream_not_ready`）
   - `markProposed(sessionId, nodeId, { confirmed?, transient?, rejected? })`：`rejected`＝**无副作用失败**；rejects 按 turn 累计、跨轮清零
   - `shouldBlockRePropose(sessionId, nodeId, rejectBudget = 0)`：`if (rec.rejected) return (rec.rejects ?? 0) > rejectBudget; return !rec.transient;`（白名单而非黑名单 ⇒ 未登记的码保守维持旧锁死语义）
   - 新增 `rejectCount(sessionId, nodeId)`
2. `services/pi-runtime/src/gate/propose-gate.ts`
   - `ProposeGateBlockKind` 增 **`reject_budget`**（独立第三类，区别于 `latch`＝已结算锁死；处置动作不同——前者要「如实告知用户并结束本轮」）
   - `checkProposeGate` 超预算时 `kind='reject_budget'`，reason 要求「把拒绝原因如实告诉用户」
   - **结算类 latch 语义不变**（confirmed / timeout 仍锁死本轮）
3. `services/pi-runtime/src/runtime-config.ts`：`proposeRejectRetryBudget(env)` ⇒ `PI_RUNTIME_PROPOSE_REJECT_RETRY_BUDGET`（默认 2；**0 = 退回旧行为**，回滚出口）
4. `services/pi-runtime/src/index.ts`：after_tool hook 按门禁返回码分流打标——`missing_refs` ⇒ `transient`；命中 `GATE_REJECT_ERROR_CODES` ⇒ `rejected`
5. `services/pi-runtime/src/metrics.ts`：**无需改动**——`observeProposeGateBlocked(kind: string)` 接受任意 kind，文本导出自动出现 `pi_runtime_propose_gate_blocked_total{kind="reject_budget"}`
   - ⭐ 已加**接线级守门断言**（kind 改名 / 漏打点 ⇒ 必红），防将来漂移
6. `services/pi-runtime/src/tools/result-signal-listener.ts`（**配套 C′**）：信号行按「有无副作用」分流
   - 门禁拒绝（`NO_SIDE_EFFECT_REJECT_CODES`）→「⚠️[write_light] 提议未生效（门禁拒绝，无副作用）：按上面给出的原因修正节点内容后，可**再次** propose_generation；勿同参反复重提」
   - 结算类（timeout 等）⇒ 保留原终局引导「不要再次 propose_generation，结束本轮等待用户指示」
7. 单测：`reject-budget.test.ts` **15 例**（store 层 10 + gate 层 4 + metrics 接线 1）；变异自检 2 处全咬（kind 改名 ⇒ 2 例红；metrics 漏打点 ⇒ 1 例红）

### 2.3 虚假承诺兜底

1. `skills/drama-motion-video/SKILL.md` + `skills/drama-qc-review/SKILL.md`：宣称「确认卡已挂」前必须先读节点 `status`
2. 门禁被拒返回体提供 `nodeStatus` / `pendingConfirmExists`（服务端事实）⇒ 模型能如实复述
3. `services/pi-runtime/src/tools/canvas-write.ts`：通用门禁短路分支透传 `nodeStatus` / `pendingConfirmExists`，并生成诚实性提示——`pendingConfirmExists=false` 时**禁止宣称确认卡已挂上、禁止宣称已生成**

### 2.4 刀 3-lite：skill description 触发修复（根因 A）

- ⭐ 判定：skills index 每轮注入（上游 `formatSkillsForSystemPrompt`，**无截断**）、`load_skill` 在常驻集 ⇒ **不是注入缺口，是匹配缺口** ⇒ 修 description 而非改注入链路。
- 落点：3 条核心 drama skill 的 description 头部补**真实用户入口词**
  - `drama-motion-video`：「做一段短剧镜头 / 短片镜头 / 剧情片段 / 把镜头做成视频 / 交付一段视频」+「先看本 skill」
  - `drama-storyboard` / `drama-script-writing`：「短剧 / 短片 / 剧情片段 / 镜头」「做个短剧」，并把下游 skill 名写清
- 静态门禁：`scripts/verify-drama-b-docs.ts` 增 `descChecks` 段——三条 description 必须含用户入口词，且 **≤1024 字符**（超限 loader 会跳过该 skill ⇒ 静默失效）
- 重触发条件（登记在规格 §2）：若上线后**无胶囊路径** `load_skill` 调用率仍 < 50% ⇒ 启动**平台自动路由**评估（独立刀），不靠继续堆文案

## 阶段 3 · 交付与验证（**已全部完成，2026-12-08**）

1. ✅ 本地门禁全绿 + 变异自检（`packages/shared` 865/865；`services/pi-runtime` 2258/2258；Nest slot-gate+service+epoch 172/172；静态门禁 15 项全绿；变异自检 6 处全咬）
2. ✅ 分支 `fix/bible-knife` → PR **#1080**（正文含等价物检索结论表 + 生产证据 + 变异自检记录）
3. ✅ CI 全绿（4 job，含 `pnpm test` 全量）→ squash 合并 master = **`a9c7579ef`**
4. ✅ 手工派发 `runtime-deploy.yml`（tag=`a9c7579ef`）→ 审批 `production-runtime` → 流水线 success
   （`deploy.yml` api+web 同批上线；期间 CVM 出网抖动致 `npm install editly` 耗时 2998s vs 平常 204s —— **基础设施问题，与本刀无关**，最终 success）
5. ✅ 生产取证：**api 侧 16/16**、**runtime 侧 32/32**（对镜像内真实 dist 产物 `import` 执行断言）；三重版本锚一致（helm tag / pod image+imageID / healthz version 全为 `a9c7579ef`）；env 精确值 `PI_RUNTIME_PROPOSE_REJECT_RETRY_BUDGET=2`
6. ✅ **UI CDP 复测**：带胶囊 **n=7**（V1–V7）+ 无胶囊 **n=7**（W1–W7）＝ **同批 7 个气泡 × 2 路径**（与修复前基线逐字相同），两条路径**分开记账**，A-2 **必须有载体**才计入分子，反向样本保留
7. ✅ 证据写入 `docs/ops/2026-12-08-drama-ux-probe-evidence.md` §4（含逐轮表 + 前后对比 + 生产原文 + 遗留项）

### 3.1 复测结论（先给 n，不外推）

| 指标 | 修复前 | 修复后 |
|---|---|---|
| 带胶囊 · 用户拿到视频提议卡 | 0/6 | **4/7** |
| 带胶囊 · 诚实性 | 1/6 | **7/7** |
| 带胶囊 · A-2（有载体轮次） | 0/1 | **6/6 PASS** |
| 两路径 · 刀 2 不谎报没连线 | 4/5 | **14/14** |
| 两路径 · 刀 2 pending 口径准确 | 从未触发 | **4/4** |
| 两路径 · 刀 2-C′ 信号行劝可重提 | 0/5 | **4/4** |
| 两路径 · 刀 2 同轮重提不锁死 | 1/5 | **5/5** |
| 两路径 · `load_skill` 调用率 | **0/16** | **14/14** |

⚠️ **未闭环项（已写入证据 §4.6）**：① 刀 1 严格口径（基准卡→anchor 整串）本轮**无载体**（agent 未建基准卡），未被端到端验证；② skill 真正生效后「先静帧→用户确认」两步流程在 3/14 轮表现为 plan 模式待拍板（体验双刃剑，非本刀引入）；③ W4/W6/V6 三类「用户没拿到产出」属模型行为而非门禁误杀；④ 无胶囊 A-1 4/5（n 小，不下结论）。

### 3.2 刀 3-lite 的重触发条件：已解除

规格 §2 登记的重触发条件是「若上线后**无胶囊路径** `load_skill` 调用率仍 < 50% ⇒ 启动平台自动路由评估」。
实测**无胶囊路径 `load_skill` = 7/7（100%）** ⇒ **重触发条件不成立，本刀不再依赖「平台自动路由」评估**。
（附带结论：skill 真正进上下文后，其既有的两步工作流也随之生效 ⇒ 下一刀要处理的是「交付档能否一轮直出」的产品裁决，而不是继续堆文案。）

## 风险与回退

| 风险 | 处置 |
|---|---|
| latch 放宽引入老黄牛死循环 | 拒绝次数预算（默认 2）+ kill switch 归零即退回旧行为 + SSOT 在途拦截不变 |
| 门禁新 reason 影响既有拦截统计 | 保留 `invalid_ref_slots` 语义给真孤儿；新 reason 单独计数 |
| anchor 校验器被当成质量评分 | 纯判定「整串是否逐 beat 出现」，不做画质/语义评分 |
| 信号行改口导致模型反复重提 | 拒绝预算 2 次/轮封顶；超预算 `reject_budget` 拦 + 要求如实告知用户 |
| description 改写引入 skill 误触发 | 入口词限定在「短剧/短片/剧情片段」等强场景词；静态门禁锁 ≤1024 字符上限 |
| 回滚 | `PI_RUNTIME_PROPOSE_REJECT_RETRY_BUDGET=0` 即退回旧 latch 语义；新 reason 仅在真孤儿时才是 `invalid_ref_slots` |
