# 429 配额墙分层治理（L2 配额语义 / L3 软路由与定时续跑 / L0 消除单点）设计规格

> 状态：待评审（2026-12-26）· 按 L2 → L3 → L0 顺序落地
> 起因：生产会话 `cmy3wx3ok03qxrm01rpz4azbc` 的 429 日配额墙。L1（PR #1157，`0924b0a0`）已让失败不隐身、重试可见；
> 本单解决「为什么还会撞墙、撞墙后能不能自动绕开、以及为什么整个平台只有一个文本模型可选」。
> 分支约定：每层独立 feature 分支 + PR + squash merge；合并 / 部署 / 生产取证需单独授权。
> 第一原则：吃满上游、接线优先、禁造数自报；等价物检索逐项取证（§3.2）。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | L2 配额墙语义解析与上游 fail-fast 接线 | §5.1 | 定位 L2-A/B/C/D 判据锚点 |
| 图 2 | 内嵌 Mermaid | L3 冷却表 + 软路由 + 定时续跑的状态迁移 | §5.2 | 定位 L3-A/B/C 判据锚点 |
| 图 3 | 内嵌 Mermaid | L0 平台文本模型池扩容与默认迁移 | §5.3 | 定位 L0-A/B 判据锚点 |

## 1. 目标与完成定义

- **L2（配额语义与 fail-fast）**：把生产原文 `You have used up today's text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03Z` 解析成闭集结构化事实（`quota_scope` / `retry_after_at` / `strategy`），
  让上游 `isRetryableAssistantError` 立即 fail-fast（不再 3 次无效退避），
  并把同渠道 `recommendRetryModel` 结果附到 error 帧，前端在配额墙时显示恢复时刻，有候选时提供「一键换模型重试」。
- **L3（配额感知软路由与定时续跑）**：以 `retry_after_at` 驱动模型冷却表，在 `resolvePiSessionLlm` 前对冷却模型做同渠道软路由；
  `TurnAutoResumeService` 支持配额墙定时续跑（带备选模型）与用户先手撤销。
- **L0（消除单点）**：平台文本模型池从单一 `agnes-2.5-flash` 扩为至少两个经探活可用的模型，并把受影响用户的默认文本模型切走，
  使 L2 的换模型推荐与 L3 的软路由有真实候选，消除 24h 12/12 失败的单点。

## 2. 范围

### 2.1 L2 做
1. `packages/shared/src/quotaFailure.ts` 纯函数 `parseQuotaFailure(text)`：只返回闭集 `{ quotaScope, retryAfterAt, strategy }`，绝不回传错误原文。
2. 扩展既有 `patches/@earendil-works__pi-ai@0.99.2.patch` 的 `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`，补生产配额墙字面量 ⇒ 复用上游 `retryAssistantCall` 的 fail-fast，零新增重试引擎、零改 vendor 只读镜像。
3. `apps/server/src/agent/pi-runtime/pi-events.ts` 的 `classifyPiRunError` 扩可选 `quota` 事实，`agent.service.ts` errorData 附 `quota_scope` / `retry_after_at` / `strategy` 与 `alternatives`（复用 `recommendRetryModel`）。
4. `AgentSideRail.vue` `case 'error'` 显示配额恢复时刻；有 `alternatives` 时提供「换用 X 重试」按钮，点击切 `planningModel` 后复用 `sendMessage(lastSubmittedMessage, ..., force=true)`。

### 2.2 L3 做
1. `packages/shared/src/retryRecommendation.ts` 扩 `RetryModelCandidate.cooldownUntil` 与 `now` 参数，在既有纯函数内过滤冷却候选（零新选择引擎）。
2. `apps/server/src/agent/quota-cooldown.ts` 进程内冷却表（由 error 事实驱动，幂等 upsert，过期自动失效）。
3. `agent.service.ts:resolvePiSessionLlm` 前配额感知软路由：请求模型冷却且有同渠道可用候选 ⇒ 切备选并留痕；无候选/未冷却 ⇒ 原样。
4. `TurnAutoResumeService` 增配额墙定时续跑（延迟到 `retry_after_at`，传显式 `model`）+ 用户先手消息撤销，独立 flag `TURN_QUOTA_RESUME_ENABLED`（默认 off）。

### 2.3 L0 做（最后）
1. 只读探活确认 `agnes_hub` 上除 `agnes-2.5-flash` 外真实可用的文本模型（候选来自 `CostRate` 与渠道镜像：`agnes-3.0-flash` / `agnes-2.0-flash` / `agnes-2.5-pro`）。
2. 在平台渠道 `models` JSON 与 `ModelCatalogEntry` 增补该模型（含 `CostRate` 对齐），并把 `UserAiPreferences.defaultTextModel='platform::agnes-2.5-flash'` 的用户迁到新默认。
3. 若共享 key 无第二个可用模型 ⇒ 停止 L0 并交回用户申请第二配额池/key，**绝不臆造可用模型**。

### 2.4 明确不做
- ⛔ 不改计费/积分/退款语义、不改 `prompt-registry`、不改 `AgentEvent` schema、不新增 `NormalizedEventType` / `PiEventType` / observer 注入契约键。
- ⛔ 不改 `vendor/earendil-works/pi/` 只读镜像（fail-fast 走既有 pnpm patch 机制）。
- ⛔ 不在 L2/L3 内伪造候选模型：平台渠道当前只有 1 个文本模型时，`alternatives` 为 `null` 是诚实结果，按钮不渲染。
- ⛔ 不默认打开 `TURN_AUTO_RESUME_ENABLED` / `TURN_QUOTA_RESUME_ENABLED`；灰度由环境变量控制。

## 3. 现场取证与等价物检索

### 3.1 事实来源
| 证据 | 内容 |
|---|---|
| 生产错误原文 | `HTTP 429: {"error":{"message":"You have used up today's text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03Z"}}` |
| 上游重试分类 | `vendor/.../ai/src/utils/retry.ts:7-28` `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN` 含 `"quota exceeded"` / `"insufficient_quota"` / `"billing"`，**不含** `"used up today's text quota"` ⇒ 被 `RETRYABLE_PROVIDER_ERROR_PATTERN` 的 `"429"` 命中，空转 3 次 |
| 生产模型池 | `ProviderChannel(id='platform').models` 16 条中 `capability='text'` 仅 1 条 `agnes-2.5-flash`；`ModelCatalogEntry` 活跃 text 仅 1 条且 `isDefault=1`；`UpstreamRoute` default → `agnes_hub` |
| 用户默认分布 | `UserAiPreferences.defaultTextModel`：`platform::agnes-2.0-flash` 30 人 / `platform::agnes-2.5-flash` 11 人 / `platform::gemini-3.1-flash` 9 人 |
| L1 已上线 | `0924b0a0` 失败轮 error 已落 `AgentEvent`，`recovery{reason:'llm_retry'}` 已可见；24h `error=0 recovery=0` |

### 3.2 等价物检索（吃满上游三关）
| # | 检索项 | 结论 | 取证 |
|---|---|---|---|
| E-1 | 上游 `isRetryableAssistantError` / `retryAssistantCall` / `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN` | ✅ **已存在 fail-fast 机制，只缺生产文案** | `vendor/.../ai/src/utils/retry.ts:7-28,185-251`；扩展既有 pnpm patch 即可，禁止自研重试引擎 |
| E-2 | `packages/shared/src/providerError.ts`、`classifyPiRunError` | ✅ 字面分类 SSOT 与对话侧闭集已存在 | 本单只在其旁补**配额语义**（scope/时刻/策略），不复制字面正则 |
| E-3 | `packages/shared/src/retryRecommendation.ts`、`apps/web/src/utils/retryRecommendation.ts` | ✅ 换模型推荐纯函数 + web 候选池组装已成熟 | 复用 `recommendRetryModel`，L3 只扩 `cooldownUntil` 过滤参数 |
| E-4 | `packages/shared/src/modelHealth.ts` / `rowsToHealth` / `flagHealthAnomalies` | ✅ 健康度与告警已存在 | 候选排序/可用性过滤直接消费，零新健康引擎 |
| E-5 | `apps/server/src/agent/turn-auto-resume/turn-auto-resume.service.ts` + `auto-resume.decider.ts` | ✅ 自动续跑服务、限流三规则、在线代理均已存在 | L3 在既有 `handleTurnFailed` 上扩「配额墙定时分支」，不另起调度服务 |
| E-6 | `AgentSideRail.vue` `planningModel` / `sendMessage(lastSubmittedMessage, ..., force=true)` | ✅ 一键换模型重试的发送通路已存在 | `:2052` 已带 `model: planningModel.value`；`:1873` 已有 `lastSubmittedMessage` |
| E-7 | `patches/@earendil-works__pi-ai@0.99.2.patch` + `package.json:patchedDependencies` | ✅ pnpm 上游 patch 机制已启用且本地生效 | 已核实 `node_modules/.../dist/types.d.ts:428` 含既有 patch 的 `addedToolNames` |
| E-8 | `UpstreamRoute` / `ProviderChannel` / `ModelCatalogEntry` / `CostRate` / `UserAiPreferences` | ✅ L0 配置面全部已有，零 schema 变更 | 生产 DB 只读查询取证（§3.1） |

**第一原则声明**：三层均不新增字段载体与独立引擎，全部落在既有结构化数据面（`AgentEvent` / `ProviderChannel.models` / `UserAiPreferences` / `retryRecommendation` / `TurnAutoResumeService`）。

## 4. 判据清单（每条打在缺陷真实发生的路径，附变异自检）

| ID | 判据 | 咬在真实代码路径 | 变异自检 |
|---|---|---|---|
| **L2-A** | `parseQuotaFailure(生产原文)` ⇒ `{quotaScope:'daily', retryAfterAt:Date.parse('<当日>T04:27:03Z'), strategy:'fail_fast'}`；瞬时限速（仅 `429 rate limit`）⇒ `strategy!=='fail_fast'`，无错误原文回传 | `packages/shared/src/quotaFailure.ts` | 把 `daily` 判据删掉 ⇒ 生产原文不再 fail_fast ⇒ 红 |
| **L2-B** | `isRetryableAssistantError({stopReason:'error', errorMessage:生产原文}) === false`，瞬时限速仍 `true`；`retryAssistantCall` 对生产原文只调 1 次 `produce` | `patches/@earendil-works__pi-ai@0.99.2.patch` → npm 包 `dist/utils/retry.js` | 从 patch 删该字面量 ⇒ 生产原文重试 3 次 ⇒ 红 |
| **L2-C** | 失败轮 error 帧 data 含 `quota_scope='daily'` + `retry_after_at` + `strategy='fail_fast'`，与 `AgentEvent` 账本同一对象；非配额错误 `429` 不产生 `quota_scope` | `pi-events.ts:classifyPiRunError` → `agent.service.ts:4341 errorData` | 删 `quota` 扩展 ⇒ 帧与账本缺字段 ⇒ 红 |
| **L2-D** | server 侧 `recommendRetryModel` 候选池含 2 个同渠道文本模型且失败模型为 `platform::agnes-2.5-flash` ⇒ error 帧 `alternatives[0].modelKey` 为另一模型；池仅 1 个模型 ⇒ `alternatives` 缺省；前端 `AgentSideRail.vue` 有 `quota` + `alternatives` 时渲染恢复时刻与换模型按钮，点击切 `planningModel` 并复用 `sendMessage` | `agent.service.ts` errorData 组装 + `AgentSideRail.vue:case 'error'` 静态接线契约 | 把 `alternatives` 写成无条件 ⇒ 单模型池也出按钮 ⇒ 红 |
| **L3-A** | `recommendRetryModel` 候选带 `cooldownUntil > now` ⇒ 被排除；`cooldownUntil <= now` ⇒ 参选；`cooldownUntil` 缺省 ⇒ 行为与 L2 逐字一致 | `packages/shared/src/retryRecommendation.ts` | 删冷却过滤 ⇒ 仍推荐冷却模型 ⇒ 红 |
| **L3-B** | `QuotaCooldownStore.recordFailure(quota)` 后 `isCooling(model, now)` 为 true；`now >= retryAfterAt` 自动 false；非 `fail_fast` 不写入；`resolvePiSessionLlm` 在冷却命中且有同渠道备选时切到备选并留痕，无备选时不切 | `apps/server/src/agent/quota-cooldown.ts` + `agent.service.ts:resolvePiSessionLlm` | 删软路由调用 ⇒ 冷却模型仍被选中 ⇒ 红 |
| **L3-C** | `TurnAutoResumeService` 配额墙分支在 `retryAfterAt > now` 时不立即派发、登记定时续跑并带显式 `model`；`cancelScheduled(sessionKey)` 后到期不派发；flag off 时零定时 | `turn-auto-resume.service.ts` + `auto-resume.decider.ts` | 把定时分支改回立即 `drainConversation(model=undefined)` ⇒ 红 |
| **L0-A** | 生产 `ProviderChannel(platform).models` 中 `capability='text'` 数量 ≥ 2，新增模型经只读探活 200 且 `ModelCatalogEntry` 有同 key 在架条目、`CostRate` 有同 key 档位 | 生产 DB + 探活端点 | 无可用第二模型仍强写 ⇒ 假推荐 ⇒ 红（停止并交回） |
| **L0-B** | `UserAiPreferences` 中 `defaultTextModel='platform::agnes-2.5-flash'` 的计数归零；迁移后用户默认模型在 L0-A 的可用集合内；24h `rate_limit` 失败率相对基线下降 | 生产 DB + 指标 | 迁移目标不在可用集合 ⇒ 红 |

> ⚠️ 判据纪律：vitest 只转译不类型检查，提交前必补 `tsc --noEmit`（shared/server/web 各一次）；
> 变异自检须挂信号处理器 + 回读验证 + 直接执行 `./node_modules/.bin/vitest`。

## 5. 架构与契约

### 5.1 L2 配额墙语义与 fail-fast（图 1）

见 图 1：上游 fail-fast 通过既有 pnpm patch 扩展闭集，结构化事实随 L1 的 error 单源通道落库并下发。

```mermaid
flowchart TD
    A["上游 429 配额墙原文"] --> B["pi-ai isRetryableAssistantError"]
    B -->|"patch 命中 NON_RETRYABLE"| C["fail-fast 零退避"]
    B -->|"瞬时限速"| D["上游 retryAssistantCall 退避"]
    C --> E["classifyPiRunError + parseQuotaFailure"]
    E --> F["errorData 附 quota_scope/retry_after_at/alternatives"]
    F --> G["pushTraceEvent error 与 SSE 同对象"]
    G --> H["AgentSideRail 恢复时刻 + 换模型按钮"]
```

**图 1 · L2 把生产配额墙字面量补进上游不可重试闭集，并让结构化配额事实沿 L1 单源通道落库与展示，用于验收 L2-A…L2-D。**

### 5.2 L3 冷却与软路由（图 2）

见 图 2：冷却表记录 `retry_after_at`，同时驱动新会话软路由与既有自动续跑服务的定时分支。

```mermaid
flowchart TD
    A["error 帧带 retry_after_at"] --> B["QuotaCooldownStore.recordFailure"]
    B --> C["resolvePiSessionLlm 前查冷却"]
    C -->|"未冷却"| D["保持请求模型"]
    C -->|"冷却且有备选"| E["recommendRetryModel 排除冷却候选"]
    E --> F["切备选 + 留痕"]
    C -->|"冷却无备选"| G["保持原模型 + 暴露恢复时刻"]
    B --> H["TurnAutoResumeService 定时分支"]
    H --> I["到期带显式 model 续跑"]
    H --> J["用户先手消息撤销"]
```

**图 2 · L3 以同一份冷却事实驱动请求前软路由与定时续跑，并保留用户先手撤销，用于验收 L3-A…L3-C。**

### 5.3 L0 模型池扩容（图 3）

见 图 3：L0 是唯一改变生产模型配置的一层，且置于 L2/L3 之后使备选池真实可用。

```mermaid
flowchart TD
    A["只读探活 agnes_hub 文本模型"] --> B{"存在可用第二模型?"}
    B -->|"否"| C["停止 L0 并交回用户申请新池/key"]
    B -->|"是"| D["平台渠道 models + ModelCatalogEntry + CostRate 对齐"]
    D --> E["迁移 agnes-2.5-flash 默认用户"]
    E --> F["L2 推荐与 L3 软路由获得真实候选"]
```

**图 3 · L0 先探活再扩容与迁移，无可用第二模型时诚实停手，用于验收 L0-A/L0-B。**

### 5.4 载荷契约
**`error` 事件 data（在 L1 结构基础上向后兼容扩字段）**：
```ts
{
  message: string
  error_type: PiRunErrorKind
  retry_hint?: string
  provider: string | null
  model: string | null
  quota_scope?: 'daily' | 'minute' | 'unknown'
  retry_after_at?: number        // epoch ms，仅解析成功时给出
  strategy?: 'fail_fast' | 'retry_after'
  alternatives?: Array<{ modelKey: string; displayName: string; reason: string }>
}
```
- 旧前端忽略未知键；`alternatives` 无候选时**不写该键**（非 `[]`），避免渲染空按钮。
- `quota_scope`/`retry_after_at` 是闭集事实，不含上游原文与 request id（U-3 纪律不变）。

## 6. 数据与状态变更

| 面 | 变更 | 迁移风险 |
|---|---|---|
| `AgentEvent` | 无 schema 变更；`error` 行 data 增可选配额字段 | 幂等同 L1；历史行不回填 |
| `patches/@earendil-works__pi-ai@0.99.2.patch` | 增不可重试字面量 | 已启用 pnpm patch；`pnpm install --frozen-lockfile` 自动应用 |
| `QuotaCooldownStore` | 进程内 Map（重启清零 = 可接受降级） | 无持久化、无 migration |
| `ProviderChannel.models` / `ModelCatalogEntry` / `UserAiPreferences` | **仅 L0** 增补文本模型并迁移默认 | 需先只读探活 + 备份 DB；迁移可回滚 |

## 7. 文件级改动清单与分支映射

| 层 | 分支 | 文件 | 改动 |
|---|---|---|---|
| L2 | `feat/quota-wall-l2` | `packages/shared/src/quotaFailure.ts` + test | 配额语义纯函数 |
| L2 | 同上 | `patches/@earendil-works__pi-ai@0.99.2.patch` | 上游不可重试闭集扩展 |
| L2 | 同上 | `apps/server/src/agent/pi-runtime/pi-events.ts` + test | `classifyPiRunError` 扩 `quota` |
| L2 | 同上 | `apps/server/src/agent/quota-retry-candidates.ts` + test | 服务端 `recommendRetryModel` 候选组装 |
| L2 | 同上 | `apps/server/src/agent/agent.service.ts` + `agent.service.turn-error-persistence.test.ts` | errorData 附配额与 `alternatives` |
| L2 | 同上 | `apps/web/src/components/agent/AgentSideRail.vue` + `turnLiveStatus.retry.test.ts` / `AgentSideRail.errorNoticeWiring.test.ts` | 恢复时刻 + 一键换模型重试 |
| L3 | `feat/quota-wall-l3` | `packages/shared/src/retryRecommendation.ts` + test | `cooldownUntil` 过滤 |
| L3 | 同上 | `apps/server/src/agent/quota-cooldown.ts` + test | 冷却表 |
| L3 | 同上 | `apps/server/src/agent/agent.service.ts` + 定向测试 | `resolvePiSessionLlm` 软路由 + error 时登记冷却 |
| L3 | 同上 | `apps/server/src/agent/turn-auto-resume/*` + test | 配额定时续跑 + 用户先手撤销 |
| L0 | `ops/quota-wall-l0` | 生产 DB 配置（无代码或最小配置脚本） | 平台文本模型池扩容 + 默认迁移 |

## 8. 测试策略与验收
1. TDD + 变异自检：逐条判据先写失败用例再接线，改回缺陷形态必红。
2. 每层独立 PR + CI 5/5 绿 + 合并前四项检查；部署按 `prod-deploy-verify`（api/web 与 runtime 两条链；跨端语义改动按「不认识对方的一侧后发」）。
3. 生产取证：部署前留 `error/recovery/rate_limit` 基线，部署后对账；CDP 只读复测 `prod-cdp-smoke.mjs` 不退化。
4. L0 生产变更须先备份 DB、只读探活、逐条核对迁移前后计数，可回滚。

## 9. 风险与已知边界
- 上游 patch 依赖 pnpm `patchedDependencies`；若未来升级 pi-ai 版本需同步重算 patch（与既有两枚 patch 同纪律）。
- `QuotaCooldownStore` 进程内状态重启清零；重启后首次请求仍可能撞一次墙，但 L0 扩池后已有备选。
- L3 定时续跑默认 off，未开时不改变现有「用户自己点继续」的交互，按灰度需要单独授权开启。

## 10. 配图规范自检
`pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-26-quota-wall-l2-l3-l0-design.md` 须 0 错误、0 警告。
