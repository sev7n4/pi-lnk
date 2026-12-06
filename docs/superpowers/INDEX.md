# superpowers 文档索引

> 全部 **684 份** spec/plan 的索引。生成于 2026-12-07，判定依据见文末「状态判定规则」。
> **文档正文未改动** —— 本索引只做导航与状态标注。

## 怎么用这份索引

1. **改代码前**，在下面 `🟢 living` 里找相关主题，确认设计意图与当前实现是否一致。
2. **遇到历史包袱**，`🔒 frozen` 记录了「当初为什么这么定」，改设计前值得先读。
3. **`⛔ superseded` 一律不要参考** —— 已被取代，看它旁边的文档。

## 状态总览

| 状态 | 份数 | 含义 |
|---|---|---|
| 🟢 living | 208 | 仍在演进，改动前先看这份 |
| 🔒 frozen | 457 | 内容已定稿或功能已落地，作为历史依据 |
| ⛔ superseded | 19 | 已被后续决策取代，勿再参考 |

## 主题分布

| 主题 | 份数 | 其中 living |
|---|---|---|
| 其他 | 240 | 55 |
| 画布工具与交互 | 93 | 44 |
| 生成管线（图像/视频/3D） | 60 | 10 |
| 工具与运行时内核 | 55 | 12 |
| Agent 交互与可见性 | 41 | 18 |
| 画布产品能力（原子/意图/neowow） | 37 | 9 |
| 规划与执行计划 | 31 | 7 |
| 图片编辑器与精修台 | 30 | 5 |
| 工作流导入导出 | 21 | 4 |
| 账号/登录/会员 | 20 | 4 |
| UI 交互细节 | 18 | 9 |
| 长期记忆 | 11 | 8 |
| 上下文工程 | 9 | 9 |
| 视觉输入（识图） | 8 | 7 |
| 部署与基础设施 | 6 | 3 |
| 提示词注册表 | 4 | 4 |

---

## 按主题浏览

### 其他（240 份）

<details><summary>🟢 living · 55 份</summary>

- `docs/superpowers/plans/2026-12-06-series-knife2-version-unification.md`
- `docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md` ★design
- `docs/superpowers/specs/2026-11-29-mcp-connector-design.md` ★design
- `docs/superpowers/plans/2026-11-27-video-timeline-editor-p2-capcut-parity.md`
- `docs/superpowers/plans/2026-11-27-video-timeline-editor-p1-interaction.md`
- `docs/superpowers/specs/2026-11-27-video-timeline-editor-p1-interaction-design.md` ★design
- `docs/superpowers/specs/2026-11-25-video-timeline-editor-design.md` ★design
- `docs/superpowers/specs/2026-11-23-ask-card-cross-message-dedup-design.md` ★design
- `docs/superpowers/specs/2026-11-22-conversation-only-decision-surface-design.md` ★design
- `docs/superpowers/specs/2026-11-20-model-selector-sheet-config-design.md` ★design
- `docs/superpowers/specs/2026-11-19-viewport-bounds-guard-design.md` ★design
- `docs/superpowers/specs/2026-11-19-model-settings-relocation-theme-distinction-design.md` ★design
- `docs/superpowers/specs/2026-11-17-ack-mainstream-observer-subscription-death-design.md` ★design
- `docs/superpowers/specs/2026-11-15-p3-admin-page-consolidation-design.md` ★design
- `docs/superpowers/specs/2026-11-15-b123-upstream-primitives-design.md` ★design
- `docs/superpowers/plans/2026-11-14-c2b-and-iserror-implementation-plan.md`
- `docs/superpowers/plans/2026-11-13-c1b-fullset-multiturn-eval-plan.md`
- `docs/superpowers/specs/2026-11-12-outbound-io-hermetic-agent-loop-design.md` ★design
- `docs/superpowers/specs/2026-11-10-is-mobile-layout-migration-batch3-design.md` ★design
- `docs/superpowers/specs/2026-11-10-historical-failure-scope-design.md` ★design
- `docs/superpowers/specs/2026-11-10-creative-skills-ecosystem-discovery-loading-design.md` ★design
- `docs/superpowers/specs/2026-11-09-is-mobile-layout-scope-gate-design.md` ★design
- `docs/superpowers/specs/2026-11-09-is-mobile-layout-migration-batch2-design.md` ★design
- `docs/superpowers/specs/2026-11-09-is-mobile-layout-migration-batch1-design.md` ★design
- `docs/superpowers/specs/2026-11-08-web-dist-incremental-upload-design.md` ★design
- `docs/superpowers/specs/2026-11-08-follow-up-tail-abort-rejection-design.md` ★design
- `docs/superpowers/specs/2026-11-08-agent-siderail-p4-gates-design.md` ★design
- `docs/superpowers/plans/2026-11-04-e2a-ghost-delivery-summary.md`
- `docs/superpowers/specs/2026-11-04-conversation-turn-share-and-feedback-icons.md` ★design
- `docs/superpowers/specs/2026-11-02-points-display-single-source.md` ★design
- `docs/superpowers/plans/2026-11-02-delivery-card-v1.md`
- `docs/superpowers/specs/2026-10-28-askuser-mobile-multi-question-redesign.md` ★design
- `docs/superpowers/specs/2026-10-27-mobile-web-three-page-topbar-redesign.md` ★design
- `docs/superpowers/specs/2026-10-26-unified-single-conversation-design.md` ★design
- `docs/superpowers/plans/2026-10-23-sp-c-viewport-restore.md`
- `docs/superpowers/specs/2026-10-17-mobile-composer-sse-boundary-design.md` ★design
- `docs/superpowers/specs/2026-10-17-agent-turn-identity-design.md` ★design
- `docs/superpowers/specs/2026-10-17-agent-composer-overlay-trace-boundary-design.md` ★design
- `docs/superpowers/specs/2026-10-13-pricing-baseline-config-design.md` ★design
- `docs/superpowers/plans/2026-10-13-pr2-video-prompt-contract.md`
- `docs/superpowers/specs/2026-10-13-agent-turn-timeline-design.md` ★design
- `docs/superpowers/specs/2026-10-11-ops-console-design.md` ★design
- `docs/superpowers/specs/2026-10-10-model-ops-simplify-design.md` ★design
- `docs/superpowers/specs/2026-10-09-task-management-module-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s23-failure-self-heal-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s22-routing-table-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s21-catalog-as-data-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s13-dock-health-badge-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s11-liveness-reconciliation-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s03-smoke-probe-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s02-error-semantic-mapping-design.md` ★design
- `docs/superpowers/specs/2026-10-09-mph-s01-ghost-model-retirement-design.md` ★design
- `docs/superpowers/specs/2026-10-08-graph-expression-engine-design-v2.md` ★design
- `docs/superpowers/specs/2026-10-06-selection-as-default-reference-design.md` ★design
- `docs/superpowers/specs/2026-09-12-fallback-pending-dock-cancel-design.md` ★design

</details>

<details><summary>🔒 frozen · 177 份</summary>

- `docs/superpowers/specs/2026-12-06-series-knife2-version-unification-design.md` ★design
- `docs/superpowers/plans/2026-12-06-script-freeze-story-selfheal.md`
- `docs/superpowers/specs/2026-12-06-script-freeze-story-selfheal-design.md` ★design
- `docs/superpowers/plans/2026-12-06-script-freeze-parked-cleanup.md`
- `docs/superpowers/specs/2026-12-06-script-freeze-parked-cleanup-design.md` ★design
- `docs/superpowers/plans/2026-12-06-refresh-restore-live-pending-card.md`
- `docs/superpowers/specs/2026-12-06-refresh-restore-live-pending-card-design.md` ★design
- `docs/superpowers/plans/2026-12-06-pin-truth-source-reanchor.md`
- `docs/superpowers/specs/2026-12-06-pin-truth-source-reanchor-design.md` ★design
- `docs/superpowers/plans/2026-12-05-series-git-workflow-knife1-review-loop.md`
- `docs/superpowers/plans/2026-12-05-script-freeze-trigger-contract.md`
- `docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md` ★design
- `docs/superpowers/plans/2026-12-05-script-freeze-semantic-anchor.md`
- `docs/superpowers/specs/2026-12-05-script-freeze-semantic-anchor-design.md` ★design
- `docs/superpowers/plans/2026-12-05-script-freeze-anchor-and-producer-fix.md`
- `docs/superpowers/specs/2026-12-04-pinned-version-producer-contract-design.md` ★design
- `docs/superpowers/specs/2026-12-04-authority-dimension-source-contract-design.md` ★design
- `docs/superpowers/plans/2026-12-03-unified-video-mode-selection.md`
- `docs/superpowers/specs/2026-12-03-unified-video-mode-selection-design.md` ★design
- `docs/superpowers/specs/2026-12-02-video-text-ref-verbatim-design.md` ★design
- `docs/superpowers/plans/2026-12-01-reference-slot-prompt.md`
- `docs/superpowers/plans/2026-12-01-professional-video-prompt-preset.md`
- `docs/superpowers/specs/2026-12-01-professional-video-prompt-preset-design.md` ★design
- `docs/superpowers/plans/2026-12-01-preset-prompt-discovery-fix.md`
- `docs/superpowers/specs/2026-12-01-preset-prompt-discovery-fix-design.md` ★design
- `docs/superpowers/plans/2026-11-29-session-lifecycle-cleanup.md`
- `docs/superpowers/specs/2026-11-29-session-lifecycle-cleanup-design.md` ★design
- `docs/superpowers/plans/2026-11-29-new-session-fake-streaming.md`
- `docs/superpowers/specs/2026-11-29-new-session-fake-streaming-rca-and-fix-design.md` ★design
- `docs/superpowers/plans/2026-11-29-mcp-connector.md`
- `docs/superpowers/plans/2026-11-29-late-notify-store-forward.md`
- `docs/superpowers/specs/2026-11-29-late-notify-store-forward-design.md` ★design
- `docs/superpowers/specs/2026-11-29-durable-preparation-upstream-research.md` ★design
- `docs/superpowers/plans/2026-11-28-image-n1-and-invalid-input.md`
- `docs/superpowers/specs/2026-11-28-image-n1-and-invalid-input-design.md` ★design
- `docs/superpowers/specs/2026-11-27-video-timeline-editor-p2-capcut-parity-design.md` ★design
- `docs/superpowers/specs/2026-11-25-voicestudio-p3-dub-charter.md` ★design
- `docs/superpowers/plans/2026-11-25-video-timeline-editor.md`
- `docs/superpowers/specs/2026-11-24-voicestudio-p1p2-implementation-spec.md` ★design
- `docs/superpowers/specs/2026-11-24-voicestudio-integration-feasibility-review.md` ★design
- `docs/superpowers/specs/2026-11-22-turn-timeline-serialization-fix.md` ★design
- `docs/superpowers/plans/2026-11-22-turn-inline-status-checklist.md`
- `docs/superpowers/specs/2026-11-22-turn-inline-status-checklist-design.md` ★design
- `docs/superpowers/plans/2026-11-22-conversation-only-decision-surface.md`
- `docs/superpowers/plans/2026-11-20-model-selector-sheet-config.md`
- `docs/superpowers/plans/2026-11-19-viewport-bounds-guard.md`
- `docs/superpowers/plans/2026-11-19-model-settings-relocation-theme-distinction.md`
- `docs/superpowers/plans/2026-11-18-skill-ui-ux-round2.md`
- `docs/superpowers/specs/2026-11-18-skill-ui-ux-round2-design.md` ★design
- `docs/superpowers/plans/2026-11-18-skill-ui-ux-polish.md`
- `docs/superpowers/specs/2026-11-18-skill-ui-ux-polish-design.md` ★design
- `docs/superpowers/plans/2026-11-18-m1-remaining-closeout.md`
- `docs/superpowers/specs/2026-11-18-m1-remaining-closeout-design.md` ★design
- `docs/superpowers/plans/2026-11-17-p3-ui-hotfix.md`
- `docs/superpowers/specs/2026-11-17-p3-ui-hotfix-design.md` ★design
- `docs/superpowers/plans/2026-11-16-p3b-admin-page-convergence.md`
- `docs/superpowers/plans/2026-11-16-m1-skills-control-plane.md`
- `docs/superpowers/plans/2026-11-16-m1-skills-acceptance-walkthrough.md`
- `docs/superpowers/plans/2026-11-16-m0-upstream-skills-wiring.md`
- `docs/superpowers/specs/2026-11-16-creative-skills-ecosystem-discovery-loading-design-v2.md` ★design
- `docs/superpowers/specs/2026-11-16-c3-durable-migration-eval-design.md` ★design
- `docs/superpowers/specs/2026-11-16-builtin-skills-discoverability-design.md` ★design
- `docs/superpowers/specs/2026-11-16-b2-task-contract-custom-entry-plan.md` ★design
- `docs/superpowers/specs/2026-11-15-p2-session-cost-cny-migration-design.md` ★design
- `docs/superpowers/specs/2026-11-15-eval-observation-fix-design.md` ★design
- `docs/superpowers/specs/2026-11-15-d1-creative-asset-contract-design.md` ★design
- `docs/superpowers/plans/2026-11-14-s1-pricing-subject-profit-engine.md`
- `docs/superpowers/specs/2026-11-14-pricing-profit-billing-e2e-design.md` ★design
- `docs/superpowers/specs/2026-11-14-iserror-rejection-flag-design.md` ★design
- `docs/superpowers/specs/2026-11-14-c2c-acceptance-observation-baseline-design.md` ★design
- `docs/superpowers/specs/2026-11-13-c1b-fullset-multiturn-eval-design.md` ★design
- `docs/superpowers/plans/2026-11-13-c1a-seed-eval-implementation-plan.md`
- `docs/superpowers/specs/2026-11-13-c1a-seed-eval-implementation-design.md` ★design
- `docs/superpowers/plans/2026-11-13-a2-model-side-id-contract-plan.md`
- `docs/superpowers/specs/2026-11-13-a2-model-side-id-contract-design.md` ★design
- `docs/superpowers/plans/2026-11-12-spawn-baseline-fix-plan.md`
- `docs/superpowers/plans/2026-11-12-outbound-io-hermetic-agent-loop.md`
- `docs/superpowers/plans/2026-11-11-sse-session-resume-p0-p2.md`
- `docs/superpowers/plans/2026-11-11-sse-p1c-ledger-projection-metadata-shrink.md`
- `docs/superpowers/plans/2026-11-11-sse-event-firstclass-p1b-swap-read.md`
- `docs/superpowers/plans/2026-11-11-sse-event-firstclass-p1a.md`
- `docs/superpowers/specs/2026-11-10-pr5-mobile-isMobile-layout-convergence-design.md` ★design
- `docs/superpowers/plans/2026-11-10-is-mobile-layout-migration-batch3.md`
- `docs/superpowers/plans/2026-11-10-historical-failure-scope.md`
- `docs/superpowers/plans/2026-11-09-prod-cdp-smoke-runbook.md`
- `docs/superpowers/specs/2026-11-09-prod-cdp-smoke-runbook-design.md` ★design
- `docs/superpowers/plans/2026-11-09-is-mobile-layout-scope-gate.md`
- `docs/superpowers/plans/2026-11-09-is-mobile-layout-migration-batch2.md`
- `docs/superpowers/plans/2026-11-09-is-mobile-layout-migration-batch1.md`
- `docs/superpowers/plans/2026-11-08-web-dist-incremental-upload.md`
- `docs/superpowers/plans/2026-11-08-follow-up-tail-abort-rejection.md`
- `docs/superpowers/plans/2026-11-08-agent-siderail-p4-gates.md`
- `docs/superpowers/plans/2026-11-08-agent-siderail-p1-denoise.md`
- `docs/superpowers/specs/2026-11-08-agent-siderail-p1-denoise-design.md` ★design
- `docs/superpowers/plans/2026-11-08-agent-observer-refusal-exempt.md`
- `docs/superpowers/specs/2026-11-08-agent-observer-refusal-exempt-design.md` ★design
- `docs/superpowers/specs/2026-11-05-sse-conversation-view-unification-design.md` ★design
- `docs/superpowers/plans/2026-11-05-multi-device-consistency-p4-projection-seq.md`
- `docs/superpowers/plans/2026-11-05-multi-device-consistency-p3-ack-delivery.md`
- `docs/superpowers/plans/2026-11-04-unified-channel-event-projection.md`
- `docs/superpowers/specs/2026-11-04-unified-channel-event-projection-design.md` ★design
- `docs/superpowers/plans/2026-11-04-multi-device-consistency-p2-durable.md`
- `docs/superpowers/plans/2026-11-04-multi-device-consistency-p0-p1.md`
- `docs/superpowers/plans/2026-11-04-e2-delivery-card-v1.md`
- `docs/superpowers/plans/2026-11-04-conversation-turn-share.md`
- `docs/superpowers/specs/2026-11-03-proposal-card-credits-and-turn-estimate-ssot.md` ★design
- `docs/superpowers/specs/2026-11-03-credit-consumption-display-design.md` ★design
- `docs/superpowers/plans/2026-11-02-points-display-single-source.md`
- `docs/superpowers/specs/2026-11-02-p1d-state-machine-input.md` ★design
- `docs/superpowers/specs/2026-11-02-p1d-approval-tiering-design.md` ★design
- `docs/superpowers/specs/2026-11-02-p1c-write-path-governance-design.md` ★design
- `docs/superpowers/specs/2026-11-02-delivery-card-v1-design.md` ★design
- `docs/superpowers/plans/2026-11-01-red-car-disconnect-misreport-duplicate-rootfix.md`
- `docs/superpowers/specs/2026-11-01-red-car-disconnect-misreport-duplicate-rootfix-design.md` ★design
- `docs/superpowers/specs/2026-11-01-p1a-suspend-persistence-design.md` ★design
- `docs/superpowers/specs/2026-11-01-mobile-editor-sheet-ios-redesign.md` ★design
- `docs/superpowers/plans/2026-10-29-mobile-viewer-chrome-v15.md`
- `docs/superpowers/specs/2026-10-28-askuser-card-visual-refinement.md` ★design
- `docs/superpowers/plans/2026-10-28-agent-history-recovery-h0-h1.md`
- `docs/superpowers/plans/2026-10-27-project-gallery-consolidation-hotfix.md`
- `docs/superpowers/plans/2026-10-27-mobile-web-three-page-topbar-redesign.md`
- `docs/superpowers/plans/2026-10-27-mobile-proposal-annotation-flow.md`
- `docs/superpowers/plans/2026-10-26-sp-d-edge-validation.md`
- `docs/superpowers/specs/2026-10-26-sp-d-edge-validation-design.md` ★design
- `docs/superpowers/plans/2026-10-26-shared-agent-subscription.md`
- `docs/superpowers/specs/2026-10-26-shared-agent-subscription-design.md` ★design
- `docs/superpowers/plans/2026-10-26-project-gallery-consolidation.md`
- `docs/superpowers/plans/2026-10-24-brand-anchor-icons.md`
- `docs/superpowers/specs/2026-10-23-sp-c-viewport-restore-design.md` ★design
- `docs/superpowers/plans/2026-10-22-sp-b-align-guides.md`
- `docs/superpowers/specs/2026-10-22-sp-b-align-guides-design.md` ★design
- `docs/superpowers/plans/2026-10-21-turn-continuity.md`
- `docs/superpowers/specs/2026-10-21-turn-continuity-design.md` ★design
- `docs/superpowers/specs/2026-10-21-turn-continuity-batch3-design.md` ★design
- `docs/superpowers/specs/2026-10-21-steer-history-persist-design.md` ★design
- `docs/superpowers/plans/2026-10-21-multi-device-consistency.md`
- `docs/superpowers/specs/2026-10-21-multi-device-consistency-evidence.md` ★design
- `docs/superpowers/specs/2026-10-21-multi-device-consistency-design.md` ★design
- `docs/superpowers/plans/2026-10-21-group-frame-size-and-resize.md`
- `docs/superpowers/plans/2026-10-21-group-frame-size-and-resize-pr.md`
- `docs/superpowers/plans/2026-10-17-alipay-sandbox-verification.md`
- `docs/superpowers/specs/2026-10-17-agent-turn-identity-codex-review.md` ★design
- `docs/superpowers/plans/2026-10-16-agent-composer-uiux.md`
- `docs/superpowers/plans/2026-10-14-p1a-pricing-publishing-gray-release.md`
- `docs/superpowers/specs/2026-10-14-agent-conversation-three-defects-analysis.md` ★design
- `docs/superpowers/plans/2026-10-13-pr1-failure-toast-agent-diagnose.md`
- `docs/superpowers/plans/2026-10-13-p0-pricing-equivalent-migration.md`
- `docs/superpowers/plans/2026-10-12-rate-limited-error-code.md`
- `docs/superpowers/plans/2026-10-11-ops-console.md`
- `docs/superpowers/plans/2026-10-11-automations-p0.md`
- `docs/superpowers/specs/2026-10-11-automations-design.md` ★design
- `docs/superpowers/plans/2026-10-10-turn-budget.md`
- `docs/superpowers/specs/2026-10-10-turn-budget-design.md` ★design
- `docs/superpowers/plans/2026-10-10-model-platform-hardening-b3.md`
- `docs/superpowers/plans/2026-10-10-model-platform-hardening-b2.md`
- `docs/superpowers/specs/2026-10-09-mph-s12-model-health-stats-design.md` ★design
- `docs/superpowers/specs/2026-10-09-model-platform-hardening-design.md` ★design
- `docs/superpowers/plans/2026-10-09-model-platform-hardening-b1.md`
- `docs/superpowers/plans/2026-10-09-model-platform-hardening-b0.md`
- `docs/superpowers/plans/2026-10-08-text-pipeline-hardening.md`
- `docs/superpowers/specs/2026-10-08-text-pipeline-hardening-design.md` ★design
- `docs/superpowers/specs/2026-10-06-u6-3-audio-capability-source.md` ★design
- `docs/superpowers/plans/2026-10-06-selection-as-default-reference.md`
- `docs/superpowers/plans/2026-10-04-prompt-audit-gap-status.md`
- `docs/superpowers/plans/2026-10-04-metrics-observability.md`
- `docs/superpowers/specs/2026-10-04-metrics-observability-design.md` ★design
- `docs/superpowers/plans/2026-10-04-agents-md-hardening.md`
- `docs/superpowers/specs/2026-10-04-agents-md-hardening-design.md` ★design
- `docs/superpowers/plans/2026-09-29-pi-events-live-subscribe.md`
- `docs/superpowers/specs/2026-09-29-pi-events-live-subscribe-design.md` ★design
- `docs/superpowers/plans/2026-09-25-d-eta-skill-framework.md`
- `docs/superpowers/plans/2026-09-23-p1-prompt-context-audit.md`
- `docs/superpowers/plans/2026-09-23-p1-nest-http-contract-audit.md`
- `docs/superpowers/plans/2026-09-18-production-gold-test-guide.md`
- `docs/superpowers/plans/2026-09-17-selection-batch-generate.md`
- `docs/superpowers/specs/2026-09-17-selection-batch-generate-design.md` ★design
- `docs/superpowers/plans/2026-09-12-fallback-pending-dock-cancel.md`

</details>

<details><summary>⛔ superseded · 8 份</summary>

- `docs/superpowers/specs/2026-12-02-slot-gate-refkey-hint-design.md` ★design
- `docs/superpowers/plans/2026-11-16-d1-creative-asset-contract-finalization.md`
- `docs/superpowers/plans/2026-11-16-builtin-skills-discoverability.md`
- `docs/superpowers/plans/2026-11-15-d1-creative-asset-contract.md`
- `docs/superpowers/plans/2026-11-10-pr5-mobile-isMobile-layout-convergence.md`
- `docs/superpowers/specs/2026-11-04-e2a-ghost-delivery-summary-design.md` ★design
- `docs/superpowers/specs/2026-10-28-agent-history-recovery-h0-h1-design.md` ★design
- `docs/superpowers/specs/2026-10-26-project-gallery-consolidation-design.md` ★design

</details>

### 画布工具与交互（93 份）

<details><summary>🟢 living · 44 份</summary>

- `docs/superpowers/plans/2026-12-02-propose-gate-hardening.md`
- `docs/superpowers/specs/2026-12-02-propose-gate-hardening-design.md` ★design
- `docs/superpowers/plans/2026-11-15-a3-propose-plan-assumptions.md`
- `docs/superpowers/specs/2026-11-15-a3-propose-plan-assumptions-design.md` ★design
- `docs/superpowers/plans/2026-11-11-propose-plan-visibility.md`
- `docs/superpowers/plans/2026-11-11-propose-plan-visibility-p1.md`
- `docs/superpowers/specs/2026-11-09-sp-e-canvas-cas-decision-gate-design.md` ★design
- `docs/superpowers/plans/2026-11-09-pc-canvas-legacy-adjudication.md`
- `docs/superpowers/specs/2026-11-09-pc-canvas-legacy-adjudication-design.md` ★design
- `docs/superpowers/plans/2026-11-06-visp-phase2-validate-canvas-layout.md`
- `docs/superpowers/plans/2026-11-05-canvas-digest.md`
- `docs/superpowers/plans/2026-10-30-propose-confirm-execution-unity.md`
- `docs/superpowers/plans/2026-10-28-text-node-html-artifact.md`
- `docs/superpowers/specs/2026-10-28-text-node-html-artifact-design.md` ★design
- `docs/superpowers/plans/2026-10-28-canvas-edge-remedy-loop.md`
- `docs/superpowers/specs/2026-10-28-canvas-edge-remedy-loop-design.md` ★design
- `docs/superpowers/plans/2026-10-25-mobile-node-lifecycle.md`
- `docs/superpowers/specs/2026-10-25-mobile-node-lifecycle-design.md` ★design
- `docs/superpowers/plans/2026-10-20-group-native-node.md`
- `docs/superpowers/plans/2026-10-20-agent-canvas-batch-layout.md`
- `docs/superpowers/plans/2026-10-19-propose-confirm-single-surface.md`
- `docs/superpowers/specs/2026-10-19-propose-confirm-single-surface-design.md` ★design
- `docs/superpowers/plans/2026-10-16-canvas-id-binding-phase1.md`
- `docs/superpowers/plans/2026-10-14-view-canvas-media.md`
- `docs/superpowers/specs/2026-10-14-view-canvas-media-design.md` ★design
- `docs/superpowers/specs/2026-10-13-canvas-settings-panel-design.md` ★design
- `docs/superpowers/specs/2026-10-06-propose-confirm-deterministic-design.md` ★design
- `docs/superpowers/plans/2026-10-06-audio-node-unified-capability.md`
- `docs/superpowers/specs/2026-10-06-audio-node-unified-capability-design.md` ★design
- `docs/superpowers/plans/2026-10-03-tool-contract-and-canvas-render-card.md`
- `docs/superpowers/plans/2026-09-16-generic-canvas-compose.md`
- `docs/superpowers/specs/2026-09-16-generic-canvas-compose-design.md` ★design
- `docs/superpowers/plans/2026-09-16-canvas-operator-2e2-operator-set.md`
- `docs/superpowers/plans/2026-09-16-agent-bare-gen-propose-bind.md`
- `docs/superpowers/specs/2026-09-16-agent-bare-gen-propose-bind-design.md` ★design
- `docs/superpowers/plans/2026-09-15-prompt-node-image-refs.md`
- `docs/superpowers/specs/2026-09-15-prompt-node-image-refs-design.md` ★design
- `docs/superpowers/plans/2026-09-12-canvas-workflow-exchange.md`
- `docs/superpowers/specs/2026-09-12-canvas-workflow-exchange-design.md` ★design
- `docs/superpowers/specs/2026-08-10-agent-canvas-ref-pick-design.md` ★design
- `docs/superpowers/specs/2026-07-23-canvas-task-undo-video-ux-design.md` ★design
- `docs/superpowers/specs/2026-07-22-canvas-upload-history-works-design.md` ★design
- `docs/superpowers/specs/2026-07-20-points-dock-node-ux-design.md` ★design
- `docs/superpowers/specs/2026-07-20-node-task-status-feedback-design.md` ★design

</details>

<details><summary>🔒 frozen · 48 份</summary>

- `docs/superpowers/plans/2026-11-29-video-settle-node-rebind.md`
- `docs/superpowers/specs/2026-11-29-video-settle-node-rebind-design.md` ★design
- `docs/superpowers/specs/2026-11-14-c2b-acceptance-canvas-state-design.md` ★design
- `docs/superpowers/specs/2026-11-11-propose-plan-visibility-design.md` ★design
- `docs/superpowers/specs/2026-11-10-mobile-node-connect-enhancement-design.md` ★design
- `docs/superpowers/specs/2026-11-05-canvas-digest-design.md` ★design
- `docs/superpowers/specs/2026-11-05-agent-canvas-visual-perception-design.md` ★design
- `docs/superpowers/plans/2026-11-02-propose-card-ux-optimization.md`
- `docs/superpowers/specs/2026-11-02-propose-card-ux-optimization-design.md` ★design
- `docs/superpowers/specs/2026-10-30-propose-confirm-execution-unity-design.md` ★design
- `docs/superpowers/specs/2026-10-26-mobile-node-lifecycle-gap-audit-current.md` ★design
- `docs/superpowers/specs/2026-10-25-mobile-node-lifecycle-audit-report.md` ★design
- `docs/superpowers/plans/2026-10-23-mobile-node-refactor-r4.md`
- `docs/superpowers/plans/2026-10-23-mobile-node-refactor-r3.md`
- `docs/superpowers/plans/2026-10-23-mobile-node-refactor-r2.md`
- `docs/superpowers/specs/2026-10-20-agent-canvas-batch-layout-design.md` ★design
- `docs/superpowers/specs/2026-10-16-canvas-write-tool-chain-design.md` ★design
- `docs/superpowers/plans/2026-10-13-propose-outcome-metric-p2.md`
- `docs/superpowers/plans/2026-10-13-propose-confirm-evidence-p0.md`
- `docs/superpowers/specs/2026-10-13-propose-confirm-evidence-and-clarify-matrix-design.md` ★design
- `docs/superpowers/specs/2026-10-03-tool-contract-and-canvas-render-card-design.md` ★design
- `docs/superpowers/plans/2026-09-29-canvas-node-crud-completeness.md`
- `docs/superpowers/specs/2026-09-29-canvas-node-crud-completeness-design.md` ★design
- `docs/superpowers/plans/2026-09-29-agent-tool-canvas-sessionid-hotfix.md`
- `docs/superpowers/specs/2026-09-29-agent-tool-canvas-sessionid-hotfix-design.md` ★design
- `docs/superpowers/specs/2026-09-28-arrange-nodes-tool-design.md` ★design
- `docs/superpowers/plans/2026-09-24-ui-command-canvas-action-design.md`
- `docs/superpowers/plans/2026-09-24-p1-canvas-context-injection.md`
- `docs/superpowers/plans/2026-09-23-p1-canvas-tool-inventory.md`
- `docs/superpowers/plans/2026-09-16-canvas-operator-2e3-v1-skeleton.md`
- `docs/superpowers/specs/2026-09-16-canvas-operator-2e-design.md` ★design
- `docs/superpowers/plans/2026-08-21-canvas-media-info-footer.md`
- `docs/superpowers/specs/2026-08-21-canvas-media-info-footer-design.md` ★design
- `docs/superpowers/plans/2026-08-18-canvas-duplicate-agent-p2.md`
- `docs/superpowers/plans/2026-08-17-canvas-node-duplicate.md`
- `docs/superpowers/specs/2026-08-17-canvas-node-duplicate-design.md` ★design
- `docs/superpowers/plans/2026-08-08-agent-canvas-control-surface.md`
- `docs/superpowers/specs/2026-08-08-agent-canvas-control-surface-design.md` ★design
- `docs/superpowers/plans/2026-08-03-agent-phase-c-canvas-sync-gen.md`
- `docs/superpowers/specs/2026-08-03-agent-phase-c-canvas-sync-gen-design.md` ★design
- `docs/superpowers/plans/2026-07-23-canvas-task-undo-video-ux.md`
- `docs/superpowers/plans/2026-07-22-canvas-upload-history-works.md`
- `docs/superpowers/plans/2026-07-20-points-dock-node-ux.md`
- `docs/superpowers/plans/2026-07-20-node-task-status-feedback.md`
- `docs/superpowers/plans/2026-07-19-c21-canvas-refs.md`
- `docs/superpowers/specs/2026-07-19-c21-canvas-refs-design.md` ★design
- `docs/superpowers/plans/2026-07-18-node-data-flow-refs.md`
- `docs/superpowers/specs/2026-07-18-node-data-flow-refs-design.md` ★design

</details>

<details><summary>⛔ superseded · 1 份</summary>

- `docs/superpowers/specs/2026-10-25-mobile-node-lifecycle-review-draft.md` ★design

</details>

### 生成管线（图像/视频/3D）（60 份）

<details><summary>🟢 living · 10 份</summary>

- `docs/superpowers/plans/2026-11-22-generation-auto-approve-gate.md`
- `docs/superpowers/specs/2026-10-13-generation-failure-recovery-and-motion-prompt-design.md` ★design
- `docs/superpowers/specs/2026-09-13-minimax-h3-full-video-design.md` ★design
- `docs/superpowers/plans/2026-09-13-fal-h3-max-video-min.md`
- `docs/superpowers/specs/2026-09-13-fal-h3-max-video-min-design.md` ★design
- `docs/superpowers/specs/2026-09-11-image-prompting-guide-catalog-fill-design.md` ★design
- `docs/superpowers/specs/2026-09-11-image-prompting-guide-catalog-design.md` ★design
- `docs/superpowers/specs/2026-09-10-wave-a-delivery-program-design.md` ★design
- `docs/superpowers/specs/2026-08-08-media-storage-download-deferred-design.md` ★design
- `docs/superpowers/specs/2026-08-05-turnaround-image-pipeline-design.md` ★design

</details>

<details><summary>🔒 frozen · 50 份</summary>

- `docs/superpowers/specs/2026-12-07-seedance25-apimart-routing-design.md` ★design
- `docs/superpowers/specs/2026-12-04-seedance25-tasktype-frontend-design.md` ★design
- `docs/superpowers/plans/2026-12-04-creative-harness-frameroles-agnes.md`
- `docs/superpowers/specs/2026-12-04-agnes-ref-media-expansion-design.md` ★design
- `docs/superpowers/plans/2026-12-04-agnes-ref-media-and-tasktype-ui.md`
- `docs/superpowers/plans/2026-12-03-seedance25-task-types.md`
- `docs/superpowers/specs/2026-12-03-seedance25-task-types-design.md` ★design
- `docs/superpowers/plans/2026-12-03-agnes25-multi-reference-semantics.md`
- `docs/superpowers/specs/2026-12-03-agnes25-multi-reference-semantics-design.md` ★design
- `docs/superpowers/plans/2026-12-03-agnes25-keyframe-aspect-ratio.md`
- `docs/superpowers/specs/2026-12-03-agnes25-keyframe-aspect-ratio-design.md` ★design
- `docs/superpowers/specs/2026-11-29-node-generation-projection-rca-and-fix-design.md` ★design
- `docs/superpowers/plans/2026-11-29-node-generation-projection-fix.md`
- `docs/superpowers/specs/2026-11-22-generation-auto-approve-gate-design.md` ★design
- `docs/superpowers/plans/2026-11-14-c2a-acceptance-generation-oracle-plan.md`
- `docs/superpowers/specs/2026-11-14-c2a-acceptance-generation-oracle-design.md` ★design
- `docs/superpowers/specs/2026-11-04-generation-terminal-projection-design.md` ★design
- `docs/superpowers/plans/2026-11-03-e1-generation-terminal-write-tap.md`
- `docs/superpowers/specs/2026-11-01-p1b-generation-job-design.md` ★design
- `docs/superpowers/plans/2026-10-13-pr3-generation-failure-recovery.md`
- `docs/superpowers/plans/2026-10-04-media-generation-pipeline.md`
- `docs/superpowers/specs/2026-10-04-media-generation-audit.md` ★design
- `docs/superpowers/plans/2026-09-29-p0-abort-cascade-sse-resume.md`
- `docs/superpowers/specs/2026-09-26-byok-into-pi-runtime-design.md` ★design
- `docs/superpowers/plans/2026-09-14-minimax-h3-p1-reference.md`
- `docs/superpowers/plans/2026-09-14-minimax-h3-p0-video.md`
- `docs/superpowers/plans/2026-09-12-wave-a-a1-upscale.md`
- `docs/superpowers/specs/2026-09-12-wave-a-a1-sts-upscale-design.md` ★design
- `docs/superpowers/plans/2026-09-12-wave-a-a1-sts-direct-upload.md`
- `docs/superpowers/plans/2026-09-11-image-prompting-guide-catalog.md`
- `docs/superpowers/plans/2026-09-11-image-prompting-guide-catalog-fill.md`
- `docs/superpowers/plans/2026-09-10-wave-a-a3-media-persist.md`
- `docs/superpowers/specs/2026-09-10-wave-a-a3-media-persist-design.md` ★design
- `docs/superpowers/plans/2026-08-15-media-inspector.md`
- `docs/superpowers/specs/2026-08-15-media-inspector-design.md` ★design
- `docs/superpowers/specs/2026-08-15-i2v-upstream-capability-audit-design.md` ★design
- `docs/superpowers/plans/2026-08-15-i2v-capability-productization.md`
- `docs/superpowers/plans/2026-08-14-unified-image-to-video-pipeline.md`
- `docs/superpowers/specs/2026-08-14-unified-image-to-video-pipeline-design.md` ★design
- `docs/superpowers/plans/2026-08-08-seedance-agnes-video-adapter.md`
- `docs/superpowers/specs/2026-08-08-seedance-agnes-video-adapter-design.md` ★design
- `docs/superpowers/plans/2026-08-06-seedream-gpt-image2-apimart.md`
- `docs/superpowers/specs/2026-08-06-seedream-gpt-image2-apimart-design.md` ★design
- `docs/superpowers/plans/2026-08-05-turnaround-image-pipeline.md`
- `docs/superpowers/plans/2026-07-21-node-generation-failure-diagnostics.md`
- `docs/superpowers/specs/2026-07-21-node-generation-failure-diagnostics-design.md` ★design
- `docs/superpowers/plans/2026-07-19-c2-canvas-generation-adapter.md`
- `docs/superpowers/specs/2026-07-19-c2-canvas-generation-adapter-design.md` ★design
- `docs/superpowers/plans/2026-07-19-byok-provider-channels.md`
- `docs/superpowers/specs/2026-07-19-byok-provider-channels-design.md` ★design

</details>

### 工具与运行时内核（55 份）

<details><summary>🟢 living · 12 份</summary>

- `docs/superpowers/plans/2026-11-15-subagent-pending-work-barrier-plan.md`
- `docs/superpowers/specs/2026-11-15-subagent-pending-work-barrier-design.md` ★design
- `docs/superpowers/specs/2026-11-12-spawn-subagent-trigger-strategy.md` ★design
- `docs/superpowers/specs/2026-11-11-subagent-tier-promotion-design.md` ★design
- `docs/superpowers/specs/2026-11-11-subagent-result-delivery-design.md` ★design
- `docs/superpowers/specs/2026-11-09-pc-visual-regression-harness-design.md` ★design
- `docs/superpowers/specs/2026-10-02-pi-runtime-capability-fullfillment-design.md` ★design
- `docs/superpowers/plans/2026-09-29-persistent-harness-session.md`
- `docs/superpowers/specs/2026-09-16-sse-tool-call-emit-design.md` ★design
- `docs/superpowers/specs/2026-09-14-codex-style-tool-plan-harness-design.md` ★design
- `docs/superpowers/specs/2026-08-04-loop-engineering-design.md` ★design
- `docs/superpowers/specs/2026-07-23-agent-runtime-langgraph-design.md` ★design

</details>

<details><summary>🔒 frozen · 41 份</summary>

- `docs/superpowers/plans/2026-12-03-creative-harness-single-writer-p1.md`
- `docs/superpowers/plans/2026-12-03-creative-harness-evidence-failclosed-p0.md`
- `docs/superpowers/plans/2026-12-03-creative-harness-authority-producer-p2.md`
- `docs/superpowers/plans/2026-11-29-runtime-oom-resume.md`
- `docs/superpowers/specs/2026-11-29-runtime-oom-resume-design.md` ★design
- `docs/superpowers/plans/2026-11-28-video-queue-full-delayed-resubmit.md`
- `docs/superpowers/specs/2026-11-28-video-queue-full-delayed-resubmit-design.md` ★design
- `docs/superpowers/plans/2026-11-28-tool-call-sanitizer.md`
- `docs/superpowers/specs/2026-11-28-tool-call-sanitizer-design.md` ★design
- `docs/superpowers/plans/2026-11-17-subagent-sse-visibility.md`
- `docs/superpowers/specs/2026-11-17-subagent-sse-visibility-design.md` ★design
- `docs/superpowers/specs/2026-11-16-b1-gate-toolset-narrow-plan.md` ★design
- `docs/superpowers/plans/2026-11-14-subagent-contract-d2-nonblock-plan.md`
- `docs/superpowers/specs/2026-11-14-subagent-contract-d2-nonblock-design.md` ★design
- `docs/superpowers/plans/2026-11-12-subagent-task-ledger.md`
- `docs/superpowers/specs/2026-11-12-subagent-task-ledger-design.md` ★design
- `docs/superpowers/plans/2026-11-11-subagent-tier-promotion.md`
- `docs/superpowers/plans/2026-11-11-subagent-result-delivery.md`
- `docs/superpowers/specs/2026-11-11-subagent-invocation-escalation-design.md` ★design
- `docs/superpowers/plans/2026-11-11-queue-user-bubble-context-verify.md`
- `docs/superpowers/specs/2026-11-11-queue-user-bubble-context-verify-design.md` ★design
- `docs/superpowers/plans/2026-11-09-pc-visual-regression-harness.md`
- `docs/superpowers/plans/2026-10-12-tool-details-contract-p0.md`
- `docs/superpowers/specs/2026-10-12-tool-details-contract-design.md` ★design
- `docs/superpowers/plans/2026-10-10-c4-subagent.md`
- `docs/superpowers/specs/2026-10-10-c4-subagent-design.md` ★design
- `docs/superpowers/plans/2026-10-09-task-tool-todo-write.md`
- `docs/superpowers/specs/2026-10-09-task-tool-design.md` ★design
- `docs/superpowers/plans/2026-10-02-pi-runtime-capability-fullfillment.md`
- `docs/superpowers/specs/2026-09-29-persistent-harness-session-design.md` ★design
- `docs/superpowers/plans/2026-09-28-agent-tool-p0-web-and-delete.md`
- `docs/superpowers/specs/2026-09-28-agent-tool-p0-web-and-delete-design.md` ★design
- `docs/superpowers/plans/2026-09-24-ui-command-tools-impl.md`
- `docs/superpowers/plans/2026-09-24-b5-b3-gen-lifecycle-tools.md`
- `docs/superpowers/plans/2026-09-24-b2-write-tools.md`
- `docs/superpowers/plans/2026-09-23-p1-tool-usage-evidence.md`
- `docs/superpowers/plans/2026-09-16-sse-tool-call-emit.md`
- `docs/superpowers/plans/2026-09-14-codex-style-tool-plan-harness.md`
- `docs/superpowers/specs/2026-09-14-agent-atomic-as-tools-design.md` ★design
- `docs/superpowers/specs/2026-08-09-explore-tool-reliability-phase2-design.md` ★design
- `docs/superpowers/plans/2026-07-24-agent-runtime-langgraph.md`

</details>

<details><summary>⛔ superseded · 2 份</summary>

- `docs/superpowers/specs/2026-11-15-b3-tool-guidelines-design.md` ★design
- `docs/superpowers/plans/2026-11-11-subagent-invocation-escalation.md`

</details>

### Agent 交互与可见性（41 份）

<details><summary>🟢 living · 18 份</summary>

- `docs/superpowers/plans/2026-11-17-p3-import-chip-manage.md`
- `docs/superpowers/plans/2026-11-15-composer-paste-text-chip.md`
- `docs/superpowers/specs/2026-11-15-composer-paste-text-chip-design.md` ★design
- `docs/superpowers/plans/2026-10-13-sidebar-ref-bind-pr-a.md`
- `docs/superpowers/specs/2026-10-13-sidebar-ref-bind-invariant-design.md` ★design
- `docs/superpowers/plans/2026-09-30-ask-user-blocking.md`
- `docs/superpowers/specs/2026-09-30-ask-user-blocking-design.md` ★design
- `docs/superpowers/plans/2026-09-26-p1-turn-presentation.md`
- `docs/superpowers/plans/2026-09-25-execution-trace-observability.md`
- `docs/superpowers/plans/2026-09-16-agent-sidebar-media-propose-bind.md`
- `docs/superpowers/specs/2026-09-16-agent-sidebar-media-propose-bind-design.md` ★design
- `docs/superpowers/plans/2026-09-15-agent-sidebar-media-parse.md`
- `docs/superpowers/specs/2026-09-15-agent-sidebar-media-parse-design.md` ★design
- `docs/superpowers/plans/2026-09-06-chat-sink-sidebar-l1.md`
- `docs/superpowers/specs/2026-08-07-agent-sidebar-material-entry-design.md` ★design
- `docs/superpowers/specs/2026-08-07-agent-sidebar-m3-explicit-refs-design.md` ★design
- `docs/superpowers/specs/2026-08-06-agent-sidebar-copy-design.md` ★design
- `docs/superpowers/specs/2026-07-25-agent-task-progress-card-design.md` ★design

</details>

<details><summary>🔒 frozen · 20 份</summary>

- `docs/superpowers/plans/2026-11-28-followups-billing-classifier.md`
- `docs/superpowers/specs/2026-11-28-followups-billing-classifier-design.md` ★design
- `docs/superpowers/specs/2026-11-17-p3-import-chip-manage-design.md` ★design
- `docs/superpowers/specs/2026-11-17-e2e-followup-ui-fixes-design.md` ★design
- `docs/superpowers/specs/2026-10-28-agent-wait-timeline-single-source-design.md` ★design
- `docs/superpowers/plans/2026-10-14-sidebar-ref-bind-pr-d.md`
- `docs/superpowers/plans/2026-10-14-sidebar-ref-bind-pr-c.md`
- `docs/superpowers/plans/2026-10-14-sidebar-ref-bind-pr-b.md`
- `docs/superpowers/plans/2026-10-01-agent-progress-visible.md`
- `docs/superpowers/specs/2026-09-28-ask-user-tool-design.md` ★design
- `docs/superpowers/specs/2026-09-06-chat-sink-sidebar-l1-design.md` ★design
- `docs/superpowers/plans/2026-08-09-sidebar-ref-image-routing-full.md`
- `docs/superpowers/specs/2026-08-09-sidebar-ref-image-routing-design.md` ★design
- `docs/superpowers/plans/2026-08-07-agent-sidebar-material-entry.md`
- `docs/superpowers/plans/2026-08-07-agent-sidebar-m3-explicit-refs.md`
- `docs/superpowers/plans/2026-08-06-agent-execution-trace-p1-p2.md`
- `docs/superpowers/specs/2026-08-06-agent-execution-trace-design.md` ★design
- `docs/superpowers/plans/2026-07-25-agent-task-progress-card.md`
- `docs/superpowers/plans/2026-07-20-text-image-timeout-thinking.md`
- `docs/superpowers/specs/2026-07-20-text-image-timeout-thinking-design.md` ★design

</details>

<details><summary>⛔ superseded · 3 份</summary>

- `docs/superpowers/plans/2026-11-22-turn-phase-progress.md`
- `docs/superpowers/specs/2026-11-22-turn-phase-progress-design.md` ★design
- `docs/superpowers/plans/2026-08-09-sidebar-ref-image-routing.md`

</details>

### 画布产品能力（原子/意图/neowow）（37 份）

<details><summary>🟢 living · 9 份</summary>

- `docs/superpowers/specs/2026-12-05-series-git-workflow-design.md` ★design
- `docs/superpowers/specs/2026-09-15-agent-arrange-along-edges-design.md` ★design
- `docs/superpowers/plans/2026-08-11-product-visual-scheme-v2.md`
- `docs/superpowers/specs/2026-08-11-product-visual-phase2-scheme-ssot-design.md` ★design
- `docs/superpowers/plans/2026-08-10-ecommerce-product-visual.md`
- `docs/superpowers/specs/2026-08-10-ecommerce-product-visual-design.md` ★design
- `docs/superpowers/specs/2026-08-05-commercial-storyboard-design.md` ★design
- `docs/superpowers/specs/2026-07-26-graph-engineering-design.md` ★design
- `docs/superpowers/specs/2026-07-17-prompt-node-intent-templates-design.md` ★design

</details>

<details><summary>🔒 frozen · 27 份</summary>

- `docs/superpowers/plans/2026-11-28-intent-dedup-failed-turn.md`
- `docs/superpowers/specs/2026-11-28-intent-dedup-failed-turn-design.md` ★design
- `docs/superpowers/specs/2026-09-28-two-product-line-boundary-mapping.md` ★design
- `docs/superpowers/specs/2026-09-21-agent-batch-confirm-and-auto-mode-design.md` ★design
- `docs/superpowers/plans/2026-08-13-product-visual-journey-trace.md`
- `docs/superpowers/specs/2026-08-13-product-visual-journey-trace-design.md` ★design
- `docs/superpowers/specs/2026-08-11-product-visual-phase2-scheme-ssot-uat.md` ★design
- `docs/superpowers/specs/2026-08-11-product-visual-phase2-scheme-ssot-test-cases.md` ★design
- `docs/superpowers/plans/2026-08-11-agent-conversation-ux-product-visual.md`
- `docs/superpowers/specs/2026-08-11-agent-conversation-ux-product-visual-design.md` ★design
- `docs/superpowers/plans/2026-08-09-atomic-intent-ir.md`
- `docs/superpowers/specs/2026-08-09-atomic-intent-ir-design.md` ★design
- `docs/superpowers/plans/2026-08-07-platform-route-skill-boundary.md`
- `docs/superpowers/specs/2026-08-07-platform-route-skill-boundary-design.md` ★design
- `docs/superpowers/plans/2026-08-05-intent-planning-guard.md`
- `docs/superpowers/specs/2026-08-05-intent-planning-guard-design.md` ★design
- `docs/superpowers/plans/2026-08-05-intent-llm-structured-parse.md`
- `docs/superpowers/specs/2026-08-05-intent-llm-structured-parse-design.md` ★design
- `docs/superpowers/plans/2026-08-04-atomic-regenerate.md`
- `docs/superpowers/plans/2026-08-04-atomic-intent-hybrid-phases.md`
- `docs/superpowers/specs/2026-08-04-atomic-intent-hybrid-design.md` ★design
- `docs/superpowers/specs/2026-08-03-atomic-studio-intent-design.md` ★design
- `docs/superpowers/plans/2026-07-19-dock-studio-model-adapter.md`
- `docs/superpowers/specs/2026-07-19-dock-studio-model-adapter-design.md` ★design
- `docs/superpowers/plans/2026-07-17-prompt-node-intent-templates.md`
- `docs/superpowers/plans/2026-07-09-neowow-workflow.md`
- `docs/superpowers/specs/2026-07-09-neowow-workflow-design.md` ★design

</details>

<details><summary>⛔ superseded · 1 份</summary>

- `docs/superpowers/plans/2026-09-15-agent-arrange-along-edges.md`

</details>

### 规划与执行计划（31 份）

<details><summary>🟢 living · 7 份</summary>

- `docs/superpowers/specs/2026-11-23-plan-confirm-duplicate-title-rootfix-design.md` ★design
- `docs/superpowers/specs/2026-11-09-phase2-l1-command-scope-clarification-design.md` ★design
- `docs/superpowers/specs/2026-09-16-agent-atomic-phase-2d3-design.md` ★design
- `docs/superpowers/specs/2026-09-15-agent-atomic-phase-2d2-design.md` ★design
- `docs/superpowers/specs/2026-09-14-agent-atomic-phase-2c-design.md` ★design
- `docs/superpowers/specs/2026-08-03-agent-phase-c2-dock-model-skillid-design.md` ★design
- `docs/superpowers/specs/2026-07-24-agent-chat-ux-phase1-design.md` ★design

</details>

<details><summary>🔒 frozen · 23 份</summary>

- `docs/superpowers/plans/2026-11-11-task-planning-engineering-roadmap.md`
- `docs/superpowers/specs/2026-11-11-task-planning-engineering-roadmap-design.md` ★design
- `docs/superpowers/plans/2026-11-09-sp-e-phase1-observability.md`
- `docs/superpowers/plans/2026-11-09-phase4-delete-scope-rebaseline.md`
- `docs/superpowers/specs/2026-11-09-phase4-delete-scope-rebaseline-design.md` ★design
- `docs/superpowers/plans/2026-11-09-phase2-l1-command-scope-clarification.md`
- `docs/superpowers/specs/2026-11-08-agent-siderail-phase3-closeout.md` ★design
- `docs/superpowers/plans/2026-11-06-sse-conversation-view-unification-phase0-1.md`
- `docs/superpowers/plans/2026-11-05-visp-phase1a-read-media.md`
- `docs/superpowers/specs/2026-11-04-e-series-presence-roadmap-design.md` ★design
- `docs/superpowers/specs/2026-10-31-p1-root-cure-roadmap-design.md` ★design
- `docs/superpowers/plans/2026-10-10-plan-gate.md`
- `docs/superpowers/specs/2026-10-10-plan-gate-design.md` ★design
- `docs/superpowers/plans/2026-09-16-agent-atomic-phase-2d3.md`
- `docs/superpowers/plans/2026-09-15-agent-atomic-phase-2d2.md`
- `docs/superpowers/plans/2026-09-15-agent-atomic-phase-2d.md`
- `docs/superpowers/specs/2026-09-15-agent-atomic-phase-2d-design.md` ★design
- `docs/superpowers/plans/2026-09-14-agent-atomic-phase-2c3.md`
- `docs/superpowers/plans/2026-09-14-agent-atomic-phase-2c2.md`
- `docs/superpowers/plans/2026-09-14-agent-atomic-phase-2c1.md`
- `docs/superpowers/plans/2026-09-14-agent-atomic-phase-2b.md`
- `docs/superpowers/plans/2026-08-03-agent-phase-c2-dock-model-skillid.md`
- `docs/superpowers/plans/2026-07-24-agent-chat-ux-phase1.md`

</details>

<details><summary>⛔ superseded · 1 份</summary>

- `docs/superpowers/plans/2026-09-14-agent-atomic-phase-2a.md`

</details>

### 图片编辑器与精修台（30 份）

<details><summary>🟢 living · 5 份</summary>

- `docs/superpowers/specs/2026-09-23-refine-selection-unified-design.md` ★design
- `docs/superpowers/specs/2026-09-21-refine-studio-layout-rework-design.md` ★design
- `docs/superpowers/specs/2026-09-21-image-editor-unified-design.md` ★design
- `docs/superpowers/plans/2026-09-21-image-editor-m1-entry-unification.md`
- `docs/superpowers/specs/2026-08-18-cx-image-edit-design.md` ★design

</details>

<details><summary>🔒 frozen · 25 份</summary>

- `docs/superpowers/plans/2026-09-22-workbench-shell-and-outpaint-pilot.md`
- `docs/superpowers/specs/2026-09-22-workbench-shell-and-outpaint-pilot-design.md` ★design
- `docs/superpowers/plans/2026-09-22-refine-matting-unified-apply.md`
- `docs/superpowers/specs/2026-09-22-refine-matting-unified-apply-design.md` ★design
- `docs/superpowers/plans/2026-09-22-refine-m2-capability-pack.md`
- `docs/superpowers/specs/2026-09-22-refine-m2-capability-pack-design.md` ★design
- `docs/superpowers/plans/2026-09-21-refine-studio-layout-rework.md`
- `docs/superpowers/plans/2026-09-15-turnaround-deai-product-four-panel.md`
- `docs/superpowers/specs/2026-09-15-turnaround-deai-product-four-panel-design.md` ★design
- `docs/superpowers/plans/2026-09-15-image-grid-slice.md`
- `docs/superpowers/plans/2026-09-15-image-grid-slice-p1.md`
- `docs/superpowers/specs/2026-09-15-image-grid-slice-p1-design.md` ★design
- `docs/superpowers/specs/2026-09-15-image-grid-slice-design.md` ★design
- `docs/superpowers/plans/2026-08-31-cx-image-edit-sam-point-select.md`
- `docs/superpowers/specs/2026-08-31-cx-image-edit-sam-point-select-design.md` ★design
- `docs/superpowers/plans/2026-08-31-cx-image-edit-sam-mediapipe-fallback.md`
- `docs/superpowers/specs/2026-08-31-cx-image-edit-sam-mediapipe-fallback-design.md` ★design
- `docs/superpowers/plans/2026-08-21-cx-image-edit-selection-tools.md`
- `docs/superpowers/specs/2026-08-21-cx-image-edit-selection-tools-design.md` ★design
- `docs/superpowers/plans/2026-08-19-cx-image-edit-toolchain.md`
- `docs/superpowers/specs/2026-08-19-cx-image-edit-toolchain-design.md` ★design
- `docs/superpowers/plans/2026-08-19-cx-image-edit-sidepanel.md`
- `docs/superpowers/specs/2026-08-19-cx-image-edit-sidepanel-design.md` ★design
- `docs/superpowers/plans/2026-08-18-cx-image-edit.md`
- `docs/superpowers/plans/2026-08-08-media-stream-download-p0.md`

</details>

### 工作流导入导出（21 份）

<details><summary>🟢 living · 4 份</summary>

- `docs/superpowers/specs/2026-09-17-composition-land-production-gaps.md` ★design
- `docs/superpowers/specs/2026-09-15-workflow-recipe-planner-design.md` ★design
- `docs/superpowers/specs/2026-09-12-dock-guide-scene-label-design.md` ★design
- `docs/superpowers/specs/2026-09-11-wave-a-a2-export-pack-design.md` ★design

</details>

<details><summary>🔒 frozen · 15 份</summary>

- `docs/superpowers/plans/2026-11-13-skill-sop-task-decomposition-plan.md`
- `docs/superpowers/specs/2026-11-13-skill-sop-task-decomposition-design.md` ★design
- `docs/superpowers/specs/2026-11-12-c1-canvas-decomposition-eval-design.md` ★design
- `docs/superpowers/plans/2026-09-17-composition-source-bind.md`
- `docs/superpowers/plans/2026-09-16-planner-confirm-instantiate-gate.md`
- `docs/superpowers/plans/2026-09-16-import-default-along-edges.md`
- `docs/superpowers/plans/2026-09-15-workflow-recipe-planner.md`
- `docs/superpowers/plans/2026-09-13-explore-import-workflow-placement.md`
- `docs/superpowers/specs/2026-09-13-explore-import-workflow-placement-design.md` ★design
- `docs/superpowers/plans/2026-09-12-workflow-import-placement.md`
- `docs/superpowers/specs/2026-09-12-workflow-import-placement-design.md` ★design
- `docs/superpowers/plans/2026-09-12-dock-guide-scene-label.md`
- `docs/superpowers/plans/2026-09-12-agent-import-workflow.md`
- `docs/superpowers/specs/2026-09-12-agent-import-workflow-design.md` ★design
- `docs/superpowers/plans/2026-09-11-wave-a-a2-export-pack.md`

</details>

<details><summary>⛔ superseded · 2 份</summary>

- `docs/superpowers/specs/2026-09-17-composition-source-bind-design.md` ★design
- `docs/superpowers/specs/2026-09-16-planner-confirm-instantiate-gate-design.md` ★design

</details>

### 账号/登录/会员（20 份）

<details><summary>🟢 living · 4 份</summary>

- `docs/superpowers/specs/2026-09-16-usage-overview-agnes-design.md` ★design
- `docs/superpowers/specs/2026-09-15-account-chrome-profile-ia-design.md` ★design
- `docs/superpowers/specs/2026-09-14-login-register-invite-legal-design.md` ★design
- `docs/superpowers/specs/2026-09-01-points-stats-personal-center-design.md` ★design

</details>

<details><summary>🔒 frozen · 16 份</summary>

- `docs/superpowers/plans/2026-11-19-invite-section-label.md`
- `docs/superpowers/specs/2026-11-19-invite-section-label-design.md` ★design
- `docs/superpowers/plans/2026-09-17-usage-page-polish.md`
- `docs/superpowers/specs/2026-09-17-usage-page-polish-design.md` ★design
- `docs/superpowers/plans/2026-09-16-usage-overview.md`
- `docs/superpowers/plans/2026-09-15-account-chrome-profile-ia.md`
- `docs/superpowers/plans/2026-09-14-login-register-invite-legal.md`
- `docs/superpowers/plans/2026-09-13-login-slider-captcha-video-carousel.md`
- `docs/superpowers/specs/2026-09-13-login-slider-captcha-video-carousel-design.md` ★design
- `docs/superpowers/plans/2026-09-13-login-neotv-polish-captcha-pool.md`
- `docs/superpowers/specs/2026-09-13-login-neotv-polish-captcha-pool-design.md` ★design
- `docs/superpowers/plans/2026-09-13-login-fullscreen-block-captcha.md`
- `docs/superpowers/specs/2026-09-13-login-fullscreen-block-captcha-design.md` ★design
- `docs/superpowers/plans/2026-09-01-points-stats-personal-center.md`
- `docs/superpowers/plans/2026-09-01-points-stats-neowow-adoption.md`
- `docs/superpowers/specs/2026-09-01-points-stats-neowow-adoption-design.md` ★design

</details>

### UI 交互细节（18 份）

<details><summary>🟢 living · 9 份</summary>

- `docs/superpowers/plans/2026-11-11-sse-p2-durable-interruption.md`
- `docs/superpowers/specs/2026-09-28-agent-conversation-ux-p0-p2-design.md` ★design
- `docs/superpowers/specs/2026-08-12-agent-mid-run-interrupt-design.md` ★design
- `docs/superpowers/specs/2026-08-07-agent-conversation-isolation-design.md` ★design
- `docs/superpowers/plans/2026-07-25-agent-topology-preview-hitl.md`
- `docs/superpowers/specs/2026-07-25-agent-topology-preview-hitl-design.md` ★design
- `docs/superpowers/plans/2026-07-25-agent-consistency-chains.md`
- `docs/superpowers/specs/2026-07-25-agent-consistency-chains-design.md` ★design
- `docs/superpowers/specs/2026-07-25-agent-confirm-loop-hardening-design.md` ★design

</details>

<details><summary>🔒 frozen · 9 份</summary>

- `docs/superpowers/plans/2026-11-12-sse-p2-web-interruption-state.md`
- `docs/superpowers/specs/2026-11-12-sse-p2-web-interruption-state-design.md` ★design
- `docs/superpowers/plans/2026-09-28-agent-conversation-ux-p0-p2.md`
- `docs/superpowers/plans/2026-09-16-canvas-operator-2e1-hitl.md`
- `docs/superpowers/plans/2026-09-06-agent-mid-run-interrupt-pv.md`
- `docs/superpowers/specs/2026-08-10-ui-p1-p2-interactions-design.md` ★design
- `docs/superpowers/specs/2026-08-10-ui-p0-interactions-design.md` ★design
- `docs/superpowers/plans/2026-08-07-agent-conversation-isolation.md`
- `docs/superpowers/plans/2026-07-25-agent-confirm-loop-hardening.md`

</details>

### 长期记忆（11 份）

<details><summary>🟢 living · 8 份</summary>

- `docs/superpowers/specs/2026-10-08-workbuddy-three-layer-memory-design.md` ★design
- `docs/superpowers/plans/2026-10-08-memory-phase2-curation-dedup.md`
- `docs/superpowers/plans/2026-10-08-memory-phase1-quota-budget.md`
- `docs/superpowers/plans/2026-10-06-memory-promotion-m6b.md`
- `docs/superpowers/specs/2026-10-06-memory-promotion-m6b-design.md` ★design
- `docs/superpowers/plans/2026-10-03-agent-memory-scope-isolation.md`
- `docs/superpowers/specs/2026-10-03-agent-memory-scope-isolation-design.md` ★design
- `docs/superpowers/plans/2026-09-29-agent-tool-p1-read-document-memory.md`

</details>

<details><summary>🔒 frozen · 2 份</summary>

- `docs/superpowers/specs/2026-10-08-pilnk-memory-product-adoption-scope.md` ★design
- `docs/superpowers/specs/2026-09-29-agent-tool-p1-read-document-memory-design.md` ★design

</details>

<details><summary>⛔ superseded · 1 份</summary>

- `docs/superpowers/plans/2026-10-08-memory-phase3-conflict-lifecycle.md`

</details>

### 上下文工程（9 份）

<details><summary>🟢 living · 9 份</summary>

- `docs/superpowers/specs/2026-11-20-canvas-domain-design-tokens-refactor-design.md` ★design
- `docs/superpowers/plans/2026-11-19-model-settings-design-tokens-refactor.md`
- `docs/superpowers/specs/2026-11-19-model-settings-design-tokens-refactor-design.md` ★design
- `docs/superpowers/specs/2026-11-15-text-token-reprice-link-design.md` ★design
- `docs/superpowers/plans/2026-11-15-t1-text-token-reprice-link.md`
- `docs/superpowers/plans/2026-10-15-p2-token-precise-billing.md`
- `docs/superpowers/plans/2026-10-01-context-engineering-p0-fixes.md`
- `docs/superpowers/plans/2026-09-30-compaction-wiring.md`
- `docs/superpowers/specs/2026-08-06-agent-context-engineering-design.md` ★design

</details>

### 视觉输入（识图）（8 份）

<details><summary>🟢 living · 7 份</summary>

- `docs/superpowers/specs/2026-11-15-eval-canvas-provisioning-design.md` ★design
- `docs/superpowers/plans/2026-09-29-vision-self-refine-loop.md`
- `docs/superpowers/specs/2026-09-29-vision-self-refine-loop-design.md` ★design
- `docs/superpowers/specs/2026-09-27-sidebar-vision-into-pi-design.md` ★design
- `docs/superpowers/plans/2026-09-16-agent-sidebar-vision-retry-budget-p05.md`
- `docs/superpowers/plans/2026-09-16-agent-sidebar-vision-provider-context.md`
- `docs/superpowers/specs/2026-09-16-agent-sidebar-vision-provider-context-design.md` ★design

</details>

<details><summary>🔒 frozen · 1 份</summary>

- `docs/superpowers/plans/2026-09-24-p1-roadmap-revision.md`

</details>

### 部署与基础设施（6 份）

<details><summary>🟢 living · 3 份</summary>

- `docs/superpowers/specs/2026-11-15-creative-domain-harness-quality-gates-design.md` ★design
- `docs/superpowers/plans/2026-09-23-p1-tool-registry-skeleton.md`
- `docs/superpowers/specs/2026-09-19-pi-lnk-fast-ramp-k3s-design.md` ★design

</details>

<details><summary>🔒 frozen · 3 份</summary>

- `docs/superpowers/plans/2026-10-17-agent-turn-identity-rollout.md`
- `docs/superpowers/plans/2026-07-19-test-infrastructure.md`
- `docs/superpowers/specs/2026-07-19-test-infrastructure-design.md` ★design

</details>

### 提示词注册表（4 份）

<details><summary>🟢 living · 4 份</summary>

- `docs/superpowers/plans/2026-10-04-prompt-engineering.md`
- `docs/superpowers/specs/2026-10-04-prompt-engineering-design.md` ★design
- `docs/superpowers/plans/2026-10-02-w1a-prompt-registry.md`
- `docs/superpowers/specs/2026-10-02-w1a-prompt-registry-design.md` ★design

</details>

---

## 状态判定规则

状态由 `gen_index.py` 按优先级判定：

1. **文内自述状态优先** —— 文档开头有 `状态：` / `Status:` 字段的，直接采信：
   - `已实现/ 已交付 / 已上线 / Implemented` → **frozen**
   - `待实现 / 待评审 / 进行中 / 已批准 / 已拍板` → **living**
   - `superseded / 已废弃 / 已取代` → **superseded**
2. **月份 + 主题兜底** —— 7-8 月为迁移期，功能已随代码落地 → **frozen**；
   9-10 月的活跃主题（画布工具 / 提示词 / 记忆 / 上下文 / 视觉 / Agent 交互）→ **living**；
   其余 → **frozen**。

## 重新生成

```bash
python3 gen_index.py > index_data.json   # 重新判定
python3 gen_index_md.py                  # 重新生成本文件
```

新增文档后需重跑，并把新文档登记到 `docs/README.md`。

## 维护约定

- 本索引**不改正文**，只做导航 —— 避免 283 份文件大改导致 diff 失控。
- 文档自身的状态写在**开头**（推荐 `**状态：** 已实现（YYYY-MM-DD）`），下次重跑即可被自动识别。
- 发现某份文档的状态判断错了，直接改它的开头状态字段，然后重跑生成脚本。
