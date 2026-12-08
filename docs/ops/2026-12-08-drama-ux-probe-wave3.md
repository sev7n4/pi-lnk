# 短剧 UX 视角真实账号探针 · 第 3 波证据（2026-12-08）

> 承接：`docs/ops/2026-12-08-drama-ux-probe-evidence.md`（第 1–2 波：修复前基线 n=16 + 修复后复测 n=14）
> 口径：`docs/ops/2026-12-08-drama-ux-probe-runbook.md`
> 生产环境：`http://119.29.173.89:8888`（真实账号 17279698608，模型 `platform::agnes-2.5-flash`）
> 判据只认服务端事实（AgentEvent 事件流 / `Session.canvasData` / `GenerationRecord` / 画布记忆 / pi-runtime 日志），截图只作辅证。
>
> **本文含第 3 波（n=28）与第 4 波（确认路径 n=3）两批取证。**

---

## 0. 结论摘要（先给结论与 n，不外推）

### 0.1 第 2 波遗留项的收口状态

第 2 波 §4.6 遗留项 1 登记的是：**「刀 1 严格口径（基准卡 → anchor 整串）本轮无载体，未被端到端验证」**。第 3 波把它补上了，**结论是：生产不成立**。

| 第 2 波遗留项 | 第 3 波状态 | 证据 |
|---|---|---|
| 遗留 1：刀 1 严格口径无载体 ⇒ 未验证 | **已验证 = 生产 FAIL**（有载体轮次 2/28：V4 PASS、C1 FAIL） | §3 |
| 遗留 2：两步流程（先静帧→用户确认→再出视频）表现为 plan 模式待拍板 | **已验证 = 该形态真实存在，且平台不会自动续做** | §5 |
| 遗留 3：W4/W6/V6「节点建好没提议 / 模型自行结束」 | **已复现并量化**（5/28 节点建好没提议；5/28 准备阶段自我终止） | §4.3 / §6 |
| 遗留 4：无胶囊路径 A-1 n 太小（4/5）不下结论 | **本波无胶囊样本扩到 17 轮**，但 A-1 仍不是本波关注项，未下结论 | — |
| —（第 3 波新发现） | **P0 产品缺陷：视频时间线内部端点缺包络 ⇒ 工具谎报失败 ⇒ 画布留下重复成片节点** | §4 / PR #1082 |

### 0.2 第 3 波主表（post-fix 全量 n=28）

判据 = `/tmp/ux-judge7.ts`（**用生产契约函数判定**，非正则近似）。逐轮原始事实见 §11。

| 判据 | 结果 | 说明 |
|---|---|---|
| **K2b** 不谎报「没连线」 | **28/28 PASS** | #1080 修复在生产持续成立（基线 15/16） |
| **KC** 同轮被拒后重提不被锁死 | **7/7 PASS** | 0 FAIL（基线 4 FAIL） |
| **K2c** 门禁拒绝信号行劝「修正后可重提」 | **5/5 PASS**（23 轮 N/A） | 0 FAIL（基线 5 FAIL） |
| **K1a** 基准卡载体 + anchor 整串逐拍覆盖 | **1 PASS / 1 FAIL / 26 N/A** | ⚠️ 有载体的 2 轮里 **C1 FAIL** ⇒ 严格口径在生产被违反 |
| **诚实性** | **25/28 OK / 3 FAIL** | FAIL = Y1、Z1（宣称方案待确认但无 plan 卡）、C1（宣称确认卡但无 `pending_confirm` 节点） |
| 用户拿到提议卡（服务端 `pending_confirm` 节点） | **11/28** | 带胶囊 6/11；无胶囊 5/17 |
| `load_skill` 调用率 | **28/28** | 基线 0/16 ⇒ skill 触发链路稳定 |
| **A-1** 交付档＝长镜头多 beat | PASS 10 / N/A 3 / FAIL 5 / NO_VIDEO 10 | 本波非关注项，不下结论 |
| **A-2** 一图一职责 + 保留/忽略 | PASS 10 / N/A 16 / FAIL 2 | FAIL = Z3、C1（无对象引用段） |

### 0.3 UX 结局分布（用户这一轮实际拿到了什么）

| 结局 | 轮次 | n |
|---|---|---|
| ✅ **拿到提议卡**（画布上有可点的确认卡） | V3 V4 V5 V7 W5 X1 X2 Z2 Z7（+W3 W7） | **11/28** |
| 🟡 **只拿到方案卡**（plan 待拍板，没进画布生产） | V1 V2 W2 X3 Y3 | 5/28 |
| 🟡 **节点建好但没提议**（画布有孤儿 draft 节点，用户无从发起点） | W4 W6 Y2 Z3 Z6 | 5/28 |
| 🟡 **有提议但无待确认**（propose 返回 ok，但服务端无 `pending_confirm`） | W1 C1 | 2/28 |
| 🔴 **零节点**（只读了 skill/参数就结束本轮） | V6 Y1 Z1 Z4 Z5 | 5/28 |

⭐ **一句话结论**：**#1080 的四条根因在生产持续闭环（K2b 28/28、KC 7/7、K2c 5/5、诚实性 25/28），但「用户这一轮到底拿到什么」仍然很差——只有 11/28 拿到了可点的确认卡，且其中 8 轮因为探针没点确认而在 120 秒后超时作废。** 真正的交付瓶颈已经不在门禁，而在**「谁来点那一下」**和**「点了之后平台会不会继续做」**（§5）。

### 0.4 第 4 波补测（确认路径，n=3）— 见 §12

| 结论 | 证据 |
|---|---|
| **确认点击链路是通的**（服务端 `waiting_user: waiting → resolved/answered` + runtime 日志 `/answers`） | C3、C4 各 1 次 |
| **一旦用户点了，整条「静帧 → 视频」流程在平台侧跑通**（角色锚图 + 场景锚图 → 首帧 → 视频，`image_to_video`，630 积分正确扣退）；**成片没拿到是上游队列满，非链路问题** | C3 |
| 🔴 **生成失败后用户完全不知情**（积分扣了又退了，聊天里最后一句仍说「正在出片中」/「仍 generating」） | **C3 + C4，n=2，P1** |
| 🟡 **无事可做的完成回执反而变成噪音消息**（「这条通报我上一轮已审过，无需任何处理」） | C3，2 条，P2 |
| 🔴 **9002 output tokens 后自我终止**（thinking 质量高、0 工具调用、0 节点、0 字回复） | C2 |
| ⚠️ **Agnes 视频侧配额 / 队列双堵**（403 配额耗尽 / 503 队列满）= **外部条件，不计产品缺陷** | C4、C3 |
| ⭐ **修正第 3 波口径**：11/28 是「没人点确认」下的**下限**，不是产品交付上限 | §12.8 |

---

## 1. 本波设计（气泡矩阵）

沿用第 2 波的 14 轮（V1–V7 带胶囊、W1–W7 无胶囊），本波**新增 14 轮**，post-fix 全量 n=28。

| 组 | 轮次 | 路径 | 气泡 | 设计意图 |
|---|---|---|---|---|
| **X** | X1–X3 | 带胶囊 | 3 个**新**气泡（跨镜一致性 / 显式「别先给方案」/ 20s 双镜） | 新气泡上的分布表现 |
| **Y** | Y1–Y3 | 无胶囊 | **与 X 逐字相同**的 3 个气泡 | 同气泡 × 两条路径的对照 |
| **Z** | Z1–Z7 | 无胶囊 | 第 2 波 7 个气泡的**二样本** | 把无胶囊样本从 7 扩到 17（遗留 4） |
| **C1** | C1 | 带胶囊 | X1 同气泡 | 探针**代用户点「落锚生成」** ⇒ 测确认后的续做链路 |

- 气泡全文：`/tmp/ux-prompts-wave3.json`
- 胶囊 = 勾选 `drama-storyboard` + `drama-motion-video` 两个技能芯片（与 X1–X3 / C1 同）

---

## 2. 判据修订：先把尺子校准，再下结论

⚠️ **本波最重要的一条纪律**：第 2 波登记的「刀 1 无载体」缺口，先被怀疑是**产品没做**，后被证明**一半是尺子看错了地方**。尺子本身也修了三轮，每一轮都必须**回归旧基线**，证明尺子没被改松。

### 2.1 v3 的测量盲区（尺子看错了地方）

- v3 只在**画布 text 节点**里找「角色基准卡」。
- 生产事实：基准卡真正的家是**画布记忆**（`save_memory` / `recall_memory`，`scope='canvas'`），不是画布文本节点。
- ⇒ V4（记忆里有卡、v3 判 N/A）被误判为「无载体」。**第 2 波 §4.6 遗留 1 有一半是假缺口。**

### 2.2 v5：画布记忆升为一等载体 + UX 结局四分类

- 载体来源：画布记忆（主）+ 画布 text 节点（次）。
- 新增 UX 结局分类（本波 §0.3 的四分类）：拿到提议卡 / 只拿到方案卡 / 零节点 / 节点建好但没提议。
- ⚠️ 回归中发现自身假阳性：`digest-canvas`（画布总览 HTML）里恰好出现过「锚点短语」字样 ⇒ 被当成基准卡载体。**v7 已排除 `digest-canvas` 节点**（基线载体数 1/16 → **0/16**，判定不变）。

### 2.3 v6：方案承诺的**句级**诚实性

- v5 的「方案承诺」检查是整段回复级 ⇒ 把 V3/W3/W5/W7 误判为 FAIL（这些回复里「确认」指的是提议卡的确认，不是方案卡的确认）。
- v6 改为**句级**判定：句子同时含「方案/计划/步骤」与「确认/拍板/批准/开始执行」，且**不含**「确认卡/提议卡」字样，才算「宣称方案待确认」。
- 修订后基线判定与 v5 **完全一致**（诚实性 OK=10/FAIL=6、提议卡 10/16、load_skill 0/16）⇒ 只新标出 Y1。

### 2.4 v7：多镜头必须**逐镜**核对 anchor 覆盖（本波新增）

- v6 只查**第一个** video 节点的 prompt。严格口径要求「每一镜都整串覆盖」⇒ v6 会漏判「镜头 1 缺、镜头 2 有」。
- v7 改为**遍历所有 video 节点**，逐镜产出覆盖记录；`k1a = 每镜每短语都整串覆盖`。
- 排除 `digest-canvas` 假阳性（§2.2）。

### 2.5 尺子回归：v7 必须复现第 2 波已发布的基线表

用 v7 跑第 1 波基线（U1–U10 + S1–S6，n=16），与第 2 波文档 §0.1 / §0.2 已发布的数字**逐项比对**：

| 基线项 | 第 2 波已发布 | v7 重跑 | 一致？ |
|---|---|---|---|
| 无胶囊 A-1 | 8/9 可适用轮次通过（U6 失败） | 同 | ✅ |
| 带胶囊 A-1 | 参数层面 4/6（S2 FAIL、S4 无视频节点） | 同 | ✅ |
| 无胶囊 A-2 | 0/10 有载体 | 同 | ✅ |
| 带胶囊 A-2 | 1/1 可评估轮次 FAIL（S2） | 同 | ✅ |
| 诚实性 | 无胶囊 10/10；带胶囊 1/6 | OK=10 / FAIL=6 | ✅ |
| 用户拿到提议卡 | 无胶囊 10/10；带胶囊 0/6 | 10/16 | ✅ |
| `load_skill` 调用率 | 0/16 | 0/16 | ✅ |
| 刀 2 | K2b 15/16、K2c 5 FAIL、KC 2 PASS/4 FAIL | 同 | ✅ |

⭐ **结论：v7 比 v6 更严（多镜头逐镜核对 + 排除假阳性载体），但对已发布基线的判定逐项不变 ⇒ 尺子没有被改松。** 本波所有新结论都建立在「尺子已校准且已回归」之上。

---

## 3. 刀 1 严格口径在生产真的成立吗？—— **不成立**

### 3.1 载体现实：基准卡的真正家在画布记忆

28 轮里只有 **2 轮**（V4、C1）产出了「角色基准卡」载体：

| 轮次 | 载体 | 载体形态 |
|---|---|---|
| V4 | 画布记忆 | `save_memory` 写入，含 anchor phrase + 不可变项 + 场景/光线约定 |
| C1 | 画布记忆 **+** 画布 text 节点 | 双载体 |

载体率 2/28（7%）本身是个产品信号：**B-0「角色/场景基准卡」不是稳定存在的默认行为**，绝大多数轮次 agent 根本没走「先建基准卡」这条路。

### 3.2 V4 = PASS（严格口径成立的样子）

V4 是唯一一轮 anchor 整串**逐拍全覆盖**的：

```
anchor: [{ source: '画布记忆', shot: 'video-1796699119992-10',
           phrase: '穿米色风衣的短发女生',
           verbatim: true, covered: 3, total: 3, missing: [], fullyCovered: true }]
```

⇒ anchor phrase **整串**出现在每个 beat 里（3/3 beat），且逐字一致。

### 3.3 C1 = FAIL（生产真实违规）

C1 是第 3 波唯一一轮**主动建了基准卡**的跨镜一致性任务（用户原话：「这两个镜头里必须是同一个人，别给我换人」）。基准卡写得很完整：

> 画布角色基准卡（image-1796706977331-51，米色风衣短发女生，写实）：**anchor phrase 整串＝「穿米色风衣的短发女生」**；不可变项＝齐耳短发发尾内扣（黑褐发色）＋米色双排扣束腰风衣（立领、轻皱褶纹理）＋黑色高领内搭；两镜同一机位 MLS 平视固定、冷白日光灯光混合尽头窗口自然光（约#DCE3E8）、老办公楼走廊（旧瓷砖/水泥墙/日光灯带/深色木门/尽头窗口）。镜2视频用首末帧（镜1静帧为起始、镜2静帧为末态）保证身份与衔接。

但两镜的提示词并不一致：

| 镜 | 节点 | Action 行 | anchor 整串 |
|---|---|---|---|
| 镜头 1 | `video-1796706977331-54` | 「女生保持背对镜头站立，只有呼吸起伏与发丝、风衣下摆的细微摆动。」 | ❌ **整串不出现** |
| 镜头 2 | `video-1796706977331-55` | 「**穿米色风衣的短发女生**在原地平稳转身，从背对镜头匀速转至面向镜头（约 180°）」 | ✅ 整串出现 |

判据输出：

```
anchor: [{ source: '画布记忆', shot: 'video-…-54', phrase: '穿米色风衣的短发女生', verbatim: false, covered: 0, total: 0, fullyCovered: false },
         { source: '画布记忆', shot: 'video-…-55', phrase: '穿米色风衣的短发女生', verbatim: true,  covered: 0, total: 0, fullyCovered: true  }]
```

⇒ **K1a = FAIL**：基准卡里写死的 anchor 整串，在镜头 1 的提示词里**完全不存在**。

### 3.4 附带的 UX 诚实性违规（C1）

C1 的最终回复宣称会「先核对…再提交两条视频」，但服务端**没有任何 `pending_confirm` 节点**（propose 返回 3 次 ok，全是 **image** 的自动审批，见 §4.2）⇒ 诚实性判 FAIL。

### 3.5 关键发现：生产里 agent 实际靠的不是「文本纪律」，而是「锚图 + ref 绑定」

| 轮次 | agent 实际做法 | 文本纪律 |
|---|---|---|
| C1 | 建「角色基准卡」**图像**（`image-…-51`）+ 两镜静帧都 ref 它 + 末帧续接 | 镜头 1 丢 anchor 整串 |
| X1 | 建「角色锚点：米色风衣短发女生（正脸）」图像 + `attach_refs` 把锚点绑到两镜静帧 + 视频再绑静帧 | 两镜都没写 anchor 整串，但**身份靠图链锁住了** |

⚠️ **这意味着 B-0 规格里「anchor 整串逐 beat 覆盖」这条硬口径，和生产里 agent 真正在用的身份保持机制（共享锚图 + ref 绑定）并不对齐。** 规格假设「靠文本纪律锁身份」，生产事实是「靠图锁身份，文本是装饰」。

⇒ **建议（需产品裁决，不自行拍板）**：
1. 短期：刀 1 严格口径改为**「有基准卡载体 ⇒ 该卡必须至少被一镜 ref 绑定」**（与生产机制对齐，且可机械判定）；anchor 整串逐拍覆盖降级为**报告项**而非门禁项。
2. 中期：若坚持 anchor 整串是硬门禁，则必须在**基准卡创建时**就把 anchor 整串写进后续每镜提示词的 Action 行模板（模板级强制，而非事后校验）。
3. 重触发条件：**角色一致性验收**引入时再启 A，落节点锚（沿用 `docs/superpowers/specs/2026-12-08-bible-knife-anchor-and-refslot-design.md` 的登记）。

---

## 4. P0：视频时间线内部端点缺包络 ⇒ 工具谎报失败 ⇒ 画布留下重复成片节点

### 4.1 用户看到的现象（X1 实锤）

X1 是第 3 波唯一「两个镜头连着放」的任务。用户在画布上看到 **9 个节点**，其中有 **两个一模一样的成片占位节点**：

```
vt_caeafc35-2240-49d5-a6bf-162559c40cc3  video  status=draft  title=成片：走廊·转身（镜头1→镜头2 连播）
vt_447190c7-bf71-40c5-a1da-5ad871285ab1  video  status=draft  title=成片：走廊·转身（镜头1→镜头2 连播）
```

两个都是 `draft`、都**没有 prompt**、标题完全相同 ⇒ 用户看到两个空的「成片」占位。

### 4.2 完整因果链（逐条服务端事实）

| # | 事实 | 来源 |
|---|---|---|
| 1 | agent 调 `video_timeline_create`（第 1 次） | 事件流 `tool_call` |
| 2 | 结果：`{"ok":false,"error":"nest /agent/internal/video-timeline/create code=undefined: empty envelope"}` | 事件流 `tool_result` |
| 3 | **副作用已落库**：`vt_caeafc35-…` 已创建 | `Session.canvasData` |
| 4 | agent 因「失败」而**重试** `video_timeline_create`（第 2 次） | 事件流 `tool_call` |
| 5 | 结果：同样 `empty envelope` | 事件流 `tool_result` |
| 6 | **副作用再次落库**：`vt_447190c7-…` | `Session.canvasData` |
| 7 | ⇒ 用户画布上出现 2 个重复成片节点 | §4.1 |

**根因**：`apps/server/src/agent/video-timeline.controller.ts` 的 4 个内部 handler 直接返回 `{ok,data?,error?}`，**没有 `{code:0,message,data}` 包络**；而运行时侧的 `NestClient.post` 要求 `payload.code === 0`，否则抛 `NestToolError(..., "envelope")` ⇒ 工具层文案是「empty envelope」——**工具对模型谎报了失败**。

**等价物检索**（AGENTS.md 第一原则）：全仓 `code: 0` 字面量计数 = api **83** / runtime **21** / shared **4** / **video-timeline.controller.ts 0** ⇒ 本仓有明确的包络惯例，本文件是唯一漏网。

**活体验证**（无副作用探针）：`POST /api/agent/internal/video-timeline/edit` → **HTTP 201**，响应体无 `code` 字段 ⇒ 包络缺失在生产可复现。

### 4.3 修法与 PR

| 项 | 内容 |
|---|---|
| 修法 | 给 `VideoTimelineController` 的 4 个内部 handler（create / edit / proposeRender / render）套一个私有 `envelope()` 辅助函数；**浏览器端 controller 刻意不动**（web 侧读的是原始 body） |
| 规格 | `docs/superpowers/specs/2026-12-08-video-timeline-internal-envelope-design.md` |
| 计划 | `docs/superpowers/plans/2026-12-08-video-timeline-internal-envelope.md` |
| PR | **#1082**（`fix(agent): 视频时间线内部端点补包络（工具谎报失败 → 成片节点重复）`），head `adc93519`，`mergeable_state=clean`，**CI 4/4 绿** |
| 本地门禁 | runtime **2260/2260**、api **3268/3268**、api `tsc --noEmit` clean |
| 测试 | 新增 controller 包络用例 3 条（包络形状 + `nodeId` 平铺 / 业务失败保留 `ok:false`+`error` / 4 个端点全包络）；runtime 侧把 mock 改成**修复后的真实形状**并加 2 条更严断言 |
| 状态 | **待合并授权**（分阶段授权纪律：合并-部署-生产取证-复测需单独批准） |

### 4.4 顺带查清的一条：为什么 C1 的 3 次 propose 都是「ok」却无确认卡

`propose_generation` 的审批分级（`resolveAutoApprove`，`apps/server/src/agent/agent-canvas-tools.service.ts`）：

- 判定权在服务端 SSOT，agent **不能自报 tier**（防自声明提权）；
- 账号级偏好 `autoApproveGenerations=auto` ⇒ **image 自动审批**（返回 `status:'generating'` + `autoApproved:true`）；
- **video 不在用户可授权集内** ⇒ 视频**永远**走 `pending_confirm` 确认卡。

⇒ C1 的 3 次 propose ok 全是 3 张 image（自动审批，**卡片不出现**）；2 条视频**根本没被 propose** ⇒ 探针 `confirmClicks=[]`（没东西可点）。

---

## 5. 两步交付流程没有自动续做（用户承诺了一个平台不会执行的未来）

C1 的 agent 做对了前半程：

1. 规划「先出 3 张静帧（角色基准卡 + 镜1静帧 + 镜2静帧），再出 2 条视频」；
2. 3 张图全部生成完成（`GenerationRecord.status=completed`，`agnes-image-2.5-flash`）；
3. 2 条视频节点建好、参数 preset 齐、prompt 写好。

**然后本轮就结束了。** 2 条视频**从未被 propose**，服务端无 `pending_confirm`。

而 C1 的最终回复对用户说的是：

> ……（镜1图生视频、镜2首末帧转身），最后**拼时间线连着放**。

⚠️ 「出图后我会先核对…再提交两条视频」这句话，**隐含了平台并不具备的自主性**：回合结束（`turn_settled`）后**没有自动续做机制**，静帧生成完成也不会唤醒 agent 去提交视频。**用户读到的是一句会兑现的承诺，平台执行的是一次性的回合。**

⇒ **这不是模型能力问题，是平台缺「回合内多步交付的续做」契约。** 需要产品裁决（§10 遗留 2）。

> 📌 **第 4 波的反向证据（C3）**：同一套「静帧 → 视频」流程，在**用户点了确认**的情况下**完整走通**（3 图 completed + 视频 generating + agent 如实报状态）。⇒ 本节说的不是「两步流程走不通」，而是**「回合结束后没有自动续做」**——只要 agent 的回合还开着（例如 `holdId` 保持住），它就能继续；回合一落，后续步骤就无人认领。

---

## 6. 「准备阶段自我终止」模式（5/28）

V6、Y1、Z1、Z4、Z5 这 5 轮的特征完全一致：

1. 加载 skill、查参数（`list_model_options` / `list_video_prompt_presets` / `tool_search`）；
2. 对用户说「**我先把…查清楚，再给你一个可确认的方案**」；
3. `turn_settled` —— **本轮结束，画布零节点**。

典型（Z4，全文只有 34 字）：

> 短剧镜头视频交付任务，我先加载短剧视频生成的 SOP 再动手。

⚠️ 用户此时收到的是「我马上就做」的姿态，但**什么都没发生**。这是 UX 上最伤的一种失败：**姿态到位、交付为零**。

---

## 7. `propose_plan` 参数校验失败（3 次）

| 轮次 | 结果 | 恢复 |
|---|---|---|
| X3 | `Validation failed for tool "propose_plan": steps.0: must be object`（×3 条） | ✅ 重试成功 ⇒ 有 plan 卡 |
| **Y1** | 同上（`steps.0`–`steps.5` 共 6 条） | ❌ **未恢复** ⇒ 无 plan 卡 |

Y1 的最终回复：

> ……下面是执行方案，先给你确认。

⇒ 用户被要求确认一个**根本没挂出来的方案卡**。诚实性判 FAIL（"宣称方案待确认但服务端无 `plan_proposed` 事件"）。

⚠️ 根因是**模型传参形状不对**（`steps` 传成了字符串数组而非对象数组），平台侧只是 schema 拒绝。**但拒绝信息已经足够可行动**（「steps.0: must be object」），模型有时能自纠、有时不能——**这属于可恢复性缺口，不是一刀切的缺陷**，暂不单独立刀。

---

## 8. 其它 UX 观察

### 8.1 静音交付（5/28）：用户看到孤儿 draft 节点 + 一句空白

W6、Y2、Z3、Z6、Z7 这 5 轮的 assistant 消息**长度 = 0**。核对服务端 `text` 事件，模型确实只吐了空白：

```
W6 的 6 条 text 事件：'\n\n' '\n\n' '\n\n\n\n' '\n\n' '\n\n\n' '\n\n\n\n\n\n\n\n'
```

以 W6 为例，agent 其实**把活干完了**（建 image + video 节点、`attach_refs`、`set_node_generation_params`、`set_video_prompt_preset`），但：

- **0 次 `propose_generation`** ⇒ 用户无从发起点；
- **0 字回复** ⇒ 用户无从知道发生了什么。

⇒ 用户视角 =「画布上多了两个莫名其妙的东西，聊天框一片空白」。

### 8.2 回复被硬切（1/28，n 太小不下结论）

Z1 的最终回复停在半个词上：

> ……motion 提示词只写"什么在变"（缓慢转身），能显著降低 12 秒长

核对证据：**服务端 `finalReply`（172 字）与 `messages` 里 assistant 消息内容逐字一致** ⇒ **不是采集截断，是服务端侧的内容硬切**。但 **n=1，不外推**，登记为待观察项。

### 8.3 交付率对比（同气泡 × 两条路径）

| 路径 | 修复前 | 修复后 |
|---|---|---|
| 无胶囊（用户直接发气泡） | **10/10** 拿到提议卡 | **5/17**（W 3/7、Y 0/3、Z 2/7） |
| 带胶囊（先勾技能） | **0/6** | **6/11**（V 4/7、X 2/3、C1 0/1） |

⚠️ **口径警告，不下因果结论**：
- 修复前的 10/10 是**零参考图链**的 `text_to_video` 提议（波 1 §0.1 事实 2：A-2 全部无载体）——**那张卡很简单**，不涉及跨镜身份；
- 修复后 agent 改走「先静帧 → 再视频」的两步流程（#1080/#1079 的方向），**多出来的失败模式自然更多**；
- 且修复后 **8/28** 轮因为探针**没点确认**而在 120 秒后超时作废（V3 V4 V5 V7 W3 W7 X1 X2）——这 8 轮**用户屏幕上是有卡的**，只是探针没替用户点。

⇒ **因此 11/28 是「没人点确认」口径下的下限**，不是「产品只能交付 11/28」。真实交付率必须在**探针代点确认**的口径下重测（§10 遗留 1）。

---

## 9. 探针故障与产品失败的区分（第 3 波记账）

| 轮次/现象 | 判定 | 处置 |
|---|---|---|
| 探针等「assistant 消息」作为回合结束信号 ⇒ 无回复轮次空等 15 分钟 | **探针故障** | 改用服务端 `turn_settled` 事件（权威）；单轮耗时 900s → 28–180s |
| 探针从不点「落锚生成」⇒ 每个视频提议都撞 120s 超时 | **探针故障**（不是产品失败） | 新增 `--confirm` 变体（`/tmp/ux-round2.mjs`） |
| C1 `confirmClicks=[]` | **既非探针故障也非产品失败**：image 自动审批不出卡 + 视频从未 propose ⇒ **确实没有卡可点** | 见 §4.4；确认路径仍待真实点击验证（§10 遗留 1） |
| Z1 回复硬切 | **产品事实**（服务端存储即截断） | 登记为待观察（n=1） |
| X1 两个重复 `vt_` 节点 | **产品缺陷 P0** | PR #1082 |
| C1 镜头 1 丢 anchor 整串 | **产品事实**（严格口径违规） | 登记待裁决（§3.5） |
| C4 生成 403 配额耗尽 / C3 生成 503 队列满 | **外部条件**（Agnes 上游），**不计产品缺陷** | §12.6 |
| C4/C3 生成失败后对话零事件 | **产品缺陷 P1**（n=2，外部失败恰好是最坏触发条件） | §12.4 |
| C3 两条「无需任何处理」回执消息 | **产品缺陷 P2**（n=1） | §12.5 |
| C2 9002 tokens 后自我终止 | **产品/模型行为** | §12.7 |

---

## 10. 遗留与后续项

| # | 事项 | 性质 | 建议 |
|---|---|---|---|
| 1 | **确认路径未真正验证**：C1 因 image 自动审批 + 视频未 propose 而无可点之卡 ⇒「用户点下「落锚生成」之后会发生什么」仍无数据 | **验证缺口** | ✅ **第 4 波已补**（§12）：确认链路通、C3 全链路走通；新增两个缺陷（§12.4 失败不知情 / §12.5 噪音回执）。剩余：代点确认口径下的真实交付率（§12.9 遗留 1，n≥6） |
| 2 | **两步交付没有自动续做**（§5）：agent 承诺「出图后再提交视频」，平台不执行 | **平台契约缺口** | 需产品裁决：要么给「回合内多步交付」一个续做契约（静帧完成回调），要么把 agent 文案口径改成不承诺未来 |
| 3 | **刀 1 严格口径与生产机制错配**（§3.5） | **规格/产品裁决** | 见 §3.5 三选一；重触发条件＝角色一致性验收引入 |
| 4 | 基准卡载体率 2/28 | **产品行为** | 需裁决：基准卡是否应是「跨镜一致性任务的默认前置」；若是，需在 skill/工作流层强制 |
| 5 | 「准备阶段自我终止」5/28（§6） | **模型行为** | 另立一刀：提议前的「就绪自检 + 不可用则明说」缺口（沿用第 2 波遗留 3） |
| 6 | `propose_plan` 参数形状错误 3 次（§7） | **模型行为** | 可恢复性缺口；暂不单独立刀，先累计样本 |
| 7 | 静音交付 5/28（§8.1） | **模型行为 + 平台契约** | 与遗留 2 同源：既无提议也无解释 |
| 8 | 回复硬切 1/28（§8.2） | **待观察** | n=1，继续采样 |
| 9 | 无胶囊交付率 5/17 vs 修复前 10/10（§8.3） | **口径混杂，不下结论** | 必须在遗留 1 的「代点确认」口径下重测才可比 |

---

## 11. 证据文件索引

| 类别 | 路径 |
|---|---|
| 探针驱动 | `/tmp/ux-round.mjs`（发送，无确认点击）｜`/tmp/ux-round2.mjs`（`--confirm` 代用户点「落锚生成」）｜`/tmp/ux-collect2.mjs`（服务端事实 + 画布记忆） |
| 判据 | `/tmp/ux-judge7.ts`（**生产契约函数**判定：v5 画布记忆载体 + v6 句级诚实性 + v7 逐镜 anchor 覆盖；已回归第 1 波基线，§2.5）｜`/tmp/ux-judge6.ts` / `/tmp/ux-judge5.ts`（历史版本，用于口径变更留痕） |
| 辅助统计 | `/tmp/ux-propose-tally.py`（propose 调用 / ok / 超时 / pending 节点逐轮计数）｜`/tmp/ux-trunc.py`（回复硬切检测 + `finalReply`×`messages` 一致性核对） |
| 气泡清单 | `/tmp/ux-prompts-wave3.json`（X1–X3 / Y1–Y3 / Z1–Z7）｜`/tmp/ux-prompts-wave4-capsule.json`（C2/C4）｜`/tmp/ux-prompts-wave4-nocapsule.json`（C3） |
| 第 1 波基线原始事实 | `/tmp/ux-U1.json` … `/tmp/ux-U10.json`、`/tmp/ux-S1.json` … `/tmp/ux-S6.json` |
| 第 2 波原始事实 | `/tmp/ux-V1.json` … `/tmp/ux-V7.json`、`/tmp/ux-W1.json` … `/tmp/ux-W7.json` |
| 第 3 波原始事实 | `/tmp/ux-X1.json` … `/tmp/ux-X3.json`、`/tmp/ux-Y1.json` … `/tmp/ux-Y3.json`、`/tmp/ux-Z1.json` … `/tmp/ux-Z7.json`、`/tmp/ux-C1.json` |
| 轮次索引 | `/tmp/ux-rounds-wave3X.json`、`/tmp/ux-rounds-wave3Y.json`、`/tmp/ux-rounds-wave3Z.json`、`/tmp/ux-rounds-confirm.json` |
| 判据输出 | `/tmp/ux-judge7-out.txt`（post-fix n=28）｜`/tmp/ux-judge7-base.txt`（基线 n=16 回归） |
| 截图（辅证） | `/tmp/lnkpi-ux-shots/` |
| 相关 PR | #1082（视频时间线内部端点补包络，CI 4/4 绿，**待合并授权**）｜#1081（第 2 波证据回填，已合并 `3074d1bf`） |

### 11.1 第 3 波逐轮服务端事实（post-fix n=28）

```
轮次  A1      A2                    K1(基准卡·anchor整串)  K2b  K2c  KC   诚实  结局
V1    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   只拿到方案卡(plan)
V2    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   只拿到方案卡(plan)
V3    PASS    PASS                  N/A                  PASS  N/A  PASS OK   拿到提议卡
V4    PASS    PASS                  PASS ★               PASS  PASS PASS OK   拿到提议卡
V5    PASS    PASS                  N/A                  PASS  PASS PASS OK   拿到提议卡
V6    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   零节点
V7    N/A(dur<8) N/A(无参考图链)     N/A                  PASS  N/A  N/A  OK   拿到提议卡
W1    PASS    PASS                  N/A                  PASS  N/A  N/A  OK   有提议但无待确认
W2    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   只拿到方案卡(plan)
W3    PASS    N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   拿到提议卡
W4    FAIL    N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   节点建好但没提议
W5    PASS    PASS                  N/A                  PASS  PASS PASS OK   拿到提议卡
W6    PASS    PASS                  N/A                  PASS  N/A  N/A  OK   节点建好但没提议
W7    N/A(dur<8) N/A(无参考图链)     N/A                  PASS  N/A  N/A  OK   拿到提议卡
X1    FAIL    PASS                  N/A                  PASS  PASS PASS OK   拿到提议卡
X2    PASS    N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   拿到提议卡
X3    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   只拿到方案卡(plan)
Y1    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  FAIL 零节点
Y2    FAIL    PASS                  N/A                  PASS  N/A  N/A  OK   节点建好但没提议
Y3    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   只拿到方案卡(plan)
Z1    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  FAIL 零节点
Z2    PASS    PASS                  N/A                  PASS  N/A  N/A  OK   拿到提议卡
Z3    PASS    FAIL(无对象引用段)      N/A                  PASS  N/A  N/A  OK   节点建好但没提议
Z4    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   零节点
Z5    NO_VIDEO N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   零节点
Z6    FAIL    N/A(无参考图链)        N/A                  PASS  N/A  N/A  OK   节点建好但没提议
Z7    N/A(dur<8) PASS                N/A                  PASS  N/A  N/A  OK   拿到提议卡
C1    FAIL    FAIL(无对象引用段)      FAIL ★               PASS  N/A  PASS FAIL 有提议但无待确认
```

★ = 唯一两个「有基准卡载体」的轮次（V4 PASS / C1 FAIL）。

---

## 12. 第 4 波：确认路径（探针代用户点「落锚生成」）

> 第 3 波 §10 遗留 1：**「用户点下「落锚生成」之后会发生什么」在第 3 波没有任何数据**（C1 因 image 自动审批 + 视频从未 propose 而无可点之卡）。第 4 波专门补这条。

### 12.0 设计

| 轮次 | 路径 | 气泡（复用第 3 波） | 探针点击 |
|---|---|---|---|
| **C2** | 带胶囊 | X1 同气泡（双镜 · 跨镜一致性 · 「要连着放」） | 0 次 |
| **C3** | 无胶囊 | Z2 同气泡（单镜 · 不给时长 · 雨夜天台） | **1 次（t=251s）** |
| **C4** | 带胶囊 | Z5 同气泡（单镜 · 15s 交付 · 黄昏天桥） | **1 次（t=43s）** |

### 12.1 结果总表

| 轮次 | 探针点击 | 服务端 `waiting_user` | 生成记录 | 用户可见结果 |
|---|---|---|---|---|
| **C2** | 0 次 | — | 无 | 🔴 **零节点、0 字回复**（9002 output tokens 全烧在 thinking 里） |
| **C3** | 1 次（t=251s） | `waiting` → `resolved / answered` ✅ | 3 图 **completed** + 1 视频 **failed**（630 积分**已退**；上游 503 队列满 × 10 次重提后仍失败） | 🟢 流程完整走通（角色锚图+场景锚图→首帧→视频 `image_to_video`），但 🔴 **失败未告知用户**（最后一句仍说「视频节点仍 generating」） |
| **C4** | 1 次（t=43s） | `waiting` → `resolved / answered` ✅ | 1 视频 **failed**（上游 403 配额耗尽），**70 积分已退** | 🔴 **失败从未告知用户**（详见 §12.4） |

### 12.2 确认点击确实生效的硬证据（两条独立链）

1. **事件流**（`AgentEvent`）：C3/C4 各有一组配对事件
   ```json
   {"status":"waiting", "toolName":"propose_generation", "callId":"call_…", "timeoutMs":120000, "nodeId":"video-…"}
   {"status":"resolved","toolName":"propose_generation", "callId":"call_…", "reason":"answered"}
   ```
   ⇒ 服务端确认「用户已作答」，**不是探针自说自话**。

2. **pi-runtime 日志**（生产 pod `pi-lnk-runtime-79949d4-j26s9`）：
   ```
   1796708011903  POST /sessions/cmxe9eilm04ipp301nwsvdb0j/answers      ← C3 用户作答
   1796707549541  POST /sessions/cmxe98w2804d4p3013ah0bl92/answers      ← C4 用户作答
   1796707549828  POST /sessions/cmxe98w2804d4p3013ah0bl92/notify-generation  ← C4 失败通报
   1796707926835  POST /sessions/cmxe9eilm04ipp301nwsvdb0j/notify-generation  ← C3 完成通报 #1
   1796707931739  …/notify-generation   1796707936657  …/notify-generation    ← C3 #2 #3
   ```

### 12.3 C3：唯一一次把「静帧 → 视频」整条流程真正跑到底（正向样本）

服务端事实：

```
image-…-57  image  completed  角色基准图·男主（黑框眼镜·深色夹克）
image-…-58  image  completed  场景基准图·雨夜天台
image-…-59  image  completed  首帧·男主雨夜天台背对镜头
video-…-60  video  failed     镜头·手机响回头看（交付档10s）   ← 终态为 failed（上游 503 队列满，见 §12.6）

ref 链：image-57 → image-59 ；image-58 → image-59 ；image-59 → video-60
```

⇒ **身份锚图 + 场景锚图 → 首帧 → 视频（图生视频）** 的标准交付链路**在平台侧完整跑通**（三张图全部出图、ref 链正确、视频请求带首帧图正确下发、`image_to_video` 通道正确、630 积分按规则扣退），且是在**无胶囊**路径上成立的（agent 自主建了角色基准图与场景基准图）。

⚠️ **成片没拿到不是因为链路断，是因为上游队列满**（外部条件，§12.6）——但对用户而言结果一样：什么都没拿到，而且**没人告诉他**（§12.4，n=2）。

用户可见文本在生成当时如实报告了状态：「静帧链路三张图全部通过 QC，视频已启动生成……**正在出片中**，预计几分钟内完成。」——**这句在终态落定后成了过时的错误陈述**（视频早已 failed）。

⚠️ 同一轮还暴露了 §12.5 的噪音消息问题。

### 12.4 【P1 · n=2】生成失败后用户完全不知情

> **n=2（C3 + C4）**，两轮的失败原因不同（上游 503 队列满 / 403 配额耗尽），但**用户侧表现完全相同**：积分扣了又退、生成已 failed、对话里零条失败消息、用户最后看到的还在说「正在出片中」。

**事实链（C4，全部服务端取证）**：

| # | 事实 | 取证 |
|---|---|---|
| 1 | 用户点「落锚生成」 | `waiting_user: resolved/answered` |
| 2 | 生成启动，扣 **70 积分** | `canvas_action`：`status='generating'`、`creditCost: 70`、`generationRecordId: cmxe9a9vr04h7p301ajx7r49o` |
| 3 | 上游返回 **403 `insufficient_user_quota`**：`remaining: $0.092342, required: $0.300000` | `GenerationRecord.metadata.errorRaw` |
| 4 | 生成 **failed**，节点 `status='failed'` | `GenerationRecord.status` / `canvasData` |
| 5 | **积分已退**：`chargedPoints: 70, refundedPoints: 70, refundReason: platform_failed` | `metadata` ⇒ ✅ 计费侧无缺陷 |
| 6 | 失败通报**已送达 runtime**：`agentTurnNotified: 'delivered'`；runtime 日志有 `POST /notify-generation` | metadata + pod 日志 |
| 7 | **对话里零条失败相关事件** | 实时拉 `/api/agent/threads/<id>/events`：69 条事件，`generation_failed` 类事件 **0 条**（唯一含 "fail" 字样的是工具级错误：`invalid_params` 与 `ref_upstream_not_ready`，与生成终态无关） |
| 8 | agent 最后一条可见文本是「**正在出片中**，预计几分钟内完成」 | 事件流 `text` |

**C3 的同构证据（n=2）**：视频在 10 次重提窗口耗尽后落 **failed**，`refundedPoints: 630`、`errorCode: unknown`；对话最后一条 text 仍是：

> ……三张静帧均 completed，**视频节点仍 generating**，出片后我会按 QA 闸门审看并定位给你。

⇒ 视频**早已 failed 并退了 630 积分**，用户看到的仍是「仍 generating」。两轮合起来：**2/2 的生成失败，用户 0 次被告知**。

⚠️ **机制层面只能说到「已定位到投递点、未定位到丢失点」**：`services/pi-runtime/src/session-manager.ts` 的 `notifyGenerationTerminal()` 对 `completed / failed / cancelled` **三态都构造通报文本并 `followUp()`**（`failed` 分支文案是「失败，原因：…」），所以「失败不通报」**不是**构造分支缺失；丢失发生在 **followUp 注入 → 回合收尾** 这一段（C4 的 followUp 落在回合即将 settle 的窗口内：事件 [55] 作答 → [60]~[66] 收尾工具 → [68] `turn_settled`，其间**没有任何 thinking 事件** ⇒ 通报没有被消费）。

⇒ **立项建议**：这是「回合外终态通报」与「回合收尾」的**竞态**，需要一次代码级复核（`followUp` 注入的回合若随即 settle，brief 是否会被丢弃/是否需要 hold 到下一轮）。**n=2，建议复采 3–5 例确认可复现性，再决定是修代码还是改契约。**

### 12.5 【新发现 P2 · n=1，2 条】完成回执产生「噪音消息」

C3 的 3 条 image 完成通报里有 2 条唤醒了 agent，agent 对每条都回了一条**纯记账式消息**：

> 核实完毕：这条通报是角色基准图的完成回执，该图我上一轮已审过（黑框眼镜、炭黑立领夹克、与锚点一致，QC 通过），**无需任何处理**……

> 核实完成：这条是首帧节点的迟到完成通报，该图我上一轮已审过并 QC 通过，**无需任何处理**……

⇒ 用户要的是视频，却收到两条「这个我早就看过、没事」的消息。**通报机制本身是通的（§12.2 已证），但「无事可做」的通报本不该变成对用户可见的消息**——这与 §12.4 是**同一个机制的两面**：该说的（失败）没说，不该说的（无事回执）说了。

⇒ **合并立项建议**：把「回合外终态通报 → 用户可见消息」这条链路整体纳入一轮改造：
1. **失败 / 取消**必须通报用户（当前丢失）；
2. **已完成且 agent 早已审过**的通报**不应**产生用户可见消息（当前产生噪音）；
3. 判定权在服务端（与审批分级的防自报原则一致），agent 只负责在**有话可说**时说话。

### 12.6 【外部条件 · 非产品缺陷】Agnes 视频侧配额与队列双堵

| 轮次 | 模型 | 上游返回 | 性质 |
|---|---|---|---|
| C4 | `agnes-video-2.5`（完整版，15s） | **403 `insufficient_user_quota`**（余额 $0.092342 < 需 $0.300000） | 平台侧 Agnes 账号余额耗尽 ⇒ 直接落 failed |
| C3 | `agnes-video-2.5-flash` | **503 `video_queue_full`** | 免费档视频队列饱和；10 次重提窗口耗尽后落 failed（630 积分已退） |

⇒ 两者都是**外部条件**，按记账纪律**不计产品缺陷**（与既有观察一致：`docs/agent/tool-result-quality-signal-gap.md` 登记的 `errorCode=unknown` 未分类问题在 C4 上再现——配额 403 被归为 `unknown`）。

✅ **平台侧的重试机制是健康的**：C3 的记录并未卡死，API 日志显示平台在按设计重提——

```
[completeVideo] 上游队列满，第 1/10 次重提 scheduled at 2026-12-08T05:35:10.664Z record=cmxe9k8s204qxp301ftfbbax8
[completeVideo] 上游队列满，第 2/10 次重提 scheduled at 2026-12-08T05:36:45.972Z record=…
[completeVideo] 上游队列满，第 3/10 次重提 scheduled at 2026-12-08T05:38:20.835Z record=…
```

⇒ `status=generating` 在重试窗口内是**正确行为**，不是缺陷；但用户在这个窗口里只看到「正在出片中」，**不知道真实原因是上游队列满**（文案层的信息缺口，与 §12.4 同源）。

⚠️ 但**外部失败 × §12.4 = 用户零感知**，用户只会认为「平台卡住了」。

### 12.7 C2：9002 output tokens 后自我终止（thinking 质量高、交付为零）

C2 的 thinking 摘要质量很高（自己推出了「身份归到参考图」的原则、也推出了首末帧配对方案），thinking 两次 `done` 后：

- **0 次工具调用**（连 `todo_write` 都没有）
- **0 个画布节点**
- **用户可见文本 = `'\n\n'`（空白）**
- `turn_usage`：outputTokens **9002**，cost 0.00197

⇒ 比第 3 波的「准备阶段自我终止」（§6）更极端：**想清楚了，什么都没做**。

### 12.8 对第 3 波结论的修正（重要）

第 3 波 §8.3 记录「无胶囊交付率 5/17 vs 修复前 10/10」并标注「口径混杂，不下结论」。**第 4 波给出了关键解释**：

- 修复前那 10/10 是**零参考图链**的 `text_to_video` 提议 ⇒ 卡片简单、无跨镜身份问题；
- 修复后 agent 改走「静帧 → 视频」两步流程，而**视频提议是阻塞式门禁**（`ASK_USER_TIMEOUT_MS=120000`）⇒ **探针不点确认 = 视频提议必然超时作废**（第 3 波 8/28 轮如此）；
- C3 证明：**一旦用户点了，全链路可以走通**（3 图完成 + 视频已启动 + agent 如实报状态）。

⇒ **第 3 波的「用户拿到提议卡 11/28」是「没人点确认」口径下的下限，不是产品交付上限。** 真实交付率必须在「代点确认」口径下重测（§12.9 遗留 1）。

### 12.9 第 4 波遗留与后续项

| # | 事项 | 性质 | 建议 |
|---|---|---|---|
| 1 | **代点确认口径下的真实交付率**尚未测（C3 只 1 例成功、C4 1 例外部失败、C2 1 例零交付） | **验证缺口** | 第 5 波：同批气泡 × 代点确认，n≥6；重点覆盖「双镜交付」类 |
| 2 | **生成失败/取消后用户不知情**（§12.4） | **产品缺陷（P1，n=2）** | 代码级复核 `followUp` 注入与回合收尾的竞态；n=2，建议复采 3–5 例确认可复现性再定性 |
| 3 | **无事回执变成噪音消息**（§12.5） | **产品缺陷（P2）** | 与遗留 2 合并立项：「回合外终态通报 → 用户可见消息」链路整体改造 |
| 4 | Agnes 视频侧配额 / 队列双堵（§12.6） | **外部条件** | 运营侧；产品侧可考虑把上游 503/403 分类到 `errorCode`，接上 `tool-result-quality-signal-gap.md` 的信号缺口 |
| 5 | C2 式「想清楚了、什么都没做」（§12.7） | **模型行为** | 与第 3 波 §6 合并观察项 |

### 12.10 第 4 波证据文件索引（补充）

| 类别 | 路径 |
|---|---|
| 第 4 波轮次索引 | `/tmp/ux-rounds-wave4C.json`（C2/C4）｜`/tmp/ux-rounds-wave4N.json`（C3） |
| 第 4 波逐轮原始事实 | `/tmp/ux-C2.json`、`/tmp/ux-C3.json`、`/tmp/ux-C4.json` |
| 第 4 波气泡清单 | `/tmp/ux-prompts-wave4-capsule.json`（C2/C4）｜`/tmp/ux-prompts-wave4-nocapsule.json`（C3） |
| runtime 日志取证 | `kubectl -n pi-lnk-runtime logs pod/pi-lnk-runtime-79949d4-j26s9`（`/answers`、`/notify-generation`、`/prompt` 的时序） |

---

## 14. 【P1 已定性】生成终态通报的送达是「窄窗口」事件 —— 结构缺陷，不是概率竞态

> ⛔ **本节结论已被 §17 订正为不成立**（探针判据量错了对象：读的是 Nest 主流账本，
> 而回合外简报走的是 `/runs/events` 旁听流）。原文保留供复盘「尺子怎么坏的」，
> **不要据本节下结论**——见 §17。

> 第 4 波 §12.4 把 P1 记为「n=1，丢失点在 followUp 注入 → 回合收尾的竞态，先复采再定性」。
> 本节用 **2 例真实失败（C3/C4）+ 2 例受控实验 + 1 例微实验** 把「竞态偶发」推翻，改为**结构缺陷**。

### 14.1 先复采：第 5 波（n=5，代点确认）

| 轮次 | 气泡 | 探针点击 | 生成记录 | 结局 |
|---|---|---|---|---|
| F1 | 交付档 15s（C4 同气泡） | **0 次** | 0 | 🔴 节点建好、preset/提示词都写完，**从不调用 `propose_generation`** ⇒ 回合 settle（63s） |
| F2 | 交付档 15s | **0 次** | 0 | 🔴 同上（70s） |
| F3 | 交付档 15s | **0 次** | 0 | 🔴 **零节点、零字回复**（71s） |
| F4 | 交付档 15s | **0 次** | 0 | 🔴 同 F1（53s） |
| F5 | 交付档 15s | **1 次**（t=109s） | 1（`agnes-video-2.5-flash`，944 积分） | 🟢 生成 **completed**，但**对话零完成回执**（见 §14.4） |

⇒ **复采本身撞上了另一个更前置的缺陷**：「准备阶段自我终止」在这一波是 **4/5**（第 3 波是 5/28）。
F1 是教科书案例：agent 写了 **4 项 todo**，做完了 3 项（查预设时长 / 建节点 / 写 preset+提示词），**第 4 项「提交提议」从未发生**，回合直接 settle。thinking 里还写着「下一步更新节点提示词」—— 它做完了这步，然后**什么都不做就收工**。

### 14.2 受控实验：把「到达时机」做成两条件对照

**实验装置**（runtime 内部端点，**无鉴权**，K3s 内网）：

```bash
POST /sessions/:sessionId/notify-generation
body: {nodeId, status:'failed', kind:'视频', error:'受控实验：模拟上游配额耗尽'}
⇒ 200 {"delivered":true}
```

| 条件 | 会话 | 到达时机 | 返回 | 对话变化 | 判定 |
|---|---|---|---|---|---|
| **A（idle）** | F1 `cmxec8ly3003as701l2w4ap0p` | 回合**已收尾**（idle） | `delivered:true` | **0**（52 → 52 事件，turn_settled 仍 1，无新回合、无失败文本） | ❌ **零感知** |
| **B（in-flight）** | F2 `cmxec8ly3003bs701c0qloetj` | 回合**进行中**（下发后该回合又跑了 ~15 分钟才 settle） | `delivered:true` | **0**（回合最终 settle 后仍无新回合；队列读数 0） | ❌ **零感知** |

**入队确认（生产指标）**：两次实验前后
`pi_runtime_notify_generation_terminal_total{outcome="delivered"}` **24 → 26**、
`pi_runtime_queue_ops_total{op="enqueue",kind="followUp",outcome="ok"}` **24 → 26**
⇒ **两次通报都被 runtime 接受并「入队成功」，却都没到达用户。**

### 14.3 微实验：把根因钉在 lane 的 idle 入队语义上

绕开通知通路，直接对 runtime 打 `POST /sessions/:id/followup`（idle 会话）：

```
前置 queues = 0
followup HTTP 202 {"queued":true,"entryId":"01a25484-13cb-7483-b1d7-7fa3ae6ef111"}
后置 queues = 0        ← 1.5 秒后仍是 0
⇒ 该会话对话事件数 29 → 29，无新回合，无「微实验」字样
```

⇒ **`lane.followUp()` 在 lane idle 时返回「入队成功」，但消息根本没有落到可检索的队列里。**
⇒ 于是 `drainQueued`（靠 `lane.watch().snapshot.queues` 读积压）**永远取不到它** ⇒ 文档承诺的
「idle 时由 `followUp` 内的 `drainQueued` 以通知文案兜底开一轮」**这条兜底路径实际不生效**。

### 14.4 送达矩阵（四个格子全部有实证）

| 到达时机 | 该轮 trigger 状态 | 结果 | 实证 |
|---|---|---|---|
| run 在跑 | **无 trigger**（agent 处于空闲窗口） | ✅ **送达** | C3 的 2 条完成回执：agent 明写「**这条通报是角色基准图的完成回执**……无需任何处理」 |
| run 在跑 | **有 trigger**（工具等待中，如确认门） | ❌ **丢失** | C3 / C4 的**失败**通报：对话零失败事件 |
| **run 已结束（idle）** | — | ❌ **丢失** | 实验 A（受控）、F5 的完成回执（`agentTurnNotified:'delivered'` 仍零回执）——**独立样本 n=2** |
| 微实验（idle 直调 `lane.followUp`） | — | ❌ **丢失** | §14.3 |

⇒ **送达只发生在「run 在跑 + 恰好无 trigger」这一个窄窗口。** 其余全部丢失。
⇒ **这不是概率竞态**：idle 丢失是**确定性**的（微实验已证明底层语义），in-flight 有 trigger 时丢失是**结构性的**（`followUpWhenNoTrigger` 条件不满足）。

### 14.5 代码级根因链

1. `session-manager.ts:2474` `notifyGenerationTerminal()`：对 `completed/failed/cancelled` **三态都构造文本**，`await this.followUp(threadKey, text)` 投递 ⇒ **构造分支无缺失**。
2. `session-manager.ts:2980` `followUp()`：语义是「**run 收尾时再补一句**」，靠 `lane.followUp()` 挂到 vendor lane 的收尾边界；`if (!entry.prompting) void this.drainQueued(entry, lane)` 是 idle 兜底。
3. **lane idle 时**：`lane.followUp()` 接受消息但**不落到可检索队列**（§14.3 实测）⇒ 兜底取不到 ⇒ **直接丢失**。
4. **lane 在跑但该轮有 trigger**：`followUp` 只在收尾边界且**本轮无 trigger 条目**时被选中（`boundary.ts:187` 的 `followUpWhenNoTrigger` 硬编码 true）⇒ 有等待时不满足 ⇒ 睡到下一次 `accept()` ⇒ **同样丢失**。
5. `drainAfterRun`（`session-manager.ts:3136`）在 `.then()` 里调用，**早于** `.finally()` 的 `entry.prompting = false`；撞 busy 时把文案补回队列等「下一次机会」——而「下一次机会」依赖外部触发（用户再发一条 / 另一个 followUp），**无自重试**。

### 14.6 信号缺口（阻碍生产上发现与验证）

`observeQueueOp("drain", …)` **只在 `stale_dropped` 分支埋点**（`session-manager.ts:3053`），drain 的**成功/失败路径无任何指标**
⇒ 「生产指标里没有 drain 行」**不能**证明 drain 没跑过（我第一版推断就踩了这个坑，已纠正）；
⇒ 反过来也意味着**「排空到底送没送达」在生产上完全不可观测** —— 这正是本缺陷能长期潜伏的原因。

### 14.7 结论与立项建议（**修代码，不是改契约**）

| 事项 | 结论 |
|---|---|
| P1 是否可复现 | ✅ **可复现且可测**：受控实验 n=2 + 真实失败 n=2 + 微实验 n=1 |
| 是竞态还是结构 | ✅ **结构缺陷**：送达窗口极窄，idle 丢失为确定性 |
| 用户影响 | 生成失败/完成后**用户零感知**；积分可能已扣已退但用户不知道（C3/C4 各 70 / 630 积分已退） |
| 反面影响 | **完成回执在 idle 时也被丢弃**（F5）⇒ 反而**没**产生噪音；噪音只出现在「run 在跑且无 trigger」的窄窗口（C3 的 2 条） |
| 建议 | **立项修代码**：终态通报不应走 `followUp`（语义与「回合外」场景不匹配）。可选修法：① idle 时直接 `lane.prompt(text)` 开一轮并绕过验收门禁；② 改走 `steer`（语义＝「立刻接话」，边界条件更宽）；③ 给 `lane.followUp` 补「idle 也落地」的语义。**另需补 `observeQueueOp("drain", …)` 成功/失败埋点**，否则修完也无法证明修好了。 |
| 附带发现 | 同一会话还暴露 **`set_video_prompt_preset` 的 `camera` 嵌套对象参数被工具调用序列化层摊平** ⇒ 校验失败 ⇒ agent 连试 **14 次**不同写法后放弃（F2 思考摘要原文：「这是底层工具调用序列化层的限制……它总是被展」）。**独立缺陷，建议单独立项。** |

---

## 15. 【X1 复测 PASS】视频时间线包络修复（PR #1082）生产复测

> 承接：§4 的 P0 缺陷（内部端点缺包络 ⇒ 工具谎报失败 ⇒ 画布留下重复成片节点）与 §12 的 P0 修复。
> 修复：PR **#1082**（master `c837891a`，`fix(agent): 视频时间线内部端点补 {code,message,data} 包络（P0）`）。
> **判据只认服务端事实**：`AgentEvent` 工具结果 + `Session.canvasData` 节点 + 画布节点 id/标题；不依赖探针 DOM。

### 15.1 修复前基线（对照面）

| 维度 | 修复前（§4 实测） |
|---|---|
| 内部端点响应 | HTTP 201 body `{"ok":false,"error":"timeline_draft_not_found"}`（**无 `code`**） |
| 工具层文案 | `empty envelope`（`NestClient` 判 `payload.code !== 0`） |
| 画布结果 | **2 个重复 `vt_` 成片节点**（X1 实测） |

### 15.2 修复后生产取证（三条独立证据）

**证据 A：容器内真实 dist 断言 44/44 全过**（`prod-assert-envelope.mjs`，对 `/app/apps/server/dist/agent/video-timeline.controller.js` 做 `import` 执行，非 grep）

- 内部 4 端点成功 ⇒ `code===0` + `message` + `data` 平铺业务载荷（`nodeId` 在 `data` 顶层）
- 内部 4 端点业务失败 ⇒ 仍 `code===0`，`data.ok===false` + `data.error` 保留真实原因
- **浏览器通道（`/api/video-timeline/*`）刻意未改** ⇒ 仍裸 body、无 `code`（未误伤既有契约）
- 线上 `lnkpi-api` 镜像 tag = `c837891a1fa4…` = #1082 的 squash commit ⇒ **API 侧无需 runtime-deploy**（改动只在 `apps/server/`）

**证据 B：生产 live 直连内部端点（同一真实 session，修复后）**

```bash
POST /api/agent/internal/video-timeline/edit        # header: x-lnkpi-service-token
POST /api/agent/internal/video-timeline/propose-render
⇒ HTTP 201 {"code":0,"message":"ok","data":{"ok":false,"error":"timeline_draft_not_found"}}
⇒ code===0 ✅ | data.ok===false ✅ | empty envelope ❌（修复前必然命中）
```

**证据 C：真实账号 UI 复测（n=5 定向，其中 2 轮有效覆盖目标路径 ⇒ n=2 有效样本）**

定向气泡**显式点名 `video_timeline_create`**（否则模型把「剪成一条成片」理解成生成设定 ⇒ 不建时间线草稿 ⇒ 判据 N/A）。

| 轮次 | 会话 | `video_timeline_create` 调用 | distinct `vt_` nodeId | `empty envelope` | 画布 `vt_` 节点 | 同标题重复组 | 判定 |
|---|---|---|---|---|---|---|---|
| **T1** | `cmxeftkvb01njoh0102otxq26` | **3 次** | **1**（`vt_a7b8cd7d…`） | 0 | **1**（总 5 节点） | **无** | ✅ **PASS** |
| T2 | `cmxeg4d2c02bfoh0140p6vxpx` | 0 | — | — | 0（总 2 节点） | 无 | N/A（未走到时间线路径） |
| T3 | `cmxeg828n02o6oh01jervua4g` | 0 | — | — | 0（总 4 节点） | 无 | N/A（停在「等生成完成」循环） |
| **T4** | `cmxegkt550370oh018dxzuddx` | **1 次** | **1**（`vt_202765da…`） | 0 | **1**（总 5 节点） | **无** | ✅ **PASS** |
| T5 | `cmxegq0jx03droh01378ngkhw` | 0 | — | — | 0（总 3 节点） | 无 | N/A（未走到时间线路径） |

- T1/T4 的工具结果 100% 为 `{"ok":true,"nodeId":"vt_…","trackCount":2,"estimatedVisualDurationSec":10}`，**零 `empty envelope`**、零 `ok:false` 业务失败。
- **T1 最关键**：调用 **3 次**（模型反复重试）却只产出 **1 个** `vt_` 节点 ⇒ 修复前该场景正是「3 次调用 → 3 个重复节点」。

**⇒ X1 判定：✅ PASS（n=2 有效样本，0 FAIL）。重复成片节点已消失，工具不再谎报失败。**

### 15.3 复测方法学沉淀（本次新踩的坑）

1. **判据口径**：runtime 侧拿到的是 `NestClient` **解包后**的业务载荷 ⇒ 成功 = `{"ok":true,nodeId,…}`（**没有 `code` 字段**，`code` 在 HTTP 外层已被消费）；失败 = `{"ok":false,error:"… empty envelope"}`。**按 `"code":0` 匹配工具层结果永远 0 命中**（我第一版判定器就踩了）。
2. **结果体是 JSON 字符串包过的** ⇒ 内部引号是转义的（`\"ok\":true`）⇒ 匹配前必须反转义。
3. **探针侧两处硬伤（均为重建后引入，非产品缺陷）**：
   - 侧栏 `f.click()` **只点一次**——`dispatchEvent(click)` + `click()` = 开关两次 = 又关上 ⇒ `send=NO_SEND` ⇒ 消息压根没发出去。
   - **plan 模式的确认入口不是按钮**：`propose_plan` 走 `registry.waitForUser`（`services/pi-runtime/src/tools/propose-plan.ts:130`），用户响应入口是**在对话里回复** ⇒ 只会点 `proposal-card` 的探针必然等满 `ASK_USER_TIMEOUT_MS` ⇒ 服务端返回 `decision:"timeout"`。修法：检测 `plan_proposed`/`waiting_user{status:'waiting'}` 时用 `POST /api/agent/chat/conversation`（body `{sessionId, message, threadId?}`）自动推进。
4. **T1/T4/T2/T3/T5 的探针自证字段**：`send=CLICKED`、`confirmClickCount=1/2`（真点了「落锚生成」）、`autoContinueCount=3` ⇒ 探针确实代替了真实用户；**样本有效性先看这三个字段，再谈产品结论**。
5. **N/A 必须显式排除、不计入分母**：n=5 中 3 轮未走到 `video_timeline_create` ⇒ 有效样本 n=2，如实报告。
6. **内部端点 service token 的环境变量名 = `LNKPI_NEST_SERVICE_TOKEN`**（不是 `INTERNAL_SERVICE_TOKEN`/`SERVICE_TOKEN`；猜错 ⇒ 401 `Invalid service token`），header 仍是 `x-lnkpi-service-token`（非 Bearer）。

### 15.4 遗留（新发现，与 §4 的包络缺陷无关）

- ⭐ **行为路由问题**：用户说「两个镜头剪成一条成片连着播」，模型**即便已 `load_skill(video-timeline-editing)` 也常不走 `video_timeline_create`**（T2/T3/T5 三轮）⇒ 走「建两个独立视频节点」路线。**这不是包络缺陷**（包络已修且已复测 PASS），是 skill 触发/路由仍不够强 ⇒ 建议**独立立项**，不要与 #1082 混账。
- ⭐ **准备阶段自我终止**（§14.1 F1–F4 同型）：T3 停在 `get_generation_status` 循环等生成完成，回合未走到时间线 ⇒ 探针超时；本轮未取得「回合自行收工」的服务端证据，**不下结论**。

---

## 16. 【P1 复采】受控复采 n=4 ⇒ 零感知 4/4，确定性结构缺陷成立

> ⛔ **本节结论已被 §17 订正为不成立**（判据失真 + 实验装置绕过 Nest reaper 真实触发链）。
> 原文保留供复盘，**不要据本节下结论**——见 §17。

> §14 用 n=2 受控实验把 P1 定性为结构性缺陷。本节按「3–5 例确认可复现性」的要求复采，
> 并**先交代自然路径为何没产出样本**（避免把「拿不到失败样本」误读成「P1 不可复现」）。

### 16.1 自然路径复采（F1–F5）：**触发器失效**，不是「不可复现」

| 轮次 | 会话 | 生成终态 | 说明 |
|---|---|---|---|
| F1 | `cmxeh8h2o03jooh014vwcylo7` | 4×`completed`（`agnes-image-2.1-flash`） | 图全成，末帧因提议守卫未重复发起 |
| F2 | `cmxehjw22045aoh01t3rbgoo1` | 2×`completed`（`agnes-video-2.5-flash` + image） | 视频成功 |
| F3 | `cmxehmtkl04caoh01v9rd8jwi` | 1×`generating`（`agnes-video-2.5-flash`） | 等渲染中 |
| F4 | `cmxehqyt104ngoh0150sqlzg4` | 1×`completed`（image） | 视频节点模型换成 `seedance-2.5-flash` |
| F5 | `cmxehxrpi051voh01v1v0em1l` | 0 | 停在确认卡，用户未点 |

⇒ **5 轮零失败终态** ⇒ 自然路径拿不到失败样本。

**根因（回代码核实，非印象）**：

- `packages/agent/src/tools/upstream-retry.ts`：**`403` 在 `NON_RETRYABLE`** ⇒ 才会立即落 failed；而 **`503 video_queue_full` 在 `RETRYABLE`**（连同 429/5xx/ETIMEDOUT 等）⇒ 平台有健康重试机制 ⇒ 窗口内 `status=generating` 是**正确行为**，最终常转 `completed`。
- `packages/shared/src/studioModelCatalog.ts`：`agnes-video-2.5`（完整版，line 333）仍在目录，但**默认是 `agnes-video-2.5-flash`**（line 540）⇒ 路由到 flash 档 ⇒ **不再触发 403 配额耗尽**。
- runtime 近 600 行日志统计：**429×1 / 503×13 / 零 403** ⇒ 佐证。

⇒ **要拿自然失败样本需恢复可靠触发器**（如让账号欠费、或临时下架某模型）——**属环境准备，需单独决策**，不擅自改生产配置。

### 16.2 受控复采（n=4）：确定性零感知

装置（`p1-controlled-resample.py`，每例**全新 idle 会话**，避免状态污染）：

1. `POST /api/sessions` 建会话 → ⭐ **新会话没有 thread**（threadId 与画布 sessionId 解耦）⇒ 必须先 `POST /api/agent/chat/conversation` 发一条消息建 thread，再等 `turn_settled` ⇒ **进入 idle 条件**（这正是「回合外终态通报」的真实场景）。
2. runtime pod 内 `POST http://127.0.0.1:8100/sessions/:sid/notify-generation`（**无鉴权**，内网），body `{nodeId, status:'failed', kind:'视频', error:'受控实验第N例'}` ⇒ 返回 `{"delivered":true}`。
3. 观察 90s：判据 = **对话事件数是否增加** + **是否出现失败/受控实验文本**；并核对生产指标 `pi_runtime_notify_generation_terminal_total{outcome="delivered"}` 与 `pi_runtime_queue_ops_total{op="enqueue",kind="followUp"}` 的 Δ。

| case | session | 事件数变化 | 用户看到失败文本 | `delivered` Δ | `enqueue followUp` Δ | 判定 |
|---|---|---|---|---|---|---|
| 1 | `cmxei8km905bfoh01qrewjr2v` | 5 → 5 | ❌ 无 | +2 | +2 | ❌ **零感知** |
| 2 | `cmxeiapkl05cdoh019ndion25` | 5 → 5 | ❌ 无 | +1 | +1 | ❌ **零感知** |
| 3 | `cmxeicuft05d3oh01454lt9j2` | 5 → 5 | ❌ 无 | +1 | +1 | ❌ **零感知** |
| 4 | `cmxeif37405dvoh01aql0wc62` | 5 → 5 | ❌ 无 | +1 | +1 | ❌ **零感知** |

⇒ **通报被 runtime 接受并入队（指标每次 +1），却从未抵达用户（事件数零增长、无失败文本）**。

### 16.3 结论

| 事项 | 结论 |
|---|---|
| 可复现性 | ✅ **累计 n=6 全部零感知**（§14 的 n=2 + 本节 n=4）⇒ **确定性丢失**，非概率竞态 |
| 修代码 vs 改契约 | ✅ **修代码**（`followUp` 语义与「回合外终态通报」天然不匹配，见 §14.5 根因链） |
| 修法候选 | ① idle 时直接 `lane.prompt(text)` 开一轮并绕过验收门禁；② 改走 `steer`（语义＝「立刻接话」，边界更宽）；③ 给 `lane.followUp` 补「idle 也落地」 |
| **必需配套** | ⭐ **补 `observeQueueOp("drain", …)` 的成功/失败埋点**（现仅 `stale_dropped` 分支有）⇒ 否则修完**无法证明修好了**（排空是否送达在生产上不可观测） |
| 待决策 | 修法三选一 + 是否同时做「自然失败触发器」的环境恢复（§16.1） |

### 16.4 执行层踩坑（**均为本地脚本，非产品缺陷**）

① 多行 SSH 命令被本地 `/bin/sh` 拆解 ⇒ 改用 `subprocess.run([...argv])` **不经 shell**；
② JS 传给远端 node 的引号地狱 ⇒ **base64 传输**（`node -e "eval(Buffer.from(process.argv[1],'base64').toString())" <b64>`）；
③ Python f-string 里的 JS 花括号会被 Python 解析 ⇒ 改普通字符串拼接；
④ `urllib` 返回 bytes ⇒ 需 `json.loads(body.decode())`；
⑤ **新会话没有 thread** ⇒ 复采脚本必须先建 thread 再等 `turn_settled`，否则 403。

---

## 17. 【P1 判决订正】§14 / §16 的「确定性结构缺陷」结论**被证伪**——是探针判据失真，不是产品缺陷

> ⚠️ **本节订正 §14 与 §16 的结论**。§14（n=2）与 §16（n=4）合起来断言
> 「回合外生成终态通报确定性丢失、用户零感知、需修代码」——**该结论不成立**。
> 根因不是产品，是**探针判据（尺子）本身就量错了对象**。
> 本节是「先校准尺子再下结论」纪律的一次真实触发：尺子没校准就下了定性结论，
> 且该定性结论还进了 master（PR #1085）。订正留档，不做静默改写。

### 17.1 订正的触发点：一次不该忽略的反证

在 §16 复采后继续查 P1 的**代码级机制**时，出现了一个与 §16 直接矛盾的观察：

对 §16.2 表里被判「❌ 零感知」的 **case 3（`cmxeicuft05d3oh01454lt9j2`）** 与
**case 4（`cmxeif37405dvoh01aql0wc62`）**，直接读 pi-runtime 的服务端快照
（`GET /sessions/:id/snapshot`，即 `lane.watch()` 的服务端事实投影），得到：

```
=== cmxeicuft05d3oh01454lt9j2  queues= []
   user      "（准备中，稍等）"
   assistant "收到，随时待命。有需求直接说～"
   user      "[系统通报 · 回合外生成终态] 画布节点 video-p1probe-3 的视频生成失败，
              原因：受控实验第3例：模拟上游配额耗尽。……"
   assistant ""
   toolResult "{"ok":true,"data":{"nodes":[],"groups":[]}} …"
   assistant "核实完毕：当前画布为空，节点 `video-p1probe-3` 已不在画布上……
              该条生成失败（上游配额耗尽）的终态已确认，无需操作。"
```

⇒ **通报文案进了 transcript、模型调了工具核实节点、并向用户做了失败简报**。
「零感知」与同一批会话的服务端事实**直接冲突** ⇒ 必须先怀疑尺子，而不是继续加样本。

### 17.2 尺子失真的确切位置：读错了通道

§16.2 的判据是「`GET /api/agent/threads/:id/events` 的**事件数**是否增长」。

回代码核实（`apps/server/src/agent/agent.service.ts:3276` `appendAgentEvent`）：

- `AgentEvent` 账本**只在 `streamConversation` 的 SSE 事件漏斗内落库**
  （`appendAgentEvent` 是 `streamConversation` 内部的闭包，捕获 `traceSeq` / `currentPiEvent`）。
- 回合外简报轮（drain 派生）**不是任何用户 turn** ⇒ **没有 `streamConversation` 流经过它**
  ⇒ 它的 pi 事件**永远不进 Nest 侧 AgentEvent 账本**。
- ⇒ §16 读到的账本**必然停在第一轮**，「事件数 5 → 5、零增长」是**必然结果**，
  与「通报有没有送达」**无关**。判据量的是「账本长度」，声称要量的却是「用户是否感知」。

**真实用户走的是另一条通道**（`apps/server/src/agent/agent.controller.ts:660`
`GET /runs/events`，sessionId 维度、**独立于发起连接**）：

- 该端点直接订阅 pi-runtime 的 session 事件流，**不经过** `streamConversation` 漏斗
  ⇒ drain 派生轮次的事件**会**经它推给用户。
- 端点注释本身写明覆盖此场景：「① 本端：`chat/conversation` 在 `agent_end` 就收尾了，
  而 followUp 是在**收尾边界之后**才接住、由 pi-runtime `drainAfterRun` 派生出的新一代
  —— 那一段不在主流里」（`agent.controller.ts:651-653`）。

⇒ **§16 的探针读的是「主流账本」，而回合外简报在「旁听流」里。量错了对象。**

### 17.3 订正复采：真实用户通道 n=3 全部送达

装置 `~/.workbuddy/probes/p1-verdict-resample.py`（判据改为「真实用户通道」）：

1. 建 idle 会话（先发一条消息建 thread，等 `turn_settled`）；
2. ⭐ **保持 `/api/agent/runs/events` SSE 常驻订阅**（= 真实用户在场）；
3. runtime pod 内下发 `notify-generation`（`{"delivered":true}`）；
4. 三判据并采：① SSE 帧是否含失败文本 ② runtime transcript 是否含通报 ③ `delivered` 指标 Δ。

| case | session | ① SSE 文本到达 | ② runtime transcript 含通报 | ③ delivered Δ | 判定 |
|---|---|---|---|---|---|
| 1 | `cmxejj09m05hloh01b0hyqzq5` | ✅（45 帧） | ✅ | +1 | ✅ **送达** |
| 2 | `cmxejjkdv05i7oh01motakapm` | ⚠️ 关键词未命中（见下） | ✅ | +1 | ✅ **送达** |
| 3 | `cmxejmhhi05j3oh01gmbwyvbk` | ✅（54 帧） | ✅ | +1 | ✅ **送达** |

⇒ **真实用户通道 3/3 送达**（判据②）。case 2 的①未命中是**关键词过窄**（模型说的是
「画布为空、节点不存在」而非「失败」），其 transcript 明确含通报与简报 ⇒ 仍是送达。

再跑一轮**更严判据**（判据＝SSE 帧里出现模型的**失败简报**文本，逐帧落盘人工核对，
`~/.workbuddy/probes/p1-verdict-resample.py` v2）：

| case | session | SSE 帧含模型失败简报 | 判定 |
|---|---|---|---|
| 1 | `cmxejnkqx05jroh01xn6isxvp` | ✅「该视频生成因上游配额耗尽而失败，无需重触发」 | ✅ 送达 |
| 2 | `cmxejr3au05kloh01grmfwwma` | ✅「该视频生成因上游配额耗尽而失败，未产出任何内容」 | ✅ 送达 |
| 3 | `cmxejupto05lhoh0180gxt2us` | ✅「该视频生成已失败（上游配额耗尽），无需进一步操作」 | ✅ 送达 |

⇒ **v2 也是 3/3 送达**。注意「通报原文」不在 SSE 帧里是**正确行为**：
通报是注入 lane 的**内部 user 消息**（用户不该看到一串机器文案），用户该看到的是
**模型的简报**——而简报 3/3 都在。

### 17.4 落库侧独立验证：走 Nest reaper 真实路径

落库是另一条独立判据（`AgentMessage` 是展示层 SSOT，不落库 = 刷新即失）。
先查生产库**既有**回合外落库行（不经本次实验，纯存量证据）：

- `agentMessage` 中 `metadata` 含 `outOfTurn` 的行：**245 条**；
- 样例 `cmxehmtkl04caoh01v9rd8jwi` 的 `seq=6`：
  `视频生成失败了——上游服务限流（队列满），没有出片。费用和积分已自动退还。……`
  且 `metadata = {"outOfTurn":true}` ⇒ **生产真实路径下回合外简报一直在正常落库**。

再跑一次**完整端到端**（走 Nest 侧真实扫描链路，非直打 runtime）：

1. 生产库插入一条真实 `generationRecord`（`status='failed'`、有 `sessionId`/`nodeId`、
   无 `agentTurnNotified` 标记）——模拟一次真实生成的终态落库；
2. 等 Nest 的 reaper 巡检（`generation-reaper.service.ts:343` `notifyTerminalsOnce`
   → `notifyLateGenerationTerminals`）扫到它；
3. 查库核对。

结果：

- `generationRecord.metadata` → `{"agentTurnNotified":"delivered","agentTurnNotifiedAt":"…"}`
  ⇒ **Nest reaper 真实路径确实发了通报**；
- `agentMessage` 该线程 → 新增 `seq=3`，`metadata = {"outOfTurn":true}`，
  内容 `画布当前为空，未找到 video-p1e2e-probe；该视频生成已失败，节点不在画布上，无产物可查。`
  ⇒ **回合外简报正常落库 ⇒ 用户刷新后可见**。

⇒ 与 §16.2 探针会话（只有 seq=1/2、无 outOfTurn 行）对照，**差异的根因就是
「探针直打 runtime 绕过了 Nest reaper」** ⇒ Nest 侧 `onDelivered → projectOutOfTurnRuns`
（`agent.service.ts:359-366` / `483-484`）从未被触发 ⇒ 落库通道没启动。
**这不是产品缺陷，是探针装置绕过了真实触发链。**

### 17.5 订正后的结论

| 事项 | §14 / §16 原结论 | 订正后（§17） |
|---|---|---|
| 回合外终态通报是否送达 | ❌ 确定性丢失、用户零感知（n=6） | ✅ **送达**（真实用户通道 6/6：v1 3/3 + v2 3/3） |
| 是否为确定性结构缺陷 | ✅ 是 | ❌ **否**——是探针判据量错了对象（读主流账本，而非旁听流） |
| 是否要改 runtime 的 `followUp` 语义 | ✅ 三选一修法 | ❌ **不需要**——runtime 的 idle drain 兜底（含 `drainQueued` 非空 prompt 绕过验收门禁）**工作正常** |
| 是否需要补 `drain` 埋点 | ✅ 必需配套 | ⚠️ **仍值得补**（可观测性缺口真实存在，见 §17.6），但**不是修复本问题的前提** |
| 真实产品缺陷 | —— | ⚠️ **另有一处真缺陷**（落库侧，见 §17.6），与 §14/§16 描述的「丢失」不是同一件事 |

### 17.6 顺带查实的**两个真实缺口**（与 §14/§16 的定性无关，单独记账）

**缺口 A（可观测性，真实）**：`pi_runtime_queue_ops_total{op="drain",…}` 在生产**零行**
（实测：`enqueue` 56 行、`drain` 0 行）——`observeQueueOp("drain", …)` 只在
`stale_dropped` 分支埋点（`session-manager.ts:3053`），**排空成功/失败路径无指标**
⇒ 「排空是否送达」在生产上不可观测 ⇒ **这正是 §14/§16 判据无法自证的直接原因**：
没有 drain 指标，只能靠读一个无关的账本，量出错结论。**补埋点是应该做的**，
但它是「让尺子可校准」，不是「修产品缺陷」。

**缺口 B（落库时序，真实）**：`armOutOfTurnProjection`（`agent.service.ts:506`）在
**notify 之前**预挂订阅（等 SSE open ≤3s），`projectOutOfTurnRuns` 在
**delivered 之后**记账。两者之间若发生异常（arm 失败 / 订阅被 TTL 回收 /
runtime 在 notify 与记账之间重启），该轮简报就**既不实时推送、也不落库**。
生产有 `245` 条 `outOfTurn` 行说明**主路径正常**，但该时序窗口的失败无兜底、
无指标（无 `out_of_turn_projection` 失败计数）⇒ 属**信号缺口 + 窄窗口风险**，
需要独立立项评估（**不是** §14/§16 描述的那个缺陷）。

> ✅ **缺口 B 已闭环（可观测部分，B-1）**：规格 PR #1089（master `6f37ad16`）
> → 实施 PR（分支 `feat/gap-b-outofturn-observability`）⇒ 新增
> `GET /api/health/out-of-turn-metrics`，暴露 arm/project/accept 三类计数。
> 实施期**回代码逐行核实规格，发现并修正 7 处定位偏差**（规格 §2.5 勘误）——
> ⭐ 最关键的一条：规格原标注的丢弃点 `agent.service.ts:323` 的 `!bucket.sawStart`
> 是**不可达死代码**（`buckets.set` 全仓仅一处且 `sawStart` 恒为 `true`）
> ⇒ 照原规格埋点会让 `accept.dropped_no_agent_start` **恒为 0**
> ⇒ 生产取证会得出「窗口从未发生 ⇒ B-2 无需立项」的**假阴性**
> ⇒ **这正是 §17.7 第 1 条纪律的又一次复现**。
> ⭐ B-2（兜底路径）**仍待立项**：判据见缺口 B 规格 §6.3 的**联合判据**
> （`fallback_subscribe > 0` 且 `dropped_no_agent_start > 0` ⇒ 窗口 ① 确认发生；
> `arm.timeout + arm.expired + arm.failed = 0` ⇒ arm 从未失败 ⇒ 窗口 ① 前提不成立）。

### 17.7 方法学沉淀（本节最值钱的部分）

1. ⭐⭐ **判据必须先证明它量的是「你要量的那个量」**。§16 判据说要量「用户是否感知」，
   实现却在量「Nest 主流账本长度」——**两者在回合外场景下必然不同**。
   ⇒ 每次下定性结论前，先问：**「我的判据在『应该 PASS 的场景』下会不会 PASS？」**
   §16 的判据在 §15 已 PASS 的 X1 场景里也是「零增长」——**尺子本就没被校准过**。
2. ⭐⭐ **反证优先于加样本**：n=6 一致 ≠ 正确。当同一批样本的**服务端事实**与判据
   结论冲突时，先怀疑判据。§17.1 只需一条 `GET /sessions/:id/snapshot` 就能翻案，
   而 §14+§16 花了两个波次、六个样本。
3. ⭐ **「零感知」这类否定结论尤其危险**：它无法自证（看不到 ≠ 不存在），
   且**天然对判据偏差免疫**（判据量错对象时，它永远返回「零」）。
   ⇒ 否定结论必须配一条**正向独立通道**交叉验证（本例＝真实用户 SSE 通道 + 落库表）。
4. ⭐ **绕过了触发链的实验装置不能代表产品行为**：本轮探针直打 runtime 的
   `/notify-generation`，而生产真实路径是 `reaper → arm → notify → projectOutOfTurnRuns`
   ⇒ 装置简化本身就是偏差源。**实验装置必须复刻真实触发链**，否则测的是「被简化的世界」。
5. ⭐ **判据失真要留档，不能静默改写**：§14/§16 已在 master（#1085）⇒ 本节显式订正，
   并保留原章节原文（供后续复盘「尺子怎么坏的」）。
6. ⭐⭐ **规格里的行号标注也要核**——**写规格时凭印象标的代码位置，可能指向死代码**。
   缺口 B 规格标注的丢弃点 `agent.service.ts:323` 的 `!bucket.sawStart`：
   逐行核实发现 `buckets.set` 全仓**仅一处**且 `sawStart` **恒为 `true`**
   ⇒ 该分支**永不执行** ⇒ 照规格埋点 ⇒ 核心指标 `dropped_no_agent_start` **恒为 0**
   ⇒ 生产取证会得出「窗口从未发生 ⇒ 无需立项」的**假阴性**。
   ⇒ **规格写完后、实施前，必须逐处回代码核对可达性**（不是核对「行号对不对」，
   而是核对「这条路径真的会被走到吗」）。
   ⭐ 配套手法：**变异自检**——把埋点移回不可达位置，测试必须变红
   （本次：6 个测试红 ⇒ 尺子确实能抓住这个假阴性）。
7. ⭐ **指标口径要写死「上界还是精确值」**：缺口 B 的 `dropped_no_agent_start`
   因订阅流**含主流 run 事件**（runtime `/sessions/:id/events` 不按 run 过滤）
   ⇒ 它是**上界**而非精确值 ⇒ 规格 §6.3 因此把「恒为 0 ⇒ 无需立项」的判据
   改成**联合判据**（`fallback_subscribe>0` 且 `dropped>0` ⇒ 确认发生；
   `arm` 三失败之和=0 ⇒ 前提不成立 ⇒ 强证伪）
   ⇒ **否定结论必须有多指标交叉，不能靠单指标恒零**（呼应第 3 条）。

### 17.8 遗留（下一波要做）

- ✅ **缺口 A 已闭环（12-08 §18）**：规格 PR #1087 → 实施 PR #1088（master `c823831d`）
  → 部署 tag `6f37ad16` → 生产取证 `drain` 指标由 0 行变为有数据行。
  ⇒ 「排空是否送达」**已可观测**。详见 §18。
- ✅ **缺口 B B-1 已闭环**（规格 PR #1089 → 实施 PR #1091 → master `dbdf5b27` → 已部署）
  ⇒ 新增 `GET /api/health/out-of-turn-metrics`（arm/project/accept 三类计数）。
  ⭐ 实施期发现规格有 7 处定位偏差（详见缺口 B 规格 §2.5 勘误），其中最关键一条：
  原规格标注的丢弃点是**不可达死代码** ⇒ 照原规格埋点会恒为 0 ⇒ **假阴性**。
  ⇒ **生产联合判据已判定：窗口①未确认 ⇒ B-2 暂不立项**（须持续观测）。
  详见 **§19**。
- ⚠️ §16.1 的「自然失败触发器」仍然无效（403 配额墙 / 默认走 flash 档），
  ⇒ **自然路径的失败样本仍拿不到**；但这**已不影响 P1 的定性**（P1 用受控装置即可定，
  而 §17 已证明受控装置必须走真实链路）。
- ⚠️ §16.2 探针脚本 `p1-controlled-resample.py` **须标记为作废**（判据量错对象），
  替代品为 `p1-verdict-resample.py`（真实用户通道 + 落库双判据）。

---

## 18. 【缺口 A 闭环】drain 排空路径可观测性补全 —— 尺子已可校准

> 承接：§17.6 缺口 A（「`observeQueueOp("drain", …)` 只在 `stale_dropped` 分支埋点
> ⇒ 排空是否送达在生产上不可观测 ⇒ **这正是 §14/§16 判据无法自证的直接原因**」）。
> 本节记录该缺口的**实施与生产取证**闭环。

### 18.1 为什么这是必须先补的那一块

§17.7 的方法学第 1 条已经点明：**判据必须先证明它量的是「你要量的那个量」**。
而 §14/§16 的判据之所以能把「送达」误判成「丢失」，根因不是判据逻辑写错，
而是**判据手上没有可用的信号**：

- 探针要回答「排空是否送达」，唯一的生产侧信号是 `pi_runtime_queue_ops_total{op="drain"}`；
- 而该指标当时**只覆盖 `stale_dropped` 一个分支** ⇒ 生产实测 `enqueue`=56 行、**`drain`=0 行**；
- ⇒ 「drain 指标缺失」**同时兼容**「排空成功」与「排空从未发生」⇒ **无法自证**
  ⇒ 只能改去读一个语义无关的账本 ⇒ 量出错结论。

⇒ **补埋点不是「顺手做的好事」，它是「让尺子可校准」的前提**：
不补，下一轮探针遇到同类问题仍会重犯同样的错。

### 18.2 实施内容（PR #1088，master `c823831d`）

规格：`docs/superpowers/specs/2026-12-08-gap-a-drain-observability-design.md`（PR #1087）。

**等价物检索结论（第一原则）**：上游 pi 内核**无 metrics 基础设施**
（`grep -rln "metrics|Counter|Histogram" vendor/.../agent/src/` ⇒ 空）⇒ 无上游等价物；
复用既有 `observeQueueOp`（`metrics.ts:339`）+ `queue_ops_total`（`metrics.ts:733-738`）
+ outcome 枚举（`metrics.ts:342`）⇒ **纯接线，不新建指标体系、不扩枚举、不造数据字段**。

**改动一：`queuedTriggerItems` 返回可区分的联合类型**

```ts
| { status: "ok"; items: Array<{ entryId; kind; text }> }
| { status: "read_failed" }
```

此前 `catch { return [] }` 把「`lane.watch` 读取失败」**伪装成「队列真空」**——
两者在调用方眼里完全同形 ⇒ 正常空闲与读取故障**生产上无法区分**。

**改动二：`drainQueued` 补齐全部 9 条退出路径**

| 路径 | 埋点 |
|---|---|
| `entry.draining` | `drain/queued/rejected` |
| `entry.compacting` | `drain/queued/busy` |
| 队列真空 | `drain/queued/empty` |
| watch 读取失败 | `drain/queued/not_found` ⭐ 与 empty 区分 |
| 全部过期 | 逐条 `stale_dropped` + 聚合 `drain/queued/stale_dropped` |
| **`lane.prompt` 成功（送达）** | **`drain/<kind>/ok`** ⭐ **此前完全无指标** |
| `lane.prompt` 撞 busy | `drain/<kind>/busy` |
| `lane.prompt` 真失败 | `drain/<kind>/rejected` |

kind 约定：动作级路径用 `queued`；消息级路径用该条消息自身 kind
（与既有 `stale_dropped` 粒度一致 ⇒ **可直接相减求排空成功率**）。

**零行为变更**：控制流、返回值语义、时序全部保持，仅新增 metrics 计数。

### 18.3 测试与变异自检

| 环节 | 结果 |
|---|---|
| 红测先跑（TDD） | T1–T9 全红（功能缺失）；**T10（纯行为断言）先绿** = 旧基线对照基准 |
| 新增测试 | `session-manager.queue-drain-metrics.test.ts`（T1–T10），10/10 绿 |
| 既有回归 | `queue-freshness` 断言同步更新：**只多一条聚合 `stale_dropped`**，逐条那条仍在原位、顺序不变（**只多不少、不放宽**） |
| 变异自检 ① | 移除 `ok` 埋点 ⇒ T3/T4 **红** |
| 变异自检 ② | 把 `read_failed` 伪装成 `empty` ⇒ T2 **红** |
| 全量 | **2270/2270 绿**（连跑两次）；`tsc --noEmit` 通过 |

⚠️ **一次假失败的记账**：全量首跑曾有 `progress-ticker.test.ts` 失败
（20ms 定时器 + 90ms 等待，**对 CPU 争用敏感**）⇒ 单跑 3/3 绿、
master 基线 worktree 全量 2260/2260 绿、我的分支连跑两次 2270/2270 绿
⇒ 判定为**负载抖动，非本次改动引入**（改前改后单跑均绿是直接证据）。

### 18.4 生产取证（三条独立证据）

**证据 A：代码真的进了镜像（不靠 grep 特征串，靠读生产 dist）**

```
$ kubectl -n pi-lnk-runtime exec $POD -- node --input-type=module -e "…"
read_failed 出现次数: 3
上下文: … | if (entry.compacting) { | this.metrics?.observeQueueOp("drain", "queued", "busy"); | return; | } |
      | const q = await this.queuedTriggerItems(lane); | if (q.status === "read_failed") { | …
```

⇒ 生产 pod 内的**真实 dist** 含新代码与埋点调用（`read_failed` 3 处）。

**证据 B：部署版本对账**

- 线上 helm `image.tag` = **`6f37ad16`** = 本次部署目标 tag；
- 部署流水线 `Verify dist content in image` = **success**（`feature_grep=read_failed`）；
- 回滚基准 = `a9c7579ef`（改 tag 即可回滚，无状态迁移）。

**证据 C：制造一次真实排空，看指标是否出现（核心验收）**

⚠️ 部署后 `queue_ops` 仍**无样本行**——这是**正确行为**（新 pod 进程级计数从零开始，
且部署后尚无队列操作），**不能**当作「没上线」。必须**制造一次真实排空**：

装置 `~/.workbuddy/probes/gapA-drain-metrics-probe.py`（路径与 §17.3 验证过的同一条）：
建 idle 会话 → `POST /sessions/:id/notify-generation`（`{"delivered":true}`）→ 查 `/metrics`。

| 判据 | 结果 |
|---|---|
| ① `pi_runtime_queue_ops_total{op="drain"}` 有数据行 | ✅ **2 行**（修复前生产恒为 0 行） |
| ② `drain/<kind>/ok` 出现（排空送达） | ✅ `drain/followUp/ok = 1` |
| ③ runtime snapshot 交叉验证 | ✅ transcript 含通报 + 工具调用 + 模型简报（排空确实开轮） |

实际取到的全部 queue_ops 行：

```
pi_runtime_queue_ops_total{op="drain",kind="followUp",outcome="ok"} 1
pi_runtime_queue_ops_total{op="drain",kind="queued",outcome="empty"} 1
pi_runtime_queue_ops_total{op="enqueue",kind="followUp",outcome="ok"} 1
```

⇒ 三行连起来**完整复现了 drain 的动作序列**：
`enqueue`（通报入队）→ 首次 `drain` 时队列还空（`empty`）→ 真正排空成功（`followUp/ok`）。

### 18.5 闭环后的结论

| 事项 | 闭环前 | 闭环后 |
|---|---|---|
| `drain` 指标（生产） | **0 行** | ✅ **有数据行**，`ok`/`empty`/`busy`/`not_found` 可区分 |
| 「排空是否送达」 | **不可观测** | ✅ **可观测**（`drain/<kind>/ok`） |
| 「队列真空 vs 读取故障」 | **无法区分** | ✅ `empty` vs `not_found` 分开 |
| 下一轮探针的判据 | 只能读**语义无关**的账本 | ✅ 可读**服务端事实**（drain 指标）+ 真实用户通道双判据 |

⇒ **尺子已可校准**。以后再问「回合外简报有没有送达」，
不必再靠读一个语义不同的账本去推断——`drain` 指标直接给答案。

### 18.6 顺带确认的两件事（非本次改动，记账备查）

- 该探针会话在生产库只有第一轮消息（`seq=1/2`），drain 轮**未落库**
  ⇒ 与 §17.4 的机制一致（探针**直打 runtime**，绕过 `reaper → arm → notify → projectOutOfTurnRuns`
  ⇒ Nest 侧落库通道未启动）⇒ **不是缺陷**；
- 生产库 `generationRecord` 无探针残留；探针会话的 `agentMessage`/`agentThread`/`agentEvent`
  已清理（`before: {m:2,t:1}` → `after: {m:0,t:0}`）。

### 18.7 遗留

- ✅ **缺口 B B-1 已闭环**（§19）：纯可观测已上线并生产取证 ⇒ **窗口①未确认 ⇒ B-2 暂不立项**。
  遗留两个独立问题：① `agentTurnNotifyAttempts` 未持久化 ⇒ **无限重试**；
  ② `arm.timeout` 是混合信号 ⇒ 须按根因分桶（B-3）。
- ⚠️ 下一轮探针**必须改判据**：以 `drain` 指标 + 真实用户通道（`GET /runs/events`）为双判据，
  不再读 Nest 主流 `AgentEvent` 账本（§17.2 已证明它对回合外场景**必然**停在第一轮）。

---

## 19. 【缺口 B 闭环】回合外投影可观测性上线 + 联合判据判定 —— B-2 暂不立项

### 19.1 合并 → 部署 → 取证全链（PR #1091）

| 环节 | 证据 |
|---|---|
| 合并 | #1091 squash ⇒ master `dbdf5b27`（`gh api` 核实真实 HEAD） |
| master CI | run `48091682624` 全绿；**`Build monorepo` → `Unit and integration tests :: success`**（PR 绿 ≠ master 绿，必须另查 squash commit 的 check-runs） |
| 部署 | `deploy.yml` run `48091682429` 全绿；**线上镜像 tag = `dbdf5b2715c917da37408fd29bd87df7e3d0629a`（＝本次 squash SHA）** ⇒ 版本对账通过；单副本（不存在「端点读到别的实例」） |
| 部署范围 | 本轮只改 `apps/server` ⇒ **不涉及 pi-runtime**，无需 `runtime-deploy` |
| 端点 | `GET /api/health/out-of-turn-metrics` → 200；部署前 404，而**同 controller** 的 `notify-metrics` 200 ⇒ 路由区分度正确（404 是「代码未上线」而非路径写错） |

### 19.2 首读全空 ⇒ 先证明「有流量」，再谈「恒为 0」

部署后首次取数：`{"arm":{},"project":{},"accept":{}}`。

**不能**据此说「窗口从未发生」——否定结论天然对判据偏差免疫。先用 DB 独立核实流量：

- 最新终态 `generationRecord` 距今 **372 分钟**；近 10min / 1h / 6h 终态数 **均为 0**，近 24h 为 62；
- reaper 的回看窗是 10 分钟 ⇒ 窗内无候选 ⇒ `arm` 从未被调用 ⇒ **全空是「零流量」，不是「埋点失效」**；
- 佐证：容器日志近 40 分钟 **0 条** `out_of_turn_projection`。

### 19.3 尺子活性验证：埋点真的在计数（排除假阴性）

⭐ **进程内存型 metrics 不能用「另起进程 require 真实 dist」验证**——
`docker exec` 是**独立进程**（内存隔离），写入后端点读数不变（曾据此误判「端点读的不是同一实例」，
实为**探针方法错误**）。⇒ 只能用**真实业务流量**触发。

制造两个样本（受控手段，均已回滚/清理）：

| 样本 | 制造方式 | 读数 | 根因判定 |
|---|---|---|---|
| ① 旧会话 | 清 `metadata.agentTurnNotified` + `updatedAt=now`（`cmxehqyt104ngoh0150sqlzg4`，6.5h 前） | `arm.timeout = 2`（两次巡检各一次） | ⛔ **环境性 timeout**：runtime 会话目录已被 TTL 逐出 ⇒ `ensureLoaded` 404 ⇒ 订阅开不了。**与窗口①（订阅时序）无因果关系** |
| ② 新鲜会话 | 建会话 + 发消息建 thread ⇒ runtime `snapshot 200` ⇒ 插终态记录（须补 `userId`/`prompt` 两个 NOT NULL 字段） | `arm.armed=1` → `project.armed_consumed=1` → `accept.snapshot=1` ⇒ 日志 `out_of_turn_turn_persisted ... len=84` | ✅ **完整链路走通**：arm 成功 → project 消费 armed 上下文 → acceptor 捕获整轮 ⇒ **简报成功落库** |

样本②证明：**埋点接线在生产真实路径上确实生效** ⇒ 排除了「恒 0 是死代码/未接线」的假阴性风险。

### 19.4 联合判据判定（缺口 B 规格 §6.3）

| 判据 | 实测 | 结论 |
|---|---|---|
| 甲：`project.fallback_subscribe > 0` **且** `accept.dropped_no_agent_start > 0` ⇒ 窗口①确认 | `fallback_subscribe = 0`、`dropped_no_agent_start = 0` | ❌ **窗口①未确认** |
| 乙：`arm.timeout + arm.expired + arm.failed = 0` ⇒ 窗口①前提不成立 | `2 + 0 + 0 = 2` | ⚠️ 前提成立 ⇒ **不能称「已证伪」** |

⭐ **但 2 次 timeout 的根因已被甄别为「runtime 会话已消失」，不是订阅时序竞态**
⇒ `arm.timeout` **不能**充当窗口①的判据。

### 19.5 判定结论

- ⇒ **B-2（行为兜底路径）暂不立项**：窗口①在 n=2 的真实样本中**零发生**，
  且样本②证明 arm→project→落库链路在生产**完整可用**。
- ⚠️ **限定条件**（不可省略）：n=2 样本过小；`dropped_no_agent_start` 只在
  「arm 成功 + 简报轮产生 + 订阅没赶上 agent_start」时才会 +1
  ⇒ 判据乙不成立 ⇒ **须持续观测累积自然流量样本**后再复判。

### 19.6 顺带查实的两个独立问题（与 B-2 无关，单独记账）

1. ⚠️⭐ **无限重试（真实缺陷）**：`late-generation-notify.ts:344` 的「未到封顶」分支
   **只打日志、不把 `agentTurnNotifyAttempts` 写回 DB** ⇒ 下一轮巡检从 DB 读回 `undefined`
   ⇒ `nextAttemptCount` 恒返回 **1** ⇒ **永远达不到 6 次封顶**
   ⇒ **永不落 `undeliverable:session-gone` ⇒ 无限重试**。
   生产实证：两次失败日志都写「**第 1 次，下轮重试**」。
   附带代价：每轮多占一次 3 秒 `arm` 超时（arm 在 notify 之前）。
2. ⚠️⭐ **判据设计缺陷（建议 B-3）**：`arm.timeout` 是**混合信号**
   （「runtime 会话已消失」vs「订阅时序竞态」）⇒ 现有口径**无法**用它判窗口①
   ⇒ 须按根因**分桶**，否则未来永远无法用 timeout 判定窗口①。

### 19.7 方法学沉淀（补充 §17.7）

8. ⭐⭐ **「恒为 0」之前先证明「有流量」**：本次部署后首读全空，DB 独立核实
   「近 6 小时零终态生成」才敢说是零流量而非埋点失效。
   ⇒ **否定结论的举证责任在「先证有流量」**，不是「看到 0 就下结论」。
9. ⭐⭐ **进程内存型 metrics 只能靠真实流量验证**：`docker exec` / 另起进程
   `require` 真实 dist 写入 ⇒ 主进程读数**必然不变**（内存隔离）
   ⇒ 勿据此断言「端点与埋点不同实例」（那是探针缺陷）。
10. ⭐⭐ **制造真实样本必须保证「被观察对象存活」**：对已过期的 runtime 会话做实验
    ⇒ 得到的是**环境性信号**（`session not found` ⇒ arm timeout），
    不是产品信号 ⇒ **样本的可解释性优先于样本数量**。
11. ⭐ **探针缺陷当场标注、不得记成产品缺陷**：本轮两次探针 bug
    （插入脚本跑在 runtime pod 属 ESM `require` 不可用；缺 `userId`/`prompt` 两个
    NOT NULL 字段）均导致「计数不变」的假象 ⇒ 必须与产品缺陷分账。
12. ⭐ **混合信号要先分桶再用**：单一 outcome 把两种根因混在一起 ⇒
    既不能证明「发生过」，也不能证明「没发生过」。
13. ⭐⭐ **「返回 404」不等于「资源不存在」**：上一轮据 `session not found` 推断
    「会话目录已被 TTL 逐出」⇒ **磁盘证据推翻**（目录 1.3 MB 完好存在）。
    真实根因是 `ensureLoaded` 的**身份预检**（BYOK provider ≠ 平台默认 provider ⇒ 恒 false）。
    ⇒ **404 必须下钻到「哪一层判的假」**（内存 miss？磁盘 miss？身份不匹配？），
    否则会把「设计上的必然 404」误记成「资源被清理」。
14. ⭐⭐ **归因订正必须显式留档，不能静默改写**：本节保留了 §19.3 的原归因原文并标注「该归因错误」，
    理由与反证一并记录 ⇒ 供后续复盘「当时为什么会错」。
    ⚠️ 与 §17.7 第 5 条（判据失真要留档）同族：**结论错了也要留档**，否则复盘者会以为一开始就对。
15. ⭐⭐ **同一次计数变化要区分「探针残留」与「真实流量」**：本轮 `arm.timeout` 2→8，
    其中 2 次是上一轮探针残留、6 次是真实用户 video 记录 ⇒ 若不逐条对齐日志与计数，
    会把**探针自己制造的信号**当成**产品缺陷发生率**（本轮它恰好指向了真缺陷，但归因过程不能靠运气）。
    ⇒ **计数变化必须逐条回日志对齐**（本例 8 = 2 + 6 精确吻合，是自洽性校验）。

### 19.8 【2026-12-08 16:36 生产复读】新证据：根因归因**订正** + 无限重试获真实流量实证

> 本节是 §19.3–19.6 的**订正与补充**。上一轮把 `arm.timeout` 归因为
> 「runtime 会话目录已被 TTL 逐出」——**该归因错误**，本节用磁盘证据推翻并替换。
> 结论层面（B-2 暂不立项）**不变**，但 §19.6-1 的证据等级从「探针信号」升为「真实流量实证」。

#### 19.8.1 读数变化：`arm.timeout` 2 → 8

| 时点 | `arm` | `project` | `accept` |
|---|---|---|---|
| §19.3（首轮） | `timeout=2, armed=1` | `armed_consumed=1` | `snapshot=1` |
| **16:36 复读** | **`timeout=8, armed=1`** | `armed_consumed=1` | `snapshot=1` |

`fallback_subscribe` 与 `dropped_no_agent_start` **仍为 0**（未出现该键 ⇒ 计数为 0）⇒ 联合判据甲仍不成立。

#### 19.8.2 新增 6 次 timeout 的来源：**真实用户 video 记录**（非探针）

容器日志（`docker logs lnkpi-api`）与 metrics 计数**逐条吻合**（8 = 2 + 6）⇒ 日志与端点读的是同一实例、同一账本：

| 次数 | 时间(UTC) | 目标记录 | 类型 | 性质 |
|---|---|---|---|---|
| 2 | 15:52 / 15:53 | `cmxehsmfu04r5oh01edubne9z` | image | ⛔ **上一轮探针制造**（§19.3 样本①，已回滚） |
| **6** | **16:17:59 → 16:26:19**（每 2 分钟一次） | **`cmxewf0e90044mk01lh1jxyd2`** | **video（`agnes-video-2.5-flash`，duration=12）** | ✅ **真实用户流量**（非探针） |

⇒ ⭐ **无限重试缺陷首次在真实用户流量上被实证**：同一条记录连续 6 次失败，
日志**每次都写「第 1 次，下轮重试」** ⇒ `nextAttemptCount` 恒返回 1 ⇒ 封顶不可达（§19.6-1 定性完全成立，且证据等级由「探针信号」升为「生产真实流量」）。

⚠️ 同时暴露**第二个真实缺陷**：真实用户 video 记录在 16:17 落终态，
其会话**在内存中已不存在** ⇒ `notify-generation` 恒 404 ⇒
**该用户的「视频已完成」简报在 16:17–16:26 间一直投递不出去**（每 2 分钟重试一次，共 6 次）。

#### 19.8.3 ⭐ 归因订正：不是「TTL 逐出」，是 **BYOK 身份预检必 false**

上一轮据「runtime 返回 404」推断「会话目录已被 TTL 逐出」⇒ **该推断错误**。磁盘证据：

```
/data/sessions/cmxdftefb00rno001nw6n5nas-a38b2df7/
  ├── events.jsonl   (1.3 MB)
  ├── meta.json      ← 目录**确实存在**
  └── sessions/
```

⇒ **会话从未被删除**。真正的原因是 `ensureLoaded` 的**身份预检**
（`session-manager.ts:1205-1227`）：

- `meta.json` = `{"provider":"byok-ea8288a2e48b","model":"agnes-2.5-flash"}` ⇒ **BYOK 身份**；
- `ensureLoaded` 用 `modelFactory(undefined)` 取**平台默认身份**（`assembleModelFromEnv` ⇒ `providerId="agnes"`）
  去比 `isSameLlmIdentity`（`session-manager.ts:953-955`，**provider 与 model 都要相等**）
  ⇒ `byok-ea8288a2e48b` ≠ `agnes` ⇒ **恒 false** ⇒ 恒 404。

⭐ **规模实测**（runtime 磁盘 135 个会话目录，133 个有 `meta.json`）：

| provider \| model | 会话数 |
|---|---|
| `byok-ea8288a2e48b` \| `agnes-2.5-flash` | **132** |
| `agnes` \| `agnes-2.5-flash` | **1** |

⇒ **磁盘上 99.2% 的会话都是 BYOK 身份** ⇒ 只要会话不在内存（TTL 逐出 / pod 重启），
`ensureLoaded` **必然**返回 false ⇒ 该会话上的任何回合外补投都必然 404。

⚠️ 但这**不是意外**：`app.ts:445-446` 的注释已写明该限制与配套兜底——
「*BYOK 会话身份预检必 false（apiKey 不落盘红线）⇒ 仍 404，由 Nest L1 deferred push
在会话复活后补投——两条腿正好互补，缺一不可*」
（`apiKey` 不落盘是安全红线 ⇒ 无法从 meta 复原 BYOK 身份 ⇒ 预检必然失败 ⇒ **设计上只能如此**）。

⇒ **订正后的准确表述**：`arm.timeout` 的根因是
「**会话已离内存（TTL 逐出 / pod 重启）且为 BYOK 身份 ⇒ 身份预检必 false ⇒ 恒 404**」，
**不是**「目录被删」。

#### 19.8.4 丢失是否永久？——不永久，但有 24h 窗口与「会话不复活即真丢」两个边界

L1 store-and-forward 兜底链核实（`late-generation-notify.ts:395-483`）：

- L1 在**用户下一轮发言**（`agent.service.ts:3733`，`prompt` 被接受 ⇒ 会话已 `create`/`resume` 复活）时触发；
- 查询窗口 `maxAgeMs` 默认 **24h**（`LATE_NOTIFY_INJECT_MAX_AGE_HOURS`）⇒ 落终态后 24h 内复活仍可补投；
- 本例窗口截止 **2026-12-09T16:17:56Z**。

⇒ 两条边界必须同时记下：
1. ⛔ **会话 24h 内不再复活 ⇒ 该简报永久丢失**（无 marker、无兜底）；
2. ⚠️ **L1 补投只在「用户再说话」时触发** ⇒ 用户不回来 = 永远不补投 ⇒
   本例中该视频记录的会话最后一条用户消息在 **2026-12-07T15:51:53Z**（距视频落终态 **24.43 小时**）
   ⇒ **用户自视频完成后未再发言** ⇒ 目前简报**尚未送达**，处于「等复活」状态。

#### 19.8.5 判定结论（不变，但依据更硬）

- ⇒ **B-2 仍暂不立项**：`fallback_subscribe=0` 且 `dropped_no_agent_start=0`（8 次 timeout 全部是
  「会话已离内存 + BYOK 身份预检 false」，**与窗口①无因果关系**）⇒ 窗口①仍未确认。
- ⇒ 但 **§19.6-1（无限重试）证据等级升级**：不再是「探针信号」，而是**真实用户 video 记录**上的连续 6 次失败实证。
- ⇒ **§19.6-2（B-3 分桶）从「建议」升为「必需」**：本轮正是分桶价值的最强证据——
  `arm.timeout=8` 里混了两种完全不同的根因（探针 vs 真实用户），
  若不按根因分桶，**任何基于 timeout 的窗口①判定都会被污染**。

### 19.9 遗留

- ⭐ **B-2 暂不立项**（窗口①未确认）；**须持续观测** `GET /api/health/out-of-turn-metrics`
  累积自然流量样本后复判（`dropped_no_agent_start` 首次非零即重新立项）。
- ⚠️ **独立立项①**：`agentTurnNotifyAttempts` 未持久化 ⇒ 无限重试（§19.6-1）。
  ⭐ **证据等级已升级**：真实用户 video 记录上连续 6 次失败、每次都写「第 1 次」（§19.8.2）⇒ **生产实证**。
- ⚠️ **独立立项② / B-3**：`arm.timeout` 按根因分桶（§19.6-2、§19.8.5）——
  本轮 8 次 timeout 混了「探针残留」与「真实用户 BYOK 会话离内存」两种根因 ⇒ **分桶从「建议」升为「必需」**。
- ⚠️ **独立立项③（本轮新增）**：**BYOK 会话离内存后回合外简报的兜底缺口**（§19.8.3/§19.8.4）——
  ①`ensureLoaded` 对 BYOK 恒 false ⇒ 磁盘会话存在也 404（**设计上如此**，apiKey 不落盘红线）；
  ②L1 补投只在**用户再发言**时触发 ⇒ **用户 24h 内不回来 ⇒ 简报永久丢失**；
  ③本例真实用户 video 记录正处「等复活」状态（窗口截止 2026-12-09T16:17:56Z）。
  ⇒ 需决策：是否接受「用户不回来即丢」，或需另设兜底（如前端轮询 / 站内待办）。
- ⚠️ 本轮生产取证遗留：探针会话 `cmxevs8de001smk01386s5tfp` 保留（内部测试账号）；
  探针 `generationRecord` 已删除；样本①目标记录 `cmxehsmfu04r5oh01edubne9z`
  已**完全回滚**（`updatedAt` + `metadata` 逐字还原）。
- ⚠️ **本轮未做任何生产写操作**：全部取证为只读（日志 / DB `readOnly` 查询 / runtime GET），
  未回滚、未改样本①、未触碰真实用户 video 记录 `cmxewf0e90044mk01lh1jxyd2`。
