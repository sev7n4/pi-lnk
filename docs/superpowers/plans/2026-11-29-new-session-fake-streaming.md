# 实施计划：新会话假流式态根治（P0 + P1–P3）

> 规格：`docs/superpowers/specs/2026-11-29-new-session-fake-streaming-rca-and-fix-design.md`
> P0 已合并 master（squash `48d56fa7`）；本文件记录 P0 交付与 P1–P3 实施/验证。

## 前置取证（已完成）

1. 生产 DB 直查 `cmx1o64uh004jqt01d7q01vti`：`agentThread` / `agentMessage` / `agentEvent` / `pointTransaction` / `threadLock` 全空。
2. `docker logs lnkpi-api` 无该 session id。
3. 上游 `AgentLane.activeRun` / `bindSessionId` / `reset()` 与服务端 `threadLocks` / `runs/cancel` 等价物检索完成（见规格 §3）。

## P0 步骤（已交付）

1. **RED**：新建 `apps/web/src/stores/agent.clear.test.ts`，两例（残留 true 必须被清、幂等）。首跑第 1 例红（`expected true to be false`）。
2. **GREEN**：`apps/web/src/stores/agent.ts` 的 `clear()` 增加 `isStreaming.value = false`；重跑 2/2 绿。
3. **回归**：agent store 7 文件 38 例 + 组件 3 文件 24 例全绿；`vue-tsc -b` 通过。
4. **PR #1028**：基于 gh api 权威 master 树重建（本地分支 docs/mcp-connector-local 陈旧，未直接推本地文件）；compare ahead_by=1 / behind_by=0 / 恰 4 路径。
5. **CI**：4/4 绿（Verify spec figures / Verify deploy auto-rollback guard / Build monorepo 8m22s / Build API Docker image）；squash 合并 `48d56fa7`。
6. **部署**：master CI run `46254983876` success；Deploy to Tencent Cloud run `46254983907` success。
7. **生产 bundle 取证**：入口 `index-qkDKBio3.js`，store 代码在 `CanvasNodeText.vue_vue_type_script_setup_true_lang-IdElAgf3.js`；`clear()` 对应 `function To(){e.value=[],t.value=!1,f.value=!1,h.value=0,...}`，导出对象明示 `isStreaming:t` ⇒ P0 复位代码已上线。
8. **生产端到端复测**：隔离会话 `cmx1sengw000zpf01ijg1ol00` 首条 `POST /api/agent/chat/conversation` 返回 200 JSON `{accepted:true}`；DB 落 `agentThread=1`、`agentMessage=2`（user + assistant `P0-OK`）、`agentEvent=5`、`idempotencyRecord.status=completed`、`pointTransaction=1`。
9. **取证边界**：本机 headless Chrome 158 在当前沙箱无法加载生产页（导航后 renderer 仍 `about:blank`，CDP `Runtime.evaluate` 超时；直连 / SSH 隧道 / 显式代理三种方式均失败），因此不宣称 CDP DOM 复测通过；以生产 bundle 行为代码 + API/DB 端到端首条发送替代。

## P1–P3 步骤（已实施，待 PR）

1. **RED**：新增 `AgentSideRail.sessionRunScope.test.ts`（6 例）与 `useAgentObserver.sessionGuard.test.ts`（2 例）静态契约，先写断言。
2. **实现**：
   - P1：`AgentSideRail.vue` 冻结 `activeRunScope`、`handleEvent` scope 过滤、`finally` 旧 scope 早退；fork 同步更新 scope。
   - P2：`resetForSession()` 原子复位 + sessionId watch/onMounted 调用；`useAgentObserver` 两条 onEvent 加 sessionId 守卫。
   - P3：新增 `agentBusy` computed，`send()` / `onComposerSubmit()` 改用它作待发门。
3. **GREEN**：8 例全绿；变异验证（删掉 finally 守卫 ⇒ 1 例转红，恢复后 8/8 绿，已在权威基线 worktree 重跑）。
4. **回归**：相关组件测试 8 文件 43 例全绿（session scope / observer guard / observer wiring / shared subscription / queue bubble / composer steer / session resume / close panel dock）；`vue-tsc -b` 零错误。
5. **PR**：基于合并后的 master `48d56fa7` 用 gh api 重建，不推本地工作区。

## 验收判据

- [x] P0 新测试先红后绿，CI 4/4 绿，已合并。
- [x] P1–P3 静态契约先红后绿 + 变异验证。
- [ ] P1–P3 相关既有测试无回归、PR CI 全绿。
- [ ] 部署后生产复测：新建会话首条消息直接进 run；切会话时旧 run 事件不落新会话。

## 生产复测判据（合并部署后）

1. 新建会话首次发送立即出现用户气泡并产生 `agentThread` / `agentMessage` 记录，不再出现「待发」。
2. 在 A 会话发长任务后切到 B 会话：B 的对话区无 A 的文本/待发气泡，B 首次发送是直接 run。
3. 回到 A 会话：A 的历史与 run 终态可从服务端权威历史恢复。
