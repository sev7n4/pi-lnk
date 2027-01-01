# S5 分镜逐集化（P2-b）实施计划

> 规格：[`../specs/2027-01-01-p2b-storyboard-per-episode-design.md`](../specs/2027-01-01-p2b-storyboard-per-episode-design.md)
> 纪律：先规格后实现；每里程碑跑测试 + 类型检查；变异自检随实现同步做；合并/部署单独授权。

## M1 shared：集号派生 + 闭包扩位

1. `creationChainDiscovery.ts`：`discoverS5` push 时填 `episode`（`meta.script?.episode` 为 1..99 合法整数才填，否则 undefined）；
2. `creationChain.ts`：`CHAIN_PER_EPISODE_STAGES` 加 `'S5'`，闭包注释同步（S3 ⇒ `[S3,S4,S5]`、S4 ⇒ `[S4,S5]`、S5 ⇒ `[S5]`）；
3. 测试：`creationChain.test.ts` 加 S5 闭包 / `downstreamUnscopedStages=['S6','S7']` / 无 episode 快照回归；`creationChainDiscovery.test.ts` 加 episode 派生用例（结构化节点 / 缺 script / 非法集号 / 混合形态）。
4. 验证：`NODE_OPTIONS= ./apps/server/node_modules/.bin/vitest run packages/shared/src/creationChain` + `tsc --noEmit`（shared）。

## M2 server：assertEpisodeScope S5 分支 + hold 过滤

1. `assertEpisodeScope`：S5 时节点映射源改 `impact.found`（`episodeScopedImpact` 的 preview 快照发现结果），匹配 `f.episode === k`；无匹配 ⇒ `episode_node_not_found`；其余 reason 复用；
2. hold 分支（`executeDiscoveredStage` ③'）：S5 时该集产物过滤 + 内容摘要同口径（单节点 hash / 多节点排序数组 hash）；
3. 测试（`creation-chain.discovery.test.ts` 新 describe）：AC-1–AC-6；
4. 变异自检：§5.8 M1/M2/M3（改回缺陷形态 ⇒ 对应 AC 必红；改完回读验证零残留）。
5. 验证：链相关全量回归 + server `tsc --noEmit`。

## M3 web + skill

1. `CreationChainStrip.vue`：`isPerEpisodeStage` 加 `'S5'`；`CreationChainStrip.test.ts` 加入口断言；`vue-tsc -b`；
2. `skills/drama-storyboard/SKILL.md`：「按集分镜协议」小节 + 变更记录（不改数字判据、不动既有章节）。

## M4 文档门禁与 PR

1. `verify-spec-figures` 全绿；`docs/README.md` 登记两行（规格 + 计划）；
2. 提交推送开 PR，CI 绿后等用户授权合并；
3. 合并后：deploy.yml 自动发 api/web（`apps/**` 命中 paths）⇒ 上线取证（dist 特征：`CHAIN_PER_EPISODE_STAGES` 含 S5 的编译产物 / web chunk S5 按集按钮）+ O-1 只读统计复核。
