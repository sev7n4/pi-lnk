# 视频时间线导出按钮运行时能力化 · 交付物规格

日期：2026-12-09
状态：设计（待用户评审）
总需求：[一句话出多 beat 成片 · 需求规格](./2026-12-09-one-sentence-video-delivery-requirements.md)
交付顺序：**前置热修，必须先于「一句话一次确认成片链」落地**
关联运行手册：`docs/ops/RUNBOOK-video-timeline-enable.md`

## 0. 结论摘要

当前生产后端 `VIDEO_TIMELINE_RENDER_ENABLED=true`，worker 也能真实渲染成片，但普通用户在画布上看到的“导出”按钮仍是禁用态。根因是前端 exports 能力判断读的是**构建期** `import.meta.env.VITE_VIDEO_TIMELINE_RENDER_ENABLED === 'true'`，而生产 web bundle 没有注入该变量。

本交付物要消除“后端已启用、前端按钮灰掉”的假失败：前端导出按钮改为读取**服务端运行时能力**，后端能力变化后无需重建 web。

## 1. 背景与证据

### 1.1 生产症状

2026-12-09 的多 beat 成片实测中：

- 助手侧通过 `video_timeline_render` 成功渲染 24s MP4；
- 画布上时间线节点存在且状态 `completed`；
- 但前端“导出”按钮 disabled，用户无法从普通 UI 路径完成同类操作；
- 因此当前成功链路只能证明“助手侧可渲染”，不能证明“普通用户可一句话成片”。

### 1.2 代码事实（两路核实）

| # | 事实 | 位置 | 核实方式 |
|---|---|---|---|
| F1 | 前端导出按钮直接读构建期变量 | `apps/web/src/components/canvas/CanvasNodeVideo.vue:89` | 代码搜索 + 源码阅读 |
| F2 | 后端 render 能力由进程环境变量决定 | `apps/server/src/agent/video-timeline.service.ts:47-49` | 代码搜索 + 源码阅读 |
| F3 | runbook 明确要求三个开关同步，其中前端开关靠“重建 web”生效 | `docs/ops/RUNBOOK-video-timeline-enable.md:19-28` | 文档阅读 + 代码事实交叉核对 |
| F4 | 已有免鉴权能力端点 `/api/agent/capabilities/list`，返回 `{code:0,message:'ok',data}` | `apps/server/src/agent/agent.controller.ts:283-287` | 代码搜索 + 源码阅读 |
| F5 | 能力端点数据来自 `AgentService.getCapabilities()`，当前含模型列表与 `stsDirectUpload` | `apps/server/src/agent/agent.service.ts:831-847` | 源码阅读 + 能力测试文件交叉核对 |
| F6 | 前端已有 `useCapabilities()` 统一拉取并缓存能力 | `apps/web/src/composables/useCapabilities.ts:51-85` | 源码阅读 + 测试文件交叉核对 |
| F7 | 前端能力类型定义在 `CapabilitiesData` | `apps/web/src/services/capabilities-api.ts:4-15` | 源码阅读 |
| F8 | **移动端导出按钮恒禁用**：`MobileVideoTimelineTile` 未向 `VideoTimelineStudio` 传 `renderEnabled`，而 Studio 的按钮是 `:disabled="!renderEnabled"` ⇒ `!undefined === true` ⇒ **与后端是否启用无关，永远禁用** | `apps/web/src/components/mobile/MobileVideoTimelineTile.vue`（props 无 `renderEnabled`、模板未透传）+ `apps/web/src/components/mobile/VideoTimelineStudio.vue`（`:disabled="!renderEnabled"`） | 源码阅读 + 调用点全仓检索 |

> ⚠️ **F8 是本规格实施期间回代码核实发现的规格盲区**（初版规格只覆盖画布端 F1）。
> 它与 F1 属**同一根因家族**（导出按钮能力判定的两处表现），且若不修，
> 「消除导出按钮假失败」的结论在移动端不成立 ⇒ 纳入本交付物一并修复。
> 画布端是「读构建期变量」，移动端是「根本没接线」，两者都需要改为读同一运行时能力位。

### 1.3 为什么不用“只注入 VITE 变量”根治

临时注入构建期变量能解当前生产症状，但保留三类缺陷：

1. 后端能力变化需要重建 web，运维成本高且容易再次漂移；
2. 前端仍可能显示与后端不一致的能力；
3. 总需求 AC-8 要求“后端能力变化后无需重建 web”，构建期变量无法满足。

## 2. 第一原则声明

| 判据 | 结论 |
|---|---|
| ① 等价物检索 | 已有 `/api/agent/capabilities/list` + `useCapabilities()` + `CapabilitiesData` 是现成能力通道，不新建配置端点 |
| ② 接线优先于新建 | 把后端 render 布尔能力接入既有能力端点，前端从既有 composable 读取，不引入新的配置下发机制 |
| ③ 禁造数 / 禁自报 | 按钮状态只认服务端运行时事实；能力端点不可用时 fail-closed 禁用，不根据构建期变量或历史缓存猜“已启用” |

## 3. 目标与非目标

### 3.1 目标

1. 导出按钮状态由服务端运行时能力决定。
2. 后端 `VIDEO_TIMELINE_RENDER_ENABLED=true` 后，用户无需重建 web 即可看到可用按钮。
3. 后端未启用或能力探测失败时，按钮禁用并给出清晰原因。
4. 运行手册从“三开关同步”收敛为“后端开关 + worker 进程”，前端不再作为独立开关。

### 3.2 非目标

- 不修改 editly 渲染实现；
- 不改变 `video_timeline_render` 的确认要求；
- 不新增用户可见配置页；
- 不在能力端点暴露 worker 内部 URL、日志、密钥或模型正文；
- 不把 worker 健康状态伪装成按钮状态：按钮只表示“后端允许提交渲染作业”，作业失败仍由 GenerationRecord 状态呈现。

## 4. 方案对比与决策

| 方案 | 描述 | 判定 |
|---|---|---|
| A. 运行时能力位（推荐） | 后端 `getCapabilities()` 增加布尔字段，前端 `useCapabilities()` 读取，按钮按该字段决定 | ✅ 采用。复用既有能力通道，免重建 web，杜绝前后端漂移 |
| B. 构建期注入 VITE 变量 | 在 web build 时注入 `VITE_VIDEO_TIMELINE_RENDER_ENABLED=true` | ❌ 否决。只能救一次，仍保留漂移根因 |
| C. nginx 运行时改写 index.html | 注入 `window.__RUNTIME_CONFIG__` | ❌ 否决。新增配置机制，超出热修范围，且要处理缓存/注入时机 |
| D. 前端直接读环境变量并缓存 | 继续用构建期变量但加缓存刷新 | ❌ 否决。刷新也无法改变 bundle 里的构建期值 |

## 5. 设计

### 5.1 服务端

在 `AgentService.getCapabilities()` 返回值中新增：

```ts
videoTimelineRenderEnabled: process.env.VIDEO_TIMELINE_RENDER_ENABLED === 'true'
```

约束：

- 字段是布尔元信息，不是内容，不改变 `/agent/capabilities/list` 的免鉴权边界；
- 与 `VideoTimelineService.renderEnabled()` 使用同一事实源：进程环境变量；
- 若实现时抽公共函数，函数必须只有一个口径，避免两处各自解析导致新漂移。

### 5.2 前端

1. `CapabilitiesData` 新增 `videoTimelineRenderEnabled?: boolean`。
2. `useCapabilities()` 从能力端点读取该字段并暴露为 ref，例如 `videoTimelineRenderEnabled`。
3. `CanvasNodeVideo.vue` 的导出按钮能力判断改为：
   - 能力加载中：禁用，避免闪一下可点；
   - 能力端点成功且字段为 true：启用；
   - 能力端点失败或字段缺失：禁用，并提示“无法确认服务端渲染能力”；
   - 字段为 false：禁用，并提示“服务端渲染未启用”。
4. 原 `import.meta.env.VITE_VIDEO_TIMELINE_RENDER_ENABLED` 不再作为导出按钮的权威判据；实现时可删除该用法，或仅作为兼容注释保留，但不得参与按钮启用判定。

### 5.2.1 移动端（F8 回代码核实后补充）

移动端导出按钮走同一能力位：

1. `MobileVideoTimelineTile.vue` 必须**读取并透传** `renderEnabled` 与 `renderDisabledReason` 给 `VideoTimelineStudio`；
2. `VideoTimelineStudio.vue` 的导出按钮必须带 `title` 提示（同 §6 契约，不得空白 tooltip）；
3. 两处禁用语义与画布端一致：加载中 / 未启用 / 无法确认，三种原因分别可区分。

⚠️ 修复前移动端是「恒禁用」（`!undefined === true`），与后端开关无关 ——
这是**比 F1 更隐蔽的假失败**：即使后端已启用，移动端用户也点不动。

### 5.3 运行手册

更新 `docs/ops/RUNBOOK-video-timeline-enable.md`：

- 删除“前端构建期变量必须同步”的硬性步骤；
- 说明前端按钮从 `/agent/capabilities/list` 读取运行时能力；
- 新判据：api 容器内 env 为 true 且页面能力字段为 true；worker profile 仍必须启动；
- 保留“前端开、后端关”的反例说明，但改为“能力探测失败时 fail-closed”。

## 6. 交互契约

| 状态 | 按钮 | 提示 |
|---|---|---|
| 能力加载中 | 禁用 | 正在确认渲染能力 |
| `videoTimelineRenderEnabled=true` | 启用 | 导出成片 |
| `videoTimelineRenderEnabled=false` | 禁用 | 服务端渲染未启用 |
| 能力端点失败/字段缺失 | 禁用 | 无法确认服务端渲染能力，请刷新重试 |

禁用不得使用空白 tooltip；必须给出原因。

## 7. 验收判据

| # | 判据 | 验证方式 |
|---|---|---|
| AC1 | 后端渲染能力为 true 时，页面无需重建 web 即显示可用导出按钮 | UI CDP：只改后端环境/recreate api，刷新页面 |
| AC2 | 后端渲染能力为 false 时，导出按钮禁用且提示服务端未启用 | compose/env 切换 + UI 复测 |
| AC3 | 能力端点不可用或字段缺失时，按钮禁用且 fail-closed | 注入端点失败/删除字段的单测 |
| AC4 | 任何导出按钮启用判定都不得依赖构建期环境变量 | 类别判据：源码中不再有 `import.meta.env.*RENDER_ENABLED` 参与导出启用；变异自检 |
| AC5 | `/agent/capabilities/list` 既有字段不回归 | `agent.service.capabilities.test.ts` + `useCapabilities.test.ts` |
| AC6 | 能力端点不泄露新敏感信息 | 响应白名单测试：只新增布尔字段 |
| AC7 | 生产仍然可以真实渲染 | 常规用户路径点击导出 → GenerationRecord completed → ffprobe 通过 |
| AC8 | 变异自检通过 | 分别改坏：后端字段恒 false、前端忽略字段、端点失败仍启用按钮 ⇒ 对应判据必须转红 |
| AC9 | 移动端导出按钮跟随同一能力位（不再恒禁用） | 移动端 tile 单测：能力 true ⇒ 可点；false ⇒ 禁用且有原因 |
| AC10 | 构建期变量在**代码与 CI 配置**中均已清除 | 全仓检索 `VITE_VIDEO_TIMELINE_RENDER_ENABLED`：**非注释行**零命中；`deploy.yml` 不再注入该变量 |
| AC11 | **首帧求值后必须重算**：探测完成时，已在模板首帧求值过的派生状态必须从 `loading` 重算为终态 | `useCapabilities.test.ts` 时序锁（先首次求值 ⇒ 再探测成功 ⇒ 断言重算）；变异自检：把响应式改回普通 `let` ⇒ 该锁必须转红 |
| AC12 | **服务端必须真调用 shared 判据，不得硬编码**：能力位取值必须来自 `isVideoTimelineRenderEnabled()`，硬编码 `false` 一律判失败 | `agent.service.capabilities.test.ts`（环境变量为 `'true'` ⇒ 下发 `true`）；变异自检：改回硬编码 `false` ⇒ 该用例必须转红 |

> AC1、AC2、AC7 需要部署后验证；其余 PR 前可闭环。
>
> ⚠️ **AC11 / AC12 是实施期间回代码核实发现的规格盲区**（初版规格只覆盖「能力位读哪一层」，
> 漏了「派生状态是否响应式」与「服务端是否真的调用了判据」）。
> 这两条对应的是**「看起来改了、实际没生效」型缺陷**：
> 硬编码 `false` ⇒ 按钮永远禁用；非响应式 `let` ⇒ computed 首次求值后永久缓存首帧值 ⇒ 按钮同样永远禁用。
> ⇒ **单测全绿 ≠ 功能可用**：这两条都必须有「改坏即转红」的变异自检兜底。

## 8. 依赖与影响面

- 上游依赖：无。
- 下游影响：总需求 AC-8、AC-3 的可验收性。
- 修改面预计：
  - `packages/shared/src/videoTimelineRenderCapability.ts`（**新增**：能力开关单一来源）+ 对应锁测试
  - `packages/shared/src/index.ts`（导出新模块）
  - `apps/server/src/agent/agent.service.ts`（下发能力位）
  - `apps/server/src/agent/agent.service.capabilities.test.ts`
  - `apps/server/src/agent/video-timeline.service.ts`（`renderEnabled()` 改为复用 shared 口径）
  - `apps/web/src/services/capabilities-api.ts`（类型新增字段）
  - `apps/web/src/composables/useCapabilities.ts`（四态能力状态 + 禁用原因）
  - `apps/web/src/composables/useCapabilities.test.ts`
  - `apps/web/src/components/canvas/CanvasNodeVideo.vue`（改读运行时能力）
  - `apps/web/src/components/canvas/VideoTimelineCard.vue`（禁用原因透传）
  - `apps/web/src/components/mobile/MobileVideoTimelineTile.vue`（**新增**：透传能力位，修 F8 恒禁用）
  - `apps/web/src/components/mobile/VideoTimelineStudio.vue`（禁用原因 title）
  - `apps/web/src/components/mobile/MobileVideoTimelineTile.test.ts`
  - `.github/workflows/deploy.yml`（删除构建期变量注入与 `enable_video_timeline_render` 输入）
  - `docs/ops/RUNBOOK-video-timeline-enable.md`（三开关 → 两开关）

实际改动以实施计划为准；本规格只锁定行为契约。

## 9. 风险与边界

1. **能力布尔不代表 worker 一定健康**：按钮启用只表示后端允许提交作业。worker 挂掉时 GenerationRecord 必须准确反映失败，不得让按钮承担健康探测职责。
2. **缓存**：`useCapabilities()` 有模块级 `loaded` 标志，端点能力变化后需要刷新页面；本规格不要求热更新，但要确保“刷新即可生效”。
3. **安全**：能力端点免鉴权，新增字段只能是布尔元信息，不能增加模型内容、用户数据或内部 URL。
4. **兼容**：旧前端构建若仍读 VITE 变量，会在本交付后才更新；部署顺序必须先 web 后验收，避免新后端能力无法被前端消费。
