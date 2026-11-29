# pi-runtime OOM 崩溃根因与修复规格（2026-11-29）

## 0. 一句话结论

用户重试发消息 → API `POST /sessions` → pi-runtime 磁盘 resume → **上游 `JsonlStorage.openV4` 把 345MB 的会话 transcript 整文件读进 V8 堆** → `JsonParser::ParseJson` 处堆耗尽 → Pod OOM（exitCode 139）→ 前端因 ack 化链路缺错误/终态帧永远停在「正在准备…」。

**不是堆参数太小，不是 BYOK 身份，不是压缩没触发**——恰恰相反：压缩在跑，且它把整段待摘要历史写成单个 31MB JSON 事务，是 transcript 膨胀到 345MB 的主要制造者。

## 1. 生产取证证据链（全部只读核实）

| # | 事实 | 证据 |
|---|---|---|
| 1 | Pod OOM 崩溃 3 次，最近一次 09:44:59Z | `kubectl get pod` restarts=3, lastExit=139, lastFinish=09:44:59Z |
| 2 | 崩溃栈在 `JsonParser::ParseJson`，约 766MB | `--previous` 日志 `FATAL ERROR: Reached heap limit ... JavaScript heap out of memory` |
| 3 | 崩溃前 4 秒（09:44:55Z）API 发出 `POST /sessions`，随后 4xx `events` 轮询 | previous logs `req-4y POST /sessions` → `req-4z/50/51 GET events` → FATAL |
| 4 | 目标会话磁盘目录 **351MB**，其中 transcript JSONL **345MB** | `du -ah /data/sessions/cmx05m9d2...-a3b344ae` |
| 5 | transcript 47259 行，**单行最大 31,548,055 字符**（另 20.6MB / 18.8MB） | `awk` 流式统计（无全量载入） |
| 6 | 巨行内容 = `pi.op.preparation` 的 compaction preparation，含 `messagesToSummarize` 全量历史 | `sed -n '32741p' \| cut -c1-300` |
| 7 | 生产**已设**压缩（COMPACTION_CONTEXT_WINDOW=128000, ENABLED=true, TARGET_RATIO=0.7, KEEP_RECENT_TOKENS=20000） | 容器内 `env \| grep COMPACT` |
| 8 | 不止一个会话大：前 4 个会话 359M/351M/256M/203M | `du -sh /data/sessions/* \| sort -rh` |
| 9 | `meta.json.provider = byok-ea8288a2e48b`——但 **platform 渠道同形**，不是身份错配 | `session-manager.ts:812-813` 注释明示 |
| 10 | 每次重试都复现：09:38:31Z 与 09:44:59Z 两次崩溃前都是 `POST /sessions` | API 日志 `background drain failed ... fetch failed` 与 runtime 崩溃同秒 |

## 2. 根因分层（不是单点）

```
L0 触发：POST /sessions resume
   └─ session-manager.ts:1355-1363 openExisting → repo.open
      └─ [上游] jsonl/storage.ts:85-114 openV4
         ├─ readTextFile 整文件 345MB → 一个 string
         ├─ splitCompleteLines → 47259 行 string[]
         ├─ 逐行 JSON.parse（31MB 单行 → 大对象）
         └─ replayCommitted → InMemoryStorageState 全量驻留
         ⇒ 峰值 ≈ 345MB×2~3 ⇒ V8 堆 766MB 上限 ⇒ FATAL OOM

L1 数据成因：transcript 为何 345MB
   └─ [上游] compaction.ts prepareCompaction 返回 messagesToSummarize（全量历史）
      └─ runtime/drive/checkpoint.ts:139-145 写 setValue(pi.op.preparation, preparation)
         ⇒ 每个 compaction 把一个 18~31MB 的历史快照作为 append-only 事务写入
         ⇒ terminal.ts:50-59 虽删除该 value，但 JSONL 是 append-only，删除也是一行
         ⇒ 文件只增不减，越压缩越大（压缩在制造 OOM 弹药）

L2 放大成因：
   ├─ events-journal.ts:156-172 readJournal 全量 parse 成数组再 slice(500)
   ├─ Journal 无轮转/无体积上限（6.6MB，次因）
   └─ TTL 30min 只回收内存句柄、磁盘全留 ⇒ 每次重启必然 resume 整份

L3 恢复成因（前端卡死）：
   ├─ client.prompt 的 fetch failed 只记日志，不 yield error（agent.service.ts:3671-3693）
   ├─ pi-runtime 崩溃无 agent_end ⇒ 无 done；promptAccepted=false ⇒ 无 turn_ack
   ├─ turn_interrupted 被 ack 模式 drain 丢弃（1430-1443），前端也不认它是终态
   └─ isTurnTerminal 只认 4 种（follow-up-tail.ts:196-198）⇒ streaming 永远 true ⇒ 「正在准备…」
```

## 3. 第一原则：等价物检索结论表（吃满上游、不重复造轮子）

| 需求 | 上游/项目既有等价物 | 结论 | 落点 |
|---|---|---|---|
| 流式读 JSONL 事务 | `vendor/.../jsonl/fork.ts:55-69 readJsonlForkTransactions`（逐行 parse 不攒数组）是现成**形态模板**；但 `openV4` 无公开流式入口、`replayCommitted` 私有，host 侧无法直接调用——且 vendor 只读禁止改 | **不改 vendor**；在 host 侧用 Node `createReadStream`+`readline` 复用「逐行流式」形态做 preflight | `session-manager.ts openExisting` 前置 preflight |
| 文件行读取器 | `harness/types.ts:252-264 TextLineReader`（上游内部，host 拿不到实例）；Node 原生 `readline/createReadStream` | host 侧用 Node 原生流式，不照搬上游私有接口 | 同上 |
| SQLite session backend（替代整文件） | `session-backends/sqlite-node`：`SqliteStorage` 走 SQL 单行查询，无整文件 parse | **不用于本次热修**：无 JSONL→SQLite 迁移器、存量 345MB、Node≥22.19 门槛，属中期迁移 | 记录在路线图，非本刀 |
| 体积守卫 | `session-retention.ts:40-103 collectSessionDirs/directoryBytes`（已有 stat）；`repo.ts:230-241` 已拿到 fileInfo.size 但丢弃 | **接线复用**，不改统计逻辑 | `session-manager.ts:1355-1363` resume 前 stat |
| 错误码 413/422 映射 | `app.ts:199-204` 现有 catch（409/503） | **扩展既有 catch** | `app.ts` 加一个分支 |
| 终态帧补齐 | `bridgeSettledToBus`（agent.service.ts:989-1000, 1424-1426）已是 drain 补桥总开关；`turn_interrupted` 类型已在 `packages/agent/src/types.ts:45-122`；`TurnEndKind` 已含 `interrupted`（turn-end.ts:31-77） | **复用既有通道与类型**，只扩 bus 订阅/前端判定 | 见方案 C |
| 堆参数 | `Dockerfile:27` / `deployment.yaml:29-33` 当前无 NODE_OPTIONS | 仅作最后防线，**不当修复** | chart values 加 env |

判「不新建」的取证：全仓 `grep` 无现成的「resume 体积守卫」与「跨进程 session lock」，本次也不造——单副本部署（`replicas=1`）下不需要。

## 4. 方案（三层，止血与治本分离）

### A. 止血（分钟级，可先独立发）

1. **resume 体积守卫**：在 `session-manager.ts:1355-1363 openExisting` 里，`repo.open` 前对 `newest.path` 做 `stat`，超过可配置阈值（默认 **32MB**，覆盖绝大多数正常会话）时抛 `SessionTooLargeError`，**不读文件、不 parse**。
2. **API 明确返回**：`app.ts` catch 里把 `SessionTooLargeError` 映射为 `413` + 结构化错误码 `session_too_large`，并在消息里给出可执行指引（"会话历史过大，请用新会话或联系管理员归档"）。
3. **NODE_OPTIONS 兜底**：chart values 加 `NODE_OPTIONS=--max-old-space-size=1024`（容器 limit 1536Mi，留 ~500Mi 给非堆/缓冲）。明确：这是防整机崩溃的最后防线，**不是修复**。
4. **存量病灶会话处置**：对已 345MB 的那批会话，不自动删数据；提供运维归档脚本（把超长 JSONL 的已终态 preparation 行压缩/另存），由用户拍板后执行。

验收：超过阈值的会话 `POST /sessions` 返回 413 而非 OOM；runtime 不再重启；正常会话无回归。

### B. 治本（架构级，本刀核心）

> ⚠️ **纪律纠正（2026-11-29 二次复审）**：初稿写的是「改 vendor `storage.ts openV4`」，**违反 `AGENTS.md` 与 `vendor/earendil-works/pi/VENDORED.md` 的硬纪律**——vendor 是只读镜像，禁止业务 patch，适配必须上推 L2/L3（ADR-0001）。故方案改为 host 侧实现，零改 vendor。

1. **host 侧 JSONL preflight 压缩（本刀核心，零改 vendor）**：在 `session-manager.ts:1355-1363 openExisting` 调 `repo.open` 前，增加一个流式预检：
   - 用 `createReadStream` + `readline` 逐行扫描目标 transcript（**不整文件读入、不大对象驻留**），只解析每行的 lightweight 元信息（`seq` / `namespace` / `key` / `op`），不 parse `value` 里的历史内容。
   - 收集 `pi.op.preparation` 的 set/delete key 对（生产实测 set 20 / delete 17）。对**已有对应 delete 的 17 个 set 行**（即已终态、状态上等价于已删除、parse 它们纯属浪费堆），在临时副本中把该行的 `value` 替换成 `{"kind":"tombstone"}` 或整行删除——**语义等价**，因为上游回放 `terminal.ts:50-59` 本来就会 delete 该 value，最终 state 不变。
   - **3 个未终态的 preparation 行原样保留**（权威状态，跳过会破坏崩溃恢复）。
   - 用精简副本（预计从 345MB 降到几 MB）调 `repo.open`；原文件只读不改、先备份。
   - 关键约束：只做「set 行有对应 delete」这一**可证明无状态影响**的删减；其他巨行一律保留，若仍超阈值则由守卫 fail-fast。零造字段、零改持久格式。
2. **journal 有界化**：`events-journal.ts:156-172 readJournal` 改为边读边仅保留最近 N 条（复用现有 `BUFFER_LIMIT=500`），取消全量数组驻留；给 `events.jsonl` 加体积轮转阈值。
3. **健康检查前置**：`ensureLoaded`（`session-manager.ts:1193-1215`）的磁盘分支同样走 preflight，避免 probe 订阅绕过守卫触发 OOM。
4. **压缩写盘瘦身（中期项，只出规格不实施）**：把 `pi.op.preparation` 的 `messagesToSummarize` 从"全量历史数组"改为"entry-id 列表 + 回放按 id 重建"。改动面涉及上游 `structural.ts:110-123/645/932` 与项目侧图片标注 hook（`:1610`）——这属于 vendor 上游特性请求，按纪律走 upmerge 通道或 L2 适配，不在本刀。

### C. 前端不再无限转圈（独立缺陷，同刀修）

把「异常路径无终态帧」补齐，复用已有类型与总线：
1. `session-event-bus.service.ts` 加 `turn_interrupted` 通道（复用 `packages/agent/src/types.ts` 已有类型，不新增事件名）。
2. `agent.service.ts:4156` 在产生 `turn_interrupted` 时经 `bridgeSettledToBus` gate 补投到 bus；`client.prompt` 非 409 失败（`:3671-3693`）也发一条 `turn_interrupted(error)` 终态。
3. `agent.service.ts:1534-1567` 订阅该通道并 push 到 `runEventStream`。
4. `follow-up-tail.ts:196-198 isTurnTerminal` 增加 `turn_interrupted`；`agent.service.ts:1693-1702 PROBE_TERMINAL_TYPES` 同步。
5. 前端 `isPreparingPlaceholder` 收到终态后 streaming 翻 false，占位自然消失。

## 5. 测试与验收

- **新增单测**：`session-resume-preflight.test.ts`（构造含「已终态大 preparation set + 对应 delete」「未终态大 preparation set」两种事务的 fixture：preflight 后前者被删减、后者原样保留；体积显著下降；`repo.open` 收到精简副本）、`session-resume.test.ts`（超阈值 → SessionTooLargeError，不调 repo.open）、`app.test.ts`（413 + error code）、`follow-up-tail.main.test.ts`（turn_interrupted 终态）、`agent.service.turn-interrupted.test.ts`。
- **回归**：项目 `jsonl-session-repo.conformance.test.ts`、runtime 全量 `node --test`、server vitest 全量、`vue-tsc -b`。
- **变异自检**：回退 preflight 后大 fixture 测试必须变红。
- **生产复测**：同一会话重试 `POST /sessions` → 不再 OOM；若仍超阈值则返回 413 而非崩溃；发一条新消息 → runtime 不重启、前端在异常时能收到终态。

## 6. 不做的事（明确边界）

- 不改 BYOK 身份校验（已核实 platform 同形，非根因）。
- 不把 `--max-old-space-size` 当修复。
- 不在本刀做 JSONL→SQLite 迁移（无迁移器、需双写灰度）。
- 不改 durable preparation 的持久化契约（破坏崩溃恢复语义，需单独评审）。
- 不自动删除生产 345MB 会话数据。

## 7. 风险与回滚

- 改 vendored 上游：只动 `storage.ts openV4` 一处，保留原 `openV4` 为 `openV4Legacy` 以便一键回滚；上游 conformance 套件全绿为准入。
- chart 改动走 `runtime-deploy.yml`（手工 helm，不是 deploy.yml）。
- 任何一步失败：回滚 commit + helm rollback 到 `pi-runtime:4856da44`。

## 8. 实施回填（2026-11-29）

- **实测校准**：生产 345MB transcript 中，瞬态 value-set（prep/pending）195+61MB，删除 615 行后降到 **163MB**；容器内实测整文件 parse 该副本峰值 **344MB / 2.9s**（安全）⇒ 阈值定 180MB（188743680 字节），让该会话能真正 resume 而非 413。
- **零改 vendor**：preflight 在 host 侧 `services/pi-runtime/src/session-resume-preflight.ts` 实现，流式两趟（收集可删 set seq → 生成精简副本），原文件备份 `.bak` 可回滚。可删判据 = ①有对应 delete（终态抵消）②同 key 被后续 set 覆盖（回放覆盖）。未终态最后一次 set 必留。
- **终态帧**：复用 `turn_not_submitted` 通道 + 新增 `reason='prompt_failed'`（bus/server/web 三处类型同步），prompt fetch failed 时 emit + yield，前端 `isTurnTerminal` 已认该类型 ⇒ streaming 收口，不再无限「正在准备…」；专属文案「消息未能送达 / 服务暂时不可用」。
- **测试**：runtime resume/preflight 28/28、runtime 关键批次 85/85、web SideRail 14/14、server turn-ack-bridge 8/8；变异自检（禁用 preflight）目标测试准确变红；typecheck runtime 全过。
- **未实施**：durable preparation 契约改造（中期，需 vendor upmerge）、JSONL→SQLite、UI 删会话级联清理 runtime 磁盘（独立架构债）、存量 345MB 文件的运维归档（需单独授权）。
