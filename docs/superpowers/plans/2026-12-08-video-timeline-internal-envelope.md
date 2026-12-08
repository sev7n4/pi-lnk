# 实施计划 · 视频时间线内部端点包络（2026-12-08）

> 规格：`docs/superpowers/specs/2026-12-08-video-timeline-internal-envelope-design.md`
> 分支：`fix/timeline-internal-envelope`（从 `origin/master` = `3074d1bf` 开出，**不往已 squash 合并的分支上加提交**）

---

## 0. 任务总览

| # | 任务 | 落点 | 状态 |
|---|---|---|---|
| T1 | 内部控制器 4 个 handler 补 `{code:0,message,data}` 包络 | `apps/server/src/agent/video-timeline.controller.ts` | ☐ |
| T2 | 控制器单测：包络形状 + 业务失败透传 + 浏览器通道不回归 | `apps/server/src/agent/video-timeline.controller.test.ts` | ☐ |
| T3 | runtime 工具单测：mock 改成**修复后真实形状**，并钉死「顶层 nodeId」 | `services/pi-runtime/src/tools/video-timeline.test.ts` | ☐ |
| T4 | 全站漏包络复查（等价物检索落证） | 一次性 grep，结论进 PR 描述 | ☐ |
| T5 | 本地全量门禁（lint / typecheck / vitest） | 见 §2 | ☐ |
| T6 | 推 PR → 盯 CI → squash 合并（**合并前须用户明确批准**） | — | ☐ |
| T7 | 部署 → 生产取证（活体包络 + 行为断言）→ UI CDP 复测 AC4 | — | ☐ |

---

## 1. T1 实现（最小改动）

改 `apps/server/src/agent/video-timeline.controller.ts`：

1. 文件内加私有函数 `envelope(r: TimelineResult)`（规格 §5）：
   `data = r.ok ? (r.data ?? {}) : { ok: false, error: r.error }`。
2. `VideoTimelineController`（`@Controller('agent/internal')`）的 4 个 handler 改成
   `return envelope(await this.service.xxx(...))`：
   - `create` → `service.create(dto)`
   - `edit` → `service.edit(dto)`
   - `proposeRender` → `service.edit({...dto, ops:[{op:'request_render'}]})`
   - `render` → `service.render(dto)`
3. **不动** `VideoTimelineBrowserController`（浏览器通道形状由 Web 端读，见规格 §3.1）。

⚠️ 纪律：
- 不用 `any` 糊弄：`TimelineResult` 已在 service 导出，直接 import 类型。
- 不改 service、不改 runtime、不改 skill 文案。

---

## 2. T2/T3 测试

### T2 控制器单测（新增 describe）

- `VideoTimelineController.create` 返回体必须是 `{code:0, message:'ok', data:{nodeId:'vt_1', …}}`（**展平后 nodeId 在 data 内顶层**）。
- service 返回 `{ok:false, error:'x'}` 时 ⇒ `code===0` 且 `data.ok===false` 且 `data.error==='x'`（**业务失败不被吞**）。
- 浏览器控制器既有 2 个用例保持绿（**不改其形状**）。

### T3 runtime 工具单测（改 mock + 加断言）

- mock 的 `client.post` 返回值改成**修复后的真实形状**：`{ nodeId:'vt_1', trackCount:2, … }`（展平）。
- 追加断言：工具结果文本里 `"nodeId":"vt_1"` 出现在**顶层**（不被 `data` 包一层）⇒ 钉死 skill 文案契约。
- 追加断言：mock `post` 返回 `{ok:false, error:'timeline_draft_not_found'}` ⇒ 工具结果 `ok===false` 且 error 透传。

> ⚠️ 改 mock **不是**放宽断言：新增断言比原来更严（原来只断言 `/"ok":true/`）。

---

## 3. T5 本地门禁

```bash
# node 24（nvm）+ 单 worker（避免本地资源导致的假红）
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd apps/server && pnpm vitest run src/agent/video-timeline.controller.test.ts src/agent/video-timeline.service.test.ts
cd services/pi-runtime && node --import tsx --test src/tools/video-timeline.test.ts
# 全量
cd apps/server && pnpm vitest run --maxWorkers=1 --no-file-parallelism
cd services/pi-runtime && node --import tsx --test "src/**/*.test.ts"
```

> 坑（来自既有记忆）：`vue-tsc -b` **不要**加 `--noEmit`；`pnpm` 命令要 `env -u NODE_OPTIONS`；
> vitest 需 node24 + `--maxWorkers=1 --no-file-parallelism`。
> runtime 全量本地偶发 MCP/progress-ticker 假红（资源类）⇒ 以 **CI 同基线**为准，且必须在 PR 描述里写明。

---

## 4. T6 PR 与合并

- PR 标题：`fix(agent): 视频时间线内部端点补包络（工具谎报失败→成片节点重复）`
- PR 描述必须含：**生产证据**（X1 两次 empty envelope + 2 个重复节点；活体探测 body）+ **根因代码位置** +
  **等价物检索结论**（四个 internal 控制器 `code:0` 计数 83/21/4/0）+ **AC1–AC6 勾选** + **回滚方案**。
- 合并：**squash merge**，且**必须先拿到用户明确批准**（分阶段授权纪律）。
- 回滚：`git revert` 该 PR 即可（单文件、单包络，零状态迁移）。

---

## 5. T7 部署与生产取证

1. 合并后盯 CI（`gh api` 轮询，**不信 git push**——本机↔GitHub 仅 `gh api`）。
2. 盯两条部署流水线；runtime 部署需 **tag = commit SHA**（pi-runtime tag 必须是 master 的祖先 SHA）。
3. 生产取证（**必须打真实产物，不靠 grep 源码**）：
   - AC1：活体打 `/api/agent/internal/video-timeline/edit`（不存在节点）⇒ `code===0` + `data.error` 可见。
   - AC4：真实用户气泡（X1 同气泡）跑一轮 ⇒
     - 工具结果 `ok:true`、**顶层 nodeId**；
     - 画布 `vt_*` 节点数 **== 1**（不再重复）。
   - AC2/AC3：对镜像内真实 dist 产物 import 后执行断言（沿用 `/tmp/assert-api-dist.mjs` 模式）。
4. UI CDP 复测：同 X1 气泡，带胶囊 + 无胶囊各一轮。

---

## 6. 风险与回滚

| 风险 | 处置 |
|---|---|
| 展平 `data` 后模型读不到 nodeId | T3 断言钉死顶层 nodeId；AC2 生产复测确认 |
| 浏览器通道被连带改坏 | 本刀不动浏览器控制器；T2 保留其既有用例 |
| 部署后仍有其它端点谎报 | AC6 grep 复查 + T4 结论落 PR 描述 |
| 回滚 | 单文件 revert，零 migration、零状态迁移 |
