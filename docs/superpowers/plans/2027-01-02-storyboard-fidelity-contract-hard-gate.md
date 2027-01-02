# 实施计划：分镜表内容硬门与 D1–D7 修复

规格：`docs/superpowers/specs/2027-01-02-storyboard-fidelity-contract-hard-gate-design.md`
分支：`fix/storyboard-fidelity-gates`（worktree `.worktrees/storyboard-fidelity-gates`，基线 `origin/master`）
约束：合并 / 部署 / 生产复测需单独授权；不触碰其他窗口（answerJson 竞态等）；合并/部署后须以全新普通用户会话复测 L0–L3。

## M1 · shared 确定性契约（D1/D4/D5）
- [x] `packages/shared/src/storyboardFidelityContract.ts`：`validateStoryboardFidelity`、`extractScriptDialogues`、`resolveEpisodeScriptForStoryboard`、`looksLikeStoryboardTable`、`parseStoryboardRows`、`normalizeDialogueText`。
- [x] `packages/shared/src/index.ts` 导出。
- [x] 单测 `storyboardFidelityContract.test.ts`（17 cases）：提取/归一/截断/跨格/11 列/Beat 从 0/运动动机/光线/Audio/集剧本解析 4 分支/资产表在前。
- 验证：`cd packages/shared && ./node_modules/vitest/vitest.mjs run src/storyboardFidelityContract.test.ts` + `tsc --noEmit`。

## M2 · server 写入硬门 + S5 机检（D1/D2/D4/D5）
- [x] `agent-canvas-tools.service.ts`：`assertStoryboardContentGate` + `storyboardMetaFromRaw`；接入 `addNodesBatch` / `upsertMediaNode`（含更新路径）/ `setNodeContent`。
- [x] `creation-chain.service.ts`：`ChainStoryboardMeta.episode`；`verifyStoryboardMachineCheck` 接 `validateStoryboardFidelity`（`skipTechnique: Boolean(sb.script)`）。
- [x] 单测：`agent-canvas-tools.service.test.ts` 新增 7 cases；`creation-chain.p1.test.ts` 夹具锚点补光线 + 新增 2 cases。
- 验证：两文件 vitest 全绿（168 + 19 tests）。

## M3 · runtime 契约（D2）与参数卡默认（D7）
- [x] `services/pi-runtime/src/tools/canvas-write.ts`：`storyboard.episode` schema + 白名单 + 透传 + 非法值回喂。
- [x] `services/pi-runtime/src/tools/ask-user.ts`：超时 `skipped[].recommended.label` + message 约束。
- [x] 单测：`canvas-write.test.ts` 与 `ask-user.test.ts` 更新/新增断言。
- 验证：`node --import tsx --test src/tools/canvas-write.test.ts src/tools/ask-user.test.ts`（112 + 10 tests）。

## M4 · 普通用户建 Story（D6）
- [x] `CreationChainService.ensureStoryForDramaParameterAnswer`：无 Story 且参数卡短剧回答 ⇒ 补建 Story 再建链。
- [x] `creation-chain.auto-create.test.ts` 夹具改有状态 Story + A7-3/A7-7 改判。

## M5 · skill / 静态门禁 / 文档
- [x] `skills/drama-storyboard/SKILL.md` 0.11.0：硬门段、双通路澄清、Beat 局部时间轴、规范示例表合规化、Gate 1 机器执行。
- [x] `verify-storyboard-beat-contract.ts` / `verify-drama-render-degrade-contract.ts`：版本钉 0.11.0、示例表跑 `validateStoryboardFidelity`。
- [x] 规格 + 计划 + docs 索引重生成。
- 验证：两个 verify 脚本 exit 0。

## M6 · 提交 / PR / CI / 合并 / 部署（待授权后执行）
- [ ] 全量相关测试 + shared/server/runtime `tsc --noEmit`（server 仅既有 prisma 生成类型漂移 `subagent-task.service.ts:123 profile`，与本单无关）。
- [ ] 提交并开 PR，盯 CI 全绿；注意与 #1239（同动 `skills/drama-storyboard/SKILL.md` 与版本钉）合并顺序，master 变动后对齐 base 重跑。
- [ ] squash 合并 → 部署 api/web/runtime（runtime 改动需走 `runtime-deploy.yml`）。

## M7 · 生产复测（部署后，单独授权）
- [ ] 重建丢失的 CDP 探针脚本，新开 3 个全新普通用户会话：「请你帮我做一个短剧。」起手，按对话栏提示作答走完剧本 → 分镜表。
- [ ] 逐项校验 L0–L3：11 列/时间轴、台词逐字 100%、锚点/光线/动机、`storyboard.modelKey+episode`、Story/七步链可达。
- [ ] 汇总通过率与残留缺陷；本项全通过后再启动 H-1/H-2/multiShot 形态2。
