# 计划：Agnes 参考媒体扩展（第4刀）+ Seedance 2.5 前端任务类型接线

> 两刀独立分支并行实现（文件面零重叠）：`feat/agnes-ref-media`（shared+agent+docs）、
> `feat/seedance25-tasktype-ui`（apps/web）。基线均为远端 master `372dd334`（树 `7735e657`，
> 本地等价 commit `b5a96d04`）。各自 PR + CI 绿后暂停，合并-部署待单独授权。

## A. 第4刀（Agnes 参考媒体扩展）

1. TDD 先红（shared）：profile 位（flash `maxAudioRefs:3`；非Flash `maxVideoRefs:1`+`maxAudioRefs:3`）+ 回归锁。
2. adapter（agent）：agnes 分支 drop 规则 ×3（非 reference 模式 / 无图 / 正常透传）。
3. provider：`buildAgnes25VideoBody` reference 分支送 `audios`（flash+非Flash）、`videos`（非Flash，`{url}` 对象）；keyframe 兜底不送。
4. prompt：`ensureAgnesRefTags` + `buildAgnesRefConsistencyBlock` + `buildEffectiveVideoPrompt` agnes 三分支；keyframe 切首尾帧块。
5. 变异自检 ×4 转红恢复；shared/agent 全量 + 三包 tsc。
6. REST 推分支（blob `-F`）→ PR → CI 盯绿 → 暂停。

## B. 前端接线（Seedance 2.5 任务类型）

1. TDD 先红（web）：chips 渲染条件 / edit 强制 adaptive+(-1) / 禁用态 / 切模型清空。
2. `studio-api.ts` + `useNodeGeneration.ts`：payload 透传 videoTaskType/draft + 断言。
3. 变异自检 ×2 转红恢复；web 相关测试 + web tsc。
4. REST 推分支 → PR（base=master）→ CI 盯绿 → 暂停。

## 风险与注意

- `gh api -f content=@file` 假 blob 坑：blob 必须 `-F`。
- 本地无远端 `372dd334` 对象（fetch 502），基线用本地 `b5a96d04`（树一致）；PR tree 用
  base_tree=远端 master 树 `7735e657` 构造。
- worktree vitest 无 .bin：`node node_modules/vitest/vitest.mjs` 直调；agent/server 构建
  `node node_modules/typescript/bin/tsc -b`；web tsc 用 `vue-tsc`（node_modules 真目录逐项软链）。
- 通用一致性块 `buildVideoRefConsistencyBlock` 同时服务 seedance（@Image 措辞=上游对齐），
  **不得改它**——agnes 一致性块单独新增函数。
