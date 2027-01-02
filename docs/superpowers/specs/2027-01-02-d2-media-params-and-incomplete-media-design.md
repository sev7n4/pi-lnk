# 媒体节点参数面与半成品恢复（缺陷2）设计规格

- 状态：已定稿 v1
- 日期：2027-01-02
- 来源：CDP 真实用户 E2E（4 轮对话）实证缺陷 2——「竖版 9:16」被账号默认 `1:1` 静默覆盖；回合失败留 draft 海报节点（从未提交生成）无任何标记
- 关联：缺陷1 规格（同日）；`incomplete-node.ts` 批次 3.1；`upsert_media_node` 闸门二（content fail-closed 同构先例）

## 0. 配图索引

**摘要**：`upsert_media_node` 入参只有 `[prompt, target_type, title]`——画幅/模型参数不暴露给 agent，服务端用账号偏好默认值静默覆盖用户显式要求（DB 实证 `imageAspect:"1:1"`）；且媒体节点建完停在 `draft`，回合失败时无任何「未完成」标记（既有 incomplete 机制只覆盖进入过 generating 的节点）。

| 图号 | 说明 |
|---|---|
| 图 1 | 两缺陷的数据流：参数蒸发链（agent → runtime schema → server DTO → addNodesBatch）与半成品判定盲区（§0.1） |

正文交叉引用：§2（图 1）、§3/§4（图 1 为两处判据的缺陷形态前提）。

## 0.1. 缺陷数据流

```mermaid
flowchart TD
  U["用户：「生成竖版 9:16 海报」"] --> A["agent 只能传<br/>prompt/target_type/title"]
  A --> B["runtime schema 无画幅参数<br/>（canvas-write.ts :202）"]
  B --> C["server DTO 无画幅字段<br/>（UpsertMediaNodeDto）"]
  C --> D["addNodesBatch 缺省<br/>→ modalityDefaults 用账号 prefs<br/>imageAspect='1:1'"]
  D --> E["DB 落库 imageAspect='1:1'<br/>（用户要求被静默覆盖）"]
  A --> F["propose_generation 未及调用<br/>（回合 429 失败）"]
  F --> G["节点停在 draft、无 node_status 事件<br/>⇒ collectIncompleteNodeIds 看不见"]
  G --> H["无 incomplete 角标<br/>（用户不知节点是半成品）"]
```

**图 1 · 参数蒸发链与半成品盲区**：参数面缺口在 schema/DTO 两层；半成品盲区在「draft 从未进生成管线」的形态无判定。

（相邻图之间隔正文，满足 verify-spec-figures 相邻图判据。）

## 1. 等价物检索（第一原则，逐项）

| # | 检索项 | 结论 | 证据 |
|---|---|---|---|
| 1 | addNodesBatch 是否已支持画幅 | **已支持**：items 含 `imageAspect` / `videoSettings{aspectRatio,duration,resolution,...}`，缺省才走 modalityDefaults ⇒ 只差透传，零新字段 | agent-canvas-tools.service.ts :1309-1316/:1392-1397 |
| 2 | 画幅白名单 | `SUPPORTED_ASPECT_RATIOS`（shared 导出，image/video 同一闭集 11 值）⇒ 两处校验复用同一集合 | packages/shared/src/imageParams.ts :4-16；service :491/:577 |
| 3 | 既有 fail-closed 先例 | `content` 闸门二：媒体节点带 content ⇒ 400 + 人话文案；`storyboard` 白名单外键 ⇒ 400 逐键报 ⇒ 新参数照此同构 | service :1673-1680/:1756-1766 |
| 4 | 半成品标记通道 | `buildIncompleteNodeActions`（update_node 深合并 status/incompleteReason）+ 前端 `NeoBaseNode.vue` 通用渲染 `isIncompleteNode` 角标 ⇒ **零前端改动** | incomplete-node.ts :81-97；apps/web/src/components/canvas/NeoBaseNode.vue |
| 5 | 「draft 从未进生成」可判性 | 节点进生成管线必有 `node_status` 事件（pi-events 载荷带 nodeId+status）⇒ 「本轮 add_node 创建 + 全程零 node_status」即「已创建未提交」的可靠判据；⛔ 不从工具事件猜 nodeId（incomplete-node.ts:48 同款纪律） | incomplete-node.ts :46-51；pi-events.ts |
| 6 | 既有标记挂点 | `finalizeTurn` `runFailed` 分支已有标记块（只在真失败时标，宁缺勿滥）⇒ 扩同一分支，语义不变 | agent.service.ts :5202-5221 |

## 2. 方案

### 2.1 Part A：画幅参数透传（fail-closed）

| 层 | 变更 |
|---|---|
| runtime schema | `upsert_media_node` 增可选 `image_aspect`（image 节点）/ `video_aspect`（video 节点），描述带合法值集与「先问用户/从指令提取」语义 |
| runtime execute | 类型错投（image_aspect 传给 video 节点等）⇒ 报错回喂不静默（与 misroute 同纪律）；透传 body |
| server DTO | `imageAspect?: string` / `videoAspect?: string`（@IsOptional @IsString） |
| server service | 白名单校验（`SUPPORTED_ASPECT_RATIOS`，400 报合法值集）；create 路径透传 addNodesBatch（videoAspect → videoSettings.aspectRatio）；update 路径合并 `data.imageAspect` / `data.videoSettings.aspectRatio`（深合并语义由既有 applier 承担） |

**刻意不做**：不暴露 `image_model`（模型选择是 propose_generation 的事，建节点带模型会与生成时选择分叉）；不暴露 `image_resolution`/`image_count`（v1 窄口径：E2E 实证缺陷只有画幅；扩展随下次真实需求立项）。

### 2.2 Part B：半成品媒体节点标记

- 纯函数 `collectUnsubmittedMediaNodeIds({ canvasActions, events })`：本轮 `add_node` 创建的媒体节点（image/video/audio）中全程零 `node_status` 记录的 id 集合。
- `finalizeTurn` `runFailed` 分支并入：与既有 `collectIncompleteNodeIds` 结果并集，同走 `buildIncompleteNodeActions`（reason = 「节点已创建但未提交生成（回合中断）」人话文案）。
- 刻意不做：成功轮不标（⛔ 只在真失败时标，既有纪律）；不给「恢复钩子/自动续跑」（自动重提生成涉及付费动作，属确认门范畴，不在本包）。

## 3. 判据（AC）

| # | 判据 | 验证 |
|---|---|---|
| AC-1 | `upsert_media_node(target_type=image, image_aspect='9:16')` ⇒ server 落库 `imageAspect:'9:16'`（不是 prefs 默认） | service 级测试 |
| AC-2 | `image_aspect='3:7'`（白名单外）⇒ 400 且文案含合法值集 | service 级测试 |
| AC-3 | `image_aspect` 传给 video 节点 ⇒ 400（错投 fail-closed）；`video_aspect` 同理 | service 级测试 |
| AC-4 | `video_aspect='9:16'` ⇒ 落库 `videoSettings.aspectRatio='9:16'` | service 级测试 |
| AC-5 | runtime schema 声明 image_aspect/video_aspect 且 execute 透传 | runtime 测试 |
| AC-6 | Part B：本轮 add_node 创建媒体节点 + 零 node_status + runFailed ⇒ 落 incomplete 动作；有 node_status（进过生成）⇒ 不重复标 | 纯函数 + service 测试 |
| AC-7 | 成功轮（runFailed=false）不标（既有纪律不回退） | service 测试 |
| AC-8 | 变异自检：①删除白名单校验 ⇒ AC-2 必红；②Part B 判据改「有 node_status 才标」⇒ AC-6 必红 | 变异脚本 |

## 4. 交付语义

零前端改动、零 prompt-registry 改动（工具描述在 runtime，不在规则文件）；runtime + server 两侧改动 ⇒ 合并后 `deploy.yml`（apps/server）与 `runtime-deploy.yml`（services/pi-runtime）**两条链都要跑**。合并/部署需用户单独授权。
