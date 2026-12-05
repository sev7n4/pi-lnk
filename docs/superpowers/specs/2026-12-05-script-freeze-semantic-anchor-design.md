# 规格 · 剧本冻结语义锚（确认后首个正文写入）+ 确认卡可见标识

> 日期：2026-12-05 · 类型：规格（已实施；实施计划与代码已落地）
> 父规格：`2026-12-05-script-freeze-trigger-contract-design.md`（冻结触发契约，#1065 已上线）
> 状态：🟢 living（已实施，待 PR / CI / 合并）
> 取证基线：GitHub 权威 master `9fc08d29fa117d24d20b08e3831cca0e08e1643d`（#1065 squash 合并点）+ 测试账号 `17279698698` 真实 UI 往返复测（会话 `cmxaedruo002xr501hgygzgjd`）

## 1. 根因（真实 UI 复测实锤，非静态推断）

#1065 上线后，服务端 dist 行为断言 5/5 通过、HTTP 冒烟通过，但**真实 UI 会话往返复测 FAIL**：门条件与答复条件全中，Story 却无任何冻结记录——特性在真实链路里是 no-op。

| 环节 | 事实 | 证据 |
|---|---|---|
| producer 真跑了 | agent 加载 skill v0.2.0，QA 后调用 `propose_plan(intent:'script_freeze')`，确认卡 JSON 带标识 | 服务端事件 6476 / 6584；用户 8 秒内点「开始执行」，门 `cmxaf41k9...` = `answered` + `plan_confirm:['execute']` 无 note |
| 正文真写了 | agent 用 `set_node_text(node_id:'text-1796474817952-1', content:<定稿全文>)` 落盘 | 服务端事件 6726 / 6727 |
| 投影没触发 | 两处**字面锚**只认 `text-1`：`script-freeze-projection.service.ts:67` 判 `n?.id === 'text-1'`；`agent-canvas-tools.service.ts:4957` 判 `changedNodeIdsOf(safeActions).includes('text-1')` | 源码 + 生产库 `STORIES=[]`、`lockedVersion/contentHash/lockedAt` 全空 |
| 画布没有 `text-1` | `text-1` 只在 `stories.service.ts:25` 的 `StoriesService.create`（剧集种子入口）种；测试账号从 UI 新建会话走 `POST /sessions`，画布 11 个文本节点全是 `text-<时间戳>-N` + `digest-canvas` | `stories.service.ts:15-44` + 生产库画布快照 |

**结论**：#1065 的 dist 断言只证明「给定 text-1 时逻辑正确」，没证明真实 producer 写得出 text-1。这是「分层全绿但全链死路」的同族盲区（四刀已踩过一次）。

**用户已拍板（2026-12-05）**：采用**方案 A「确认后首个正文写入锚」**——服务端在冻结门 approved 后的第一个非空 text 正文写点，从**本次变更节点**里确定性取正文算指纹并投影落库。不采信模型自报 id、不依赖字面 `text-1`、不动门逻辑。

## 2. 第一原则：等价物检索结论表

> 声明：新增判据/工具/字段/引擎前必须先过三判据（等价物检索 / 接线优先于新建 / 禁造数禁自报）。本规格逐项结论如下。

| 候选承载点 | 检索结论 | 判定 |
|---|---|---|
| `changedNodeIdsOf(actions)`（`agent-canvas-tools.service.ts:224`，底层 `changedNodeIdsFromOps`） | 已存在，返回本次写点变更的节点 id 数组，按 action 顺序 | ✅ **复用**：写点 gate 与投影服务都用它，无需新增状态机 |
| `isScriptFreezeApproved(gate)`（`script-freeze-projection.service.ts:35`） | 已存在，门 + 答复 + intent + 无 note 四项判定齐备，生产实证全中 | ✅ **复用**：门条件零改动 |
| `Story.lockedVersion !== null` 幂等（`script-freeze-projection.service.ts:65`） | 已存在，非 null 即跳过 | ✅ **复用**：自然保证「只锁首次写入」，无需新增计数器或时序字段 |
| `question.intent`（`propose-plan.ts:102`，已随 `questionsJson` 落库） | 已存在，门判据已在消费 | ✅ **复用**：UI 标识不新增字段，只把同一 `intent` 穿透到前端 |
| `canvas.nodes[].data.content`（`CanvasNodeText.vue:149` 唯一渲染正文字段） | 已存在，#1065 已把锚从 `prompt` 纠正到 `content` | ✅ **复用**：指纹输入不变，只换「哪个节点」 |
| 新增 DB 列 / 冻结专用工具 / 新端点 / `manifestKey` 语义标记 | 需 migration 或新工具面；与总纲「零新增审核设施」验收冲突；`manifestKey` 当前只有 `upsert_media_text` 等工具标记，无「定稿」语义且可被模型自报 | ❌ 驳回 |
| `pi-events.ts:238` 的 `waiting_user` questions 映射 | 当前只映射 `id/question/options/multiSelect`，**连 `plan` 都丢**（既有缺口，非本刀引入）；刷新恢复走这条路径 | ⚠️ 本刀**不修** `plan` 恢复缺口；`intent` 是否随恢复可见见 §3.2 取舍 |
| `canvas_command`（`pi-events.ts:483` `extractCanvasCommands`）+ `trackAskUser`（`stores/agent.ts:845`） | 实时路径 questions **整份透传**（含 `intent`/`plan`）；`trackAskUser` 以 `as never` 强转，类型不设防 | ✅ **复用**：实时确认卡标识只需前端 `AskUserCard` 加类型 + 渲染，server 实时通道零改动 |

## 3. 契约设计

### 3.1 冻结锚：确认后首个正文写入（方案 A）

冻结指纹的来源从「字面 `text-1`」改为「本次写点变更节点里，第一个 `type==='text'` 且 `data.content` 非空的节点」。

**判定条件（全部满足才冻结）**：
1. 门approved：`isScriptFreezeApproved` 为真（status=`answered`、questionsJson 含 `intent:'script_freeze'`、answerJson 含 `plan_confirm` 且含 `execute`、无 `__note`）——**零改动**；
2. Story 存在且 `lockedVersion === null`——幂等跳过非 null；
3. 本次写点的 `changedNodeIds` 中，按序取第一个满足 `node.type==='text'` 且 `typeof node.data.content==='string'` 且 `content.trim()` 非空的节点；
4. 指纹 = `sha256(content.trim())` 前 12 hex（#1065 既有算法，不变）。

**写点接线改动**：
- `projectOnTextWrite` 签名加第 4 参 `changedNodeIds: string[]`；
- `agent-canvas-tools.service.ts:4955-4960` 的 gate 从 `changedNodeIdsOf(safeActions).includes('text-1')` 改为 `changedNodeIdsOf(...).length > 0`（把是否为 text / content 是否非空的判定下沉到投影服务，避免两处口径分叉）；
- 指纹落库仍在**同一事务**（与 canvasData 写回同生共死），写 `Story.contentHash / lockedAt / lockedVersion=1`，零 schema 变更。

**语义依据**：门在 `propose_plan` 时创建、用户 `execute` 后才结算为 `answered`；agent 收到 execute 后按 skill 契约第一件事就是写定稿全文。因此「门 approved 后的第一个 content 写入」在真实时序里就是定稿正文，不需要额外状态。

### 3.2 确认卡可见标识「这是剧本冻结」

`propose_plan(intent:'script_freeze')` 生成的 question 已带 `intent`，但前端 `AskUserQuestion` 类型与渲染都不认它——复测里 grep 到的文案只是我给模型的提示词，属假阳性。本刀把同一 `intent` 穿透到确认卡 UI，渲染一枚明确徽标。

**四处类型穿透**（全部是既有字段加可选键，零新组件）：
| 位置 | 改动 | 必要性 |
|---|---|---|
| `apps/web/src/components/agent/AskUserCard.vue:22` `AskUserQuestion` 接口 + `:245-248` 题面区渲染 | 加 `intent?: 'script_freeze'`；题面 `.ask-question-head` 内、`ask-question-text` 之前渲染徽标 | ✅ 核心——实时确认卡标识 |
| `apps/web/src/components/agent/turnTimeline.ts:34/339` question part 的 questions 类型 | 加 `intent?: 'script_freeze'`（否则 Vue 模板读 `current.intent` 类型报错；`as never` 强转只在 `trackAskUser` 入站处，渲染侧是强类型） | ✅ 编译必需 |
| `apps/server/src/agent/pi-runtime/pi-events.ts:427` `AskUserQuestion` | 加 `intent?: 'script_freeze'`（服务端类型与运行时对齐；`extractCanvasCommands` 不改） | ⚠️ 类型对齐，低风险 |
| `apps/server/src/agent/pi-runtime/pi-events.ts:238` `waiting_user` questions 映射 + `turnTimeline.ts` 恢复路径 | 补 `intent` 透传 | ❌ **本刀不做**：该路径连 `plan` 都丢（既有缺口），单独补 `intent` 会造成「刷新后有冻结徽标却无方案正文」的不一致；留给后续刀统一修 `plan`+`intent` 恢复 |

**取舍明确**：本刀保证**实时确认卡**（复测实际走的路径）可见「这是剧本冻结」；刷新恢复后的卡不显示徽标（与方案正文一起缺失），如实标为已知边界，不静默承诺全覆盖。

徽标文案固定「**这是剧本冻结**」，仅 `intent==='script_freeze'` 时出现，其他确认卡零变化。复用现有徽标样式类（如 `.ask-cardinality` 的令牌写法），不引入新设计 token。

### 3.3 drama skill 文案修订

`skills/drama-script-writing/SKILL.md` 版本 `0.2.0 → 0.3.0`（流程性变更），改三处：
- §「输出物分层」与步骤 7 删掉「写入 `text-1`」字面要求，改为「确认后**第一件事**用 `set_node_text` 写入定稿全文（写到你刚建的定稿文本节点，不要写标题字段 `prompt`）」；
- 明确「服务端只锁定确认后第一次正文写入；若误写了别的正文，本次冻结即锚错——所以先写定稿全文，再写其他」；
- 变更记录追加 0.3.0 条。

## 4. 失败模式（每条须有断言）

| 场景 | 期望 |
|---|---|
| 门未 answered / 带 note / 非 execute / 无 intent / timeout / aborted | 不冻结 |
| 冻结门 approved 但本次写点无变更节点 | 不冻结 |
| 变更节点只有 `prompt`、无 `content` | 不冻结（沿用 #1065「prompt-only 不冻结」） |
| 变更 `content` 为空串或纯空白 | 不冻结 |
| 变更节点是 image/video/audio 类型 | 不冻结 |
| `lockedVersion` 非 null 后再次写正文 | 幂等跳过，不覆盖、不递增 |
| 找不到 Story | 不冻结 |
| `questionsJson` 坏 JSON / `answerJson` 坏 JSON | 不冻结（fail-closed） |
| 本次写点同时变更多个 text 节点 | 取 `changedNodeIds` 顺序第一个 content 非空者（确定性，skill 契约保证它是定稿全文） |
| 确认卡 `intent` 非 `script_freeze` | 不渲染徽标 |

## 5. 验收判据

1. **纯函数层**：`isScriptFreezeApproved` 既有 8 例全绿；新增「从变更节点取首个非空 text content」纯函数单测（正例 + 上表反例）。
2. **投影层**：TDD RED→GREEN——用 `text-<时间戳>-N` id 的正例必须 GREEN（这才是真实形态）；`text-1` 不再特殊；无 content / 多节点顺序 / 幂等各有断言。
3. **写点接线**：`agent-canvas-tools.service.ts` 的 gate 改为 `changedNodeIds.length>0` 后，画布回归全绿；断言不再出现字面 `includes('text-1')`。
4. **UI 层**：`AskUserCard` 组件测试——带 `intent` 时 DOM 出现「这是剧本冻结」，不带时不出现；实时路径 `canvas_command` → question part 的 `intent` 透传断言（刷新恢复路径按 §3.2 取舍不测）。
5. **skill**：grep 断言 SKILL.md 不再出现「`text-1`」字面；版本号 0.3.0；`verify-claims` / `verify-links` / 索引 diff 静默。
6. **真实 UI 往返复测**（合并部署后，单独授权）：用测试账号新建会话走真实 drama skill → 确认卡可见「这是剧本冻结」徽标 → 作答 execute → agent 写时间戳 id 文本节点 → **生产库 Story 三列落库且与正文 hash 一致**。这是本刀的核心验收，不能用 dist 断言代替。

## 6. 范围外（parked，本刀不夹带）

- 终审曾列的观察项：prompt-only 写入防护、门复用（同一 session 多个 answered 门取最新）、投影失败仅 warn 不 fail、producer 非技术强制——均超出本刀，留后续刀。
- 语义标记（`manifestKey='script-final'`）作为更强的锚：本刀用「确认后首个写入」+ skill 契约达成，不引入新标记；若复测暴露锚错再单独立项。

## 7. 风险与代价（诚实标注）

- **残留风险**：若 agent 确认后先写了别的 text content（如顺手改 EP01），会锚错。这是 skill 契约层保障、非技术强制。缓解：§5.6 真实复测必须覆盖；skill 明写「第一件事写定稿全文」。
- **口径分叉风险**：gate 与投影若各自判 text/content，会重演两层不一致——已通过「gate 只判有变更、判定下沉投影」消除。
- **无 schema 变更、无新工具、无新端点**：代价是语义锚依赖 skill 契约而非数据库约束；这是用户拍板的可接受折衷。

## 8. 状态

🟢 living（已实施，待 PR / CI / 合并）。实施计划与 4 个实现任务已完成；未推 PR、未合并、未部署。
