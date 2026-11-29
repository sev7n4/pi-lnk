# 视频结算节点回写 + 终态记录发散对账设计（2026-11-29）

状态：已立项（用户拍板「把这个缺口补上」），实施中
分支：`fix/terminal-record-node-rebind`
生产实证会话：`cmx05m9d200a6pb01n0dxfvd7`（EP01 S01B 节点 `video-1795925583522-10`）

> 一句话：**同 nodeId 的新一轮生成记录已终态（哪怕成功），也永远写不回一个旧终态节点**——
> settle 回写被迁移表拒绝（`failed → completed` 非法）、视频结算链根本没有节点回写、
> B2 对账只扫 pre-terminal 节点 ⇒ 节点永远停在第一次失败的旧记录上，已付费产物与节点失联。

---

## 1. 生产取证（2026-11-29，只读）

S01B（`video-1795925583522-10`）在生产库的 GenerationRecord 与节点状态：

| 时间 (UTC) | 记录 | 结果 |
| --- | --- | --- |
| 04:16:40 | `cmx1buoq9…`（节点挂的就是它） | 120 polls 超时 → **failed**，退 315，失败通报已投递 agent |
| 04:38:06 | `cmx1cm8ed…` | **completed**，MP4 `task_5RQh…mp4`，扣 315，成功通报已投递 |
| 04:38:18 | `cmx1cmi1h…` | **completed**，MP4 `task_2fmh…mp4`，扣 315，成功通报已投递 |
| 04:39:49 | `cmx1cofzy…` | failed（退费） |

节点却仍是 `status=failed`、`generationRecordId=cmx1buoq9…`（旧失败记录）、无 URL。
**「系统通报已产出 MP4」与「节点 failed」都说了真话**：通报来自记录面（`agentTurnNotified=delivered`），
节点面是写回丢失。

同族实锤（生产日志，04:02:03）：

```
[node-status] rejected: 非法状态迁移 draft → completed nodeId=image-1795924844142-2
  patch={"generationRecordId":"cmx1bbfg90…","status":"completed","url":"…output_ef98….png"}
[node-status] sync skipped (rejected_transition)
```

image 节点同样中招（`draft → completed` 被拒 ⇒ 完成图挂不到节点上）。

## 2. 根因链（逐跳可核对）

agent 侧（pi-runtime 工具）在**终态节点**上重试生成时：

1. `VideoGenerationOrchestrator.start` 先 `persist({status:'generating'})`——payload 还没有
   recordId（记录未创建）⇒ shared `isTerminalRegen` 判「终态节点被无新 recordId 的在途态回写」
   ⇒ **整个 data 合并被丢弃**（`terminal_regen_rejected`），节点停在 failed。
2. 记录照常创建、扣费、跑完。**`completeVideo` 结算链没有任何 `syncAgentNodeStatus` 调用**
   （image 链 3 处，video 链 0 处）⇒ settle 面不写节点。
3. agent 工具 `waitVideoGeneration` 的 finish persist 带 `{status:'completed', recordId}` ⇒
   shared applier `isTerminalRegen` 对终态+completed 入向放行——但该写还会撞
   `CanvasNodeStatusService.mergeNodeData` 之外的另一路（orchestrator.wait 只在 agent 同步
   wait 路径调用；detached 结算完全不走它），且 stagedActions 在场时 persist 直接抛
   ConflictException，fail-soft 吞掉。
4. B2 reaper 对账（`reconcileTerminal`）**只修 pre-terminal 节点**（generating/pending_confirm/
   fallback_pending）；对「节点已终态但绑定旧记录、存在更新终态记录」的发散态返回
   `skipped_current`，永不修复。
5. ⇒ 净效果：节点永远指向第一次失败的记录，两支已付费 MP4 悬空。

## 3. 等价物检索结论表（第一原则，逐项）

| 新增冲动 | 等价物 | 结论 |
| --- | --- | --- |
| 新建「记录→节点」同步器 | `StudioService.syncAgentNodeStatus`（image 链已在用） | **接线**：video 结算链补 3 处同形调用，不新建机制 |
| 新建发散修复扫描器 | B2 reaper `reconcileAgentNodeStatuses` + `reconcileTerminal` | **扩展**：在既有扫描里加终态发散判定，不新建扫描/定时器 |
| 新造「新一轮生成」判据字段 | `isTerminalRegen`（packages/shared/canvasLifecycle.ts）已确立「**不同的新 recordId = 合法新一轮**」哲学 | **复用语义**：服务端 mergeNodeData 放行条件 = patch 带不同 recordId，不新增任何字段 |
| 手工修生产 canvasData | 不做 | 存量损伤单独授权处理（或画布 agent 重绑），本刀只保证未来收敛 |

## 4. 目标（可验收）

1. **G1 结算即达**：终态节点上新一轮生成的记录落终态后，≤结算时刻节点即被投影到该记录
   （含 url）——不再依赖前端轮询写回。
2. **G2 发散自愈**：节点绑定记录与其最新终态记录发散时，B2 对账（≤5min 周期）自动回绑；
   已被 skip_staged/守卫拒绝丢掉的写回在窗口内（15min）被 reaper 兜住。
3. **G3 不抹产物**：任何路径不得把已 `completed` 节点改写成 failed/error（「completed 优先」）；
   同记录重放/无 recordId 的陈旧回写仍被拒绝（既有守卫语义不变）。

## 5. 范围（含明确不做）

**做**（3 个文件 + 测试 + 文档）

- `sessions-canvas-node-status.service.ts`：`mergeNodeData` 增加新记录终态投影放行
  （纯函数导出，可单测）+ completed 优先保护。
- `studio.service.ts`：`completeVideo` 三处 settle（completed / 平台 failed / BYOK
  fallback_pending）补 `syncAgentNodeStatus`（与 image 链同形）。
- `generation-reaper.service.ts` + `reconcileTerminal`：终态发散回绑（completed 优先、
  新记录优先、draft 节点只绑 completed）。

**不做**

- **不动 packages/shared 的 `isTerminalRegen` / applier**：双端共用，风险大。start 阶段
  「终态节点暂时不进 generating」是已知中间态，终态收敛正确即可（follow-up 另立）。
- 不改 NODE_STATUS_TRANSITIONS 表本体（放行走条件旁路，不走表扩权——防陈旧重放）。
- 不手工修生产存量数据（S01B 等存量损伤单独授权）。
- 不动 reaper 扫描窗口/周期、不加定时器、不加 DB 列。

## 6. 规范与判据

| 编号 | 规则 | 可验收方式 |
| --- | --- | --- |
| R1 | **新记录投影放行**：patch 带非空且 ≠ 节点现值的 `generationRecordId`、目标 ∈ {completed, failed, error, fallback_pending} ⇒ 迁移守卫旁路 | 纯函数用例 + 变异（去掉条件 → failed→completed 用例红） |
| R2 | **completed 优先**：节点已 completed 时，failed/error/fallback_pending 投影一律拒绝（新记录也一样）；completed→completed（更新产物）放行 | 用例 + 变异 |
| R3 | **同记录重放仍拒绝**：patch recordId 与节点现值相同或缺失 ⇒ 既有迁移表语义逐字节不变 | 回归用例 |
| R4 | **video 结算补接线**：completeVideo 三处 settle 后调 syncAgentNodeStatus（patch 形态与 image 链一致；record 无 sessionId/nodeId 时静默跳过） | studio 测试断言调用与 patch |
| R5 | **发散回绑规则**：reaper 对终态/draft 节点——取「绑定记录 ∪ 入扫记录」中 completed 优先、createdAt 新者优先者；节点与该记录已一致 ⇒ skipped_current；draft 节点只接受 completed 回绑 | reaper 用例 + 变异 |
| R6 | **fail-soft 不变**：所有新写回不抛、skip 留痕，绝不影响结算/退款主链 | 既有事务结构不变 |
| R7 | **端到端为准**：合并部署后生产复测（授权后）——重试终态节点生成，节点必须收敛到记录终态 | prod-deploy-verify |

## 7. 已知中间态（记录在案，不在本刀修）

- start 阶段终态节点不显示 generating（shared applier 守卫所限）：生成期间节点仍显示旧终态，
  settle/对账后跳到正确终态。视觉瑕疵可接受，follow-up 需改 shared（双端回归成本高）。
- BYOK fallback_pending 投影依赖 R1 旁路（failed→fallback_pending 表内非法）；reaper 不扫
  fallback_pending 记录 ⇒ 该形态仅靠 settle 即时写回，skip_staged 丢失时无兜底（既有行为
  等价，不劣化）。
- reaper 15min 窗口外的历史发散（如本次 S01B 存量）不会被自动回绑。
