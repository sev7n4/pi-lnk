# 视频时间线内部端点包络缺失 · 修复规格（2026-12-08）

> 触发：短剧 UX 视角真实账号探针（wave 3X，轮次 `X1`）发现**用户可见的重复产物 + 工具谎报失败**。
> 关联：`docs/ops/2026-12-08-drama-ux-probe-evidence.md`（B-0 收口刀生产复测 n=14）
> 状态：待实施（本规格 + 计划 → 分支开发 → PR → CI → 合并 → 部署 → 生产取证 → UI 复测）

---

## 0. 结论摘要

`video_timeline_create`（以及同族 `edit` / `propose-render` / `render`）在**生产上必然报失败**，
哪怕服务端**已经把成片合成节点写进画布**了。根因是**内部端点没包 `{code:0,message,data}` 包络**，
而 pi-runtime 的 `NestClient.post` 把 `code !== 0` 当硬错抛出。

用户可见症状（探针轮次 X1 实锤）：

1. 画布上出现**两个一模一样**的「成片：走廊·转身（镜头1→镜头2 连播）」合成节点；
2. agent 两次调用都收到 `{"ok":false,"error":"nest /agent/internal/video-timeline/create code=undefined: empty envelope"}`，
   于是**重试**⇒ 重复产物；agent 的最终交付说明里也带上了这条假失败。

修法：**只补包络**（4 个内部 handler），不动业务逻辑、不动浏览器通道、不新增字段。

---

## 1. 生产证据

### 1.1 探针轮次 X1（真实账号，真实 UI 气泡，2026-12-08）

用户气泡（真实用户语言）：

> 帮我做两个短剧镜头，交付给客户看的，要连着放：都是同一个穿米色风衣的短发女生……
> 这两个镜头里必须是同一个人，别给我换人。写实风格。

agent 的两次成片合成调用与**服务端事实**：

| # | 工具调用 | 工具结果（agent 看到的） | 画布事实 |
|---|---|---|---|
| 1 | `video_timeline_create {title:"成片：走廊·转身（镜头1→镜头2 连播）", source_node_ids:[video-…-30, video-…-31]}` | `{"ok":false,"error":"nest /agent/internal/video-timeline/create code=undefined: empty envelope"}` | 生成 `vt_caeafc35-…`（`status=draft`） |
| 2 | **同样参数**再调一次（模型因失败而重试） | 同上，仍然 `empty envelope` | 又生成 `vt_447190c7-…`（`status=draft`） |

⇒ **两次「失败」对应两个真实写库的合成节点**：工具结果是**假阴性**（false negative），
副作用已经发生却报告失败 ⇒ 模型重试 ⇒ 用户画布上留下重复产物。

### 1.2 生产活体探测（无副作用）

直接打生产内部端点（`x-lnkpi-service-token` 鉴权，`edit` 打不存在的节点 ⇒ 不写库）：

```
POST /api/agent/internal/video-timeline/edit
HTTP 201
body: {"ok":false,"error":"timeline_draft_not_found"}
包络检查: code=undefined  message=undefined  data=undefined
NestClient 判定: THROW envelope 错误 ⇒ 工具报失败
```

⇒ **活体服务器确实不包络**（不是源码与产物不一致）。

### 1.3 全历史扫描

已归档的 33 个生产探针轮次里 `video_timeline_create` 只出现过 2 次调用（均在 X1），
**0 次成功**。样本小，但两次都是同一失败形态，且活体探测复现 ⇒ 判定为**确定性缺陷**，非偶发。

---

## 2. 根因（代码事实）

| 环节 | 代码位置 | 事实 |
|---|---|---|
| 服务端 handler | `apps/server/src/agent/video-timeline.controller.ts` L42–59 | `return this.service.create(dto)` 等 4 处**直接返回 service 结果**，没有 `{code,message,data}` 包络 |
| service 返回形态 | `apps/server/src/agent/video-timeline.service.ts` L15–20, L112–116 | `TimelineResult = { ok, data?, error? }`；成功时 `{ok:true, data:{nodeId, trackCount, …}}` |
| runtime 客户端 | `services/pi-runtime/src/tools/nest-client.ts` L131–139 | `if (!payload \|\| payload.code !== 0) throw new NestToolError(... "empty envelope")`；成功时返回 `payload.data` |
| runtime 工具 | `services/pi-runtime/src/tools/video-timeline.ts` L35–43 | `const data = await client.post(...); return result({ok:true, ...data})` ⇒ **包络错误必然变成工具失败** |

⇒ 服务端**已写库**（`transactGovernedCanvasOps` 已 applied），但工具结果说失败。
**这不是「工具不可用」，是「工具谎报」**——比不可用更危险：模型会重试，而重试没有幂等键 ⇒ 重复产物。

---

## 3. 影响面（等价物检索：同类缺陷是否还有别处）

**检索命令与结论**（`AGENTS.md` 第一原则① 要求取证，不许凭印象）：

```bash
grep -rln "AgentInternalGuard" apps/server/src --include=*.ts | grep -v test
# → agent-canvas-tools.controller.ts / agent.controller.ts / connector.controller.ts / video-timeline.controller.ts
for f in <上面四个>; do echo "$f: $(grep -c 'code: 0' $f)"; done
# agent-canvas-tools.controller.ts: 83
# agent.controller.ts: 21
# connector.controller.ts: 4
# video-timeline.controller.ts: 0      ← 唯一漏包络者
```

⇒ **缺陷面精确收敛到 `video-timeline.controller.ts` 的 4 个内部 handler**，不是全站性问题。

### 3.1 ⚠️ 浏览器通道**不能**一起改（反例，避免连带回归）

同一文件里还有第二个控制器 `VideoTimelineBrowserController`（`@Controller('video-timeline')`，AuthGuard），
它**直接返回 service 结果是正确**的：Web 端 `apps/web/src/composables/useVideoTimelineEdit.ts` L72–76
按 `post.data as {ok?, error?, data?}` 读取，**不拆包络**；`api.ts` 的响应拦截器也只处理 401，不解包。
⇒ 改浏览器通道会把 Web 端打断。**本次只动内部通道。**

---

## 4. 第一原则声明（三判据）

| 判据 | 结论 |
|---|---|
| ① 等价物检索 | 上游内核 `@earendil-works/pi-agent-core` 无「内部端点包络」概念（本问题在 Nest↔runtime 边界，属仓库自有约定）；**仓库内已有等价物**：`agent-canvas-tools.controller.ts` 的 `{code:0,message:'ok',data}` 包络（83 处）+ `NestClient.post` 的既有解包逻辑 ⇒ **只做接线对齐，不新建任何机制** |
| ② 接线优先于新建 | 不新增字段、不新增端点、不加幂等键；把 4 个 handler **对齐到既有包络约定**（回形针级改动） |
| ③ 禁造数 / 禁自报 | 验收判据只认**服务端事实**：HTTP 响应体形态、画布节点数、工具结果 `ok` 字段；**不**用「模型说成功了」当证据 |

### 4.1 等价物检索结论表

| 候选方案 | 判定 | 依据 |
|---|---|---|
| **A. 补包络（推荐）** | ✅ 采用 | 既有约定已存在且在 108 处生效；改动 ≤ 8 行；零业务语义变化 |
| B. 在 runtime 侧放宽 `NestClient` 接受无包络 | ❌ 否决 | 会把「所有内部端点必须包络」这条约定废掉；且 `payload.data` 解包语义会分叉（有的端点 data 在内层、有的在外层），**制造新的歧义** |
| C. 在 `NestClient` 上做「无包络时按整体当 data」兼容 | ❌ 否决 | 同 B，且把错误掩盖成成功 ⇒ 工具谎报问题从「工具侧」搬到「客户端侧」 |
| D. 给 `video_timeline_create` 加幂等键防重复 | ⏸ 本刀不做 | 根因是假失败；幂等是**纵深防御**，属于另一个议题（见 §7 遗留）。本刀修根因，幂等另立 |

---

## 5. 修法（最小改动）

`apps/server/src/agent/video-timeline.controller.ts` 的**内部控制器** 4 个 handler：

```ts
// 现状（错）：直接返回 service 结果 ⇒ runtime 侧 code=undefined ⇒ 工具报「empty envelope」
@Post('video-timeline/create')
create(@Body() dto: {...}) { return this.service.create(dto) }

// 改后：对齐 agent-canvas-tools.controller.ts 的既有包络约定
@Post('video-timeline/create')
async create(@Body() dto: {...}) {
  return envelope(await this.service.create(dto))
}
```

`envelope` 辅助（**同文件内私有函数**，不改 service、不改浏览器通道）：

```ts
/** 内部端点统一包络：{code:0,message,data}。
 *  data 展平 service 的内层 data ⇒ runtime 侧 NestClient.post 返回的形状与
 *  agent-canvas-tools 一致（nodeId 在顶层），同时保留业务失败（ok:false + error）。 */
function envelope(r: TimelineResult) {
  return { code: 0, message: 'ok', data: r.ok ? (r.data ?? {}) : { ok: false, error: r.error } }
}
```

**为什么展平 `r.data`**：`skills/video-timeline-editing/SKILL.md` L17 写的是「**返回值 `nodeId`** 是草稿节点」，
而 runtime 工具是 `result({ok:true, ...data})` ⇒ 只有 `data` 展平成 `{nodeId, trackCount, …}` 时，
模型拿到的工具结果里 `nodeId` 才在**顶层**（与 `upsert_media_node` 等画布工具同构）。
不展平 ⇒ 工具结果变成 `{"ok":true,"data":{"nodeId":…}}`，与 skill 文案不一致（虽能读，但破坏既有契约）。

**业务失败不被吞掉**：`r.ok === false` ⇒ `data = {ok:false, error}` ⇒ runtime 工具 `result({ok:true, ...data})`
里 `ok` 被展开覆盖为 `false` ⇒ 模型看到 `{"ok":false,"error":"timeline_draft_not_found"}` ⇒
**错误信息照旧可见**，只是不再被「empty envelope」顶掉。

---

## 6. 验收判据（AC）

| # | 判据 | 怎么验 |
|---|---|---|
| AC1 | 内部 4 端点响应体形如 `{code:0,message:'ok',data:{…}}` | 活体打 `edit`（不存在节点）⇒ HTTP 201 + `code===0` + `data.error==='timeline_draft_not_found'` |
| AC2 | runtime 工具 `video_timeline_create` 在**成功后**返回 `ok:true` 且 `nodeId` 在顶层 | runtime 侧单测 + 生产复测（见 AC4） |
| AC3 | 业务失败**仍**以 `ok:false + error` 暴露 | 单测：service 返回 `{ok:false,error}` ⇒ 工具结果 `ok===false` 且 `error` 透传 |
| AC4 | 生产复测：**同一轮只落 1 个合成节点**（不再重复），且 agent 收到的工具结果 `ok:true` | UI CDP 复测（真实用户气泡，同 X1 气泡）⇒ 画布 `vt_*` 节点数 == 1 |
| AC5 | 浏览器通道不回归 | `useVideoTimelineEdit` 既有测试 + 手测「时间线编辑」通道仍读到 `body.ok` |
| AC6 | 全站无第二个漏包络的内部端点 | `grep -c 'code: 0'` 复查四个 internal 控制器，均 > 0 |

> ⚠️ AC4 是**唯一需要真实部署**的判据；AC1–AC3、AC5、AC6 在 PR 前即可闭环。

---

## 7. 遗留（本刀不做，登记）

1. **无幂等键**：真·网络超时（写库已提交、响应未达）时重试仍会重复建合成节点。本刀修「工具谎报」这一根因；
   幂等（按 `title + sourceNodeIds` 去重或接受 `clientRequestId`）另立一刀。
2. **`video_timeline_render` / `propose-render` 同族**：本刀一并修包络，但**渲染链路本身**未在生产跑通（无样本），
   修完只验「不再谎报失败」，不宣称「渲染可用」。
3. **合成节点内容两处 `durationSec:5`**（`video-timeline.service.ts` L72 对 video 也写 5、标 `durationEstimated:true`）：
   与真实镜头时长（8s/15s）不符 ⇒ 成片时长会偏。**独立缺陷**，不在本刀范围，已登记待查。

---

## 8. 与 B-0 收口刀的关系

B-0（#1080）修的是「agent 谎报没连线 / 被拒即锁死 / 虚假承诺」；
本刀修的是「**工具层**谎报失败」——同一类病（**信号层与事实层不一致**）在另一个层面复发。
⇒ 说明「诚实性」不能只修模型侧文案，**工具结果本身必须诚实**。本刀是 B-0 原则在工具层的延伸。
