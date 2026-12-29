# 剧情七步链路 · M4 生产真实 UI 取证报告（第一轮 + 第二/三轮追加）

> 日期：2026-12-29 · 分支：`feat/creation-chain-m4-prod-verify`（基线 `d28f5380e`）
> 生产：`http://119.29.173.89:8888`（`deploy-cvm` root@119.29.173.89）· api 镜像 `lnkpi-api:ff45c9d89…`
> 账号：`17279698608`（`cmrn3ghmt000hpi01fdl0gkjp`，`points=61401`）
> 关联：[P3 开闸取证](./2026-12-29-creation-chain-p3-runner-gate-verify.md) · [P3 生产取证](./2026-12-29-creation-chain-p3-prod-verify.md) · [P3 规格](../superpowers/specs/2026-12-28-seven-step-chain-p3-design.md)

---

## 1. 结论摘要

**M4 第一步（真实 UI 建项目 → 选篇幅 → 启动链路）完成，但暴露一个生产致命缺陷。
第二/三轮追加（同一分支、同一账号）：真实对话 + 真实作答 + 真实产物落画布 ⇒
既拿到了 M4 的核心正向证据，又击穿了另外两个 P0 级生产缺陷。**

| # | 结论 | 等级 |
|---|---|---|
| C1 | ⛔ **「启动剧情七步链路」入口在生产真实 UI 上 100% 不可见** ⇒ 用户永远无法通过 UI 建链 | **P0 · 生产致命** |
| C2 | ✅ C1 已定位到**五环根因链**并修复（web 侧收口，零服务端改动 ⇒ 零 api 部署） | 已修，待部署 |
| C3 | ✅ 既有判据 `CreationChainStrip.entry-gate.test.ts` 是**假绿**（mock 用理想契约 `{data:null}`）⇒ 已改成打在**真实传输形态** `{data:''}` 上 | 已修 |
| C4 | ✅ 链已建成并进入 **D15 等待语义**（`running` / `currentStage=S2` / S2 仍 `pending` / 48 tick 零状态改动） | 已取证 |
| C5 | ✅ `canvas_snapshot_unavailable` 误杀路径在 M4 期间**仍不可达**（生产 `stagedActions` 非空会话数恒为 0） | 已取证 |
| **C7** | ✅ **M4 核心正向命题成立（生产实证）**：`全剧大纲` / `EPnn 梗概` 产物落画布后，**runner 5s tick 自动发现并推进 S2→S3→S4**（DB 阶段行 `S2:done`（锚点=大纲节点 id）/`S3:done`/`S4:pending(script_freeze_required)`） | **已取证（核心）** |
| **C8** | ⛔ **D15b「30 分钟等待上界」在真实交互节奏下过短** ⇒ 链在用户产出产物**之前**落终态 `needs_repair`；且 `needs_repair` **无任何用户可用救回路径**（唯一重入端点会转 autoRerun 执行器路径 ⇒ 二次判死）⇒ **第一轮那条链永久死在 S2，尽管产物随后全部落地** | **P0 · 生产致命** |
| **C9** | ⛔ **S4 冻结存在「写路径先锁 vs 发现路径强制再投影」的必然冲突** ⇒ skill 规定的行为（确认后第一件事写定稿）**必然**让发现路径投影失败 ⇒ S4 判死 `script_freeze_projection_failed` ⇒ **S4 在生产上不可达 `done`** | **P0 · 生产致命** |
| C6 | ⏳ **S5 机检**与 **S6 判死 `missing_stage_directive`** 仍未取证（前者被 C9 挡住，后者受 S6 零执行器限制） | 待续 |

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
| 新增 Story | `cmy8izzam00u6nt01mxh7vibo`「M4-UI-七步链路生产取证-20261229」（3 集）· `cmy8kmmcf01sunt01jg6lkaxd`「M4-P2-七步链路自动推进取证-20261229」（3 集） |
| 新增 Session | `cmy8izza900u4nt01h59lkzcp` · `cmy8kmmc901ssnt01vphmqb9t` |
| 新增 CreationChain | `cmy8j87zp00urnt01y9qgkavb`（第一轮，**终态 `needs_repair` / S2 `stage_artifact_timeout`**）· `cmy8kmpl601svnt011pwoj16t`（第二轮，**终态 `needs_repair` / S4 `script_freeze_projection_failed`**） |
| 新增 CreationChainStage | 7 行 ×2（第二轮 S1–S3 = `done`、S4–S7 = `pending`） |
| 新增画布节点 | 第二轮 8 个 text 节点（原创定位 / 全剧大纲 / EP01-03 梗概 / EP01-03 剧本）+ 1 个 `digest-canvas` 汇总节点 |
| **被冻结的 Story** | 第二轮 `cmy8kmmcf01sunt01jg6lkaxd`：`contentHash=e56035b650a8` / `lockedVersion=1` / `lockedAt=10:41:16Z`（**写路径自动锁定**，用户未手动操作） |
| 积分消耗 | 两轮真实对话合计约 **-2 积分**（余额 61401 → 61399） |
| 既有业务数据 | **零删改** |
| api / vt-worker 容器 | **未动**（本轮无部署） |
| `.env` | **未动** |
| 生产部署 | **无**（PR #1181 未合并未部署；本轮只取证） |

---

## 7. 未取证项（如实登记，不得含糊）

1. ✅ **S2→S4 的发现推进已取证**（第二轮链：S2/S3 由 runner tick 自动发现并标 `done`，锚点 = 真实画布节点 id；见 §11）。
2. ⛔ **S4 标 `done` 在生产上不可达** ⇒ **S5 机检未取证**（被 §12.2 的投影冲突挡住；且 `data.storyboard` 机检输入尚无生产来源）。
3. ⏳ **S6 判死 `missing_stage_directive`** 未取证（预期行为，见 §8；S6 零执行器 ⇒ 需 S5 先走通才能触达）。
4. ⏳ `drama_long` 篇幅档未在生产落库；`resolveChainLength` 旧链回落未取证（生产无旧链）。
5. ✅ **等待上界的计时基准 = 链级 `updatedAt` 已生产取证**（第一轮链 `updatedAt − createdAt = 30.02 分钟` ⇒ 精确命中上界，且 `stageArtifactWaitTimedOut` 只读 `facts.chainUpdatedAtMs` ⇒ 排除 stage 级候选量）。
6. ⏳ **`drama_short` 的 `length.episodeChars` / `episodeDurationSec` 在 S3 产出上是否被机检**未取证（当前只核验集数）。
7. ⏳ ask_user 选项 `value` 为**字母**（`B/A/A/1`）时模型侧如何消歧 —— 观察项，本轮产出正确但未系统取证。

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

# ── 第二/三轮追加（真实对话 + 真实作答 + 自动推进取证）──
# 5) 真实 UI 建新项目（生产按钮不渲染 ⇒ --start-via-api 用按钮同一条请求建链）
node scripts/prod-creation-chain-m4-ui-driver.mjs \
  --title "M4-P2-七步链路自动推进取证-20261229" --episodes 3 --start-via-api
# 6) 守候探针（并行）
node scripts/prod-creation-chain-m4-monitor.mjs --session-id <sid> --minutes 40 --interval-sec 5
# 7) 真实对话 + 活门内真实点选作答 + 观察自动推进（后台）
node scripts/prod-creation-chain-m4-answer.mjs --session-id <sid> \
  --send "用短剧创作技能做一个短剧：剧名《…》，3 集，按标准创作流程走。" --max-minutes 16
# 8) 硬门确认（S4）⇒ 观察投影结果（见 §12.2 判死）
#    POST /api/creation-chains/:chainId/confirm  body {"stageId":"S4"}
```

---

## 10. 审视入口（给用户）

### 10.1 第一轮链（**终态 `needs_repair` / S2 `stage_artifact_timeout`** ⇒ C8 的现场）

| 用途 | 链接 / 命令 |
|---|---|
| 画布会话 | `http://119.29.173.89:8888/workflow/cmy8izza900u4nt01h59lkzcp` |
| SSE 对话流 | `http://119.29.173.89:8888/api/agent/runs/events?sessionId=cmy8izza900u4nt01h59lkzcp&threadId=cmy8izza900u4nt01h59lkzcp` |
| 守候探针时间线 | `/tmp/lnkpi-m4-monitor-cmy8izza900u4nt01h59lkzcp.jsonl` |

### 10.2 第二轮链（**S1→S3 自动推进成功 ⇒ C7 的现场**；S4 终态 `script_freeze_projection_failed` ⇒ C9 的现场）

| 用途 | 链接 / 命令 |
|---|---|
| 画布会话 | `http://119.29.173.89:8888/workflow/cmy8kmmc901ssnt01vphmqb9t` |
| SSE 对话流 | `http://119.29.173.89:8888/api/agent/runs/events?sessionId=cmy8kmmc901ssnt01vphmqb9t&threadId=cmy8kmmc901ssnt01vphmqb9t` |
| 守候探针时间线 | `/tmp/lnkpi-m4-monitor-cmy8kmmc901ssnt01vphmqb9t.jsonl` |
| 作答脚本时间线 | `/tmp/lnkpi-m4-answer-cmy8kmmc901ssnt01vphmqb9t.jsonl` |

### 10.3 通用

| 用途 | 说明 |
|---|---|
| SSE 鉴权 | `AuthGuard` **只读 `Authorization: Bearer` 头**（不支持 query token）⇒ 用 `curl -N -H "Authorization: Bearer <token>"` 或浏览器扩展注入头 |
| UI 驱动结果 | `/tmp/lnkpi-m4-ui-driver-result.json` |
| 链 view 端点 | `GET /api/creation-chains/:sessionId` ⇒ **裸对象**（不套 `{code,data}` 信封）⇒ 脚本读它要用 raw 口径 |

⚠️ 本轮**不做清理**（用户明确要求）：上述 Story / Session / Chain / 7 阶段行 / 画布节点**全部保留在生产**。

---

## 11. 第二/三轮追加：真实对话 → 真实作答 → 产物落画布 → **runner 自动推进**（M4 核心命题）

> 追加时间：2026-12-29 10:20–10:45Z（同一分支、同一账号、同一生产环境）

### 11.1 第一轮为什么必须换脚本：ask_user 门只有 **120 秒**

生产取证（第一轮链 `cmy8j87zp00urnt01y9qgkavb`）：

| 事实 | 取值 | 来源 |
|---|---|---|
| 门超时 | `timeoutMs = 120000` | 账本 `waiting_user{status:'waiting',toolName:'ask_user',timeoutMs:120000}` |
| 门到期 | `10:18:01Z`（`expiresAt=1798539481770`） | 服务端 `PendingInterruption` / thread state |
| 回合收束 | `10:19:32Z`（assistant 消息落库） | `AgentMessage.createdAt` |
| 门终态 | `reason = "timeout"` | 账本 `waiting_user{status:'resolved',reason:'timeout'}` |
| 结果 | **画布零产物**（只有种子节点 `text-1`） | `GET /api/sessions/:id` |

⇒ agent 收到消息后约 41 秒发问，门只再活 **120 秒** ⇒ **人工读完 4 道题并点完，根本来不及** ⇒ 第一轮必然超时。

⇒ 新脚本 `scripts/prod-creation-chain-m4-answer.mjs`（本 PR 新增）把「发问 → 作答」压进自动化窗口：
1. 真实 UI 发消息（点 `.agent-fab` 开面板 → 点 composer → native setter 写文本 → **真实回车**）；
2. **1s 轮询服务端权威门状态**（`GET /api/agent/threads/:id/state` 的 `interruption.status`）；
3. 检测到 `pending` ⇒ **页面真实 DOM click** 逐题点第一个 `.ask-chip`（推荐项在 `options[0]`；选择器排除 `.ask-chip-other`）；
   —— 依据 `AskUserCard.vue`：多题卡**点选即推进到下一未答题**（`advanceToNextUnanswered`），**答满自动提交**（`answeredCount === questions.length` ⇒ `doSubmit`）；
4. 用 CDP `Network` 事件证明 `POST /answers` **真发出**（非 API 直调）。

### 11.2 真实作答证据（CDP `Network.requestWillBeSent` 抓包原文）

```json
{"url":"http://119.29.173.89:8888/api/agent/sessions/cmy8kmmc901ssnt01vphmqb9t/answers",
 "method":"POST",
 "body":"{\"threadId\":\"cmy8kmmc901ssnt01vphmqb9t\",\"callId\":\"call_0cd384b99f1040c2bc9ff301\",
          \"answers\":{\"genre\":[\"B\"],\"format\":[\"A\"],\"platform\":[\"A\"],\"creative\":[\"1\"]}}"}
```

⚠️ 载荷里是**字母**（`B/A/A/1`）而不是中文语义 ⇒ 因为前端提交的是 `opt.value`（`AskUserCard.vue` 的 `pick()`），而**这一轮 agent 把选项 value 写成了 A/B/C/D** ⇒ 语义靠模型侧上下文自解。⇒ 记录为观察项（非缺陷）。

### 11.3 第二轮链的产物 → 阶段跃迁（时间戳均为生产实测，已用 `date` 换算）

| 时刻(UTC) | 事件 | 证据 |
|---|---|---|
| `10:36:30Z` | 建链（S1 即完成，cur=S2） | `CreationChain.createdAt=1798540590858` |
| `10:37:53Z` | 四题门 answered | `PendingInterruption.status='answered'` |
| `10:38:32Z` | 定位定稿门 answered（`confirm_positioning=['confirmed']`） | 同上 |
| `10:38:51Z` | **`全剧大纲 · M4-P2-…` 节点落地**（`text-1798540731673-18`，1276 字） | 节点 id 内嵌创建时刻 |
| `10:38:51Z` | ⚡ **S2 自动标 done**（锚点 = 该大纲节点 id，hash `649c8cfd98a0`） | `CreationChainStage.updatedAt=1798540731739` |
| `10:39:03Z` | `EP01/EP02/EP03 梗概 · M4-P2-…` 三节点落地 | 节点 id 内嵌时刻 |
| `10:39:06Z` | ⚡ **S3 自动标 done**（多节点，hash `97d21c12ec9f`） | `CreationChainStage.updatedAt=1798540746729` |
| `10:39:11Z` | ⚡ **S4 硬门交回**：`detail='script_freeze_required'`，链 `awaiting_user` | `CreationChainStage.updatedAt=1798540751724` |
| `10:39:35Z` | `EP01/EP02/EP03 剧本 · M4-P2-…` 三节点落地（草稿正文 204/257/246 字） | 节点 id 内嵌时刻 |
| `10:40:48Z` | agent 发**冻结提案**（`kind='propose_plan'`，`intent:'script_freeze'`，`id='plan_confirm'`） | `PendingInterruption` |
| `10:40:48Z` | 冻结门 answered（`answers={'plan_confirm':['execute']}`，**无 `__note`**） | 同上 |
| `10:41:16Z` | **写路径锁定 Story**（`contentHash=e56035b650a8`，`lockedVersion=1`） | `Story.lockedAt=1798540876251` |
| `10:42:51Z` | ⛔ **S4 判死** `script_freeze_projection_failed` | `CreationChainStage.detail` |

⭐ **M4 核心命题成立**：产物落画布后 **runner 5s tick 自动发现并推进**（S2 落地与标 done 同秒；S3 落地后 ~3s 标 done）。
⇒ 「画布发现器」这条路径在生产上**是通的**；问题全在 §12 的两个缺陷上。

### 11.4 生产 DB 阶段行（第二轮链 `cmy8kmpl601svnt011pwoj16t`，权威）

```json
{"stageId":"S1","status":"done","artifactNodeId":"story_row","artifactHash":"8486949089fd","confirmed":1,"detail":null}
{"stageId":"S2","status":"done","artifactNodeId":"text-1798540731673-18","artifactHash":"649c8cfd98a0","confirmed":1,"detail":null}
{"stageId":"S3","status":"done","artifactNodeId":null,"artifactHash":"97d21c12ec9f","confirmed":1,"detail":null}
{"stageId":"S4","status":"pending","detail":"script_freeze_projection_failed","confirmed":0}
{"stageId":"S5","status":"pending","detail":null}
{"stageId":"S6","status":"pending","detail":null}
{"stageId":"S7","status":"pending","detail":null}
```

⚠️ **S3 的 `artifactNodeId` 为 null**（多节点走 `artifactNodeIds` 列，API view 未透出该列）⇒ 观察项：链 view 不下发多节点锚点集。

---

## 12. 新增两个 P0 生产缺陷（**待用户裁决，本 PR 不改语义**）

### 12.1 ⛔ C8：等待上界（30 分钟）短于真实交互周期，且 `needs_repair` 无救回路径

**实证（第一轮链 `cmy8j87zp00urnt01y9qgkavb`）**：

| 时刻(UTC) | 事实 | 来源 |
|---|---|---|
| `09:57:15Z` | 建链 | `CreationChain.createdAt=1798538235253` |
| `10:27:16Z` | ⛔ 判死：`S2.detail='stage_artifact_timeout'`，链 `needs_repair` | `CreationChain.updatedAt=1798540036676` |
| `10:27:21.501Z` | 守候探针读到 `needs_repair`（5 秒内） | `/tmp/lnkpi-m4-monitor-…jsonl` |
| `10:29:03Z` | `原创定位 · …` 落地 | 节点 id |
| `10:29:59Z` | **`全剧大纲 · …`（S2 锚点）落地** | 节点 id |
| `10:30:24Z`–`10:30:37Z` | **`EP01/02/03 梗概 · …`（S3 锚点）落地** | 节点 id |
| `10:45:36Z` | 探针最后一轮**仍是 `needs_repair`**（产物落地后 **15 分钟**链未恢复） | JSONL 末行 |

⇒ 判死时刻 − 建链时刻 = **30.02 分钟**，精确命中上界 ⇒ **不是偶发，是上界到期**。

**代码事实（回代码核实）**：

- `packages/shared/src/creationChain.ts:108` ⇒ `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS = 30 * 60 * 1000`（注释写明「数值 = **用户裁决**（30 分钟）」）；
- `packages/shared/src/creationChainStep.ts:66-71` ⇒ 计时基准 = **链级 `CreationChain.updatedAt`**；等待态零写库 ⇒ 计时稳定；
- `packages/shared/src/creationChainStep.ts:88` ⇒ `facts.state === 'needs_repair'` ⇒ **直接 `noop`** ⇒ **判死后永久不再推进**（哪怕产物随后全部落地）；
- **无用户可用救回路径**：`CHAIN_REENTRY_PRECONDITIONS = ['impact_reconfirmed']`（`creationChain.ts:112`）⇒ 唯一能改状态的端点是 `POST /api/creation-chains/:id/impact/confirm` ⇒ 但它把阶段标 `stale`（`creation-chain.service.ts:322-333`）⇒ `decideChainStep` 对 stale 非硬门阶段返回 `autoRerun`（`creationChainStep.ts:103-118`）⇒ 走**执行器**路径 ⇒ 而 `setStageDirective` **零生产调用方** ⇒ 必判死 `missing_stage_directive`。

⇒ **净效果**：真实用户从建链到产出 S2 产物需要经历「ask_user 120s 门 + 约 4 分钟回合」的往返，**单阶段就可能超过 30 分钟** ⇒ 链会在用户还在正常交互时就落终态，且**无法救回**。

> ⛔ **本 PR 不擅自改**：上界数值（30 分钟）与「`needs_repair` 是否允许回到发现路径」都属**交付语义**，须用户裁决（候选：① 上界改为「按阶段/按交互次数」而非固定 30 分钟；② `needs_repair` 允许「产物已就位时自愈回 running」；③ 给 `needs_repair` 一条**保持发现路径**的重入端点，不走 `stale`→autoRerun）。

### 12.2 ⛔ C9：S4 冻结「写路径先锁 vs 发现路径强制再投影」的**必然**冲突

**skill 规定的顺序**（`skills/drama-script-writing/SKILL.md:117-120`）：

> 步骤 7：**用 `propose_plan` 显式传 `intent:"script_freeze"` 征确认**；**用户回复 `execute` 且未附修改意见**，才用 `set_node_text` 把定稿全文写入（**确认后的第一份正文写入即冻结锚**，服务端自动投影 `Story.contentHash / lockedAt / lockedVersion`）。

**两条投影路径（都在生产）**：

| 路径 | 位置 | 行为 |
|---|---|---|
| 写路径 | `apps/server/src/agent/agent-canvas-tools.service.ts:5269` | `set_node_text` 落库时投影 ⇒ **锁 Story**（`lockedVersion=1`） |
| 发现路径 | `apps/server/src/agent/creation-chain.service.ts:834` | S4 标 done 时**强制再投影一次** ⇒ `false` 即抛 `ChainFreezeProjectionError` ⇒ 事务回滚 ⇒ `markRepair('script_freeze_projection_failed')` |

**冲突点**：`ScriptFreezeProjectionService.projectOnTextWrite` 内 `if (story.lockedVersion !== null) return false`（`script-freeze-projection.service.ts:93`）⇒ **写路径已锁 ⇒ 发现路径投影必 false ⇒ 必判死**。

**实证**：写路径 `lockedAt=10:41:16Z`（早于我 10:42:51Z 调 `POST /confirm`）⇒ `POST /confirm` 把链拉回 `running` 后**下一 tick 立刻** `needs_repair`，`S4.detail='script_freeze_projection_failed'`。

⚠️ **代码注释与实现自相矛盾**（`creation-chain.service.ts:829-831`）：

> 「`projectOnTextWrite` 内部 `if (story.lockedVersion !== null) return false` ⇒ **只投影一次** ⇒ 不投影会把冻结时点漂移到『用户事后改稿时』」

⇒ 作者知道「只投影一次」，但实现是「**强制再投影 + false 即抛错判死**」⇒ 「只投影一次」的语义被写成了「**只许我投影，别人锁过我就死**」。
⇒ 而 skill 规定的行为（确认后**第一件事**就是写定稿）**必然**先触发写路径 ⇒ ⇒ **S4 在生产上不可达 `done`**（不是偶发竞态）。

> ⛔ **本 PR 不擅自改**：修法候选（① 投影**幂等化**：已锁且 `contentHash` 与本次锚点一致 ⇒ 视为成功，不再抛错；② 发现路径发现「Story 已由写路径锁」⇒ 只**校验** hash 一致性，不重复投影；③ 冻结唯一 producer 收敛到写路径，发现路径只核验）。三者对「冻结锚语义」的影响不同 ⇒ 须用户裁决。

### 12.3 ⛔ 附带取证：链 view **不下发 `detail`/reason**

探针读到的 S2 `detail` 恒为 `null`，而 DB 里是 `stage_artifact_timeout` ⇒ **`GET /api/creation-chains/:id` 不透出阶段 detail** ⇒ 用户在页面上只会看到「需修复」三字，**看不到原因**（与 §7 的既有登记一致，本轮再次实测）。

---
