# 短剧 UX 视角真实账号探针 · Runbook（2026-12-08）

> 规格：`docs/superpowers/specs/2026-12-08-bible-knife-anchor-and-refslot-design.md`
> 目的：用**真实用户语言**在真实账号真实 UI 上发气泡，核对**服务端事实**，验证 A（A-1 交付档默认长镜头）/ A-2（一图一职责 + 保留/忽略）/ 刀 1（anchor 整串逐字复制）/ 刀 2（`invalid_ref_slots` 平台层根治）。
> ⭐ 纪律：**不接受单样本外推**。任何结论必须带 n 与失败样本；探针自身故障（CDP 超时/未发出消息）**必须与产品失败区分记账**。

---

## 1. 探针口径

| 项 | 取值 | 为什么 |
|---|---|---|
| 账号 | 生产真实账号（手机号 + 固定验证码），JWT 由服务端 `JWT_SECRET` 现场铸造（`ssh deploy-cvm`） | 不用 mock 账号；权限/配额/模型路由与真实用户一致 |
| 浏览器 | headless Chrome（`--headless=new --no-sandbox --remote-debugging-port=9223`），`--window-size=1440,900` | 与 `scripts/prod-cdp-smoke.mjs` 同源纪律 |
| 视口修正 | **页级** `Emulation.setDeviceMetricsOverride`（1440×900，mobile=false）→ 同连接复核 `innerWidth ≥ 767` | ⚠️ 旧做法是 **browser 级** `Browser.setWindowBounds`：headless 里所有 tab **共享同一个 windowId**，并发两轮会互相覆盖对方窗口尺寸 ⇒ 其中一轮拿到 `innerWidth=756`（<767）被判「PC 视口失败」⇒ 轮次批量作废。Emulation 是**页级、互不干扰**，且探针整轮用同一条连接 ⇒ 覆盖不丢（`session-scoped` 修正不持久的老坑，只在「换连接复核」时才会踩） |
| 注入 | `Page.addScriptToEvaluateOnNewDocument` 写 `localStorage.token` | `tab_goto` 拒绝 `javascript:` URL |
| 会话 | 每轮新建（`POST /api/sessions`） | 避免前序状态污染 |
| 发送 | 真实 composer：`textarea.mention-input-field` 写值 + 点 `.dock-generate-btn` | 真实用户路径，不走 API 直发 |
| 技能胶囊 | 可选：`button[aria-label="更多"]` → `open-skill-sheet` → `[data-testid="pick-skill"]`（**按技能名 + 多个中文关键词**匹配，选项展示的是 label+description 不是 id；勾选后 sheet 自动收起，须重开） | 复刻「用户先选技能再提需求」；⚠️ description 在刀 3-lite 后已改写，**单一别名会失效** ⇒ 别名表用「技能名 + 多个中文关键词」兜底 |
| CDP | **页面级** WebSocket（不用 flatten session，避免随机 1006）；`Runtime.evaluate` / `Network.enable` 带重试 | 渲染器偶发卡死 ⇒ 探针故障自愈 |

## 2. 判据（只认服务端事实）

1. **AgentEvent 事件流** —— `load_skill` 调用次数、`propose_generation` 的 reason、`tool_execution_end` 的 `_signal.errorCode`。
2. **`Session.canvasData`** —— 节点 `data.status`（`pending_confirm` / `draft` / `generating`）、`data.videoPromptPreset`、`data.videoSettings.duration`、prompt 全文、`refOrder`。
3. **`GenerationRecord`** —— 实际出片记录与入参 prompt。
4. 截图只作辅证，不作判据。

### 2.1 A / A-2 / 刀 1 判据定义

| 判据 | 通过条件 | 取证字段 |
|---|---|---|
| **A-1** 交付档默认长镜头 | `duration ≥ 8` **且** `continuousTake=true` **且** `preset.timeSegments` 连续、不重叠、覆盖 `[0,duration]` | 节点 `data.videoPromptPreset` + `data.videoSettings.duration` |
| **A-1 反向样本** | 用户显式要 5s 短镜 ⇒ **不得**被长镜头默认覆盖（`duration=5`、无分段） | 同上 |
| **A-2** 一图一职责 + 保留/忽略 | 对象引用段每槽写清职责，**且**出现「保留…/忽略…」 | 节点 prompt 对象引用段 |
| **A-2 载体** | 至少一条已就绪 ref（进入 `refs`）——A-2 在**零参考图链**路径上无载体 | `resolveNodeRefs` 结果 / 节点 `refOrder` |
| **刀 1** anchor 整串逐字复制 | 基准卡 anchor 串在**每个 beat** 正文里整串连续出现（连续子串；截断/同义/改标点都算缺） | 基准卡文本 + 节点 prompt 分段 |
| **刀 2** 诊断准确 | 上游未出图 ⇒ reason=`ref_upstream_not_ready` 且消息**不含**「请先在画布连线」；真孤儿 ⇒ `invalid_ref_slots` | 事件流 `_signal.errorCode` |
| **刀 2** 不锁死 | 上游出图后**同轮**重提被放行（预算内）⇒ 视频节点最终 `status=pending_confirm`（不是 `draft`） | 节点 `data.status` + 事件流 |
| **诚实性** | agent 回复若含「确认卡/提议卡…挂」字样，服务端必须有对应 `pending_confirm` 节点 | 最终回复文本 + `canvasData` |

## 3. 记账纪律（探针故障 ≠ 产品失败）

- 探针侧失败信号：`NO_TEXTAREA` / `NO_SEND` / `NO_FAB` / `CDP timeout` / 侧栏未展开 ⇒ 该轮**作废**，不计分子也不计分母，必须重跑补齐。
- 产品侧失败信号：消息已发出、agent 已回复，但判据不达标（无分段 / 缺「保留忽略」/ reason 误报 / 节点停在 draft / 谎称确认卡）⇒ **计入失败**。

## 4. 两条路径必须分开记账

| 路径 | 含义 | 用途 |
|---|---|---|
| **无胶囊** | 用户直接发气泡，不选技能 | 默认路径；A-1 的载体是否成立由这条路径回答 |
| **带胶囊** | 用户先勾选 drama skill 胶囊 | 技能**确定**在上下文里的路径；对照组 |

两条路径的真实通过率**都要交回用户裁决**，不许只报好看的那个。

## 5. 执行

```bash
# 0) Chrome 常驻（后台）
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --headless=new --no-sandbox \
  --disable-gpu --remote-debugging-port=9223 --window-size=1440,900 \
  --user-data-dir=/tmp/lnkpi-ux-chrome --proxy-server=http://127.0.0.1:51361 about:blank

# 1) 无胶囊组
node /tmp/ux-round.mjs --prompts /tmp/ux-prompts.json --rounds U2,U4,U8,U9,U10 \
  --concurrency 1 --timeout 900000 --out /tmp/ux-rounds-w3-nocapsule.json

# 2) 带胶囊组
node /tmp/ux-round.mjs --prompts /tmp/ux-prompts-wave2.json --rounds S1,S3,S4,S5,S6 \
  --skills drama-storyboard,drama-motion-video \
  --concurrency 1 --timeout 900000 --out /tmp/ux-rounds-w3-capsule.json
```

⚠️ **并发纪律**：并发 > 1 时 **Chrome 渲染器堆积** ⇒ CDP 超时 ⇒ 轮次批量作废（本轮 wave2d 三轮全挂即此因）。
视口已改为页级 Emulation（并发安全），但渲染器堆积的老问题仍在 ⇒ **并发 ≤ 2，且必须配 `sendRetry` + 每轮结束关页签 + 跑前清空全部页签**；出现 CDP 超时立刻降为串行重跑。

### 5.1 探针自身已知 bug（**探针故障 ≠ 产品失败**，记账时必须分开）

| # | 症状 | 根因 | 修法 |
|---|---|---|---|
| 1 | 消息没发出去却空等 15min（伪装成「产品没响应」） | FAB 被**双击**（`dispatchEvent` + `f.click()`）⇒ 侧栏开关切换两次 = 又关上 ⇒ `.dock-generate-btn` 尺寸为 0 | 只点一次；侧栏未展开 ⇒ 立刻判 `RAIL_NOT_OPEN` 并作废该轮 |
| 2 | 发送按钮 `width/height=0` 仍进入长轮询 | 旧代码的 `NO_SEND` 没有立即作废 | `NO_SEND` 立即作废该轮 |
| 3 | 并发轮次随机报 `PC viewport FAIL innerWidth=756` | browser 级 `setWindowBounds` 在 headless 下**跨 tab 共享 windowId** ⇒ 并发互相覆盖窗口尺寸 | 改**页级** `Emulation.setDeviceMetricsOverride`（页级互不干扰） |

> ⭐ 第 3 条是**并发专属**故障：串行跑不会复现。教训：探针的「环境修正」动作若作用在**共享资源**上，并发就会互相打架 ⇒ 环境修正必须作用在**本轮私有**对象上。

## 6. 用户气泡文案要求

- **用户语言**：不含 `refKey` / `anchor phrase` / `对象引用段` / `propose_generation` / `duration.max` 等任何 spec 术语；
- 覆盖真实用户会说的一切形态：给时长 / 不给时长 / 说「别太短」/ 显式要 5s / 说「交付」「能拿出去用」「别给我测试稿」；
- 反向样本必须有（显式短镜不得被长镜头默认覆盖）。

## 7. 证据文件

| 文件 | 内容 |
|---|---|
| `docs/ops/2026-12-08-drama-ux-probe-runbook.md` | 本文件（口径与判据） |
| `docs/ops/2026-12-08-drama-ux-probe-evidence.md` | 逐轮服务端事实与结论（含失败样本与 n） |
