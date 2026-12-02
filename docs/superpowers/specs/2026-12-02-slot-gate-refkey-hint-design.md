# 槽位门禁拒回消息 refKey 自助提示设计规格（P2）

- **状态**：**已并入 `2026-12-02-video-text-ref-verbatim-design.md` 同刀实施**（同一文件、同一批消息模板、同一验收场景；T 槽语义以新规格为准——T 合法且内容随生成确定性送达，本文件原「T 槽不收」表述已证伪作废）
- **日期**：2026-12-02
- **来源**：#1050 上线后 EP 会话真实复测发现（会话 `cmx4a7qh001jkq601q0a6zq8z`，2026-12-02）
- **一句话**：槽位门禁（`videoPromptSlotContract`）的拒回消息追加两段自助信息——合法 refKey 前缀枚举（I/V/A/T 及 mediaType 对应关系）与节点当前实际绑定的 refKey 清单（含类型标注）；**verdict（ok/reason）与 analyze 输出零变化，纯消息层增强**。

---

## 1. 背景（复测实证）

#1050 复测第 2 轮：模型把 refKey 写成 `E3`（E 不在合法前缀内）。门禁**正确拒绝**，但拒回消息只说「E3 未在节点 ref 中找到，请先绑定参考或修正 prompt」——没有说明：

1. refKey 合法前缀只有 I/V/A/T（及各自 mediaType 含义）；
2. 本节点当前实际绑定了哪些 refKey（复测时实绑 `I1(image)`，一句 `用 I1` 即可解决）。

结果模型连续自纠失败：先发明 `E3`，再退化为写全 node id（如 `video-1796187490180-20`），最终由复测者人工 PATCH prompt 为 `分镜(I1)=定场参考` 才放行。这是运行时自助恢复链的断点，属消息质量问题，不是判定问题。

## 2. 目标（3 条，均可验收）

1. 任一 `invalid_ref_slots` 拒回消息包含前缀枚举说明：`refKey 只能以 I/V/A/T 开头（I=image、V=video、A=audio、T=text；T 槽内容在生成时确定性全文并入最终提示词）`。
2. `invalid_ref_slots` 与 `missing_object_slot_section` 全部拒回消息追加节点实际绑定清单：`本节点当前绑定：I1(image)、I3(image)、V2(video)`；无绑定时写 `本节点当前无绑定 ref，请先在画布连线`。
3. 判定零变化：`ok` / `reason` 枚举 / `analyzeVideoPromptSlotAnalysis` 输出完全不变；现有测试只新增消息包含断言，不改任何判定语义断言。

## 3. 等价物检索结论

| 候选资产 | 结论 | 本规格如何使用 |
|---|---|---|
| `packages/shared/src/videoPromptSlotContract.ts` 的 `fail(reason, message)` 通道 | 强等价物 | 直接扩消息字符串，不新增字段、不新增端点 |
| `validateVideoPromptSlotContract` 签名内已有的 `input.refs` | 数据已在手 | 绑定清单从 `refs` 派生，零新增 IO |
| runtime `services/pi-runtime/src/tools/video-prompt-contract.ts` after_tool 软提醒 | 待核对复用面 | 若其直接消费 shared `validate` 输出消息则自动受益；实现时核对，不双写文案 |
| `skills/drama-motion-video/SKILL.md` refKey 语义说明 | 已存在 | 不改 skill 文档——断点在运行时消息，不在静态文档 |
| prompt-registry | 不涉及 | 拒回消息不进预算面，无 L6 风险 |

## 4. 范围（含明确不做）

### 4.1 本刀交付

- `packages/shared/src/videoPromptSlotContract.ts`：
  - 新增纯函数 `formatBoundRefs(refs)` 与常量 `PREFIX_HINT`；
  - `invalid_ref_slots` 三条消息（T 槽 / 芯片 key / orphan / wrongType）与 `missing_object_slot_section` 三条消息追加绑定清单；orphan 消息重点补前缀枚举；
  - 同步更新对应测试断言。

### 4.2 明确不做

| 不做 | 依据 |
|---|---|
| 不改 `VideoSlotReason` 枚举与 verdict 结构 | 判定已被 #1050 生产验证，本刀只修消息 |
| 不改 propose 短路结构与 start 分派 | #1050 已根治，不在本刀回改 |
| 不动 runtime gate 判定逻辑 | 消息源自 shared 单一事实，runtime 自动受益 |
| 不新增工具 / 端点 / 文档契约脚本 | 无新能力面，纯字符串增强 |

## 5. 实施计划（TDD，依赖顺序）

1. 同步远端 master（`d1b7c979`；fetch 失败走 `gh api` 兜底），开 worktree `feat/slot-gate-refkey-hint`。
2. 先写失败测试：①orphan(E3) 消息包含 I/V/A/T 枚举与绑定清单；②无绑定 ref 时 missing section 消息含「无绑定 ref」文案；③现有 verdict 断言全部保持原样（证明判定零变化）。
3. 实现 `formatBoundRefs` + 消息增强；跑 shared 定向测试；核对 server 侧 propose 硬门是否有消息全等断言（有则同步，属预期测试更新，不算语义回归）。
4. 门禁：shared 定向 vitest + `vue-tsc -b` + lint → PR → CI →（合并 / 部署 / 生产取证 / EP 会话复测另行单独授权）。

## 6. 风险与回滚

- 消息变长：无预算约束面，无风险。
- server 侧消息全等断言变红：预期测试同步；判定断言不变即可安全回滚（单文件 revert）。
