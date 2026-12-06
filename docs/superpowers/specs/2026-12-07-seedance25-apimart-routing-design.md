# 规格 · Seedance 2.5 路由接线 apimart（网关分组缺口根治）

> 日期：2026-12-07 · 类型：接线修复（路由 + wire id 修正 + 契约对齐）
> 父规格：`2026-12-03-seedance25-task-types-design.md`（第3刀 body 契约）；接线触发条件登记：`2026-08-08-seedance-agnes-video-adapter-design.md`（「APIMart 文档出现可调用 doubao-seedance-2.5」）
> 状态：🟢 living

## 1. 根因（生产三重铁证，12-04/12-05 取证）

第3刀（#1058）为 seedance-2.5 家族建齐了任务类型/参考容量/profile，但**路由层从未接线**：

1. 生产 agnes hub `GET {OPENAI_BASE_URL}/models` 实时清单 13 个模型，seedance 系列 **0 个**（探活日志 `suppressed:["seedance-2.5","seedance-2.5-flash"]`）；
2. `UpstreamRoute` 表无 seedance 规则 ⇒ modelKey `seedance-2.5` 走链尾 default → agnes_hub ⇒ 上游 `model_not_found`（canary B `model_unavailable` 铁证）；
3. 「网关分组未开通」的本质**不是外部控制台操作**，而是内部路由缺口——且等价渠道早已存在：生产 apimart 渠道可用。

## 2. 第一原则：等价物检索结论表

| 候选上游 | 检索结论（2026-12-07 官方页实锤） | 判定 |
|---|---|---|
| APIMart | **已上架 Seedance 2.5**：API id `seedance-2.5`（FAQ 明示「火山名称 doubao-seedance-2-5，APIMart 调用用 seedance-2.5」）；Flash 为 `seedance-2-5-flash`（**连字符写法，带点 id 不被接受**）。端点 `POST /v1/videos/generations` + 轮询 `GET /v1/tasks/{task_id}`，参数与第3刀 body 契约逐字段吻合（omni_reference_task_type auto/reference/edit/extend、draft/draft_task_id、image_with_roles first_frame/last_frame/reference_image、edit 需 size=adaptive+duration=-1、2.5 参考 30图/10视频/10音频、Flash 10图/5视频/5音频且**无 draft**） | ✅ **接线首选**（既有上游 + 既有 adapter + 契约已预建） |
| 火山方舟直连（doubao-seedance-2-5-260628） | 生产 ProviderChannel 有火山渠道行，但火山 ark API 是独立异步协议（CreateContentGenerationTask），现有 upstream 注册表无 volc 条目 ⇒ 需新建 upstream + adapter | ❌ 重复造轮子（第一原则否决；留作后续运营项） |
| agnes hub | `/models` 清单 0 个 seedance（本刀根因本体） | ❌ |

**接线触发条件命中**：2026-08-08 adapter 规格预留的「update when GA id known」——GA id 现已公布。

## 3. 改动面（shared 单包，四处）

| # | 文件 | 改动 | 理由 |
|---|---|---|---|
| T1 | `videoModelProfiles.ts` `SEEDANCE_25_GATEWAYS` | `standard: 'seedance-2.5'`、`flash: 'seedance-2-5-flash'` | 该常量值经 `resolveVideoGatewayModelId` **直接进上游请求体 model 字段**；旧 `doubao-seedance-2.5` 是 #1058 时的 TBD 占位。doubao 前缀兼容正则分支保留（历史渠道行/BytePlus hyphen id 不受影响） |
| T2 | `studioModelCatalog.ts` | gatewayModelId ×2 同步 T1 | 目录值与 wire id 一致；当年预留注释「update when GA id known」兑现 |
| T3 | `upstreamRouting.ts` | 种子 +1 行：regex `seedance-2[.-]5`、video、apimart、priority 15、fallback OPENAI_API_KEY（apimart 系回落语义）；`legacyResolveUpstream` 对拍同步（cogvideox/voicestudio 同型先例）+ 翻译表注释补行 | 修复路由缺口本体；A1 双实现对拍保持零豁免 |
| T4 | `videoModelProfiles.ts` `buildSeedance25Profile` | flash 参考上限 30/10/10 → **10图/5视频/5音频** | 对齐 APIMart Flash 契约；超限上游 400 拒——前置收紧属诚实刻画非造数 |

## 4. 诚实边界与遗留

- **flash + draft**：APIMart Flash 明确拒绝 draft/draft_task_id（无 1080p），目录 `draft:'native'` 与上游契约不符；UI 样片开关无模型级能力门 ⇒ 本刀不改 UI 门（最小改动面），flash+draft 会被上游 400 拒（全额退款、诚实 fail-closed）。改进候选：目录 flash draft 参数降级 + UI 门，留待下刀。
- **生产 ProviderChannel apimart 渠道行的 models 清单**是否补登 `seedance-2.5` 属运营展示面（探活/可用性列表），不影响拨号（拨号 = gatewayModelId + upstream 凭据），本刀不动。
- **活体验证**：合并部署后生产 canary `POST /api/studio/video/start`（seedance-2.5 文生视频 480p 短时长）→ 201 + task 轮询 → 终态出片成功才算端到端闭环；本刀交付到合并 gate 为止。
- CVM 容器出网对 api.apimart.ai 走代理隧道不稳（probe 实测直连超时/隧道断）——但生产 image 系（seedream/gpt-image-2 同 apimart upstream）历史成功样本证明运行时链路可用；canary 时如实记录。

## 5. 验收判据

1. shared 全量绿（含新正/反向路由断言：seedance-2.5@video→apimart、@text/image/audio→agnes_hub 兜底不变）；
2. agent 全量绿（wire id 变更不扰 2.0 家族）；server 全量绿；tsc 零错误；
3. 生产 canary 真实出片（部署后单独执行）。
