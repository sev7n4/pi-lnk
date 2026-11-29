# 实施计划：late-notify store-and-forward（L1+L2+L3）

> spec: [`2026-11-29-late-notify-store-forward-design.md`](../specs/2026-11-29-late-notify-store-forward-design.md)

## 改动面（3 源文件 + 2 测试 + 1 文档，零 migration）

| 文件 | 改动 |
|---|---|
| `apps/server/src/agent/pi-runtime/late-generation-notify.ts` | `isBriefPendingOutcome` / `LATE_NOTIFY_MAX_ATTEMPTS=6` / `buildNotifyPayload`（scan 与 L1 共用）/ scan 失败计数封顶落 `undeliverable:session-gone` / 注释纠偏（404≠delivered:false）/ `notifyPendingForSession`（L1 deferred push） |
| `apps/server/src/agent/agent.service.ts` | turn 主块 `client.prompt` 接受后 fire-and-forget 补投（`piLateNotifyEnabled` 把门；onBeforeNotify/onDelivered 接 `armOutOfTurnProjection`/`projectOutOfTurnRuns`，与 reaper 钩子同源） |
| `services/pi-runtime/src/app.ts` | notify-generation handler 404 前 `ensureLoaded`（platform 离线会话可救活；BYOK 预检必 false 仍 404，由 L1 补投） |

L2（reaper push 现状保留）零改动——与 L1 共用 `agentTurnNotified` 去重键。

## 步骤与验收

1. ✅ 纯模块改造 + 单测（pending 矩阵 / 封顶 / 投递链同形 / 抛错不落 marker）
2. ✅ turn 主块挂钩（tsc 门禁 + 既有 agent.service.pi-runtime 92 用例回归）
3. ✅ pi-runtime ensureLoaded + 端到端用例（TTL 逐出→重载→200；伪 id→404 零副作用）
4. ✅ 变异自检 3/3 RED（删 pending 判定 → 2 红；删封顶 → 1 红；删 ensureLoaded → 1 红）
5. ⬜ CI 绿 → 合并；pi-runtime 侧需手工 `Runtime Deploy`（与 Nest 两侧顺序无耦合：ensureLoaded 向后兼容）
6. ⬜ 生产复测：BYOK 会话离线 → 终态落库（push 404 封顶）→ 用户下一轮发言 → 简报在本轮后出现

## 已知取舍

- 多 pending 记录逐条 followUp（N 条 = N 个排队简报轮）；批量端点列 follow-up。
- 并发 turn 极小概率双简报（claim 竞态 < 1s）；出现再收敛（claim 标记）。
- 回看窗默认 24h（env `LATE_NOTIFY_INJECT_MAX_AGE_HOURS`）。
