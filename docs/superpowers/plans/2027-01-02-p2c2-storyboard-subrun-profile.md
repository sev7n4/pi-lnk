# P2-c.2 分镜师子 run（storyboard profile）— 实施计划

> 状态：执行中 · 日期：2027-01-02
> 规格：`docs/superpowers/specs/2027-01-02-p2c2-storyboard-subrun-profile-design.md`（v1）
> 基线：`origin/master` `7055d8fa9`（#1240 分镜硬门 0.11.0）· 分支：`impl/storyboard-subrun-profile`
> 纪律：合并 / 部署 / 生产取证 / 复测需**单独授权**；提交前 `tsc --noEmit`（shared/server）；门禁全套跑绿。

## 任务分解

### T1 · runtime gate：storyboard profile（SSOT）

- `services/pi-runtime/src/gate/subagent.ts`：
  - `SubagentProfile` 加 `"storyboard"`；
  - `STORYBOARD_TOOL_WHITELIST`（6 项）：`todo_write` / `get_node` / `recall_memory` / `list_model_options` / `upsert_media_node` / `set_node_text`；
  - `STORYBOARD_TURN_BUDGET = 30`、`STORYBOARD_TIMEOUT_MS = 10 * 60_000`；
  - `isSubagentTool` / `subagentTurnBudget` / `subagentTimeoutMs` 三分支（explore / writer 语义不变）；
  - `subagentSystemPrompt(profile)`：explore 原文（含「只读调研子代理」）；writer / storyboard 写面提示（不含「只读调研子代理」「禁止写画布」）。
- 测试（`gate/subagent.test.ts`）：
  - AC-1 幽灵工具（storyboard 白名单每名字在注册面）+ 不含付费 / 嵌套 / ask_user + explore / writer 不回归；
  - AC-2 预算三分支；
  - AC-3 prompt 三分支（正向 + 负向互锁）。
- 变异自检：删 storyboard 分支 ⇒ AC-1 红；白名单删 `list_model_options` ⇒ AC-1 红；提示改回共享只读 ⇒ AC-3 红。

### T2 · runtime session-manager：子会话 per-profile system prompt

- `services/pi-runtime/src/session-manager.ts`：删本地 `SUBAGENT_SYSTEM_PROMPT` 常量；子会话 build 处 `systemPrompt: subagentSystemPrompt(profile)`（import 自 gate）。
- 测试：`session-manager.subagent*.test.ts` 既有 explore 断言（「只读调研子代理」）保持绿；新增 writer profile 子会话 systemPrompt 不含「只读调研子代理」（AC-3 接线断言）。

### T3 · runtime spawn-subagent：枚举 + 透传

- `services/pi-runtime/src/tools/spawn-subagent.ts`：schema union 加 `Type.Literal("storyboard")`；描述补 storyboard；透传分支（`writer` / `storyboard` 各自，否则 explore 缺省）。
- 测试（`tools/spawn-subagent.test.ts`）：profile=storyboard 透传 coordinator；schema 枚举含三值；非法值不在 union（fail-closed）。

### T4 · server：SubagentTask.profile 落库白名单

- `apps/server/src/agent/subagent-task.service.ts`：`args.profile === 'writer' || args.profile === 'explore'` → 含 `'storyboard'`。
- 测试（`subagent-task.profile.test.ts`）：storyboard 落库；非法（如 `boss`）仍落 null；旧帧无 profile 仍 null。

### T5 · skill + 门禁

- `skills/drama-storyboard/SKILL.md`：
  - 新增「分镜单协议（子 run 派发，0.12.0 起）」小节（放在「按集分镜协议」之后）：引用型输入（节点 id / 集号 / 落点标题）+ 必守输出契约清单（11 列 / 每行 Beat 从 0 秒 / 台词逐字进 Audio / 运动带动机 / 锚点含光线 / `storyboard:{model_key, episode}` / 禁写字段 / 提示词六段 / 终报告 ≤4K）+ 400 硬门回喂自纠 + v1 边界（只阶段三/四）+ 不写延迟集工具字面量；
  - frontmatter `version: "0.12.0"`；变更记录追加 0.12.0 行。
- `skills/drama-storyboard/references/role-card-storyboard.md`：工具面/触发阶段补「S5 逐集分镜由 storyboard profile 子 run 承接」一句（锚点串 `create_nodes_batch` / `validateStoryboardTable` / `verify-storyboard-beat-contract` 不动）。
- `scripts/verify-storyboard-beat-contract.ts`：版本钉 `0.12.0` + 锚点串 `分镜单协议`；
- `scripts/verify-drama-render-degrade-contract.ts`：版本钉 `0.12.0`。

### T6 · 全量验证

- `tsc --noEmit`：shared / server；runtime 测试（node:test）；相关 vitest（shared / server 相关文件）。
- 门禁：`verify-drama-role-cards`、`verify-storyboard-beat-contract`、`verify-drama-render-degrade-contract`、`verify-drama-b-docs`、`verify-tool-tiering`（A1）、`verify-claims`、`verify-spec-figures`。
- 变异自检（磁盘级，改回后还原 `git diff` 零残留）：SKILL 删「分镜单协议」标题行 ⇒ beat-contract 红。

### T7 · PR / CI /（授权后）部署与生产取证

- commit → push → `gh pr create` → 轮询 CI。
- 合并后（**需单独授权**）：`runtime-deploy`（dispatch + 环境审批）+ `deploy.yml`（server 文件改动触发）；部署后跑 API 行为 + runtime 探针（AC-7）。

## 依赖

T1 → T2 / T3（import SSOT）→ T4（独立）→ T5（skill / 门禁）→ T6 → T7。
