# 实施计划：Agnes Video 2.5 多图参考语义错配根治

> 配套规格：`docs/superpowers/specs/2026-12-03-agnes25-multi-reference-semantics-design.md`
> 基线：`master` @ `ba4787b0`（#1053 已合并上线）；隔离 worktree `spec-agnes25-reference`。
> ⚠️ 本计划先供评审；任何实现/合并/部署/生产复测按项目纪律另行授权。

## 步骤

### 0. 准备（已完成）
- [x] 生产取证：原会话 S4 prompt + 2 图 → `refWire=agnes_keyframes`、`scenario=S4`
- [x] #1053 上线后复测记录 `cmx7h5rv9000kpp01gkb9oukm`：无 `aspect_ratio` 400，但仍在 keyframe 通道
- [x] 代码定位：能力声明 / adapter / provider / UI 四处推导链
- [x] 一手文档调研：Seedance 2.0/2.5/2.5 Flash、MiniMax-H3、Agnes Video 2.5/2.5 Flash 的模式、role、容量与互斥规则（详见规格附录 A）
- [x] 等价物检索：复用 `VideoModelCapabilities`、`videoModeForbidsAspectRatio()`、`droppedFields`、`inferVideoDockMode()`
- [x] 隔离 worktree + 规格落地

### 1. 先定判据（TDD 红）
- [ ] `packages/shared/src/videoModelCapabilities.test.ts`
  - agnes 2.5：`supportsReferenceToVideo=true`、`supportsFirstLastFrame=true`、`firstLastFrameLabel='关键帧过渡'`、`maxImageRefs=5`
  - agnes v2.0：reference/first-last 能力保持 false，容量维持 8
  - H3 / Seedance 2.0：补 `supportsReferenceVideo/Audio`、`supportsFirstFrame`、模式容量断言
  - 新增 `resolveNativeVideoMode()` 判据矩阵（规格附录 A.4）：
    - 显式模式优先且过能力门；不支持则 fail-closed，不静默降级
    - role 提示 > 语义提示 > 数量兜底；`first_frame`+`reference_*` 同时出现 → 参数错误
    - agnes 2.5：无图→text；1 图→reference；2 图默认→reference；`first_last_frame`+2 图→keyframe；6 图→reference+截断
    - Seedance 2.0 单图→i2v（`first_frame` role）；H3 混合媒体总数 13→拒绝
- [ ] `packages/agent/src/studio/generation-adapter.test.ts`
  - 2.5 + 2 图默认 → `refWire!=='agnes_keyframes'`、`providerOptions.videoMode==='image_to_video'`、`meta.effectiveNativeMode==='reference'`、`modeReason` 命中语义/数量判据
  - 2.5 + 显式 `first_last_frame` + 2 图 → keyframe wire，且 `droppedFields` 含 `aspectRatio`
  - 2.5 + 6 图 → 截到 5，且 `droppedFields` 含 `referenceImages`
  - v2.0 + 2 图 → `extra_body.mode='keyframes'` 逐字段不变
  - Seedance 2.0 单图 → `imageWithRoles` 含 `first_frame`（不再误走 `reference_images`）
  - H3 12/13 个混合参考文件边界
- [ ] `packages/agent/src/tools/video-provider.test.ts`
  - 2.5 默认 2 图 → `body.mode==='reference'`、`body.images.length===2`、`body.aspect_ratio==='16:9'`
  - 显式 keyframe → `body.mode==='keyframe'`、无 `aspect_ratio`、仅 first/last
  - 文本 / 单图 / 5 图 / 6 图边界；H3 与 Seedance 既有 body 逐字段不回归
- [ ] UI 默认模式**不改**（决策修正）：`inferVideoDockMode.ts` 保持现状；能力层开放后 chip 自动可见，
  故 `inferVideoDockMode.test.ts` 现有断言全保留，无需新增「自动切参考」用例。
- [ ] 跑上述三个 test 文件（shared / adapter / provider）确认**红**。

### 2. 绿：统一判据接线（不新造引擎）
- [ ] `packages/shared/src/videoModelCapabilities.ts`：补齐三族能力布尔、模式容量、`ratioRule`、`firstLastFrameLabel`
- [ ] `packages/shared/src/videoModelProfiles.ts`：新增 `resolveNativeVideoMode()` 纯函数（与 `videoModeForbidsAspectRatio()` 同族），输出 `effectiveNativeMode + modeReason`
- [ ] `packages/agent/src/studio/generation-adapter.ts`：统一传 `videoMode`、消费统一判据定 wire，写 `effectiveNativeMode/modeReason` 与截断 `droppedFields`
- [ ] `packages/agent/src/tools/video-provider.ts`：`useKeyframe` 改正向判据；reference/keyframe/text 三分支保持；H3/Seedance body 不改
- [ ] UI 无源码改动：`supportsReferenceToVideo`/`supportsFirstLastFrame` 由能力层驱动 chip 可见，默认模式维持 `image_to_video`
- [ ] 跑步骤 1 三个 test 文件确认**绿**。

### 3. 变异自检（逐处回退必须转红）
- [ ] 回退能力布尔/容量 → shared 测试红
- [ ] 回退判据优先级（显式/role/语义/数量）→ shared 测试红
- [ ] 回退 adapter 的判据消费 → adapter 测试红
- [ ] 回退 provider 正向判据 → provider 测试红
- [ ] UI 无源码改动，无变异点
- [ ] 恢复后重跑确认绿（四处变异已实测全红、恢复全绿）。

### 4. 全量验证（本机 4 核，串行）
- [ ] worktree 依赖借用主仓 `node_modules`，跨包 `@lnkpi/*` 软链指本 worktree
- [ ] 定向 vitest → 全量 vitest：shared / agent / web
- [ ] `vue-tsc -b`（不加 `--noEmit`）；server 本刀无源码改动则以 CI 为准
- [ ] 检查 `metadata` 新字段只写不读，无 DB migration / runtime 改动

### 5. 提交 + PR（暂停点）
- [ ] commit：`fix(video): agnes-2.5 多图参考不再错走关键帧通道`
- [ ] 用 `gh api` 推分支 + 建 PR（git push 502 已知）
- [ ] 盯 CI 全绿 + mergeStateStatus CLEAN
- [ ] **暂停**：等用户单独授权后再合并 / 部署 / 生产取证复测

### 6. 授权后的生产取证
- [ ] 原会话原节点重新生成：断言 `effectiveNativeMode='reference'`、`modeReason`、2 图都送达、`aspect_ratio` 保留、成功出片
- [ ] 显式关键帧路径单独跑一次：断言无 `aspect_ratio`、无 invalid_input 回归
- [ ] 各抽一条 H3 / Seedance 既有模式生成，断言 body 逐字段无回归
- [ ] 核对积分扣费与退款无异常；写回当日日志

### 7. 下一阶段（只建模，不在本刀实现）
- [ ] Seedance 2.5 接入：`omni_reference_task_type=auto/reference/edit/extend`、`draft=true` 两阶段、30 图/10 视频/10 音频容量
- [ ] Agnes 2.5 Flash reference 模式接入 `audios` ≤3；非 Flash 接入 `videos` ≤1
- [ ] Agnes reference prompt 占位符与官方 `<Picture N>/<Audio N>` 对齐（需评估 prompt 兼容性）
