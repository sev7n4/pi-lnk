# 实施计划：统一视频选模判据（第1刀）

> 规格：`docs/superpowers/specs/2026-12-03-unified-video-mode-selection-design.md`
> 基线：`master` @ `b78ac75`；隔离 worktree `.worktrees/unified-video-mode`，分支 `feat/unified-video-mode`。

## 步骤

### 0. 准备（已完成）
- [x] 数据流探查：`videoMode` 6 处判据、refWire 未传 provider 缺口、Seedance 单图走 image_urls、H3 ≤12 已有实现
- [x] 等价物检索：规格 A.5 的 5 字段中 4 个有等价物，只新增 1 纯函数 + 2 能力位
- [x] 规格落位（本文同目录 specs/）

### 1. 先定判据（TDD 红）
- [ ] `packages/shared/src/videoModelCapabilities.test.ts`
  - 三族 `supportsFirstFrame` / `singleImageNativeMode` 填值：agnes2.5=(true,reference)、seedance=(true,i2v)、h3=(true,i2v)、agnes2.0=(false,i2v)
- [ ] 新建 `packages/shared/src/videoModelProfiles.test.ts`（或并入 capabilities.test.ts）
  - `resolveNativeVideoMode` 5 级矩阵：
    - L1 显式 first_last_frame → first_last/keyframe + reason `explicit:*`；显式不支持（如 fal reference_to_video）→ supported:false + error
    - L2 roleHints：first+last → first_last；reference → reference；first+reference 同时 → conflict + supported:false
    - L3 semanticHints：referenceConsistency → reference；transition → first_last；audioReference 无能力 → fail-closed
    - L4 数量：0→text；1 图 agnes2.5→reference、h3→i2v；2 图→reference；有视频→reference
    - L5 能力门：判据结果与 capabilities 布尔一致
  - agnes 委托一致性：`resolveNativeVideoMode`(agnes2.5) 与 `resolveAgnesNativeMode` 同输入同 nativeMode/reason
- [ ] `packages/agent/src/studio/generation-adapter.test.ts`
  - agnes2.5 2 图默认仍 reference + aspect_ratio 保留（#1054 回归锁）
  - Seedance 单图 image_to_video → `imageWithRoles` 含 first_frame，`nativeParams.image_with_roles` 同步
  - H3 reference_to_video 12 混合文件 accept / 13 reject
  - 显式不支持模式 → 抛可操作错误（不静默降级）
  - `providerOptions.effectiveNativeMode` 透传正确
- [ ] `packages/agent/src/tools/video-provider.test.ts`
  - `effectiveNativeMode='keyframe'` → body.mode=keyframe 且无 aspect_ratio
  - `effectiveNativeMode` 缺省时行为与现状一致（正向判据兜底）
- [ ] 跑上述四个 test 文件确认**红**。

### 2. 绿：接线实现（不新造引擎）
- [ ] `videoModelCapabilities.ts`：加 2 字段 + 三族填值
- [ ] `videoModelProfiles.ts`：加 `resolveNativeVideoMode` 纯函数（agnes 委托 `resolveAgnesNativeMode`）
- [ ] `generation-adapter.ts`：消费判据写 meta + 透传 effectiveNativeMode；Seedance 单图 first_frame；fail-closed 抛错
- [ ] `video-provider.ts`：options 加 effectiveNativeMode，useKeyframe 优先消费
- [ ] 跑四个 test 文件确认**绿**。

### 3. 变异自检（逐处回退转红）
- [ ] 回退判据优先级（L1/L2/L3）→ shared 测试红
- [ ] 回退能力位填值 → shared 测试红
- [ ] 回退 adapter Seedance 单图 roles / 透传 → adapter 测试红
- [ ] 回退 provider 消费 effectiveNativeMode → provider 测试红
- [ ] 恢复后全绿。

### 4. 全量验证
- [ ] worktree 借主仓 node_modules + @lnkpi/* 软链
- [ ] 定向 → 全量 vitest：shared / agent（4 核串行）
- [ ] 两包 `tsc --noEmit` 干净
- [ ] 检查无 runtime 改动、无 DB migration

### 5. 提交 + PR（暂停点）
- [ ] commit + `gh api` REST 推分支 + 建 PR
- [ ] 盯 CI 全绿 + mergeStateStatus CLEAN
- [ ] **暂停**：合并/部署/生产取证按纪律单独授权

### 6. 授权后（第2刀生产验收）
- [ ] 显式关键帧路径复测 + H3/Seedance 无回归取证
