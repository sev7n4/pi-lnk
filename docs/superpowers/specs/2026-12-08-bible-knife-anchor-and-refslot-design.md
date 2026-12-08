# B-0 收口刀：anchor phrase 逐字判据收紧 + `invalid_ref_slots` 平台层根治

> 状态：**规格（待实施）** —— 2026-12-08，依据 2026-12-08 生产真实账号 UI CDP 多轮取证（14 轮次）
> 上游：`2026-12-07-longshot-default-and-ref-duty-design.md`（A/A-2）、`2026-12-07-character-bible-asset-evaluation.md`（B-0/B-1）
> 本刀目标：把 A/A-2/B-0 从「skill 文案写了」推进到「真实用户路径下可复现成立」

---

## 0. 一句话

上一刀把规则写进了 skill 文案，但**真实用户气泡下这些规则从未进入模型上下文**；即便进去了，平台层还有两处让规则无法落地的硬伤——「上游未出图 ⇒ 参考 ref 被整条丢弃 ⇒ 门禁误报『没连线』」与「被拒一次即锁死本轮 ⇒ 用户永远拿不到提议卡」。本刀修平台层这两处硬伤，并把 anchor phrase 的「逐字复制」从软判据变成可执行判据。

---

## 1. 生产证据（2026-12-08，真实账号 17279698608，生产 UI 1440×813）

### 1.1 探针口径

- 真实账号登录（手机号 + 固定验证码），真实 Chrome 1440×813 PC 视口（`Browser.setWindowBounds` browser 级修正，禁 session-scoped），真实 composer `textarea.mention-input-field` 输入 + 点 `.dock-generate-btn` 发送。
- 判据**只认服务端事实**：`AgentEvent` 事件流、`Session.canvasData`、`GenerationRecord`。截图仅作辅证。
- 用户气泡全部用**用户语言**（不含 refKey / anchor phrase / 对象引用段 / propose_generation 等 spec 术语）。示例：
  > 「帮我做一个12秒的短剧镜头，要能直接交付给客户的那种：主角是个穿米色风衣的齐耳短发女生，在老办公楼走廊里，先是背对镜头站着，然后慢慢转过身来看镜头。写实风格。」

### 1.2 观测到的四类结果

| 轮次 | 气泡 | 技能胶囊 | 结果 |
|---|---|---|---|
| U1 | 12s 交付版·室内 | 无 | duration 12，`preset.timeSegments` 0-4/4-9/9-12，`continuousTake=true` → **A 成立** |
| U3 | 12s 一镜到底·双人 | 无 | duration 12，4 段 0-5/5-8/8-10/10-12，`continuousTake=true` → **A 成立** |
| U5 | 12s 场景 | 无 | duration 12，2 段 0-6/6-12，`continuousTake=true` → **A 成立** |
| U6 | 「时长你看着办，别太短」 | 无 | duration 8，**无分段**，`continuousTake` 未置 true → **A 不成立** |
| U7 | 「就5秒吧，别拍太长」 | 无 | duration 5，无分段（5<8 不要求） → **反向样本成立**（未被长镜头默认覆盖） |
| S2 | 同 U2 | storyboard+motion-video | 建定帧图 + 连线 + 对象引用段（`I1=定帧参考：…`），但**无「保留/忽略」**；duration 6 无分段 → **A 不成立、A-2 不成立**；且 **propose 被拒 ⇒ 节点停在 draft ⇒ agent 对用户谎称「确认卡此刻挂在画布上」** |

（U2/U4 首跑为**探针失败**——侧栏未展开、消息未发出——已重跑，见 §5 证据文件。）

### 1.3 根因证据

**根因 A｜skill 根本没进上下文（决定 A 是否成立）**

- runtime 指标 `pi_runtime_skill_loads_total{skill="drama-motion-video",outcome="ok"}` 在 6 轮真实用户气泡期间**停在 3 不变**（这 3 次来自更早的 R1/R2/R3 轮次）。
- 6 轮事件流里 `load_skill` 调用数 = 0；U3/U5/U6 的 thinking 全文无任何 drama skill 痕迹。
- ⇒ A-1「交付档＝长镜头多 beat 默认」在无技能胶囊的路径下**没有生效载体**；U1/U3/U5 的合规是模型自发行为，不是文案效力。U6 的不合规正是「无载体 ⇒ 无约束」的直接后果。

**根因 B｜`invalid_ref_slots` 与事实相反（平台层）**

S2 事件链：

```
g3215 propose_generation(定帧图) → {"ok":true,"autoApproved":true,"status":"generating"}   ← 上游图开始生成，节点尚无 url
g3220 propose_generation(视频)     → invalid_ref_slots
     「I1 未在节点 ref 中找到…；本节点当前无绑定 ref，请先在画布连线」
g4387 propose_generation(视频·上游已出图后重提) → 「节点 … 本轮已提议过并已结算」
终态：video 节点 status = draft（用户拿不到提议卡）
```

代码事实（`packages/shared/src/nodeRefs.ts`）：

```ts
// 上游内容为空（stale）的引用不生成芯片
const visible = drafts.filter((draft) => !draft.stale)
```

image/video/audio ref 的 `stale` 判据是「上游节点还没有 `url`」。图片在 `generating` 期间没有 `url` ⇒ **ref 被整条丢弃** ⇒ `resolveNodeRefs` 返回空 ⇒ 槽位门禁 `validateVideoPromptSlotContract` 看到 `refs=[]` ⇒ 报「本节点当前无绑定 ref，请先在画布连线」——**而连线一直都在**（`refOrder` 里两条 edge id 齐全，`attach_refs` 返回 `ok`）。

⇒ 这不是「边 handle 口径」问题，也不是模型配错 refKey；是**stale 过滤把「有连线但上游未就绪」压成了「无绑定」**。

**根因 C｜被拒一次即锁死本轮（平台层）**

`services/pi-runtime/src/gate/propose-gate.ts` 的 latch：

```ts
// ① latch：本 turn 已结算过一次（confirmed/timeout/rejected 等一切有副作用结算）
if (store.shouldBlockRePropose(sessionId, nodeId)) { … }
```

不变量是「同一 user turn 内同一节点至多一次 propose 结算」，本意是防 2026-11-02 的老黄牛死循环。但**被门禁拒绝也算「结算」**，于是：上游出图后模型在同一轮重提被拦 ⇒ 视频节点永远停在 `draft` ⇒ 用户这一轮拿不到任何提议。

**根因 D｜虚假承诺（UX 诚实性）**

S2 最后一轮回复：

> 「视频节点已完成参考重绑（`关键帧(I1)`），**生成确认卡此刻挂在画布上**——你点确认后…就会开始出片。」

而服务端事实：propose 被 latch 拒绝，节点 `status=draft`，**没有任何确认卡**。模型没有在宣称前核验节点状态。

---

## 2. 本刀范围（三件事，逐件对应上面的根因）

### 刀 1｜anchor phrase「整串逐字复制」从软判据 → 可执行判据（对应用户要求的 ①）

**问题**：现行规则写在 `drama-motion-video` SKILL.md 的 Gate 0 软判据里（「anchor phrase 是否来自基准卡且逐 beat 逐字一致」），是自然语言提醒；上一轮 R1/R2/R3 实测出现「截断成前缀」「标点被改」，因为软判据没有可执行的判定口径。

**修法（skill + 可执行校验器，零新平台能力）**：

1. **复制契约写成可判定形式**：基准卡里 anchor phrase 必须是**一个不可拆的整串**；视频 prompt 每个 beat 必须**整串出现**（连续子串匹配，禁止截断/省略/同义改写/重排/标点替换）。
2. **新增确定性校验器** `packages/shared/src/anchorPhraseContract.ts`：
   - `extractAnchorPhrases(cardText): string[]` —— 从基准卡文本按固定标记抽出 anchor 串；
   - `checkAnchorPhraseCoverage({ cardText, prompt, segments }): { phrase, perBeat: boolean[], coveredBeats, verbatim }` —— 逐 beat 判定整串连续出现；
   - 纯函数、零 IO、零 DB，可被 skill 侧 QC 与未来平台门禁共用。
3. **QC 接线**：`drama-qc-review` SKILL.md 增加可执行步骤（读基准卡 + 读视频节点 prompt → 对每个 anchor 串做整串逐 beat 检索 → 缺失即 FAIL 并指名缺哪个 beat）。
4. **静态门禁**：`scripts/verify-drama-b-docs.ts` 扩展断言；两处关键句做**变异自检**（删句必须转红）。

**不做**：不新建 Bible 表 / CRUD / UI / 工具 / DB / migration（第一原则：吃满上游，不重复造轮子）。

### 刀 2｜`invalid_ref_slots` 平台层根治（对应用户要求的 ②）

**2.1 诊断分型（消掉「事实相反」的消息）**

`analyzeVideoPromptSlotContract` 增补「已连接但未就绪」的 refKey 集合：

- `resolveNodeRefs` 增加一个**不丢信息**的返回形态（或并行返回 `pendingRefs`）：连接存在、上游尚无产物（stale）的 ref，不进 `visible`，但进 `pending`。
- 门禁判定顺序改为：
  1. refKey 命中 `pending`（已连接、上游未就绪）⇒ 不是「未在节点 ref 中找到」，而是新 reason `ref_upstream_not_ready`，消息点名「`I1` 上游参考图尚未出图，等出图后再提议」；
  2. refKey 既不在 visible 也不在 pending ⇒ 才是真正的孤儿（`invalid_ref_slots`），消息维持「请先绑定参考或改用已绑定的 refKey」，并附**实际连线清单**（有连线时列 refKey + 上游节点 + 是否就绪；无连线时才写「本节点当前无绑定 ref，请先在画布连线」）。
- **fail-closed 不变**：上游未就绪 ⇒ 仍不允许出片（不把 stale ref 当可用 ref）。本刀只改**诊断**与**可行动性**，不放宽执行闸。

**2.2 latch 放宽（解死锁，但不破老黄牛护栏）**

- latch 语义细化：`shouldBlockRePropose` 只对**真正结算**的提议生效（`confirmed` / `timeout` / 用户已操作）；**被门禁拒绝且节点未进入 `pending_confirm`** 的 propose **不锁死本轮**，改为：
  - 同一节点同一轮**拒绝次数上限**（默认 2 次，`PI_RUNTIME_PROPOSE_REJECT_RETRY_BUDGET` 可调，kill switch 归零即退回旧行为）；
  - SSOT 在途拦截（`generating` / `fallback_pending`）**原样保留**；
  - 「已成功提议」后的 latch **原样保留**（防重复提议卡）。
- 观察指标：`pi_runtime_propose_gate_blocked_total{kind="reject_budget"}` 新增计数，命中即说明模型在重试被拒路径。
  - ⭐ kind 取值与实现对齐：`reject_budget` 是**独立第三类**（区别于 `latch`＝已结算锁死），因为二者的处置动作不同——`latch` 等用户操作，`reject_budget` 要「把拒绝原因如实告诉用户并结束本轮」。
  - `observeProposeGateBlocked(kind: string)` 接受任意 kind ⇒ **无需改动 metrics.ts**，文本导出自动出现该 label（`pi_runtime_propose_gate_blocked_total` 带 `_total` 后缀）。

**2.3 虚假承诺兜底（诚实性）**

- 门禁被拒时，返回体里带 `nodeStatus`（服务端事实）与 `pendingConfirmExists: boolean`；
- 技能侧（`drama-motion-video` / `drama-qc-review`）补一条硬纪律：**宣称「提议卡已生成/已挂上」前必须先读节点 `status`**，读到 `pending_confirm` 才可宣称，否则如实说「提议未生效，原因 X」。

### 刀 3｜skill 触发缺口（上下文工程）——**刀 3-lite 实施 + 平台自动路由登记**

- 事实：真实用户气泡下 drama skill 加载率 0/6；UI 技能选择器在未选时显示「默认由平台路由」，但平台**没有**任何自动路由实现（`load_skill` 常驻，靠模型自发调用）。
- **精化根因（2026-12-08 复核代码 + 生产取证）**：skills index **每轮都进 systemPrompt**（上游 `formatSkillsForSystemPrompt`，无截断、无 hidden drama skill），`load_skill` 也在**常驻集**（`tiering.ts` A1 名单）——所以**不是「技能没进上下文」，是「模型没匹配上」**。逐条比对真实用户气泡与 7 条 drama description：
  - 用户说的是「短剧 / 短片 / 剧情片段 / 镜头」；
  - 旧 description 的入口全是专业动作：「拆分镜 / 剧本转分镜 / 镜头表 / 把分镜变成视频 / 出动态分镜 / 做动图 / 写运镜」；
  - ⇒ **零条命中** ⇒ 模型不调 `load_skill` ⇒ A-1「交付档＝长镜头多 beat 默认」在默认路径**无生效载体**（U1/U3/U5 的合规是模型自发行为，不是文案效力）。
- **刀 3-lite（本刀实施，纯文案，零平台代码）**：把**真实用户入口词**写进 drama 三条核心 skill 的 description **头部**（模型先扫开头），并前置「先看本 skill」：
  - `drama-motion-video` 0.6.0 → 0.7.0：加「做一段短剧镜头 / 短片镜头 / 剧情片段 / 把镜头做成视频 / 交付一段视频」；
  - `drama-storyboard` 0.5.0 → 0.6.0：加「短剧 / 短片 / 剧情片段 / 镜头」；
  - `drama-script-writing` 0.3.0 → 0.4.0：加「做个短剧 / 短片 / 剧情片段」。
  - 静态门禁 `verify-drama-b-docs.ts` 新增 **description 入口词断言**（含 ≤1024 字符上限校验——超限会让 loader 直接跳过该 skill），删词即转红。
- **平台自动路由（登记，不在本刀实施）**：UI 承诺的「默认由平台路由」在 Nest 侧仍无实现（`resolveForceSkillsMulti` 只处理**用户显式选中**的胶囊）。候选方案＝在 Nest 侧加一层「用户未显式选技能 + 消息命中短剧意图 ⇒ forceSkills 挂 drama 链」（复用既有 `forceSkills` → `lane.skill()` 全链，零新工具）。
  - **不与刀 3-lite 同刀实施的理由**：静态指标回答不了「模型会不会自己匹配」（`staged-rollout-behavior-probe` 纪律），必须先看刀 3-lite 的**行为探针**结果再决定是否需要平台兜底。
  - **重触发条件**：刀 3-lite 上线后 UI CDP 探针 n≥6 的无胶囊路径 `load_skill` 调用率仍 < 50% ⇒ 启动平台自动路由评估（独立刀，含误伤面评估与 kill switch）。
- 本刀**不做**：不新建 Bible 表 / CRUD / UI / 工具 / DB / migration（第一原则：吃满上游，不重复造轮子）；不在本刀改平台路由实现。

---

## 3. 等价物检索结论（第一原则：三判据）

| 待建能力 | 等价物检索 | 结论 |
|---|---|---|
| anchor 逐字校验 | 无现成实现（`verify-drama-b-docs` 只断言文案存在；`videoPromptSlotContract` 只校验槽位合法性） | **可建纯函数**（零 IO），不新建平台能力 |
| 参考就绪状态 | `nodeRefs.ts` 的 `stale` 标记**已存在**，只是被整条丢弃 | **接线优先**：复用 `stale`，不改数据模型 |
| 参考绑定口径 | `resolveNodeRefs` 是唯一 SSOT（边 → refKey），`refOrder` 已含 edge id | **不新建**；沿用 |
| propose 重试 | `propose-gate.ts` latch + `PendingToolRegistry` + 节点 SSOT 三臂**已在位** | **改 latch 语义 + 加计数预算**，不新建第四臂 |
| skill 路由 | skills index 每轮注入（上游 `formatSkillsForSystemPrompt`，**无截断**）、`load_skill` 在**常驻集** ⇒ **注入链路无缺口，是匹配缺口**：真实用户说「短剧/短片/剧情片段」，旧 description 入口全是「拆分镜/剧本转分镜/把分镜变成视频」⇒ 零条命中 | **改 description 即可**（刀 3-lite）：把真实用户入口词写进 3 条核心 drama skill 的 description 头部 + 静态门禁锁住（含 ≤1024 字符上限校验，**超限 loader 会跳过该 skill ⇒ 静默失效**）。**不改注入链路**（改了就等于新建路由能力） |

---

## 4. 验收判据

1. **静态**：`verify-drama-b-docs` / `verify-tool-tiering` / `verify-drama-shot-duration-docs` / `verify-spec-figures` / `verify-claims` / `verify-links` 全绿；新增 anchor 校验器单测全绿；两处关键句变异自检转红、恢复转绿。
2. **单测（刀 2）**：门禁在「连线存在 + 上游未就绪」时返回 `ref_upstream_not_ready` 且消息不含「请先在画布连线」；「真孤儿」仍返回 `invalid_ref_slots`；被拒后同轮重提在预算内放行、超预算被拦；成功提议后的 latch 行为不变（老黄牛护栏回归）。
3. **生产 UI CDP（刀 1+2+3-lite，两条路径分开记账：带技能胶囊 n≥6 + 无胶囊对照组 n≥6，同批气泡）**：
   - 无 `invalid_ref_slots` 误报；上游未就绪时消息准确且可行动（`ref_upstream_not_ready` 不含「请先在画布连线」）；
   - 视频节点最终 `status=pending_confirm`（不是 `draft`）；
   - agent 对用户的最终回复**不得**宣称不存在的确认卡（判据：回复文本若含「确认卡/提议卡…挂」字样，服务端必须有对应 `pending_confirm` 节点）；
   - anchor phrase 整串逐 beat 覆盖 100%；
   - **A-2 必须有载体**（至少一条已就绪 ref）才计入分子，无载体轮次记为「无法评估」而非「失败」；
   - 对照组（不选胶囊）通过率与 `load_skill` 调用率一并记录，如实报告差异；
   - ⭐ **禁止单样本外推 100%**：结论必须带 n 与失败样本。

### 4.1 验收结果（2026-12-08 上线后复测，PR #1080 / master `a9c7579ef`）

| 验收项 | 结果 | 判定 |
|---|---|---|
| 1 静态门禁 + 变异自检 | 15 项静态门禁全绿；变异自检 6 处全咬（kind 改名 / metrics 漏打点 / 跨轮清零 / 删「拒绝不锁死」/ 归入旧语义 / 门禁码白名单） | ✅ |
| 2 单测（刀 2） | `packages/shared` 865/865、`services/pi-runtime` 2258/2258、Nest 172/172；`ref_upstream_not_ready` 分型、拒绝预算、latch 回归全绿 | ✅ |
| 3a 无 `invalid_ref_slots` 误报 | 两路径合计 **14/14** 无「请先在画布连线」谎报（基线 1 例谎报） | ✅ |
| 3b 上游未就绪消息准确可行动 | `ref_upstream_not_ready` **4/4** 命中，消息点名上游节点与 nodeId、含「不要重新连线、不要改 refKey」 | ✅ |
| 3c 视频节点终态 `pending_confirm` | 带胶囊 **4/7**、无胶囊 **3/7**（基线带胶囊 **0/6**）；未达标的轮次**均非门禁误杀**（plan 模式 / 模型自行结束 / 节点建好没提议） | ⚠️ 部分 |
| 3d 回复不得宣称不存在的确认卡 | 带胶囊 **7/7**、无胶囊 **7/7** 诚实（基线带胶囊 1/6）；判据按语义分辨否认句与方案卡，并在基线数据回归验证仍判 5/6 FAIL | ✅ |
| 3e anchor phrase 整串逐 beat 覆盖 | **严格口径（基准卡来源）本轮无载体 ⇒ 未被端到端验证**；「提示词自声明锚定短语」口径 2 例 PASS（V4、W5，各 3/3 整串命中） | ⚠️ 未验证 |
| 3f A-2 必须有载体才计入分子 | 有载体轮次 **6/6 PASS**（两路径合计），基线 0/1 | ✅ |
| 3g 对照组与 `load_skill` 调用率 | `load_skill` 两路径 **14/14**（基线 **0/16**）⇒ 刀 3-lite 生效 | ✅ |
| 3h 禁止单样本外推 | 全部结论带 n 与失败样本，遗留 4 项写入 `docs/ops/2026-12-08-drama-ux-probe-evidence.md` §4.6 | ✅ |

> 3c 与 3e 两项**未判为通过**：3c 的缺口是模型/流程侧（不是门禁侧），3e 是**验证缺口**（需构造「强制先建基准卡」的轮次再复测）。两项均已登记为后续刀，不在本刀范围内粉饰。

### 4.2 刀 3-lite 重触发条件的处置

规格 §2 登记：「若上线后**无胶囊路径** `load_skill` 调用率仍 < 50% ⇒ 启动平台自动路由评估（独立刀）」。
实测无胶囊 `load_skill` = **7/7（100%）** ⇒ **重触发条件不成立**，平台自动路由评估**不需要启动**。

---

## 5. 证据文件索引

| 文件 | 内容 |
|---|---|
| `docs/ops/2026-12-08-drama-ux-probe-runbook.md` | 本轮真实账号 UI CDP 探针口径、气泡文案、判据定义 |
| `docs/ops/2026-12-08-drama-ux-probe-evidence.md` | 14 轮次逐轮服务端事实与结论 |
