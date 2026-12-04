# 创作域 Harness · 遗留③ agnes keyframes/legacy wire 补 frameRoles 投影（实施计划）

> 日期：2026-12-04 · 基线：master `5d0baaf0`（#1059 P2 squash）· 分支：`feat/harness-frameroles-agnes`
> 父规格：`docs/superpowers/specs/2026-12-03-creative-harness-evidence-failclosed-design.md`（方案 B P2）
> 前序：P2 计划明确遗留「agnes keyframes/legacy wire 已真实锚定但无投影（诚实少报），后续在该赋值点补 frameRoles 即可」。

## 第一原则：等价物检索结论表

| 候选 | 结论 |
|---|---|
| `FrameRoles` 类型 + `deriveFrameAuthority` 纯映射（P2 已落 `video-refs.ts`） | ✅ 完全复用，零新增类型/字段/映射 |
| `material.service.ts` 成功完成块 authority 并入（P2 已落） | ✅ 无需改动——meta.frameRoles 一旦投影，下游自动产出 authority |
| provider 事实源 | ✅ `video-provider.ts` agnes2.5 keyframe 分支显式 `body.first_frame=images[0]/body.last_frame=images[末]`；legacy `useKeyframes` 分支 `extra_body.mode='keyframes'`（上游 keyframes 语义=首尾帧）——两处 wire 均为真实首尾帧锚定，投影有据，非造数 |

**净新增：0 字段 / 0 类型 / 0 引擎。仅 2 行赋值 + 测试。**

## 改动

| Task | 文件 | 内容 |
|---|---|---|
| T1 | `packages/agent/src/studio/generation-adapter.ts` | `agnes_single_image` wire 两处 keyframes 分支补 `frameRoles = 'first_last'`：① agnes2.5 `resolvedMode.nativeMode==='keyframe'`（显式 first_last_frame）；② agnes v2.0 legacy `imageCount>=2` |
| T1 | `packages/agent/src/studio/generation-adapter.test.ts` | RED→GREEN：agnes2.5 显式 keyframe（2 图）⇒ frameRoles='first_last'；agnes v2.0 legacy 2 图 ⇒ frameRoles='first_last'；**agnes2.5 单图 ⇒ 仍无（I2 负例保持，reference 模式非首帧锚定）** |
| T2 | `packages/agent/src/studio/video-refs.test.ts` | deriveFrameAuthority 往返已有，不重复 |

## 边界（不越界）

- agnes2.5 单图 = `nativeMode:'reference'`（#1054），参考图语义非首帧锚定 ⇒ 保持无投影（P2 I2 负例不回退）。
- agnes v2.0 单图（`imageCount===1` → `image` 字段 i2v）：本轮**不投影**——P2 生产断言与 plan 均未覆盖该点，其「单图 i2v 是否构成首帧权威锚定」待与 ① 版本钉住 / ② 维度契约同批拍板，避免单方面扩大 authority 面。

## 验证

1. TDD RED（2 新例 fail）→ GREEN；既有 69 例 + I2 负例不回退。
2. 变异自检：删任一 `frameRoles = 'first_last'` 赋值 ⇒ 对应新例转红。
3. `generation-adapter.test.ts` 全量 + `video-refs.test.ts` 全量。
4. `tsc --noEmit`（agent 包）干净。
