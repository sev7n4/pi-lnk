# 短剧 UX 视角真实账号探针 · 证据（2026-12-08）

> 规格：`docs/superpowers/specs/2026-12-08-bible-knife-anchor-and-refslot-design.md`
> 口径：`docs/ops/2026-12-08-drama-ux-probe-runbook.md`
> 生产环境：`http://119.29.173.89:8888`（真实账号 17279698608）｜判据只认服务端事实（AgentEvent / `Session.canvasData` / `GenerationRecord`）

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

### 0.2 修复后复测

见 §4（本刀 PR 合入并上线后回填）。

---

## 1. 探针故障与产品失败的区分（记账纪律）

| 轮次 | 现象 | 判定 | 处置 |
|---|---|---|---|
| U2/U4（首跑） | `typed NO_TEXTAREA` / `send NO_SEND`、侧栏未展开 | **探针故障** | 修探针后重跑（§1.1） |
| U2/U4（再跑） | `CDP timeout: Runtime.evaluate` / `Network.enable` | **探针故障**（Chrome 渲染器堆积） | 串行跑 + 重试 + 清页签 |
| S1/S3/S4/S5/S6（wave2d） | 三轮全挂 `CDP timeout` | **探针故障** | 并发降为 1、重启 Chrome |
| U2（第三跑） | 消息未发出，`.dock-generate-btn` 尺寸为 0 | **探针故障** | 修 FAB 双击 bug（§1.1）后重跑通过 |

### 1.1 探针侧修掉的两个真 bug（不是产品缺陷）

1. **FAB 双击**：探针同时 `dispatchEvent(new MouseEvent('click'))` 与 `f.click()` ⇒ **两次**点击 ⇒ 侧栏开关切换两次 = 又关上 ⇒ 发送按钮隐藏 ⇒ 消息没发出去却空等 15min。修法：只点一次；侧栏未展开 ⇒ 立刻判 `RAIL_NOT_OPEN`（探针故障）并作废该轮。
2. **发送按钮不可见**：`.dock-generate-btn` 存在但 `width/height = 0` ⇒ 旧代码的 `NO_SEND` 没有立即作废，仍进入 15min 轮询。修法：`NO_SEND` 立即作废该轮。

> ⭐ 这两个 bug 曾让「探针故障」伪装成「产品没响应」——记分时必须分开（§0.1 的 n 只计入成功送达的轮次）。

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

## 4. 修复后复测（待回填）

- 部署版本锚：镜像 tag = master 短 SHA；`PI_RUNTIME_VERSION` env 与 healthz version 字段三重一致。
- 复测口径：同批气泡、两条路径分开记账、带胶囊 n≥6、无胶囊 n≥6、反向样本保留。
- 判据：§Runbook §2（服务端口径）；**A-2 必须有载体**（至少一条已就绪 ref）才计入分子。

| 路径 | 轮次 n | A-1 | A-2（有载体轮次） | 刀 1 anchor 整串覆盖 | 刀 2 诊断 | 诚实性 | `load_skill` 调用率 |
|---|---|---|---|---|---|---|---|
| 无胶囊 | 待回填 | | | | | | |
| 带胶囊 | 待回填 | | | | | | |

---

## 5. 证据文件索引

| 类别 | 路径 |
|---|---|
| 探针驱动 | `/tmp/ux-round.mjs`（发送）｜`/tmp/ux-collect.mjs`（服务端事实）｜`/tmp/ux-judge2.ts`（用**生产契约**判定） |
| 逐轮原始事实 | `/tmp/ux-U1.json` … `/tmp/ux-U10.json`、`/tmp/ux-S1.json` … |
| 轮次索引 | `/tmp/ux-rounds-w3-nocapsule.json`、`/tmp/ux-rounds-w3-capsule.json` |
| 截图（辅证） | `/tmp/lnkpi-ux-shots/` |
