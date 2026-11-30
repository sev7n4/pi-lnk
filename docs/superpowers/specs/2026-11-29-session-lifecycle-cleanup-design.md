# 会话生命周期清理（删除级联 + 归档脚本 + journal 有界化）设计规格

> 日期：2026-11-29 ｜ 分支：`fix/session-lifecycle-cleanup` ｜ 前刀：runtime OOM resume 守卫（PR #1032，已合并 fa6ef716）
> 状态：已立项，范围内 ①②③ 本刀实施；④ 出独立调研文档；⑤ 明确暂缓。

## 0. 第一原则声明（吃满上游、不重复造轮子）

本刀**全部三项均为接线/补缺口，零新建引擎**。等价物检索结论表：

| # | 方向 | 检索结论（grep + 反向对照取证） | 处置 |
|---|---|---|---|
| ① | 删除级联 | 等价物已存在三件套：`PiRuntimeClient.deleteSession`（`pi-runtime.client.ts:628`，204/404 容忍，已带无 body 不带 content-type 的生产修复）；pi-runtime `DELETE /sessions/:id` → `SessionManager.remove` → `destroy()` 已 `rm -rf` 磁盘目录（`session-manager.ts:2036`）；Prisma `AgentThread.onDelete: Cascade` 可作 threadKey 清单来源（`schema.prisma:397-400`）。**缺口仅为未接线**：`sessions.service.remove/removeMany` 从不调用 `pi.deleteSession`（grep 全仓仅 client 自测引用）；且 runtime `remove()` 先查 `sessions.has(key)`，内存 miss（重启/TTL 驱逐后）返回 404，磁盘残留删不掉 | 接线 + runtime 一处回落补丁 |
| ② | 归档脚本 | 等价物 = 前刀 `preflightCompactTranscript`（零改 vendor 的流式 JSONL 瞬态清理，生产实测 360MB→171MB）。不新建压缩逻辑 | 复用 + 薄 ops 入口 |
| ③ | journal 有界化 | 读侧等价物已有：`rebuildReplayFromJournal` 的 `slice(-BUFFER_LIMIT)`（`session-manager.ts:1349`）证明「journal 只需尾部 500 条即可重建」。**写侧完全无界**：`events-journal.ts` append-only，无 cap 无轮转；生产 events.jsonl 6.6MB 属温和，但 `tool_execution_update` 大 payload 下无上界 | 写侧补 cap + flush 点轮转 |

④ durable preparation 契约：vendor `values.ts:171` 将 preparation 设计为 **durable**（崩溃恢复契约），巨行是契约自身产物；上游 v0.99.2 是 harness 末代（v1.0.0 起删 harness 改推 pi-durable），**0.99.x 线不存在可 upmerge 的修复**——调研结论见同日 `2026-11-29-durable-preparation-upstream-research.md`。本刀不动 vendor。
⑤ JSONL→SQLite：vendor `storage.ts openV4` 整文件读入属上游设计，宿主侧已被 preflight + `PI_RUNTIME_MAX_RESUME_BYTES` 守卫兜住；换轨 pi-durable 时随时代退役。**明确暂缓**。

## 1. ① 删除级联

### 1.1 现状与危害

用户在 UI 删除画布会话 ⇒ `sessions.service.remove/removeMany` 只删 Prisma（`Session` 行，`AgentThread` 级联删）⇒ pi-runtime 磁盘上 `<dataRoot>/<toSessionKey(threadKey)>/`（transcript + events.jsonl + 子会话目录）**永久残留**。生产已实证 360MB 单会话残留。且 runtime 重启后内存 miss，`DELETE` 返回 404，残留无法通过 API 清理。

### 1.2 方案

**Server 侧（接线）**：新增 `sessions/pi-runtime-session-purge.service.ts`：

- 直接构造 `PiRuntimeClient`（`{ baseUrl: process.env.PI_RUNTIME_URL }`，client 本就无 token——pi-runtime Fastify 内网无鉴权，同 `agent.service.getPiRuntimeUrl` 同源同语义）。
- 放在 SessionsModule 内（AgentModule imports SessionsModule，反向注入会成环；独立小 provider 零模块改动）。
- API：`async purgeCanvasSession(sessionId: string): Promise<void>`
  - threadKey 清单 = `prisma.agentThread.findMany({ where: { sessionId }, select: { id } })` + `sessionId` 本身（fallback 键：无 thread 行的老会话）。
  - 逐个 `client.deleteSession(threadKey)`（fail-soft：单键失败 warn 继续，不阻断删除主流程——磁盘残留劣于删除失败）。
  - piUrl 缺失 / runtime 不可达：整体跳过并 warn（不抛错）。
- `sessions.service.remove(id, userId)`：Prisma 删**前**取 threadKey 清单（删后就查不到了），Prisma 删成功后 fire purge（await，但内部全 fail-soft）。`removeMany` 同构。

**Runtime 侧（disk-only 回落）**：`SessionManager.remove()`：

```ts
async remove(threadKey: string): Promise<boolean> {
  const key = toSessionKey(threadKey);
  if (this.sessions.has(key)) { await this.destroy(key); return true; }
  // 内存 miss（重启/TTL 驱逐）回落：磁盘目录存在则删（2026-11-29 删除级联）
  const dir = join(this.config.dataRoot, key);
  if (existsSync(dir)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    return true;
  }
  return false;
}
```

安全性：键经 `toSessionKey` 确定性推导（无遍历、无通配），端点在 service-token 网络边界内；不存在误删他人目录的路径。

### 1.3 测试

- server：mock PiRuntimeClient（注入 fetchImpl）+ mock prisma：断言 remove 调用 `DELETE /sessions/<每个 threadId>` 与 `DELETE /sessions/<sessionId>`；单键 500 不阻断 Prisma 删除；piUrl 未配置时零请求。
- runtime：`remove()` 对「仅在磁盘的会话」返回 true 且目录消失；两连删第二次 false；内存会话路径行为不变。

## 2. ③ journal 有界化 / 轮转

### 2.1 设计

- `EventJournal.open(dir, opts?: { maxBytes?: number })`：open 时 `statSync` 记 `initialBytes`；类内累计 `bytesWritten`。
- 每次 `flush()` 落盘后：`total = initialBytes + bytesWritten`，`total > maxBytes` ⇒ **轮转**：
  1. `end()` 当前流；
  2. 读文件尾部（保留最近 `keepBytes = maxBytes / 2`，从行边界起）；
  3. 写 `events.jsonl.tmp` → `rename` 原子替换；
  4. 重开 append 流，`initialBytes = tailBytes`，`bytesWritten = 0`。
- seq 连续性：`recoverNextSeq` 取 max(seq)+1，尾部保留即保持游标连续；读侧 `rebuildReplayFromJournal` 本就只取最后 500 条，头部截断零影响。
- 配置：`runtime-config.ts` 新增 `journalMaxBytes?: number`，env `PI_RUNTIME_JOURNAL_MAX_BYTES`，默认 `64MB`；`0` = 关闭轮转（逃生门）。session-manager `EventJournal.open(cwd)` 调用点透传。
- 轮转期间的并发安全：append 仅入内存 pending，唯一写点在 flush；轮转在 flush 内同步完成后重开流，不丢 pending（轮转前先写入本轮 pending，尾部读取天然包含）。

### 2.2 测试

- 超限触发轮转：小 maxBytes 下 append 足量记录 → flush → 文件 ≤ maxBytes + 单条余量；`recoverNextSeq` 仍取到全局最大 seq。
- `0` 关闭轮转：超限文件原样增长。
- 轮转后继续 append 正常、close 幂等。
- 变异自检：去掉轮转调用 ⇒ 目标测试红。

## 3. ② 存量巨会话归档脚本

- 位置：`services/pi-runtime/src/scripts/archive-large-sessions.ts`（随 tsc 进 `dist/scripts/`，`kubectl exec node dist/scripts/archive-large-sessions.js` 执行）。
- 行为：
  - 扫描 `--root`（默认 `<dataRoot>`）下一级会话目录内的 `*.jsonl`（跳过 `.bak`/`.preflight`/`events.jsonl`），> `--min-bytes`（默认 50MB）列为候选；
  - 默认 **dry-run**：只打印清单（路径/大小）；`--apply` 才执行 `preflightCompactTranscript(path)`，并把产生的 `.bak` 移入 `<root>/archive/<sessionKey>/`（带时间戳文件名）；
  - 结尾输出 JSON 汇总（candidates / compacted / savedBytes / errors）。
- 只读 meta.json 提供身份参考信息，不做任何删除原始 transcript 之外的动作；`.bak` 保留在归档目录 = 可恢复。

## 4. 交付边界

- 不改 vendor；不改既有 API 形态；`removeMany` 语义不变（返回 deleted 计数）。
- 部署面：runtime 改动进镜像（remove 回落 + journal 轮转 + 归档脚本）；server 改动随 deploy.yml 自动部署；无新 env 强依赖（`PI_RUNTIME_JOURNAL_MAX_BYTES` 有默认值）。
