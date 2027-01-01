# P0-skill 设计规格：`drama-script-writing` 重构为「协议 + references」· 删付费卡点方法论 · rubric 视角

> 状态：已实现（2027-01-01；skill 0.8.0 + references/ + 门禁同步；合并/部署需单独授权）
> 决策来源：`docs/discussion/2026-12-31-script-writing-skill-benchmark-review-discussion.md` §6.1（skill 重构）、§5/§7（商业模式裁决：不进参数卡、紧跟免费主流）、§8 连带清理（付费卡点方法论删除）；路线图 P0-skill（P1 规格 §12，用户排序第 2）
> 前置：skill 0.7.0（P1，squash `2fae7da99`）
> 实施计划：`docs/superpowers/plans/2027-01-01-p0-skill-references.md`
> 规格基线：origin/master `2ade5fac0`

## 1. 目标

1. 单文件 21KB 混装 → 「协议 + references」：SKILL.md 只留**协议**（何时使用 / 红线 / 工具协议 / 输出分层 / 执行步骤 / 冻结口径 / 写手协议 / QA 闸门 / 交接 / 边界）+ **数字判据**；垂类方法论、模板、rubric 拆 `references/`，换题材只换 reference。
2. 删付费卡点方法论（用户 2027-01-01 裁决：商业模式不进参数卡、紧跟免费主流）——「一卡 8–12 / 二卡 26–30」等付费墙套路改为**免费 + 广告 / 会员制下的完播节奏**（前 3 集定生死、每集结尾钩子）。
3. QA 闸门从「写给模型自己的 5 条清单」升级为「5 条 gate + 独立视角 rubric references（责编 / 剧本医生 / 连续性审校 / 合规 / 制片），按需触发、**只观测不硬拦**」（对齐既有裁决：LLM 评分不作硬门）。

## 2. 等价物检索

| # | 需求 | 等价物 | 结论 |
|---|---|---|---|
| E-1 | references 目录消费模式 | `skills/drama-character-turnaround/` 已有 `references/clarification.md` + SKILL.md 内联等价回退（「运行环境若只能加载本 SKILL.md 正文，内联表与 references 等价」） | **照抄该模式**：每个 reference 在 SKILL.md 有压缩内联等价要点，不依赖运行时文件读取 |
| E-2 | 数字判据 SSOT | `CHAIN_LENGTH_PROFILES`（shared）↔ SKILL.md 散文数字，由 `verify-drama-length-profile-contract` 双向校验 + SKILL.md 内**唯一性**检查 | 数字表**必须留在 SKILL.md**（拆走即红）；references 不重复声明第二组数字档 |
| E-3 | 门禁 | `verify-drama-s3-layer.ts`（0.7.0 断言 + 变异自检）、`verify-drama-length-profile-contract`、`verify-drama-b-docs` | s3-layer 升 0.8.0 同改；后两者只跑不改 |

## 3. 设计决策

- **D1 拆分边界**：SKILL.md 保留：frontmatter（description 一字不动——硬分流）、红线、四件套、结构规范数字表、输出分层、冻结锚 v2、执行步骤、**写手协议（新）**、QA 闸门、交接、边界、变更记录。移出：方法论细则、模板骨架、rubric 展开、踩坑表全量（SKILL.md 留 3 行高频坑）。
- **D2 references 清单（9 文件）**：`method-short-drama.md` / `method-long-form.md` / `template-s2-outline.md` / `template-s3-episode.md` / `rubric-editor.md` / `rubric-script-doctor.md` / `rubric-continuity.md` / `rubric-compliance.md` / `rubric-produce.md`。出海本地化（rubric-localization）登记 P2 不落（依赖出海场景确认）。
- **D3 付费卡点删除的替换口径**：付费墙话术（一卡/二卡/卡点付费位置/卡点位置符合集数规划）全部删除；替换为「完播节奏」：前 3 集定生死、每集结尾钩子、留存钩子位置规划。⚠️ 变更记录（历史条目）保留原文不改写——负向门禁只扫 `## 变更记录` 之前的正文。「付费墙」**不在**负向清单（「无付费墙」是 0.8.0 的正当商业模式声明）；负向闭集 = 卡点付费 / 一卡 / 二卡 / 付费点过密。
- **D4 写手协议（逐集）**：写 EPk 前只读三样（S2 大纲节点、本集 `EPnn 梗概` 节点、EP(k-1) `本集流水` 账本）；写完按 `rubric-script-doctor` 五项自评一遍并只改有问题的句子；C2 后按同协议连写。
- **D5 rubric 只观测不硬拦**：gate 判定仍是 skill 自评 PASS/REVISE/REJECT + 用户冻结确认；rubric 提供独立视角检查表，不新增工具、不新增 agent、不做机器硬门。
- **D6 门禁同步**：`verify-drama-s3-layer.ts` 升 0.8.0——版本断言、references 九文件存在 + 关键标题断言、付费卡点负向断言（正文不得含「卡点付费 / 一卡 / 二卡 / 付费点过密 / 付费墙」）、写手协议与「只观测不硬拦」关键句断言；变异自检目标同步。既有断言句全部保留（逐集协议 / 账本 / C2 / 冻结口径句不动）。

## 4. AC

| AC | 判据 |
|---|---|
| AC-1 | SKILL.md version 0.8.0；description 与反例划界逐字不变（s3-layer 断言） |
| AC-2 | references/ 九文件存在且各含其关键标题；SKILL.md 引用每个 reference 路径 |
| AC-3 | 正文（变更记录前）零付费卡点字样（负向断言 + 变异自检：塞回「一卡」⇒ 红） |
| AC-4 | `verify-drama-length-profile-contract` 5 项 PASS（数字档留在 SKILL.md、无第二组声明） |
| AC-5 | `verify-drama-s3-layer`（含变异自检）与 `verify-drama-b-docs` 全绿 |
| AC-6 | 既有逐集协议断言句（0.7.0 的 20+ 条）零删改——回归红线 |

## 5. 不做

- rubric-localization（出海）→ P2；写手隔离子 run / 专家团 → P2-c；S2/S3 模板不进 prompt-registry（它们是 skill 侧资产，非提示词规则）。
