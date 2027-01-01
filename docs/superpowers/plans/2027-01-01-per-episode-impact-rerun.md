# 逐集粒度影响面与重跑（P2-a）实施计划

> 状态：随规格（`docs/superpowers/specs/2027-01-01-per-episode-impact-rerun-design.md`）推进；合并/部署需单独授权
> 工作区：`.worktrees/impl-per-episode`，分支从 origin/master `2ade5fac0` 新开 `impl/per-episode-impact-rerun`
> 纪律：每个里程碑先写判据再实现；vitest 不做类型检查 ⇒ 每里程碑补 `tsc --noEmit`；**判据与实现不一致＝假绿 ⇒ 改判据必须同步改测试**

## M1 shared：`chainImpact` episode 作用域（零回归钉死）

1. `ChainImpact` 增加可选 `episodeScoped?: { episode: number; downstreamUnscopedStages: ChainStageId[] }`（spec §6）。
2. `chainImpact(plan, fromStage, opts?)`：无 `opts.episode` ⇒ 逐字段走原路径；有 ⇒ D2 分支（S3⇒['S3','S4']、S4⇒['S4']；auto/manual 空集；requireReconfirm 按 fromStage）。
3. 测试（`packages/shared`）：
   - 无 episode 两阶段快照相等（AC-1 回归钉死）；
   - S3/S4 episode 作用域字段断言（AC-2 前半）；
   - `episode≤0` / 非整数在服务端校验（shared 不重复校验，注释写明分工）。
4. DoD：`tsc --noEmit` 绿 + shared 测试绿。

## M2 server：控制器校验 + preview/confirm episode 分支 + hold

1. controller：`episode` 解析与 400 闭集 `episode_not_scopable` / `episode_out_of_range` / `episode_stage_not_done`（spec D1；`episode_node_not_found` 在 service preview 抛）。
2. service `previewImpact(..., episode?)`：画布只读 + 复用 `DISCOVERY_S3_SYNOPSIS_PATTERN` / `DISCOVERY_S4_SCRIPT_PATTERN` 过滤 `artifactNodeIds`；映射不到 ⇒ `episode_node_not_found`（AC-8 判别式：断言恰为该集、不含邻集）。
3. service `applyImpact(..., episode?)`：目标行 `running + detail='episode_rerun'`，锚点/计数不动；S3 ⇒ S4 同款；幂等；证据校验复用（AC-3/4/7）；runner.register 照旧。
4. service `executeDiscoveredStage` hold 分支：`detail==='episode_rerun'` 且 `computeArtifactHash(当前内容)` == `stage.artifactHash` ⇒ noop（`updatedAt` 不变）；内容变 ⇒ 清 detail 走既有路径（AC-5/AC-6）。
5. 测试（server）：AC-2/3/4/5/6/7/8；**变异自检**：删 hold 分支 ⇒ 「confirm 后未改内容 ⇒ 立即 done」用例转红；detail 写点审计注释（grep `detail:` 写点清单入测试头注释）。
6. DoD：链相关全部既有测试零改动全绿 + 新用例绿 + `tsc --noEmit` 绿。

## M3 web：api 参数 + Strip 按集模式

1. `creation-chain-api.ts`：`previewImpact` / `confirmImpact` 增加可选 `episode`。
2. `CreationChainStrip.vue`：S3/S4 影响面入口加「按集回溯」集号选择（1..episodeCount，来源链 facts/Story）；preview 展示该集节点 + `downstreamUnscopedStages` 披露；等待重写文案（spec §11）。
3. 测试：AC-9（api 传参 + 渲染断言 + 整段默认路径不变）。
4. DoD：web 测试绿 + `vue-tsc -b` 绿。

## M4 文档、门禁与 PR

1. `docs/README.md` 登记 spec + plan；`pnpm verify-spec-figures` 绿。
2. 规格状态行回写实现结果；§14 用户裁决结论回填。
3. 提交 + PR（squash 合并需授权）；合并后 deploy.yml 自动发（api/web；**skills 无改动 ⇒ 不需要 runtime-deploy**）。

## 里程碑与 AC 映射

| AC | 里程碑 |
|---|---|
| AC-1 | M1/M2 |
| AC-2、AC-3、AC-4、AC-7 | M2 |
| AC-5、AC-6、AC-8 | M2 |
| AC-9 | M3 |
