# 实施方案：长镜头交付档默认 + 参考职责声明（战略决策 A 项）

- **规格**：`docs/superpowers/specs/2026-12-07-longshot-default-and-ref-duty-design.md`
- **基线**：权威 HEAD `2a48d981`；本地 worktree `.worktrees/multi-beat-b`（HEAD `470f32ef` 树 sha `5451592d` 与权威逐字节一致）
- **原则**：第一原则（吃满上游、接线优先于新建、禁造数）；纯文案 + 门禁断言，零平台代码/DB/migration

---

## 阶段 0 · 前置（已完成）
- [x] 核查权威 master `2a48d981` 与本地 worktree 树 sha 一致（`5451592d`）
- [x] 战略讨论依据归档进 spec §0（行业证据 + 三校准 + 硬约束 + 背景事实）
- [x] 等价物检索结论表落 spec §2——确认零新引擎
- [x] 现有 skill/门禁基线核查（motion 0.4.0 / audio 0.4.0 / storyboard 0.3.1 / verify-drama-b-docs）

## 阶段 1 · A-1 skill 文案（交付档默认长镜头）

### 1.1 `drama-motion-video/SKILL.md` §时长策略（L59-61）
- [ ] 「测试档 vs 交付档」二分补明确映射：测试档=短镜（一镜一信息点、最短时长、单 seed）、交付档=长镜头多 beat 默认（`continuousTake=true` + 分段时间轴）
- [ ] 保留铁律：`< 模型 duration.max`、先便宜测后交付、静帧不成立救不回

### 1.2 §长镜头分段变体（L68/L70）
- [ ] L68 触发措辞改为「测试档默认一镜一信息点；交付档默认长镜头多 beat；用户明确要硬切/多场景才走短镜」
- [ ] L70 触发条件补「镜头表一场戏时长 > 单镜信息容量且 duration.max 允许时，交付档主动启用，不等用户点名」
- [ ] 保留「seedance reference 分段语义待出片 QC、不臆断」与语义边界拆段判据

### 1.3 §工作流（Step 3/4）+ QA Gate 4
- [ ] Step 3 标「测试档短镜」、Step 4 标「交付档长镜头默认」
- [ ] Gate 4 补「交付档是否从短镜升级为长镜头多 beat（5s 测试档直接交付 FAIL）」

## 阶段 2 · A-2 skill 文案（参考职责声明）

### 2.1 §motion 提示词结构 第 0 段（对象引用段，L32）
- [ ] 补「一图一职责 + 保留/忽略」写法与 3 个示例（角色/场景/道具）
- [ ] 补「anchor phrase 逐 beat 逐字复制，不改写不省略」
- [ ] 补「文字只描述变化，不复述发型/眼睛/服装（与参考图打架）」

### 2.2 第 2 段（Subject lock，L34）
- [ ] 「写保持不变」改为「身份交给参考图、文字只写变化量、锚定短语逐 beat 原样重复」

### 2.3 QA Gate 0（L100）
- [ ] 补软判据「保留/忽略职责 + anchor phrase 逐 beat 一致」（软判据，非机器硬拒）

## 阶段 3 · 版本与变更记录
- [ ] `drama-motion-video/SKILL.md` 版本 0.4.0 → 0.5.0（流程性变更，两阶段默认 + 参考职责）
- [ ] 变更记录加 0.5.0 条目，指向本 spec

## 阶段 4 · 门禁扩展与自检

### 4.1 `scripts/verify-drama-b-docs.ts` 扩展
- [ ] motion skill 断言数组新增：交付档默认长镜头、测试档短镜、保留/忽略、anchor phrase 逐 beat 复制、文字只描述变化、身份交给参考图
- [ ] 断言只查文案含关键句，不引入延迟工具名字面量（tiering A1）

### 4.2 门禁全绿
- [ ] `verify-drama-b-docs`（新断言全绿）
- [ ] `verify-tool-tiering`（A1 延迟集无点名）
- [ ] `verify-drama-shot-duration-docs`（回归）
- [ ] `verify-spec-figures` / `verify-claims` / `verify-links`（spec 守卫）

### 4.3 变异自检
- [ ] 删一条 A-1 关键句 → `verify-drama-b-docs` 转红 → 恢复转绿
- [ ] 删一条 A-2 关键句 → 转红 → 恢复转绿

## 阶段 5 · 提交（不推 PR）
- [ ] git add 仅 skill md + 门禁脚本 + spec/plan 文档，commit 到 `.worktrees/multi-beat-b`
- [ ] 核对 diff 面：无平台代码、无 DB、无 migration
- [ ] 回填当日流水（A 项落地事实 + B 项评估结论）

---

## 验收清单
- [ ] 所有 skill 改动都在 drama-motion-video（storyboard/audio 不改，避免过度扩散）
- [ ] 全部门禁绿 + 两次变异自检正确转红转绿
- [ ] spec 依据/背景完整（行业证据 + 三校准 + 硬约束 + 生产取证事实）
- [ ] worktree 提交干净，未推 PR、未部署（等授权）
