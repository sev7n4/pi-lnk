# Agnes 免费模型迁移、诊断补齐与上架门禁设计规格

> 状态：待评审（2027-01-01）· 关联 `docs/superpowers/specs/2026-12-26-quota-wall-l2-l3-l0-design.md` §5.3（L0）

## 0. 配图索引

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；**视觉稿**以 `assets/` 下的 SVG 附件承载（相对路径引用）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 免费模型上架门禁与默认迁移判据流 | §4 | 验收 A3/A4 判据锚点 |

## 1. 问题与取证（2027-01-01 生产实测）

生产 `OPENAI_BASE_URL=https://apihub.agnes-ai.cn/v1`（与 `LNKPI_OPENAI_BASE_URL` 同 key 同 base）`GET /v1/models` 返回 **12 个模型**：

`agnes-2.5-pro-theta`、`agnes-video-2.5-flash`、`agnes-3.0-flash`、`agnes-image-2.1-flash`、`agnes-video-2.5`、`agnes-image-2.0-flash`、`agnes-3.1-pro`、`agnes-3.0-pro`、`agnes-video-3.0-preview`、`agnes-2.5-pro`、`agnes-image-2.5-flash`、`agnes-sys1-1.0`

其中**不含 `agnes-2.5-flash`**（官方 2026-11-30 下线），也**不含 `agnes-3.1-flash`**（官方文档标「灰度上线」，实测 `POST /chat/completions` 返回 `404 model_not_found: Model agnes-3.1-flash is not available for your current group`）。`agnes-image-2.5-flash` 虽不在 `/v1/models` 清单，但真实生图请求 200（隐藏档，不纳入默认与上架门禁白名单）。

官方免费（天使用户体验价 0，仅 default 用户）与生产 API Key 实测：

| 模态 | 模型 | 官方免费 | 实测 | 平台现状 |
|---|---|---|---|---|
| 文本 | `agnes-3.0-flash` | ✅ | 200 OK | 目录/渠道均无 ⇒ **迁移目标** |
| 文本 | `agnes-3.1-flash` | ✅ | 404 model_not_found（灰度未开） | 禁止上架 |
| 文本 | `agnes-2.5-flash` | ❌ 已退役 | 500 `get_channel_failed` | 目录/渠道/10 用户默认仍指向 ⇒ **须迁移** |
| 图片 | `agnes-image-2.0-flash` / `2.1-flash` / `2.5-flash` | ✅ | 3/3 200 OK | 2.0/2.1/2.5 已在库，默认 2.1 ✅ |
| 视频 | `agnes-video-2.5-flash` | ✅（720P） | 503 `video_queue_full`（容量限流，非下线） | 已在库且为默认 ✅ |
| 语音 | Agnes 无语音模型；智谱 GLM-TTS 付费；StepFun StepAudio 3 限时免费已于 2026-11-23 结束 | ❌ | — | **无免费语音可接入** |

另（已核官方定价 + 实测）：智谱 BigModel 免费 `glm-4.7-flash` / `glm-4-flash-250414` / `glm-z1-flash` / `cogview-3-flash` / `cogvideox-flash`（429 为免费档并发限流，200 实测通过）；其中 `cogvideox-flash` 已接入平台，`cogview-3-flash` 与 GLM 文本需新增 `zhipu-http` 多模态/文本 provider 接线，列为后续独立项，不在本单范围。

## 2. 第一原则：吃满上游、不重复造轮子

| # | 等价物检索 | 结论 |
|---|---|---|
| 1 | `packages/shared/src/providerError.ts` 的 `PROVIDER_ERROR_PATTERNS.model_unavailable` | 已存在；只补 `get_channel_failed\b` 字面量，不造新错误码 |
| 2 | `packages/shared/src/generationDiagnostics.ts` 的 `translateUpstreamFailure` | 已存在；新增一条 `get_channel_failed` 专属中文文案，排在通用 `model_unavailable` 之前 |
| 3 | `packages/shared/src/upstreamReconciliation.ts` 的 `diffCatalogAgainstUpstream` | 已存在；默认模型门禁复用同款纯集合语义，新增纯函数 `findDefaultModelGhosts`，禁止重写第二套 diff |
| 4 | `apps/server/src/admin/model-ops.controller.ts` 的 `onboard` steps + `runOnboardSmoke` | 已存在；新增 `liveness` 步骤（GET /models）复用 `UPSTREAM_REGISTRY` + `upstreamProbeMode` 盲区声明 |
| 5 | `ops/probe-upstream-models.mjs` | 已存在；接线调用 `findDefaultModelGhosts`，默认模型幽灵计入退出码 1 |

## 3. 范围与不做什么

- 做：代码侧默认文本模型由 `agnes-2.5-flash` 迁移到 `agnes-3.0-flash`；`get_channel_failed` 诊断分类与文案补齐；onboard `/v1/models` 门禁 + 默认模型门禁判据。
- 不做：生产 DB 写入、合并、部署、生产取证（须单独授权）；新增智谱文本/图片 provider 接线；接入付费语音模型。

## 4. 判据与门禁流

见 图 1。判据分三层：**上架门禁**（onboard 前挡幽灵）、**默认门禁**（CI/ops 挡默认指向幽灵）、**诊断补齐**（已上架退役模型不再裸 500 JSON）。

```mermaid
flowchart TD
    A["onboard 请求"] --> B{"probeMode=none?"}
    B -->|是| C["liveness skipped 披露"]
    B -->|否| D["GET /models 取在售清单"]
    D -->|402/403/超时| E["liveness skipped 不可达非幽灵"]
    D -->|200| F{"gatewayModelId 在清单?"}
    F -->|否| G["409 阻断上架"]
    F -->|是| H["写入目录 + 审计"]
    C --> H
    E --> H
    H --> I["默认模型门禁: findDefaultModelGhosts"]
    I --> J{"默认全在清单?"}
    J -->|否| K["ops 探针退出码 1"]
    J -->|是| L["通过"]
```

**图 1 · 上架门禁与默认模型门禁的判据流，用于验收 A3/A4（不可达绝不误判幽灵）。**

| 编号 | 判据 | 锚点 | 变异自检 |
|---|---|---|---|
| A1 | `mapMessageToErrorCode` 对生产 500 `get_channel_failed` 返回 `model_unavailable`；`translateUpstreamFailure` 返回「已下线或无可用渠道」专属文案 | `providerError.ts` + `generationDiagnostics.ts` + 单测 | 删 `get_channel_failed` 正则 ⇒ A1 必红 |
| A2 | 代码侧 `DEFAULT_MODEL_KEYS.text === 'agnes-3.0-flash'`，目录含该条目且不含 `agnes-2.5-flash` | `studioModelCatalog.ts` + `studioModelCatalog.test.ts` | 改回 `agnes-2.5-flash` ⇒ A2/A4 必红 |
| A3 | `runOnboardLiveness` 对 `agnes-3.1-flash`（不在清单）返回 `failed`；对 `agnes-3.0-flash` 返回 `ok`；对 `zhipu`（probeMode=none）返回 `skipped`；402/403/网络异常返回 `skipped` | `model-ops-shared.test.ts` | 把 `skipped` 改 `failed` ⇒ 不可达用例必红 |
| A4 | `findDefaultModelGhosts` 在 `AGNES_HUB_REAL_12` 下返回 `[]`；把默认改成退役模型 ⇒ 返回非空；`ops/probe-upstream-models.mjs` 把默认幽灵计入退出码 1 | `upstreamReconciliation.test.ts` + ops 脚本 | 默认改成 `agnes-2.5-flash` ⇒ A4 必红 |

## 5. 生产配置迁移（需单独授权，备份后执行）

按 `2026-12-26-quota-wall-l2-l3-l0-design.md` L0-A/L0-B：

1. 备份 `lnkpi.db`；只读探活 `agnes-3.0-flash` 200 且 `/v1/models` 含该 id。
2. `ProviderChannel(platform).models` 文本项由 `agnes-2.5-flash` 换为 `agnes-3.0-flash`（沿用原 pricing 字段或按官方 0 价）。
3. `ModelCatalogEntry` 软删 `agnes-2.5-flash`、新增 `agnes-3.0-flash` 并置 `isDefault=1`。
4. `UserAiPreferences` 中 `defaultTextModel='platform::agnes-2.5-flash'`（10 人）与 `platform::agnes-2.0-flash`（30 人，已退役）迁移到 `platform::agnes-3.0-flash`；`selectableTextModels` 同步替换。
5. `CostRate` 已有 `agnes-3.0-flash` 的 `per_1m_tokens_in/out/cache` 种子（暂定中档价，非官方 0 价）；按官方体验价 0 决定是否同步改价，属独立定价口径，不在本单强改。
6. 逐表核对迁移前后计数 + 24h 错误码分布（`get_channel_failed` / `rate_limit` 归零）。

## 6. 已知存量幽灵（本单只暴露、不扩范围）

用生产 API Key 跑升级后的 `ops/probe-upstream-models.mjs` 实测：
- agnes hub（12 个）：默认幽灵 **0**，目录幽灵 `agnes-2.0-flash` / `agnes-video-v2.0`（已退役，需按 §5 同步下架）；
- MiniMax（12 个）：默认幽灵 `audio:minimax-speech-2.8-hd`（共享种子 `DEFAULT_MODEL_KEYS.audio` 与生产 DB 默认 `step-tts-mini` 不一致，属存量漂移，独立处置）；
- StepFun（37 个）：目录幽灵 `seed-audio-1.0`（已删除条目残留，独立处置）；
- 智谱：`probeMode=none` 盲区声明，不判 ghost；`/models` 只含 glm 文本族，`cogvideox-flash` 由异步创建接口验活。

## 7. 风险与回滚

- 代码回滚：revert 本分支改动即可；生产 DB 回滚依备份恢复。
- `agnes-3.0-flash` 仍是阶段性免费（非永久免费），若后续政策调整由同套 `/v1/models` 对账与诊断捕获。
- `agnes-video-2.5-flash` 当前 503 `video_queue_full` 是上游容量限流（既有诊断已归 `rate_limited`），非模型下线；免费视频备用 `cogvideox-flash` 已接入。
