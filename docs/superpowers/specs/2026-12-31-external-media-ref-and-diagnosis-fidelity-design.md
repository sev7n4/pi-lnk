# 外链媒体素材可用性 + 生成失败诊断保真（P0/P1/P2）

> 状态：已实施（2026-12-31）
> 起因：生产会话 `ccb2e2e1798655581998` 图生图失败。agent 用 `upload_media_to_canvas` 导入官网外链图
> `https://hima.auto/.../huawei-zunjie-v800-kv.jpg`，图生图报 `Image API 400: {"error":{"message":"media URL could not be downloaded","type":"invalid_request"}}`，
> 但产品诊断文案写成「生成参数不被该模型支持（如一次只能生成 1 张）」，节点名显示「未命名节点」。
> 本单一次性闭环用户提出的 P0/P1/P2 三项修复；P1 的转存与生成前内联**两者都做**（互为兜底）。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 外链参考图的两条服务端兜底通路（导入转存 + 生成前内联）与 fail-open 回退，以及失败后的诊断保真链路 | §4.2 | P0/P1 判据 D-1…D-8 的分支锚点：每条边至少对应一条测试 |

本文档不含视觉稿（理由：改动全部为服务端数据流与纯函数，无页面布局/尺寸语义）。

## 1. 目标

1. **P0 诊断保真**：上游 `media URL could not be downloaded` 类失败给出可操作专属文案；异步失败终态通报
   自动携带脱敏后的上游原文（`providerSnippet`），模型无需用户手动点「让 Agent 诊断」就能拿到真因。
2. **P1 外链素材可用**：① `upload_media_to_canvas` 导入外链后由服务端转存进平台存储并回写节点 URL；
   ② 生成前 `inlineUpstreamReferenceImages` 对外域 http(s) 参考图由服务端下载内联为 `data:` URL。
   两条通路任一成功即可让平台模型使用外链图，**用户无需先下载到本地再上传**。
3. **P2 节点命名一致**：诊断/检查器入口统一按画布同源口径 `label ?? title` 取节点名，不再回退「未命名节点」。

## 2. 范围

### 2.1 本单做

- `packages/shared/src/generationDiagnostics.ts`：`translateUpstreamFailure` 新增 `media URL could not be downloaded` 专属文案分支（排在通用 `invalid_input` 之前，分类不动）。
- `apps/server/src/agent/pi-runtime/late-generation-notify.ts`：`buildNotifyPayload` 为失败（非取消）记录附带 `providerSnippet`（复用 `redactProviderSnippet`，上限 512 字符）。
- `apps/server/src/agent/pi-runtime/pi-runtime.client.ts` + `services/pi-runtime/src/app.ts` + `services/pi-runtime/src/session-manager.ts` + `services/pi-runtime/src/notify-coalesce.ts`：`providerSnippet` 全链路透传到通报文案（缺失时输出与旧文案逐字节相同）。
- `apps/server/src/agent/agent-canvas-tools.service.ts`：`uploadMediaToCanvas` 在 `add_node` 落库后调用 `PersistRemoteService.persistRemote({ replaceNodeUrl: true })` 转存并回写节点 URL；失败 fail-open 保留原外链。
- `packages/shared/src/upstreamRefInline.ts`：新增平台自有产物域透传判定（与 `media.controller.ts` `DEFAULT_PROXY_HOSTS` 同源）。
- `apps/server/src/media/upstream-ref-inline.ts`：外域 http(s) 参考图服务端下载内联（超时 10s、15MB 上限、`assertSafeOutboundUrl` 校验），失败 fail-open 透传原 URL（= 旧行为）。
- `apps/web`：`neoNodeMeta.ts` 新增 `resolveNodeDisplayLabel`，图片/视频/音频/文本节点、`dockFailureChip`、`CanvasPage.openNodeDiagnostic` 的诊断入口统一改用它。

### 2.2 本单明确不做

- ⛔ 不改 `ErrorCode` 枚举与 `mapMessageToErrorCode` 的归类：本例仍属 `invalid_input`，只改文案。
- ⛔ 不新增提示词规则（`prompt-registry`）：修复靠「错误信息如实可达」，不靠让模型背规则。
- ⛔ 不改 `upload_media_to_canvas` 工具入参/出参契约（只追加返回字段 `url` / `persisted`，向后兼容）。
- ⛔ 不做外链图片的「平台内代理托管 URL」新协议：转存复用既有 `PersistRemoteService`（本地 uploads 卷或对象存储，按 `OBJECT_STORAGE_*` 既有配置）。
- ⛔ 不在本单做任何合并/部署/生产取证（需单独授权）。

## 3. 现场取证（判据的事实来源）

| 证据 | 内容 |
|---|---|
| 失败原文 | `Image API 400: {"error":{"message":"media URL could not be downloaded","type":"invalid_request","param":"","code":"invalid_request"}}` |
| 旧文案 | `generationDiagnostics.ts` 通用 `invalid_input` 分支命中 → 「生成参数不被该模型支持（如一次只能生成 1 张）…」 |
| 参数排除 | 同模型 `agnes-image-2.1-flash` 21:9 / 2K 纯文生图 3 次成功 ⇒ 非画幅/分辨率问题 |
| 外链可达性 | 生产 CVM `curl` 该 URL 返回 200 / 216KB；上游侧下载失败 ⇒ 外域不可默认信任上游可拉 |
| 旧内联判定 | `needsUpstreamRefInline` 对外域 https:443 返回 false ⇒ 原样透传上游自拉 |
| 通报缺口 | `buildNotifyPayload` 只取 `meta.userMessage`；`errorRaw` 已在库（`applyFailureDiagnosticMeta` 写入 `errorRaw: errMsg.slice(0, 8000)`）但未被消费 |
| 节点名 | `NodeStatusInfoButton` 等入口只传 `data.label`；agent 建节点只写 `data.title` ⇒ `MediaInspectorDrawer` 回退「未命名节点」 |

## 4. 规范与判据

### 4.1 等价物检索（吃满上游三关）

| # | 检索项 | 结论 | 取证 |
|---|---|---|---|
| E-1 | 是否已有错误专属文案机制 | ✅ 复用 `translateUpstreamFailure` 既有专属分支模式 | `generationDiagnostics.ts` 的 prompt 超长 / 关键帧分支同构 |
| E-2 | 是否已有脱敏能力 | ✅ 复用 `redactProviderSnippet(raw, maxLen)` | `packages/shared/src/generationDiagnostics.ts:58`；`getGenerationDiagnostic` 已用同款 |
| E-3 | 是否已有外链转存能力 | ✅ 复用 `PersistRemoteService.persistRemote` | 已被 `saveNodeToAssetLibrary` / `importWorkflow` / `delivery-execution` / `video-frame-capture` 等调用；`replaceNodeUrl: true` 走合规通道 `transactGovernedCanvasOps` |
| E-4 | 转存时机的既有约束 | ⚠️ 属主校验要求 URL 已在画布/记录中 | `media.service.ts:81-97` `assertUrlOwnedByUser` ⇒ 必须先 `add_node` 再转存（本单顺序） |
| E-5 | 是否已有服务端下载内联能力 | ✅ 复用 `fetchAsDataUrl` / `toDataUrl` | `upstream-ref-inline.ts:38-46`，只需按新判定放行外域 URL |
| E-6 | 平台自有产物域是否已有常量 | ✅ 复用同源口径 | `media.controller.ts:29-32` `DEFAULT_PROXY_HOSTS`（支持子域后缀）；共享包不依赖 server，故常量落到 `upstreamRefInline.ts` |
| E-7 | 平台是否已有出网安全校验 | ✅ 复用 `assertSafeOutboundUrl` | `apps/server/src/provider/ssrf.ts:77`（公网 https 通过；http 拒绝） |
| E-8 | 节点显示名是否已有同源函数 | ✅ 复用口径 `label ?? title` | `neoNodeMeta.ts:47-52` `resolveNeoNodeTitle`（画布标题带 20 字截断；诊断入口要完整名，故新增薄 helper 复用同一口径） |

**第一原则声明**：本单不新增数据字段（`providerSnippet` 复用 `GenerationDiagnostic` 已有字段名与既有 `errorRaw` 数据面）、不造数自报、不新增存储协议；全部为既有能力接线与判定口径修正。

### 4.2 外链参考图投递判定（见 图 1）

见图 1：两条服务端通路（导入转存 + 生成前内联）任一成功，外链图即可被平台模型使用；失败一律 fail-open 回退到旧路径，不把原本可用的生成打挂。

```mermaid
flowchart TD
    A["agent 调用 upload_media_to_canvas 导入外链"] --> B["add_node 先落画布（属主校验前提）"]
    B --> C["PersistRemoteService 转存平台存储"]
    C -->|"成功"| D["节点 URL 回写为平台托管地址"]
    C -->|"失败 fail-open"| E["节点保留原外链"]
    D --> F["生成前 inlineUpstreamReferenceImages"]
    E --> F
    F --> G{"平台自有产物域?"}
    G -->|"是"| H["透传原 URL 上游自拉"]
    G -->|"否"| I["服务端下载转 data URL"]
    I -->|"失败 fail-open"| H
    H --> J["上游 400 media URL could not be downloaded"]
    J --> K["专属文案 + 通报携带 providerSnippet"]
```

**图 1 · 外链参考图的两条服务端兜底通路（转存 + 生成前内联）与 fail-open 回退，以及失败后的诊断保真链路；P1 验收以本图的每个分支为判据点。**

| 输入形态 | 生成前是否服务端内联 | 说明 |
|---|---|---|
| `data:` / `blob:` | 否 | 已是内联形态 |
| `/api/uploads/...` 或任意 host 的 `/api/uploads/` | 是（读本地 uploads 卷） | 既有路径不变；失败仍抛错 |
| 私网 / 回环 / 非 80·443 端口 | 是（直接下载） | 既有路径不变 |
| 平台自有产物域（`platform-outputs.agnes-ai.space`、`cos-platform-outputs.agnes-ai.cn` 及子域） | 否 | 上游本就能拉，避免重复下载大图 |
| 其它公网 https | 是（`assertSafeOutboundUrl` 通过后下载，超时 10s，≤15MB） | 2026-12-31 新增；失败 fail-open 透传 |
| 其它公网 http: | 否（SSRF 校验拒绝 → fail-open 透传） | 保持旧行为，不引入明文外链服务端抓取 |

### 4.3 判据清单

| ID | 判据 | 咬在哪条真实代码路径 | 变异自检（改回缺陷形态后必红） |
|---|---|---|---|
| D-1 | 上游原文 `media URL could not be downloaded` → `translateUpstreamFailure` 返回含「外链」「平台」的专属文案，且**不含**「一次只能生成」 | `generationDiagnostics.ts` 新分支 | 删新分支 ⇒ 回落通用文案含「一次只能生成」⇒ 红 |
| D-2 | 该原文 `mapMessageToErrorCode` 仍返回 `invalid_input`（分类不改） | `generationDiagnostics.ts` 分类层 | 误改分类 ⇒ 红 |
| D-3 | 既有 `n must be 1` / `prompt exceeds` / 关键帧原文文案逐字不变 | 同函数既有分支 | 新正则过宽抢走既有输入 ⇒ 红 |
| D-4 | 失败记录 `metadata.errorRaw` → `buildNotifyPayload` 产出 `providerSnippet`，且 `sk-` / `Bearer` 已被脱敏；`completed` / `cancelled` 不产出 | `late-generation-notify.ts` `buildNotifyPayload` | 去掉 snippet 拼接 ⇒ 红；去掉脱敏 ⇒ 红 |
| D-5 | `renderNoticeText`：单条/多条 failed 带 `providerSnippet` 时输出「（上游原文：…）」；无 `providerSnippet` 时与旧文案逐字节相同 | `notify-coalesce.ts` `stateLine` / `renderNoticeText` | 去掉拼接 ⇒ 带原文用例红；无条件拼接 ⇒ 既有逐字节用例红 |
| D-6 | `providerSnippet` 从 Nest client → runtime `/notify-generation` → `GenerationTerminalNotice` 全链路透传（静态契约） | `pi-runtime.client.ts` / `app.ts` / `session-manager.ts` | 任一环丢字段 ⇒ 静态断言红 |
| D-7 | `uploadMediaToCanvas` 对外链调用 `persistRemote`（含 `replaceNodeUrl: true`），返回节点 URL 为转存后的 `persistedUrl`；`persistRemote` 抛错时 fail-open 保留原外链且节点仍创建 | `agent-canvas-tools.service.ts` `uploadMediaToCanvas` | 去掉转存调用 / 去掉 fail-open ⇒ 红 |
| D-8 | `inlineUpstreamReferenceImages`：平台产物域透传；外域 https 被下载内联为 data URL；外域下载失败 fail-open 返回原 URL；uploads 读取失败仍抛错 | `media/upstream-ref-inline.ts` | 删外域分支 ⇒ 外域用例红；去掉 fail-open catch ⇒ 失败用例红 |
| D-9 | `resolveNodeDisplayLabel({ title })` 返回 title（无 label 时）；`{ label, title }` 优先 label；空值返回 undefined | `neoNodeMeta.ts` | 只读 label ⇒ 红 |
| D-10 | 图片/视频/音频/文本节点与 `dockFailureChip` / `CanvasPage.openNodeDiagnostic` 的诊断入口都走 `resolveNodeDisplayLabel`（静态契约，防回归） | web 组件模板/调用点 | 任一处退回 `data.label` 单读 ⇒ 静态断言红 |

> ⚠️ **判据纪律**：vitest 只转译不类型检查 ⇒ 提交前补 `tsc --noEmit`（shared / server / web 各一次）。

## 5. 文件级改动清单

| 层 | 文件 |
|---|---|
| shared | `packages/shared/src/generationDiagnostics.ts`、`packages/shared/src/upstreamRefInline.ts`（+ 对应 test） |
| server | `apps/server/src/agent/pi-runtime/late-generation-notify.ts`、`apps/server/src/agent/pi-runtime/pi-runtime.client.ts`、`apps/server/src/agent/agent-canvas-tools.service.ts`、`apps/server/src/media/upstream-ref-inline.ts`（+ 对应 test） |
| pi-runtime | `services/pi-runtime/src/app.ts`、`services/pi-runtime/src/session-manager.ts`、`services/pi-runtime/src/notify-coalesce.ts`（+ test） |
| web | `apps/web/src/components/canvas/neoNodeMeta.ts`、`CanvasNodeImage.vue`、`CanvasNodeVideo.vue`、`CanvasNodeAudio.vue`、`CanvasNodeText.vue`、`dock-studio/shared/dockFailureChip.ts`、`pages/CanvasPage.vue`（+ test） |
| docs | 本规格 + `docs/superpowers/plans/2026-12-31-external-media-ref-and-diagnosis-fidelity.md` |

## 6. 测试策略与验收

- shared：`vitest run packages/shared/src/generationDiagnostics.test.ts packages/shared/src/upstreamRefInline.test.ts`
- server：`apps/server/src/media/upstream-ref-inline.test.ts`、`apps/server/src/agent/pi-runtime/late-generation-notify.test.ts`、`apps/server/src/agent/agent-canvas-tools.service.test.ts`
- runtime：`node --import tsx --test services/pi-runtime/src/notify-coalesce.test.ts`
- web：`apps/web` 定向 vitest（`neoNodeMeta` 单测 + 新增静态契约测试）
- 类型：`pnpm --filter @lnkpi/shared exec tsc --noEmit`、`@lnkpi/server`、`@lnkpi/web`
- 文档：`pnpm verify-spec-figures --file <本规格>`

## 7. 风险

1. **请求体变大**：外域参考图内联为 data URL 后单次生成请求体增大（1.33×）。上限 15MB/张沿用既有 `toDataUrl` 约束；超限 fail-open 透传，不新增失败面。
2. **服务端出网依赖**：外链能否内联取决于 CVM 能否访问该域名（本例实测 200）。失败 fail-open，不会比修复前更差。
3. **转存副作用**：`persistRemote` 会在资产库（`UserAsset`）落一条记录（既有行为，按 URL 去重）。可接受，属既有语义。
4. **`providerSnippet` 变长上下文**：终态通报最多 512 字符/条；合并投递时按条累加。相比模型被误译带偏多轮调参，成本可忽略。
5. **http:// 外链**：仍不透传内联（SSRF 校验拒绝），保持旧行为；如遇真实需求另行立项。

## 8. 后续（本包外）

- 存量画布里的外域参考图无需迁移：生成前内联已覆盖（D-8）。
- 如后续希望把「转存」做成画布节点的显式状态（persisted 徽标），复用 `PersistRemoteService` 写回的 `storageTier` 字段即可，不在本单。

## 9. 上线后取证补丁（2026-12-31 晚，生产实测发现）

**发现**：本规格 P1 上线后，在 `lnkpi-api` 容器内用 `hima.auto` 实跑内联，返回 `参考图下载 … 超时（10000ms）`
（T5 FAIL，P1 未真正生效）。根因是**容器出站代理**：生产容器带
`HTTP(S)_PROXY=http://172.17.0.1:17891` + `NODE_USE_ENV_PROXY=1`，该代理隧道对外域不可用
（hima.auto 经代理隧道断开/超时；example.com 也挂到超时），而容器**直连外域正常**
（同一容器内 `undici.Agent` dispatcher 直连 hima.auto：200 / 131ms；example.com / baidu 直连 200）。
P1-① 的 `openDownloadStream`（裸 `fetch`）与 P1-② 的 `httpGet`（`upstreamFetch`）都受同一问题影响。

**修法（复用既有出网降级设施，不新造机制）**：
- `apps/server/src/provider/outbound-fetch.ts`：导出 `loadDirectDispatcher()`；新增
  `fetchMediaWithEgressFallback(url, init, deps)` —— 代理配置存在且目标不在 `NO_PROXY` 时，
  **直连 dispatcher 先试**（首尝试上限 min(timeoutMs, 15s)），失败回落默认出口（代理，完整超时）；
  NO_PROXY 域名/无代理时走默认出口一次（与旧行为一致）。
- `apps/server/src/media/media.service.ts`：`openDownloadStream` 的 remote 分支改走
  `fetchMediaWithEgressFallback(..., { timeoutMs: DOWNLOAD_TIMEOUT_MS })`，保留 `AbortSignal.timeout(180s)`
  覆盖响应头 + body 流。
- `apps/server/src/libs/http/client.ts`：`httpGet` 在代理配置存在且目标不在 `NO_PROXY` 时
  先 `upstreamFetch(url, { dispatcher })` 直连，失败回落 `upstreamFetch(url)`（默认出口）；
  其余情况保持单次 `upstreamFetch(url)` 不变（既有测试与调用面语义不变）。

**判据**（`outbound-fetch.test.ts` / `client.test.ts` / `media.service.test.ts`）：
- 代理存在且非 NO_PROXY：首次调用带直连 `dispatcher`；
- 直连失败（含首尝试超时）→ 回落默认出口一次；
- NO_PROXY 命中：只走默认出口一次、不注入 dispatcher；
- 直连与默认出口均失败：抛默认出口错误（不静默吞掉）；
- `openDownloadStream` 的 180s 超时信号仍能中止挂起下载（信号经 boundedFetch 透传到 fetch）。

**生产复测**：同一容器探针 T5 由 FAIL→PASS（外域参考图内联为 data URL），并新增
`openDownloadStream` 直连下载外域字节断言；api 容器 `translateUpstreamFailure`/`buildNotifyPayload`
断言同前（T1–T4 PASS），runtime pod `notify-coalesce` 断言 R1 PASS / R2 PASS。
