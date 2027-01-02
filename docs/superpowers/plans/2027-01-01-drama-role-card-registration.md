# 实施计划：Drama Role Card 同款登记（P2-c.1）

- 日期：2027-01-01 · 规格依据：`docs/superpowers/specs/2027-01-01-drama-role-card-registration-design.md`（v2 已裁决）
- 分支：`impl/role-card-registration`（基线 `31ba68430`）· 零运行时代码、零 DB、api 零部署；runtime 生效需合并后单独授权 runtime-deploy。

## T1 新 gate `scripts/verify-drama-role-cards.ts`（TDD RED 先行）

- 四段判据（spec §3.3）：①三卡存在 + 六字段标题齐；②每卡锚点串逐条在位（审校 `check_continuity`/`ALWAYS_ON_TOOL_NAMES`/`rubric-continuity.md`；分镜 `create_nodes_batch`/`validateStoryboardTable`/`verify-storyboard-beat-contract`；配音 `run_audio_generation`/`profile_id`/`verify-drama-b-docs`）；③三宿主 SKILL.md 正文（`## 变更记录` 前）各含 role card 引用；④审校卡含 `drama-qc-review` 划界句。
- 变异自检：`SELFTEST_ENV` env 子进程模式（同款 s3-layer），注入变异文本 ⇒ exit 1，零磁盘改写；附无害变异 ⇒ 不红的健全性断言。
- **TDD 判据**：gate 先落、三卡未建时运行必须红（RED）→ T2 建卡后转绿。

## T2 三份 role card（六字段同款 role-card-writer.md）

- `skills/drama-script-writing/references/role-card-continuity.md`：审校卡——头部锚点声明 + 与写手自检分工 + drama-qc-review 划界；触发 = 修改轮后/冻结前/写手报告异常。
- `skills/drama-storyboard/references/role-card-storyboard.md`：分镜师卡——四阶段产物契约引用 SKILL.md；`create_nodes_batch` prompt 必填；**不登记 addNodesBatch 缺口（裁决 2）**。
- `skills/drama-audio-design/references/role-card-voice-director.md`：配音导演卡——七 Gate 契约引用；`run_audio_generation` 三类 kind；`profile_id` 绑定 bible。
- 三卡均不复述 SKILL.md 数字档/工序细节（防漂移，spec §5）。

## T3 三宿主 SKILL.md

- script-writing 0.9.0 → **0.10.0**：写手协议后新增「审校复检」小节（触发时机 + 引用卡）+ QA 闸门补「冻结前必须重跑连续性复检」+ 变更记录行。
- storyboard 0.9.0 → **0.9.1**：分镜师角色小节（QA 闸门后）+ 引用卡 + 变更记录行。
- audio-design 0.5.0 → **0.5.1**：配音导演角色小节 + 引用卡 + 变更记录行。

## T4 挂载

- `package.json`：`verify-drama-role-cards` script。
- `ci.yml`：`verify-drama-b-docs` 步骤后加一步。
- `verify-drama-s3-layer.ts`：references 数组补 `['role-card-continuity.md', '连续性审校']`。

## T5 门禁全绿 + 变异实测 + 提交

- `pnpm verify-spec-figures` 0 错误；`verify-drama-role-cards` / `verify-drama-s3-layer` / `verify-storyboard-beat-contract` / `verify-drama-b-docs` / `verify-claims` / `verify-links` 全绿（AC-6）。
- 变异实测（AC-1/2/3/4 逐项）：临时改文件 ⇒ gate 红 ⇒ 还原零残留（回读验证）。
- 提交 + PR（合并/部署需单独授权）。
