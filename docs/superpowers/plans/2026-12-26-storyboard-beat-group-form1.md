# 实施计划：分镜 Beat 时间轴 + 节点分组（形态1）

规格：`docs/superpowers/specs/2026-12-26-storyboard-beat-group-form1-design.md`
基线：`origin/master` `cbbe095e`；分支 `feat/storyboard-beat-group`
第一原则：复用 `anchorPhraseContract.BEAT_MARKER` 与 `videoPromptPresetContract.validateTimeSegments` 的区间循环，零新工具/表/UI。

## 步骤

1. **下沉既有等价物（最小改动）**
   - `packages/shared/src/anchorPhraseContract.ts`：导出 `TIME_SEGMENT_MARKER`（`BEAT_MARKER` 保留别名）。
   - `packages/shared/src/videoPromptPresetContract.ts`：抽 `validateTimeSegmentIntervals(segments, duration)`，`validateTimeSegments` 改为调用它（行为完全等价，既有 26 条用例须全绿）。
2. **新增纯函数契约（TDD）**
   - 先写 `packages/shared/src/storyboardBeatContract.test.ts`（含变异自检场景），再写 `storyboardBeatContract.ts`。
   - `packages/shared/src/index.ts` 透出导出。
3. **skill 文案升级**
   - `drama-storyboard/SKILL.md` → 0.7.0：阶段三 Beat 复合时间轴、Shot ID 分组前缀、数值时长与 `duration.max`、语义边界合并、规范示例 11 列表。
   - `drama-motion-video/SKILL.md` → 0.9.0：回读镜头表与基准卡、消费 `V01·Sxx` 分组、形态1 时间轴与 `continuousTake=true`；保留所有 `verify-drama-b-docs.ts` / `verify-drama-shot-duration-docs.ts` 关键句。
4. **静态门禁**
   - `scripts/verify-storyboard-beat-contract.ts`：从 SKILL.md 抽示例表跑真校验器 + 关键句断言 + 变异自检。
   - `package.json` 增加 `verify-storyboard-beat-contract` 脚本。
5. **验证与提交**
   - 定向 vitest（`storyboardBeatContract.test.ts` + `videoPromptPresetContract.test.ts`）、`tsc --noEmit`、全部相关 `verify-*`、`verify-spec-figures`。
   - 变异自检：改坏示例表区间 → 门禁转红；改坏校验器断言 → 单测转红。
   - `git status --short` 干净后提交分支；**不合并、不部署**，等单独授权。

## 不做

- 不改 server 写路径、不改 `propose_generation` 硬门（避免新增无人消费的调用路径）。
- 不做 11 列强制硬门、不做形态2 多硬切镜头。
