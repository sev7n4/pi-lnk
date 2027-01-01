# P2-d 实施计划（2027-01-01 用户裁决：方案 A）

> 状态：M1 已实现（升级写点 + AC-1–4 + 变异自检实测转红）；M2 部署后执行；合并与部署需单独授权

## M1（方案 A）：升级写点 + 测试
1. `executeDiscoveredStage` S4 分支事务内：`lockedVersion===1` && `classifyEpisodeSet(complete)` && `episodeCount>1` ⇒ 升级 v2 + manifest（同一事务，先升级后核验或升级与核验一体）。
2. 测试 AC-1–AC-4（discovery.test.ts 既有 fixture 复用）+ 变异自检（放开 v2 ⇒ 红）。
3. `tsc --noEmit` + 链相关全量回归。

## M2（两案共用）：只读统计门
生产探针脚本加 `lockedVersion` 分布对照（AC-5），部署后取证。

## DoD
门禁 + 测试全绿；PR；部署后 O-1 前后对照（需授权）。
