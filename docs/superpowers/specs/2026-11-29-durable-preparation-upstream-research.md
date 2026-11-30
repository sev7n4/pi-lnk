# 上游调研：durable preparation 契约与巨行问题（④，只调研不动代码）

> 日期：2026-11-29 ｜ 结论级别：**暂缓换轨等待 + 宿主侧已兜底**，无近期动作项。

## 1. 契约事实（vendor v0.99.2 取证）

- `vendor/.../harness/session/values.ts:171`：`operationPreparation = value<DurableStructuralPreparation>("pi.op.preparation", "${operationId}:${taskId}")` —— 命名即契约：preparation 是 **durable** 的崩溃恢复值集，随每次 set/delete 全量落 JSONL 行。
- 巨行机制：compaction/subagent 等长操作的 preparation value 携带全量待恢复载荷（pending assistant frames / tool outputs），单行可达 31MB（生产 transcript 实测）；append-only 意味着「set→delete」两行都留在文件里。
- 存储层 `storage.ts openV4`：整文件读入 + 逐行 `JSON.parse`，resume 时堆峰值 ≈ 2× 文件体积。

## 2. 上游可修复性判定

| 通道 | 判定 | 依据 |
|---|---|---|
| 上游 0.99.x 线 upmerge | **不可行** | `VENDORED.md`：v0.99.2 是 harness 存续的**最后一个版本**，v1.0.0 起上游整体移除 harness 改推 Experimental `pi-durable`；0.99.x 不再有修复发布 |
| pnpm patch 通道 | **不建议** | 既有 `patches/@earendil-works__pi-agent-core@0.99.2.patch` 仅恢复字段/机制（升级裁决定例：能力恢复，非行为改造）。给 preparation 写入加 size cap / lazy payload 属**行为改造**，会改变崩溃恢复语义，且需重放维护，风险大于收益 |
| 换轨 pi-durable（v1.x） | **正解但独立专包** | pi-durable 是上游对 durable 值集的重新设计；换轨已在升级审计中立项为独立专包（v1.x 换轨时两枚 patch 一并退役） |

## 3. 宿主侧已兜底清单（本刀前状态）

1. `session-resume-preflight.ts`（PR #1032）：resume 前流式清理已终态瞬态巨行，360MB→171MB 实测。
2. `PI_RUNTIME_MAX_RESUME_BYTES`（默认 180MB）：preflight 后仍超限 ⇒ 413 fail-closed，绝不喂整文件给 `repo.open`。
3. `NODE_OPTIONS=--max-old-space-size=1024`：堆上限最后防线。
4. journal 写侧有界化（本刀 ③）：events.jsonl 封顶。

**剩余裸露面**：运行中会话的 transcript 写放大仍在（360MB 级磁盘占用），由 ② 归档脚本提供运维清理手段；写侧契约级根治只能等 pi-durable 换轨。

## 4. 行动项

- 无近期代码动作。换轨专包启动时，把「preparation 载荷外置/有界」列入换轨验收判据。
- 观察哨：若生产再现「单个 transcript > 1GB」或 preflight 后仍超 180MB 的会话，重开本议题（可能需要 host 侧在**写入路径**做 preparation 载荷拦截，届时再评估 patch 通道风险收益）。
