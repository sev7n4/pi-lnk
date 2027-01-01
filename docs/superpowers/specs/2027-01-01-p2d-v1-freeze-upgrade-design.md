# P2-d 设计规格：`lockedVersion=1` 存量 Story 冻结升级策略

> 状态：**已裁决（2027-01-01 用户拍板：方案 A）**——方案 A 已实现（升级写点 + AC-1–4 测试 + 变异自检）；合并/部署需单独授权
> 决策来源：路线图 P2-d（P1 规格 §12）；生产 O-1 只读统计（2027-01-01）：Story 20 行 = `lockedVersion` v1×10、null×10，**v2 零存量**；`episodeCount` 1×14、3×6
> 前置：P1（v2 清单摘要 + v1 存量旧行为保留）、P2-a（#1226 按集回溯）
> 实施计划：`docs/superpowers/plans/2027-01-01-p2d-v1-freeze-upgrade.md`
> 规格基线：origin/master `2ade5fac0`

## 1. 问题

v1 冻结语义 = 「任一集正文 hash 命中即通过」（`verifyScriptFreeze` v1 分支）——改 EP02 后 EP01 命中仍算未改（A-3 的洞在 v1 存量上继续存在）。v2 清单摘要已修洞，但**只对新冻结生效**；生产 10 条 v1 存量永远停留在洞口径。

## 2. 两案（2027-01-01 已裁决：方案 A；方案 B 未采纳留档）

### 方案 A：tick 核验时自愈升级（✅ 已采纳并实现）

S4 完成闸核验路径（`executeDiscoveredStage` 的 S4 分支，收口点早于消耗点）发现 `lockedVersion===1` 且画布集号 `classifyEpisodeSet` 判 `complete`（N = `Story.episodeCount`）⇒ 同事务内升级：`lockedVersion=2`、`contentHash = computeScriptFreezeManifestHash(当前全集)`、`lockedAt` 刷新；下一 tick 起走 v2 核验。

- 自洽性：manifest 从**当前画布**计算 ⇒ 升级后即刻核验通过，不会「升级即判被改」。
- 零迁移、零新字段、零新端点；升级是单向（2 不回 1）。
- v1 且集号不齐（partial/empty）⇒ 不升级，保持 v1 等齐后再升级。
- `episodeCount<=1`（N 未知）⇒ 不升级（无法构造可靠全集口径，保持 v1）。
- **语义变化**：升级后改任何一集都会判 `script_modified_after_freeze`（这正是 A-3 修复语义）；升级前用户若有 v1 期望（只锚一集），行为会收紧 ⇒ **需要用户点头**。

### 方案 B：v1 只读保持（⛔ 未采纳）

不做升级；补一份只读统计门（升级前后 O-1 对照）与文档说明，v1 永远旧口径。零语义变化，但 A-3 的洞在 10 条存量上永久存在，且 v2 迁移路径关闭。

## 3. 等价物检索（方案 A）

| 需求 | 等价物 | 结论 |
|---|---|---|
| 全集集号判定 | `classifyEpisodeSet`（shared） | 接线 |
| manifest 摘要 | `computeScriptFreezeManifestHash`（server freeze 服务） | 接线 |
| 核验路径 | `executeDiscoveredStage` S4 分支（P1 ⑤ 步事务内） | 升级写点并入同事务 |
| 集数权威值 | `readEpisodeCount` | 接线 |

## 4. AC（方案 A 实现时）

| AC | 判据 |
|---|---|
| AC-1 | v1 + N 集齐 ⇒ 升级 v2（lockedVersion=2、contentHash=manifest、lockedAt 刷新）且当 tick 核验通过；下一 tick 仍 done（幂等零写） |
| AC-2 | v1 + 集号 partial ⇒ 不升级、保持 v1 旧行为；`episodeCount<=1` ⇒ 不升级 |
| AC-3 | v2 链路零变化（升级写点只对 `lockedVersion===1` 生效；变异自检：放开条件让 v2 也重写 ⇒ 用例红） |
| AC-4 | 升级后改一集 ⇒ `script_modified_after_freeze`（A-3 语义闭合实证） |
| AC-5 | 生产只读对照：升级策略上线前后 `lockedVersion` 分布变化（v1 递减、v2 递增），探针留基线 |

## 5. 不做

不迁移/回填脚本（升级发生在链自然推进时，不做一次性批改）；不做 UI 触发端点（方案 C 成本高、收益低）。
