# propose 门禁短路硬ening + start 分派 fail-closed（EP 会话双故障根治）规格

日期：2026-12-02 ｜ 生产实证会话：cmx4a7qh001jkq601q0a6zq8z ｜ 基线：master f14f8f37（本地分支头 72a561e4，同树）

## 1. 背景与根因（生产实锤，见 .workbuddy/memory/2026-12-02.md）

同一根因链两个断面：

- **D1（提议卡秒级自动取消）**：agent 写的 video prompt 对象引用段为 `(P03, image-xxx)` 逗号括号清单 → Nest `propose-generation` 被 #1047 槽位门禁短路 `{confirmed:false, reason:'missing_object_slot_section'}`（不置 pending_confirm、无 summary）。**runtime 缺陷**：`propose_generation` 工具只对 `reason==='missing_refs'` 短路，其余短路原因漏进 4 秒阻塞确认窗 → waiting_user 卡片照发 → 轮询见 draft×2 → 误判"用户取消"。8 次 propose 全部 4.05s 整点 rejected，8 节点全部无 proposalEpoch。
- **D2（"已生成视频"实为 PNG）**：确认后 start 分派 `nodeType = summary?.type ?? "image"` —— 门禁短路响应无 summary ⇒ 兜底 image ⇒ 对 video 节点调 start-image-generation（agnes-image-2.1-flash 出 PNG，33 积分）。6 个节点产出"假视频"。

## 2. 目标

- T1（P0-a）：propose 工具对**任意** `confirmed:false` 门禁短路直接结构化返回（透传 reason/message 给模型），绝不进阻塞确认窗、不发 waiting_user。
- T2（P0-b）：start 分派禁用 `??"image"` 兜底——summary.type 缺失/未知时按节点真实类型（get-node 读 `type`）二次确认；仍不可解析则 fail-closed（started:false，绝不调 start-*）。
- T3（P1）：`missing_object_slot_section` 三条消息补**反模式命名**（点名 `(P1, image-xxx)` 逗号括号清单非法）与合法行式示例；技能模板同步一句反模式警告；runtime 契约 reminder 同步。

## 3. 非目标

- 不改 Nest 门禁判定逻辑（合法性判定本身正确，消息已达模型即自纠）。
- 不做数据面修复（6 个假视频节点）——P0/P1 上线后经 agent 对话重新提议生成修复。
- 不改 auto-approve / clear-propose / 阻塞窗轮询语义。

## 4. 设计

### 4.1 P0-a（services/pi-runtime/src/tools/canvas-write.ts propose 工具）

现状（L480-504）：`gate.confirmed === false && gate.reason === "missing_refs"` 才短路。

改为两级：
1. 保留 `missing_refs` 专属分支（onSidebarRefBind/onProposeMissingRefs 观测不变）。
2. 新增**通用门禁短路分支**：`gate.confirmed === false`（reason 为任意字符串；缺省 `gate_rejected`）→ `onProposeOutcome?.(reason, false)` → 返回 `{ok:false, confirmed:false, reason, message}`，details `_signal: {status:"failed", retryable:false, errorCode: reason}`。message 缺省兜底文案。**顺序在 missing_refs 分支之后、autoApproved 判定之前**（短路响应无 autoApproved 字段，语义互斥）。

回执文案要求：说明提议被生成门禁拒绝、未向用户弹出确认卡、按 message 自纠后重 propose。

### 4.2 P0-b（同文件 start 分派，L708）

现状：`const nodeType = String(baseInfo?.summary?.type ?? "image")`。

改为：
1. `summary.type` ∈ {video,text,audio,image} → 直接用（现行为，零改动）。
2. 否则 → 一次 `get-node` 读节点真实 `type`（响应顶层 `data.type`）；合法 → 用之。
3. 仍不可解析 → fail-closed：返回 `{ok:false, confirmed:true, started:false, message}`（镜像 generation_start_failed 形状），errorCode `start_type_unresolved`、retryable:false；**绝不调 start-***。文案明说"生成未启动，不要声称正在生成"。

### 4.3 P1（packages/shared + skills + runtime reminder）

- `videoPromptSlotContract.ts` 三条 `missing_object_slot_section` 消息：点名反模式（括号逗号清单 `(P1, image-xxx)` 不算职责行）+ 合法行式示例 `角色A(I1)=身份锚点`。
- `skills/drama-motion-video/SKILL.md` L32、`skills/drama-storyboard/SKILL.md` L79：各追加一句反模式禁令。
- `services/pi-runtime/src/tools/video-prompt-contract.ts` reminder：追加同一反模式禁令（runtime 注入，不受 prompt-registry L6 预算约束；改动后核 prompt-lint 不涉及）。

### 4.4 兼容与风险

- 通用短路分支只处理 Nest 显式 `confirmed:false`，成功路径（pending_confirm + summary）与 auto 路径形状不变——存量测试应零破坏。
- P0-b get-node 兜底仅在 summary.type 异常时触发（正常路径零额外请求）。
- 防劣化：P0-a 后若模型再写非法对象引用段，会收到结构化 reason 并自纠，卡片不再出现——生产行为面判据=无 4.05s 整点 rejected。

## 5. 测试判据

- runtime：①任意 reason 短路不调 registry.waitForUser/get-node 轮询；②unknown reason 结构化透传；③outcome 归因记录；④start 分派 video/text/audio/image 四型正确；⑤无 summary → get-node 兜底生效；⑥兜底仍未知 → fail-closed 且零 start 调用。
- shared：三条消息含反模式关键词与合法示例。
- Nest：既有 slot-gate 测试若精确断言消息文本需同步。
- 文档核验脚本（verify-video-prompt-preset-docs.ts）不回退。
