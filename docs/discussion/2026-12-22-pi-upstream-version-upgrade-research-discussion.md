# pi 上游版本深度调研与升级裁决（0.99.2 → 1.11.0）

> 日期：2026-12-22 ｜ 性质：**决策来源（只读调研，零代码改动）** ｜ 基线：master `bf3ae9a4a`，`@earendil-works/pi-agent-core@0.99.2` + `@earendil-works/pi-ai@0.99.2` + 2 枚 pnpm patch
> 一手来源：npm registry（`@earendil-works/*` 全版本与 package.json）、GitHub `earendil-works/pi` v1.11.0 tag 的 `packages/{agent,ai,durable}/CHANGELOG.md`、`packages/durable/README.md`、各 release notes。既有内部裁决：`.workbuddy/audit/upgrade-0.85.1-to-1.4.0.md`（2026-11-01）、`docs/superpowers/specs/2026-11-16-c3-durable-migration-eval-design.md`、`docs/superpowers/specs/2026-11-29-durable-preparation-upstream-research.md`。

## 1. 结论先行

**不升级主线版本。维持 `0.99.2` 冻结；把「升级版本」和「提升 agent 能力」解耦。**

| 层 | 决策 | 一句话依据 |
|---|---|---|
| `@earendil-works/pi-agent-core` | **不升（永久停在 0.99.2）** | v1.0.0 起上游把 `AgentHarness`/Lane/drive 整层删除，1.11.0 的 `exports` 只有 `.` 与 `./package.json`；升上去不是升级，是本项目运行时底座直接消失、26 个生产文件编译失败 |
| `@earendil-works/pi-durable` 换轨 | **不立项，维持 C③ 默认裁决** | 到 1.11.0 仍首行声明 `Experimental. The API changes without notice between releases`，且 1.5/1.6/1.6.1/1.8/1.11 连续 5 次破坏性变更；未满足 C③ §3.3 的任何重审触发条款 |
| `@earendil-works/pi-ai` 单独局部升级 | **唯一值得做的兼容性 spike（需单独授权）** | 0.99.2→1.11.0 有大量 retry 分类修复、流式工具参数 O(n²) 修复、prompt cache warming helpers 与新模型支持；但 1.5.0 移除 TypeBox 主入口 re-export，且需 override 打破 `^0.99.2` 与重做 `addedToolNames` patch |
| 系统能力提升杠杆 | **按上游 durable 1.11.0 做概念 backport + 现有 L2 层演进** | 上游确实已把本项目自建的 subagent/交回件/门禁/后台任务/重连做成原生原语，但只在换轨形态下可获得；冻结期内以「概念借鉴、逐刀落地」取得收益 |

**对「是否应该升级以系统性提升 agent 能力」的直接回答**：以升级版本为手段，答案是**否**——v1.x 的红利全部落在与 0.99.2 不兼容的新运行时尚，且该时尚自身仍不稳定；以升级为目标的投入会与当前高频交付修复（#1128–#1141）争抢同一层不变量。真正能系统性提升能力的是**有选择地吸收上游 1.11.0 已验证的设计**（见 §6），而不是整轨迁移。

## 2. 版本事实基线（2026-12-22 实测）

npm `@earendil-works/pi-agent-core` 共 72 个版本，`dist-tags.latest = 1.11.0`，`modified = 2026-12-21T22:17:59Z`。GitHub releases 最新 `v1.11.0`（2026-12-21 22:24Z），v1.5.0 之后逐版节奏：

| 版本 | 日期 | 与本项目相关的实质内容 |
|---|---|---|
| v0.99.2 | 2026-09-30 | **harness（AgentHarness/Lane/drive）存续末代**；此后 npm 无任何 0.99.x 修复版 |
| v1.0.0 | 2026-10-01 | 分水岭：experimental harness 从 `pi-agent-core` 整体移除，新建 `packages/durable` |
| v1.5.0 | 2026-11-02 | `pi-agent-core`、`pi-ai`、`pi-durable` 同步 breaking：TypeBox 换成 `@earendil-works/pi-schema`；`Storage.commit()` 改批量 |
| v1.6.0 | 2026-11-20 | durable：Signals / tool park / gate park / code-mode namespace 重写（`pi.tool` v4、`pi.generation` v3）；agent：abort 批次补 tool result |
| v1.6.1 | 2026-11-25 | durable：全量 tagged union 化（park / Wrap / onYield / beforeCompact / SignalState / CommitResult）；pi-ai：大批 retry 分类修复、SSE 共享解析器 |
| v1.8.0 | 2026-12-03 | durable：`FileSystem.flushDir` 必填、索引字符串改纯文本（SQLite schema v3）；pi-ai：OpenRouter image API 改名 + 图像/决策模型 |
| v1.9.x–v1.10.0 | 12-09~12-11 | 主要 coding-agent / 模型目录 / codemode `api()` 与 pending namespaces |
| v1.11.0 | 2026-12-21 | durable：`abort()` 返回 `ConversationAbortResult` breaking、`ToolRegistration.subject`、code mode park、onRunEnd；pi-agent-core：`missingToolError`；pi-ai：Claude 5.6 / Gemini Helium |

**关键结构事实**：`pi-agent-core@1.11.0` 的 `dependencies` 仅 `@earendil-works/pi-ai@1.11.0` + `@earendil-works/pi-schema@1.11.0`，`exports` 仅 `.` 与 `./package.json`。而 `pi-agent-core@0.99.2` 的 `exports` 含 `./node`、`./harness/context`、`./harness/session`、`./harness/env/nodejs`、`./harness/runtime/reducer`、`./harness/session/testing`、`./experimental/pico3`。

## 3. 为什么主线版本「升不了」

### 3.1 消费面已被 harness 绑定

本仓生产代码中 **26 个文件**直接 import `@earendil-works/pi-agent-core`（含 `apps/server/src/skills/*`、`services/pi-runtime/src/session-manager.ts`、`gate/*`、`tools/*`、`trust-boundary.ts`、`compaction-check.ts`），**62 个文件**消费 `AgentHarness`/`JsonlSessionRepo`/`NodeExecutionEnv`/`BACKGROUND_CONTEXT`/`harness/` 等 v1.x 已删除符号。另有 2 枚 pnpm patch 挂载在 `0.99.2` 上（`patches/@earendil-works__pi-agent-core@0.99.2.patch` 恢复 `addedToolNames` 激活机制；`patches/@earendil-works__pi-ai@0.99.2.patch` 恢复 `ToolResultMessage.addedToolNames` 字段）。

### 3.2 升级 = 换轨，不是 upmerge

既有审计（2026-11-01）定级为 **XL**：需按 `Conversation`/`Entry`/`Task`/`Submission` 模型重写 session-manager、lane 消费、plan-gate-wiring、tools 上下文注入、SSE 桥、telemetry schema 与 conformance 测试；vendor 镜像整体替换，patch 治理规则重写。当时目标版本 v1.4.0；7 个月过去，换轨量级**只增不减**（durable 新增 Signals、park、namespace、tagged union、批量 commit、flushDir 等一整套新不变量）。

### 3.3 v1.x 主线红利不在本仓消费层

`pi-agent-core@1.5.0–1.11.0` 的全部 CHANGELOG 只有 4 条：`missingToolError`（1.11.0）、`streamProxy` 二次方耗时修复（1.6.1）、abort 补 tool result（1.6.0）、`disableContinuation` 转发（1.5.1）。这些都在低层 AgentLoop / proxy 上，本仓并不直接消费该层。**「升级 pi-agent-core」能带来的结构性能力增量 ≈ 0，而破坏 = 100%。**

## 4. pi-durable 1.11.0 的能力面与等价物对照

必须承认：上游 1.11.0 已经把本项目在 0.99.2 上自建的大量机制做成了原生原语，且配有 48 个官方示例。

| 本项目自建 / 痛点 | 上游 pi-durable 1.11.0 等价物 | 官方示例 |
|---|---|---|
| `spawn_subagent` + task-ledger + 结果交回 + G-3 超时兜底 | Child Tasks / `SubmissionDraft.notify` / `SubmissionSettled` 信号 / `onAbort: "keep"` / `defineSignal` | 21、23、38、43 |
| `ask_user` 交回件 + A2-3 可执行白名单 + ADR-0008 门禁 | `beforeTool` gate park + `ask-a-person` 睡眠任务 + 审批门 | 39、44 |
| 交付执行器 tick（`needs_repair`/`awaiting_action` 状态机） | Task checkpoint + `restart_limit` + park/sleep/wait + wake 重放 | 40、41、42 |
| propose-plan / plan-gate / 工具分层 DTL + `addedToolNames` patch | Plan mode extension / deferred `tool_search` / `Extension.namespaces` + pending namespaces / codemode `api()` 发现 | 26、10、9 |
| SSE 事件流 + `lastEventId` + 自研 gap 重连 | `Conversation.watch()` / `ConversationTranscript` 窗口与 gap 合并 / `WatchHandle` | 31 |
| 后台 compaction + 同步阻塞 + 巨行 preparation 兜底（360MB→171MB） | 后台 compaction（不阻塞 idle）、`beforeCompact` tagged hook、checkpoint 持久化取代 `pi.op.preparation` | 24 |
| 视觉三态 / 图片适配 | `@earendil-works/pi-durable/images/fit` + `createFitImagesExtension` + 双图像处理器 | 47 |
| 自建 metrics / usage 投影 | `pi.usage` 文档 + `recordUsage()` + `UsageDoc` | — |

### 但稳定性证伪了「现在换轨」

`packages/durable/README.md` 第 6 行到 1.11.0 仍原文：**`> Experimental. The API changes without notice between releases.`** 且 README 全文**无迁移指南**（无 `migration` 章节，无 harness→durable 的迁移文档）。v1.5.0–v1.11.0 的 breaking 密度实证这不是措辞客套：

- **1.5.0**：全部 tool schema 换 `@earendil-works/pi-schema`，`Storage.commit()` 从单批改批量 + `receive` 回调，Watch 语义重写；
- **1.6.0**：`Extension.namespace` 取代 name-prefix 命名空间（无 fallback），`pi.tool` v4 / `pi.generation` v3，**旧版本写的库新版本可能打不开**（`task_too_old`）；
- **1.6.1**：park / Wrap / onYield / beforeCompact / SignalState / CommitResult **全部改成 tagged union**，事务形式 `submit` 改名 `admit`；
- **1.8.0**：`FileSystem.flushDir` 变必填，索引字符串改纯文本（SQLite schema v3 / StoreStorage v2）；
- **1.11.0**：`Conversation.abort()` 返回值由 `void` 变为 `ConversationAbortResult`（结构类型声明不兼容）。

对照 C③ §3.3 重审条款：① 脱离 Experimental 且发布迁移指南 → **未满足（双否）**；② 生产 compaction 压力实证阻塞 → 本仓已有 preflight + 180MB fail-closed + 1GB 堆上限兜底，未触发「阻塞」；③ 形态 B 客户端 APP 且崩溃恢复成为产品需求 → **未触发**。结论：**既有「默认不迁移」裁决在 1.11.0 上依然成立，且证据比 1.4.0 时更强。**

## 5. 唯一可评估的局部升级：pi-ai 1.11.0

### 5.1 可吃到的真实红利

- **可靠性（与本项目 `openai-completions` / Agnes 中转直接相关）**：1.5.0 修复流式工具参数每 delta 重解析造成的 O(n²) CPU/内存（90KB 工具调用峰值 ~140MB 堆）；1.6.1 修复 SSE 事件每 chunk 重扫二次方耗时、大量 gateway 瞬时错误未触发 retry、`isContextOverflow()` 误把 `plugin_request_too_large` 判为上下文溢出；1.6.0 修复 `ECONNRESET`/`EPIPE`/`Connection closed.` 不重试；1.5.1 修复 `tools: []` 触发 vLLM 0.20+ 400、 Anthropic 消息线程、prompt cache warming 公共 helper。
- **成本与性能**：1.5.1 将 cache warming 策略下沉为公共 helper（`evaluateCacheWarming()` 等）；1.6.0 修复 OpenAI Codex prompt cache 失效；1.7.0 模型目录级缓存与 copilot 缓存保持。
- **模型覆盖**：Claude Opus/Sonnet 5.6、GPT-6.2/6.3、Gemini Helium 等；本项目生产主模型为 `agnes-2.5-pro`（`services/pi-runtime/src/model-assembly.ts` 自定义 provider + `openAICompletionsApi`），BYOK 也可能接 OpenAI/Anthropic，新模型目录对 BYOK 有边际价值。

### 5.2 四道必须过的兼容闸门

1. **版本约束**：`pi-agent-core@0.99.2` 依赖 `"@earendil-works/pi-ai": "^0.99.2"`，按 0.x 语义锁定 `<0.100.0`；单独升 pi-ai 必须 `pnpm.overrides`，属**主动打破上游依赖声明**。
2. **TypeBox 主入口移除**：pi-ai 1.5.0 起主入口不再 re-export `Type`/`Static`/`TSchema`，`typebox` 不再是依赖。本仓约 37 个源文件、400+ 处 `Type.*` schema 定义（其中 `canvas-write.ts` 143 处、`render-canvas-view.ts` 38 处）。虽可改为从 `typebox` 直接 import（JSON Schema 仍兼容），但 `pi-agent-core@0.99.2` harness 内部也消费 pi-ai 的 TypeBox 类型与 `validateToolArguments`，跨版本隐式契约**未经验证**。
3. **patch 重做**：`patches/@earendil-works__pi-ai@0.99.2.patch` 是在 `dist/types.d.ts` 上恢复 `ToolResultMessage.addedToolNames`；1.11.0 的类型文件与校验链已经变化，须按新版本重新制作并验证 `addedToolNames` 透传仍生效（DTL 下沉路线依赖它）。
4. **行为回归**：`tools: []` 省略、Anthropic message threads 默认开启、strict 工具回退策略、`onResponse` 触发时机变化，均可能改变本仓现有测试与生产行为。

### 5.3 建议的 spike 形态（不是现在执行）

在独立 worktree 里做「只升 pi-ai 到 1.11.0 + override + 重做 patch」的编译与全量测试对照，判据必须包含：① shared/server/web 三处 `tsc --noEmit` 全绿（vitest 只转译不类型检查，不能替代）；② 全部 pi-runtime 真实 harness 集成测试通过；③ DTL `addedToolNames` 端到端激活探针绿；④ 与基线 worktree 的测试数/通过数对照（排除本仓已知 jsdom 169 文件加载失败的环境噪音）。**四闸门任一不过即止损，不迁就 harness 侧改造**（那会滑向 XL 换轨）。

## 6. 不升版本时，如何系统性提升 agent 能力

按「等价物检索 → 接线优先 → 禁造数」第一原则，把上游 1.11.0 已验证的设计按数据触发逐刀 backport 到现有 L2 层，收益确定、成本可控：

| 候选 | 上游 1.11.0 证据 | 本仓对应落点 / 触发判据 |
|---|---|---|
| 交回件与门禁的「可恢复等待」语义 | 39-ask-a-person / 44-approval-gate / `defineSignal` + `sleep` + `cancel` | 当前 G-3 24h 停扫 + A2-3 白名单已解决可见性与悬挂；只有出现「进程重启后交回件丢失/重复」生产样本时立项 |
| 后台 compaction 与截断上抬 | durable 后台 compaction、`beforeCompact` tagged hook、compaction summary 无硬上限 | C③ 已登记 backport ①：先观测 `pi_runtime_task_entry_truncated_total`，**零样本不动** |
| 缓存主动预热 | pi-ai 1.5.1 公共 cache warming helpers + `pi.usage` | C③ backport ③：观测面已就绪，等多 run `cacheRead` 占比异常数据后立项 |
| 代码模式 / 工具发现 | codemode `api()` + pending namespaces + `ToolRegistration.subject` | 与本项目 47 工具常驻 + DTL 下沉路线对照；仅在工具数继续膨胀导致 prompt 成本可观测恶化时评估 |
| 运行时可靠性 | pi-ai 1.5–1.11 约 40 条 retry / 流式 / 溢出识别修复 | 通过 §5 的 pi-ai spike 局部获取，无需换轨 |

## 7. 裁决与授权边界

1. **裁决**：维持 `0.99.2` 冻结；不升 `pi-agent-core`、不启动 `pi-durable` 换轨；将「pi-ai 1.11.0 兼容性 spike」作为唯一待批准的技术验证项。
2. **重审门槛（把 C③ §3.3 具体化）**：上游 durable 摘除 `Experimental` 声明 + 提供官方 harness→durable 迁移指南 + 连续至少 2 个 minor 无破坏性变更 + 在旁路用 MemoryStorage 完成独立 spike，四条同时满足才重开换轨立项。
3. **边界**：本轮为只读调研 + 本报告落档，**未改任何代码/依赖/补丁，未提交、未开 PR、未部署**。任何升级实施、合并与生产取证均需单独授权。

## 8. 一手来源索引

- npm registry：`https://registry.npmjs.org/@earendil-works/pi-agent-core`、`.../pi-ai`、`.../pi-durable`（版本列表与 `package.json` 依赖/导出）
- GitHub API：`https://api.github.com/repos/earendil-works/pi/releases?per_page=15`、`.../contents/packages/{agent,ai,durable}/CHANGELOG.md?ref=v1.11.0`、`.../contents/packages/durable/README.md?ref=v1.11.0`
- 本仓：`docs/agent/architecture.md`、`vendor/earendil-works/pi/VENDORED.md`、`services/pi-runtime/DEPENDENCIES.md`、`.workbuddy/audit/upgrade-0.85.1-to-1.4.0.md`、`docs/superpowers/specs/2026-11-16-c3-durable-migration-eval-design.md`、`docs/superpowers/specs/2026-11-29-durable-preparation-upstream-research.md`
