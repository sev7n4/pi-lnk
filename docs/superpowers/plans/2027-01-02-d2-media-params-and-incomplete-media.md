# 媒体节点参数面与半成品恢复（缺陷2）实施计划

规格：`docs/superpowers/specs/2027-01-02-d2-media-params-and-incomplete-media-design.md`
分支：`impl/media-params-incomplete`（worktree `.worktrees/d2-media`，基线 origin/master `93c7cbb0c`）

## 任务分解（TDD）

1. **server service**（`agent-canvas-tools.service.ts`）
   - `upsertMediaNode` 入参加 `imageAspect?` / `videoAspect?`；白名单 `SUPPORTED_ASPECT_RATIOS` fail-closed 400；错投（image_aspect×video 节点等）400
   - create 路径：imageAspect 直传 addNodesBatch item；videoAspect → `videoSettings: { aspectRatio }`
   - update 路径：合并 `data.imageAspect` / `data.videoSettings.aspectRatio`（保留既有 videoSettings 其余键）
   - 测试：AC-1/2/3/4
2. **server DTO**（`agent-canvas-tools.controller.ts`）：两可选字段
3. **runtime**（`services/pi-runtime/src/tools/canvas-write.ts`）：schema 两可选参数（描述带值集）+ execute 错投回喂 + body 透传；测试 AC-5
4. **Part B**（`incomplete-node.ts` + `agent.service.ts` finalizeTurn）
   - 纯函数 `collectUnsubmittedMediaNodeIds({ canvasActions, events })`
   - runFailed 分支并入并集标记；测试 AC-6/AC-7
5. **变异自检**（AC-8）：删白名单校验 / 反转 node_status 判据 ⇒ 必红还原
6. **门禁**：tsc（apps/server + services/pi-runtime + packages/shared）+ 相关目录 vitest + verify-spec-figures / verify-claims
7. **PR**：合并后 deploy.yml（apps/server/packages）+ runtime-deploy.yml（services/pi-runtime）两链；生产复测 = E2E 重跑「竖版海报」指令断言 `imageAspect=9:16` + draft 节点角标

## 纪律

- 白名单/判据全复用既有 SSOT（`SUPPORTED_ASPECT_RATIOS` / node_status 事件面），不新造字段
- 合并/部署需单独授权
