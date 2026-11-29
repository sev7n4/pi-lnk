# 实施计划：会话生命周期清理（①删除级联 ②归档脚本 ③journal 有界化）

> 规格：`docs/superpowers/specs/2026-11-29-session-lifecycle-cleanup-design.md`
> 分支：`fix/session-lifecycle-cleanup`（worktree `.worktrees/session-lifecycle-cleanup`）

## 阶段 1：① 删除级联（TDD）

1. runtime：`session-manager.ts` `remove()` 增加 disk-only 回落（先写失败测试：磁盘会话 DELETE 返回 204 且目录消失；内存路径回归）。
2. server：新增 `apps/server/src/sessions/pi-runtime-session-purge.service.ts` + `sessions.module.ts` 登记；`sessions.service.ts` `remove/removeMany` 接线（删前取 threadKey 清单，删后 fire purge）。
3. server 测试：mock fetch 断言 DELETE 调用集与 fail-soft。

## 阶段 2：③ journal 有界化（TDD）

1. `runtime-config.ts`：`journalMaxBytes?: number` + env 解析（默认 64MB，0=关闭）。
2. `events-journal.ts`：`open(dir, { maxBytes })` + flush 点轮转（tail 保留 maxBytes/2，tmp+rename 原子）。
3. `session-manager.ts:1470` 调用点透传 config。
4. 测试：轮转触发/上限守住/seq 连续/关闭开关/变异自检。

## 阶段 3：② 归档脚本

`src/scripts/archive-large-sessions.ts`：dry-run 默认、`--apply` 走 preflight、`.bak` 移归档目录、JSON 汇总。手工冒烟：本地造 70KB 大行 fixture 跑通。

## 阶段 4：④ 上游调研文档

`docs/superpowers/specs/2026-11-29-durable-preparation-upstream-research.md`（不动代码）。

## 阶段 5：全量验证 + PR

- runtime 全量（node --test / vitest 按既有纪律）、server 相关批次、web 不动不跑全量但过 vue-tsc。
- `tsc --noEmit` server + runtime。
- `gh api` 推 PR（先 `gh api` compare 检查 master 前进，必要时 patch 方式合入新 master），跟进 CI 全绿。
- 合并/部署/生产复测：**单独授权**。

## 验收判据

1. UI 删会话 ⇒ runtime 磁盘目录消失（重启窗同样成立）。
2. journal 文件永不超过 cap（默认 64MB）且 resume 游标连续。
3. 归档脚本 dry-run 零副作用；apply 后 transcript 变小、原始完整备份在 archive 目录。
