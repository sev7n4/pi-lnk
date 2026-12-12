> **归档说明（2026-12-13 恢复入库）**
> 本文件曾一度掉档（不在 master 历史中），由 `docs/recover-dropped-specs-2026-12-12` 分支恢复。
> 状态核对（2026-12-13）：本账本记录的**全部产物均已在 master**
> —— `services/pi-runtime/src/tools/canvas-write.ts`（P0-a/P0-b）、
> `packages/shared/src/videoPromptSlotContract.ts`（P1；账本中的路径为旧路径，现位于 shared）、
> 对应规格/计划 `docs/superpowers/{specs,plans}/2026-12-02-propose-gate-hardening-*.md`。
> ⇒ 本文件保留为**历史实施账本**（追溯价值：事故形态、验证口径、环境坑），不作现状描述。

# 2026-12-02 propose 门禁短路硬ening + start 分派 fail-closed 账本

## 背景锚
- 生产实证会话 cmx4a7qh001jkq601q0a6zq8z（EP 双故障）：D1=8 次 propose 全部 4.05s 整点 rejected（门禁短路漏进阻塞窗）；D2=6 个 video 节点被 `??"image"` 兜底派发 start-image-generation 出 PNG 假视频（33 积分/个）。
- 基线：远端 master f14f8f37（本地无对象，worktree 基于同树分支头 72a561e4）。

## 实施（TDD）
- Task1 P0-a：canvas-write.ts propose 工具通用 `confirmed:false` 短路（missing_refs 专属观测保留；其余 reason 结构化透传 `{ok:false,confirmed:false,reason,message}` + errorCode=reason，retryable:false，绝不进阻塞窗/不发 waiting_user）。红→绿。
- Task2 P0-b：start 分派三段判定——summary.type∈{video,text,audio,image} 直用；否则 get-node 读节点真实 type 兜底；仍不可解析 fail-closed（started:false，errorCode=start_type_unresolved，零 start-* 调用）。红→绿。
- Task3 P1：videoPromptSlotContract.ts 三条 missing_object_slot_section 消息点名反模式 `(P1, image-xxx)` + 合法行式示例；drama-motion-video/drama-storyboard SKILL.md 同步禁令；runtime VIDEO_MOTION_CONTRACT_REMINDER 加禁令（超 340 预算后压缩，len=336≤340）。

## 验证
- canvas-write.test.ts 100/100（新增 5 用例：D1×3 + D2×2）；video-prompt-contract 6/6；shared videoPromptSlotContract 14/14（新增 EP 事故形态回归锚用例）；server slot-gate 6/6；pi-runtime tsc --noEmit 干净；verify-video-prompt-preset-docs OK。
- pi-runtime 全量 2213 用例：两轮分别偶发 1 例（ensureRoot 补建 79s / 官方 filesystem MCP 81s，均为 stdio spawn 网络型），单独复跑均过，基线同样单独过——判定环境偶发非回归。

## 工装备忘
- pi-runtime 测试 = node24 + `node --import tsx --test`（非 vitest）；shared/server 用各自 node_modules/.bin/vitest + `env -u NODE_OPTIONS`。
- worktree 依赖：各包 node_modules 逐项 symlink 主仓 + `.bin`（注意 `ls` 不显示 dotfile）；apps/server 的 @lnkpi/* 必须是 **4 级 up 相对 symlink**（../../../..=worktree 根）指向 worktree 自己的 packages——cp -RL 真实目录会被 vite 当 node_modules 内文件跳过 TS 转换报 Parse failure；3 级 up 会解析到 apps/packages 不存在。
- TDD 红灯形态注意：P0-a 用例在旧实现下会真走 30min 阻塞窗（测试文件整体 SIGTERM）——这是缺陷本身的活体展示。

## 上线闭环（2026-12-02 15:00~16:20 CST）
- PR #1050 CI 绿 → squash merge master=`d1b7c979` → master CI+Deploy 双绿 → runtime-deploy run 46832743768（API 直批 `POST .../runs/{run_id}/pending_deployments` 一次成功）→ success。
- 生产取证全绿：runtime image/env/healthz 三重 `d1b7c979`（readyz 200）；runtime dist `start_type_unresolved`+`gate && gate.confirmed === false` 命中；API `lnkpi-api:d1b7c979...`；`/app/packages/shared/dist/videoPromptSlotContract.js` 含 3 处「逗号括号清单」+`(P1, image-xxx)`。
- EP 会话（cmx4a7qh）真实复测（17279698698，CDP+服务端事件流）：
  - 第 1 轮：propose 被门禁短路 → 结构化 `{ok:false,confirmed:false,reason:missing_object_slot_section}` + P1 反模式消息；**零 waiting_user、零 4s 自动取消**（D1 根治实锤）。模型随后 load_skill→list presets→set preset→自纠重写对象引用段（修复链按设计走通）。
  - 同轮重提被「本轮已提议过并已结算」闸拦（既有防重复设计：短路后须新 turn）。
  - 第 2 轮：模型把 refKey 写成 `E3`（非法前缀）→ 门禁再拒（正确行为）。
  - **遗留缺口 P2 候选**：门禁消息未告知合法 refKey 前缀集合（[IVAT]）与节点实际绑定 refKey 清单，模型连续发明 E3/全 node id 自纠失败，最后由复测者直接 PATCH prompt 为 `分镜(I1)=定场参考` 才通过。建议：消息模板带上「合法前缀 I/V/A/T」+ 从节点 refs 注入实际 refKey。
  - 第 3 轮（prompt 修好后）：propose 一次通过 → waiting_user 卡**存活不自动取消** → 探针 /answers 确认 → **DB 权威记录 `kind=video, model=agnes-video-2.5-flash, status=generating`**，节点 `generating` + `proposalEpoch=1` 落上（D2 根治实锤：不再派发 image 通道）。
- 工具沉淀：`/tmp/ep-retest-probe.mjs`（现有会话复测探针：FAB 开栏→composer 发消息→事件流判据→/answers 自动确认→DB 取证）；headless Chrome 启动可能 >15s（launch 轮询 30×500ms 不够时直接重跑即可）。
- 本机磁盘满（55MB 余）致沙箱启动失败：已清理本会话自建 /tmp chrome profile（~1GB）恢复。

## T 槽根治刀（2026-12-02 17:31~18:10，PR #1052 待合并授权）
- 用户场景证伪 #1047「T1 不进视频模型」：#1047 只看 buildVideoReferenceBundle 媒体束层，漏看 resolveMergedPrompt→mergeRefsToPrompt 合并层（video system prompt LLM 归纳/fallbackConcat）。生产取证 80 会话：93 视频节点仅 1 个连 T 且脏数据=视频路径 merge 从未真实跑过。
- 实施（worktree feat/video-text-ref-verbatim，commit 7e4c2c59，远端 ba3b3b1e，PR #1052）：
  - merge-refs strategy:'verbatim'（fallbackConcat 格式，mergedVerbatim:true 三态可区分），默认 merge 零变化；
  - studio.service(2202) + material.service(1247) 两个视频合并点传 verbatim；
  - contract 删 textSlots 硬拒；拒回消息加 PREFIX_HINT + formatBoundRefs（E3 形态真实落点是「对象引用段为空」分支，提示已覆盖）；
  - 三份 drama skill T1 表述改写；两份规格文档入库。
- 测试：shared 17/17、agent 13/13、slot-gate 7/7（T1+I1 preset 组合全链路过闸）、studio+canvas 362/362；tsc -b 过；CI 4/4 绿（Build monorepo/Docker/spec figures/rollback guard）。
- 生产取证判据（合并部署后）：EP 会话 text 节点连线 T1+I1/I2/I3 → 最终提示词含【T1· 全文段 + motion 七段，T 槽零拒回；需先核 generationRecord.prompt 落盘的是 merged 后内容还是原 prompt。
- 环境坑：worktree 需 pnpm install + prisma generate（生成物位置不对，从主检出复制 node_modules/.pnpm/@prisma+client*/node_modules/.prisma 才行）；Bash cwd 每次调用重置回主检出——所有 git/pnpm 操作必须显式绝对路径（git -C / pnpm -C）；主检出 master 有他人未提交改动（connectors/web 8 文件+e2e 脚本），严禁在主检出 git add -A（本次误提交已 reset HEAD~1 完整还原）。
