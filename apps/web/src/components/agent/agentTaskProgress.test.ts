/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import {
  seedTaskProgressFromEvents,
  applyPollRecordToTask,
  applyTaskEvent,
  applyRunInterrupted,
  emptyTaskProgress,
  formatTaskProgressLine,
  mapRecordStatusToTaskStatus,
  type TaskItemStatus,
} from './agentTaskProgress'

/**
 * G-5（2026-12-13）：交付失败步的「等你处理」状态值 `awaiting_action`。
 * 规格：2026-12-13-delivery-honest-retry-status-design.md §4.2 / §4.3。
 *
 * ⭐ 语义：`awaiting_action` = **系统零动作、等用户手动处理**，且**非终态**
 *   （与终态的 `needs_user`「已交回、等你点选」是两种不同语义，**不可混用**）。
 * ⭐ 类型面：`awaiting_action` 已登记进 `TaskItemStatus` 联合类型 ⇒ 赋值受类型检查约束。
 */
const AWAITING_ACTION: TaskItemStatus = 'awaiting_action'

describe('formatTaskProgressLine', () => {
  it('shows done/total and current running title', () => {
    const line = formatTaskProgressLine([
      { id: 'a', title: '白底主图', status: 'done' },
      { id: 'b', title: '礼盒主视觉', status: 'running' },
      { id: 'c', title: '送礼场景', status: 'pending' },
    ])
    expect(line).toBe('已完成 1/3 · 正在生成：礼盒主视觉')
  })

  it('falls back to first pending when nothing running', () => {
    const line = formatTaskProgressLine([
      { id: 'a', title: '白底主图', status: 'done' },
      { id: 'b', title: '礼盒主视觉', status: 'pending' },
    ])
    expect(line).toBe('已完成 1/2 · 正在生成：礼盒主视觉')
  })

  it('C1 呈现链：running 项优先用 activeForm 作为阶段说明', () => {
    const line = formatTaskProgressLine([
      { id: 'a', title: '确定活动主题和 slogan', status: 'done' },
      { id: 'b', title: '写三条朋友圈预热文案', status: 'running', activeForm: '正在写预热文案' },
    ])
    expect(line).toBe('已完成 1/2 · 正在生成：正在写预热文案')
  })
})

describe('applyTaskEvent', () => {
  it('stores banner from task_list', () => {
    const s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: {
        items: [{ id: 'a', title: '礼盒主视觉', nodeId: 'n1' }],
        banner: '出图进行中，请勿切换标签页',
      },
    })
    expect(s.banner).toBe('出图进行中，请勿切换标签页')
  })

  it('C1 payload 先行消费：task_list items 携带 status/activeForm（V-B′ 三态）', () => {
    const s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: {
        items: [
          { id: 'a', title: '起稿', status: 'running', activeForm: '正在起稿' },
          { id: 'b', title: '配图', status: 'pending' },
          { id: 'c', title: '导出', status: 'done' },
        ],
      },
    })
    expect(s.items[0]).toMatchObject({ status: 'running', activeForm: '正在起稿' })
    expect(s.items[1].status).toBe('pending')
    expect(s.items[2].status).toBe('done')
  })

  it('向后兼容：无 status 的旧 task_list（⟦plan⟧ 重放）仍渲染 pending', () => {
    const s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'a', title: '旧协议条目' }] },
    })
    expect(s.items[0].status).toBe('pending')
    expect(s.items[0].activeForm).toBeUndefined()
  })

  it('C1 呈现链：task_update 携带的 title/activeForm 落到 item（Nest snapshot 反查）', () => {
    let s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'a', title: '起稿' }] },
    })
    s = applyTaskEvent(s, {
      type: 'task_update',
      data: { id: 'a', status: 'running', title: '起稿', activeForm: '正在起稿' },
    })
    expect(s.items[0]).toMatchObject({ status: 'running', title: '起稿', activeForm: '正在起稿' })
  })
  it('applies task_update retrying attempt', () => {
    let s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'a', title: '主图', nodeId: 'n1' }] },
    })
    s = applyTaskEvent(s, {
      type: 'task_update',
      data: { id: 'a', status: 'retrying', attempt: 1, maxAttempts: 2 },
    })
    expect(s.items[0].status).toBe('retrying')
    expect(s.items[0].attempt).toBe(1)
  })

  it('marks finished on task_summary', () => {
    let s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'a', title: '主图', nodeId: 'n1' }] },
    })
    s = applyTaskEvent(s, {
      type: 'task_summary',
      data: { success: 1, failed: 0, needsUser: 0, skipped: 0 },
    })
    expect(s.finished).toBe(true)
    expect(s.summary?.success).toBe(1)
  })

  it('W11: defers terminal SSE status when recordId is present', () => {
    let s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'a', title: '主图', nodeId: 'n1' }] },
    })
    s = applyTaskEvent(s, {
      type: 'task_update',
      data: { id: 'a', status: 'running', recordId: 'rec-1' },
    })
    s = applyTaskEvent(s, {
      type: 'task_update',
      data: { id: 'a', status: 'done', recordId: 'rec-1' },
    })
    expect(s.items[0].recordId).toBe('rec-1')
    expect(s.items[0].status).toBe('running')
  })

  it('W11: applyPollRecordToTask uses record status as authority', () => {
    let s = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'a', title: '主图', nodeId: 'n1' }] },
    })
    s = applyTaskEvent(s, {
      type: 'task_update',
      data: { id: 'a', status: 'running', recordId: 'rec-1' },
    })
    s = applyPollRecordToTask(s, 'n1', 'completed')
    expect(s.items[0].status).toBe('done')
  })
})

describe('mapRecordStatusToTaskStatus', () => {
  it('maps studio statuses', () => {
    expect(mapRecordStatusToTaskStatus('completed')).toBe('done')
    expect(mapRecordStatusToTaskStatus('failed')).toBe('failed')
    expect(mapRecordStatusToTaskStatus('fallback_pending')).toBe('needs_user')
    expect(mapRecordStatusToTaskStatus('generating')).toBe('running')
  })
})

describe("seedTaskProgressFromEvents（P1#5 历史恢复）", () => {
  it("从持久化 task 事件播种进度并判定完成", () => {
    const p = seedTaskProgressFromEvents([
      { type: "task_list", data: { items: [{ id: "plan-1", title: "起稿" }] } },
      { type: "task_update", data: { id: "plan-1", status: "done" } },
    ]);
    expect(p?.items).toHaveLength(1);
    expect(p?.items[0]).toMatchObject({ id: "plan-1", status: "done" });
    expect(p?.finished).toBe(true);
  });

  it("无 task 事件返回 null", () => {
    expect(seedTaskProgressFromEvents([{ type: "text_delta", data: { text: "x" } }])).toBeNull();
  });
});

describe("applyRunInterrupted（U-1 run 失败终态收敛，2026-11-17 E2E）", () => {
  const runningState = () => ({
    items: [
      { id: "a", title: "调研", status: "done" as const },
      { id: "b", title: "分析", status: "running" as const, activeForm: "正在分析" },
      { id: "c", title: "产出", status: "pending" as const },
    ],
    finished: false,
  });

  it("running→failed(+errorHint)、pending→skipped、finished=true", () => {
    const next = applyRunInterrupted(runningState());
    expect(next.items.map((i) => i.status)).toEqual(["done", "failed", "skipped"]);
    expect(next.items[1]?.errorHint).toBe("任务随本轮中断");
    expect(next.items[1]?.activeForm).toBe("正在分析");
    expect(next.finished).toBe(true);
  });

  it("retrying 与 running 同路径收敛", () => {
    const next = applyRunInterrupted({
      items: [{ id: "b", title: "重试中", status: "retrying" as const }],
      finished: false,
    });
    expect(next.items[0]?.status).toBe("failed");
    expect(next.finished).toBe(true);
  });

  it("全部已终态时幂等（不重复改写，仍收敛 finished）", () => {
    const next = applyRunInterrupted({
      items: [{ id: "a", title: "完成", status: "done" as const }],
      finished: false,
    });
    expect(next.items[0]?.status).toBe("done");
    expect(next.items[0]?.errorHint).toBeUndefined();
    expect(next.finished).toBe(true);
  });

  it("无 items 时 no-op（completed 路径 task_summary 才是权威收敛）", () => {
    const next = applyRunInterrupted({ items: [], finished: false });
    expect(next.finished).toBe(false);
  });
});

// ============================================================================================
// G-5（2026-12-13）：`awaiting_action` —— 「系统零动作、等用户手动处理」的非终态状态值
// 规格：2026-12-13-delivery-honest-retry-status-design.md §4.2（H-1…H-3）/ §4.4（D-6、D-7）
//
// ⭐ 为什么要有这个值：`needs_repair` 有两种形态——
//   ① 该失败步**存在** autoEligible 动作 ⇒ 系统真会自动重试 ⇒ `retrying`；
//   ② 该失败步**零** autoEligible 动作（如 `generate`）⇒ S-13 规定 A2 **域外不动作**
//      ⇒ 系统此刻**什么都没在重试** ⇒ 显示「重试中」是**假信号**。
//   而既有 `needs_user` 是**终态**（已交回、等你点选）⇒ 不能拿来表达「还在等、但不会自己好」。
// ⇒ 需要一个**非终态**的「等你处理」。
// ============================================================================================
describe('G-5 · awaiting_action 词表登记与呈现', () => {
  it('D-6a task_list 帧的 awaiting_action 必须被原样保留（不在词表内 ⇒ 会被降级成 pending）', () => {
    const state = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: {
        items: [{ id: 'dexec:generate', title: '生成视频片段', status: 'awaiting_action' }],
      },
    })
    expect(state.items[0]?.status).toBe('awaiting_action')
  })

  it('D-6b awaiting_action 不是终态 ⇒ task_update（带 recordId）必须立即生效，不得被延迟', () => {
    // ⭐ 判据咬住点：若 awaiting_action 被登记进 TERMINAL_STATUSES ⇒ deferTerminal 生效
    //   ⇒ 状态被推迟到轮询 ⇒ 此处断言红。
    const base = applyTaskEvent(emptyTaskProgress(), {
      type: 'task_list',
      data: { items: [{ id: 'dexec:generate', title: '生成视频片段', status: 'running' }] },
    })
    const next = applyTaskEvent(base, {
      type: 'task_update',
      data: { id: 'dexec:generate', status: AWAITING_ACTION, recordId: 'rec-1' },
    })
    expect(next.items[0]?.status).toBe('awaiting_action')
  })

  it('D-7 进度行不得显示「正在生成」（只有等你处理项时 ⇒ 那是假信号）', () => {
    const line = formatTaskProgressLine([
      { id: 'a', title: '生成视频片段', status: 'done' },
      { id: 'b', title: '编排时间线', status: 'done' },
      { id: 'c', title: '生成视频片段', status: AWAITING_ACTION },
    ])
    expect(line ?? '').not.toContain('正在生成')
    expect(line ?? '').toContain('等你处理')
  })

  it('D-9 回合中断不得把 awaiting_action 收敛成终态（failed/skipped）', () => {
    // ⭐ 回归锁：`awaiting_action` = 「系统零动作、等用户手动处理」⇒ 该状态**跨回合仍然成立**
    //   （用户还没动手）⇒ 不得被「运行中断」改写成「失败」或「已跳过」。
    //   变异自检：把 awaiting_action 并入 running/retrying 分支 ⇒ 本条转红。
    const next = applyRunInterrupted({
      items: [{ id: 'dexec:generate', title: '生成视频片段', status: AWAITING_ACTION }],
      finished: false,
    })
    expect(next.items[0]?.status).toBe('awaiting_action')
  })
})
