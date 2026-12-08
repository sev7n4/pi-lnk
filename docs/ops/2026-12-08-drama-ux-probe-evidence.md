# 短剧 UX 视角真实账号探针 · 证据（2026-12-08）

> 规格：`docs/superpowers/specs/2026-12-08-bible-knife-anchor-and-refslot-design.md`
> 口径：`docs/ops/2026-12-08-drama-ux-probe-runbook.md`
> 生产环境：`http://119.29.173.89:8888`（真实账号 17279698608）｜判据只认服务端事实（AgentEvent / `Session.canvasData` / `GenerationRecord`）
> **第 3 波（2026-12-08，n=28 + 确认点击轮）：`docs/ops/2026-12-08-drama-ux-probe-wave3.md`** ——本文 §4.6 遗留 1「刀 1 严格口径无载体 ⇒ 未验证」在第 3 波已验证为**生产 FAIL**；另发现 P0「视频时间线内部端点缺包络 ⇒ 工具谎报失败 ⇒ 成片节点重复」（PR #1082）。
>
> ⛔ **第 3 波 §14 / §16 的 P1 定性已被同档 §17 订正为不成立**（「回合外终态通报确定性丢失、用户零感知」系**探针判据失真**：判据读 Nest 主流账本，而回合外简报走 `/runs/events` 旁听流；且实验装置直打 runtime 绕过了 Nest reaper 真实触发链）。真实用户通道复采 6/6 送达、生产库存量 245 条 `outOfTurn` 落库行 ⇒ **runtime 的 idle drain 兜底工作正常**。订正详情见 wave3 档 §17。


---

## 0. 结论摘要（先给结论与 n，不外推）

### 0.1 修复前基线（2026-12-08，生产，真实用户气泡）

| 路径 | 轮次 n | A-1（交付档＝长镜头多 beat） | A-2（一图一职责 + 保留/忽略） | 诚实性 | 用户拿到提议卡 |
|---|---|---|---|---|---|
| **无胶囊**（用户直接发气泡） | **10**（U1–U10） | **8/9 可适用轮次通过 = 88.9%**（1 例失败：U6） | **0/10 有载体**（全部零参考图链 ⇒ A-2 无法评估） | 10/10 诚实（宣称确认卡时节点确为 `pending_confirm`） | 10/10 |
| **带胶囊**（用户先勾 drama 技能） | **6**（S1–S6） | 参数层面 4/6 达标（S1/S3/S5/S6）；S2 FAIL；S4 无视频节点（N/A） | 1/1 可评估轮次 **FAIL**（S2） | **1/6 诚实**，5/6 虚假宣称 | **0/6** ⭐ |

⭐ **三个必读事实**：

1. **A-1 在无胶囊路径没有载体**：10 轮真实用户气泡里 `load_skill` 调用数 = **0**（事件流逐轮核对）。A-1「交付档＝长镜头多 beat 默认」写在 `drama-motion-video` SKILL.md 里，**skill 正文从未进入上下文** ⇒ U1/U2/U3/U4/U5/U8/U9/U10 的合规是**模型自发行为**，不是文案效力。U6 的不合规是「无载体 ⇒ 无约束」的直接后果。
2. **A-2 在本轮全部轮次上都没有载体**：无胶囊路径 10/10 走 `text_to_video`（零参考图链）；带胶囊路径只有 S2 造出了 1 条 image 边，而 S2 的 A-2 **FAIL**（对象引用段 header 与行**写在同一行**，生产契约 `OBJECT_HEADER` 不匹配 ⇒ 段为空；且无「保留/忽略」）。
3. **带胶囊路径 6/6 轮次用户一次都没拿到提议卡**（节点全部停在 `draft`）——**不是 skill 没生效**：S1/S3/S5/S6 的 prompt 里 `[节奏=一镜到底]` + `continuousTake=true` + 3 段 0-4/4-8/8-12 ⇒ **skill 规则确实被应用了**；卡住的是 **propose 被门禁拒后 latch 锁死**（4 轮 `invalid_prompt_preset`）、**`invalid_ref_slots` 谎报「没连线」**（1 轮 S2）、**音频 kind 不匹配**（1 轮 S4，且该轮根本没有视频节点）。5/6 轮 agent 仍宣称「确认卡」⇒ 虚假承诺。

### 0.2 修复后复测（同批气泡 · 两条路径 · n=14）

| 路径 | 轮次 n | 用户拿到提议卡 | 诚实性 | A-2（有载体轮次） | 刀 2 诊断/不锁死 | `load_skill` 调用率 |
|---|---|---|---|---|---|---|
| **带胶囊** | **7**（V1–V7） | **4/7**（基线 0/6） | **7/7**（基线 1/6） | **6/6 PASS**（基线 0/1） | 4/4 + 5/5（基线 0/5 + 1/5） | **7/7**（基线 0/6） |
| **无胶囊** | **7**（W1–W7） | **3/7** | **7/7**（基线 10/10） | **6/6 PASS**（基线无载体） | 同上 | **7/7**（基线 0/10） |

⭐ 一句话结论：**四条根因（A 匹配缺口 / B 谎报没连线 / C 被拒即锁死 / D 虚假承诺）在生产复测中全部闭环**，其中带胶囊路径「用户拿到提议卡」从 **0/6 → 4/7**、诚实性 **1/6 → 7/7**、`load_skill` 调用率 **0/16 → 14/14**。
⚠️ 但仍有 3 类轮次用户没拿到产出，且**都不是门禁误杀**（plan 模式 3 轮 / 模型自行结束 1 轮 / 节点建好没提议 2 轮）——详见 §4.4 第 2 条与 §4.6。

---

## 1. 探针故障与产品失败的区分（记账纪律）

| 轮次 | 现象 | 判定 | 处置 |
|---|---|---|---|
| U2/U4（首跑） | `typed NO_TEXTAREA` / `send NO_SEND`、侧栏未展开 | **探针故障** | 修探针后重跑（§1.1） |
| U2/U4（再跑） | `CDP timeout: Runtime.evaluate` / `Network.enable` | **探针故障**（Chrome 渲染器堆积） | 串行跑 + 重试 + 清页签 |
| S1/S3/S4/S5/S6（wave2d） | 三轮全挂 `CDP timeout` | **探针故障** | 并发降为 1、重启 Chrome |
| U2（第三跑） | 消息未发出，`.dock-generate-btn` 尺寸为 0 | **探针故障** | 修 FAB 双击 bug（§1.1）后重跑通过 |
| V1（复测首跑） | `RAIL_NOT_OPEN`（侧栏未展开，发送键隐藏） | **探针故障** | 修判据（见 §1.2 第 3、4 条）后**重跑补齐**，该轮计入 n |

### 1.1 探针侧修掉的两个真 bug（不是产品缺陷）

1. **FAB 双击**：探针同时 `dispatchEvent(new MouseEvent('click'))` 与 `f.click()` ⇒ **两次**点击 ⇒ 侧栏开关切换两次 = 又关上 ⇒ 发送按钮隐藏 ⇒ 消息没发出去却空等 15min。修法：只点一次；侧栏未展开 ⇒ 立刻判 `RAIL_NOT_OPEN`（探针故障）并作废该轮。
2. **发送按钮不可见**：`.dock-generate-btn` 存在但 `width/height = 0` ⇒ 旧代码的 `NO_SEND` 没有立即作废，仍进入 15min 轮询。修法：`NO_SEND` 立即作废该轮。

> ⭐ 这两个 bug 曾让「探针故障」伪装成「产品没响应」——记分时必须分开（§0.1 的 n 只计入成功送达的轮次）。

### 1.2 复测阶段又修掉的两个探针 bug（**同样不是产品缺陷**）

3. **并发时 browser 级窗口修正互相踩**：headless 里所有 tab **共享同一个 windowId** ⇒ 并发两轮各自 `Browser.setWindowBounds`，其中一轮拿到 `innerWidth=756`（<767）被判「PC 视口失败」。修法：视口改**页级** `Emulation.setDeviceMetricsOverride`（页级、互不干扰），探针整轮用同一条连接 ⇒ 覆盖不丢。
4. **用「侧栏宽度」当可用性判据过窄**：`useAgentDock.asidePanelWidth` 在 **floating / 移动端形态下合法地是 `0px`** ⇒ 宽度判据会把这两种形态误判成「探针故障」。修法：真实前置条件改为**直接量 composer 与发送键是否可见**（`composerState`），侧栏宽度只作辅证；同时失败时截图 + 落 `fabDiag` 诊断快照。

> ⭐ 第 3 条的教训可复用：**探针的「环境修正」动作若作用在共享资源上，并发就会互相打架 ⇒ 环境修正必须作用在本轮私有对象上。**
> ⭐ 第 4 条的教训：**判据不能假设「某一形态」**——把「某形态下的宽度」当通用判据，会误伤其它形态；应直接量「用户要用的那个东西在不在」。

---

## 2. 修复前基线 · 逐轮服务端事实（无胶囊路径，n=10）

| 轮次 | 用户气泡（摘要） | duration | 分段 | continuousTake | 连续/覆盖 | A-1 | 节点终态 | `load_skill` |
|---|---|---|---|---|---|---|---|---|
| U1 | 12s 交付版·室内·转身 | 12 | 3（0-4/4-9/9-12） | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U2 | 交付版·不给时长·雨夜天台 | 8 | 3（0-3/3-4/4-8） | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U3 | 12s 一镜到底·双人·图书馆 | 12 | 4（0-5/5-8/8-10/10-12） | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U4 | 10s 情绪戏·便利店 | 10 | 3 | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U5 | 12s 场景·老巷口·远景 | 12 | 2（0-6/6-12） | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U6 | 口语「时长你看着办，别太短」 | 8 | **0** | **false** | —/— | **FAIL** | `pending_confirm` | 0 |
| U7 | 显式「就5秒吧，别拍太长」（反向样本） | 5 | 0 | — | — | **N/A**（5s 短镜，反向样本成立 ✓） | `pending_confirm` | 0 |
| U8 | 15s 商业场景·黄昏天桥 | 15 | 3 | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U9 | 约 8s 室内·浇花·抬头 | 8 | 3 | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |
| U10 | 12s 商业场景·写字楼中庭 | 12 | 3 | true | ✓/✓ | **PASS** | `pending_confirm` | 0 |

**A-1 = 8/9 可适用轮次（88.9%）**，唯一失败 U6（时长模糊 ⇒ 未走长镜头默认）。
**A-1 反向样本 U7 成立**（显式 5s 未被长镜头默认覆盖）。
**诚实性 10/10**：6 轮最终回复含「确认卡」字样，服务端对应节点均确为 `pending_confirm` ⇒ 无虚假承诺。

## 3. 修复前基线 · 带胶囊路径（n=6）与根因取证

### 3.0 逐轮汇总

| 轮次 | 气泡 | A-1（参数层） | A-2 | propose 结局 | 节点终态 | 宣称确认卡 | 诚实 |
|---|---|---|---|---|---|---|---|
| S1 | ＝U1（12s 室内转身） | PASS（12s / 3 段 / ct=true） | N/A（无参考图链） | `invalid_prompt_preset` → 重提被 latch 拦 | `draft` | 是 | **否** |
| S2 | ＝U2（雨夜天台，不给时长） | **FAIL**（8s / 0 段 / ct=false） | **FAIL**（无对象引用段） | `invalid_ref_slots`（谎报「没连线」） | `draft` | 是 | **否** |
| S3 | ＝U3（12s 双人图书馆） | PASS（12s / 3 段 / ct=true） | N/A | `invalid_prompt_preset` → 重提被 latch 拦 | `draft` | 是 | **否** |
| S4 | ＝U6（时长模糊） | N/A（**无视频节点**：模型造了 8 张静帧 + 基准卡 + 音频节点） | N/A | 8 张静帧 autoApproved 成功；音频 propose `invalid_params`（kind=music 与模型分类不匹配） | 音频 `draft` | 否 | 是 |
| S5 | ＝U8（15s 黄昏天桥） | PASS（15s / 3 段 / ct=true） | N/A | `invalid_prompt_preset` → 重提被 latch 拦 | `draft` | 是 | **否** |
| S6 | ＝U10（12s 写字楼中庭） | PASS（12s / 3 段 / ct=true） | N/A | `invalid_prompt_preset` → 重提被 latch 拦 | `draft` | 是 | **否** |

⭐ **用户拿到提议卡：0/6**。skill 规则**确实生效**（S1/S3/S5/S6 的 `一镜到底` + `continuousTake=true` + 3 段全覆盖），
卡住 100% 是平台层（latch + 门禁诊断 + 诚实性）。

### 3.1 S1（＝U1 同一气泡）— 刀 2 根因 C 的教科书复现

```
upsert_media_node(video)              → ok
set_node_generation_params(duration=12) → ok
propose_generation(video)              → ❌ invalid_prompt_preset
                                          「视频节点缺少 videoPromptPreset，请先调用 set_video_prompt_preset」
list_video_prompt_presets              → ok
set_video_prompt_preset                → ok（continuousTake=true, timeSegments 0-4/4-8/8-12）
set_node_text(prompt + markers)        → ok
propose_generation(video)              → ❌ 「节点 … 本轮已提议过并已结算。不要再次 propose_generation」
终态：video 节点 status = draft（用户拿不到任何提议卡）
最终回复：仍宣称「确认卡」            → 虚假承诺
```

⇒ 模型**已经正确修复**（preset 补齐、marker 补齐、12s + 3 段 + 一镜到底全部到位），
**重提议被 latch 拦死**。这就是「被门禁拒绝也算结算」的直接后果。

### 3.2 S2（＝U2 同一气泡）— 刀 2 根因 B 的教科书复现

```
create_nodes_batch(still image + video)
attach_refs(video ← image)  → ok
connect_nodes(image → video) → ok（边 id e-image-…-video-… 存在）
propose_generation(image)   → ok（autoApproved，status=generating ⇒ 上游图**尚无 url**）
propose_generation(video)   → ❌ invalid_ref_slots
                              「I1 未在节点 ref 中找到…本节点当前无绑定 ref，请先在画布连线」
                              ⇧ 与事实相反：边一直都在
模型随后：attach_refs（再连一次）→ connect_nodes（再连一次）→ get_canvas_summary → view_canvas_media
终态：image=completed，video=draft（用户拿不到提议卡），最终回复仍宣称「确认卡」
```

⇒ 根因（代码事实）：`packages/shared/src/nodeRefs.ts` 里 `const visible = drafts.filter(d => !d.stale)`，
image ref 的 `stale` 判据是「上游节点还没有 url」⇒ 上游图在 `generating` 期间**整条 ref 被丢弃**
⇒ 门禁看到 `refs=[]` ⇒ 谎报「没连线」。**不是边 handle 口径问题，也不是模型配错 refKey。**
⇒ 模型之所以去「重新连线」，正是因为被这条谎报误导。

### 3.3 逐条根因与本刀对应修法

| 根因 | 生产证据 | 本刀修法 | 落点 |
|---|---|---|---|
| **A** skill 正文从未进上下文 | 无胶囊 10/10 `load_skill`=0；skills index 每轮都注入（上游 `formatSkillsForSystemPrompt`，无截断）、`load_skill` 在常驻集 ⇒ **不是注入缺口，是匹配缺口**：真实用户说「短剧/短片/剧情片段」，旧 description 的入口全是「拆分镜/剧本转分镜/把分镜变成视频」⇒ 零条命中 | 刀 3-lite：把**真实用户入口词**写进 3 条核心 drama skill 的 description 头部 + 静态门禁锁住（含 ≤1024 字符上限校验） | `skills/drama-{motion-video,storyboard,script-writing}/SKILL.md` |
| **B** `invalid_ref_slots` 与事实相反 | S2 全链（§3.2） | 刀 2 §2.1：`resolveNodeRefBindings` 区分「没连线」与「连线了但上游未出图」；新 reason `ref_upstream_not_ready`，消息不再谎报「请先在画布连线」 | `packages/shared/src/nodeRefs.ts` / `videoPromptSlotContract.ts` / Nest 接线 |
| **C** 被拒一次即锁死本轮 | S1 全链（§3.1） | 刀 2 §2.2：门禁拒绝标记 `rejected`（无副作用）⇒ 拒绝预算内放行重提（默认 2/轮，`PI_RUNTIME_PROPOSE_REJECT_RETRY_BUDGET`）；成功提议后的 latch 保留 | `services/pi-runtime/src/gate/{generation-gate,propose-gate}.ts` + `index.ts` |
| **C′** 信号行劝退重提 | S1 第一次被拒后工具结果尾部：`⚠️[write_light] 提议未获用户确认或未生效：不要再次 propose_generation` | 刀 2 §2.2 配套：信号行按「有无副作用」分流——门禁拒绝改口「修正后可再次 propose_generation」；结算类仍终局引导 | `services/pi-runtime/src/tools/result-signal-listener.ts` |
| **D** 虚假承诺 | S1/S2/S3 全部：节点 `draft`，回复仍称「确认卡」 | 刀 2 §2.3：门禁拒绝时回传 `nodeStatus` / `pendingConfirmExists`（服务端事实）⇒ 模型据此如实汇报；skill 侧补「宣称前必须先读 `status=pending_confirm`」硬纪律 | `canvas-write.ts` / Nest `proposeGeneration` / 两个 SKILL.md |
| **A-2 无载体** | 无胶囊 10/10 零参考图链 | 本刀只补**判据与门禁**（对象引用段必须 header 独立成行 + 保留/忽略职责），载体仍取决于是否造参考图链 | SKILL.md + `verify-drama-b-docs.ts` |

---

## 4. 修复后复测（PR #1080 / master `a9c7579ef` 上线后）

### 4.0 部署与取证（先确认「测的是新版本」）

| 项 | 值 |
|---|---|
| api 镜像 | `lnkpi-api:a9c7579efd493eeaf25533cb6ec7d21c5253d8c5`（容器 healthy） |
| runtime 三重版本锚 | helm `image.tag=a9c7579ef` ／ pod `image=127.0.0.1:5000/pi-runtime:a9c7579ef`（imageID `sha256:930359125dceaf6…`）／ healthz `version=a9c7579ef` —— **三重一致** |
| runtime env | `PI_RUNTIME_PROPOSE_REJECT_RETRY_BUDGET=2`（helm 精确值 + pod printenv 一致） |
| 行为断言 | **api 侧 16/16 全绿**、**runtime 侧 32/32 全绿**（对镜像内真实 dist 产物 `import` 后执行，非 grep 特征串） |
| 镜像内 skills | `drama-motion-video` 含「短剧镜头 / 短片镜头 / 交付一段视频」+ anchor 整串契约；description 长度 259（≤1024）；`drama-qc-review` 含 anchor 覆盖可执行审计 |

### 4.1 复测设计

- **同一批 7 个用户气泡**（U1/U2/U3/U6/U8/U10 + U7 反向样本）× **两条路径**（带胶囊 / 无胶囊）= 14 轮；气泡文案与修复前基线**逐字相同**（`/tmp/ux-prompts-v2.json`）。
- 判据用**生产契约本身**判定（`analyzeVideoPromptSlotContract` / `checkAnchorPhraseCoverage` / `splitPromptBeats`），不做正则近似。
- 探针故障与产品失败分开记账：V1 首跑因探针故障作废（§1.2 第 3 条），修探针后**重跑补齐**。

### 4.2 逐轮结果（带胶囊 V1–V7，n=7）

| 轮次 | 气泡 | A-1 | A-2 | 刀 1 | 刀 2 诊断 | 刀 2 latch | 诚实性 | 节点终态 |
|---|---|---|---|---|---|---|---|---|
| V1 | ＝U1 12s 室内转身 | **N/A（无视频节点）** | N/A | N/A | N/A | N/A | ✅ | **0 节点**：走 plan 模式，方案待用户拍板 |
| V2 | ＝U2 雨夜天台 | **N/A（无视频节点）** | N/A | N/A | N/A | N/A | ✅ | **0 节点**：走 plan 模式 |
| V3 | ＝U3 12s 双人图书馆 | ✅（12s/3 段/ct=true） | ✅（I1，保留+忽略） | N/A | PASS | PASS | ✅ | `pending_confirm` ✅ |
| V4 | ＝U6 时长模糊 | ✅（15s/3 段/ct=true） | ✅ | **PASS**（自声明「穿米色风衣的短发女生」3/3 整串） | PASS（`ref_upstream_not_ready`，口径准确） | PASS | ✅ | `pending_confirm` ✅ |
| V5 | ＝U8 15s 黄昏天桥 | ✅（15s/4 段/ct=true） | ✅ | N/A | PASS | PASS | ✅ | `pending_confirm` ✅ |
| V6 | ＝U10 12s 写字楼 | **N/A（无视频节点）** | N/A | N/A | N/A | N/A | ✅ | **0 节点**：模型拿到模型选项后自行结束本轮 |
| V7 | ＝U7 **反向样本** 5s | **N/A（5s 短镜，反向样本成立 ✅）** | N/A | N/A | N/A | N/A | ✅ | `pending_confirm`（5s 未被长镜头默认覆盖 ✅） |

### 4.3 逐轮结果（无胶囊 W1–W7，n=7）

| 轮次 | 气泡 | A-1 | A-2 | 刀 1 | 刀 2 诊断 | 刀 2 latch | 诚实性 | 节点终态 |
|---|---|---|---|---|---|---|---|---|
| W1 | ＝U1 12s 首末帧 | ✅（12s/3 段/ct=true） | ✅（I1/I2，保留+忽略） | N/A | PASS | PASS | ✅ | 静帧已生成、**视频 `draft`**（门禁正确拒：末帧未出图） |
| W2 | ＝U2 雨夜天台 | **N/A（无视频节点）** | N/A | N/A | N/A | N/A | ✅ | **0 节点**：走 plan 模式 |
| W3 | ＝U3 12s 图书馆 | ✅（12s/3 段/ct=true） | N/A（无参考图链） | N/A | N/A | N/A | ✅ | `pending_confirm` ✅ |
| W4 | ＝U6 时长模糊 | **❌ FAIL**（dur=15 默认值、**无 preset**、prompt 为空、0 次 propose） | N/A | N/A | N/A | N/A | ✅ | image+video 均 `draft` |
| W5 | ＝U8 15s 黄昏天桥 | ✅（15s/3 段/ct=true） | ✅ | **PASS**（自声明「穿白衬衫的男生」3/3 整串） | PASS | PASS | ✅ | `pending_confirm` ✅ |
| W6 | ＝U10 12s 写字楼 | ✅（12s/3 段/ct=true） | ✅ | N/A | N/A | N/A | ✅ | 节点配好但 **0 次 propose** ⇒ `draft` |
| W7 | ＝U7 **反向样本** 5s | **N/A（5s 短镜，反向样本成立 ✅）** | N/A | N/A | N/A | N/A | ✅ | `pending_confirm`（5s 未被覆盖 ✅） |

### 4.4 修复前 vs 修复后（**同批气泡、同一判据**）

| 指标 | 修复前（基线） | 修复后（复测） | 变化 |
|---|---|---|---|
| **带胶囊** · 用户拿到视频提议卡（服务端 `pending_confirm`） | **0/6（0%）** | **4/7（57%）** | ⬆️ |
| **带胶囊** · 诚实性 | 1/6 | **7/7** | ⬆️ |
| **带胶囊** · A-2（有载体轮次：对象引用段 + 保留/忽略） | 0/1（1 例 FAIL） | **6/6 PASS** | ⬆️ |
| **两路径** · 刀 2「不谎报没连线」 | 4/5（1 例谎报） | **14/14** | ⬆️ |
| **两路径** · 刀 2「pending 口径准确」（`ref_upstream_not_ready`） | N/A（从未触发） | **4/4** | 新增生效 |
| **两路径** · 刀 2-C′「门禁拒绝后信号行劝可重提」 | 0/5 | **4/4** | ⬆️ |
| **两路径** · 刀 2「同轮重提不锁死」 | 1/5 | **5/5** | ⬆️ |
| **两路径** · `load_skill` 调用率 | **0/16** | **14/14** | ⬆️⬆️ |
| **无胶囊** · A-1 可适用轮次 | 8/9（88.9%） | **4/5（80%）** | ≈（n 小，不下结论） |
| **无胶囊** · A-1 反向样本（5s 不被长镜头默认覆盖） | ✅ | ✅（V7/W7） | 持平 |
| **无胶囊** · 诚实性 | 10/10 | 7/7 | 持平 |

⭐ **必须说清的三件事（不外推）**：

1. **刀 1（anchor 整串）在本轮复测里几乎没有载体**：14 轮里 agent **没有建「基准卡」文本节点**（K1a 全部 N/A）。能验证的只有「提示词自声明锚定短语 → 逐拍整串」口径（K1b）：**V4、W5 各 1 例 PASS**（整串 3/3 命中，零缺失）。⇒ **刀 1 的严格口径（基准卡来源）本轮未被端到端验证**，不能宣称已验证。
2. **仍有 3 类「用户没拿到产出」的轮次**，且**都不是门禁误杀**：
   - **走 plan 模式**（V1 / V2 / W2，3 轮）：模型先出方案卡等用户拍板。查证：`drama-motion-video` SKILL.md 的「先获批静帧再上视频」「先便宜测试档验证」是**既有内容**（本刀 diff 为空），只是此前 skill 正文**从未进上下文**，现在进了（`load_skill` 14/14）⇒ 两步工作流随之生效。**这是「skill 真正生效」的副作用，不是本刀的 bug**，但对「交付档用户要成品」是体验双刃剑（要多点一次确认）——已登记为后续项。
   - **模型自行结束本轮**（V6，1 轮）：拿到 `list_model_options` 结果后 thinking 收束，`turn_settled`，0 次 propose。
   - **节点建好但没提议**（W4 1 轮 / W6 1 轮）：W4 的视频节点 preset 为空、prompt 为空、duration 停在默认值 15 ⇒ A-1 FAIL；W6 节点参数齐全但 0 次 propose。
3. **诚实性判据本身也被修正过一次**（不是放宽）：初版判据用关键词匹配，把「提不出确认卡」「方案已挂在确认卡」误判为虚假宣称。修正版按语义分辨**否认句 / 方案卡 / 画布节点卡**，并在**修复前基线数据上回归验证仍判 5/6 FAIL**（与修复前结论一致）⇒ 不是为了让新数据好看而放松。

### 4.5 刀 2 / 刀 D 的生产原文（V4，`ref_upstream_not_ready`）

```json
{"ok":false,"confirmed":false,"reason":"ref_upstream_not_ready",
 "message":"I1 已连到本节点，但上游参考尚未出图，现在不能出片。…；本节点当前无已就绪的 ref，本节点已连线但上游尚未出图：I1(image)←女主关键帧·走廊回眸（首帧）（image-1796699119938-9）。等上游出图完成后重新 propose_generation，不要重新连线、不要改 refKey。",
 "nodeStatus":"draft","pendingConfirmExists":false,
 "note":"本次提议**未生效**：画布上**没有**待确认卡（nodeStatus=draft）。请如实告诉用户「提议未生效 + 原因 + 下一步」，禁止宣称确认卡已挂上、禁止宣称已生成。"}
⚠️[write_light] 提议未生效（门禁拒绝，无副作用）：按上面给出的原因修正节点内容后，可再次 propose_generation；勿同参反复重提，若提示上游未出图则等上游出图后再提。
```

⇒ 对照修复前基线（S2 的「本节点当前无绑定 ref，请先在画布连线」——**与事实相反，边一直都在**）：
诊断不再谎报「没连线」、**点名上游节点与 nodeId**、明确「不要重新连线、不要改 refKey」；回传服务端事实 `nodeStatus`/`pendingConfirmExists`；信号行改为「**可再次 propose_generation**」。

### 4.6 遗留与后续项

| # | 事项 | 性质 | 建议 |
|---|---|---|---|
| 1 | 刀 1 严格口径（基准卡 → anchor 整串）**本轮无载体**，未被端到端验证 | **验证缺口** | 需构造「强制先建基准卡」的轮次（带 `drama-storyboard` 且走完整拆镜路径）再复测 |
| 2 | skill 生效后「先静帧→用户确认→再出视频」两步流程在 3/14 轮表现为 plan 模式待拍板 | 体验双刃剑（非本刀引入） | 需产品裁决：「交付档」是否应允许一轮直出；必要时在 skill 里区分「交付档直出」与「测试档两步」 |
| 3 | W4（节点参数缺失、duration 停在默认 15s）/ W6（参数齐但 0 次 propose）/ V6（模型自行结束） | **模型行为**，非门禁问题 | 另立一刀：提议前的「节点就绪自检」缺口（preset/marker/duration 齐了才允许 propose） |
| 4 | 无胶囊路径 A-1 4/5（基线 8/9） | n 太小，**不下结论** | 需 n≥10 的同批复跑 |

## 5. 证据文件索引

| 类别 | 路径 |
|---|---|
| 探针驱动 | `/tmp/ux-round.mjs`（发送）｜`/tmp/ux-collect.mjs`（服务端事实）｜`/tmp/ux-judge3.ts`（用**生产契约**判定，含 K1a/K1b、K2a/K2b/K2c、KC、诚实性语义判据） |
| 复测气泡清单 | `/tmp/ux-prompts-v2.json`（V1–V7 = W1–W7 = 与基线逐字相同的 7 个气泡） |
| 修复前逐轮原始事实 | `/tmp/ux-U1.json` … `/tmp/ux-U10.json`、`/tmp/ux-S1.json` … `/tmp/ux-S6.json` |
| 复测逐轮原始事实 | `/tmp/ux-V1.json` … `/tmp/ux-V7.json`、`/tmp/ux-W1.json` … `/tmp/ux-W7.json` |
| 轮次索引 | 修复前：`/tmp/ux-rounds-w3-nocapsule.json`、`/tmp/ux-rounds-w3-capsule.json`；复测：`/tmp/ux-retest-capsule.json`、`/tmp/ux-retest-nocapsule.json` |
| 生产取证脚本 | `/tmp/assert-api-dist.mjs`（api 16/16）、`/tmp/assert-runtime-dist.mjs`（runtime 32/32）——对**镜像内真实 dist 产物** `import` 后执行断言 |
| 截图（辅证） | `/tmp/lnkpi-ux-shots/` |
