# Preset Prompt Discovery Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复 v1 preset 体系的确定性契约缺口：模型侧无权威值域下发通道（7 次调用全失败的根因）。落地 label 单值契约、discovery 工具、allowed 清单错误、blocks 兑现、概念消歧与防劣化门禁。

**Architecture:** Nest 内部 catalog 端点为单一真相源 → runtime `list_video_prompt_presets` 透传；`set_video_prompt_preset` 改 label 单值，runtime 直传 Nest，服务端 `getVideoPromptPresetByLabel()` 解析成 canonical `{id,resolved}` 落盘；contract 错误带 allowed 清单；service 返回 blocks；after_tool 补顺序与引用段指引；golden 可达性测试防漂移。

**Tech Stack:** TypeScript、Vitest、NestJS DTO/ValidationPipe、TypeBox tools、tsx 文档校验脚本。

**Spec:** `docs/superpowers/specs/2026-12-01-preset-prompt-discovery-fix-design.md`

## Global Constraints

- 分支：`fix/preset-prompt-discovery`；worktree：`.worktrees/professional-video-prompt-preset`；基线：远端 master `2f890fa66b60748d397295b88829d46515b56be9`。
- 先写失败测试观察 RED 再实现；所有新函数/端点/工具有测试。
- 落盘数据形态不变：`node.data.videoPromptPreset = {id,resolved}` canonical；contract auto 分支保留兼容。
- 本机测试：`export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH` 且 `env -u NODE_OPTIONS ... --maxWorkers=1 --no-file-parallelism`。
- prompt-registry 改动必须同步预算/hash/fallback；只改 3 个 drama skills。
- 用户已授权全链路：提交→PR→CI→合并→部署→生产取证→真实复测。

## Review Focus

- label 非法时错误必须含该维度全部合法 label；不得静默近似匹配。测试：label 直传非法。
- discovery 工具不得漏维度/漏 camera；schema 未登记常驻则不可达。测试：catalog 端点 + tiering。
- blocks 必须与 markers 同源（`resolveVideoPromptPreset` 单次计算）。测试：service 返回值。
- 既有 `{id,resolved}` DTO 与 auto 校验分支不得被破坏。测试：既有 server/shared 测试全绿。

---

### Task 1: shared — label 解析与 formatPresetCatalogForSystem

**Files:**
- Edit: `packages/shared/src/videoPromptPresetCatalog.ts`
- Test: `packages/shared/src/videoPromptPresetCatalog.test.ts`

**Interfaces:**
- Produces: `formatPresetCatalogForSystem()`（四维摘要 + camera 白名单文本）、`resolvePresetSlotFromLabel(dimension, label)`（label→`{id,resolved}`，非法返回 null）。

- [ ] 失败测试：format 输出含每维计数与首个 label；resolve 合法 label 得 id；非法 label 返回 null。
- [ ] 实现并保持既有导出不变。

### Task 2: shared — contract 错误带 allowed 清单

**Files:**
- Edit: `packages/shared/src/videoPromptPresetContract.ts`
- Test: `packages/shared/src/videoPromptPresetContract.test.ts`

- [ ] 失败测试：ID 不在 catalog / auto 未解析 / resolved 不等 / 相机非法，消息均含合法 label 或白名单；缺 marker 消息含期望 marker 原文。
- [ ] 实现清单拼接（复用 catalog labels；控制消息长度）。

### Task 3: server — catalog 端点 + label 直传 DTO

**Files:**
- Edit: `apps/server/src/agent/agent-canvas-tools.controller.ts`、`agent-canvas-tools.service.ts`
- Test: `apps/server/src/agent/video-prompt-preset.service.test.ts`、`video-prompt-preset-gate.test.ts`

**Interfaces:**
- `GET /agent/internal/video-prompt-preset-catalog` → `{code:0,message,data:{dimensions:{style:[{id,label,descriptor}...]},color,composition,rhythm,camera:{body,lens,focal,aperture},summary}}`。
- `POST /agent/internal/set-video-prompt-preset` DTO 扩展：接受 `{style,color,composition,rhythm,camera,time_segments?}` label 直传形态（与既有 `{id,resolved}` 形态互斥）。
- `setVideoPromptPreset` 返回 `{nodeId,actions,markers,blocks}`。

- [ ] 失败测试：catalog 端点全量返回；label 直传解析落盘 `{id,resolved}`；非法 label 400 + allowed 清单；返回值含 blocks；既有 id 形态回归通过。
- [ ] 实现端点与 DTO 解析（label→id 用 Task1 的 resolve；非法时组 allowed 清单消息）。

### Task 4: runtime — list_video_prompt_presets 工具 + set 工具 label 化

**Files:**
- Edit: `services/pi-runtime/src/tools/canvas-read.ts`、`canvas-write.ts`、`tiering.ts`、`video-prompt-contract.ts`
- Test: `canvas-read.test.ts`、`canvas-write.test.ts`、`tiering.test.ts`、`video-prompt-contract.test.ts`、`config.test.ts`

- [ ] 失败测试：list 工具调 catalog 端点并透传；set 工具发送 label 单值形态；tiering 常驻集合含两工具；工具数量断言更新；after_tool 提醒含「先 list 后 set」「对象引用段 header」。
- [ ] 实现：list 工具（description 禁编造值）；set 工具 schema 改单值 label/白名单字符串，删 id/resolved/auto 模型面字段；`upsert_media_node` video 结果追加下一步指引。

### Task 5: skills + prompt-registry 消歧 + 文档契约

**Files:**
- Edit: `skills/drama-motion-video/SKILL.md`、`skills/drama-storyboard/SKILL.md`、`skills/drama-qc-review/SKILL.md`、`prompt-registry/rules/sidebar_vision.tail.md`、`scripts/verify-video-prompt-preset-docs.ts`、（如触发预算）`prompt-registry/MANIFEST.yaml`、`prompt-registry.fallback.ts`、`PROMPT_SPEC.md`

- [ ] skills：模板段改「先 `list_video_prompt_presets` 拿权威 label → `set_video_prompt_preset` 传 label → 按返回 blocks+markers 写 prompt（有参考第一行 `对象引用段：`）」。
- [ ] sidebar_vision 规则消歧；跑 verify-prompt-registry 预算/hash，红则同步。
- [ ] 文档契约脚本新增断言：discovery 工具登记、blocks 返回、allowed 清单、消歧规则、skills 新口径。

### Task 6: shared golden 可达性 + 全量验证

**Files:**
- Test: `packages/shared/src/videoPromptPresetContract.test.ts`（新增 golden describe）

- [ ] golden 测试：四维**每个 label** × camera 白名单笛卡尔抽样 → label 解析 → validate → markers → fixture prompt 断言全过；任一漂移即红。
- [ ] 全量：shared/server 定向 + runtime 全量 vitest、tsc（shared/server/runtime）、verify 脚本、`git diff --check`。

### Task 7: 提交-PR-CI-合并-部署-取证-复测

- [ ] REST 权威树提交 → PR → 40 位 SHA + `total_count` 轮询 CI → 红灯修复 → 全绿 squash merge。
- [ ] master CI/deploy/runtime 流水线全绿；生产取证（API 镜像、新端点 401/404 对照、runtime dist 工具断言、web 产物）。
- [ ] 真实账号 CDP 探针复测：preset 首轮成功、propose `pending_confirm`；清理探针现场，记录账本与记忆。
