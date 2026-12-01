# Preset Prompt Discovery Fix — 根治设计（v2）

> 上游规格：`2026-12-01-professional-video-prompt-preset-design.md`（v1，已上线 master `2f890fa66`）。
> 本文档是 v1 上线后生产取证（真实账号 CDP 探针，会话 `cmx4ky88h003uk9016xlgfmq4`）暴露的确定性契约缺口的根治设计。
> 状态：已评审（2026-12-01 用户授权落地 P0-P3）。

## 0. 问题定性（生产取证 + 代码证据）

v1 上线后首次真实模型走查（agnes-2.5-flash，n=1）：

- `set_video_prompt_preset` 连调 **7 次全部失败**：第 1 次「节点不存在」（调用早于节点落库确认），后 6 次为 `风格 模板 ID 不在 catalog 中` / `风格 auto 必须解析为 catalog 中的具体值`。
- 每次 `resolved` 都是自由文案（「港风复古电影感」）而非 catalog label（「港风复古风」）——**即使 ID 正确，resolved 仍会二次失败**。
- agent 主动调用了 `tool_search`×3、`list_generation_scenes`、`list_model_options`——它掌握了本仓「先查权威清单再填 id」的范式，唯独 preset 领域没有权威清单入口。
- `propose_generation` 0 调用，链条断在 preset 步；QA 闸门本身工作正常（控制组实测假 ID 400 / 合法 preset+marker `pending_confirm`）。

**症状**：合法 ID/label 对模型不可发现。
**根因（架构层）**：catalog 所有权 100% 在 shared/server，模型侧无权威值域下发通道。4 处契约自相矛盾：

| # | 矛盾 | 证据 |
|---|---|---|
| C1 | 设计稿承诺 `formatPresetCatalogForSystem()`，代码不存在 | v1 design §5.1 |
| C2 | skill/spec 说工具返回 blocks+markers，service 只返 markers | SKILL.md 模板段 vs `setVideoPromptPreset` 返回值 |
| C3 | 工具 schema 全裸 `Type.String()`，错误不带 allowed 清单 | canvas-write.ts / contract 消息 |
| C4 | prompt-registry「本会话没有模板能力/禁虚构模板名」与 drama skill「专业模板规范」概念冲突 | `sidebar_vision.tail.md` vs drama skills |

## 1. 等价物检索结论表（吃满上游，不重复造轮子）

| 需求 | 上游/本仓现成等价物 | 判定 |
|---|---|---|
| 权威清单发现 | 本仓 `list_model_options` / `list_generation_scenes`（`canvas-read.ts`，生产实证 agent 会用） | ✅ 照抄范式，新建 `list_video_prompt_presets` |
| 值域单一真相源 | Nest 端点从 shared catalog 返回（runtime 无 @lnkpi/shared 依赖，经既有 NestClient 内部端点拿权威清单） | ✅ 与 list_* 工具同构 |
| label→id 解析 | `getVideoPromptPresetByLabel()` 已存在但零消费 | ✅ 服务端接线 |
| schema enum | 上游 `Type.Union(Type.Literal)` 可行，但 51 label 常驻 schema 每请求膨胀，且上游 `tool_search` BM25 不索引 enum 值 | ⛔ 本期不做 schema enum，靠 discovery 工具 + 错误 allowed 清单 |
| system prompt 注入 catalog | 上游每轮 `systemPrompt()` + `transform_context` 可行，但 catalog 全量常驻 token 成本高 | ⛔ 改为按需 discovery 工具注入；`formatPresetCatalogForSystem()` 实现后供工具响应与 C 方案消费 |
| MCP resource 暴露 catalog | pi-mcp 仅客户端无 server | ⛔ 需新建，不划算 |
| 结果富化/自纠 | 上游 `after_tool` hook（本仓已接 video contract reminder） | ✅ 复用 |
| LLM 重试 / prompt-mode | v1 已砍的 C 方案 | ⛔ 本期不引入 |

## 2. 设计决策

### D1 模型面契约：label 单值化（退役 `{id,resolved}` 双字段与 auto）

`set_video_prompt_preset` 工具参数改为：

- `style` / `color` / `composition` / `rhythm`：**单字符串 = catalog 精确 label**（经 `list_video_prompt_presets` 获取）。
- `camera.body/lens/focal/aperture`：**单字符串 = camera 白名单精确值**。
- 退役模型面 `auto`：白名单已全部可见，模型总能选具体值；marker 简化为 `[维度=label]`（不再有 `auto→值` 形态）。
- shared contract 的 `{id,resolved}`（含 id=auto）**保留且向后兼容**——落盘数据 `node.data.videoPromptPreset` 仍为 canonical `{id,resolved}`；内部端点 DTO 新增 label 直传形态，服务端用 `getVideoPromptPresetByLabel()` 解析成 `{id,resolved}`。
- 失败面从「双重精确匹配（id+label）」降为「单一语义选择（label）」。

### D2 权威清单下发：内部端点 + discovery 工具

- Nest 新增 `GET /agent/internal/video-prompt-preset-catalog`（service-token 鉴权，`{code:0,message,data}` 包装）：返回四维 `{id,label,descriptor,useWhen?}` + camera 四组白名单 + `formatPresetCatalogForSystem()` 摘要。
- runtime 新增 `list_video_prompt_presets` 工具（canvas-read，常驻分层）：透传端点结果；description 明写「Call this before set_video_prompt_preset; pass labels exactly; do not invent values」。

### D3 错误可自纠：allowed 清单

- `validateVideoPromptPreset` 所有维度类错误消息追加该维度合法 label 清单（相机类追加白名单）；`assertPromptHasPresetMarkers` 缺 marker 错误追加期望 marker 原文。
- 不做模糊匹配静默纠偏（结构硬门不容忍近似值），模型按清单一轮自纠。

### D4 兑现 blocks 承诺

- `setVideoPromptPreset` 返回 `{nodeId, actions, markers, blocks}`；runtime 工具结果透出 blocks+markers，模型按 skill 指引把 scaffold 与 marker 合成节点 prompt。skill 文案无需改口（口径终于与代码一致）。

### D5 概念消歧（C4）

- `sidebar_vision.tail.md` 规则改写：明确「无**工作流**模板能力」与「视频 prompt 模板走 `list_video_prompt_presets`/`set_video_prompt_preset`」是两回事；字数受 prompt-registry 预算约束，必要同步预算基线与 hash/fallback。

### D6 顺序与引用段强化（P2）

- `upsert_media_node`（video）结果追加下一步指引（先 `apply_sidebar_attachments`（如有参考）→ `set_video_prompt_preset` → 写 prompt → `propose_generation`），消除「节点不存在」第一跳。
- `set_video_prompt_preset` description 与 after_tool 提醒补「最终 prompt 有参考时第一行必须是 `对象引用段：` header」。

### D7 防劣化门禁（P3）

- shared golden 可达性测试：**每个维度每个 label** → label 解析 → validate → markers → fixture prompt 断言，catalog/contract 任何漂移即红。
- server 端点测试：catalog 端点全量返回；label 直传解析落盘；label 非法返回 allowed 清单。
- `verify-video-prompt-preset-docs.ts` 升级：断言 discovery 工具登记、blocks 返回、allowed 清单、消歧规则。
- 行为级回归：部署后用真实账号 CDP 探针复测「preset 首调成功 + propose 到 pending_confirm」。

## 3. 明确不做

| 不做 | 依据 |
|---|---|
| schema `Type.Union` enum 注入 51 label | 常驻 schema 膨胀 + tool_search 不索引 enum；discovery 工具 + allowed 清单已覆盖 |
| 模糊匹配静默纠偏 | 结构硬门不容忍近似值，宁拒不可错 |
| prompt-mode / LLM 重试 | C 方案缝保留，另立刀 |
| 退役 contract 的 auto 校验分支 | 向后兼容既有落盘数据 |
| 修改 tiering 常驻集合以外的新分层机制 | `list_video_prompt_presets` 与 `set_video_prompt_preset` 同批常驻 |

## 4. 验收口径

| 验收项 | 通过标准 |
|---|---|
| 发现 | `list_video_prompt_presets` 返回四维全量 label + camera 白名单 + 摘要 |
| 写入 | label 直传一次成功；错误必带 allowed 清单；落盘仍为 `{id,resolved}` |
| propose | 合法 preset + marker prompt → `pending_confirm`；缺对象引用段 header → `missing_object_slot_section` |
| 防劣化 | golden 全 label 可达性测试 + 文档契约升级全绿 |
| 行为 | 生产真实模型探针：preset 首轮成功、propose 到 pending_confirm、（可选）真实生成完成 |
