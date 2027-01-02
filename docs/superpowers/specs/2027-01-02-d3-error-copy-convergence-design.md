# 失败轮错误文案收敛（缺陷3）设计规格

- 状态：已定稿 v1
- 日期：2027-01-02
- 来源：CDP 真实用户 E2E R3 实证——429 原始英文报错（含 request id 的上游 JSON）直进 UI，与友好文案「AI 服务当前限频」并存观感混乱
- 关联：`turnTimeline.ts` error case；服务端分类器 `classifyPiRunError`（pi-events.ts）

## 1. 根因（回代码核实）

- 服务端分类器已产出结构化事实：`kind`（6 值闭集）、中文 `retry_hint`、配额墙结构化事实（闭集零原文）（pi-events.ts :380-460）；
- 但 `errorData.message` 保留原始英文（:4396 `message: turnErr.message`），落账本 + SSE 帧；
- 前端 `turnTimeline.ts` error case 旧优先级 **`d.message || d.retry_hint`** ⇒ 原文顶掉中文直进 UI（:1518-1520）。

⇒ 修展示层优先级即可：**账本原文保真不动**（审计/诊断无损），UI 收敛为用户语言。

## 2. 方案（前端展示层，零服务端改动）

error notice 主文案优先级改为：

```
retry_hint（服务端中文） > TURN_ERROR_TYPE_LABELS[error_type]（前端闭集映射） > 原始 message（未知 kind 兜底） > '执行出错'
```

- `TURN_ERROR_TYPE_LABELS`：5 个已知 kind 的中文文案（键与 `PiRunErrorKind` 对齐；rate_limit 文案与 `apiError.ts` 友好文案同源）；`unknown` 不进表 ⇒ 回落原文（未知错误不伪装成已知文案，诊断线索不丢）；
- `retryLabel`：retry_hint 已作主文案时不再重复附注（否则同一句渲染两遍，AgentTurnTimeline.vue :1113）；
- 角色卡占位收敛（`errorText`）自动跟随新文案。

**刻意不做**：原文折叠详情（展开看原始报错）——需要 UI 新交互，随真实需求立项；「已超时」标签与 429 并存的观感问题——核实为 ask_user 门 expired 的**正确语义**标签（门确实超时了，后续限频失败也是事实），非假信号，不动。

## 3. 判据（AC）

| # | 判据 | 验证 |
|---|---|---|
| AC-α | retry_hint 存在 ⇒ 主文案 = retry_hint，原始英文不再顶掉它；retryLabel 不重复 | vitest |
| AC-β | 无 retry_hint 且 error_type=rate_limit ⇒ 闭集映射文案 | vitest |
| AC-γ | unknown kind ⇒ 原始 message 兜底（诊断线索不丢） | vitest |
| AC-δ | 主文案 ≠ retry_hint 时 retry_hint 作附注保留 | vitest |
| AC-ε | 悬挂角色卡 generating 占位收敛为 failed 且 errorText 用收敛后文案 | vitest |
| AC-ζ | 变异：回退 message 优先 ⇒ AC-α 必红 | 变异脚本 |

## 4. 交付语义

纯 `apps/web` 改动 ⇒ 合并后 `deploy.yml` 一条链（web 构建）；零服务端/零 runtime 改动。合并/部署需用户单独授权。
