# 2026-12-31 外链媒体可用性 + 诊断保真 实施计划

规格：`docs/superpowers/specs/2026-12-31-external-media-ref-and-diagnosis-fidelity-design.md`
分支：`fix/media-ref-diagnosis-fidelity`（worktree `.worktrees/media-ref-diagnosis`）

## 1. P0 诊断保真

- [ ] 1.1 `packages/shared/src/generationDiagnostics.ts`：`translateUpstreamFailure` 在通用 `invalid_input` 之前新增 `media URL could not be downloaded` 专属分支；补 `generationDiagnostics.test.ts` 用例（专属文案 / 分类不变 / 既有文案不回归）。
- [ ] 1.2 `apps/server/src/agent/pi-runtime/late-generation-notify.ts`：`LateGenerationNotifyPayload.providerSnippet?`；`buildNotifyPayload` 对 failed 且非 cancelled 记录用 `redactProviderSnippet(meta.errorRaw, 512)` 产出；补单测（脱敏 / 截断 / 终态过滤）。
- [ ] 1.3 `pi-runtime.client.ts` 负载类型、`services/pi-runtime/src/app.ts` 入口、`session-manager.ts` `GenerationTerminalNotice`、`notify-coalesce.ts` `CoalescableNotice` + `renderNoticeText` 透传与渲染；补 `notify-coalesce.test.ts` 用例（带原文 / 无原文逐字节不变）。

## 2. P1 外链素材

- [ ] 2.1 `packages/shared/src/upstreamRefInline.ts`：新增 `isUpstreamPassthroughHost`（平台产物域白名单，含子域）；补单测。
- [ ] 2.2 `apps/server/src/media/upstream-ref-inline.ts`：外域 http(s) 内联（下载内联 → `assertSafeOutboundUrl` 校验 → 超时 10s → 超限/失败 fail-open 透传）；补单测（外域内联 / 平台域透传 / 下载失败透传 / uploads 失败仍抛错）。
- [ ] 2.3 `apps/server/src/agent/agent-canvas-tools.service.ts` `uploadMediaToCanvas`：add_node 落库后对 http(s) 外链调用 `persistRemote({ replaceNodeUrl: true })`，返回 `{ nodeId, actions, url, persisted }`；失败 fail-open 记 warn；补单测（成功回写 / 失败保留外链）。

## 3. P2 节点命名

- [ ] 3.1 `apps/web/src/components/canvas/neoNodeMeta.ts`：新增 `resolveNodeDisplayLabel(data)`（`label ?? title`，空 → undefined）。
- [ ] 3.2 诊断入口统一改用它：`CanvasNodeImage.vue` / `CanvasNodeVideo.vue` / `CanvasNodeAudio.vue` / `CanvasNodeText.vue` / `dockFailureChip.ts` / `CanvasPage.vue`（`openNodeDiagnostic`）。
- [ ] 3.3 补 web 单测：helper 行为 + 诊断入口静态契约（不回退 `data.label` 单读）。

## 4. 验证与交付

- [ ] 4.1 定向 vitest（shared / server / pi-runtime / web）+ 变异自检（关键判据逐个改回缺陷形态确认转红）。
- [ ] 4.2 `tsc --noEmit`（shared / server / web）。
- [ ] 4.3 `pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-31-external-media-ref-and-diagnosis-fidelity-design.md`。
- [ ] 4.4 分支提交 + push + 开 PR（不合并、不部署，等用户单独授权）。
