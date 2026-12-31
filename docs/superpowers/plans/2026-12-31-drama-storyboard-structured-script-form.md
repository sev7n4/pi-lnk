# 实施计划 · 短剧分镜脚本结构化表单（2026-12-31）

> 规格 SSOT：[`2026-12-31-drama-storyboard-structured-script-form-design.md`](../specs/2026-12-31-drama-storyboard-structured-script-form-design.md)（已拍板；**Q4 已按 §12.3 二次裁决放开 `<8s` 分段**、**Q2 已改为「补镜头、不要求 Σ=单集时长」**）  
> 另立规格（本计划**不做**）：`2026-12-31-storyboard-cinematography-reasoning-design.md`（H-1 摄影推理）、`2026-12-31-storyboard-asset-batch-dispatch-design.md`（H-2 资产批量派发）  
> 纪律：分支开发（`feat/storyboard-script-form`）；master 恒等于 origin/master；提交前 `tsc --noEmit` 三包；**vitest 只转译不类型检查**（本地测试绿 ≠ 可构建）；**合并 / 部署 / 生产取证 / 复测需单独授权**。  
> 本计划**只到 PR 就绪**；不合并、不部署。

---

## M0 · 规格与基线（已完成）

- [x] 主规格落盘 `docs/superpowers/specs/2026-12-31-drama-storyboard-structured-script-form-design.md`（含 §12 裁决记录、§12.2 移交清单、§12.3 二次裁决证据表）
- [x] 两份移交规格占位落盘（H-1 / H-2）+ `docs/README.md` 登记
- [x] 上游 preset 规格 §4.6 加「2026-12-31 变更（已被取代）」注（`docs/superpowers/specs/2026-12-01-professional-video-prompt-preset-design.md`）
- [x] `pnpm verify-spec-figures --file <主规格>` 0 error / 0 warning
- [ ] 建分支 `feat/storyboard-script-form`（从 `origin/master` 切）

## M1 · shared 契约与纯函数（核心，先落这个）

文件：`packages/shared/src/storyboardScriptContract.ts`（新增）+ `packages/shared/src/index.ts`（导出）+ `packages/shared/src/storyboardScriptContract.test.ts`（新增）

|   |   |   |   |   |   |
| - | - | - | - | - | - |

- [ ] 类型：`StoryboardScript` / `StoryboardUnit` / `StoryboardBeat`（extends `VideoPromptPresetTimeSegment`）/ `StoryboardDialogueLine`（`kind: 'dialogue'|'monologue'|'narration'`, `speaker?`, `addressee?`, `speakerPosition?`, `inner?`, `text`）/ `StoryboardSoundCue`（`kind: 'sfx'|'bgm'|'ambience'|'silence'`, `description`）
- [ ] `planEpisodeUnits({ episodeDurationSec, capabilities })`：连续档 `N0=ceil(T/max)` 起递增有界背包；离散档 `allowedDurations` 可行性求解；不可表示 ⇒ `episode_duration_unrepresentable`；**不引用 `CHAIN_LENGTH_PROFILES`**（AC-4）
- [ ] `validateStoryboardScript(script, caps)` ⇒ `{ ok, errors, warnings }`：
  - errors：`invalid_script` / `empty_units` / `invalid_unit_id` / `duplicate_unit_id` / `invalid_unit_duration` / `invalid_episode_duration` / `empty_beats` / `invalid_beat_interval`（复用 `validateTimeSegmentIntervals`）/ `missing_beat_field` / `dialogue_*`（6 个）/ `sound_*`（3 个）
  - **⛔ 不得实现 `episode_duration_mismatch`**（Q2 二次裁决：Σ 不要求等于单集时长）
  - warnings：`beat_density_high`（`unit.durationSec / beats.length < 1`，**不阻断**）
- [ ] `serializeStoryboardScriptToTable(script)`：一分镜镜头一行 `Vxx·Syy`，11 列固定（Beat 列 `[0-Δs] action；运镜：camera；光影：lighting`、运动 `camera`、Audio 拼接对白/独白/旁白/音效、连续性锚点 `lighting`）；数字去尾零
- [ ] `composeUnitMotionSegments(unit)`：**恒返回** `VideoPromptPresetTimeSegment[]`（**无 `null` 分支、无 `8s` 门**）
- [ ] `composeUnitMotionPromptText(unit)`：与上面同源同序，逐行 `[t0-t1s] action；运镜：camera；光影：lighting`
- [ ] `deriveAssetPromptInput(script)`：只读视图（按分镜聚合 + `dialogueBySpeaker`），零生成调用
- [ ] 单测：黄金夹具 = 用户分镜 01（10s，5 beats，0–2 / 2–6 / 6–7 / 7–8 / 8–10；2–6 许曼→顾砚辞、8–10 顾砚辞→许曼）；AC-1/2/3/4 参数化用例
- [ ] 变异自检：删连续性检查 ⇒ AC-2 红；把 `episode_duration_mismatch` 加回去 ⇒ AC-2 红；把 profile 区间当合法区间 ⇒ AC-4 红；`composeUnitMotionSegments` 加回 `<8s → null` ⇒ AC-7 红

> ⚠️ 纯函数纪律：零 `Date.now()` / 零随机；digest 稳定（同输入两次逐字段相等）。

## M2 · preset 硬门放开 + 时间段正则支持小数（**有既有判据要翻**）

文件：`packages/shared/src/videoPromptPresetContract.ts`、`packages/shared/src/anchorPhraseContract.ts`、`packages/shared/src/videoPromptPresetContract.test.ts`、`apps/server/src/agent/video-prompt-preset-gate.test.ts`、`docs/superpowers/specs/2026-12-01-professional-video-prompt-preset-design.md`（§1.2/§4.6/§10 废止注已预置，实施时核对无残留口径）、`docs/superpowers/specs/2026-12-26-multishot-video-node-form2-design.md`（§3.2 旧规则引用已加注）

- [ ] `videoPromptPresetContract.ts` `validateTimeSegments`：**删除** `duration < 8 && hasSegments ⇒ fail` 分支；保留 `duration>=8 && continuousTake=true && !hasSegments ⇒ fail`；任何时长有分段时照跑 `validateTimeSegmentIntervals`
- [ ] `validateTimeSegmentIntervals`：相等比较改 `Math.abs(a-b) > 1e-6` 容差（支持 `2.5s-4.5s`；整数用例不受影响）
- [ ] `anchorPhraseContract.ts` `TIME_SEGMENT_MARKER`：数值组 `(\d+)` → `(\d+(?:\.\d+)?)`（单一真源，共享给 anchor 覆盖与 beat 解析）；检查 `/g` 正则的 `lastIndex` 复用处
- [ ] 翻判据（**先红后绿**，翻转即证据）：
  - `video-prompt-preset-gate.test.ts` 的 `rejects time segments on a 5s short shot`（:145）⇒ 改为「5s + 覆盖 `[0,5]` 的分段 ⇒ 通过」；再补一条「5s + 不连续分段 ⇒ 仍 `invalid_time_segments`」
  - `videoPromptPresetContract.test.ts` 的 `rejects time segments on short shots`（:103）⇒ 翻成正向；补：`duration:5` 分段合法 / `duration:8 continuousTake` 无分段仍拒 / 小数段 `2.5-4.5` 合法
- [ ] 无需改动的登记（避免误改）：`services/pi-runtime/src/gate/generation-gate.ts:134` 与 `scripts/verify-video-prompt-preset-docs.ts:13` 只是 `invalid_time_segments` 错误码白名单，语义不变；`docs/superpowers/plans/2026-12-01-*.md` 是历史计划，不回改
- [ ] 变异自检：把 `<8s` 禁令加回去 ⇒ 5s 用例必红

## M3 · server 机检扩展（`data.storyboard.script`）

文件：`apps/server/src/agent/creation-chain.service.ts`、`apps/server/src/agent/creation-chain.discovery.test.ts`

- [ ] `ChainStoryboardMeta` 加可选 `script?: StoryboardScript`（**零 DB 迁移**）
- [ ] `verifyStoryboardMachineCheck` 判定顺序（§7.2）：`storyboard_input_missing` → `storyboard_table_missing` → **`storyboard_script_invalid`** → **`storyboard_form_table_drift`**（序列化串 vs `sb.table` vs `content` 任一不等）→ `storyboard_table_invalid` → `storyboard_asset_anchor_missing`
- [ ] 无 `script` 的旧路径**逐字节不变**（既有用例全绿）
- [ ] 测试：有 script 且合法 ⇒ 走通；改 script 不改 table ⇒ `storyboard_form_table_drift`；script 少字段 ⇒ `storyboard_script_invalid`；只有 table 无 script ⇒ 旧路径通过
- [ ] 变异自检：删掉 drift 比对一步 ⇒ 对应用例必红

## M4 · web 表单（复用既有 PATCH 通道）

文件：`apps/web/src/components/storyboard/StoryboardScriptEditor.vue`（新增）、`apps/web/src/composables/useStoryboardScript.ts`（新增）、`apps/web/src/components/workflow/CreationChainStrip.vue`（或 S5 产物卡入口）+ 对应测试

- [ ] 载入：`data.storyboard.script` → 无则从 `data.storyboard.table` 解析/空态；单集时长初值顺序（已存 script → 表单值 → 参数卡答复 → profile 推荐上限 90s）
- [ ] 七列固定：分镜号｜时长｜剧情描述｜光影氛围｜运镜｜台词/旁白｜音乐音效；**主时间轴单一编辑源**（其余列按同一 segments 渲染）
- [ ] 台词/旁白控件：可加多条；类型切换（对白/独白/旁白）动态必填（对白 ⇒ 对话对象；独白 ⇒ 内心开关；同段 ≥2 非旁白 ⇒ 站位必填）；空 ⇒ 不写「无」
- [ ] 表头：单集时长可编辑（超 profile 推荐区间只提示）；画面风格 / 画面比例 / 音乐风格
- [ ] 底栏只显示 `分镜数：N`（⛔ 无差额/合计提示）；`＋ 补镜头` 追加分镜（`unitId` 续号，不要求总时长回到单集时长）
- [ ] 校验：`validateStoryboardScript` 即时提示（errors 阻断 / `beat_density_high` 仅提示）；未选模型 ⇒ 禁用保存；按钮文案「保存分镜脚本」
- [ ] 保存：`PATCH /api/sessions/:id/canvas` 的 `update_node` 一次写 `data.content` + `data.storyboard = { ...meta, script, table: content, modelKey }`；**不写 `SERVER_OWNED_NODE_DATA_KEYS`**
- [ ] **不放**「下一步资产管理」资产逻辑（H-2 另立规格；不放假按钮）
- [ ] 样式只消费 `design-tokens.css` L2/L3 令牌；跑 `apps/web/src/styles/design-token.test.ts`
- [ ] 静态契约测试：七列顺序、时间输入只在一处、底栏文案、无差额提示
- [ ] `tsc --noEmit -p apps/web`

## M5 · skills 同步（流程性变更，需写版本行）

- [ ] `skills/drama-storyboard/SKILL.md`（0.8.0）：阶段三改为产出/回填结构化口径；资产拆分与分镜提示词消费结构化字段；同步 `scripts/verify-storyboard-beat-contract.ts` 等静态门禁
- [ ] `skills/drama-motion-video/SKILL.md`（0.10.0）：**删「短镜禁止写时间分段」**；写「4–5s 建议 2–3 段、8–10s 建议 3–5 段、每段只给一条主指令」；`<8s` 也逐段下发
- [ ] `skills/drama-qc-review/SKILL.md`（`:49` `invalid_time_segments` 行已预置新口径）：核对与 motion skill 同步（不再说「短镜写了时间段」「短镜删掉时间段」）
- [ ] 若动 `prompt-registry` 内嵌常量（本计划**不打算动**）：同步 6 处并跑 `pnpm prompt-lint`

## M6 · 门禁与类型面（提交前必跑）

- [ ] `pnpm --filter @lnkpi/shared exec tsc --noEmit` / server / web 各一次
- [ ] shared 相关测试（**直接** `./node_modules/.bin/vitest run <files>`，不并发）：`storyboardScriptContract.test.ts`、`videoPromptPresetContract.test.ts`、`storyboardBeatContract.test.ts`、`storyboardToClips.test.ts`、`creationChain.length.test.ts`
- [ ] server：`video-prompt-preset-gate.test.ts`、`creation-chain.discovery.test.ts`、`creation-chain.service` 相关全跑
- [ ] 全量 vitest **后台单跑**（不并发、不轮询）；web 侧「169 个文件加载失败」是既有 `ERR_REQUIRE_ESM` 环境问题 ⇒ 用**独立基线 worktree 对照**判非回归
- [ ] `pnpm verify-spec-figures`（改动含规格/计划时）、`pnpm verify-claims`、`pnpm verify-storyboard-beat-contract`
- [ ] `pnpm verify-drama-length-profile-contract`（本计划**不改** profile，应仍绿；若红 ⇒ 说明误改了不该改的）

## M7 · 合并 / 部署（**需单独授权，本计划不做**）

- [ ] 开 PR（标题 `feat(storyboard): 结构化分镜脚本表单 + 放开 <8s 时间分段`），贴 AC 对照与变异自检输出
- [ ] CI 绿 + base 对齐 `origin/master`（并行合并期 PR CI 可能背书旧 base ⇒ `gh pr view --json headRefOid,baseRefOid`）
- [ ] 合并（squash）——需授权
- [ ] 部署（`deploy.yml` 会因 `apps/server`、`apps/web`、`packages/**`、`skills/**` 触发）——需授权
- [ ] 生产取证：表单保存写 `data.storyboard.script`、S5 机检新 reason、`<8s` 分段 proposal 通过 —— 需授权

---

## 验收对照（AC ↔ 里程碑）

| AC                                     | 主要落点    |
| -------------------------------------- | ------- |
| AC-1 分镜=视频节点（clips 数/时长/role/beats）    | M1      |
| AC-2 时间线硬规则 + Σ≠T 合法 + density warning | M1      |
| AC-3 五字段/对白三型/音效闭集                     | M1      |
| AC-4 切分算法 + 不引用 profile                | M1      |
| AC-5 单一真源与漂移 + 旧路径不变                   | M3      |
| AC-6 既有链路零回归                           | M2 / M6 |
| AC-7 下游接线（4s/5s 分段必过 preset）           | M1 / M2 |
| AC-8 表单契约（UI）                          | M4      |
| AC-9 门禁与类型面                            | M6      |

## 明确不做（防范围蔓延）

- 不启用形态2 `multiShot`、不改快切族 rhythm 与 `continuousTake` 的互斥（H-1）
- 不做资产推理/批量生成/组资产节点（H-2）
- 不新增 DB 表/列、不新增 API 端点、不新增节点类型
- 不改 `CHAIN_LENGTH_PROFILES` / skill 篇幅散文 / `verify-drama-length-profile-contract`
- 不新增 `prompt-registry` 常驻规则
