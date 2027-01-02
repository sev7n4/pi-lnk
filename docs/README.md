# docs 目录说明

整理于 2026-10-03，2026-10-04 补提示词审计报告登记，2026-10-07 更正 `superpowers/` 索引的维护方式（改为走生成器）。

## 根目录的两份提示词工程审计报告

| 文件 | 内容 | 性质 |
|---|---|---|
| `2026-10-02-prompt-engineering-audit.html` | **Round 1 · 现状审视**：16 条缺口（P0×4 / P1×6 / P2×6）+ 五窗口路线图。基线 `0593c3d` | 活资产 —— 缺口清单仍是唯一一份完整 P0/P1/P2 分级 |
| `2026-10-02-prompt-engineering-audit-round2.html` | **Round 2 · 重构路线**：Round 1 每条建议 × vendor 能力对照（现成/半/未用三档）+方案 A/B/C + W1–W8 路线图。基线 `d574b8b` | 活资产 —— 唯一一份「哪条能吃 vendor、哪条要自建」的取证 |

配套的**进展对账**见
[`superpowers/plans/2026-10-04-prompt-audit-gap-status.md`](./superpowers/plans/2026-10-04-prompt-audit-gap-status.md)
—— 16 条缺口逐条对到 `origin/master 006af0a` 的代码事实。

⚠️ **这两份 HTML 曾一度丢失**：它们原本是未跟踪文件，一次 `git stash -u` 把它打进
`d31f739`（stash commit）后该 stash 被 drop，文件从工作区与 master 双双消失，
只存在于悬空对象里，靠 `git fsck --lost-found` 才捞回。2026-10-04 已恢复为 tracked。
**教训：审计报告这类"结论资产"必须入库，不能只放工作区。**

## Agent 工程规范（2026-10-04 整改）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`../AGENTS.md`](../AGENTS.md) | **agent 在本仓库工作的唯一权威规范** —— 新增系统地图、角色边界、变更影响面矩阵、完成定义（DoD）、PR 规范 5 节；纠正 CI 触发面描述错误；计数改为可实测获取 | 活资产 —— **每次改动需回代码核实** |
| [`superpowers/specs/2026-10-04-agents-md-hardening-design.md`](./superpowers/specs/2026-10-04-agents-md-hardening-design.md) | 本次整改的设计规格（含身份三层归属的决策依据） | 活资产 |
| [`superpowers/plans/2026-10-04-agents-md-hardening.md`](./superpowers/plans/2026-10-04-agents-md-hardening.md) | 实施计划 | 活资产 |
| [`link-audit-2026-10-04.html`](./link-audit-2026-10-04.html) | **Markdown 断链审计报告** —— 全仓 583 个 md，原始命中 604 条 ⇒ 真断链 14 条（已修 4 / 登记 19），含噪音收敛规则与门禁设计 | 活资产 —— 数字可用 `pnpm verify-links` 重跑核对 |
| [`agents-md-review-2026-10-04.html`](./agents-md-review-2026-10-04.html) | AGENTS.md 评审报告（7 维度评分 + P0/P1/P2 问题清单），基线 `352b44f` | 活资产 —— **结论资产，已入库** |

⚠️ **本节的存在理由**：同目录的两份提示词审计 HTML 曾一度丢失（未跟踪文件被 `git stash -u`
打进 stash 后该 stash 被 drop），只存在于悬空对象里，靠 `git fsck --lost-found` 捞回。
**审计/评审报告这类"结论资产"必须入库，不能只放工作区。** 本次评审报告从创建起即为tracked。

⚠️ **外部引用契约**：规范体系（`AGENTS.md` + `docs/agent/*.md`）里的以下章节名
被 ADR 与 charts README 按名引用，**改动时必须保持标题文本不变**
（注意部分标题含 emoji 与副标题，如 `## ⭐ 分支纪律（最高优先级）`）：

| 章节名 | 所在文件 | 引用方 |
|---|---|---|
| `pi 内核版本` / `pi-runtime 开发纪律` / `端口约定` | `docs/agent/architecture.md` | `adr/0001`、`adr/0009`、`charts/pi-lnk-runtime/README.md` |
| `文档管理规范` | `docs/agent/docs.md` | `adr/0008`（2 处） |
| `分支纪律` / `仓库结构` / `必须先做的事` / `核心 skill 路由` / `本机环境` | `docs/agent/*.md` | `docs/adr/README.md` 等 |
| `系统地图` / `你的角色与边界` / `变更影响面矩阵` / `完成定义` / `PR 规范` | `AGENTS.md` | — |

`pnpm verify-claims` 的判据 2 校验这一点，**扫的是整个规范体系**（主文件 +
`docs/agent/*.md`），所以章节下沉后仍算在位 —— 这是拆分后刻意保持的护栏。

> 2026-10-04 拆分前，这些章节全部在 `AGENTS.md` 单文件里（526 行）。
> 拆分是为了让主文件只留「任何上下文都要看得见」的内容。

## 产品交互契约（2026-10-06 起）

产品级交互契约的权威来源。与 `docs/agent/*.md`（**工程**规范）分工不同：那里管"agent 在本仓库怎么干活"，这里管"**产品里的 agent 怎么跟用户交互**"。

| 文件 | 内容 | 性质 |
|---|---|---|
| [`superpowers/specs/2026-10-06-selection-as-default-reference-design.md`](./superpowers/specs/2026-10-06-selection-as-default-reference-design.md) | **画布选中 = Agent 默认指代**（代号 SEL-REF）—— 产品定义 + 落地规格。承接 M3 的 D-B，并显式划清「指代 ≠ 素材注入」「指代 ≠ 授权」 | 活资产 —— 产品级交互契约 |
| [`superpowers/plans/2026-10-06-selection-as-default-reference.md`](./superpowers/plans/2026-10-06-selection-as-default-reference.md) | **SEL-REF 实施计划** —— 6 个 task（纯函数 / kind 登记 / 契约 / Nest 拼装 / 前端回执 / 上线验收），逐 task 带 TDD 步骤、Review Focus 与回滚顺序 | 活资产 —— 实现依据 |
| [`superpowers/specs/2026-10-06-propose-confirm-deterministic-design.md`](./superpowers/specs/2026-10-06-propose-confirm-deterministic-design.md) | **propose 确认的确定性信号** —— 事故复核（点生成被判成取消）+ 确认/取消/超时/中止各自的权威信号表 + L1/L2 落点与回滚 | 活资产 —— 产品级交互契约 |
| [`superpowers/specs/2026-10-06-audio-node-unified-capability-design.md`](./superpowers/specs/2026-10-06-audio-node-unified-capability-design.md) | **音频节点统一创作能力**——顶层模态不变（图/文/音/视频），音频节点内部分 `voice / design / music` 三类；agent 按需求自主选分类、填参数、产出音频。含平台级 StepFun 通道（阶段 0）与 gen→music 优先顺序 | 活资产 —— 已复核，实施中 |
| [`superpowers/plans/2026-10-06-audio-node-unified-capability.md`](./superpowers/plans/2026-10-06-audio-node-unified-capability.md) | **音频节点统一创作能力实施计划** —— 11 个 task（平台 StepFun 通道 / AudioKind 元数据 / resolver 分流 / design 同步 / music 异步 / 工具扩展 / 前端三分类 / 治理同步 / 验收），逐 task 带 TDD 步骤、Review Focus 与回滚顺序 | 活资产 —— 实现依据 |
| [`superpowers/specs/2026-10-21-turn-continuity-design.md`](./superpowers/specs/2026-10-21-turn-continuity-design.md) | **回合连续性** —— 故障后用户说「继续」能接上。生产取证（Nest/pi 双写静默分叉）+ 三层根因 + 行业（Codex/Claude Code/WorkBuddy）对标 + 「第四份状态」落 Nest DB（权威）、每轮重算注入动态块、跨压缩走既有 `RetentionState` 通道 | 活资产 —— 产品级交互契约 |
| [`superpowers/plans/2026-10-21-turn-continuity.md`](./superpowers/plans/2026-10-21-turn-continuity.md) | **回合连续性实施计划** —— 三批（恢复层/双写对账/未完成态可见+自动续跑），含架构修正说明（初版 pi 侧 custom entry 方案的三处不成立）与各批次风险回滚 | 活资产 —— 实现依据 |
| [`superpowers/specs/2026-10-21-turn-continuity-batch3-design.md`](./superpowers/specs/2026-10-21-turn-continuity-batch3-design.md) | **回合连续性批次 3** —— 未完成态可见（画布节点 `status: incomplete`）+ 自动续跑（复用 `generation-recovery` 派发器，不新造限流）。含子项拆分（3.1 后端/前端、3.2 自动续跑）与各自的不变式判据 | 活资产 —— 实现依据 |

| [`superpowers/specs/2026-10-21-multi-device-consistency-design.md`](./superpowers/specs/2026-10-21-multi-device-consistency-design.md) | **多端同会话一致性** —— 手机/PC 同画布的对话记录实时同步 + 并发发起归属。生产取证（样本会话 Nest 表 7 行 vs pi transcript 66 entry / 4 run；**第一个 run 618.6s 成功但零落库**；插话不入表刷新即消失；209 thread 中 29 个 user>assistant）+ 四层拆分（执行/观测/投影/队列）+ vendor `lane.watch()` 等**此前全零使用**的上游原语盘点 + Codex/Claude Code/IM 对标 + 六条可复用判据 D1–D6 | 活资产 —— 产品级交互契约 |
| [`superpowers/plans/2026-10-21-multi-device-consistency.md`](./superpowers/plans/2026-10-21-multi-device-consistency.md) | **多端同会话一致性实施计划** —— 三批（止血 / 观察-投影-队列结构 / 对账与身份），Task 1 专门复现长任务丢库根因（假设不成立则 P0-2 重评，不基于假设改架构） | 活资产 —— 实现依据 |
| [`superpowers/specs/2026-10-25-mobile-node-lifecycle-design.md`](./superpowers/specs/2026-10-25-mobile-node-lifecycle-design.md) | **移动端节点生命周期与载体分工** —— 模式①（agent 驱动画布，主战场）/ 模式②（用户主动 FAB+，次要）分工；模式① 三载体 = 类型原生查看器 + 轻量「提示词+意见」编辑器（参数只读）+ 生成权归 agent；标注 = 手指自由圈选出一张带标记的整图（零新契约）；锚 = 双向连接器与统一载荷信封，标注经「⚓ 带回对话」回传。含六条铁律 P1–P6、6 张 Mermaid 结构图、18 项文件级改动清单、12 条行为级守卫、21 项真机走查清单、9 条风险；**新增 §4.11 跨端视觉与组件哲学**（iOS HIG / Material 3 对齐：长按改 Menu 语义、一级 ≤5 项、破坏性置顶、撤销优先、图标内联 SVG、浮层统一 `MobileSheet` 基座） | 活资产 —— 产品级交互契约 + 实现依据 |
| [`superpowers/specs/2026-10-25-mobile-node-lifecycle-review-draft.md`](./superpowers/specs/2026-10-25-mobile-node-lifecycle-review-draft.md) | **移动端节点生命周期原始评审稿（v1.4）** —— 上述规范化继任者的原稿，**原样归档**（含 §10–§18 全部评审补充章节与 §9 A–M 十三项拍板项的原始论证）。⚠️ 已校正 4 处跨章节逻辑冲突后规范化；实施依据一律以规范化继任者 + ADR-0013 为准 | 归档 —— 决策追溯依据 |
| [`superpowers/plans/2026-10-25-mobile-node-lifecycle.md`](./superpowers/plans/2026-10-25-mobile-node-lifecycle.md) | **移动端节点生命周期实施计划** —— 9 个 task（tap 门控 / 查看器退出 / 删除撤销优先 / **长按菜单化+操作集** / 多选选择模式 / **轻量编辑器替换 PC dock** / **标注层+锚回传** / 行为级守卫 / **跨端组件哲学落地**），每 task 含「写失败测试→跑失败→最小实现→跑通过→commit」五步与真实测试代码；含 21 条全局约束、6 条 Review Focus、25 项文件级改动清单映射 + 5 个 PR 分组建议 | 活资产 —— 实现依据 |

> 该规格的两条实证前提已在文首标注：① 长任务丢库**缺一条直接日志**（生产日志已轮转），
> 须由计划 Task 1 复现；② 插话不入库已有生产实证。
> ⚠️ **与 PR #534 的边界**：#534（已在 master）做了插话的**前端气泡层**，
> 本规格 Task 8 只承接其**后端落库**部分，不改 #534 既有实现。

> 该规格**不新增 agent 工具**（走会话级 SSE 与投影面），因此不阻塞
> `agent/tool-framework-roadmap.html` §4 P1 的常驻集下沉。

## 连线根治闭环（2026-10-28 起）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`discussion/2026-10-28-canvas-agent-architecture-review-discussion.md`](./discussion/2026-10-28-canvas-agent-architecture-review-discussion.md) | **画布 Agent 架构审视**——移动端连线不可见 canary → 上游 pi 能力对照（7 项未用）+ F1–F18 静默失败清单 + P0–P4 治本路线图 + §9 评审（G1–G8 修订项） | 活资产 —— 方向/决策来源 |
| [`superpowers/specs/2026-10-28-canvas-edge-remedy-loop-design.md`](./superpowers/specs/2026-10-28-canvas-edge-remedy-loop-design.md) | **SP-F 连线根治闭环**——Q1 移动端边可见性 + P1c connectNodes 回执（缩范围：SP-D 已在 master 落 fail-closed）+ O1/O2 派发/暂存丢弃可观测；含实施期 Task 1 Ruling 修订 | 活资产 —— 实现依据 |
| [`superpowers/plans/2026-10-28-canvas-edge-remedy-loop.md`](./superpowers/plans/2026-10-28-canvas-edge-remedy-loop.md) | **SP-F 实施计划**——3 task TDD 步骤 | 活资产 —— 实现依据 |
| [`superpowers/specs/2026-11-09-sp-e-canvas-cas-decision-gate-design.md`](./superpowers/specs/2026-11-09-sp-e-canvas-cas-decision-gate-design.md) | **SP-E 画布并发写 CAS：决策门规格（v2.1，13 章）**——v2 CAS 方案重估，裁决 `A—决策门` 三阶段；最终 `DECIDED_NO_GO_FOR_IMPLEMENTATION`（2026-11-10） | 已结项 —— 决策来源 |
| [`superpowers/plans/2026-11-09-sp-e-phase1-observability.md`](./superpowers/plans/2026-11-09-sp-e-phase1-observability.md) | **SP-E 阶段 1 零契约观测计划**——#805 实施依据 | 已结项 —— 实现依据 |
| [`superpowers/specs/2026-11-10-historical-failure-scope-design.md`](./superpowers/specs/2026-11-10-historical-failure-scope-design.md) | **历史失败分窗与「忽略/不再提示」**——生产取证（4 条真失败、92/92 无产物且已退费）+ 根因链（加载期对账 `failed→error` 触发 toast）+ `failureScope` 三态契约 + 12 条行为级用例 / 8 组变异 + 端到端浏览器复测为闭环前置；含 #815 回滚定位 | 活资产 —— 实现依据 |
| [`superpowers/plans/2026-11-10-historical-failure-scope.md`](./superpowers/plans/2026-11-10-historical-failure-scope.md) | **历史失败分窗实施计划**——Task 0 回滚 #815 → Task 1–4 纯函数/对账/UI TDD → Task 5 门禁 → Task 6 合并部署与端到端复测；含 Review Focus 与回滚顺序 | 活资产 —— 实现依据 |
| [`ops/2026-11-10-historical-failure-scope-prod-verify.md`](./ops/2026-11-10-historical-failure-scope-prod-verify.md) | **生产端到端复测 runbook**——复用 `scripts/prod-cdp-smoke.mjs` 自签 JWT 只读通道；黄条计数 0 / 静态标记 4 / 诊断可查 / 忽略刷新不复发；区分 A 级 DOM 证据与 B/C 级推断证据 | 活资产 —— 生产取证 |
| [`adr/0016-creative-skills-ecosystem-compatibility.md`](./adr/0016-creative-skills-ecosystem-compatibility.md) | **ADR-0016 创作类 Skills 生态兼容**——生态化从阶段四提前；双通路归一 + 三档兼容 C0/C1/C2/C3 + 服务端确定性安装；agent 不执行前置步骤；以 WorkBuddy 为行为北极星、复刻契约不复制信任模型 | Accepted —— 方向/决策来源 |
| [`superpowers/specs/2026-11-10-creative-skills-ecosystem-discovery-loading-design.md`](./superpowers/specs/2026-11-10-creative-skills-ecosystem-discovery-loading-design.md) | **创作类 Skills 生态兼容：技能发现与双通路加载设计规格（13 章）**——完整分析事实依据（含 §3.9 WorkBuddy 北极星实现解剖 F38–F55）与既有判断显式修订/推翻清单、§4.7 逐能力复刻裁决、4 张结构图、M0/M1 行为级验收判据与可转红负例、M0–M4 路标与两个北极星验收线 | 活资产 —— 待评审，实施依据 |
| [`superpowers/specs/2026-11-16-creative-skills-ecosystem-discovery-loading-design-v2.md`](./superpowers/specs/2026-11-16-creative-skills-ecosystem-discovery-loading-design-v2.md) | **创作类 Skills 生态兼容规格 v2（上游原语接线修订稿，13 章）**——§0 逐节差异表（v1 13 节逐条处置）；§3.1 上游原语清单事实基座 U-1…U-11；§10 M0 可达性探针判据 M0-P1–P11 与可转红负例；附录 A 探针全文 / B 实跑 stdout（11/11 GREEN、变异 4/4 RED）/ C 原语速查。⭐ 实证 `setResources` 不落盘 ⇒ resume/fork 必须重注入 | 活资产 —— **执行面以此稿为准**，待评审 |
| [`superpowers/plans/2026-11-16-m0-upstream-skills-wiring.md`](./superpowers/plans/2026-11-16-m0-upstream-skills-wiring.md) | **M0 上游原语接线实施计划**——W1 `resources` 唯一注入点 / W2 index 每轮 `getResources()`+上游 formatter（预算外装配，B-3 顺序恒定）/ W3 `forceSkills` 收敛 `lane.skill`（未知名 fail-closed 400，#909 补路由映射）/ W5 `load_skill` 描述对齐 `<available_skills>`；探针落库 11/11、变异 M-W1/W2/W3 全 RED；pi-runtime 2020/2020 + tsc 干净；生产行为级冒烟见规格 v2 §10.3.1 | 活资产 —— 实现依据（已闭环） |
| [`superpowers/specs/2026-11-15-creative-domain-harness-quality-gates-design.md`](./superpowers/specs/2026-11-15-creative-domain-harness-quality-gates-design.md) | **创作域 Harness 质量保障体系复审与立项规格（短剧链路）**——以代码+生产+生态一手逐条裁决外部「新建六门」草案：9 类方言门映射到既有 skill/harness 资产，驳回 face embedding / VLM 硬门与 13 个新工具；附录 C 三次复核回填；**附录 D v1.3 定稿：第一原则「吃满上游、不重复造轮子」+ 收敛裁决**（三 oracle 重锚既有锚点）。三张 Mermaid 结构图，配图校验通过 | 活资产 —— 决策门依据（docs-only） |
| [`superpowers/specs/2026-11-15-d1-creative-asset-contract-design.md`](./superpowers/specs/2026-11-15-d1-creative-asset-contract-design.md) | **D-1 创作资产契约与可执行判定层立项规格**——把 18 个建议工具收敛为「数据模型+单一写者事务+确定性判定器+只读面+离线 grader+观测」六层契约（零新增工具/model/事件）；三条 oracle、零副作用硬拒链；**附录 D.7：D.1–D.6 中间方案全作废，三 oracle 重锚既有锚点** | 活资产 —— 实施依据（代码刀 #900/#901 已合入上线） |
| [`superpowers/plans/2026-11-15-d1-creative-asset-contract.md`](./superpowers/plans/2026-11-15-d1-creative-asset-contract.md) | **D-1 实施计划（7 任务 SDD）**——L0 zod schema + Prisma 加列 → L1 contentHash/下游闭包原子写 stale → L2 三 oracle + acceptance DSL → L3 只读 details → golden cases + 全量门禁；含 Review Focus 五失败模式与变异自检纪律 | 活资产 —— 实现依据（已执行） |
| [`superpowers/plans/2026-11-16-d1-creative-asset-contract-finalization.md`](./superpowers/plans/2026-11-16-d1-creative-asset-contract-finalization.md) | **D-1 复审定稿全量实施计划**——第一原则驱动的收敛：R0 定稿重新入库 + R1 三 oracle 重锚既有锚点（零新增字段/migration）+ R2 客户端 PATCH stale 传播；8 条 Global Constraints + 5 个 Review Focus + 阶段门 | 活资产 —— 本轮实施依据（待一次性 SDD/native 实施） |
| [`superpowers/plans/2026-11-16-m1-skills-control-plane.md`](./superpowers/plans/2026-11-16-m1-skills-control-plane.md) | **M1 技能控制面实施计划**——4 子刀（M1-1 Nest 三表十端点+纯函数 / M1-2 runtime 通道+setResources 即时生效 / M1-3 web 发现页双面 / M1-4 golden 重写+收口）；契约先冻结：Nest `buildSkillResources` 组装 `Skill[]` 经 create body 透传（无签名无缓存）、全量换集热更新、两层 fail-closed；判据映射 M1-A1–A11 / N1–N13；§8 实施记录（contentHash 身份勘误 + vendor ESM patch + M1-2 runtime 通道：mergeSkillResources/sidecar 持久化/setUserResources） | 活资产 —— 实现依据（M1-1/M1-2 已合入，M1-3 待启动） |
| [`superpowers/plans/2026-11-16-m1-skills-acceptance-walkthrough.md`](./superpowers/plans/2026-11-16-m1-skills-acceptance-walkthrough.md) | **M1 技能控制面验收走查记录（M1-4 第 1 块）**——以 master 真实源码逐条核对 A1–A11 / N1–N13 / §4.7 Must：✅5 / ⚠️5 / ❌1（A9 userInvocable 断点）；完整变异实证仅 N2/N5，v2 §7.3 删除 N1/N6/N11/N12 的 v1 靶点未重定义；缺口 G1–G7（自定义 UI 入口 / golden / install 确认等）；**结论：M1 尚不能宣告全绿**，两条收尾路径见 §6 | 活资产 —— 验收结论（零代码/零部署） |
| [`superpowers/specs/2026-11-22-turn-phase-progress-design.md`](./superpowers/specs/2026-11-22-turn-phase-progress-design.md) | **一轮 Turn 内阶段性状态 + 阶段小结**——用户拍板「临时进度 + 完成时收口」（WorkBuddy 规则、历史干净）；含三家行业一手取证、代码逐行现状、渲染期派生数据契约、双通道不回退裁决与验收判据 | 活资产 —— 实施依据（已实现） |
| [`superpowers/plans/2026-11-22-turn-phase-progress.md`](./superpowers/plans/2026-11-22-turn-phase-progress.md) | **Turn 阶段视图实施计划**——R0 分支基线 → R1 阶段分类单源 → R2 纯派生视图 → R3 内联阶段条 → R4 接线与守卫 → R5 PR/CI/web-only 部署/生产 CDP；逐 task 带 TDD 片段、Review Focus 与回滚顺序 | 活资产 —— 实施依据（待执行） |

## 七步全链路创作工作流（2026-12-27 起）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md`](./superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md) | **七步创作链路统筹架构规格（已定稿）**——剧情类专属阶段骨架（维持商业题材硬分流）+ 服务端链式事务执行器（复用 DeliveryExecution 范式）；S1 软门 / S4 冻结 / S7 执行三处硬门、其余自动接力；S3 独立分集梗概、S6 `storyboardToClips` 确定性编译、S7 降级交付；回溯影响面与非付费阶段（S2–S6）有界自动重跑、付费 S7 禁自动重跑；P0–P3 拆分与 2026-12-28 四项用户裁决记录 | 活资产 —— 设计依据（已定稿） |
| [`superpowers/plans/2026-12-28-seven-step-chain-p0.md`](./superpowers/plans/2026-12-28-seven-step-chain-p0.md) | **七步链路 P0 实施计划**——阶段契约纯函数与有界自动重跑、两张项目级状态表、服务端 service/runner 与画布治理接线、`drama-script-writing` 拆出独立 S3 层、链路进度条 UI 骨架；含 Global Constraints、Review Focus 与逐 task TDD 步骤 | 活资产 —— 实施依据（Task 1–7 已在 `feat/creation-chain-p0` 完成验证，待合并） |
| [`superpowers/plans/2026-12-28-seven-step-chain-p1.md`](./superpowers/plans/2026-12-28-seven-step-chain-p1.md) | **七步链路 P1 实施计划**——S5 镜头表机检 + S6 `storyboardToClips` 确定性切片编译 + 产物锚点机检输入随落库持久化 | 活资产 —— 实施依据（P1 #1172 已合并） |
| [`superpowers/plans/2026-12-28-seven-step-chain-p2.md`](./superpowers/plans/2026-12-28-seven-step-chain-p2.md) | **七步链路 P2 实施计划**——S7 复用 `DeliveryExecution` 四步 tick + 渲染关时的降级交付与审片报告 + 有界自动重跑与回溯影响面 UI；三波修复 + 16 个变异自检点全命中 | 活资产 —— 实施依据（P2 #1173 已合并） |
| [`superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`](./superpowers/specs/2026-12-28-seven-step-chain-p3-design.md) | **七步链路 P3 规格**——篇幅参数分支（`ChainLengthProfile` + skill 散文双向钉死）+ 画布发现器（生产接线，闭环 I-6 的 **S2–S5 部分**；S6/S7 因缺生产阶段执行器不可达，见 §7 待裁决 7）+ 入口硬分流（Story 归属为唯一机器判据）；含 D10 计划集数取 `Story.episodeCount`、D11 标题双字段口径、D12 两条生产实况（F10 runner 未开 / F11 渲染开关已开）与顺序红线、D14 生产取证推翻字面量匹配（旧形态 fail-closed）、D2b/D5b 篇幅参数类型面真相与发现路径落地形态 | 活资产 —— 设计依据（已定稿，M1–M3 已实现；AC-9 已按 M4 裁决收窄为 S1→S5） |
| [`superpowers/plans/2026-12-28-seven-step-chain-p3.md`](./superpowers/plans/2026-12-28-seven-step-chain-p3.md) | **七步链路 P3 实施计划**——M1 入口硬分流 / M2 篇幅参数 / M3 画布发现器 / M4 全链路生产探针；含 Global Constraints（等价物检索结论）、Review Focus、逐 task TDD 步骤与变异自检清单；M1 复审修复波（3 Important + 4 Minor）、M2 类型洞修复（`length` 可选化 + `resolveChainLength` 权威取值器 + 类型层负向判据）、M3 发现器 + 修复波（S4 冻结投影逐字对齐写路径）均已实现并附「实现回填」；**M4 全链路生产探针待授权后执行** | 活资产 —— 实施依据（M1–M3 已完成，待合并部署） |
| [`ops/2026-12-28-creation-chain-p0-p2-prod-verify.md`](./ops/2026-12-28-creation-chain-p0-p2-prod-verify.md) | **七步链路 P0–P2 生产部署取证报告**——api/web/runtime 三条链的 run id 与结论、线上代码在场性 grep 取证、生产库计数快照；⚠️ 两条生产实况（F10 `CREATION_CHAIN_RUNNER_ENABLED` 未设置 ⇒ 链永不 tick；F11 `VIDEO_TIMELINE_RENDER_ENABLED=true` ⇒ 降级口径非生产路径）与 I-6 真实可达性推演；含入口门控探针的零污染 baseline | 活资产 —— 生产取证 |
| [`ops/2026-12-29-creation-chain-p3-prod-verify.md`](./ops/2026-12-29-creation-chain-p3-prod-verify.md) | **七步链路 P3 生产部署取证报告**——M1/M2 合并与部署（api/web/run 三条链 run id 与结论）、生产代码在场性 grep 取证、生产库计数快照；含 P3-M1 入口硬分流与 P3-M2 篇幅参数的生产实况核实 | 活资产 —— 生产取证 |
| [`ops/2026-12-29-creation-chain-p3-runner-gate-verify.md`](./ops/2026-12-29-creation-chain-p3-runner-gate-verify.md) | **七步链路 P3-M3 生产开闸取证报告**——`CREATION_CHAIN_RUNNER_ENABLED` 开闸全过程（`.env` 单键 upsert + `--force-recreate` 零波及 vt-worker）、开闸取证 **11/11 PASS**（V2 runner 活性 = 旧链开闸后第 1 tick 翻 `needs_repair`；V3c D16 建链即完成；V4 D15 零状态改动；V5d 放产物 ⇒ 下一 tick 自动推进；V6 D15b 等待上界 **1800.283 s** 毫秒级对账）+ web DOM 门控 **7/7**；含 §8 M4 可达性边界与 §9 未取证项 | 活资产 —— 生产取证 |
| [`ops/2026-12-29-creation-chain-m4-ui-verify.md`](./ops/2026-12-29-creation-chain-m4-ui-verify.md) | **七步链路 M4 生产真实 UI 取证报告（第一轮）**——⛔ 抓出 P0 生产致命缺陷：「启动剧情七步链路」入口在真实 UI 上 **100% 不可见**（五环根因链：NestJS `return null` ⇒ 200 + 空 body ⇒ axios `''` ⇒ `hasChain` 误判 ⇒ `stageRows` TypeError ⇒ 渲染中断）；含 web 单点收口修复 + 判据改打在**真实传输形态**上（既有假绿判据一并转真）+ 变异自检（8 failed，且报错与生产 console 逐字一致）+ D15 等待语义实时取证 + `canvas_snapshot_unavailable` 在线监测 + S6/S7 缺口登记 | 活资产 —— 生产取证 |

## 视频剪辑与帧资产能力（2026-12-31 起）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`superpowers/specs/2026-12-31-video-editing-frame-capture-design.md`](./superpowers/specs/2026-12-31-video-editing-frame-capture-design.md) | **视频剪辑能力规划与帧截取规格**——在 P0/P1/P2 时间线编辑器之上补齐「首帧 / 尾帧 / 当前帧 / 指定时刻」服务端 FFmpeg 确定性抽帧（落 `image` 节点 + `frameCapture` 溯源，零付费、独立能力位、双通道同构）与帧级精修（逐帧步进、精确时间码、裁到播放头、设为入点/出点）；含 14 条现状事实、近似物辨析（`lastFrameUrl` / `captureBaseImage` / `coverUrl` 均非帧截取）、等价物检索表、3 张结构图、AC1–AC13 判据与实施期 F0 spike 证据及 D-1/D-2/D-3 裁决 | 活资产 —— 实施依据 |
| [`superpowers/specs/2026-12-31-video-timeline-thumbnail-strip-design.md`](./superpowers/specs/2026-12-31-video-timeline-thumbnail-strip-design.md) | **时间线片段缩略图条（filmstrip）规格**——P2-1：V1 片段的雪碧图缩略图带（单进程 ffmpeg tile，1.5s/片段、~18KB、1 文件），1s 网格量化的文件级缓存（命中 0 成本）、并发槽 2、独立能力位 `VIDEO_THUMBNAIL_STRIP_ENABLED`、三层降级回退色块；含生产实测成本表、3 张结构图、AC1–AC10 判据与 4 组变异结果 | 活资产 —— 实施依据 |

## 短剧分镜脚本结构化表单（2026-12-31 起）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`superpowers/specs/2026-12-31-drama-storyboard-structured-script-form-design.md`](./superpowers/specs/2026-12-31-drama-storyboard-structured-script-form-design.md) | **短剧分镜脚本结构化表单规格（已拍板·可进实施计划）**——对齐「分镜=视频节点、分镜镜头=时间线区间」语义；`StoryboardScript` 结构化契约（五条硬规则：切分 / 连续时间线 / 台词三型对白·独白·旁白 + 对话对象与站位 / 音效闭集四轨含设计性静默 / 光影运镜逐镜头必填）；按模型时长能力切分 `planEpisodeUnits`（单集时长=用户选择或自定义，profile 只作推荐）；确定性序列化 11 列镜头表接既有 S5 机检与 S6 编译；~~`<8s` 维持 preset 硬门~~ ⇒ **二次裁决放开 `<8s` 分段**（删禁令、改段密度软建议）、**Σ 不再要求等于单集时长**（补镜头语义）；2 张结构图 + AC-1–AC-9 + Q1–Q7 裁决记录、H-1/H-2 移交清单与 §12.3 二次裁决证据表 | 活资产 —— 实施依据 |
| [`superpowers/plans/2026-12-31-drama-storyboard-structured-script-form.md`](./superpowers/plans/2026-12-31-drama-storyboard-structured-script-form.md) | **分镜脚本结构化表单实施计划**——M0 规格基线 → M1 shared 契约与纯函数（`StoryboardScript` 类型 / `planEpisodeUnits` / `validateStoryboardScript` 含 warnings / 序列化 / motion 组合）→ M2 放开 preset `<8s` 禁令 + `TIME_SEGMENT_MARKER` 支持小数（含既有判据翻转）→ M3 server 机检两步 → M4 表单组件与保存通道 → M5 skills 同步 → M6 门禁类型面 → M7 合并部署（需授权）；含 AC 对照与变异自检清单 | 活资产 —— 实施依据（待执行） |
| [`superpowers/specs/2026-12-31-storyboard-cinematography-reasoning-design.md`](./superpowers/specs/2026-12-31-storyboard-cinematography-reasoning-design.md) | **分镜镜头摄影推理规格（草案·待立项）**——由 Q3 裁决移交：景别 / 机位 / 运镜 × 剧情节奏（一镜到底·蒙太奇快切·升格变速·抽帧拖影·正反交替·渐进加速）的推理与形态2 多硬切启用；含 1 张结构图、等价物检索待办表、P1–P5 开放问题 | 占位 —— 待立项取证 |
| [`superpowers/specs/2026-12-31-storyboard-asset-batch-dispatch-design.md`](./superpowers/specs/2026-12-31-storyboard-asset-batch-dispatch-design.md) | **分镜表 → 资产批量派发规格（草案·待立项）**——由 Q7 裁决移交：分镜表推理资产清单（角色三视图+音色/场景/道具）→ `add_nodes_batch` 批量建图片与音频节点写提示词 → 批量 `propose_generation` 确认门 → 组资产节点一根连线 → 回填 `assetNodeIds/nodeBindings`；含 1 张结构图、等价物检索待办表、A1–A7 开放问题 | 占位 —— 待立项取证 |

## Coding agent 编码能力基础设施决策（2026-11-23 起）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`discussion/2026-11-23-coding-agent-infra-decision-discussion.md`](./discussion/2026-11-23-coding-agent-infra-decision-discussion.md) | **Coding agent 编码能力是否作为基础设施 + runToolCall 证伪**——「编码能力」拆为 coding agent 产品形态 vs code-as-action 范式；不做底座升级裁决；第一原则等价物检索结论表（6 项）；`runToolCall` 三条硬证据（低层 AgentLoop 体系 / harness hook 不互通 / 6→4 参签名不兼容）推翻「纯接线零风险」初判；三路线裁决（用户采纳「撤销 runToolCall 部分」）+ 三条重启判据 + 业界 Code Mode 对照 | 已结项 —— 决策来源（零代码改动） |

## 短剧逐集剧本流水线（2027-01-01 起）

| 文件 | 内容 | 性质 |
|---|---|---|
| [`discussion/2026-12-31-script-writing-skill-benchmark-review-discussion.md`](./discussion/2026-12-31-script-writing-skill-benchmark-review-discussion.md) | **竞品原创剧本写作 Skill 拆解与本项目剧本 Agent 审视**——竞品「工序」逐条裁决「照抄 / 适配 / 拒绝」；本项目产品面 P-1…P-6、架构面 A-1…A-7（含 S4 冻结只锚单节点、写手隔离无等价物）、skill 面缺陷清单（均带代码证据）；行业与学术调研；§9 用户 7 点裁决回执（专家包形态、逐集 just-in-time、C2 + S4 per-episode、A-3 排期修、账本方案、长度档归属、商业模式不进参数卡）；§10 自审（12 处冲突/缺口/错误） | 活资产 —— 决策来源（零代码改动） |
| [`superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md`](./superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md) | **短剧逐集剧本流水线规格（待评审）**——S3_k/S4_k 逐集 + C2 软检查点 + 冻结清单摘要 v2（A-3 修复）+ 叙事账本独立节点；含 §4 自审 12 项（S4 硬门时机错位、集数核验只比数量、批准事实读法脆弱、账本无写通道、skill 门禁锁死等，逐条带证据）、D1–D11 决策、2 张结构图、AC-1–AC-10 与 3 处待确认裁决 | 活资产 —— 实施依据（待确认后执行） |
| [`superpowers/plans/2027-01-01-per-episode-script-pipeline.md`](./superpowers/plans/2027-01-01-per-episode-script-pipeline.md) | **逐集剧本流水线实施计划**——M1 shared 纯函数与决策修订 → M2 冻结 v2 → M3 服务端逐集事实与完成闸 → M4 skill 0.7.0 与门禁同改 → M5 web 标签与合并部署（需授权）；每里程碑含变异自检与 AC 映射 | 活资产 —— 实施依据（待执行） |
| [`superpowers/specs/2027-01-01-per-episode-impact-rerun-design.md`](./superpowers/specs/2027-01-01-per-episode-impact-rerun-design.md) | **逐集粒度影响面与重跑规格（P2-a，已实现待合并授权）**——`chainImpact` 加 episode 作用域（无 episode 逐字段零回归）+ 集内 confirm `running+episode_rerun`（不标 stale、不放大整段）+ hold 防假完成（内容摘要未变 ⇒ noop）+ S5..S7 披露语义；D1–D8 决策、1 张结构图、AC-1–AC-9、§14 一处待确认裁决 | 活资产 —— 实施依据（已实现） |
| [`superpowers/plans/2027-01-01-per-episode-impact-rerun.md`](./superpowers/plans/2027-01-01-per-episode-impact-rerun.md) | **逐集影响面与重跑实施计划**——M1 shared episode 作用域 → M2 server 校验/preview/confirm/hold（含变异自检）→ M3 web 按集模式 → M4 文档门禁与 PR（合并部署需授权）；含 AC 映射表 | 活资产 —— 实施依据（M1–M3 已完成） |
| [`superpowers/specs/2027-01-01-p0-skill-references-design.md`](./superpowers/specs/2027-01-01-p0-skill-references-design.md) | **P0-skill 规格已实现**——`drama-script-writing` 重构为「协议 + references」（九文件，照抄 drama-character-turnaround 先例）+ 删付费卡点方法论（免费完播节奏替换）+ 写手协议逐集化 + QA 闸门挂五视角 rubric（只观测不硬拦）；D1–D6 决策、AC-1–6 | 活资产 —— 实施依据（已实现） |
| [`superpowers/plans/2027-01-01-p0-skill-references.md`](./superpowers/plans/2027-01-01-p0-skill-references.md) | **P0-skill 实施计划**——M1 SKILL.md 0.8.0 → M2 references 九文件 → M3 门禁同步（合并与 runtime 部署需授权） | 活资产 —— 实施依据（已完成） |
| [`superpowers/specs/2027-01-01-p2c-writer-subrun-continuity-design.md`](./superpowers/specs/2027-01-01-p2c-writer-subrun-continuity-design.md) | **写手隔离子 run 与连续性审校规格（P2-c，已裁决已实现）**——v2：spawn_subagent writer profile（干净空会话 + 写面白名单 + 独立三件套 10min/40/共槽），server 零新编排；上下文最小集 = 写作单内联（实施期第三次修正：C4 P2 干净子会话已存在，fork 裁剪无必要）；check_continuity 确定性只读工具（tier=read 共用）+ rubric LLM 只报；D2 单据透传 profile | 活资产 —— 实施依据 |
| [`superpowers/plans/2027-01-01-p2c-writer-subrun-continuity.md`](./superpowers/plans/2027-01-01-p2c-writer-subrun-continuity.md) | **P2-c 实施计划**——T1 shared 纯函数 → T2/T3 gate+session-manager profile 接线 → T4 spawn 参数 → T5 runtime 工具 → T6 server 端点 → T7 单据透传 → T8 skill 0.9.0+role card → T9 收口（合并部署需授权） | 活资产 —— 实施依据 |
| [`discussion/2027-01-01-p2c-spec-review-agent-engineering.md`](./discussion/2027-01-01-p2c-spec-review-agent-engineering.md) | **P2-c 规格对抗性评审**——上游 fork 原语/C4 二期预留/runSubagent 工具面定制点/行业对标四项取证；v1 D1（server 编排）推翻记录；「专家=角色+方法论+技能」落角点逐项审计 + role card 绑定层方案 | 过程资产 —— 评审记录（含自我否定留档） |
| [`superpowers/specs/2027-01-01-drama-role-card-registration-design.md`](./superpowers/specs/2027-01-01-drama-role-card-registration-design.md) | **Drama Role Card 同款登记规格（P2-c.1，v2 已裁决）**——审校/分镜师/配音导演三份 role card（六字段同款 role-card-writer，机器面锚点引用不抄录）+ 新 gate `verify-drama-role-cards`（存在性/锚点串/宿主引用/划界 + 变异自检，挂 CI）；裁决：gate 挂 CI、不登记 addNodesBatch 缺口（取证后无真实功能缺口）；1 张结构图、AC-1–6 | 活资产 —— 实施依据 |
| [`superpowers/plans/2027-01-01-drama-role-card-registration.md`](./superpowers/plans/2027-01-01-drama-role-card-registration.md) | **Role card 登记实施计划**——T1 gate TDD RED → T2 三卡 → T3 三宿主 SKILL.md（script-writing 0.10.0 审校复检协议 / storyboard 0.10.1 / audio 0.5.1）→ T4 挂载与版本钉同步 → T5 门禁全绿+变异实测+PR | 活资产 —— 实施依据（已实现） |
| [`superpowers/specs/2027-01-02-p2c2-storyboard-subrun-profile-design.md`](./superpowers/specs/2027-01-02-p2c2-storyboard-subrun-profile-design.md) | **P2-c.2 分镜师子 run = storyboard profile 规格（v1 已定稿）**——第三 profile（分镜面白名单 6 项含读模型选项）+ per-profile system prompt（同包修 writer 只读矛盾）+ 引用型分镜单（输入引用 / 契约内联；窄 v1 只承阶段三/四）；AC-1–7 含生产探针上线判据；1 张结构图 | 活资产 —— 实施依据 |
| [`superpowers/plans/2027-01-02-p2c2-storyboard-subrun-profile.md`](./superpowers/plans/2027-01-02-p2c2-storyboard-subrun-profile.md) | **P2-c.2 实施计划**——T1 gate（profile/白名单/预算/prompt SSOT）→ T2 session-manager 接线 → T3 spawn 枚举 → T4 server 落库白名单 → T5 skill 分镜单协议 0.12.0 + 两版本钉 → T6 门禁/类型全绿 → T7 PR（合并部署需授权） | 活资产 —— 实施依据（执行中） |

| [`superpowers/specs/2027-01-02-d2-media-params-and-incomplete-media-design.md`](./superpowers/specs/2027-01-02-d2-media-params-and-incomplete-media-design.md) | **媒体节点参数面与半成品恢复规格（缺陷2，E2E R4 实证）**——画幅参数透传（image_aspect/video_aspect，SUPPORTED_ASPECT_RATIOS 白名单 fail-closed，压过 prefs 默认）+ 半成品媒体节点标记（本轮 add_node + 零 node_status ⇒ incomplete 角标，复用既有通道零前端改动）；等价物检索表 + AC-1–8；1 图 | 活资产 —— 实施依据 |
| [`superpowers/plans/2027-01-02-d2-media-params-and-incomplete-media.md`](./superpowers/plans/2027-01-02-d2-media-params-and-incomplete-media.md) | **缺陷2 实施计划**——server service/DTO → runtime schema/透传 → incomplete 纯函数+接线 → 变异自检 → 门禁全绿 → PR（合并部署需授权，双链 deploy+runtime-deploy） | 活资产 —— 实施依据 |
| [`superpowers/specs/2027-01-02-d3-error-copy-convergence-design.md`](./superpowers/specs/2027-01-02-d3-error-copy-convergence-design.md) | **失败轮错误文案收敛规格（缺陷3，E2E R3 实证）**——展示层优先级 retry_hint > error_type 闭集映射 > 原文兜底；账本原文保真（审计无损）；「已超时」标签核实为 ask_user 门正确语义不动；AC-α–ζ | 活资产 —— 实施依据 |

| [`superpowers/specs/2027-01-01-p2b-storyboard-per-episode-design.md`](./superpowers/specs/2027-01-01-p2b-storyboard-per-episode-design.md) | **S5 分镜逐集化规格（P2-b，已实现）**——S5 集号锚点 = `data.storyboard.script.episode`（表单真源）优先 + 顶层 `episode`（agent 白名单通道 D8）；`CHAIN_PER_EPISODE_STAGES` 扩 S5 ⇒ `downstreamUnscopedStages` 收窄 `['S6','S7']`；级联行集 = 闭包 ∩ {done/holding}（P2-b 校正）；hold 全集口径（与 done hash 同源）；AC-1–5 + 变异自检 | 活资产 —— 实施依据（已实现） |
| [`superpowers/plans/2027-01-01-p2b-storyboard-per-episode.md`](./superpowers/plans/2027-01-01-p2b-storyboard-per-episode.md) | **S5 逐集化实施计划**——M1 shared 集号派生+闭包扩位 → M2 server assert/hold → M3 web 入口+skill 按集协议 → M4 门禁与 PR（合并部署需授权） | 活资产 —— 实施依据（M1–M3 已完成） |
| [`superpowers/specs/2027-01-01-p2d-v1-freeze-upgrade-design.md`](./superpowers/specs/2027-01-01-p2d-v1-freeze-upgrade-design.md) | **P2-d 规格（已裁决：方案 A）**——`lockedVersion=1` 存量（生产 v1×10）升级策略两案：A tick 核验时自愈升级 v2 清单摘要（已拍板）/ B v1 只读保持（未采纳）；含自洽性论证、等价物检索表、AC-1–5 | 活资产 —— 实施依据（方案 A 实现中） |
| [`superpowers/plans/2027-01-01-p2d-v1-freeze-upgrade.md`](./superpowers/plans/2027-01-01-p2d-v1-freeze-upgrade.md) | **P2-d 实施计划**——M1 升级写点+变异自检 → M2 生产只读统计对照 | 活资产 —— 实施依据（执行中） |

## 保留的目录

| 目录 | 内容 | 性质 |
|---|---|---|
| `agent/` | **agent 规范专题文件**（2026-10-04 从 `AGENTS.md` 拆出）—— `delivery.md` 交付流程 / `architecture.md` 架构与内核 / `docs.md` 文档管理 / `environment.md` 本机环境。主文件 `../AGENTS.md` 保留「任何上下文都要看得见」的 5 节并给出导航。<br>另有**工具框架结论资产**：`tool-framework-audit.md`（诊断）/ `tool-framework-roadmap.html`（路线，§3 主线 A/B/C）/ `tool-capability-catalog.md`（**能力目录** = 主线 A 落地：47 工具 × 点名资产 × 归属 × 触发话术，含可重跑的扫描命令） | 活资产 —— 章节名受上方「外部引用契约」约束 |
| `adr/` | **架构决策记录**（0001-0009 + 模板）—— 回答"为什么这么定"。Accepted 后不删不改，被取代标Superseded。说明见 `adr/README.md` |
| `workflow/` | Agent 工作流交换契约（`README.md` + `examples/*.json`） | **活跃资产** —— 外部 Agent（WorkBuddy / Codex 等）靠它生成可导入画布的 JSON。校验函数是 `@lnkpi/shared` 的 `validateWorkflow`，代码里由 `useWorkflowExchange.ts`、`compositionLint.ts` 等消费。**不要删。** |
| `superpowers/` | 历史 spec 与 plan（**份数以实测为准**：`ls docs/superpowers/{specs,plans}/*.md \| wc -l`） | **从 [`superpowers/INDEX.md`](./superpowers/INDEX.md) 进** —— 按主题 + 状态（🟢living / 🔒frozen / ⛔superseded）分组。⚠️ 索引是**生成产物**，⛔ **禁止手改** —— 新增文档后跑 `python3 scripts/docs/gen_index.py > scripts/docs/index_data.json && python3 scripts/docs/gen_index_md.py`（见下节） |
| `discussion/` | 讨论文档（第一资产） | 项目方向与决策来源 |
| `ops/` | 部署 runbook | 生产运维 |

## 已删除的目录（2026-10-03）

以下目录**无代码引用**，且内容为已完成的阶段性产物，故删除：

| 已删目录 | 删除原因 |
|---|---|
| ~~`adr/`~~ | ❗**已恢复**（2026-10-03 同日）。原3 份是 LangGraph 时代的 ADR，但**ADR 这个目录形态本身是对的** —— 补录了 8 份已上线决策的 ADR（0001-0008），见 `adr/README.md`。 |
| `mockups/` | 3 份 UX 线框稿，对应实现均已在代码里：<br>· `agent-progress-ux-system.html` → `apps/web/src/components/agent/turnStatusBar.ts`、`activityLine.ts`<br>· `agent-background-tasks-card.html` → `AgentTaskProgressCard.vue`<br>· `agent-queued-message-card.html` → `queueDelivery.ts` |
| `diagnostics/` | `2026-09-30-agent-architecture-diagnosis.html` —— 一次性架构诊断报告（对照 Codex / Claude Code / WorkBuddy），无后续演进价值。 |
| `archive/` | `2026-09-20-branch-cleanup.md` —— 2026-09-20 的一次性分支清理留痕（99 → 18 个分支）。**同类信息现由 `AGENTS.md` 的「分支纪律」与 `branch-first-dev-workflow` skill 承载**，留旧文档反而会让人以为还有第二套规则。 |

**删除前已核实**：这 4 个目录在 `apps/` `packages/` `services/` `charts/` `deploy/` 里的引用数均为 **0**。

## 内核能力清单（不在 docs/ 下）

`@earendil-works/pi-*-` 各子包的使用情况与理由记录在
**[`services/pi-runtime/DEPENDENCIES.md`](../services/pi-runtime/DEPENDENCIES.md)** ——
让"是否吃满内核能力"变成可核对的事实，而不是靠印象。依据见
[ADR-0009](./adr/0009-vendor-capability-first.md)。

## 断链现状与处置（2026-10-04 审计）

**机器校验**：`pnpm verify-links`（已接进 `ci.yml` 的 `Verify spec figures` step）。
只校验**活跃资产**的 markdown 相对链接 —— 断链会让 PR 直接红。

### 已修（4 条）

| 文件 | 原引用 | 修正为 |
|---|---|---|
| `discussion/2026-10-04-vendor-ext-review-registertool-pion.md` | `./0009-…md` `./0006-…md` `./0005-…md` | `../adr/…` |
| `../services/pi-runtime/DEPENDENCIES.md` | `./0009-…md` | `../../docs/adr/…` |

ADR 统一在 `docs/adr/`，但引用方分布在 `docs/discussion/` 与 `services/pi-runtime/`，
少了目录前缀就点不开。

### 已登记不改（21 条「路径引用」）

**按 ADR-0008「篡改历史记录比留死链更糟」，以下刻意保留，只登记。**

| 文件 | 条数 | 性质 |
|---|---|---|
| `discussion/2026-09-19-pi-lnk-migration-discussion.md` | 12 | 迁移期的目标文件（`packages/agent/src/*` 等），讨论纪要里的**当时计划** |
| `README.md`（本文件） | 4 | 下表登记的历史断链 |
| `discussion/2026-10-04-work-task-guidance.md` | 2 | 引用已删的 spec |
| `AGENTS.md` | 1 | `docs/extensions.md` 实际在 `vendor/` 下（裸文件名省略路径，上下文合法） |
| `ops/RUNBOOK-old-runtime-retirement.md` | 1 | 老 runtime 退役runbook，引用已删的 `deploy/AGENT_RUNTIME_PRODUCTION.md` |
| `../services/pi-runtime/DEPENDENCIES.md` | 1 | 同上，`docs/extensions.md` 在 vendor 下 |

**另有 5 条指向 `deploy-agent-runtime.yml`**（`adr/0001` + `ops/` 下 3 份 runbook/postmortem）：
该 workflow 随 LangGraph 链路删除而消失，是**历史事实**，不修。

### 审计范围与噪音控制

全仓 583 个 md，原始命中 **604 条** ⇒ 真断链 14 条。收敛靠四条排除规则：

| 排除项 | 条数 | 理由 |
|---|---|---|
| `vendor/` | ~500 | 第三方只读镜像，文档写的是他们自己的仓库结构。**禁止业务 patch**，改了无法与上游合并 |
| `docs/superpowers/` | ~260 | 历史 plan/spec 的「要创建 XXX 文件」是**当初的任务描述**，文件不在了正常 |
| 裸文件名引用 | 大量 | 如 `prompt-registry.loader.ts` 省略子目录，文件真实存在，上下文合法 |
| `.workbuddy/` `.superpowers/` | — | 私有记忆与临时产物，非仓库资产 |

⇒ 门禁实际只扫**活跃资产 md**（当前 76 个，**以 `pnpm verify-links` 的实测输出为准**）；噪音从 604 降到 21（这两个数是 2026-10-04 审计快照，非实时值）。

> **为什么人工审计不可持续**：这次手工扫 583 个 md **两次都超时**。
> 所以要做的是机器化门禁，而不是一次性大扫除。

## `superpowers/` 索引（2026-10-03 已补）

历史 spec 与 plan 的**正文未改动**，新增 [`superpowers/INDEX.md`](./superpowers/INDEX.md) 做导航：
按主题分组，每份标 living / frozen / superseded，判定规则写在索引文末。

- **份数不要写死在文档里**：specs 与 plans 的真实份数以
  `ls docs/superpowers/specs/*.md | wc -l` / `ls docs/superpowers/plans/*.md | wc -l` 实测为准。
  ⚠️ 本文与 INDEX 曾长期写着过时的硬编码份数（283 / 286）。**根因是索引被手改过** ——
  没有对应文件的手写内容会在下一次重跑生成脚本时被抹掉。**根治办法是不手改、走生成器**（见下）。
- 状态分布（living / frozen / superseded 分解）由生成器从 `scripts/docs/index_data.json` 读出，
  **不要手工维护**，也不要拿旧快照当判据。
- 判定优先读文档开头的 `状态：` 字段，其次按月份 + 主题推断。
- **判定错了的修法**：改文档开头的状态字段，然后**重跑生成脚本**，不要手改 INDEX。

### 重新生成索引（⛔ 不要手改 INDEX.md）

`INDEX.md` 是 `scripts/docs/` 下两个脚本的产物（`gen_index.py` 扫盘判定状态 →
`index_data.json` → `gen_index_md.py` 渲染 md）。**手改会让索引与数据源脱节**：其中没有对应文件的手写内容会在重跑时被静默抹掉，而文件仍在盘上的条目会被扫盘重新收回（只改归类与小节标题计数）。

实测状态（`c5f722b4` 重跑前）：`index_data.json` 的 `total` 停在 283，而 `INDEX.md` 有 290 条条目 —— 两个数来自不同的东西。差集实测：`index_data − INDEX = 0`、`INDEX − index_data = 7`，即那 7 条只存在于 `INDEX.md`、不在数据源里；其中 3 条落在「Agent 交互与可见性」小节，该小节标题写 27、实际 29。真正的缺口是 11 份（6 份 plan + 5 份 spec）—— `ls` 实测 301 份 vs `INDEX.md` 290 条。注意 `302 − 283 = 19` 里的 302 是 `c5f722b4` 重跑后的份数、283 是重跑前的陈旧 `total`，两者不同作用域，不能当作缺口。这 7 个文件在盘上都存在，所以按上面两条命令完整重跑时它们会被扫盘重新收回，变的是主题归类与小节标题计数；只有单跑 `gen_index_md.py`（配陈旧 `index_data.json`）才会把它们抹掉。真正会被重跑抹掉的是没有对应文件的手写内容。

```bash
python3 scripts/docs/gen_index.py > scripts/docs/index_data.json   # 重新判定
python3 scripts/docs/gen_index_md.py                               # 重新生成 INDEX.md
```

⚠️ 脚本自身按 `__file__` 回溯定位仓库根；但 `>` 重定向是**相对路径**，仍须从**仓库根**跑。

**怎么读重跑后的 diff**（`gen_index_md.py` 按份数 `-len(...)` 排序主题分组）：

主题分组是**按份数排序**的，所以某主题份数一变，**整个小节连同其下整块条目会移位**，
diff 因此可能很大而**实际一份文档都没丢** —— 实测给 `other` 主题加 1 份文档：
其中 18 行文档条目出现在 `-` 侧，但它们**全部**同时出现在 `+` 侧（移位）。

✅ **唯一判据：有没有「净丢失」**。跑这一条即可（基线用改动前的 `INDEX.md`；
下面直接取 `HEAD` 版，已有改动未提交时换成改前副本）：

```bash
diff <(git show HEAD:docs/superpowers/INDEX.md) docs/superpowers/INDEX.md \
  | grep -oE '^[<>] - `docs/superpowers/[^`]+' | sort -u > /tmp/idx-changed.txt
comm -23 <(grep '^<' /tmp/idx-changed.txt | grep -oE 'docs/superpowers/[^`]+') \
         <(grep '^>' /tmp/idx-changed.txt | grep -oE 'docs/superpowers/[^`]+')
```

输出为空 ⇒ 没有文档丢失（重排属正常）。输出非空 ⇒ 那几份文档真的不在索引里了，查文件是否被删。
（只抓 `- \`docs/superpowers/…\`` 这样的条目行；散文里提到路径的行不参与判定。）

⛔ **不要因为「看到几十行 `-`」就去手改 INDEX.md 找补** —— 那是分组重排，不是漂移。
要补条目，改/加文档后**重跑生成器**即可。

> 决策依据见 [ADR-0008](./adr/0008-docs-index-over-doc-edits.md)——
> 为什么不批量改正文（文件量级 diff 失控），以及为什么不用"按月份删/归档"（丢决策追溯价值）。
