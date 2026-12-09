# 一句话一次确认成片链 · 交付物规格

日期：2026-12-09
状态：设计（待用户评审）
总需求：[一句话出多 beat 成片 · 需求规格](./2026-12-09-one-sentence-video-delivery-requirements.md)
前置交付物：[视频时间线导出按钮运行时能力化](./2026-12-09-video-export-runtime-capability-design.md)
关联交付物：[视频失败自愈阶梯与有界重试](./2026-12-09-video-failure-self-heal-design.md)
关联规格：[视频成片意图路由强化](./2026-12-09-video-timeline-route-ux-design.md)、[方案确认门状态披露](./2026-12-07-plan-gate-state-disclosure-design.md)、[propose 门禁短路通用化](./2026-12-02-propose-gate-hardening-design.md)

## 0. 配图索引与结论摘要

- 图 1：一次确认成片的状态机

### 0.1 结论摘要

用户自然语言已经能写出合格的多 beat 提示词，真实视频与时间线渲染也已被生产验证。当前缺口是：**一句话只走完提议，不会自动贯通生成、拼接、渲染**。

本交付物要实现的产品契约：

> 简单成片：用户一句话 → 系统给执行收据 → 用户一次确认 → 自动生成、拼接、渲染成片。  
> 复杂创意：用户一句话 → 系统给方案卡 → 用户一次确认方案 → 自动拆集/分镜、生成、拼接、渲染成片。  
> 只有异常、风险或超预算才重新打断用户。

## 1. 背景与代码事实

### 1.1 生产事实

2026-12-09 会话 `cmxg06s620185pb01c9sz70mu`：

- 用户自然语言成功写出两条 `[0-4s][4-8s][8-12s]`、`continuousTake:true`、12s 的多 beat 提示词；
- 两条真实视频由 `agnes-video-2.5-flash` 生成成功：
  - `cmxg3z9yo02b1pb0120jgqqjn`
  - `cmxg3zbia02b5pb015rhbis3p`
- 时间线 `vt_bd94015a-5c6a-4d00-aadc-aff01225896a` 经 trim 到两条各 12s，`visualDurationSec=24`；
- 渲染记录 `cmxg4n6ta02d9pb01h71iith4` completed；
- 成片 HTTP 206、ffprobe 24s、H.264 + AAC，抽帧证明两条镜头连播。

但成功依赖人工分步推进：提议回合、单独确认、换有效参考图、指定真实模型、显式 trim、`propose-render`、再 `render`。这不是普通用户可复现的一句话体验。

### 1.2 现有机制（不得重复造轮子）

| # | 现有机制 | 位置 | 本规格如何复用 |
|---|---|---|---|
| M1 | `propose_generation` 工具描述明确“不直接调用 run_*，等 UI 用户确认” | `services/pi-runtime/src/tools/canvas-write.ts:469-477` | 保留其安全语义，确认后由状态机放行 |
| M2 | `/sessions/:sessionId/late-answer` 把用户回答送入 pending registry | `services/pi-runtime/src/app.ts:584-620` | 自由文本“确认”优先解析为 pending 卡确认 |
| M3 | `pending-registry` 记录 answered / confirmed 并回传 `confirmed` | `services/pi-runtime/src/pending-registry.ts:100-200` | 作为确认事实源之一 |
| M4 | `GenerationGateStore.markProposed({confirmed:true})` 允许确认后的同轮 run_*，SSOT `pending_confirm` 兜底 | `services/pi-runtime/src/gate/generation-gate.ts:166-230` | 一次确认后允许同批生成调用，不再强行拆成用户可见回合 |
| M5 | `video_timeline_render` 额外要求节点 `status=pending_confirm` 且 `proposalKind=video_timeline_render` | `services/pi-runtime/src/gate/generation-gate.ts:166-170` | 一次性收据/方案卡授权 render，内部自动 propose-render → render |
| M6 | 成片口语已硬路由到 `video_timeline_create` | `docs/superpowers/specs/2026-12-09-video-timeline-route-ux-design.md` | 不重复做路由文案 |
| M7 | 时间线内部端点已补 `{code,message,data}` 包络 | `docs/superpowers/specs/2026-12-08-video-timeline-internal-envelope-design.md` | 不修复已闭环缺陷 |
| M8 | `visualDurationSec` / `applyTimelineOps` 已有 trim 能力 | `@lnkpi/shared` + `apps/server/src/agent/video-timeline.service.ts` | 复用真实时长/trim 能力，不新建拼接算法 |

结论：**本交付物不是新增视频能力，而是把既有能力编排成一次确认后的执行事务。**

## 2. 第一原则声明

| 判据 | 结论 |
|---|---|
| ① 等价物检索 | 已检索 propose/confirm/gate/late-answer/timeline 相关机制；等价物是现有 pi-runtime 确认状态机与 generation gate |
| ② 接线优先于新建 | 优先扩展确认解析、交付计划对象与编排逻辑；不新增第二套视频生成链路，不绕过 generation gate |
| ③ 禁造数 / 禁自报 | 成功判据只认 GenerationRecord、画布节点、timeline、render、成片 URL 与 ffprobe；模型说“已完成”不算证据 |

## 3. 目标与非目标

### 3.1 目标

1. 实现“一句话 + 一次确认”的简单成片闭环。
2. 实现“规划确认后自动执行”的复杂创意闭环。
3. 用户自由文本确认等同按钮确认。
4. 预检前置、失败可修复、能力不静默降级。
5. 全过程可观测、可机械验收。

### 3.2 非目标

- 不做默认零确认的付费视频生成；
- 不做完整剧本编辑器、品牌素材库或审批流 UI；
- 不改变模型目录与上游 provider 选型；
- 不改变视频模型本身的 prompt 语法；
- 不取消 `propose_generation` / generation gate 安全边界。

## 4. 总体设计

### 4.1 状态机

```mermaid
flowchart LR
A[用户一句话] --> B[预检与分类]
B -->|简单| C[AWAIT_EXECUTION_CONFIRM]
B -->|复杂| D[AWAIT_PLAN_CONFIRM]
B -->|草稿/提示词| Z[直接产出]
C --> E[收到显式确认]
D --> E
E --> F[RUNNING]
F -->|全部成功| G[COMPLETED]
F -->|任一失败| H[NEEDS_REPAIR]
H --> B
```
*图 1 · 一次确认成片的状态机*

状态定义：

- `AWAIT_EXECUTION_CONFIRM`：已生成执行收据，等待一次确认；
- `AWAIT_PLAN_CONFIRM`：已生成方案卡，等待一次方案确认；
- `RUNNING`：用户已确认，内部步骤自动执行；
- `COMPLETED`：成片已完成并通过服务端事实校验；
- `NEEDS_REPAIR`：失败或风险，等待用户选择修复方式。

### 4.2 交付计划对象

确认卡必须对应一个结构化交付计划，至少包含：

```text
deliveryPlan: {
  kind: simple | complex,
  goal,
  preflight,
  clips: [{ nodeId?, role, durationSec, beats, modelKey, refNodeIds, audio }],
  timeline: { title, sourceNodeIds, trims, export },
  budget,
  confirmKind: execution | plan,
  repairPolicy
}
```

要求：

- 计划对象是确认的权威内容；
- 用户确认后执行必须按该计划，不得模型自由改写；
- 计划变更必须回到确认状态，不允许静默变更。

## 5. 详细需求

### FR-1 自由文本确认解析

当会话存在 pending 确认卡时：

1. 用户消息若表达明确确认（“确认”“开始生成”“按这个做”“就这样”“go”），系统优先把它解析为 pending 卡确认；
2. 不得把它当作新一轮创作请求追加到画布；
3. 不得因为原提议调用发生在“本回合”而再次拒绝；确认解析必须走既有 late-answer / confirmed 语义；
4. 若用户回答含修改意图（“换图”“改时长”），进入修订流程，不进入 RUNNING；
5. 若用户回答含否定或取消，结算为 decline。

判据：确认解析由状态与结构化 pending 卡驱动，不由模型自由猜测。

### FR-2 执行收据

简单成片类在确认前必须产出执行收据：

- 视频条数与每条 role；
- 每条 durationSec 与 beats；
- 模型 key；
- 参考素材；
- 画幅/分辨率；
- 音频策略；
- 时间线与最终 MP4；
- 预算与预计耗时；
- “确认 / 修改 / 取消”三个动作。

执行收据必须是一张卡，不是散落在回答段落里的自然语言说明。

### FR-3 方案卡

复杂创意类在确认前必须产出方案卡：

- 故事/主题；
- 角色与视觉锚点；
- 分集与分镜；
- 每条视频的 beat 与时长；
- 拼接结构；
- 模型/音频/预算；
- “确认方案 / 修改方案 / 取消”三个动作。

方案确认后，按方案自动生成全部分镜并拼接，不得逐镜询问。

### FR-4 确认后执行事务

用户确认后，系统按交付计划自动执行：

```text
创建/更新视频节点
→ propose_generation（若需要内部状态）
→ run_video_generation
→ 等 GenerationRecord 终态
→ video_timeline_create
→ trim/duration 校准
→ video_timeline_propose_render
→ video_timeline_render
→ 等 render 终态
→ 成片交付
```

要求：

- 这些步骤对用户呈现为同一“执行中”事务；
- 内部工具调用日志可观测，但不作为用户确认点；
- 时间线默认时长不得作为最终成片时长；必须来自真实视频时长或显式 trim；
- render 授权包含在执行收据/方案卡里，不单独再问。

### FR-5 预检

确认前必须完成：

1. 素材 URL 可达；
2. 模型存在且未停用；
3. 模型支持请求的时长、画幅、分辨率、音频；
4. 预算足够；
5. beat 分段覆盖完整时长；
6. 若发生模型回退，必须显式列为变更并重新确认。

预检失败时进入 `NEEDS_REPAIR`，给出具体修复选项。

### FR-6 异常修复闸

失败类型与用户化选项：

| 失败 | 用户看到 | 可选动作 |
|---|---|---|
| 参考图过期/下载失败 | 参考素材已失效 | 重新上传 / 换链接 / 自由生成 |
| 额度不足 | 账户余额不足以完成本次成片 | 充值 / 降低时长 / 减少条数 |
| 队列满 | 视频队列暂时满 | 排队重试 / 稍后再试 |
| 模型不可用 | 指定模型不可用 | 换真实可用模型 / 取消 |
| 轮询超时 | 生成超时 | 继续等待 / 重试 / 放弃 |
| 版权/肖像/敏感风险 | 需要补充授权或改需求 | 修改内容 / 取消 |

修复后必须重新校验交付计划；不得在原计划上静默替换关键字段。

⚠️ **本表是「自愈阶梯穷尽后」的用户可见形态**，不是失败发生时的第一反应。

按总需求原则 8 与 FR-11，可恢复类失败（瞬时上游错误、队列满、轮询超时、素材不可达、模型静默回退、工具调用错误、模型推理后执行失败）在进入本表之前，**必须先由交付物 3 的自愈阶梯自动尝试恢复**。只有不可恢复类（欠费、额度耗尽、风险、用户取消）才允许直接落到本表。

⇒ 本交付物负责：**产出结构化失败事实 + 提供修复选项**，把「谁来重试」交给交付物 3 的统一契约，而不是在交付物 2 内各写一套重试。

### FR-7 音频策略

- “成片/有声音/环境音”默认尝试模型自带音频；
- “素材/无声/只要画面”默认关闭；
- 模型不支持音频时进入异常修复闸，不允许静默丢音轨；
- 成片必须能被 ffprobe 检出音频流。

### FR-8 可观测

每个执行事务必须记录：

- 分类结果；
- 确认卡类型与确认时间；
- 用户确认来源：按钮 / 自由文本；
- 交付计划摘要；
- 每个视频的 GenerationRecord；
- 时间线节点、trim 后时长；
- render 记录与成片 URL；
- 失败原因和修复选择。

验收不得依赖“模型说完成了”。

## 6. 验收判据

| # | 判据 | 验证方式 |
|---|---|---|
| AC1 | 提示词/草稿类需求不会触发执行确认闸 | golden cases + UI |
| AC2 | 真实付费视频生成没有确认事实时必须被拦 | generation gate 单测 + 变异自检 |
| AC3 | pending 卡存在时，自由文本“确认”优先结算该卡，不追加为新创作请求 | late-answer / pending-registry 单测 + UI CDP |
| AC4 | 简单场景“一句话 + 一次确认”后，不再出现任何中间用户确认 | UI CDP 事件流检查 |
| AC5 | 复杂场景方案确认后自动按分镜执行，不逐镜确认 | 短剧场景 CDP |
| AC6 | 所有关键字段变更（模型、素材、时长、音频）都必须重新确认 | 变异自检 |
| AC7 | 时间线最终时长等于真实视频时长或显式 trim 时长，禁止默认估算 | DB + ffprobe |
| AC8 | 成片必须是 HTTP 206 可访问 MP4，且视频/音频双流 | 生产硬验证 |
| AC9 | 预检失败不得静默生成、静默回退、静默丢音频 | 失败注入 + metadata 交叉验证 |
| AC10 | 失败后用户能看到可执行修复项，修复后可从当前状态继续 | UI CDP + 失败注入 |
| AC11 | 每个执行事务都留下可查询的分类、确认、计划、生成、渲染事实 | DB/日志查询 |

> 变异自检最低集合：
> 1. 去掉“自由文本确认优先解析 pending 卡”逻辑 ⇒ AC3 必须转红；
> 2. 把 render 授权从执行收据里移除 ⇒ AC4 必须转红；
> 3. 用默认 5s 覆盖真实 12s ⇒ AC7 必须转红；
> 4. 允许模型静默回退且不写 metadata ⇒ AC9 必须转红。

## 7. 分阶段实施边界

本交付物可分两阶段实施，但规格不拆分：

### 阶段 A：简单成片闭环

- 执行收据；
- 自由文本确认；
- 一次确认贯通视频生成、时间线、渲染；
- 预检与异常修复；
- 简单音频策略。

### 阶段 B：复杂方案闭环

- 方案卡；
- 分集/分镜计划；
- 方案确认后自动执行；
- 复杂预算与风险闸。

阶段 A 完成后即可跑通“两条 12s 多 beat 长镜头 + 24s 成片”的主验收；阶段 B 完成后才算完整覆盖短剧/TVC/营销方案场景。

## 8. 依赖与风险

- 依赖前置交付物 1：前端导出按钮必须可用，否则普通用户路径无法验收。
- 风险：分类误判。必须提供“改为简单直出/改为先定方案”的用户可切换入口。
- 风险：成本放大。一次确认贯通后，执行收据必须显示预算并支持取消。
- 风险：外部模型能力波动。预检失败必须用户化，不允许静默回退。
- 风险：现有 gate 语义回归。任何实现都必须保留 `pending_confirm` + `proposalKind` 的 SSOT 校验，不得为了“一句话”绕过安全边界。
