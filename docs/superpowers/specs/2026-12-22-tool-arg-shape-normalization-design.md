# 工具参数形态归一设计规格（camera 死循环根因治理）

状态：待评审（brainstorming 产出，2026-12-22）
前置：`docs/superpowers/specs/2026-12-16-canvas-write-content-contract-design.md`（闸门一/别名归一，已上线）；`docs/superpowers/specs/2026-12-09-video-failure-self-heal-design.md`（FR-5 工具级重试契约）；`docs/ops/2026-12-08-drama-ux-probe-wave3.md` §14（同一缺陷的历史取证）
分支约定：实现走 feature 分支 + PR + squash merge；本规格落在 `fix/tool-arg-shape-normalization`（从 `origin/master` bf3ae9a4a 拉出）。
生产取证会话：`cmxyed08l0pvnma01boqpf5sv`，seq=37（2026-12-22 11:25:17Z）。

## 0. 配图索引

本文档的图以内嵌 Mermaid 结构图承载，随文 diff、随文演进。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 死循环闭环：模型写错形态 → 校验拒绝 → 原样回灌 → 重试 | §2.2 | 说明为什么"加示例/加熔断"不是治本，判据锚点 |
| 图 2 | 内嵌 Mermaid | 四层治理：结构归一（治本）+ 全工具约定 + 止损 + 验证 | §5.1 | 实施批次与验收边界的锚点 |
| 图 3 | 内嵌 Mermaid | shim 在校验前的落点、与别名归一/闸门三的分工 | §5.2 | 证明"接线而非新建"，评审落点正确性 |

## 1. 目标

1. 让 `set_video_prompt_preset` 在模型把 `camera` 传成扁平字段时**一次成功**，不再触发校验失败、不再空转（生产基线：102 次同参失败）。
2. 把"参数形态归一"立为**可复用的工具约定**，覆盖 `canvas-write.ts` 全部嵌套 schema 工具，防止换一个嵌套工具重演。
3. 全程复用上游 pi 与项目既有的 `prepareArguments`/hook/预算机制，**零新增协议、零改 vendor 校验器、零新造重试体系**。

## 2. 生产取证与根因

### 2.1 取证事实（只读回放，脚本 `/tmp/inspect-camera-loop{,2,3,4,5,6}.mjs`）

| 事实 | 数据 |
|---|---|
| 会话 seq=37 一轮事件 | 549 事件 / 119 tool_call / 119 tool_result |
| `set_video_prompt_preset` 调用 | **102 次，参数 100% 为扁平 `{body,lens,focal,aperture}`，0 次传对嵌套 `camera`** |
| 模型思考/文本 | **12 次准确说对**"camera 必须是嵌套 JSON 对象整体传入" |
| 校验错误回填 | 102 次全是同一句 `camera: must have required properties camera`，**0 条带正确示例** |
| 收尾形态 | 最后一个 tool_result 仍是失败 → `turn_usage` → `turn_settled`（hold 正常释放，非 error/aborted）；用户可见文本停在"让我换一种方式…" ⇒ **无熔断，烧到自然上限才停** |
| 代价 | 输出 59,733 tokens / cacheRead 7,179,264 tokens；会话累计生成积分 2013 |
| 残留 | 6 个 video 节点建成但 preset 未设，`propose_generation` 6 次 `invalid_prompt_preset` 被拒 ⇒ 画布留半成品；`turnState` 未记失败态 |

**同缺陷历史欠账**：`docs/ops/2026-12-08-drama-ux-probe-wave3.md:692` 已记录"camera 嵌套对象参数被摊平 ⇒ 校验失败 ⇒ 连试 14 次"，注明"独立缺陷，建议单独立项"，至今未修。本次是同一缺陷的恶化（14 → 102 次）。

### 2.2 根因：不是弱模型推理，是"接口没有兼容模型的真实输出"

死循环的闭环结构见 图 1——四个环节中，只有"模型写错形态"是固有现象，其余三环都是产品可改的。

*图 1 · 死循环闭环与三层归因（模型认知、工具边界、回灌质量、止损缺失）*
```mermaid
flowchart TD
    A["模型理解契约：camera 需嵌套"] --> B["生成 tool_call：写成扁平四字段"]
    B --> C["上游 validateToolArguments 拒绝"]
    C --> D["原样回灌 TypeBox 错误：无正确示例"]
    D --> A
    C --> E["无同参失败熔断"]
    E --> A
```

**关键反证（推翻"弱模型推理能力"归因）**：上游 `vendor/earendil-works/pi/packages/coding-agent/src/core/tools/edit.ts:110` 的官方 shim 注释点名 **Opus 4.6、GLM-5.1** 同样把参数结构写错（edits 传成 JSON 字符串 / 单个对象 / legacy 扁平字段），并以 `prepareArguments` 归一化修复（CHANGELOG #7835）。连头部模型都犯 ⇒ 这是**工具-模型接口的固有摩擦**，不是某个弱模型的推理缺陷。生态一手（Vercel AI SDK 官方）：模型"especially when the input schema is complex or the model is smaller"会生成非法 tool call。

**四层归因**：
1. **工具边界（主因）**：schema 要求模型稳定输出嵌套结构，但它系统性做不到；边界未做兼容。
2. **回灌质量（放大）**：`vendor/.../ai/src/utils/validation.ts:341-349` 只回原始 TypeBox 错误 + 参数回显，无可执行示例；"camera: must have required properties camera"自我指涉。
3. **止损缺失（放大）**：pi 主循环 `while(true)` 无步数上限；harness 路径亦无"同参连续失败"熔断；项目的 `turn-budget` 计通用 turn 数、`propose-gate` 只管 propose，都不覆盖本场景。
4. **模型能力（背景，非主因）**：结构化输出抖动是普遍现象，接口应当兼容而非要求模型适配。

## 3. 范围（含明确不做）

**做**：
- `set_video_prompt_preset` 的 `camera` 扁平→嵌套形态归一（P0）。
- 全工具嵌套 schema 的 shim 约定与静态守卫（P1）。
- 同参连续失败熔断，接既有预算/自愈机制（P2）。
- 错误回填追加正确示例（hook 层，不改 vendor）、跨模型 eval（P3）。

**明确不做**：
- ❌ **不改 vendor 校验器**（`validation.ts`）——上游 `Value.Convert` + `Compile` + `normalizeOptionalNulls` 已覆盖类型转换与缓存，重写即重复造轮子且丢失 restricted-runtime 兼容。
- ❌ **不改 schema 为扁平**——生态调研诚实结论：无官方一手支持"扁平优于嵌套"，OpenAI 官方文档反而推荐 object structure 防非法状态。拿未经一手验证的教条改架构，违反"不与最佳实践冲突"。
- ❌ **不开 strict 强制**——agnes hub 是否接受 strict json_schema 未实测，且本项目 TypeBox schema 含 `Type.Optional`，strict 兼容性未验证；本包不引入未验证变量。
- ❌ **不新建重试体系**——接 `2026-12-09-video-failure-self-heal-design.md` FR-5 与既有 gate，不造第 5 套。
- ❌ **不清理生产残留节点**（6 个 draft video 节点）——属既有会话数据，需用户单独裁决。

## 4. 与既有规格的关系

| 规格 | 关系 |
|---|---|
| `2026-12-16-canvas-write-content-contract-design.md` | **扩展其闸门一**：该规格用 `prepareArguments` 做"别名归一"（字段级），本规格做"结构归一"（嵌套级）。两者同属"写工具入参守卫"，共用落点，不另起机制。 |
| `2026-12-09-video-failure-self-heal-design.md` | **接线其 FR-5**：工具级重试预算（默认 2 次）与三重上界；本规格把"参数结构错误"登记为新的可恢复类别，不新建预算。 |
| `2026-12-08-drama-ux-probe-wave3.md` §14 | **兑现其历史建议**：该文档 12-08 已建议"独立缺陷单独立项"，本规格即该立项。 |
| `2026-10-21-turn-continuity-design.md` | 不改 turnState 语义；P2 触发时沿用其失败态记录约定。 |

## 5. 架构与契约

### 5.1 四层治理总览

治理分层与实施顺序见 图 2；P0 独立止血，P1/P2/P3 是防止换个嵌套工具重演。

*图 2 · 四层治理与实施批次（治本、防复发、止损、验证的边界）*
```mermaid
flowchart TD
    P0["P0 治本：camera 结构归一 shim"] --> P1["P1 防复发：全工具 shim 约定"]
    P1 --> P2["P2 止损：同参失败熔断"]
    P2 --> P3["P3 验证：错误示例 + 跨模型 eval"]
```

### 5.2 落点：接线上游原生机制

归一、校验、留痕三者的先后与分工见 图 3——这是"接线而非新建"的核心证据。

*图 3 · shim 在校验前的落点与三层分工（证明零新建协议）*
```mermaid
flowchart TD
    A["模型 tool_call 原始 args"] --> B["prepareArguments 结构归一"]
    B --> C["validateToolArguments 校验"]
    C --> D["execute 执行"]
    E["别名归一 闸门一"] -.同落点.-> B
    F["hook 层：after_tool 追加正确示例"] -.仅错误时.-> D
```

**证据链**：
- 上游 `AgentTool.prepareArguments`（`vendor/.../agent/src/types.ts:471`）在 `validateToolArguments` **之前**执行（`vendor/.../agent/src/harness/execution/tools.ts:88`）。
- 项目已上线 3 处用例：`canvas-write.ts:227`（`upsert_media_node` 别名归一）、`:286`（`set_node_text` 别名归一）、`:1180`（`sanitizeSidebarAttachmentsArg`），均来自 `2026-12-16` 规格闸门一。
- 项目已有 `before_tool` 重写 args + `after_tool` 追加模型可见留痕范式（`canvas-id-binding.ts:240`），专门解决"静默纠偏导致模型认知分叉"的老黄牛死循环——本规格的 shim 必须配套留痕（见 §5.4）。

### 5.3 为什么不复用 `normalizeFieldAliases`（关键设计判据）

`write-intent-guard.ts:106-138` 的 `normalizeFieldAliases` **不能**用于 camera：
1. 它按别名表把键映射到**另一规范名**；camera 是"四字段聚合成一个对象"，不是改名。
2. 更危险：`TOOL_FIELD_ALIASES` 里 `body → content`（`write-intent-guard.ts:63`，文本节点正文）。若套用，会把 `camera.body:"auto"` 错归一成顶层 `content`，制造错误副作用。
3. 该函数**只保留规范名与别名命中**的键，未知名被丢弃——camera 四字段对 preset 工具而言正是未知名，会被静默丢光。

⇒ **必须新建独立的"结构归一"纯函数**，与别名归一同落点、不同职责，避免语义混淆。

### 5.4 结构归一契约（纯函数）

新增纯函数 `normalizeCameraShape(args: unknown): { args: Record<string, unknown>; normalized: boolean }`：

| 规则 | 内容 |
|---|---|
| R-C1 | 若 `camera` 已是对象且含 `body/lens/focal/aperture` 任一 ⇒ 原样返回，`normalized:false`（幂等，不覆盖显式值）。 |
| R-C2 | 若 `camera` 缺席且顶层同时出现 `body`/`lens`/`focal`/`aperture` 中**至少一个** ⇒ 聚合成 `camera:{...}`，从顶层移除这四键，`normalized:true`。 |
| R-C3 | 顶层四键与 `camera` 同时存在 ⇒ **显式 `camera` 优先**，顶层四键仅补 `camera` 内缺失子键，不覆盖；`normalized:true`。 |
| R-C4 | 非对象入参 / 无 camera 也无四字段 ⇒ 原样返回，`normalized:false`（不改其他工具行为）。 |
| R-C5 | 只消费这四个键名；`node_id`/`style`/`color`/`composition`/`rhythm`/`time_segments`/`continuous_take` 一律原样透传。 |
| R-C6 | 归一后 `camera` 仍须通过原 schema 校验；归一函数不替代校验（缺失必填子键仍由 `validateToolArguments` 拒绝）。 |

**留痕（沿用 A3 范式）**：`prepareArguments` 是模型不可见的静默纠偏。参照 `canvas-id-binding.ts` 的 A3 留痕，归一发生时在 `after_tool` 结算的 content 尾部追加一条模型可见提示："camera 参数已由平台自动归一为嵌套对象，后续请直接传嵌套格式"。防止模型因看不到纠偏而继续尝试错误写法。

### 5.5 P2 熔断契约（接既有机制，不新建）

| 维度 | 契约 |
|---|---|
| 信号 | `(toolName, 参数结构 hash)` 连续校验失败次数；仅统计 `validateToolArguments` 抛出的 `Validation failed`，不统计业务失败。 |
| 阈值 | 同一签名 2 次失败 ⇒ 追加"正确示例"提示（软）；第 3 次 ⇒ `before_tool` block（硬），reason 要求"结束本轮并把原因如实告诉用户"。 |
| 落点 | harness `before_tool` hook（项目已有注册面：`propose-gate.ts:156`）；复用 `propose-gate` 的 `reject_budget` 判定形态与 `turn-budget.ts` 的硬停语义。 |
| 生命周期 | 按 runId 作用域，`before_request` 关窗（沿用 `canvas-id-binding.ts` 的同批窗口约定）；跨轮清零。 |
| 与 FR-5 关系 | 参数结构错误 ⊆ `invalid_input` 可恢复类；熔断触发即 FR-5 "穷尽"分支，不绕开其预算。 |

## 6. 判据（防假绿，缺一不可）

> 判据必须打在**真实生产路径**上：调用真实的 `set_video_prompt_preset` 工具定义（含 `prepareArguments`），经真实 `validateToolArguments`，而非断言归一函数内部。

| ID | 判据 | 变异自检（改回缺陷形态 ⇒ 必须红） |
|---|---|---|
| D-1 | 生产 102 次的扁平入参（4 字段 + style/color/composition/rhythm + node_id）一次通过校验并执行 | 删 shim 的 R-C2 分支 ⇒ 校验失败 |
| D-2 | 正确嵌套入参仍一次通过（零回归） | 删 R-C1 幂等分支 ⇒ 显式值被改写 |
| D-3 | 顶层与 `camera` 共存时显式优先 + 补缺（R-C3） | 删 R-C3 ⇒ 覆盖显式值 |
| D-4 | `content`/`body` 不被误归一（证明没复用别名表） | 改用 `normalizeFieldAliases` ⇒ 顶层 content 出现 |
| D-5 | 缺必填子键仍被 schema 拒绝（R-C6，归一不替代校验） | 让归一函数补默认值 ⇒ 校验形同虚设 |
| D-6 | 归一发生时 `after_tool` 追加模型可见留痕 | 删留痕 ⇒ 无提示 |
| D-7 | 同参连续 3 次校验失败被 block，reason 含行动指令 | 删熔断计数 ⇒ 无限放行 |
| D-8 | 其他工具入参不被结构归一改变（零外溢） | 全局套用 shim ⇒ 其他工具 args 变形 |

**变异纪律**：脚本须直接执行 `./node_modules/.bin/vitest`（非 `["node",...]` 包装），带信号处理器防 SIGTERM 残留，改完回读验证；用 JSON reporter 精确取失败用例名。

## 7. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `services/pi-runtime/src/tools/preset-shape-guard.ts`（新增） | `normalizeCameraShape` 纯函数 + 单测 |
| `services/pi-runtime/src/tools/canvas-write.ts` | `set_video_prompt_preset` 加 `prepareArguments: normalizeCameraShape` |
| `services/pi-runtime/src/hooks/preset-shape-trace.ts`（新增） | `after_tool` 留痕（沿用 A3 范式） |
| `services/pi-runtime/src/gate/arg-shape-circuit-breaker.ts`（新增，P2） | 同参失败计数 + `before_tool` block |
| `services/pi-runtime/src/gate/arg-shape-circuit-breaker.test.ts`（新增） | D-7 判据 + 变异自检 |
| `services/pi-runtime/src/tools/preset-shape-guard.test.ts`（新增） | D-1…D-6 判据 + 变异自检 |
| `scripts/prod-verify-tool-arg-shape.mjs`（新增） | 生产 dist 行为断言（复用 `mintJwt`） |
| `services/pi-runtime/src/tools/registry.ts`（P1，视评审） | 嵌套 schema 工具必须带 shim 的声明式检查 |

> 镜像约束：`services/pi-runtime` 不依赖 `@lnkpi/shared`（见 `write-intent-guard.ts` 头注），新增纯函数不得引入该依赖。

## 8. 测试策略与验收标准

1. **单测**：D-1…D-8 全绿；`tsc --noEmit` 各包通过（vitest 只转译不类型检查，"全绿"≠"可构建"）。
2. **变异自检**：8 条判据逐条改回缺陷形态，确认对应判据转红。
3. **生产取证**：部署前跑 `scripts/prod-verify-tool-arg-shape.mjs` 留基线（当前形态必 FAIL），部署后同一脚本 0 FAIL；判据打在真实 dist 行为上。
4. **跨模型 eval（P3）**：至少 2 个在役模型（含 agnes-2.5-flash）跑同一 preset 场景，确认扁平/嵌套两种写法都成功。
5. **零回归**：`list_video_prompt_presets` + 正确嵌套调用路径行为不变。

## 9. 风险

| 风险 | 缓解 |
|---|---|
| 静默归一遮蔽真缺陷（模型永远不学会正确格式） | A3 留痕让模型可见；P3 跨模型 eval 验证两种写法都成功 |
| 归一函数把别的工具参数改坏 | R-C5 限定只消费四键；D-8 零外溢判据 |
| 熔断误伤"修好后重试" | 阈值 2 软/3 硬，按参数结构 hash 区分；修参即换签名，不受旧计数影响 |
| 上游 harness 路径与 agent-loop 路径行为不一致 | 已在干净基线核实两条路径都调 `prepareArguments`（`harness/execution/tools.ts:88`、`agent-loop.ts:693`） |
| 生产残留 6 个 draft 节点干扰复测 | 复测用独立会话，不复用 `cmxyed08l0pvnma01boqpf5sv` |

## 10. 后续包 / 路线图

- P1 的全工具约定与静态守卫（本规格登记，视评审决定是否纳入同包）。
- P2 熔断的推广：从 preset 扩展到所有嵌套 schema 工具（复用同一 breaker）。
- 错误回填"正确示例"的通用化：在 hook 层为所有 `Validation failed` 追加示例，需逐工具维护示例库（本包只做 preset）。
- strict/structured output 评估：先实测 agnes hub 是否接受 strict 字段，再决定是否启用（本包不做）。

## 11. 配图规范自检

`pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-22-tool-arg-shape-normalization-design.md` 于 2026-12-22 执行：**0 错误、0 警告**（R1–R8 全过）。占位符扫描（TBD/TODO/待补/XXX/FIXME）：无。
