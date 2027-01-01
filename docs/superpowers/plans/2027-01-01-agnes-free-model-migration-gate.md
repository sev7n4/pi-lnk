# 实施计划：Agnes 免费模型迁移、诊断补齐与上架门禁

> 规格：`docs/superpowers/specs/2027-01-01-agnes-free-model-migration-gate-design.md`
> 分支：`feat/agnes-free-migration`（worktree `.worktrees/agnes-free-migration`）

## 等价物检索结论

见规格 §2；五项全部复用既有模块，零新建契约/引擎，零 schema 变更。

## 任务清单

| # | 文件 | 改动 | 判据 |
|---|---|---|---|
| 1 | `packages/shared/src/providerError.ts` | `model_unavailable` 正则加 `get_channel_failed\b` | A1 |
| 2 | `packages/shared/src/generationDiagnostics.ts` | `translateUpstreamFailure` 加 `get_channel_failed` 专属中文文案 | A1 |
| 3 | `packages/shared/src/generationDiagnostics.model-not-found.test.ts`、`providerError.test.ts` | 生产 500 fixture 正反用例 | A1 |
| 4 | `packages/shared/src/studioModelCatalog.ts` | `agnes-2.5-flash` → `agnes-3.0-flash`（条目 + `DEFAULT_MODEL_KEYS.text`） | A2 |
| 5 | `packages/shared/src/studioModelCatalog.test.ts`、`upstreamReconciliation.test.ts` | 更新默认断言 + 默认门禁用例 | A2/A4 |
| 6 | `packages/shared/src/upstreamReconciliation.ts` | 新增纯函数 `findDefaultModelGhosts` | A4 |
| 7 | `apps/server/src/admin/model-ops-shared.ts` | 新增 `runOnboardLiveness`（GET /models，盲区/不可达 skipped） | A3 |
| 8 | `apps/server/src/admin/model-ops.controller.ts` | `OnboardSteps` 加 `liveness`，失败 409 | A3 |
| 9 | `apps/server/src/admin/model-ops-shared.test.ts` | A3 四态用例 | A3 |
| 10 | `ops/probe-upstream-models.mjs` | 接线 `findDefaultModelGhosts`，默认幽灵计入退出码 1 | A4 |

## 验证纪律

- `NODE_OPTIONS= ./node_modules/.bin/vitest run <目标测试>`；
- `tsc --noEmit`（shared / server / web 各一次，vitest 只转译不类型检查）；
- `node --experimental-strip-types ops/probe-upstream-models.mjs --help` 冒烟。

## 授权边界

生产 DB 迁移（规格 §5）、PR 合并、部署与生产取证**均需用户单独授权**；本计划仅交付分支代码与 PR。
