# 429 配额墙分层治理（L2 → L3 → L0）实施计划

> 规格：`docs/superpowers/specs/2026-12-26-quota-wall-l2-l3-l0-design.md`
> 授权：用户「继续实施落地L2/L3后，最后L0」（2026-12-26）
> 纪律：分支优先（master 恒等于 origin/master）、TDD + 变异自检、vitest 后必补 `tsc --noEmit`、
> 合并 / 部署 / 生产取证按 `prod-deploy-verify`。

## Phase 1 · L2（分支 `feat/quota-wall-l2`）
- [ ] Step 1：`packages/shared/src/quotaFailure.ts` 纯函数 + `quotaFailure.test.ts`（判据 L2-A）
- [ ] Step 2：扩 `patches/@earendil-works__pi-ai@0.99.2.patch` 不可重试闭集；以已安装 patched 包跑 `isRetryableAssistantError` + `retryAssistantCall` 判据（L2-B）
- [ ] Step 3：`pi-events.ts:classifyPiRunError` 扩 `quota`；`agent.service.ts` errorData 附 `quota_scope/retry_after_at/strategy`（L2-C）
- [ ] Step 4：`quota-retry-candidates.ts` 组装同渠道候选 → `recommendRetryModel` → `alternatives`（L2-D server 侧）
- [ ] Step 5：`AgentSideRail.vue` `case 'error'` 恢复时刻 + 换模型按钮 + 静态接线契约（L2-D web 侧）
- [ ] Step 6：定向 vitest + `tsc --noEmit`（shared/server/web）+ 变异自检 4/4 RED-OK
- [ ] Step 7：提交、推分支、PR、CI 全绿、四项前置检查、squash 合并

## Phase 2 · L3（分支 `feat/quota-wall-l3`，基于 L2 merge commit）
- [ ] Step 1：`retryRecommendation.ts` 扩 `cooldownUntil` + 测试（L3-A）
- [ ] Step 2：`quota-cooldown.ts` 冷却表 + 测试（L3-B store）
- [ ] Step 3：`agent.service.ts` 登记冷却 + `resolvePiSessionLlm` 软路由 + 测试（L3-B 接线）
- [ ] Step 4：`turn-auto-resume.service.ts` 配额定时续跑 + 用户先手撤销 + 测试（L3-C）
- [ ] Step 5：定向 vitest + `tsc --noEmit` + 变异自检
- [ ] Step 6：提交、PR、CI、合并

## Phase 3 · L0（分支 `ops/quota-wall-l0`，最后执行）
- [ ] Step 1：只读探活 `agnes_hub` 文本模型候选（不写生产）
- [ ] Step 2：备份 `lnkpi.db`；扩平台渠道 `models`、`ModelCatalogEntry`、`CostRate` 对齐
- [ ] Step 3：迁移 `UserAiPreferences.defaultTextModel='platform::agnes-2.5-flash'` 到新默认
- [ ] Step 4：核对 L0-A/L0-B 与 24h `rate_limit` 指标；若无可用第二模型 ⇒ 停止并交回用户申请新池/key

## Phase 4 · 部署与生产取证
- [ ] 两条部署链（`deploy.yml` + `Runtime Deploy (pi-runtime)`），按跨端语义决定先后
- [ ] 生产版本三方对账、web bundle 特征串、24h 事件/指标基线对比
- [ ] CDP 只读复测 `prod-cdp-smoke.mjs`（全新 Chrome profile，避免 304 缓存噪音）
- [ ] 收尾清理 worktree、本地/远程分支、临时 token 与 profile
