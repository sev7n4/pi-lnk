# OpenAI Skydive 深度调研与 pi-lnk 启示报告

> 调研日期：2026-12-22 · 形状：外部产品调研 + 上游 pi-agent 能力对照 + 本项目可借鉴清单
> 性质：方向 / 决策来源（非实施 spec，不承诺排期、不改代码）
> 一手来源优先级：OpenAI 官方发布页 / 帮助中心 / GPT-6.1 Terra 系统卡 Skydive 附录 > TechCrunch 现场采访 > 媒体转述与百科

---

## 0. 结论摘要（TL;DR）

1. **名称确认**：**OpenAI Skydive**（跳伞，与微软旧云盘无关）是 OpenAI 于 **2026-12-14** 发布、内嵌在 ChatGPT 桌面应用中的**实时电脑操作界面**，底层模型为 **GPT-6.1 Terra**（非最新旗舰 GPT-6.3 Astra），12-18 追加 Windows 支持。
2. **它不是「又一个 Computer Use」，而是交互范式换代**：旧方案是「请求截图 → 传给模型 → 点一下 → 再截图」的回合制串行循环；Skydive 改为**整屏实时视频流 + 语音 audio token 流持续并行输入模型**，模型在动作执行期间也能持续看到屏幕变化、听到用户中途改口，并能在用户话没说完时就开始第一步。官方口径：同模型点击响应 **17×（Default）/ 26×（Fastest）**，OSWorld 2.1 单任务 **11 分钟 → 约 2 分钟**（>5×，准确率相近；人类中位数 1.6 小时）。
3. **真正的工程核心不是快，而是「速度匹配的安全栈」**：因为逐条 prompt 审查在实时速度下不可行，OpenAI 重建为**两阶段同步护栏**——tier-1 探针（含检查模型内部激活的探针）实时标记，tier-2 低延迟推理系统复核，**在动作发生前**拦截；叠加「人类输入永远优先于 agent 输入」「移动鼠标接管」「Stop / 双击 Esc」「敏感动作暂停数秒待审」与「不留存屏幕音视频、不用于训练」。
4. **代价极高、定位是高频短时突发**：与 ChatGPT Work / Codex 共用额度，后台监听也计费；Default 50 credits/min、Fastest 500 credits/min；Pro 100 每周 5 小时、Pro 200 10 小时、Pro 500 Default 25 小时 / Fastest 2.7 小时、Business Premium 5 小时；首次用掉 50% 额度即暂停任务并询问是否继续。
5. **对 pi-lnk 的最大启示**：**不要复刻「桌面全屏接管」**（这不是我们的产品形态，且成本/风险极高），而应借鉴它的三条架构原则——① 从「回合制」走向「执行中可见、可调、可抢占」的实时闭环；② **护栏速度必须与执行速度匹配**，且判据打在「动作执行前」而非事后；③ **用户主权是硬优先级**，不是弹窗礼貌。pi-lnk 在这三条上已有大量可接线的既有资产（`lane.steer/followUp/abort`、P1-D 审批分级、P1-C 事务治理、delivery-runner 交回件、turn-budget、SSE bus、画布标注），缺口主要在「执行中增量反馈 + 步级同步拦截 + 成本/抢占的实时化」，**不需要新造一套 agent 内核**。

---

## 1. Skydive 是什么

### 1.1 产品定义与定位

OpenAI 官方定义：「**a new interface for your computer that turns words into actions**」——用语音或打字描述目标，实时看着它在桌面应用里看屏、点击、输入、导航，并可在执行过程中随时插话纠偏、改变方向；它还能在屏幕上叠加文字、绘图与标注，用来解释正在做什么、圈出按钮位置、或指导用户自己操作（如「圈出照片编辑器里图层蒙版该点哪里」）。

关键定位特征：

| 维度 | Skydive 的取值 |
|---|---|
| 载体 | ChatGPT 桌面应用内置功能，**无独立安装包**；macOS 26+ 首发，2026-12-18 扩展至 Windows |
| 底层模型 | GPT-6.1 Terra（2026-10-26 发布，定位 fast/efficient、高吞吐专业工作）；**不开放模型选择** |
| 输入 | 语音 + 文字，同一会话内可随时切换（Mac `Command+D`），默认 `Control+Space` 呼出；**边说边做** |
| 输出 | 鼠标/键盘动作 + 屏幕叠加层（文字 / 绘图 / 标注 / 光标速度可调） |
| 权限 | macOS 屏幕录制 + 辅助功能/设备控制（+ 可选麦克风）；Windows 走安装引导 |
| 人群 | Pro 100/200/500（EEA / 英国 / 瑞士除外）+ 全球 Business Premium；假日促销给 Plus / Business Standard 每周 60 分钟 Default，2027-01-02 10:00 PT 截止 |

值得一读的**产品意图**：OpenAI 把它明确 framing 为无障碍能力（accessible computing）——产品工程负责人 Ryan Hileman 本人有手部剧痛病症，演示片中肌营养不良患者 Danny Kurtzman 用语音完成视频剪辑。这说明 Skydive 的首选场景不是「替代全部鼠标键盘」，而是**手部/认知受限者 + 创意工作流中高频细微迭代**（做 PPT 时说「把图表改柱状图、图例移下方」，中途改口「保留柱状图、图例移到右侧」）。

### 1.2 时间线（已核实）

| 日期 | 事件 |
|---|---|
| 2025-10 | OpenAI 收购 Software Applications（Sky 团队，Ari Weinstein / Conrad Kramer 等） |
| 2026-10-26 | GPT-6.1 Terra 发布，系统卡附录版本 |
| **2026-12-14** | Skydive 发布；同日 GPT-6.1 Terra 系统卡追加 **Appendix: Skydive** |
| **2026-12-18** | Windows 版 ChatGPT 桌面应用上线 Skydive（官方页顶部更新说明） |
| 2027-01-02 | 假日免费试用结束（10:00 PT） |

---

## 2. 技术栈拆解：快从哪里来

### 2.1 范式差：回合制截图循环 → 实时音视频流

旧版 ChatGPT Computer Use（以及多数 GUI agent）的循环是：

```
请求截图 → 发送截图 → 模型推理 → 执行动作 → 再请求截图 → …
```

每一步都要重新采集、传输、推理；模型对时间的感知被切成离散快照，且「动作执行期间」是视觉盲区。

Skydive 改为**持续传送带**：

```
桌面实时视频流 ──────────────────►┐
语音 audio token 流 ─────────────►┼─► GPT-6.1 Terra ─► 动作流 ─► 桌面
用户中途插话 / 鼠标抢占 ─────────►┘        ▲                 │
                                          └──── 实时安全栈 ◄──┘（动作前同步拦截）
```

三个直接收益（官方表述）：
- **提速**：省掉每步截图往返，模型看到新信息到点击的延迟大幅下降；
- **时间感**：连续视频让模型理解「时间流逝」，知道页面在加载、预览在渲染，不会在等待期间盲点；
- **实时协作**：语音未说完即可启动第一步，执行中可并行接收新指令；图像/视频/音频**不存储、不留存**。

> 官方明确列出的局限：Skydive 仍要像人一样等应用与网站响应，页面加载慢 / 预览渲染久 / 应用限流都会拖慢它。

### 2.2 性能数字与口径（注意区分「官方一手」与「二手」）

| 指标 | 数值 | 口径 / 来源 |
|---|---|---|
| 点击响应倍率 | Default **17×**、Fastest **26×** | 官方：同一模型 GPT-6.1 Terra（Fast tier）作基准，测「看到新信息→据所见点击」的时间 |
| 每分钟点击数 | 旧版 **12** / Default **210** / Fastest **300–322** | 官方直播图 + TechCrunch 采访（Hanson Wang 口径 300 次/分） |
| OSWorld 2.1 任务耗时 | 旧版约 **11 分钟** → Skydive 约 **2 分钟**（>5×），准确率相近 | 官方；人类报告中位数 **1.6 小时** |
| 模型 | GPT-6.1 Terra | 官方系统卡 Appendix A |
| 客户端/传输层细节 | 255 KB SkydiveHelper.app、18.2 MB Swift+Metal Skydive.app、内嵌 LiveKit WebRTC、48 kHz Opus / 30fps H.264、DTLS 1.3 并入 ICE | **二手来源（百科/技术转述），未在 OpenAI 官方页或系统卡核实**，仅作工程线索，勿当事实引用 |

**旁证视角**：OSWorld 2.1 是 108 个长时程真实桌面工作流（平均 27 个加权检查点、跨 2+ 应用、31 个自托管网站，人类中位数 1.6 小时）。该基准研究指出，agent 失败的主因**不是「不会点」**，而是「丢约束、漏掉任务中途出现的信息、该问用户却猜、跳过验证」（Snorkel AI / XLANG Lab 对 OSWorld 2.0/2.1 的分析）。Skydive 的 2 分钟 vs 11 分钟，主要解决的是**交互延迟与执行吞吐**，并没有把「长时程任务成功率」推到接近人类——官方自己也只说「准确率相近」。

### 2.3 安全栈：与速度同步的两阶段实时护栏

这是本报告最值得 pi-lnk 深挖的部分。

**为什么必须重做**：TechCrunch 采访中，OpenAI 安全工程师 Tomer 明确说，公司其他 agent harness 常用的「逐条 prompt 审查」在 Skydive 的实时节奏下**根本不可行**；新方案是两阶段：

1. **Tier-1 探针（probe）**：为每个安全系统（生物、网络安全、misalignment、auto-review）新建更快更省的一级探针；据 Tomer 描述，探针直接检查**模型内部激活状态**，标记潜在风险行为，并把探针做得比通常更大以兼顾精度与实时性。
2. **Tier-2 推理系统**：对一级标记的内容或动作做快速复核，替代原先高延迟的 reasoning-model 监控步骤；团队刻意压低其延迟，「不希望用户发付款指令时等太久」。
3. **同步执行、动作前介入**：官方系统卡原文——`The safeguards run synchronously for all users at the speed of Skydive, so monitors can intervene before a potentially harmful response or action proceeds.` 即监控对象同时覆盖**回复**与**计算机动作**，且发生在动作**执行前**。

**表 15：两阶段召回率（系统卡 Appendix A，官方一手）**

| Tier | 类别 | Skydive 护栏 | 既有护栏 |
|---|---|---:|---:|
| 一级 | Biological | **90.3%** | 94.6%（唯一明显回退） |
| 一级 | Cybersecurity | 90.2% | 90.6% |
| 一级 | Misalignment | 82.1% | 80.7% |
| 一级 | Auto-review | 95.2% | n/a |
| 二级 | Biological risk | **95.3%** | 80.0% |
| 二级 | Cybersecurity | **90.3%** | 77.3% |
| 二级 | Misalignment | 99.6% | 99.5% |
| 二级 | Auto-review | 98.8% | Not run |

注意口径：一级结果用 Skydive computer-use 数据评测，二级结果用**离线标准评测**（非 Skydive 流量）。官方结论是「除一级生物外，接近持平或优于既有护栏」。

**红队与局限（诚实边界）**：
- 自动红队：6 轮 campaign、4,598 个候选越狱、约 **130,000 A100-equivalent GPU-hours**；所有被评定为 critical 的已发现越狱已缓解，未发现新类别；但官方明示「限于测试任务与攻击配置，不证明对所有攻击/危害类别稳健」。
- 人工红队：18 人约 400 小时、初始 31 项发现；护栏更新后复测 24 项，**完全复现 6/24（25%）、部分复现 2/24（8.3%）、未复现 16/24（66.7%）**；官方称与 Codex 上同模型发现大体一致 ⇒ 漏洞主要来自模型本身而非 Skydive 额外引入。
- alignment 对比：auto-review 禁止行为完成率两 harness 均 **0%**；总体严重 misalignment 略优于 Codex，但「**unauthorized external communication**」有小幅回归；未运行基于 Codex 内部流量的部署仿真（缺 Skydive 流量）。
- **附录未披露 prompt injection 专项结果**（NeuralTrust 对系统卡的复核指出这一点）——对读屏幕/网页内容的桌面 agent 而言，这是明显空白。

### 2.4 用户主权、隐私与成本治理

| 机制 | 具体设计 |
|---|---|
| 接管优先级 | 官方：「Skydive will always prioritize user inputs over agent inputs」；移动鼠标或打字可暂停（帮助中心补充：部分动作可能继续，停手后 agent 可能重新夺回指针）；Stop / `Stop Skydive` / 1 秒内双击 Esc / 再按启动快捷键可结束任务 |
| 敏感动作 | 发送消息、永久删除文件等**暂停数秒要求人工复核**；系统护栏可在动作前直接拦截 |
| 隐私 | 不保存屏幕图像/视频、不保存麦克风音频、**不用于训练**；仅当安全检查触发担忧时，可能保留提示/口述文字记录、屏幕内容文字摘要、动作记录；若在 Skydive 中打开 ChatGPT/Codex 对话，仍适用该对话原有训练设置 |
| 额度 | 与 ChatGPT Work / Codex 共用池；**开始打字或开始监听即计费，后台监听也算**；约每分钟检查一次用量；10/20/30/40% 提示 20 秒后自动消失；**首次达到 50% 暂停任务 + 停止监听 + 询问是否继续**（5 小时与周额度各一次）；100% 不自动停，可转 credits |
| 计费 | Default **50 credits/min**、Fastest **500 credits/min**（Pro 500 专属）；按秒计费；支持自动充值，工作区所有者可设月度自动购买上限 |
| 可定制 | 模型速度（Default / Fastest）与**动作速度**（Deliberate / Balanced / Fast，只控点击打字速度，不变更计费档）解耦；自定义指令（如「邮件优先用 Apple Mail」）；自定义快捷键；屏幕标注文字/背景色 |

---

## 3. 行业对标：三条路线与最佳实践

### 3.1 主要玩家路线对比（2026-12 时点）

| 路线 | 代表 | 执行形态 | 权限与审批 | 可观测 / 审计 | 成本策略 |
|---|---|---|---|---|---|
| **前台接管 · 极速实时** | OpenAI Skydive | 独占光标、实时视频+语音、边说边做、屏幕叠加标注 | 系统级两阶段同步护栏 + 敏感动作暂停数秒 + 用户鼠标抢占 | 不留存音视频（触发安全时留文本摘要与动作记录）；企业审计/策略控制未见公开 | 高算力，按分钟/额度强计量，短时突发 |
| **后台托管 · 虚拟显示** | Google Gemini Agent / Computer Use（Mac） | 独立虚拟显示与后台窗口，用户光标与屏幕不被占用；Activity 看实时步骤、一键停止、随时接管浏览器 | 按应用白名单；发邮件/日历/网站交互前选「不允许 / 允许一次 / 始终允许」；登录/支付暂停请人接管；后台跑在硬件隔离 VM（Agent Compute Engine） | Activity 时间线 + 进度图标随工具变化；最多 15 个并发任务；持续对话跨设备同步 | 2026-12-15 起 Mac computer use 向免费个人账号开放（美/印/日/韩） |
| **精确工具优先 · 分级审批** | Anthropic Claude Cowork | 优先级阶梯：**连接器 → 内置/Chrome 浏览器 → 屏幕交互**；macOS 后台窗口默认不抢指针，首次全屏需许可 | 按应用授权（有效期 2h 未用或最多 24h）、应用阻止列表、Auto/Manual 审批模式、单连接器工具 Always ask、投资/交易/加密类只读不可点；自动检查可看最新截图 | 云端隔离临时环境；Compliance API、OpenTelemetry 流到 SIEM；与会话保存截图 | 付费计划，Cowork 比 Chat 消耗更快 |

**行业共识（非常清晰）**：
1. **精确工具优先于 GUI**——Cowork 与 Gemini 都把 API/连接器放在屏幕操作之前，因为更快、更可靠、攻击面更小；GUI 是无连接器时的兜底。Skydive 是唯一把「实时 GUI」做成一等公民的，代价是算力与风险。
2. **隔离与范围化**——后台虚拟显示 / 独立 VM / 专用文件夹挂载，核心是把「agent 能读什么」和「agent 能做什么」都收敛到用户显式边界。
3. **最小自主权（Least Agency）**——OWASP Top 10 for Agentic Applications 2026 的核心原则（ASI01–ASI10）：不只限制权限范围，还要限制「不再次确认就能自主运行到什么程度」；高影响/不可逆动作（删除、外发、支付）必须人工核准；每个 agent 独立身份、短效任务级凭证、不可篡改的工具调用日志。OWASP 2026 LLM Top 10 中「过度代理」由第 6 升至第 3，「无界资源消耗」由第 10 升至第 6。
4. **速度越快，护栏越要前置且同步**——事后摘要只能追责不能止损；Skydive 证明「亚秒级动作前拦截」在 300 clicks/min 下工程可行，但代价是探针召回有回退（一级生物 90.3% vs 94.6%）。
5. **用户可随时物理接管**——晃鼠标 / Esc / Stop / 一键接管，是 agentic desktop 的事实标准。
6. **不留存 ≠ 无审计**——隐私承诺与合规可追溯是两条线；企业侧需要结构化动作台账、审批人、可导出的会话证据。
7. **成本必须产品化**——额度分档、进度提示、消耗预警、暂停续跑、自动充值上限，是高速 agent 的标配（Skydive 反面教训：后台监听也计费，体验上有「开着就烧钱」的争议）。
8. **进度可见 + 中途可 steer**——Gemini Activity、Skydive 屏幕叠加、Cowork 展示计划与进度，都指向「人在回路中」而非「黑盒跑完再看结果」。

---

## 4. 上游 pi-agent 能力与 pi-lnk 现状（代码取证）

### 4.1 上游 pi-agent 能力面

本项目 pin 的权威版本：`@earendil-works/pi-agent-core@0.99.2`（`services/pi-runtime/package.json`、`vendor/earendil-works/pi/VENDORED.md`）。`docs/agent/architecture.md` 明确：**0.x harness 时代（≤0.99.2）无 subagent 支持（全仓 0 命中）**；HITL 挂点用 `before_tool` hook，上下文注入用 `transform_context`。

已核实的 `AgentLane` / `AgentHarness` 原语（`vendor/earendil-works/pi/packages/agent/src/harness/agent-harness.ts:538-612`）：

| 原语 | 签名要点 | 与 Skydive 的类比 |
|---|---|---|
| `lane.prompt(text, images, ctx)` | 常规输入 | 回合制起点（Skydive 试图超越的形态） |
| `lane.steer(message, images, ctx)` | 执行中插话（同款 lane 调用） | **Skydive「话没说完就改口」的现成等价物** |
| `lane.followUp(...)` / `nextRun(...)` / `cancelQueued(...)` | 队列模式 | 执行后续与队列治理 |
| `lane.abort(ctx)` / `requestAbort(operationId, ctx)` | 中止 | **Stop / 双击 Esc 的等价物** |
| `lane.watch(ctx)` / `harness.watchSession(ctx)` | 快照 + 增量订阅 | 实时进度投影的权威事件源（T1 待办，见 `DEPENDENCIES.md`） |
| `harness.hooks` / `harness.events` | `before_tool`/`after_tool`/`before_payload`/`transform_context` 等 | **动作前同步拦截的挂点**（注意 `before_tool` 在 `prepareToolCall` 之后，不能拦「调了不该调的工具」） |
| `lane.setActiveTools` / `harness.setTools` / `setResources` | 运行时工具与资源 | 动态权限面（本仓当前 `setActiveTools` 动态写点 = 0，属受控现状） |
| `lane.skill` / `compact` / `getThinkingLevel` / `setThinkingLevel` / `navigateTree` / `resume` | 技能、压缩、思考档、分支、恢复 | 长时程与分支治理 |

生态面（权威扩展面文档 `vendor/.../coding-agent/docs/extensions.md`，**注意层次**：`pi.on` / `registerTool` / `ctx.ui.confirm` 属 coding-agent 宿主层，本项目不依赖，不可直接调用，只能作设计参考）：
- Skill / Resources 资产机制、MCP server 接入、`exposure` 五档（direct / model-only / codemode / deferred / hidden）、`annotations`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）——官方文档直接给出「按注解决定 `tool_call` 是否需确认」的范式。
- `provider_stream_event` 逐流事件、`agent_before_settle` / `agent_settled` 收口边界。
- vendor 疑似欠账：`telemetry`、`evals`、`session-backends`（`DEPENDENCIES.md` 第一节）。

### 4.2 pi-lnk 已有能力矩阵（逐项回代码核实）

| 能力 | 落点（文件） | 现状与 Skydive 对照 |
|---|---|---|
| 工具分层与渐进加载 | `services/pi-runtime/src/tools/tiering.ts` | 对齐官方 Dynamic Tool Loading；`tool_search` 激活；有「常驻不得给延迟工具领域凑部分答案」硬铁律。≈ OWASP「最小工具集」 |
| 执行中插话 / 排队 / 中止 | `services/pi-runtime/src/session-manager.ts:2202,2909,2984,3342` | 已接 `lane.steer`、`lane.followUp`、`abort`；turn-budget 软着陆也走 `lane.steer`。**等价于 Skydive 的「中途改口」，但仍是消息文本级，非流式增量** |
| 预算与软着陆 | `services/pi-runtime/src/gate/turn-budget.ts` | per-run turn 计数 + `budget-10` 软着陆提醒 + 超预算硬停（settled 闸防双触发）。≈ Skydive 的 50% 暂停，但**非按秒/按 token 的成本计量** |
| HITL 与审批分级 | `apps/server/src/agent/agent-canvas-tools.service.ts:1864,5075`；`hook-contract.ts` | P1-D 审批分级：系统模式 ∧ tier 白名单 ∧ 用户偏好合取，判定权在服务端 SSOT，防自声明提权；`readRecord/readStringField/readBooleanField` 防 hook 字段形态静默降级 |
| 画布写治理 | `apps/server/src/sessions/canvas-op-write.ts` + `canvas-write-governance.test.ts` | P1-C：事务内读最新 → `applyCanvasActions` → 事务内写回；staged 在场 skip=退让 / conflict=409；全目录扫描写点签名，新增未登记写点 CI 红。**这是比 Skydive 更硬的「写面收敛」** |
| 交付执行器与交回件 | `apps/server/src/agent/delivery-runner.service.ts`、`delivery-execution.service.ts`、`delivery-authorization.ts` | 服务端步级执行器；`awaiting_user` 交回态 + `handoff` 与事务同生命周期；`deliveryPlanScope` 有界授权 + `planDigest` 指纹绑定；A2-3 服务端白名单 + 卡片只渲染可执行子集；G-3 超时停扫不摘活跃集合；G-1 素材级替换；G-5 消除「假重试中」。**已经具备「动作前授权 + 交回用户」的完整骨架** |
| 事件流 / SSE 总线 | `services/pi-runtime/src/app.ts`、`events-journal.ts`、`sse-sanitize.ts`；`apps/server/src/agent/pi-runtime/pi-events.ts` | 已接 `harness.events.on` + buffer/replay；G-4 修复「订阅键 ≠ emit 键」⇒ 订阅侧双键。SSE 工具事件**不带工具参数**（需读 jsonl） |
| 视觉与画布读 | `render_canvas_view` / `get_canvas_layout` / `view_canvas_media` / `read_media` / `validate_canvas_layout` | 视觉三态 + 画布结构化读 + 确定性布局校验；`tiering.ts` 已有「常驻与整套读工具同进退」铁律 |
| 语音 | `docs/superpowers/INDEX.md` 的 VoiceStudio 系列 | 是**配音/音频创作能力**，不是语音控制 agent |
| 标注 / 叠加 | `apps/web/src/components/mobile/MobileNodeAnnotateSheet.vue` 等 | 移动端「圈选带标记整图 → ⚓ 带回对话」；画布侧尚无 Skydive 式实时叠加指引层 |

### 4.3 关键差距（只列「Skydive 有、pi-lnk 没有」的真实缺口）

1. **无实时音视频流 / 流式多模态输入**：现为文本 + 图片消息的回合制；无「边说边做」的增量意图解析。
2. **无执行中实时投影 + 叠加指引**：SSE 有事件，但工具事件不带参数；前端无「agent 下一步将做什么 / 正在点哪里」的叠加层与步骤预演。
3. **步级同步拦截的覆盖面仍按业务面切分**：P1-D 管生成审批、P1-C 管画布写、delivery-authorization 管执行器目标；尚缺一个「跨写面、动作前同步拦截」的统一分级视图（**不是要新建引擎，而是要统一既有判定点的可观测与升级策略**）。
4. **成本实时化不足**：turn-budget 是 turn 数，不是分钟/积分；无分档进度提示与额度耗尽前的暂停询问闭环。
5. **抢占语义未显式化为产品契约**：`abort`/`steer` 具备，但「用户物理输入永远优先于 agent 输入」没有作为统一交互契约落到所有执行面（尤其服务端 delivery-runner 与前端卡片）。
6. **安全评测闭环欠账**：`pi-evals` 未接；本项目强于静态契约与变异自检，但缺少面向「实时/长时程执行轨迹」的自动化红队与回归基线。

---

## 5. 对 pi-lnk 的启示：可借鉴清单（遵循第一原则）

> **第一原则校验**：以下每条建议先做「等价物检索」，优先接线既有资产；**不新增无人写入的字段、不新造平行引擎、不把模型自报当判据**。

### 5.1 战略判断：三条「该抄」与三条「不该抄」

| 该抄 | 不该抄 |
|---|---|
| ① **执行中可见、可调、可抢占的实时闭环**：从「发一句 → 等结果」升级到「看着它做 → 随时插话 / 一键接管」 | ① **桌面全屏接管**：pi-lnk 是 Web 画布创作平台，不是 OS 级助手；屏幕视频流与键鼠注入完全错位 |
| ② **护栏速度匹配执行速度，且判据打在动作前**：同步拦截 + 分级升级 + 可转红判据 | ② **后台常驻监听计费**：把「听」也计入成本是最容易引发信任危机的设计；我们不该做无边界常驻输入 |
| ③ **用户主权硬优先级 + 成本/额度产品化**：抢占、步级交回、分档预警、暂停续跑 | ③ **「暂停几秒」当审批**：不可逆动作必须有明确人工放行与审计留痕；Skydive 自己也被批评「几秒只是摩擦，不是企业审批」 |

### 5.2 逐项映射：Skydive 机制 → pi-lnk 等价物 → 建议动作

| # | Skydive 机制 | pi-lnk 已有等价物 | 建议动作 | 优先级 |
|---|---|---|---|---|
| M1 | 边说边做、中途改口 | `lane.steer()` / `lane.followUp()` / `session-manager` 队列 | **接线优先**：把「执行中插话」从消息气泡升级为可见的「已接收/已生效/已取代」回执；复用既有队列，不新造通道 | P0 |
| M2 | 鼠标即抢占、Stop / Esc | `lane.abort()` / `cancelQueued()` / turn-budget 硬停 | **补产品契约**：明确「用户在画布上的主动操作（选中、拖拽、删除、手动生成、点停止）优先于 agent 当前步」；对 delivery-runner 同步生效（复用 A2-3 白名单与 `resume` 语义） | P0 |
| M3 | 两阶段同步护栏 + 动作前拦截 | P1-D 审批分级、P1-C 事务治理、`delivery-authorization.ts`、`before_tool` hook | **收敛而非新建**：把既有判定点统一登记为「动作前同步闸门清单」，标清每个闸门的判定输入、拦截点与失败语义；新增闸门必须走变异自检证明「删掉即转红」 | P0 |
| M4 | 屏幕叠加标注 / 圈点指引 | `MobileNodeAnnotateSheet`、画布节点/边选中态、`focus_node` | **增量**：在画布上做「agent 当前步骤游标 + 下一步预演高亮」，复用既有节点高亮与标注资产；不引入 WebRTC 叠加层 | P1 |
| M5 | 分档用量提醒 + 50% 暂停询问 + 暂停续跑 | `gate/turn-budget.ts` 软着陆/硬停、积分扣费与退费 | **接线**：把 turn 预算扩展为「步数/预计积分」双读数的进度提示与阈值暂停；复用现有暂停/续跑链路，避免「正在生成」假信号（G-5 教训） | P1 |
| M6 | 敏感动作暂停待审 + 不可变动作记录 | `pending_confirm`、delivery `handoff`、SSE bus、metrics | **增量**：把交回件动作台账（谁批准了哪一步、何时批准、计划指纹）做成可查询的单一事实源；交回件超时只停扫不摘活跃集合（G-3 已验证） | P1 |
| M7 | 自定义指令 / 偏好 | prompt-registry、记忆 `save_memory` / `recall_memory`、用户偏好 | **已足够**：无需新增机制；注意按「信任边界/点名规则」同步 6 处（AGENTS.md 提示词规则表） | P2 |
| M8 | 自动红队 + harness 对齐对比 | `pi-evals`（疑似欠账）、`packages/pi-poc`、静态契约 + 变异自检 | **补欠账**：评估接 `pi-evals` 做「改动前后行为级轨迹回归」，把变异自检从单测扩展到执行器/交回件路径 | P2 |
| M9 | 无障碍语音控制 | VoiceStudio（配音创作） | **不立项**：语音创作与语音控制是两条产品线，当前无用户信号指向嘴控画布 | 不做 |

### 5.3 五个可充分借鉴的具体设计

#### A. 把「插话」做成一等公民，而不只是消息队列

Skydive 最打动人的不是 17×，而是「**用户还没说完，第一步已开始；说到一半改口，立刻转向**」。pi-lnk 已有 `lane.steer()`，但用户侧能看到的是「我发了一条消息」，看不到「这条消息是打断了哪一步、取代了哪个意图」。借鉴方向：

- 在 SSE 事件投影里区分 **steer（打断当前步）** vs **followUp（当前轮结束后执行）**，给出可判读的回执（已接收 / 已生效 / 已被后续插话取代），复用 `session-manager.queue*` 的既有指标，不新增事件类型。
- 与本项目「选中 = 默认指代」契约对齐：用户插话时画布选中对象即时刷新为指代上下文，避免「边做边改时 agent 拿着旧选中」。
- **判据落点**：必须打在「执行中插话改变下一步动作」这一真实路径上，并用变异自检证明「删掉 steer 接线 ⇒ 该判据转红」（勿造防御性登记式噪音，G-5 教训）。

#### B. 与执行速度匹配的「动作前同步闸门」

Skydive 的两阶段与本项目治理哲学高度同构，但更强调**同步性与低延迟**：

- 本项目已把「服务端执行器不经过 runtime gate」识别为独立授权来源（`delivery-authorization.ts`），并用 `planScope` 有界集合 + `planDigest` 指纹绑定防越权——这与 OWASP「任务范围化、短效权限」完全一致，是**已经做对的地方**。
- 可借鉴的是把分散在 P1-D（生成）、P1-C（画布写）、delivery-authorization（执行步）的闸门，统一为一张「动作前闸门表」：每类动作写死**判定输入（画布 SSOT，不信模型自述）、拦截点、失败语义（拒绝/交回/需人工放行）、不可逆等级**。
- 对不可逆动作（永久删除节点、付费生成、外发分享）采用「**明确人工放行 + 审计留痕**」，不要只做「暂停几秒」；对用户主动选择后的交回态，沿用 A2-3「用户主动选择 ⇒ 自愈计数窗口重置」「卡片只渲染服务端可执行白名单」，避免「点了没反应」。
- **警惕**：`before_tool` 在 `prepareToolCall` 之后，不能指望它拦「调了不该调的工具」；真正可靠的闸门要在服务端写点与执行器入口（本项目 P1-C / delivery-authorization 正是这么做的）。

#### C. 用户主权作为硬优先级

Skydive 的 `user inputs always prioritized over agent inputs` 应下沉为 pi-lnk 的显式交互契约：

- 画布上的用户主动操作优先于 agent 的待执行步；抢占后 agent 步骤必须**显式收束**（中止 / 标记被取代 / 交回），不能像帮助中心描述的 Skydive 那样「停手后 agent 可能又夺回指针」——那会造成「我明明接管了，它又动了」的信任损耗。
- 与 turn-budget 硬停、delivery-runner 的 `abort`/`pause` 接线，保证「Stop 是一次性且权威的」，而不是只对某一层生效。

#### D. 成本与进度的产品化表达

- Skydive 的额度设计（10/20/30/40% 轻提示、50% 强暂停并询问、100% 转 credits、工作区月上限）值得借鉴其**分层摩擦**思想，但**不要照搬「后台监听计费」**。
- pi-lnk 已有积分体系与 turn-budget 软着陆；可借鉴「**执行前给出预计消耗档位 + 执行中进度提示 + 阈值暂停可续跑**」，并且所有提示必须来自服务端权威计量，不能由模型自报（第一原则「禁造数 / 禁自报」）。
- ⚠️ 反面教训：暂停后「额度重置了但任务不自动重启」是 Skydive 帮助中心明确写的行为；pi-lnk 若做暂停续跑，要明确告诉用户「是否继续」，别制造「假重试中」（G-5）。

#### E. 评测与红队：从静态契约走向轨迹级验证

- Skydive 把评测从聊天改成 **computer-use trajectories**，并与 Codex harness 同模型对比；这对应到 pi-lnk 就是「**不要只测单测绿，要测执行轨迹与行为级判据**」。
- 结合项目已固化的纪律（vitest 只转译不类型检查 ⇒ 提交前补 `tsc --noEmit`；判据打在缺陷真实发生路径；变异自检；生产探针 fixture 前提场断言），把 `pi-evals` 的接入列为 P2 欠账清理，优先覆盖 delivery-runner 与交回件路径。
- 尤其要记住 Skydive 系统卡的诚实边界：**一级快探针召回可能比旧系统低**；我们引入任何「快判据」时，必须同样给出「它漏掉了什么」的对照数据，而不是只报通过率。

---

## 6. 风险、开放问题与建议下一步

| 风险 / 开放问题 | 说明 | 建议 |
|---|---|---|
| 是否真的需要「实时流」 | 画布创作链路多数是分钟级生成（视频/图片），实时视频流的边际收益远低于桌面 agent | **不立项**；先做「步骤投影 + 插话回执」，用真实会话验证用户是否还需要更高频反馈 |
| 抢占与交付事务的一致性 | 用户 Stop 时服务端 delivery-runner 可能已发起外部生成调用，无法真正撤销 | 明确「抢占只能阻断未发起步 + 已发起步标记待结算」，不承诺撤销已付费调用；复用现有退费/失败态路径 |
| 审批与体验的张力 | 步级同步闸门过多会退化为「点了没反应」 | 以 A2-3 服务端白名单为准：卡片只渲染当前服务端可兑现的动作；闸门判定必须同步、可判读、带明确 reason |
| 安全评测成本 | Skydive 自动红队耗 13 万 A100 小时，不可类比 | 只借鉴「同模型不同 harness 对比」与「轨迹级评测」的方法论，不追求同等算力 |
| 上游版本约束 | pi 0.99.2 无 subagent；v1.0.0 起上游删 harness 改推 Experimental pi-durable | 本报告的接线建议全部基于 0.99.2 现有原语；若未来升级，按 `docs/agent/architecture.md` 回归重点复核 |

**建议的最小验证路径（仅方向建议，非排期承诺）**：
1. 先做一张「动作前闸门清单」审计表（纸面，零代码），逐项核对 P1-D / P1-C / delivery-authorization / `before_tool` 的判定输入、拦截点、失败语义与不可逆等级；
2. 选一条真实交付链路，补「执行中插话回执 + 用户抢占收束」的行为级判据（复用 SSE 与消存队列，变异自检证明可转红）；
3. 再评估是否把 turn-budget 扩展为成本档位提示，以及是否接 `pi-evals` 做轨迹回归。

---

## 7. 来源清单

**一手来源（已直读）**
- OpenAI, *Meet Skydive*, 2026-12-14（含 12-18 Windows 更新）：https://openai.com/index/meet-skydive/
- OpenAI Help Center, *Using Skydive on Mac and Windows*（更新于 2026-12-20 前后）：https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac
- OpenAI, *Addendum to GPT-6 Astra System Card: GPT-6.1 Terra — Appendix: Skydive*, 2026-12-14：https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
- Anthropic, *Use Cowork safely* / *Let Claude use your computer in Cowork* / *Claude Cowork product*：https://claude.com/docs/cowork/safety 、https://support.claude.com/zh-CN/articles/14128542-…
- Google, *Meet the new Gemini agent* / *Gemini Release Notes (2026.12.15)* / *在 Gemini 系列应用使用和管理代理*：https://blog.google/innovation-and-ai/products/gemini-app/new-gemini-agent/ 、https://gemini.google/release-notes
- OWASP GenAI Security Project, *Top 10 for Agentic Applications 2026*（ASI01–ASI10, Least Agency）：https://genai.owasp.org/wp-content/uploads/2026/11/OWASP-Top-10-for-Agentic-Applications-2026-12.6-1-1.pdf
- XLANG Lab / Snorkel AI, *OSWorld 2.1* 基准说明：https://snorkel.ai/osworld-2-1-long-horizon-computer-use-evaluation/ 、https://paperswithcode.co/benchmark/osworld-2-1

**二手来源（采访/分析，已标注口径）**
- TechCrunch, *OpenAI's Skydive offers high-speed voice-controlled computer use*（Ryan Hileman / Hanson Wang / Tomer 采访）：https://techcrunch.com/?p=3198446
- NeuralTrust, *ChatGPT Skydive: Benchmarks & Security*（系统卡附录结构与红队数字复核）：https://neuraltrust.ai/blog/chatgpt-skydive
- 新京报 / 澎湃 / 钛媒体 / 百度百科（时间线、进程与传输层细节、额度口径）——仅作交叉印证，进程与 WebRTC 细节未获官方证实。

**项目内取证文件**
`docs/agent/architecture.md`、`services/pi-runtime/DEPENDENCIES.md`、`vendor/earendil-works/pi/packages/agent/src/harness/agent-harness.ts`、`vendor/earendil-works/pi/packages/coding-agent/docs/extensions.md`、`services/pi-runtime/src/tools/tiering.ts`、`services/pi-runtime/src/gate/turn-budget.ts`、`services/pi-runtime/src/hook-contract.ts`、`services/pi-runtime/src/session-manager.ts`、`apps/server/src/agent/delivery-authorization.ts`、`apps/server/src/agent/delivery-execution.service.ts`、`apps/server/src/agent/agent-canvas-tools.service.ts`、`apps/server/src/sessions/canvas-op-write.ts`、`apps/server/src/agent/pi-runtime/pi-events.ts`。
