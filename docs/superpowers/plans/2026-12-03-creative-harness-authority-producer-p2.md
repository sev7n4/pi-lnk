# P2 实施计划：authority 生产者（视频帧锚权威）

> 规格：`docs/superpowers/specs/2026-12-03-creative-harness-evidence-failclosed-design.md` §5.2（P1 刀位被 P1 实施诚实搁置的生产者侧，用户 2026-12-04 指定推进）。
> 基线：master `6d0eeba9`（#1056）；分支 `feat/harness-authority-producer`；worktree `.worktrees/harness-authority-producer`。
> 用户已授权全链：实施 → PR → CI → 合并 → 部署 → 生产复测。

## 0. 第一原则：等价物检索结论表（禁造数 / 禁自报）

| 候选事实源 | 检索结论 | 判定 |
|---|---|---|
| `resolveVideoModeForProvider` 结果（`material.service.ts:1240`） | 服务端已解析的显式/回退模式，闭集 `text_to_video/image_to_video/first_last_frame/reference_to_video`（`:117–130`） | ✅ 唯一可用的模式事实 |
| `effectiveBundle.images`（`built.effectiveReferenceBundle`，`:1296`） | 实际送达 provider 的参考图有序集合（`buildVideoReferenceBundle` 保 refKey 顺序） | ⚠️ 仅作辅助；**(mode,count) 二元派生已被 review C1/I1/I2 证伪**（apimart FLF∧3~9 图无帧角色、agnes2.5 单图=reference） |
| **`built.meta.frameRoles`（本刀新增的 adapter 投影）** | generation-adapter 在 5 处 `imageWithRoles` 实际赋值点写入（apimart_first_last 双帧 / seedance 单图 i2v / fal 单图起帧+双图双帧 / minimax FLF 双帧+单图起帧）；**authority 派生的单一出处**，不复制 wire 判据（避免与 #1056 `effectiveNativeMode` 双判据分歧） | ✅ 唯一派生源 |
| `built.meta.effectiveNativeMode/modeReason`（#1056） | 统一选模裁决事实，同一条 metadata 已落盘 | ✅ 已落盘（本刀不重复消费，frameRoles 与其天然一致：同一 adapter 内产出） |
| `lastFrameUrl`（provider 返回，`:1340`） | 尾帧产物 URL，已在 metadata | 仅旁证，不作为维度事实 |
| `SidebarAttachment.role` | 只有 `'product' \| 'model'`（电商图语义，`agent.controller.ts:72`），无 face/scene/prop 语义 | ❌ 不派生 face/scene/prop（禁造数） |
| `GenerationRefPayload` | 仅 `refKey/mediaType/label/text/url`（`nodeRefs.ts`；refKey 前缀=媒体类型非权威维度） | ❌ 无维度语义 |
| `pinnedVersion` 事实 | `refs` 无版本；`Shot.pinnedAssetId` 无写者（grep 仅 oracle 读取）；版本链 `parentVersionId` 在 studio 编辑域不覆盖 shot 视频 | ❌ 不写 pinnedVersion ⇒ oracle `pinned=false`，gate 如实报「未验收或未钉版本」——这是诚实 fail-closed，不是缺陷 |
| oracle 消费面 | `agent-canvas-tools.service.ts:3834` `parseMaterialMeta` 只摘 authority（P1 已上）；`judgeAuthorityRef` 输入 `{dimension, materialId, accepted, pinned}` | ✅ 零 oracle 改动 |

**语义拍板（记录在案）**：authority 记录挂在**视频产物 Material** 上，含义 =「该素材在本镜头的 X 维度上由服务端解析出帧锚」（FLF 首尾图 / I2V 单首图）。与 D-1「胜出素材=母版」的偏差理由：shot.materials 是 oracle 唯一输入面，而引用图多为画布节点（无 Material 行可回写）；按 url 反查源 Material 行会被 `resolvePublicMediaUrls` 重写破坏匹配（`:1223–1229`），不可靠 ⇒ 驳回。face/scene/prop 留待「参考权威矩阵」后续特性，本刀不实现。

**边界（不写 authority 的路径）**：图生成完成点（`:1108`，无帧语义）；`runVideoGeneration` 的 fallback_pending 写点（`:1403`，非 completed，oracle accepted=false，无意义）；studio.service 路径（Material 无 shotId，不入 oracle 面）。

## 1. 改动面（4 文件，零新增表/工具/字段/事件/指标）

| Task | 文件 | 内容 |
|---|---|---|
| T1 | `packages/agent/src/studio/video-refs.ts` | `FrameRoles` 类型 + 纯映射 `deriveFrameAuthority(frameRoles)`：`'first_last'` ⇒ 首尾帧各 primary；`'first'` ⇒ 首帧 primary；其余 ⇒ `undefined`（映射零判据复制） |
| T1 | `packages/agent/src/studio/generation-adapter.ts` | `AdapterMeta.frameRoles?: FrameRoles` 投影：在 5 处实际赋 `imageWithRoles` 的分支写入（apimart_first_last / seedanceSingleI2v / fal 单图+双图 / minimax FLF+单图）；meta 字面量并入 |
| T1 | `packages/agent/src/studio/generation-adapter.test.ts` | 投影钉住：FLF∧2 ⇒ first_last、**FLF∧3 ⇒ 无 frameRoles（C1 负例）**、seedance 单图 i2v ⇒ first、**agnes2.5 单图 ⇒ 无（I2 负例）**、fal 双图/单图 |
| T1 | `packages/agent/src/studio/video-refs.test.ts` | 上述全分支 + 与 `parseMaterialMeta` 往返（authority 产出必须过 D-1 schema 闭集） |
| T2 | `apps/server/src/canvas/material.service.ts` | 成功完成块（`status:'completed'` 的 `updateMany`）metadata spread 并入 `...(frameAuthority ? { authority: frameAuthority } : {})` |
| T2 | `apps/server/src/canvas/material.service.test.ts` | 接线测试：video describe 内补 prisma mock `material.findFirst`（返回 generating）+ `material.updateMany`；三条用例（FLF 2 图 / 无显式模式 1 图⇒image_to_video / 纯文本⇒无 authority 键） |

## 2. Review Focus（供 fresh reviewer）

1. `deriveFrameAuthority` 是否零造数（不从 label/prompt/url 反推任何语义）？
2. 接线点是否唯一且只影响 completed 路径（fallback/取消/退款路径 metadata 不被污染）？
3. authority 键会不会与 `applyChargeMeta` / 诊断键 spread 冲突（键名碰撞覆盖）？
4. oracle 消费端是否真无需改动（P1 parser 已只摘 authority）？
5. 未写 pinnedVersion ⇒ `pinned=false` ⇒ 声明过闸必 reject「未钉版本」——确认这是本刀预期（不是回归），且不影响非声明路径（acceptance 声明才触发 oracle）。
6. 零新增约束复核（无 migration / 无新工具 / 无新事件 / 无新指标）。

## 3. 质量门

- RED→GREEN（T1/T2 各自先测试后实现）；mutant ≥2（删 FLF 分支 ⇒ shared+server 双 RED；删 spread ⇒ wiring RED），恢复零残留。
- 全量：packages/agent + apps/server vitest 全绿（`--maxWorkers=1 --no-file-parallelism`），两端 tsc 零新增错误。
- 交付边界：本地提交 + PR + CI + 合并 + 部署 + 生产 dist 行为复测（已授权）；`docs/README.md` 登记与索引重跑随 PR 一并入库。

## 4. 环境备忘

- vitest：`env -u NODE_OPTIONS PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH" pnpm exec vitest run <file> --maxWorkers=1 --no-file-parallelism`。
- server 测试先 `pnpm exec prisma generate`（新 worktree）。
- zsh 变量冒号陷阱：`git show ${REV}:path` 必须花括号。
