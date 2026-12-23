# L1 行为回归按需门禁设计（D3② 纠偏落地）

> 日期：2026-12-23 ｜ 性质：规格（评审稿） ｜ 基线：`origin/master` `92fb918da`  
> 上游依据：`docs/discussion/2026-12-23-agent-architecture-evolution-review.md` §1.3 / §2 D3 / §3 步 2  
> 运行手册：`docs/EVAL_HARNESS_RUNBOOK.md`；CLI 契约：`services/pi-runtime/src/eval/cli.ts`

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的结构图一律以 Mermaid 内嵌，随文 diff、随文演进。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | L0 与 L1 两层门禁的落点与依赖 | §3.1 | 判定「哪些判据进 PR CI、哪些按需触发」，避免造空转闸门 |
| 图 2 | 内嵌 Mermaid | L1 退出码 0/1/2 的分流决策树 | §3.3 | 验收判据的行为基准：区分行为退化与环境退化 |

## 1. 事实纠偏与产品决策

### 1.1 报告 §1.3 的一处失实

审视报告写「39 条 golden case 从不进 CI」，并据此把 D3② 表述为「eval 进 CI」。回代码核实后，该表述只说对了后半层：

- `ci.yml` `build` job 的 `pnpm test` = `pnpm -r --if-present test`；`pnpm-workspace.yaml` 含 `services/*`，`@pi-lnk/pi-runtime` 的 `test` 脚本为 `node --import tsx --test "src/**/*.test.ts"`。
- 本地实测该命令 **2377 tests / 330 suites / 0 fail**，覆盖 `golden-cases.test.ts`（L0 契约层，「零 token，PR 必跑」）、`registry.parity.test.ts`（J1–J4 prompt 单一真相）、`driver.test.ts` / `runner.test.ts` / `provision.test.ts` / `transcript.test.ts`。
- `GOLDEN_CASES` = `golden-cases.ts` 12 + `canvas-decomposition-cases.ts` 14 + `canvas-multiturn-cases.ts` 13 = 39 条，其**契约定义与判据函数**已在 CI 硬卡；从未进 CI 的是 **L1 真实模型行为跑批**。

⇒ 报告 §1.3 / §3 步 2 需同步纠偏；D3①（prompt 单一真相）与 D3③（chars 硬断言，已被更强的逐字符相等 J2 覆盖）已由 PR #1143 闭环。

### 1.2 为什么不能把 L1 塞进 `ci.yml`

| 依赖 | 证据 | 普通 PR CI 现状 |
|---|---|---|
| 部署形态 pi-runtime | `eval/driver.ts:4-9`：被测对象是 Fastify + SSE + `/sessions` 幂等 upsert 的部署形态 | 无服务，仅构建源码 |
| `/readyz` 预检 | `eval/cli.ts:58-71`：不可达直接 `process.exit(2)` | 必然退出 2 |
| Nest 画布 + 真实 userId + 节点规模预检 | `eval/runner.ts:491-540`、`driver.ts:269-334`：缺 `nest` 直接抛；2 节点画布 1/3、63 节点 3/3 | 无内网 Nest、无真实 userId |
| 真实模型 / BYOK | `byok.ts:29-49`、`eval/.env.example`：无 key 回落 AGNES（免费额度 429 噪声） | 无密钥；塞生产密钥踩安全红线 |
| 时长与费用 | `DEFAULT_CASE_TIMEOUT_MS = 300_000`，39 条串行 + 5s 间隔 | 每 PR 数十分钟 + 真扣费 |

⇒ 硬塞进 `ci.yml` 只会稳定 `exit 2`（不卡闸）= **永不投票的假绿闸门**；配密钥则把每个 PR 变成不可控的模型费用。**本规格明确否决该形态。**

### 1.3 为什么 D4③（子会话归属幂等）暂不立项

等价物检索发现两条既有设施：`apps/server/src/agent/subagent-task.service.ts:107` 的 `requestId = subagent:${callId}`（Nest 观测投影唯一键）与 `services/pi-runtime/src/gate/subtask-ledger.ts` 的 `subtasks.jsonl`（pi-runtime 侧 append-only 账本，注释明写「pod 重启后 replay 只取证，不做续跑」）。二者都不阻止 `runSubagent` 新建子会话，但回推触发路径：

上游 `harness/execution/tools.ts:126-160` 对同一 `toolCall.id` 无重试机制；pod 崩溃时父子 run 一起蒸发，用户重发产生的是**新 toolCallId、新调研任务**，并不存在可复用的已完成报告。⇒ 报告 §1.4「崩溃后重跑会重复创建子会话并重复付费」在当前形态下**缺少可证伪的真实触发路径**。按「不为吃满上游去吃没有产品载体的能力」纪律，暂不增加归属索引，避免造死代码 + 噪音源。

### 1.4 产品决策

**先立按需地基，不建空转闸门**：把 L1 做成 `workflow_dispatch` 独立流水线 + 离线行为判据，改提示词/工具/规则时可手动跑基线对账；退出码严格按 `cli.ts` 语义分流（1 卡闸 / 2 环境告警）。不挂 `schedule`、不进 PR CI、不自动烧钱。L0 契约层继续在 PR CI 硬卡，覆盖「评测集自身与 prompt 单一真相」。

## 2. 第一原则：等价物检索（吃满上游、不重复造轮子）

| # | 候选能力 | 检索结论 | 本单处置 |
|---|---|---|---|
| 1 | `services/pi-runtime/src/eval/cli.ts` 退出码语义 | 已完备设计（0/1/2 与 `--strict`/`--json`），编排层缺失 | **接线优先**：直接复用，不重写 runner |
| 2 | `docs/EVAL_HARNESS_RUNBOOK.md` §3.4 传包入 pod 流程 | 已验证的 CJS 编译 + `COPYFILE_DISABLE=1 tar` + `kubectl exec -i` 方案 | 直接迁移进流水线，不新造部署通道 |
| 3 | `.github/workflows/observability-watchdog.yml` | 已有「SSH 进 CVM 跑断言 + Step Summary」范式 | 复用 SSH 配置与 summary 模式，独立 workflow（巡检语义不同，不寄生） |
| 4 | `scripts/verify-deploy-rollback.sh` | 已有「offline stubs 验失败路径」门禁范式 | 同族新增 `scripts/verify-eval-regression-gate.sh`，接入 `ci.yml` `deploy-guard` |
| 5 | `services/pi-runtime/src/gate/subtask-ledger.ts` / `apps/server/src/agent/subagent-task.service.ts` | 归属/幂等等价物，但触发路径不成立（§1.3） | 本单不动，留证伪结论 |

## 3. 架构与流程

### 3.1 门禁分层

L0 在 PR 内每次硬卡、零 token；L1 由人工在改提示词/工具时按需触发，跑在部署形态运行时上，两者职责不交叉，落点见 图 1。

```mermaid
flowchart TD
  A["PR 改动"] --> B["ci.yml · pnpm test"]
  B --> C["L0 契约层：2377 tests<br/>golden-cases.test.ts + registry.parity.test.ts"]
  C -->|红| D["PR 卡闸"]
  C -->|绿| E["可合并"]
  F["人工 dispatch eval-regression.yml"] --> G["编译 eval CJS + 传包入 pod"]
  G --> H["L1 · 39 条真实 case 跑批"]
  H --> I["deploy/eval-regression.sh 分流"]
  I --> J["退出码 1 ⇒ 行为退化卡闸"]
  I --> K["退出码 2 ⇒ 环境告警不卡闸"]
```

**图 1 · 说明**：L0 契约层继续在 PR CI 内硬卡，L1 行为回归由人工按需触发并按退出码分流；两者共同构成可观测但零空转的两层闸门。

### 3.2 流水线契约

- 触发：`workflow_dispatch`（无 `push`、无 `schedule`）。输入：`only`（可选 case id 列表）、`timeout`（默认 300000）、`interval`（默认 5000）；**不提供绕过卡闸的开关**，`--strict` 由分流脚本固定注入。
- 编译：编译逻辑下沉到 `deploy/compile-eval-bundle.sh`（离线判据 S7 守卫），在 runner 上把 `src/eval/*.ts`（**排除 `*.test.ts`**）与生产 `prompt-registry.{loader,fallback}.ts` 编成 **ESM** + 包内 `package.json {"type":"module"}`，附 `prompt-registry/MANIFEST.yaml`、`rules/*.md` 与两份部署脚本，打 `eval.tgz`（`COPYFILE_DISABLE=1 tar --no-xattrs`）。
  ⚠️ **runbook §3.4 的 `--module commonjs` 已失效**：PR #1143 引入 `import.meta.url` 后，CJS 编译报 TS1343；改 ESM。
  ⚠️ **CI-only 编译坑（2026-12-23 首次真实 dispatch 实证）**：直接给 `tsc` 传文件列表会脱离 tsconfig，CI runner 仓库根无 `@types/node` ⇒ 报 TS2307/TS2580/TS2503（本地因历史安装恰好有而假绿）；且裸 `src/eval/*.ts` 会把 `*.test.ts` 编进 bundle。修法 = 显式 `--types node --typeRoots services/pi-runtime/node_modules/@types` + 逐个排除 `*.test.ts`，由 S7 离线桩验。
  ⚠️ **bundle 脚本目录契约**：两份部署脚本必须落在 `$BUNDLE/deploy/`（与 workflow 的 `$RUN_DIR/deploy/eval-run-in-pod.sh` 及该脚本内的 `bash deploy/eval-regression.sh` 对齐）；拷到 bundle 根会导致 pod 内 `cannot open ...: No such file`（exit 2）。S7b 钉死两文件路径。
  ⚠️ **pod CLI 路径契约**：eval 编译产物在 `$BUNDLE/eval/cli.js`（`--rootDir services/pi-runtime/src`），`eval-run-in-pod.sh` 必须显式 `EVAL_CLI_JS="$RUN_DIR/eval/cli.js"`；`eval-regression.sh` 对 CLI 缺失前置守卫并按环境退化告警（exit 0 + `::warning::`），防止 node `MODULE_NOT_FOUND` 的 exit 1 误判为行为退化卡闸。S8 钉死。
  ⚠️ **BYOK 全路径透传**：`runner.ts` 的单轮与 C-1b 多轮 `runStepsAttempt` 两条 `runEvalCase` 调用都必须透传 `llmOverride`；漏传多轮会让 q3 系列回落 AGNES 429（2026-12-23 首次全量基线 8 条 error 实证）。S10 钉死。
  ⚠️ **ESM 相对 import 扩展名**：生产 `prompt-registry.loader.ts` 的 `./prompt-registry.fallback` 在 tsx 直跑源码与 CJS 构建下都能解析，但编成 ESM bundle 后 Node 严格解析报 `ERR_MODULE_NOT_FOUND` ⇒ 必须写 `./prompt-registry.fallback.js`（TS `moduleResolution: node` 下 CJS 仍能映射到 `.ts`，已验证 `tsc --noEmit` 通过）；S9 钉死，且 `registry.ts` 吞错行为使此类故障表现为「找不到 loader」的假绿（exit 2 → warning → 流水线 success，0 条 case 执行）。
- 传包：复用 `observability-watchdog.yml` 的 SSH 配置，经 `kubectl exec -i` 送入 pi-runtime pod 的 `/tmp/evalrun-${GITHUB_RUN_ID}`；结束后清理临时目录与 SSH key。
- 凭据：`EVAL_BYOK_*` 与 `PI_EVAL_USER_ID` 仅由 GitHub secret 注入进程环境，不写进 tar、不写进脚本文件、不回显。缺失时 `cli.ts` 自然走 AGNES 或退出 2，由分流逻辑告警。

### 3.3 退出码分流

分流逻辑唯一实现落在 `deploy/eval-regression.sh`，使离线可桩验；workflow 只负责调用它并发布 Step Summary。决策树见 图 2，S1–S3 的离线判据即逐条对应三条出边。

```mermaid
flowchart TD
  A["执行 cli.js --strict --json"] --> B{"退出码"}
  B -->|0| C["全过 ⇒ PASS，写 summary"]
  B -->|1| D["行为退化 ⇒ ::error:: 且 exit 1"]
  B -->|2| E["环境退化 ⇒ ::warning:: 且 exit 0"]
  D --> F["需人工判定是否改 prompt/工具"]
  E --> G["先修凭据/上游，不要改提示词"]
```

**图 2 · 说明**：退出码 1 与 2 必须分流，把「上游 503 / 限流 / 凭据缺失」与「模型行为退化」分离，避免把环境问题误读为提示词回归。

## 4. 判据与变异自检

### 4.1 离线行为判据（进 `ci.yml` `deploy-guard`）

`scripts/verify-eval-regression-gate.sh` 用桩替代 `node`，对 `deploy/eval-regression.sh` 与 workflow 的 summary 生成片段执行完整场景矩阵（不是文本匹配）；S12 落在 `eval/runner.test.ts` 的纯函数单测（随 `pnpm test` 进 CI）：

| 场景 | 桩 `cli.js` 退出码 | 断言 |
|---|---|---|
| S1 全过 | 0 | 脚本 exit 0，summary 含 PASS，无 error/warning 标记 |
| S2 行为退化 | 1 | 脚本 exit 1，含 `::error::`，不产生 `::warning::` |
| S3 环境退化 | 2 | 脚本 exit 0，含 `::warning::`，不产生 `::error::` |
| S4 透传参数 | 任意 | 桩收到 `--strict`、`--json`、以及 `only`/`timeout`/`interval` |
| S5 凭据不落盘 | 0 | 传入的 `EVAL_BYOK_API_KEY` 不出现在 tar/日志/脚本产物中 |
| S6 流水线静态面 | — | `eval-regression.yml` 无 `schedule` / `push` 触发，调用 `eval-regression.sh`，且 AGENTS.md 已声明 |
| S7 编译 bundle 契约 | 桩 `tsc` | 两次编译均带 `--types node` 与 `--typeRoots`，无 `*.test.ts` 入参；bundle 含 ESM `package.json`、MANIFEST、规则与 `deploy/` 下两份脚本；workflow 调下沉脚本 |
| S8 pod 内路径链 | 桩 CLI | `EVAL_CLI_JS` 指向 `$RUN_DIR/eval/cli.js`（对齐 `--rootDir`）；CLI 缺失按环境退化告警、不误判行为退化 |
| S9 ESM import 扩展名 | — | 生产 loader 全部相对 import 带 `.js`，保证 ESM bundle 在 Node 下可解析 |
| S10 BYOK 全路径透传 | — | `runner.ts` 单轮与多轮两处 `runEvalCase` 均透传 `llmOverride` |
| S11 Step Summary 真判定 | — | 抽取 workflow 的 summary 生成片段真跑 PASS / DEGRADED 两种输入：必须显示 `L1_EVAL_VERDICT` 真值，禁止用 `${{ job.status }}` 冒充结果（exit 2 时 `success` ≠ 行为通过） |
| S12 JSON 报告与退出码同源 | — | `runner.test.ts` 真跑 `formatJsonReport`：全 error + 静态段正常时，顶层 `degraded=true` 且只有一个 `"degraded"` 键，静态段降级另记 `staticPromptDegraded` |

### 4.2 变异自检（每条已验必红）

1. 把 S3 的 `exit 2` 分支改为 `exit 1` ⇒ S3 转红；
2. 去掉 `--strict` ⇒ S4 转红；
3. 把 `::warning::` 误写成 `::error::` ⇒ S3 转红；
4. 删 `--types node --typeRoots` ⇒ S7a 转红；
5. 放开 `*.test.ts` 编入 bundle ⇒ S7a 转红；
6. workflow 回退裸 `tsc` ⇒ S7b 转红；
7. bundle 脚本拷到根目录而非 `deploy/` ⇒ S7b 转红；
8. pod `EVAL_CLI_JS` 指错路径 ⇒ S8a 转红；
9. 删 missing-cli 守卫 ⇒ S8b 转红；
10. loader 相对 import 去掉 `.js` ⇒ S9 转红；
11. 删多轮 `runStepsAttempt` 的 BYOK 透传 ⇒ S10 转红；
12. Step Summary 把分流真判定改回 `结果：${{ job.status }}` ⇒ S11a 转红；
13. `formatJsonReport` 把 `staticPromptDegraded` 改回同名 `degraded` ⇒ S12 转红（2026-12-23 生产复测实测缺陷：JSON.stringify 重复键保留后者，报告写 false 而退出码是 2）。

### 4.3 静态门禁

`pnpm verify-spec-figures`（R1–R8）、`pnpm verify-claims`（workflow 名与 AGENTS.md 一致）、`pnpm verify-links`、`pnpm prompt:lint` 全绿。

## 5. 风险与边界

**首次全量基线（2026-12-23，run `51312478325`，修复分支 `1c761bd2c` 之前）**：39 条 = 16 pass / 10 fail / 9 error / 4 skipped（需用户确认动作），`degraded:false`，`registryHash:1952c909d1a4`，`chars:2772`，静态段与生产同源；9 条 error 中 8 条为 AGNES 429（多轮路径 BYOK 漏传，已由 S10 修复）、1 条为 clean-canvas 预检上界冲突；真实行为 fail 10 条作为后续 D1 规则改写的对照基线（注意：该基线含 AGNES 429 噪声，修复 BYOK 后须重跑确认纯 BYOK 基线）。

- **覆盖盲区**：L1 静态段同源但未覆盖 Nest 动态段（见 `eval/registry.ts` 文件头与 runbook §7.1）；报告必须显式声明，不得拿 L1 跑通论证动态段无问题。
- **凭据红线**：BYOK key 只走 GitHub secret → 进程环境；脚本日志打印退出码与 case 摘要，不打印 env 全文。
- **费用可控**：无定时、无 PR 触发；仅人工 dispatch 时调用真实模型。
- **不自动部署**：本单只改 `.github/workflows/`、`deploy/`、`scripts/`、`AGENTS.md` 与文档，均不在 `deploy.yml` / `runtime-deploy.yml` 的生效路径内，零生产行为变更。

## 6. 验收锚与后续顺序

1. 离线判据 S1–S10 全绿 + 11 条变异自检必红；`verify-claims` / `verify-spec-figures` / `verify-links` 全绿。
2. 报告 §1.3 / §3 步 2 纠偏落档，消除「eval 不在 CI」的过时陈述。
3. 地基立住后，再按报告 §3 顺序评估 D2（变更预览与执行对账）与 D1 Step2/Step3（规则改写与常驻收缩）；后者改动提示词语义，须以 L1 基线对账为前提。
