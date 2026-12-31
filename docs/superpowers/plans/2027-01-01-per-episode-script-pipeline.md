# 短剧逐集剧本流水线实施计划（P1）

> 状态：§14 三项已确认（2027-01-01）；M1–M5 已实现（代码 + skill 0.7.0 + 门禁 + web 标签），待 PR 合并与部署授权（**合并/部署/生产取证需单独授权**）
> 对应规格：`docs/superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md`
> 决策来源：`docs/discussion/2026-12-31-script-writing-skill-benchmark-review-discussion.md` §9/§10
> 分支约定：每个里程碑独立分支 + PR + squash merge；合并/部署/生产取证需单独授权。基线 origin/master `5dddfcb07`。
> 纪律：判据变更必须同步改测试并写明旧判据为何是假绿；提交前 `tsc --noEmit`（shared/server）与变更相关 vitest；门禁（`verify-drama-s3-layer`、`verify-drama-length-profile-contract`、`verify-spec-figures`）全绿。

## 里程碑总览

| # | 里程碑 | 产出 | 依赖 | AC |
|---|---|---|---|---|
| M1 | shared 纯函数与决策修订 | `classifyEpisodeSet`、`decideChainStep` 删除 S4 前置硬门 | — | AC-1/2/3（单元） |
| M2 | 冻结清单摘要 v2 | manifest hash、写路径收集全 S4 集、`verifyScriptFreeze` v1/v2 | M1 | AC-4/5 |
| M3 | 服务端逐集事实与闸 | partial/invalid 处理、S4 完成闸、批准事实按 intent、集数写回 | M1/M2 | AC-1/2/3/4/6/8/10 |
| M4 | skill 0.7.0 + 门禁同改 | 逐集协议、C2、账本、冻结文案；`verify-drama-s3-layer` 更新 | M1–M3 文案契约定稿 | AC-7/9 |
| M5 | web 标签与合并部署 | 新 reason 中文标签；合并部署（**需授权**） | M1–M4 | 全量 |

---

## M1 shared 纯函数与决策修订

**任务**
1. `packages/shared/src/creationChainDiscovery.ts`：新增 `EpisodeSetVerdict` 与 `classifyEpisodeSet(items, expected)`（判定序按规格 §5.2）。
2. `packages/shared/src/creationChainStep.ts`：③ 删 `confirmation === 'hard_freeze'` 的 pending 前置 handoff；保留 `hard_execute`；注释写明「S4 改为完成闸由服务发现后判（规格 §5.4）」。
3. 测试：
   - `creationChainDiscovery.test.ts`：新增 `classifyEpisodeSet` 全分支（empty/partial/complete/duplicate/gap/exceeds/expected≤1 回退）。
   - `creationChainStep.test.ts`：翻转「S4 pending 未批准 ⇒ handoff」为 `dispatch`；补「S7 未确认仍 handoff」「S4 stale 仍 `script_freeze_reconfirm_required`」。
4. 变异自检：删去重判重逻辑 ⇒ duplicate 用例必红；删缺口判定 ⇒ gap 用例必红；恢复 hard_freeze 前置 handoff ⇒ 翻转后的 dispatch 用例必红。

**DoD**：`pnpm --filter @lnkpi/shared` 相关 vitest 绿；`tsc --noEmit` 绿。

## M2 冻结清单摘要 v2

**任务**
1. `script-freeze-projection.service.ts`：
   - `computeScriptFreezeManifestHash(episodes)`（按 episode 排序 + `content.trim()`，复用 `computeScriptFreezeHash` 12 hex）；
   - `projectOnTextWrite`：改用 `discoverStageArtifacts(canvas,'S4')` + `classifyEpisodeSet`，非 complete 不冻；写 `lockedVersion: 2`；
   - `verifyScriptFreeze(story, discovered, expectedCount)`：v1（`lockedVersion===1`）旧 `.some`；v2 需 complete 且 manifest 相等。
2. 调用点 `creation-chain.service.ts` 两处改传 `discovery.found` + `episodeCount`（directive 路径按 `contents` 构造带 episode 的入参；无法给出 episode 时维持旧口径显式注释）。
3. 测试：v2 改 EP02 / 删 EP03 / 加 EP04 / 只改 EP02 不动 EP01 全红；v1 旧行为不回归；同集不同顺序 hash 不变。
4. 变异自检：`verifyScriptFreeze` 把 v2 退化成 `.some` ⇒ 指定用例必红。

**DoD**：上述测试 + `tsc` 绿。

## M3 服务端逐集事实与闸

**任务**
1. `executeDiscoveredStage` ④ 换 `classifyEpisodeSet` 四态处理（规格 §5.3）：`partial` 落 `running`（仅变化时写库）；`invalid` 三条新 reason（`episode_sequence_gap`/`episode_duplicate`/`episode_exceeds_expected`）；`empty` 走既有活性等待。
2. S4 完成闸（规格 §5.5 判定表）：`complete`+未批准 ⇒ handoff `script_freeze_required`；`complete`+已批准+`contentHash==null` ⇒ `running` + `script_finalize_pending`；摘要不符 ⇒ repair `script_modified_after_freeze`；相符 ⇒ done。
3. 批准事实按 intent 查（规格 §5.7）：`readFacts` 与 `confirmHardStage` 同源。
4. 参数卡集数写回（规格 §5.9）：`autoCreateFromParameterAnswer` 解析 `episode_count` 结构化答案 → `story.update({ episodeCount })`；非 2..99 不写。
5. 测试（mock prisma 既有风格）：AC-1/2/3/4/6/8/10；幂等用例断言二次 tick 不改 `updatedAt`。
6. 变异自检：把完成闸挪回 discovery 之前 ⇒ AC-3 必红；把 `script_finalize_pending` 改成 repair ⇒ AC-4 必红；把批准事实读取改回 latest-any ⇒ AC-6 必红。

**DoD**：`creation-chain.*.test.ts` 全绿；`tsc` 绿。

## M4 skill 0.7.0 + 门禁同改

**任务**
1. `skills/drama-script-writing/SKILL.md`：
   - 版本 0.7.0 + 变更记录；
   - 逐集协议（规格 图 1 / D11）：删「S4 剧本消费 S3 节点 id 全集」「先回读全部 EPnn 梗概 节点 id 全集」「全部梗概节点非空正文落盘后自动接力 S4」；写「EPk 梗概 → EPk 剧本 → 本集流水 → 下一集」；
   - C2 提问（k=1 后，ask_user 短问）；
   - 账本节点 `本集流水 · EPnn · <剧名>` 五小节（见规格 §5.8）+ **标题不得以 `EPnn ` 开头** 的禁令；
   - 冻结锚说明改为「全 N 集清单摘要（v2）+ 批准后逐集原样重写定稿」。
2. `scripts/verify-drama-s3-layer.ts`：版本断言 `0.7.0`；替换被删交接句断言为逐集/账本/C2 断言；同步其变异自检文本；跑 `DRAMA_S3_LAYER_MUTATION_SELFTEST` 自检确认转红。
3. 不动 `description` 冻结原文与反例划界（门禁 ④ 仍断言逐字一致）。
4. 跑 `verify-drama-length-profile-contract` 确认零误伤。

**DoD**：`pnpm verify-drama-s3-layer`、`verify-drama-length-profile-contract` 绿；变异自检失败路径实测 exit 1。

## M5 web 标签与合并部署

**任务**
1. `CreationChainStrip.vue` reason → 中文映射补三条新 reason（如有新 key 展示）；相关静态/交互测试同步。
2. 合并前检查：`git rev-parse origin/master` 对齐；`pnpm verify-spec-figures`；CI 全绿再 squash merge（**合并需用户授权**）。
3. 部署与生产取证（**单独授权**）：构建后对生产只读统计 `Story.episodeCount` 分布（O-1）；用探针画布验证逐集写入时链状态为 running、N 集齐后弹冻结、改 EP02 触发 `script_modified_after_freeze`。

---

## 开放项（需用户确认后才开工 M1）

- Q1：S4 硬门改「完成闸」（规格 D4/D5）——翻转既有阶段语义与测试。
- Q2：账本用独立文本节点（每集多 1 个节点，规格 D8）。
- Q3：参数卡集数写回 `Story.episodeCount`（规格 D9）。

## 不做（防范围膨胀）

按集粒度 impact/rerun（P2-a）、S5 per-episode（P2-b）、写手子 run/专家团（P2-c）、skill 拆 references 与删付费卡点（P0-skill）、`lockedVersion=1` 历史 Story 升级（P2-d）。

---

## 上线取证记录（2027-01-01，PR #1221 / 合并 `2fae7da99`）

- **合并**：PR #1221 CI 5/5 SUCCESS、base 对齐 `1862aca10` ⇒ squash 合并 `2fae7da99`。
- **部署**：
  - `deploy.yml`（api + web）自动触发 success；`lnkpi-api:2fae7da99…` healthy。
  - `runtime-deploy.yml` 手工派发 `tag=2fae7da99`（`skills/**` 不在 deploy.yml paths ⇒ skill 只能随 pi-runtime 镜像发布；`61a186a6e..2fae7da99` 的 `services/pi-runtime` diff 为空，仅 `skills/drama-script-writing/SKILL.md` 0.6.0→0.7.0）⇒ 审批 production-runtime ⇒ success；healthz `version=2fae7da99`。
- **api dist 行为断言（容器内 require 真实编译产物，只读）**：部署前基线 8 PASS / 21 FAIL ⇒ 部署后 **29/29 PASS**（`classifyEpisodeSet` 四态与判定序、`computeScriptFreezeManifestHash`、`verifyScriptFreeze` v2/v1、`decideChainStep` S4 完成闸与 S7 前置闸、dist 新 reason 字面量）。
- **web**：`CanvasPage-*.js` 含 `episode_sequence_gap`/`episode_duplicate`/`episode_exceeds_expected`/`script_finalize_pending`（对照旧串 `script_freeze_required`/`execution_confirm_required` 同在）。
- **runtime skill**：pod 内 `/app/skills/drama-script-writing/SKILL.md` version 0.7.0；`discoverSkills/loadSkill` 断言 5/5 PASS。
- **生产端到端探针**（`scripts/prod-creation-chain-per-episode-probe.mjs`，PR #1222；隔离 Story `episodeCount=3` + `drama_short` 链）：
  - E0–E8a 全 PASS：S2 推进 ⇒ S3 1/3 running 不误判 ⇒ S3 3/3 done（3 锚点）⇒ S4 1/3、2/3 running + detail 空 + 未出现 `script_freeze_required` ⇒ EP03 写入；
  - E8b/E8c/E9（ssh 抖动中断后以等价只读补查 PASS）：chain `awaiting_user` / `currentStage=S4` / `S4.detail=script_freeze_required` / `Story.contentHash=null` / `lockedVersion=null`；等 15s 后链 `updatedAt` 不变；
  - 探针 `dbQuery` 已加 ssh 3 次重试。
- **生产 O-1（只读）**：`Story` 20 行（`episodeCount=1`×14、`3`×6；`lockedVersion=1`×10、null×10，**v2 零存量**）；`CreationChain` 5 行（`needs_repair`×3、`awaiting_user`×2；1 条旧 `S3 episode_count_mismatch` 悬停链按新口径保持 noop 不自动翻）。
- **未覆盖**：「批准后定稿 ⇒ S4 done」（需制造已答 `script_freeze` 门，探针不写门）；由 `creation-chain.discovery.test.ts` AC-4 与 dist 断言覆盖。
