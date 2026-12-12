# 缺陷单 — skill 触发率探针的「测量窗口错位」假阴性

- **状态**：设计稿（**已改产品脚本 / 未合并 / 未部署**；`scripts/prod-skill-trigger-probe.mjs` 是本地取证工具，不进任何镜像，不影响生产运行态）
- **日期**：2026-12-12
- **触发**：第二层缺口（#1113 → `02437dd4`，已合并部署）真机取证首轮即暴露
- **前置**：`skills/commercial-video-planning/SKILL.md` 已上线（`GET /skills` = 13、`pi_runtime_skills_loaded` = 13、`pi_runtime_prompt_skills_tokens` 2160→2418、`healthz.version` = `02437dd4`）

---

## 0. 一句话结论

> **探针用「assistant 消息计数」而不是「id 差集」判定新回复，且轮次之间不确认上一轮 turn 已结束 ⇒ 下一轮的测量窗口错位到上一轮的回复上 ⇒ 后一轮的真实命中被读成未命中（假阴性）。**
> 实证：第 2 轮的 `load_skill{drama-motion-video}` 真实发生在 **03:09:43**，而探针第 2 轮的读数窗口在 **03:09:35 就已关闭** ⇒ 该轮读出 `hit=false`，而服务端累计指标 `pi_runtime_skill_loads_total{skill="drama-motion-video",outcome="ok"} = 1` 证明它**确实发生了**。

---

## 1. 实证时序（服务端事实源）

会话 `cmxjcqrry00r3n301wijitkea`（探针自建），prod pod `pi-lnk-runtime-75f7dfb45f-dpfst`：

| 时刻 | 事件 | 来源 |
|---|---|---|
| 03:01:41.831 | 用户消息1「帮我做一条抖音带货视频…要有分镜」落库 | `AgentMessage.createdAt` |
| **03:01:46.023** | **`load_skill{name:"commercial-video-planning"}`（+6.2s，本轮第一个工具调用）** | `events.jsonl` / `skill_loads_total` |
| 03:01:51.567 | `ask_user`（USP 单选）→ 阻塞 120s 超时 | `events.jsonl` |
| 03:09:26.205 | assistant 消息1 落库（「用户超时未作答，我按合理默认推进」） | `AgentMessage.createdAt` |
| 03:09:33 | 探针**截图 target-2**（第 2 轮读数窗口在此前已关闭） | 文件 mtime |
| **03:09:43.464** | **`load_skill{name:"drama-motion-video"}`（比截图晚 10s ⇒ 落在窗口外）** | `events.jsonl` |
| 03:12:59.571 | assistant 消息2 落库 | `AgentMessage.createdAt` |

**累计指标（独立通道）**：`pi_runtime_skill_loads_total{skill="commercial-video-planning",outcome="ok"} 1` / `{skill="drama-motion-video",outcome="ok"} 1`，**无 `unknown`** ⇒ 模型未猜错 skill 名。

---

## 2. 病根（三个叠加缺陷）

| ID | 缺陷 | 后果 |
|---|---|---|
| **D1** | `waitAssistantMessage(sessionId, afterCount)` 判「本轮有新回复」用 **`assistants.length > afterCount`（计数）**。第 1 轮超时后 `afterCount` **未更新**，第 2 轮一查就看到第 1 轮那条旧消息 ⇒ **立即返回** | 第 2 轮窗口在真实处理完成前就关闭 |
| **D2** | 轮次之间**不确认上一轮 turn 已结束**就发下一条。runtime 是 `STEERING_MODE/FOLLOW_UP_MODE = one-at-a-time` ⇒ 上一轮 turn 未结束时新消息**排队**（本例排队约 3 分钟，03:06:49 发出 → 03:09:37 才落库） | 排队期间一切读数都落在错误的时刻 |
| **D3** | `invalid = !sent.ok \|\| !replied.ok` 把「回复超时」与「消息没送达」混为一谈 | 商业/广告类请求**合法地**会走 `ask_user`（本例阻塞 120s）⇒ 回复常常超出窗口 ⇒ 样本被大量标成 invalid，真实命中被淹没 |

> **为什么 D1+D2 叠加必假阴性**：第 1 轮超时 ⇒ `afterCount` 仍是 0 ⇒ 第 2 轮轮询立刻把第 1 轮的旧消息当成本轮新回复 ⇒ 第 2 轮窗口在 turn 真正开始前就关闭 ⇒ 真实发生的 `load_skill` 落在窗口外。

---

## 3. 修法（三处，最小改动）

| 修法 | 做法 | 为什么这样修 |
|---|---|---|
| **M1 新回复判定改 id 差集** | `waitAssistantMessage(sessionId, seenIds)`：轮询取 assistant 消息，按 **id 集合差集**判「本轮有新回复」；**无论是否等到，都把当前全集并入 `seenIds`** | 计数法把「旧消息」当「新消息」；id 差集是唯一能区分「本轮的回复」与「上一轮的回复」的口径。**并入全集**是 D1 的直接补丁 |
| **M2 支持单 arm 运行（一会话一消息）** | 新增 `LNKPI_ARMS`（默认 `target,control`）；只跑一个 arm 时**整个 invocation 只有一条用户消息** ⇒ 不存在排队、不存在轮间污染、不存在跨轮误判 | D2 的根因是「同会话多条消息」。**一会话一消息**是唯一无需猜测 turn 状态就能保证样本独立的口径 —— 比「等 turn 结束」更可靠（无状态可依赖） |
| **M3 拆开 `invalid` 语义** | `invalid = !sent.ok`（消息没送达才不可判定）；新增 `replyTimedOut` 单列；`hit` 仍只由**服务端事件差值**决定 | 路由判据（加载了哪个 skill）**不依赖回复是否落库**。把超时当 invalid 会把有效样本误杀 |

**附带加固**：新增 `waitUserMessage()` —— 轮询确认**本轮用户消息确实被 runtime 接收**（落库）后才开始计事件窗口。
没有这一步，「消息没被接收 ⇒ 没有任何工具调用 ⇒ `hit=false`」与「模型确实没加载 skill」**不可区分**（假阴性）。

**M4（工具可发现性）**：新增 `pnpm probe:skill-trigger` 入口（`package.json`）。
取证脚本若只能靠 `node scripts/…` 手敲路径，下次复现就找不到 —— 可发现性是取证可复现性的一部分。

---

## 4. 判据纪律（不变）

- **只认服务端事实**：命中判据 = runtime pod `events.jsonl` 的 `tool_execution_start.toolName/args`；**交叉验证通道** = pod 的 `pi_runtime_skill_loads_total{skill,outcome}`（按技能名分组，事件层给不出）。
- **对照组强制**：必须带一个已在生产被验证过的 skill（`drama-motion-video`，历史 147 会话加载 87 次）作正对照，否则「零调用」无法归因。
- **必须带 n**：n < 12 只作方向信号；「4/4」不是 100%，是 n=4 的样本。
- **pod 未重启才有效**：`skill_loads_total` 是**进程内累计计数器**，pod 重启即归零 ⇒ 探针窗口前后须比对 pod 名，不一致则本轮差值作废。
- **失败样本须分类**：区分「静默答错（没加载任何 skill）」与「可恢复失败（加载了但猜错名 ⇒ `outcome=unknown`）」。

---

## 5. 复现命令

```bash
# 一会话一消息、单 arm 的干净样本（M2）
LNKPI_BASE_URL=http://119.29.173.89:8888 \
LNKPI_JWT_SUB=<userId> \
LNKPI_ARMS=target \
LNKPI_ROUNDS=1 \
LNKPI_POLL_LIMIT_MS=180000 \
node scripts/prod-skill-trigger-probe.mjs
```

**关联缺陷单**：`2026-12-12-commercial-video-planning-gap-design.md`（第二层缺口立项，本单为其取证工具的补丁）

---

## 6. 修法生效验证（生产真机，2026-12-12）

修法落地后重跑同一组真机样本。**每个 invocation = 一个全新会话 + 恰好一条用户消息**（M2），两通道独立取证。

### 6.1 汇总

| arm | 目标 skill | n | 指标通道命中 | 事件通道命中 | invalid | replyTimedOut | pod 稳定 |
|---|---|---|---|---|---|---|---|
| target | `commercial-video-planning` | **4** | **4/4** | **4/4** | 0 | 0 | ✓ |
| control | `drama-motion-video` | **4** | **4/4** | **4/4** | 0 | 0 | ✓ |

- **两通道逐样本完全一致**（每个样本的 `metricDelta` 与 `probeHit` 同为真），无分歧样本。
- **pod 全程未重启**（`pi-lnk-runtime-75f7dfb45f-dpfst` 前后一致）⇒ 累计计数差值口径有效。
- **无 `invalid` 样本**（消息均被 runtime 接收并落库）⇒ 每个否定结论都有效。
- 终态计数自洽：`commercial-video-planning|ok` 2→6（1 次早前取证 + 1 次单样本验证 + 4 次批次）、`drama-motion-video|ok` 1→5；**无 `unknown` 分量** ⇒ 模型从未猜错 skill 名。
- **互斥性正向证据**：control 批次期间 `commercial-video-planning|ok` 始终停在 6 未增加 ⇒ 短剧请求从未误触商业 skill。

### 6.2 判读边界（必读）

- **n=4 不是 100%**，只是 n=4 的样本；真实值 75% 时 n=4 出 4/4 的概率约 32% ⇒ **本结论是方向信号，不是概率结论**（n<12 的既有纪律）。
- 本轮能下的结论是**方向性的**：「新 skill 的 description 已能稳定把商业/带货类真实用户请求路由到 `load_skill`」；**不能**下的结论是「触发率 = 100%」。
- 样本量提升的唯一正当路径是**更多独立会话**（不是同会话多轮）——同会话多轮已被本文 D1/D2 证明会产生假阴性。

### 6.3 附带观察

- 商业/广告类 turn 的真实耗时 **222–498 秒**（`ask_user` 阻塞 120s + 约 20–40 次工具调用）⇒ 探针轮询窗口必须给到 600s 量级。
- 画布产物实证（真机截图）：策略节点写明「USP 单卖点『12小时保温』/ 受众通勤上班族 / 节奏模型 AIDA（≈30s，4-6 镜）/ 战役阶段 / 抖音 9:16」，并建 5 个 AIDA 镜节点（钩子→演示→场景→信任→CTA）⇒ **skill 的方法论完整落地**，不只是「加载了 skill」。

