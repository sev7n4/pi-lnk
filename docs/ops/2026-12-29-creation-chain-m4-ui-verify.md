# 剧情七步链路 · M4 生产真实 UI 取证报告（第一轮）

> 日期：2026-12-29 · 分支：`feat/creation-chain-m4-prod-verify`（基线 `d28f5380e`）
> 生产：`http://119.29.173.89:8888`（`deploy-cvm` root@119.29.173.89）· api 镜像 `lnkpi-api:ff45c9d89…`
> 账号：`17279698608`（`cmrn3ghmt000hpi01fdl0gkjp`，`points=61401`）
> 关联：[P3 开闸取证](./2026-12-29-creation-chain-p3-runner-gate-verify.md) · [P3 生产取证](./2026-12-29-creation-chain-p3-prod-verify.md) · [P3 规格](../superpowers/specs/2026-12-28-seven-step-chain-p3-design.md)

---

## 1. 结论摘要

**M4 第一步（真实 UI 建项目 → 选篇幅 → 启动链路）完成，但暴露一个生产致命缺陷。**

| # | 结论 | 等级 |
|---|---|---|
| C1 | ⛔ **「启动剧情七步链路」入口在生产真实 UI 上 100% 不可见** ⇒ 用户永远无法通过 UI 建链 | **P0 · 生产致命** |
| C2 | ✅ C1 已定位到**五环根因链**并修复（web 侧收口，零服务端改动 ⇒ 零 api 部署） | 已修，待部署 |
| C3 | ✅ 既有判据 `CreationChainStrip.entry-gate.test.ts` 是**假绿**（mock 用理想契约 `{data:null}`）⇒ 已改成打在**真实传输形态** `{data:''}` 上 | 已修 |
| C4 | ✅ 链已建成并进入 **D15 等待语义**（`running` / `currentStage=S2` / S2 仍 `pending` / 48 tick 零状态改动） | 已取证 |
| C5 | ✅ `canvas_snapshot_unavailable` 误杀路径在 M4 期间**仍不可达**（生产 `stagedActions` 非空会话数恒为 0） | 已取证 |
| C6 | ⏳ S2→S5 的**发现推进**取证**未完成**（需真实对话产出产物） | 待续 |

---

## 2. 缺陷 C1：启动入口在生产真实 UI 上不可见

### 2.1 现象（生产实时取证）

UI 驱动脚本跑到「打开新建对话框 → 填表 → 创建并进入画布」全部通过，**卡在启动入口**：

```
PASS  P5 已进入画布页并拿到 sessionId
      {"sessionId":"cmy8izza900u4nt01h59lkzcp","href":"http://119.29.173.89:8888/workflow/cmy8izza900u4nt01h59lkzcp"}
FAIL  P6 链路条已渲染且启动入口可见
      {"strip":true,"startBtn":false,"formatSel":false,"retryBtn":false,"options":[],"state":""}
FAIL  P7 篇幅已选 drama_short（短剧）
      {"selected":"no select"}
```

⇒ 链路条**渲染了**，但**没有启动按钮、没有篇幅选择器**。

### 2.2 直接 DOM 证据（不是代码推理）

```
<section class="creation-chain-strip" data-testid="creation-chain-strip">
  <header class="creation-chain-strip__head">
    <span class="creation-chain-strip__brand">创作链路</span>
    <!----><!---->
  </header>
  <!---->
  <ol class="creation-chain-strip__steps"></ol>     ← ⛔ <ol> 存在但**零个 <li>**
  <!----><!---->
</section>
```

⚠️ `<ol>` 存在却为空 ⇒ `v-if="hasChain"` **为真**（Vue 的 `v-if=false` 会渲染成 `<!---->` 注释占位）⇒ 前端把「**无链**」误判成「**有链**」。
⚠️ 而 `stageRows` 恒为 7 项（`STAGE_META` 是 7 条静态数组）⇒ `<ol>` 空 ⇒ `v-for` 求值**抛异常**。

### 2.3 页面 console 实录（决定性）

```
CONSOLE.error TypeError: Cannot read properties of undefined (reading 'find')
    at http://119.29.173.89:8888/assets/CanvasPage-8wBZq-vO.js:586:117345
    at Array.map (<anonymous>)
    at P1.fn (...)
```

⇒ 报错点 = `CreationChainStrip.vue` 的 `stageRows` 计算：
```ts
const fact = chainView.value?.stages.find((s) => s.stageId === meta.stageId)
```
`?.` 只保护 `chainView.value` 为 null/undefined；**不保护 `chainView.value.stages` 为 undefined** ⇒ `''.stages` ⇒ TypeError ⇒ **整个组件渲染中断** ⇒ 启动入口（排在 `<ol>` 之后的模板分支）根本没机会渲染。

### 2.4 五环根因链（每一环都有实测证据）

| # | 环节 | 事实 | 证据 |
|---|---|---|---|
| ① | **服务端** | `GET /api/creation-chains/:sessionId` 无链时 `return null`（`creation-chain.controller.ts:183`）⇒ NestJS 发 **HTTP 200 + `Content-Length: 0`**（**不是** JSON `null`） | `curl -w "size=%{size_download} code=%{http_code}"` ⇒ `size=0 code=200`；响应头 `mime=text/plain` |
| ② | **契约** | web 客户端自己的 API 文档写的是「无链返回 **`null`**」⇒ **服务端交付与客户端契约不一致** | `creation-chain-api.ts:129`（「默认只读：无链返回 `null` 且零写库」） |
| ③ | **axios** | 空 body ⇒ `transformResponse` 的 `data &&` 短路（空串 falsy）⇒ **原样返回 `''`**（不是 `null`） | axios 默认 `transformResponse` |
| ④ | **前端状态** | `chainView.value = ''` ⇒ `hasChain = (chainView.value !== null)` ⇒ **TRUE** ⇒ 误判「有链」 | `CreationChainStrip.vue:104, 179-180` |
| ⑤ | **前端渲染** | `chainView.value?.stages.find(...)` ⇒ `''.stages` = undefined ⇒ **TypeError** ⇒ 渲染中断 ⇒ 启动入口不渲染 | 页面 console 实录 + `<ol>` 空 |

### 2.5 影响面（逐个回代码核实）

| 调用点 | 后果 |
|---|---|
| `CreationChainStrip.vue:180`（`load`） | ⛔ **致命**：链路条崩在只剩标题 ⇒ **启动入口不可见 ⇒ 用户永远无法通过 UI 建链** |
| `CreationChainStrip.vue:224`（`startChain`） | 被 ①~⑤ 挡住，从未可达 |
| `StoriesPage.vue:50` | ✅ 安全：`const view = r.value.data; if (!view) return` ⇒ `''` 是 falsy ⇒ 提前返回（行为正确，故事页不显示链路状态） |

### 2.6 为什么前几轮没发现

前几轮的取证**只测了「已有链」的状态**（S1–S7 阶段行、定位按钮、DOM 门控），
**从未测过「无链 ⇒ 点启动」这条真实用户路径** ⇒ 这正是「真实 UI 驱动」的不可替代之处：
API 探针与 DOM 探针都**从「有链」这一侧**看，永远看不到入口这一侧。

### 2.7 旁证：守候探针独立复现同一契约违反

守候探针（第三方客户端）直连同一端点时也炸：
```
[m4] t=  1 poll error: Unexpected end of JSON input
```
⇒ 与生产 console 里的 TypeError 同源（都源于「空 body ≠ null」）。

---

## 3. 修复与判据

### 3.1 修复（**web 侧单点收口**，零服务端改动 ⇒ 零 api 部署）

`apps/web/src/services/creation-chain-api.ts`：

```ts
export function normalizeChainViewBody(body: unknown): CreationChainView | null {
	if (body === '' || body === undefined || body === null) return null
	return body as CreationChainView
}
```
`get()` 改为 `async`，响应层归一（**唯一收口点**）：`data: normalizeChainViewBody(res.data)`。

**为什么修在 web 而不是 server**：
- 该 controller 的所有端点都返回**裸对象**（不套 `{code,message,data}` 信封）⇒ 要让服务端吐 JSON `null` 得引 `@Res()` 旁路，**破坏 NestJS 标准序列化**；
- web 是**唯一消费者**，且 web 的 API 文档本就声明「无链 = null」⇒ 客户端把「无 body」解释成 null 是**履约**而非将就；
- ⇒ **只改 web ⇒ 只需「Deploy web to CVM」**，不动 api 容器 ⇒ **零容器重建风险**。

⚠️ **刻意不加**「防御性 `?.stages?.find`」：归一后 `chainView.value` 恒为 `null` ⇒ `?.` 会在 `chainView.value` 处短路 ⇒ 该 `?.` **不可达** ⇒ 按「防御性登记若与默认行为等价 ⇒ 它不是防线，是噪音」的纪律**不引入**。

### 3.2 判据（**打在缺陷真实发生的边界**）

| 文件 | 判据 |
|---|---|
| `apps/web/src/services/creation-chain-api.empty-body.test.ts`（新增） | 空串/undefined/null ⇒ null；对象 ⇒ 原样透传；请求 URL 与参数零改动 |
| `apps/web/src/components/workflow/CreationChainStrip.entry-gate.test.ts`（改） | `mockNoChain` 从理想契约 `{data:null}` 改为**真实传输 `{data:''}`**；新增 2 条 M4 回归用例 |
| `apps/web/src/components/workflow/CreationChainStrip.test.ts`（改） | 3 处 `apiGet.mockReset()` 补 `mockResolvedValue({data:null})`（`vi.fn()` 空实现返回 undefined ⇒ 不像真 axios） |

### 3.3 变异自检（判据是否真咬住）

**M-1：把归一函数退化为恒等**（`return body as CreationChainView | null`）

```
× M4 · 纯函数 normalizeChainViewBody > 空串 / undefined / null ⇒ null
× M4 · 空 body 归一 > 空 body（NestJS return null 的真实传输）⇒ 归一为 null
× M4 · 空 body 归一 > undefined body ⇒ 同样归一为 null
× P3-M1 C5 > 有剧情项目 ⇒ 渲染启动按钮 + 篇幅二选一（短剧 / 长剧集，缺省短剧）
× P3-M1 C5 > 点击启动 ⇒ 请求带上选中的 format（长剧集）
× P3-M1 C5 > 点击启动（缺省短剧）⇒ 请求带 format=drama_short
× ⭐ M4 生产取证 > 服务端回 200 + 空 body ⇒ 仍必须渲染启动入口与篇幅选择器
× P3-M1 复审 F6 > 无剧情项目（Story）且无链 ⇒ 整条 strip 不渲染
⇒ Test Files 2 failed | Tests 8 failed | 7 passed
```

⭐ **关键收获**：变异后**既有**的 C5 / F6 用例也一并转红 ⇒ 说明「把 mock 改成真实传输形态」这一步
**把两条既有假绿判据一并变成了真判据**（这正是本仓纪律「判据与实现不一致＝假绿 ⇒ 改判据必须同步改测试」的价值）。

**M-1 报错与生产 console 逐字一致**：
```
TypeError: Cannot read properties of undefined (reading 'find')
 ❯ src/components/workflow/CreationChainStrip.vue:130:35
```
⇒ 单元测试层面复现了生产现场的同一个异常 ⇒ 判据打在了缺陷真实发生的代码路径上。

### 3.4 测试与类型面

```
✓ src/services/creation-chain-api.empty-body.test.ts (6 tests)
✓ src/components/workflow/CreationChainStrip.entry-gate.test.ts (11 tests)
✓ src/components/workflow/CreationChainStrip.test.ts (18 tests)
✓ src/components/workflow/CreationChainStrip.interaction.test.ts (11 tests)
Test Files  4 passed (4)   Tests  46 passed (46)
```

**类型面（vitest 只转译不类型检查 ⇒ 必须补 `tsc --noEmit`）**：
主仓基线 281 行 / worktree 281 行 ⇒ **逐条 diff 为空** ✓（含新增测试文件，零新增 TS 错误）。

---

## 4. 守候探针与 D15 等待语义（生产实时）

守候探针 `scripts/prod-creation-chain-m4-monitor.mjs`（5s 一轮，落盘 JSONL）：
链状态（API）+ 链/阶段行（DB）+ **画布文本节点普查**（与发现器同口径）+ **暂存区计数**。

建链后的稳定读数（48 个 tick，逐毫秒零跃迁）：
```
[m4] t=  2 running cur=S2 | S1:done S2:pending S3:pending S4:pending S5:pending S6:pending S7:pending | canvasText=1 stagedSessions=0
...
[m4] t=48 running cur=S2 | S1:done S2:pending S3:pending S4:pending S5:pending S6:pending S7:pending | canvasText=1 stagedSessions=0
```

⇒ **D15 等待语义在生产实时成立**：链仍 `running`、S2 仍 `pending`、**零状态改动**（无跃迁）。
⇒ **D16 建链即完成**成立：S1 = `done`（锚点 = Story 行）、`currentStage='S2'`、其余 6 阶段 `pending`。
⇒ **D15b 上界**已在 P3-M3 单独取证（1800.283 s ⇒ `stage_artifact_timeout`），本轮不重复。

### 4.1 建链后的「有链态」DOM（对照证据）

```
PASS  D1 strip 渲染
      {"head":"创作链路 链路进行中 · 当前 S2 · 已完成 1/7"}
PASS  D2 strip 内出现 7 个阶段行
      {"stepCount":7,"statuses":["S1:done","S2:pending","S3:pending","S4:pending","S5:pending","S6:pending","S7:pending"]}
```
⇒ **前端在「有链」时一切正常** ⇒ C1 缺陷**只在「无链」路径**（与根因链 ①~⑤ 完全自洽）。

---

## 5. `canvas_snapshot_unavailable` 在线监测（D15 待裁决项 5）

M4 期间守候探针每轮查生产库 `Session.stagedActions IS NOT NULL` 的行数：**恒为 0**。

⇒ 三条独立取证合成「该误杀路径在短剧创作链路里**不可达**」：
1. 生产库暂存区**恒空**（M4 全程实测）；
2. 前端 `apps/web/src` **零** `stage: true`、无「暂存·应用」按钮（用户手编走 `PATCH /sessions/:id/canvas` 直落库）；
3. **模型侧画布写工具不暴露 `stage` 参数** ⇒ 模型也开不了暂存。

⇒ 按用户裁决：**M4 期间监测、不改代码**；命中即提级为必修。

---

## 6. 生产副作用登记（不隐瞒）

| 项 | 结果 |
|---|---|
| 新增 Story | `cmy8izzam00u6nt01mxh7vibo`「M4-UI-七步链路生产取证-20261229」（3 集） |
| 新增 Session | `cmy8izza900u4nt01h59lkzcp` |
| 新增 CreationChain | `cmy8j87zp00urnt01y9qgkavb`（`drama_short`，`planDigest=f5d195cf548d`，`storyId` 已写入） |
| 新增 CreationChainStage | 7 行（S1 done + S2–S7 pending） |
| 既有业务数据 | **零删改** |
| api / vt-worker 容器 | **未动**（本轮无部署） |
| `.env` | **未动** |

---

## 7. 未取证项（如实登记，不得含糊）

1. ⏳ **S2→S5 的发现推进**未取证（需真实对话产出 `全剧大纲 · <剧名>` / `EPnn 梗概 · <剧名>` / `EPnn 剧本 · <剧名>` 节点）—— **本轮第一轮只做到「链建成 + 等待态」**。
2. ⏳ **S4 冻结硬门**未取证（需 agent 发 `intent:'script_freeze'` 提问 + 用户在对话里回答含 `plan_confirm:['execute']` ⇒ 点「确认硬门」按钮不够）。
3. ⏳ **S5 机检**未取证（需 `data.storyboard` 机检输入落库）。
4. ⏳ **S6 判死 `missing_stage_directive`** 未取证（预期行为，见下）。
5. ⏳ `drama_long` 篇幅档未在生产落库；`resolveChainLength` 旧链回落未取证（生产无旧链）。
6. ⏳ 等待上界的**计时基准 = 链级 `updatedAt`** 生产未单独取证（该例中 stage 级与链级两个候选量都 > 30min ⇒ 无法区分，仅 shared 单测 + 变异背书）。

---

## 8. 已知缺口：S6 / S7 生产零可达（用户已裁决）

代码核实（非推测）：
- `packages/shared/src/creationChainDiscovery.ts:179-180` ⇒ **S1 / S6 / S7 一律 `not_discoverable`** ⇒ 必判死 `missing_stage_directive`；
- `setStageDirective` 全仓**非测试命中仅定义本身**（`creation-chain.service.ts:189`）⇒ **零生产调用方** ⇒ 没有阶段执行器。

⇒ **「S1→S7 全链路」不可达**，M4 取证上限 = **S1→S5**。
⇒ 用户已裁决：**M4 收窄为 S1→S5**；S6/S7 执行器**另立 P3-B**；P3 规格 AC-9 与 §1 的表述已同步收窄（本 PR 内，**未改上位规格**）。

---

## 9. 复现命令

```bash
# 0) 环境
export LNKPI_BASE_URL=http://119.29.173.89:8888
export LNKPI_JWT_SUB=cmrn3ghmt000hpi01fdl0gkjp

# 1) 建项目 + 选篇幅 + 启动链路（真实 UI；P6 会在修复部署前 FAIL）
node scripts/prod-creation-chain-m4-ui-driver.mjs --title "M4-UI-七步链路生产取证-20261229" --episodes 3

# 2) 缺陷取证（DOM + console + 网络清单）
node scripts/prod-creation-chain-m4-strip-diagnose.mjs --session-id cmy8izza900u4nt01h59lkzcp

# 3) 守候探针（可与 1 并行；自发现模式先起）
node scripts/prod-creation-chain-m4-monitor.mjs --expect-title M4 --minutes 240 --interval-sec 5

# 4) 判据与变异自检
cd apps/web && NODE_OPTIONS= ./node_modules/.bin/vitest run \
  src/services/creation-chain-api.empty-body.test.ts \
  src/components/workflow/CreationChainStrip.entry-gate.test.ts \
  src/components/workflow/CreationChainStrip.test.ts \
  src/components/workflow/CreationChainStrip.interaction.test.ts
# 变异：把 normalizeChainViewBody 改成恒等 ⇒ 8 failed（见 §3.3）
```

---

## 10. 审视入口（给用户）

| 用途 | 链接 / 命令 |
|---|---|
| 画布会话 | `http://119.29.173.89:8888/workflow/cmy8izza900u4nt01h59lkzcp` |
| SSE 对话流 | `http://119.29.173.89:8888/api/agent/runs/events?sessionId=cmy8izza900u4nt01h59lkzcp&threadId=cmy8izza900u4nt01h59lkzcp` |
| SSE 鉴权 | `AuthGuard` **只读 `Authorization: Bearer` 头**（不支持 query token）⇒ 用 `curl -N -H "Authorization: Bearer <token>"` 或浏览器扩展注入头 |
| 守候探针时间线 | `/tmp/lnkpi-m4-monitor-cmy8izza900u4nt01h59lkzcp.jsonl` |
| UI 驱动结果 | `/tmp/lnkpi-m4-ui-driver-result.json` |

⚠️ 本轮**不做清理**（用户明确要求）：上述 Story / Session / Chain / 7 阶段行**保留在生产**。
