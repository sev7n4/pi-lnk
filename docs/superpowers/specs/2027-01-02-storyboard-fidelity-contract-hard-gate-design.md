# 规格：分镜表内容硬门与验收缺陷 D1–D7 修复

状态：已实现（待合并授权）
日期：2027-01-02
依据：`docs/discussion/2027-01-01-storyboard-fidelity-e2e-audit.md`（3 个普通用户生产会话 0/3 通过，定位 D1–D7）

分支约定：实现走 `fix/storyboard-fidelity-gates` 分支 + PR + squash merge；**合并 / 部署 / 生产复测需单独授权**。

## 0. 配图索引

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 分镜表写入与 S5 机检共享同一确定性内容契约的链路 | §2.1 | 说明「写入硬门 / 链机检」单一真源，避免双份判据漂移 |

## 1. 背景与业务目标

分镜师的业务目标是**把一集定稿剧本无损还原为可执行镜头表**（L2 台词逐字、锚点覆盖、峰值对齐）。审计发现旧实现只验时间轴/分组（`validateStoryboardTable`），不验内容，3 个会话 23 句台词仅 3 句逐字进入 Audio 列仍交付成功。

四层验收判据：

- **L0 零基础用户可达**：从「请你帮我做一个短剧。」起手，按对话栏提示走完剧本 → 分镜表。
- **L1 结构/格式**：11 列固定顺序、`validateStoryboardTable` 全过、场景/角度/运动闭集、`storyboard.modelKey` + `episode`。
- **L2 剧本忠实度**：剧本每句台词逐字进入对应镜头 `Audio` 列（不得改写/缩写/省略号截断）。
- **L3 镜头语言与连续性**：运动带动机、连续性锚点逐镜含光线、Beat 写叙事目的（软警告）、Audio 非空。

## 2. 修复设计（D1–D7）

### 2.1 D1 / D4 / D5 · 确定性内容契约 + 写入硬门 + S5 机检单一真源

新增 `packages/shared/src/storyboardFidelityContract.ts`（纯函数，零 IO）：

- `validateStoryboardFidelity(markdown, { maxDuration?, scriptText?, skipTechnique? })`：
  - L1：调用既有 `validateStoryboardTable` 并透出错误；11 列固定顺序硬检；
  - L2：`extractScriptDialogues(scriptText)` 确定性提取剧本台词（`说话人：台词` 整行 + 复合行兜底，排除场记/元信息标签），`normalizeDialogueText` 去括号舞台注/标点/空白后比对 `Audio` 列（支持整句单格或按行序跨多个 Audio 单元格承接），并区分「台词未进入 Audio 列（出现在其他列）」与「未逐字进入（截断/改写）」；
  - L3：逐行景别/角度闭集；运动以闭集词开头、非 `static` 必须带动机词；连续性锚点必须含光线；Audio / 主体非空；Beat 叙事目的缺失仅 warning；
  - `skipTechnique` 仅用于结构化 `StoryboardScript` 序列化表（其景别/角度/主体为占位 `—`，真源另有 `validateStoryboardScript`），此时结构 / 时间轴 / 台词仍校验。
- `resolveEpisodeScriptForStoryboard(nodes, { episode?, title? })`：按 `EPnn 剧本` 节点解析对应集剧本，返回 `none | missing_episode | ambiguous | found`。
- `looksLikeStoryboardTable(markdown)`：宽松触发（表头写残也进校验），不按标题猜。

**写入硬门（server）**：`AgentCanvasToolsService.assertStoryboardContentGate` 接在三条 agent 写路径（`upsertMediaNode` 更新与新建 → `addNodesBatch`、`setNodeContent`），触发即校验：

1. 缺 `storyboard.modelKey` ⇒ 要求同一次调用带 `storyboard: { model_key, episode }`；
2. 画布有对应 `EPnn 剧本` 而 `storyboard.episode` 缺失 ⇒ 要求补 `episode`（1..99）；
3. `maxDuration` 取 `resolveVideoModelCapabilities(modelKey, gatewayModelId)`；
4. `validateStoryboardFidelity` 错误并入；
5. 有 problem ⇒ `BadRequestException`（400）拒绝落库并回喂条目与修正注意，agent 修正后重试同一调用。

**S5 机检（chain）**：`CreationChainService.verifyStoryboardMachineCheck` 复用同一 `validateStoryboardFidelity`（集剧本从画布数据解析，`episode` 取 `sb.episode` 或 `sb.script.episode`），失败 reason = `storyboard_fidelity_invalid`。

见 图 1：

```mermaid
flowchart LR
  A["agent 写分镜表"] --> B["三条写路径"]
  B --> C["写前确定性硬门"]
  C -->|"合规"| D["落库 data.storyboard"]
  C -->|"不合规"| E["400 拒绝 + 回喂条目"]
  D --> F["S5 机检 同一契约"]
  G["结构化表单通路"] --> F
  F -->|"通过"| H["S5 阶段推进"]
  F -->|"失败"| I["repair storyboard_fidelity_invalid"]
```

*图 1 · 写入硬门与 S5 机检共享同一 `validateStoryboardFidelity` 契约，agent 通路先被拒绝改正，表单/脚本通路由 S5 机检兜底。*

### 2.2 D2 · runtime `storyboard.episode` 契约补齐

`services/pi-runtime/src/tools/canvas-write.ts` 的 `upsert_media_node` schema 增 `episode`（1..99 整数）、白名单放开并透传 body camelCase `episode`；非法值 runtime 层报错回喂，消除「先拒未知键、再降级」路径。

### 2.3 D3 · 双通路契约澄清（不改白名单）

`skills/drama-storyboard/SKILL.md` 明确：agent 工具通路直接产出 11 列 markdown 镜头表 + `storyboard` 元数据，并由写入硬门校验；结构化 `StoryboardScript` 是画布表单编辑面真源（表单/资产派发维护），agent 不写 `script`/`table`；两条通路共用 S5 机检。

### 2.4 D4 · Beat 口径纠正

skill 明确规定**每行 Beat 各自从 0 秒起**（行内局部时间轴），不得写全剧全局时间；写入硬门同步拒绝。

### 2.5 D6 · 普通用户新建项目可达七步链

`CreationChainService.autoCreateFromParameterAnswer`：在 `ask_user` 门已作答且作答非空、并满足下列任一结构化判据时，自动补建 Story（title 取 session title，默认「未命名项目」）再建链：

1. 参数卡 `format`/`duration` 题（`id` 或题面+选项语义）已被作答（原判据）；
2. **D6 复测补强（2027-01-02）**：本轮门或同线程近期门的题面/选项含 `短剧|漫剧|微短剧` 语义（生产实测普通用户参数卡常为 `subject`/`scale`/`genre` 而不含 format 题，只认 1 会永不触发）；
3. **D6 复测补强 2（2027-01-02，s3 实测）**：本轮门或同线程近期门带 `intent: 'script_freeze'`（冻结确认卡的结构标识，复用 `script-freeze-projection.service.ts` 的 `gateHasScriptFreezeIntent`）。s3 普通用户路径的问答门题面/选项全无「短剧」字样（agent 首轮只回纯文本不出卡），仅凭 1/2 仍漏 ⇒ 冻结门作为短剧创作行至 S4 的确定性结构信号纳入触发。

⛔ 仍只读 `PendingInterruption.questionsJson / answerJson`，不读用户提示词。显式建链门（`createForSession` / `GET ?create=true`）不变：仍要求既有 Story。

### 2.6 D7 · 参数卡超时确定性默认

`ask_user` 超时返回的每道 `skipped` 题附带 `recommended: { label }`（首选项 = 工具描述约定「推荐放首位」），message 明确：不得声称用户已选、只能采用推荐默认并逐字复述完整选项名、授权类超时≠同意、不重复发卡。

### 2.7 规则与门禁同步

- `skills/drama-storyboard/SKILL.md` version `0.9.0` → `0.11.0`（补 0.10.0/0.11.0 变更记录），规范示例表按硬门修正。
- `scripts/verify-storyboard-beat-contract.ts`：版本钉同步；规范示例表追加 `validateStoryboardFidelity` 实跑校验；变异自检标记同步。
- `scripts/verify-drama-render-degrade-contract.ts`：版本钉同步 `0.11.0`。

## 3. 判据与测试映射

| 缺陷 | 判据测试 |
|---|---|
| D1/D4/D5 契约 | `packages/shared/src/storyboardFidelityContract.test.ts`（17 cases） |
| D1/D2/D4/D5 写入硬门 | `apps/server/src/agent/agent-canvas-tools.service.test.ts`「分镜表内容硬门」7 cases（含三条路径、零落库） |
| D1 S5 机检 | `apps/server/src/agent/creation-chain.p1.test.ts` S5 忠实度 2 cases |
| D2 runtime | `services/pi-runtime/src/tools/canvas-write.test.ts` storyboard 透传与非法 episode 回喂 |
| D6 | `apps/server/src/agent/creation-chain.auto-create.test.ts` A7-3/A7-7（原判据）+ A7-8/A7-9（短剧语义门触发 / 零误建）+ A7-10/A7-11/A7-12（script_freeze 门触发 / 近期冻结门触发 / 无 intent 零误建） |
| D7 | `services/pi-runtime/src/tools/ask-user.test.ts` 超时 recommended 断言 |
| 静态门禁 | `verify-storyboard-beat-contract.ts` / `verify-drama-render-degrade-contract.ts` |

## 4. 回滚

各缺陷修复互相独立：写入硬门与契约、runtime schema、chain 机检、自动补 Story、ask_user 超时默认均可用单 commit revert 回滚；无 DB migration；无新增持久化字段（只复用既有 `Story` 行与 `data.storyboard.episode`）。
