# 实施计划：pi-runtime OOM resume 修复（2026-11-29）

对应规格：`docs/superpowers/specs/2026-11-29-runtime-oom-resume-design.md`

## 分支与环境

- worktree：`.worktrees/runtime-oom-resume-guard`，分支 `fix/runtime-oom-resume-guard`，基线 `origin/master f21c5a3c`。
- 依赖：借主仓 node_modules（按 branch-first-dev-workflow 的软链方案；跨包 `@lnkpi/*` 必须指向本 worktree）。

## 阶段 1：止血（可独立成 PR）

- [ ] 1.1 TDD：`services/pi-runtime/src/session-resume.test.ts` 加「transcript 超阈值 → 抛 SessionTooLargeError 且 repo.open 未被调用」红测。
- [ ] 1.2 `session-manager.ts:1355-1363 openExisting`：resume 前 `stat(newest.path)`，超 `maxResumeBytes`（默认 32MB，env `PI_RUNTIME_MAX_RESUME_BYTES`）抛错；同时 `ensureLoaded` 的磁盘分支同样受守卫（避免 probe 绕过）。
- [ ] 1.3 `app.ts` catch 映射 `SessionTooLargeError` → 413 + `{error:"session_too_large", ...}`；补 metrics 计数。
- [ ] 1.4 `charts/pi-lnk-runtime/values.yaml` 加 `NODE_OPTIONS=--max-old-space-size=1024`（明确标注为最后防线）。
- [ ] 1.5 跑 `services/pi-runtime` 全量测试 + 类型检查；确认 1.1 从红转绿。
- [ ] 1.6 commit + 开 PR；CI 全绿后单独合并部署，先在验证环境用超阈值会话确认 413 而非 OOM。

## 阶段 2：治本——host 侧 JSONL preflight 压缩（本刀核心，零改 vendor）

> 纪律：vendor 只读（AGENTS.md / VENDORED.md / ADR-0001），禁止改 `storage.ts`。全部适配在 host 侧 `services/pi-runtime`。

- [ ] 2.1 TDD：`services/pi-runtime/src/session-resume-preflight.test.ts` 加 fixture 测试：构造「已终态大 preparation set + 对应 delete」与「未终态大 preparation set」两种事务，断言前者被删减、后者原样保留、体积下降、语义等价。
- [ ] 2.2 新建 `services/pi-runtime/src/session-resume-preflight.ts`：流式（`createReadStream`+`readline`）扫描 transcript，只解析每行的 `seq/namespace/key/op` 轻量元信息；收集 preparation 的 set/delete key 对；仅对**有对应 delete 的 set 行**生成删减副本；未终态行原样保留。
- [ ] 2.3 `session-manager.ts:1355-1363 openExisting`：调 `repo.open` 前先跑 preflight，用精简副本打开；原文件只读、先备份。
- [ ] 2.4 `ensureLoaded`（`:1193-1215`）磁盘分支同样走 preflight，避免 probe 绕过。
- [ ] 2.5 跑 runtime 全量 `node --test` + 项目侧 conformance + typecheck，确认语义零回归。
- [ ] 2.6 变异自检：回退 preflight 后大 fixture 测试变红。
- [ ] 2.7 commit + PR，CI 全绿后合并。

## 阶段 3：journal 有界化

- [ ] 3.1 TDD：`events-journal.test.ts` 加「超过 N 条只保留最近 N 条」测试。
- [ ] 3.2 `events-journal.ts:156-172 readJournal` 改流式 + 有界保留；`rebuildReplayFromJournal` 的 `slice(-BUFFER_LIMIT)` 前置到读取阶段。
- [ ] 3.3 测试 + 类型检查 + commit。

## 阶段 4：终态帧补齐（前端不再转圈）

- [ ] 4.1 TDD：`follow-up-tail.main.test.ts` 加 `turn_interrupted` 终态断言；`agent.service.turn-interrupted.test.ts` 加 bus 补投断言。
- [ ] 4.2 `session-event-bus.service.ts` 加 `turn_interrupted` 通道（emit/subscribe）。
- [ ] 4.3 `agent.service.ts:3671-3693`（prompt 失败）与 `:4156`（interrupted）经 gate 补投。
- [ ] 4.4 `agent.service.ts:1534-1567` 订阅 push；`:1693-1702 PROBE_TERMINAL_TYPES` 补类型。
- [ ] 4.5 `follow-up-tail.ts:196-198 isTurnTerminal` 补 `turn_interrupted`。
- [ ] 4.6 回归：`AgentSideRail.observerRefusalExempt.test.ts`、`agent.turn-ack-bridge.test.ts`、`session-event-bus.turn-ack.test.ts` 全绿。
- [ ] 4.7 commit + PR。

## 阶段 5：生产部署与复测（需用户单独授权）

- [ ] 5.1 合并上述 PR（squash）→ master CI 全绿。
- [ ] 5.2 runtime-deploy.yml 手工 helm 部署（**不是** deploy.yml；pi-runtime 独立 K3s）。
- [ ] 5.3 产物断言：容器内 dist 含流式 replay 与体积守卫；healthz sessions≥0。
- [ ] 5.4 真实复测：目标会话重试 → 413 或成功 resume 且不 OOM；Pod restarts 不增长；发新消息 → 有终态帧、前端占位消失。
- [ ] 5.5 存量 345MB 会话：按用户拍板决定是否执行归档脚本（本计划不自动执行）。

## 验收判据（ALL_PASS 才可宣告完成）

1. 目标会话重试不再触发 OOM，Pod restarts 稳定。
2. 超阈值会话返回明确 413 + error code，不是 500/超时/崩溃。
3. 项目侧 conformance 全绿，preflight 删减副本的 replay 与原文件语义等价（未终态 preparation 保留、已终态的删减不影响最终 state）。
4. 异常路径前端能收到终态，「正在准备…」会消失。
5. 全量 vitest + 类型检查 + 变异自检通过。
6. 生产复测取证落盘（generation/session 记录 + 日志 + Pod 状态）。

## 明确不在本计划内

- JSONL→SQLite 迁移、durable preparation 契约改造、自动删除生产数据、BYOK 身份校验改动。
