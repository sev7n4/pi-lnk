# 统一视频选模判据设计（第1刀）

> 基线：`master` @ `b78ac75`（已合入 #1054 多图归位 + #1055 runtime P0）
> 配套规格：`2026-12-03-agnes25-multi-reference-semantics-design.md` 附录 A.4/A.5
> 结论口径：**代码可证** / **生产实测**（#1054 复测 `cmx7lz6xm...` 真实出片）/ **官方文档可证**（附录 A）

## 1. 问题：目标态判据仍缺统一入口

规格 A.4 定义「Agent 按上游节点语义 + 显式参考内容 + 模型能力选模」的 5 级判据，但探查发现：
判据散落 **6 处**，且无一处实现 A.4 的 role/semantic 优先级或 fail-closed 能力门：

| # | 位置 | 性质 |
|---|---|---|
| 1 | `packages/shared/src/videoGeneration/resolveCanonicalVideoRequest.ts:42` `inferVideoMode` | canonical 层 |
| 2 | `apps/server/src/studio/video-generation-request.util.ts:39` `inferVideoMode` | **重复实现** |
| 3 | `apps/server/src/studio/studio.service.ts:222` `resolveStudioVideoMode` | **重复实现** |
| 4 | `apps/server/src/canvas/material.service.ts:117` `resolveVideoModeForProvider` | **重复实现** |
| 5 | `apps/web/src/composables/useUpstreamNodeContext.ts:135` `resolveVideoMode` | 前端 fallback |
| 6 | `apps/web/src/components/canvas/dock-studio/panels/inferVideoDockMode.ts:12` `inferVideoDockMode` | 前端能力纠偏 |

原生模式判据另有 `resolveAgnesNativeMode`（shared，仅 agnes 2.5）+ 各 provider 内分派（agnes/h3/apimart）。
**用户可见后果**：用户 prompt 写「保持主体身份一致」(S4 参考语义) 但模型不支持参考时，系统静默降级到首尾帧，
既不报错也不落 `modeReason`，agent 无法复算「为什么选了这个模式」。

## 2. 第一原则 + 等价物检索结论（不重复造轮子）

| 规格 A.5 规划字段 | 等价物（已存在） | 结论 |
|---|---|---|
| `supportsReferenceVideo` | `VideoModelCapabilities.supportsVideoRef` | ❌ **不新建**，直接复用 |
| `supportsReferenceAudio` | `VideoModelCapabilities.supportsAudioRef` | ❌ **不新建**，直接复用 |
| `maxRefsPerMode` | `profile.maxImageRefs/maxVideoRefs/maxAudioRefs` + `videoModeForbidsAspectRatio()` | ❌ **不新建**，容量已在 `clampVideoGenerationInput` 收敛 |
| `ratioRule` | `profile.allowedAspectRatios` + clamp 就近回落 | ❌ **不新建** |
| H3 混合媒体 ≤12 | `MINIMAX_H3_REF_LIMITS` + `assertMiniMaxH3ReferenceLimits()` | ❌ **不重造**，只补 adapter 层回归锁 |
| Seedance 单图首帧 | `imageWithRoles[{role:'first_frame'}]`（apimart provider 已支持该字段） | ✅ **接线**：adapter 改写 roles，provider 零改动 |
| `resolveNativeVideoMode` | 无等价物（现有 6 处只解 canonical mode，无 role/semantic/fail-closed） | ✅ **新建唯一纯函数**，落在 shared，与 `resolveAgnesNativeMode` 同族 |
| `supportsFirstFrame` | 无等价物 | ✅ **新增 1 个能力位**（Seedance/H3/Agnes2.5=true） |
| `singleImageNativeMode` | 无等价物（agnes2.5 单图走 reference、H3/Seedance 走 i2v 的真实语义差异） | ✅ **新增 1 个语义位** |

净新增：**1 个纯函数 + 2 个能力字段**；其余全部接线/复用。

## 3. 目标 / 非目标

**目标**
1. shared 新增 `resolveNativeVideoMode({capabilities, explicitMode, roleHints, semanticHints, counts})`
   → `{nativeMode, reason, supported, error?}`，实现 A.4 的 5 级判据与 fail-closed 能力门。
2. 能力层补 `supportsFirstFrame`、`singleImageNativeMode`，让 agnes 2.5 单图 reference 与 H3/Seedance 单图 i2v 的差异可被判据表达。
3. adapter 消费统一判据写 `effectiveNativeMode/modeReason`（保持 #1054 既有 meta 契约不变），
   并把 `effectiveNativeMode` 透传给 provider，消除 refWire 未传导致的隐性双通道。
4. Seedance 2.0 单图 `image_to_video` 走 `first_frame` role（官方语义：单图 i2v 应锁定首帧）。
5. H3 混合媒体 ≤12 补 adapter 层 12/13 边界回归锁（既有 assert 不重造）。
6. 测试：shared 判据矩阵、adapter 透传与 Seedance 单图、provider 消费 effectiveNativeMode；
   四处变异自检；全量 vitest + tsc。

**非目标**
- 不改 #1054 已验证的 agnes 2.5 生产行为（2 图默认 reference、显式首帧 keyframe、aspect_ratio 保留）。
- 不改 Seedance/H3 各 provider 请求体构造函数（只改 adapter 传入的 options）。
- 不做 Seedance 2.5 `draft/edit/extend`（第3刀）、不做 Agnes 音视频参考（第4刀）。
- 不改 UI 默认模式（#1054 PM 决策：chip 可达但默认不变）。
- 不改 6 处重复 `inferVideoMode` 中的 apps/server 与 web 副本（属 canonical 层，另行规格；本刀只建统一入口并让 adapter 消费）。

## 4. 方案

### A. `packages/shared/src/videoModelCapabilities.ts`
- `VideoModelCapabilities` 新增：
  - `supportsFirstFrame: boolean` — 单图首帧锁定能力（Seedance/H3/Agnes2.5=true；agnes2.0/fal/legacy=false）。
  - `singleImageNativeMode: 'i2v' | 'reference'` — 单图原生模式（agnes2.5=reference；其余=i2v）。
- `resolveVideoModelCapabilities()` 按 family 填值，不改既有字段。

### B. `packages/shared/src/videoModelProfiles.ts`
- 新增纯函数 `resolveNativeVideoMode(input)`（输入/输出见 §3.1），5 级判据：
  1. **显式模式**（`first_last_frame`/`reference_to_video`/`text_to_video`）：过能力门；不支持 → `supported:false` + 可操作 `error`（fail-closed，禁止静默降级）。
  2. **role hints**：`first_frame`+`last_frame` → first_last/keyframe；`reference_*` → reference；两者同时 → conflict + fail-closed。
  3. **语义 hints**：`referenceConsistency` → reference；`transition` → first_last；`audioReference` → audio_ref（过能力门）。
  4. **数量兜底**：0 media → text；1 图 → `singleImageNativeMode`；2+ 图 → reference（若支持）否则 first_last；有视频 → reference（若支持）。
  5. **能力门**：最终 nativeMode 必须过 `capabilities` 对应布尔，否则 fail-closed。
- 判据内部对 agnes 2.5 委托既有 `resolveAgnesNativeMode`（单一真相源，不重复实现 agnes 逻辑）。

### C. `packages/agent/src/studio/generation-adapter.ts`
- 调用统一判据，写 `meta.effectiveNativeMode/modeReason`；`supported:false` 时抛可操作错误（不静默降级）。
- `VideoProviderGenerateOptions` 新增 `effectiveNativeMode?`，把判据结果透传给 provider。
- apimart 分支：单图 `image_to_video` 且 `supportsFirstFrame` → `imageWithRoles=[{url,role:'first_frame'}]`。

### D. `packages/agent/src/tools/video-provider.ts`
- `VideoGenerateOptions` 新增 `effectiveNativeMode?`；`buildAgnes25VideoBody` 的 `useKeyframe` 优先消费
  `options.effectiveNativeMode==='keyframe'`，无值时保留原正向判据（向后兼容）。
- 消除「adapter 算 keyframe 但 refWire 未传 provider」的隐性双通道。

### E. H3 ≤12 回归锁
- adapter 测试补 `reference_to_video` 下 12 个混合文件 accept、13 个 reject（复用既有 assert，不新增实现）。

## 5. 验收判据

1. shared：`resolveNativeVideoMode` 判据矩阵覆盖 5 级 + fail-closed + agnes 委托一致性；`supportsFirstFrame`/`singleImageNativeMode` 三族填值正确。
2. adapter：agnes 2.5 2 图默认仍 `effectiveNativeMode='reference'`、`modeReason='count:multi_image'`、`refWire='agnes_single_image'`、`aspect_ratio` 保留（#1054 不回归）。
3. adapter：Seedance 单图 `image_to_video` → `imageWithRoles` 含 `first_frame`。
4. adapter：H3 12 accept / 13 reject；显式不支持模式 fail-closed（有 error，不静默降级）。
5. provider：`effectiveNativeMode==='keyframe'` 时走 keyframe body（无 aspect_ratio），无该字段时行为不变。
6. 变异自检：回退判据优先级/能力位/adapter 消费/provider 消费四处，对应测试转红。
7. 全量：shared + agent vitest 全绿、两包 tsc 干净、CI 全绿。
