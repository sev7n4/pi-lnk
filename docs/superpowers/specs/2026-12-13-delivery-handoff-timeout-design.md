# G-3 交回件超时兜底设计规格

状态：已实施（2026-12-13）
关联缺口单：`docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` §12.3.4 **G-3**
拍板：2026-12-13 用户选定「**24h 后停止空扫、修复项卡片保留可点**」

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | Mermaid flowchart | 交回态的三条出路与「停扫」的落点 |

## 1. 目标

`awaiting_user`（交回待用户）事务被驱动**永久**登记进活跃集合 ⇒ 每 5 秒一次无谓 tick（每次 = 一次画布读取 + 守卫判定 + 无效准备）⇒ **纯空转**。

本单让**超时交回件停止这项空转**，同时保证：

- ⭐ 用户的修复项卡片**仍显示、仍可点**（不撤销交回件、不改事务状态）；
- ⭐ 用户点选后**立即**恢复推进（**零「点了没反应」窗口**）。

## 2. 范围（含明确不做）

### 2.1 本单做

1. **计时起点落库**：`DeliveryExecution.handoffAt`（进入交回态的时刻；交回时写、重新武装时清）。
2. **超时判定下沉 shared**：`handoffElapsedMs` / `isHandoffExpired` / `DEFAULT_HANDOFF_TIMEOUT_MS`（24h）。
3. **驱动层停扫**：`DeliveryRunnerDriver.tickOnce` 在调用 `runner.tick` **之前**判定超时 ⇒ 跳过本轮；**绝不 `unregister`**。
4. **阈值可配置**：`DELIVERY_HANDOFF_TIMEOUT_MS`（非正数 ⇒ 回落 24h 默认）。

### 2.2 本单不做（明确排除）

- ❌ **不撤销交回件、不改事务状态、不新增终态**（「到期转终态」是另一条拍板路线，本单未选）。
- ❌ **不把超时事务摘出活跃集合**（见 §5 的关键论证）。
- ❌ **不改前端**：卡片读画布 SSOT 的 `handoff` 字段 ⇒ 超时不影响其渲染 ⇒ **前端零改动**。
- ❌ **不新增任何付费动作**。

## 3. 与既有规格的关系

- **不改** A2 的三重上界、A2-3 的白名单与重新武装语义（`rearmDeliveryExecution` 仅**追加**清除 `handoffAt`）。
- **不改** `isActiveDeliveryExecution`（`awaiting_user` **仍**属活跃集合 ⇒ AC-C18「交回后不脱管」不破）。
- 母规格 §12.3.4 的 G-3 行在实施后改写为「已闭环」。

## 4. 事实链（回代码核实）

| 事实 | 位置 |
|---|---|
| `awaiting_user` 属活跃集合 | `packages/shared/src/deliveryRepair.ts` `isActiveDeliveryExecution` |
| 驱动按 `isActiveDeliveryExecution` 登记 | `delivery-runner.driver.ts` `isActiveExecution` |
| tick 循环每 5 秒遍历活跃集合并调 `runner.tick` | `delivery-runner.driver.ts` `tickOnce`（`DEFAULT_TICK_INTERVAL_MS = 5_000`） |
| `awaiting_user` 下 `runner.tick` 必然 noop（`state !== 'running'` 短路） | `delivery-runner.service.ts` `decideRunnerStep` |
| 恢复扫描周期 = 12 tick = **60 秒** | `RECOVER_EVERY_TICKS = 12` |
| ⛔ 若超时即摘出集合 ⇒ 用户点选后需等 60s 才被重新纳入 | 上两行合成 |

## 5. 修法（见 图 1）

```mermaid
flowchart TD
    A["活跃集合里的交回事务"] --> B{"已等待 ≥ 24h？"}
    B -->|"否"| C["正常 tick（零回归）"]
    B -->|"是"| D["⛔ 跳过本轮 tick"]
    D --> E["⭐ **不 unregister**<br/>仍留在活跃集合"]
    E --> F["卡片仍显示、仍可点<br/>（读画布 SSOT 的 handoff）"]
    F --> G["用户点选 ⇒ rearm ⇒ state=running"]
    G --> H["下一 tick（≤5s）即被推进<br/>⭐ 零「点了没反应」窗口"]
```

**图 1 · 这张图说明了「为什么『停扫』不能等于『摘出集合』」**：超时只需要停止**无谓的扫描**（每 5 秒一次的空转），而不需要放弃**事务的受管辖状态**——后者会让用户点选后要等 60 秒的恢复扫描才能被重新纳入，正是 A2-3 明令禁止的「点了没反应」。

**⭐ 为什么「超时」只停扫、不摘集合**：

| 方案 | 用户点选后 | 评价 |
|---|---|---|
| **停扫 + 留集合**（本单） | 下个 tick（≤5s）推进 | ✅ 零延迟 |
| 停扫 + 摘集合 | 等 `recover()` 周期（**60s**）才重新纳入 | ⛔ 直接踩中 A2-3 红线「**点了没反应**」 |
| 到期转终态 | 点不了 | ⛔ 交回件白费（用户未选就作废） |

## 6. 判据

| 编号 | 判据 | 落在哪 |
|---|---|---|
| AC-C19-a | 非 `awaiting_user` 态 ⇒ 无计时、不超时 | `packages/shared/src/deliveryHandoffTimeout.test.ts` |
| AC-C19-b | `awaiting_user` ⇒ 等待时长 = now − 交回时刻；**到点才**超时 | 同上 |
| AC-C19-c | 计时起点用 `handoffAt`（**不是** `updatedAt`：后者被任意写入推后 ⇒ 口径漂移） | 同上 |
| AC-C19-d | 存量事务（无 `handoffAt`）⇒ 回落 `updatedAt`，不误判为「刚交回」 | 同上 |
| AC-C19-e | 阈值非法（非正数/NaN）⇒ 回落 24h 默认（禁「配 0 = 永不超时」的隐式语义） | 同上 |
| AC-C19-f | 非法时间戳 ⇒ **不**超时（fail-open 于「停止扫描」⇒ 禁误杀正常事务） | 同上 |
| AC-C19-g | 交回时写 `handoffAt`；重新武装时清除（与交回件同生命周期） | 同上 |
| AC-C20 | 交回已超时 ⇒ 驱动**不**调用 `runner.tick` | `apps/server/src/agent/delivery-runner.handoff-timeout.test.ts` |
| AC-C21 | 交回未超时 ⇒ 照常 tick（零回归） | 同上 |
| AC-C22 | ⭐ 超时事务**仍在活跃集合**（零延迟保证） | 同上 |
| AC-C23 | 阈值可配置且非法值回落默认 | 同上 |
| AC-C24 | `running` / `needs_repair` **绝不被**超时判定误伤 | 同上 |
| AC-C25 | 超时后用户点选（事务回 `running`）⇒ **立即**恢复推进 | 同上 |

**⚠️ 判据纪律**：
- AC-C19-c 与 AC-C19-f 是**双向**判据（一个防「起点取错导致永不超时」，一个防「取错导致误杀」）——只写正向会假绿。
- AC-C22 **不能**与 AC-C20 互替：留集合 ≠ 停扫描 ⇒ 两条都要。
- AC-C25 是**端到端保证**（超时→点选→推进），防止只测到前半段。

### 6.1 ⚠️ 既有判据的同步修订（AC-D8）

`apps/server/src/agent/delivery-runner.driver.test.ts` 的 **AC-D8「交回态事务被登记进活跃集合（用户选完有人推进）」**在实施后首跑红。

**根因（非回归）**：该用例的夹具把交回事务的 `updatedAt` 固定为 `2026-01-01`（距实施日 **11 个月**）⇒ 在 G-3 的新语义下**必然**被判定为「交回已超时」⇒ 驱动停扫 ⇒ `ticks` 断言落空。

**处置（同步修订判据，不放宽强度）**：
- 夹具改为「**刚交回**」（`updatedAt = now`）⇒ AC-D8 测的仍是它声称的场景：**未超时的交回事务**被登记进活跃集合 **且** 会被 tick；
- 它的核心断言 `activeEntries()` 含该事务**原样保留、未放宽**（这正是「用户选完有人推进」的保证本体）；
- 「**超时**交回事务 ⇒ 停扫但**留集合**」由新增的 `delivery-runner.handoff-timeout.test.ts`（AC-C20 / AC-C22 / AC-C25）覆盖。

> ⛔ **不是**「实现改坏了判据」：AC-D8 的夹具必须落在它声称的场景上；把「11 个月前交回」当「交回态事务」的样本，本身就是夹具错位。**判据与实现不一致 ⇒ 假绿** ⇒ 改判据必须同步改测试（本条即同步修订记录）。

## 7. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/deliveryExecution.ts` | `DeliveryExecution.handoffAt?: string`（进入交回态的时刻） |
| `packages/shared/src/deliveryRepair.ts` | `DEFAULT_HANDOFF_TIMEOUT_MS` / `handoffElapsedMs` / `isHandoffExpired`；`handoffDeliveryExecution` 写 `handoffAt`；`rearmDeliveryExecution` 清 `handoffAt` |
| `apps/server/src/agent/delivery-runner.driver.ts` | tick 循环：一次查询取 `{userId, canvasData}` ⇒ 超时判定 ⇒ 跳过本轮（**不 unregister**）；新增 `handoffTimeoutMs` getter（读 `DELIVERY_HANDOFF_TIMEOUT_MS`） |
| `packages/shared/src/deliveryHandoffTimeout.test.ts` | **新增**：AC-C19-a~g |
| `apps/server/src/agent/delivery-runner.handoff-timeout.test.ts` | **新增**：AC-C20~25 |

## 8. 验证

- shared 全量：**87 文件 / 1067 测试全绿**（基线 86/1060 + 新增 1 文件 7 测试）。
- server：新增判据 6/6 全绿；全量回归见 PR。
- **变异自检**：见 §9。

## 9. 变异自检（判据必须咬得住）

| 变异 | 期望变红 |
|---|---|
| driver 去掉超时判定（恒调 tick） | AC-C20 红 |
| driver 超时后 `unregister`（摘出集合） | AC-C22 红 |
| 计时起点改用 `updatedAt` | AC-C19-c 红 |
| `handoffDeliveryExecution` 不写 `handoffAt` | AC-C19-c 红 + AC-C19-g 红 |
| `rearmDeliveryExecution` 不清 `handoffAt` | AC-C19-g 红 |

## 10. 部署影响

改 `packages/shared/**` + `apps/server/**` ⇒ 命中 `deploy.yml` paths ⇒ 触发冷构建（20–25min，吃 2–3GB）。
⛔ 生产未设 `DELIVERY_HANDOFF_TIMEOUT_MS` ⇒ 取代码默认 24h（`DEFAULT_HANDOFF_TIMEOUT_MS`）。

## 11. 配图规范自检

- 图号连续：图 1；图注说明「这张图说明了什么」；正文 §5 引用图 1；§0 索引登记。
- 校验：`pnpm verify-spec-figures`。
