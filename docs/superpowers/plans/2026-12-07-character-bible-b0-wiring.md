# 实施方案：Character Bible B-0 等价物接线

- **规格**：`docs/superpowers/specs/2026-12-07-character-bible-asset-evaluation.md` §3.1
- **基线**：A 项 `docs/longshot-ref-duty`（master + A 文案）；合并前重基线到 `origin/master`
- **原则**：第一原则——等价物已存在，接线优先于新建；纯 skill 文案 + 静态门禁，零平台代码 / DB / migration

## 阶段 0 · 等价物检索结论（已完成，详见规格 §2）

| 候选新增物 | 既有等价物 | 结论 |
|---|---|---|
| Character/Location Bible 资产表 | canvas memory 角色分类 + `character-turnaround` + UserAsset/pinnedAssetId + 音色 `profile_id` + consistency chain | 不新建，走 memory 基准卡 |
| anchor phrase 自动来源 | A-2 的一图一职责 + `refKey` 槽位契约 | 不新建，明确「从基准卡逐字取」 |
| 判定层 | D-1 creative asset contract | 本轮接线，不重实现 |

## 阶段 1 · storyboard 基准卡纪律

- [x] `skills/drama-storyboard/SKILL.md` §阶段五新增「角色/场景基准卡（B-0）」：出图前经 `tool_search` 搜「记忆」加载画布记忆读写能力，检索/固化角色卡与场景卡
- [x] 角色卡字段：定妆/基准图 refKey + anchor phrase + 音色 `profile_id` + 性格/不可变项
- [x] 场景卡字段：定场图 refKey + anchor phrase + 布局/光线不可变项
- [x] 纪律：一剧一卡、一角色一卡、跨镜复用；已有卡不重复生成，缺失才补齐并回填
- [x] Gate 3 加软判据：anchor phrase 是否来自基准卡且逐字一致

## 阶段 2 · motion 锚定短语来源

- [x] `skills/drama-motion-video/SKILL.md` 第 0 段新增「anchor phrase 从基准卡取」：逐字复制、不现场重编、缺卡回上游补齐
- [x] Gate 0 软判据延伸：逐 beat 一致之外补「来自基准卡」
- [x] 变更记录 0.6.0

## 阶段 3 · 静态门禁

- [x] `scripts/verify-drama-b-docs.ts` 新增 B-0 断言：storyboard 基准卡纪律 + motion 从基准卡取
- [x] 本地跑 `verify-drama-b-docs` / `verify-tool-tiering` / `verify-drama-shot-duration-docs` / `verify-spec-figures` / `verify-claims` / `verify-links`
- [x] 变异自检：删除一处 B-0 关键句 → 门禁转红 → 恢复转绿

## 阶段 4 · 验收与上线

- [ ] 推 PR → CI 全绿 → squash 合并
- [ ] runtime-deploy（tag=master 短 SHA）随镜像下发 skill 文案
- [ ] 生产镜像内断言 B-0 关键句存在（与 A 项同轮或后续轮次）
- [ ] B-1 触发条件复评：当前不满足（无真实出片 QC 漂移证据 / 无可视化 Bible UI 诉求 / 无跨会话复用刚需）

## 明确不做

- 不新建 `CharacterBible` / `LocationBible` 表、CRUD API、UI
- 不改生成链路代码、不改 refKey 契约、不改 D-1 契约
- 不声称已完成真实出片一致性 QC；通道容量问题仍独立
