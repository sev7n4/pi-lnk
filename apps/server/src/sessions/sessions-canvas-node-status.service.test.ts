/**
 * CanvasNodeStatusService 单测（B2/B3，2026-11-02 死循环护栏 RCA v2 §5 验收 2/3）。
 *
 * 变异纪律：删 assertNodeStatusTransition 守卫 → 「generating→pending_confirm 拒绝」
 * 用例必须红；删 preTerminal 判定 → reconcile 幂等用例必须红。守卫禁删。
 */
import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  assertNodeStatusTransition,
  NODE_STATUS_TRANSITIONS,
} from './sessions-canvas-node-status.service'

// ── B3 迁移表 ────────────────────────────────────────────────────────────

test('B3：generating → pending_confirm 非法（事故形态：重提议盖掉生成中）', () => {
  const v = assertNodeStatusTransition('generating', 'pending_confirm')
  assert.equal(v.ok, false)
})

test('B3：fallback_pending → pending_confirm 非法', () => {
  assert.equal(assertNodeStatusTransition('fallback_pending', 'pending_confirm').ok, false)
})

test('B3：generating → completed/failed/error/fallback_pending 合法（终态推进）', () => {
  for (const to of ['completed', 'failed', 'error', 'fallback_pending']) {
    assert.equal(assertNodeStatusTransition('generating', to).ok, true, to)
  }
})

test('B3：终态 → pending_confirm/generating 合法（重提议/重生成）', () => {
  for (const from of ['completed', 'failed', 'error']) {
    assert.equal(assertNodeStatusTransition(from, 'pending_confirm').ok, true, from)
    assert.equal(assertNodeStatusTransition(from, 'generating').ok, true, from)
  }
})

test('B3：draft → pending_confirm/generating 合法；draft → 终态非法（防旧记录复活草稿节点）', () => {
  assert.equal(assertNodeStatusTransition('draft', 'pending_confirm').ok, true)
  assert.equal(assertNodeStatusTransition('draft', 'generating').ok, true)
  assert.equal(assertNodeStatusTransition('draft', 'completed').ok, false)
})

test('B3：pending_confirm → 终态合法（B2 对账修复：记录已终态而节点被旧状态卡住）', () => {
  for (const to of ['completed', 'failed', 'error']) {
    assert.equal(assertNodeStatusTransition('pending_confirm', to).ok, true, to)
  }
})

test('B3：pending_confirm → pending_confirm 合法（B6 重提 epoch+1）', () => {
  assert.equal(assertNodeStatusTransition('pending_confirm', 'pending_confirm').ok, true)
})

test('B3：存量无状态节点（undefined）宽容放行；未知旧状态宽容放行', () => {
  assert.equal(assertNodeStatusTransition(undefined, 'generating').ok, true)
  assert.equal(assertNodeStatusTransition('', 'generating').ok, true)
  assert.equal(assertNodeStatusTransition('legacy_unknown', 'generating').ok, true)
})

test('B3：迁移表词表完备（每个已声状态都有出边定义）', () => {
  for (const s of ['draft', 'pending_confirm', 'generating', 'fallback_pending', 'completed', 'failed', 'error']) {
    assert.ok(NODE_STATUS_TRANSITIONS[s], `缺 ${s} 的迁移定义`)
  }
})

// ── B2 mergeNodeData / reconcileTerminal（fake prisma 事务驱动）──────────
import { CanvasNodeStatusService } from './sessions-canvas-node-status.service'

function canvasSession(nodes: Array<{ id: string; data?: Record<string, unknown> }>, stagedActions: unknown = null) {
  return {
    canvasData: JSON.stringify({ nodes, edges: [] }),
    stagedActions,
  }
}

function fakePrisma(
  session: ReturnType<typeof canvasSession> | null,
  boundRecord?: { status: string; createdAt: Date; url: string | null } | null,
) {
  const written: unknown[] = []
  const prisma = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        session: {
          findUnique: async () => session,
          update: async ({ data }: { data: { canvasData: string } }) => {
            written.push(data.canvasData)
            return {}
          },
        },
      }),
    // 2026-11-29 终态发散刀：reconcileTerminal 胜者裁决回读绑定记录
    generationRecord: {
      findUnique: async () => boundRecord ?? null,
    },
  }
  return { prisma: prisma as never, written }
}

test('B2：mergeNodeData 应用 patch（status + generationRecordId 合并进 node.data）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', prompt: 'x' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.mergeNodeData('s1', 'n1', { status: 'completed', generationRecordId: 'rec1' })
  assert.equal(r, 'applied')
  const saved = JSON.parse(written[0]!)
  const node = saved.nodes.find((n: { id: string }) => n.id === 'n1')
  assert.equal(node.data.status, 'completed')
  assert.equal(node.data.generationRecordId, 'rec1')
  assert.equal(node.data.prompt, 'x', '既有字段必须保留')
})

test('B2：非法迁移拒绝且不落库（generating → pending_confirm）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.mergeNodeData('s1', 'n1', { status: 'pending_confirm' })
  assert.equal(r, 'rejected_transition')
  assert.equal(written.length, 0)
})

test('B2：stagedActions 在场 → 跳过（不混入用户暂存区）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating' } }], [{ type: 'add_node' }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.mergeNodeData('s1', 'n1', { status: 'completed' })
  assert.equal(r, 'skipped_staged')
  assert.equal(written.length, 0)
})

test('B2：节点/会话缺失 → 分类跳过不抛', async () => {
  const { prisma } = fakePrisma(canvasSession([{ id: 'other' }]))
  const svc = new CanvasNodeStatusService(prisma)
  assert.equal(await svc.mergeNodeData('s1', 'n1', { status: 'completed' }), 'skipped_missing_node')
  const { prisma: p2 } = fakePrisma(null)
  const svc2 = new CanvasNodeStatusService(p2)
  assert.equal(await svc2.mergeNodeData('s1', 'n1', { status: 'completed' }), 'skipped_missing_session')
})

test('B2：reconcileTerminal 幂等——pre-terminal 才修；2026-11-29 起终态节点按 R5 胜者回绑、绑定后幂等', async () => {
  // pre-terminal 卡住 → 修（原 B2 语义不变）
  const stuckSession = canvasSession([{ id: 'n1', data: { status: 'pending_confirm' } }])
  const { prisma: p2, written } = fakePrisma(stuckSession)
  const svc2 = new CanvasNodeStatusService(p2)
  assert.equal(await svc2.reconcileTerminal('s1', 'n1', 'completed', 'rec1'), 'applied')
  const saved = JSON.parse(written[0]!)
  assert.equal(saved.nodes.find((n: { id: string }) => n.id === 'n1').data.status, 'completed')

  // 终态节点已绑定入扫记录 → 幂等跳过（R5）
  const boundSession = canvasSession([{ id: 'n1', data: { status: 'completed', generationRecordId: 'rec1' } }])
  const { prisma: p3, written: w3 } = fakePrisma(boundSession)
  const svc3 = new CanvasNodeStatusService(p3)
  assert.equal(await svc3.reconcileTerminal('s1', 'n1', 'completed', 'rec1'), 'skipped_current')
  assert.equal(w3.length, 0)

  // 终态节点未绑定任何记录 + 入扫 completed → 回绑（R5 修补损伤），二次扫描幂等
  const unboundSession = canvasSession([{ id: 'n1', data: { status: 'completed' } }])
  const { prisma: p4, written: w4 } = fakePrisma(unboundSession)
  const svc4 = new CanvasNodeStatusService(p4)
  assert.equal(await svc4.reconcileTerminal('s1', 'n1', 'completed', 'rec1'), 'applied')
  assert.equal(JSON.parse(w4[0]!).nodes.find((n: { id: string }) => n.id === 'n1').data.generationRecordId, 'rec1')
  const { prisma: p5, written: w5 } = fakePrisma(canvasSession([{ id: 'n1', data: { status: 'completed', generationRecordId: 'rec1' } }]))
  const svc5 = new CanvasNodeStatusService(p5)
  assert.equal(await svc5.reconcileTerminal('s1', 'n1', 'completed', 'rec1'), 'skipped_current')
  assert.equal(w5.length, 0)
})

// ── 2026-11-29 回填刀前置修复：pre-terminal 修复必须带 url（否则 completed 无产物）──
test('B2-url：pre-terminal 修复带 url 落节点（pending_confirm + completed 记录 → completed+url）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'pending_confirm', generationRecordId: 'rec1' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'completed', 'rec1', {
    createdAt: new Date(),
    url: 'https://cdn/v.mp4',
  })
  assert.equal(r, 'applied')
  const node = JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1')
  assert.equal(node.data.status, 'completed')
  assert.equal(node.data.url, 'https://cdn/v.mp4', '产物 url 必须落节点，否则 completed 无产物可渲染')
})

test('B2-url：pre-terminal 修复入扫无 url（failed 记录）→ 不写 url 键', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', generationRecordId: 'rec1' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'rec1', { createdAt: new Date(), url: null })
  assert.equal(r, 'applied')
  const node = JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1')
  assert.equal(node.data.status, 'failed')
  assert.equal('url' in node.data, false, '失败修复不得写空 url 键污染节点数据')
})

// ── 2026-11-29 终态发散刀（spec 2026-11-29-video-settle-node-rebind）────────
import {
  resolveNodeSettleProjection,
  pickTerminalWinner,
} from './sessions-canvas-node-status.service'

test('R1 纯函数：终态/draft 节点 + 不同新 recordId 的终态投影 ⇒ apply', () => {
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'failed', currentRecordId: 'r1', nextStatus: 'completed', patchRecordId: 'r2' }),
    'apply',
  )
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'error', currentRecordId: 'r1', nextStatus: 'completed', patchRecordId: 'r2' }),
    'apply',
  )
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'draft', currentRecordId: undefined, nextStatus: 'completed', patchRecordId: 'r1' }),
    'apply',
    '04:02 生产形态：draft 节点收到完成图投影',
  )
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'failed', currentRecordId: 'r1', nextStatus: 'fallback_pending', patchRecordId: 'r2' }),
    'apply',
    'BYOK 兜底态投影放行',
  )
})

test('R3 纯函数：同 recordId 重放 / 无 recordId / 非投影集 ⇒ guard（守卫语义不变）', () => {
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'failed', currentRecordId: 'r1', nextStatus: 'completed', patchRecordId: 'r1' }),
    'guard',
  )
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'failed', currentRecordId: 'r1', nextStatus: 'completed', patchRecordId: undefined }),
    'guard',
  )
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'generating', currentRecordId: undefined, nextStatus: 'pending_confirm', patchRecordId: 'r2' }),
    'guard',
    'pending_confirm 不在投影集：B3 事故形态守卫必须照旧生效',
  )
})

test('R2 纯函数：completed 节点拒绝失败/fallback 投影（即便带新 recordId）', () => {
  for (const nextStatus of ['failed', 'error', 'fallback_pending'] as const) {
    assert.equal(
      resolveNodeSettleProjection({ currentStatus: 'completed', currentRecordId: 'r1', nextStatus, patchRecordId: 'r2' }),
      'guard',
      nextStatus,
    )
  }
})

test('R1 force：对账写者（已在上游裁决幂等与 completed 优先）带 recordId 即 apply', () => {
  assert.equal(
    resolveNodeSettleProjection({ currentStatus: 'failed', currentRecordId: 'r1', nextStatus: 'completed', patchRecordId: 'r2', force: true }),
    'apply',
  )
})

test('R1 服务级：failed 节点收到新记录 completed 投影 → applied 且 url 落节点（S01B 形态）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'failed', errorCode: 'unknown', generationRecordId: 'r1' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.mergeNodeData('s1', 'n1', { status: 'completed', generationRecordId: 'r2', url: 'https://cdn/v.mp4' })
  assert.equal(r, 'applied')
  const node = JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1')
  assert.equal(node.data.status, 'completed')
  assert.equal(node.data.generationRecordId, 'r2')
  assert.equal(node.data.url, 'https://cdn/v.mp4')
})

test('R1 服务级：draft 节点收到新记录 completed 投影 → applied（04:02 image 形态）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'draft' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.mergeNodeData('s1', 'n1', { status: 'completed', generationRecordId: 'r1', url: 'https://cdn/i.png' })
  assert.equal(r, 'applied')
  assert.equal(JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1').data.status, 'completed')
})

test('R2 服务级：completed 节点收到新记录 failed 投影 → rejected 不落库（不抹产物）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'completed', url: 'https://cdn/keep.mp4', generationRecordId: 'r1' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.mergeNodeData('s1', 'n1', { status: 'failed', generationRecordId: 'r2' })
  assert.equal(r, 'rejected_transition')
  assert.equal(written.length, 0)
})

test('R3 服务级：同 recordId 重放与无 recordId 回写仍被拒（回归）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'failed', generationRecordId: 'r1' } }])
  const { prisma } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  assert.equal(
    await svc.mergeNodeData('s1', 'n1', { status: 'completed', generationRecordId: 'r1' }),
    'rejected_transition',
    '同记录 completed 重放仍守卫',
  )
  assert.equal(
    await svc.mergeNodeData('s1', 'n1', { status: 'completed' }),
    'rejected_transition',
    '无 recordId 的陈旧回写仍守卫',
  )
})

test('R5：S01B 形态——节点 failed 绑旧失败记录，新 completed 记录 → 回绑带 url', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'failed', errorCode: 'unknown', generationRecordId: 'r-old' } }])
  const { prisma, written } = fakePrisma(session, { status: 'failed', createdAt: new Date(Date.now() - 600_000), url: null })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'completed', 'r-new', {
    createdAt: new Date(),
    url: 'https://cdn/new.mp4',
  })
  assert.equal(r, 'applied')
  const node = JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1')
  assert.equal(node.data.status, 'completed')
  assert.equal(node.data.generationRecordId, 'r-new')
  assert.equal(node.data.url, 'https://cdn/new.mp4')
})

test('R5：completed 节点 + 新 failed 记录 → skipped_current（completed 优先，不抹产物）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'completed', url: 'https://cdn/keep.mp4', generationRecordId: 'r-old' } }])
  const { prisma, written } = fakePrisma(session)
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'r-new', { createdAt: new Date(), url: null })
  assert.equal(r, 'skipped_current')
  assert.equal(written.length, 0)
})

test('R5：draft 节点只接受 completed 回绑；failed 投影跳过', async () => {
  const { prisma: p1, written: w1 } = fakePrisma(canvasSession([{ id: 'n1', data: { status: 'draft' } }]))
  const svc1 = new CanvasNodeStatusService(p1)
  assert.equal(
    await svc1.reconcileTerminal('s1', 'n1', 'completed', 'r-new', { createdAt: new Date(), url: 'https://cdn/i.png' }),
    'applied',
  )
  assert.equal(JSON.parse(w1[0]!).nodes.find((n: { id: string }) => n.id === 'n1').data.status, 'completed')

  const { prisma: p2, written: w2 } = fakePrisma(canvasSession([{ id: 'n1', data: { status: 'draft' } }]))
  const svc2 = new CanvasNodeStatusService(p2)
  assert.equal(await svc2.reconcileTerminal('s1', 'n1', 'failed', 'r-new', { createdAt: new Date(), url: null }), 'skipped_current')
  assert.equal(w2.length, 0, '不把旧失败复活到已重置的 draft 节点')
})

test('R5：双失败刷新——入扫失败记录 createdAt 更新 → 回绑到新失败（刷新错误面）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'failed', errorCode: 'unknown', generationRecordId: 'r-old' } }])
  const { prisma, written } = fakePrisma(session, { status: 'failed', createdAt: new Date(Date.now() - 600_000), url: null })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'r-new', { createdAt: new Date(), url: null })
  assert.equal(r, 'applied')
  assert.equal(JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1').data.generationRecordId, 'r-new')
})

test('R5：双失败但入扫时刻未知/更旧 → skipped_current（保守不抖动）', async () => {
  // 入扫无 createdAt（legacy 调用方）
  const { prisma: p1 } = fakePrisma(
    canvasSession([{ id: 'n1', data: { status: 'failed', generationRecordId: 'r-old' } }]),
    { status: 'failed', createdAt: new Date(), url: null },
  )
  const svc1 = new CanvasNodeStatusService(p1)
  assert.equal(await svc1.reconcileTerminal('s1', 'n1', 'failed', 'r-new'), 'skipped_current')

  // 入扫更旧
  const { prisma: p2, written: w2 } = fakePrisma(
    canvasSession([{ id: 'n1', data: { status: 'failed', generationRecordId: 'r-old' } }]),
    { status: 'failed', createdAt: new Date(), url: null },
  )
  const svc2 = new CanvasNodeStatusService(p2)
  assert.equal(
    await svc2.reconcileTerminal('s1', 'n1', 'failed', 'r-new', { createdAt: new Date(Date.now() - 600_000), url: null }),
    'skipped_current',
  )
  assert.equal(w2.length, 0)
})

test('R5：绑定记录实为 completed 而节点 failed（部分写损伤）→ 回绑到绑定记录产物', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'failed', generationRecordId: 'r-old' } }])
  const { prisma, written } = fakePrisma(session, { status: 'completed', createdAt: new Date(Date.now() - 600_000), url: 'https://cdn/old.mp4' })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'r-new', { createdAt: new Date(), url: null })
  assert.equal(r, 'applied')
  const node = JSON.parse(written[0]!).nodes.find((n: { id: string }) => n.id === 'n1')
  assert.equal(node.data.status, 'completed', 'completed 优先于入扫失败')
  assert.equal(node.data.generationRecordId, 'r-old')
  assert.equal(node.data.url, 'https://cdn/old.mp4')
})

test('R5 幂等：节点已绑定入扫记录（含状态一致）→ skipped_current', async () => {
  const { prisma, written } = fakePrisma(canvasSession([{ id: 'n1', data: { status: 'failed', generationRecordId: 'r-same' } }]))
  const svc = new CanvasNodeStatusService(prisma)
  assert.equal(await svc.reconcileTerminal('s1', 'n1', 'failed', 'r-same', { createdAt: new Date(), url: null }), 'skipped_current')
  assert.equal(written.length, 0)
})

test('R5 纯函数 pickTerminalWinner：completed 优先 → createdAt 新者优先 → 平手保守取 bound', () => {
  const old = new Date(Date.now() - 600_000)
  const now = new Date()
  // completed 优先
  assert.equal(
    pickTerminalWinner({ id: 'b', status: 'failed', createdAt: now, url: null }, { id: 'i', status: 'completed', createdAt: old, url: 'u' }).id,
    'i',
  )
  assert.equal(
    pickTerminalWinner({ id: 'b', status: 'completed', createdAt: old, url: 'ub' }, { id: 'i', status: 'failed', createdAt: now, url: null }).id,
    'b',
  )
  // 同性质取新者
  assert.equal(
    pickTerminalWinner({ id: 'b', status: 'failed', createdAt: old, url: null }, { id: 'i', status: 'failed', createdAt: now, url: null }).id,
    'i',
  )
  assert.equal(
    pickTerminalWinner({ id: 'b', status: 'failed', createdAt: now, url: null }, { id: 'i', status: 'failed', createdAt: old, url: null }).id,
    'b',
  )
  // 平手/未知保守取 bound
  assert.equal(
    pickTerminalWinner({ id: 'b', status: 'failed', createdAt: null, url: null }, { id: 'i', status: 'failed', createdAt: null, url: null }).id,
    'b',
  )
})

// ── D4（2026-11-29）：reconcileTerminal 排序守卫 ─────────────────────────
//
// 生产事故同族形态（会话 cmx05m9d200a6pb01n0dxfvd7）：B2 只判「节点 pre-terminal」
// 就合并任意 15min 内终态记录，无新旧排序 ⇒ 节点已绑定**更新**记录（generating）
// 时可被**更老**的失败记录踩掉绑定（延迟重提让老记录终态 updatedAt 更新鲜，反而
// 增大踩中窗口）。守卫：bound 记录比 incoming 新 ⇒ skipped_stale 不落库。
//
// 变异纪律：M4 删排序守卫 ⇒ 「bound 较新 → skipped_stale」用例必须红。

function fakePrismaWithRecords(
  session: ReturnType<typeof canvasSession> | null,
  records: Record<string, { createdAt: Date }>,
) {
  const written: unknown[] = []
  const prisma = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        session: {
          findUnique: async () => session,
          update: async ({ data }: { data: { canvasData: string } }) => {
            written.push(data.canvasData)
            return {}
          },
        },
        generationRecord: {
          findUnique: async ({ where }: { where: { id: string } }) => records[where.id] ?? null,
        },
      }),
  }
  return { prisma: prisma as never, written }
}

test('D4：bound 记录比 incoming 新 ⇒ skipped_stale，不得落库（防老记录踩新绑定）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', generationRecordId: 'rec-new' } }])
  const { prisma, written } = fakePrismaWithRecords(session, {
    'rec-new': { createdAt: new Date('2026-11-29T05:00:00Z') },
    'rec-old': { createdAt: new Date('2026-11-29T04:00:00Z') },
  })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'rec-old', new Date('2026-11-29T04:00:00Z'))
  assert.equal(r, 'skipped_stale')
  assert.equal(written.length, 0)
})

test('D4：bound 记录比 incoming 旧 ⇒ 放行修复（老绑定卡死仍可推进）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', generationRecordId: 'rec-old' } }])
  const { prisma, written } = fakePrismaWithRecords(session, {
    'rec-old': { createdAt: new Date('2026-11-29T04:00:00Z') },
  })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'completed', 'rec-new', new Date('2026-11-29T05:00:00Z'))
  assert.equal(r, 'applied')
  const saved = JSON.parse(written[0]!)
  assert.equal(saved.nodes.find((n: { id: string }) => n.id === 'n1').data.generationRecordId, 'rec-new')
})

test('D4：同一条记录（bound === incoming）⇒ 放行（自身终态修复，幂等主路径不变）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', generationRecordId: 'rec-1' } }])
  const { prisma, written } = fakePrismaWithRecords(session, {
    'rec-1': { createdAt: new Date('2026-11-29T04:00:00Z') },
  })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'rec-1', new Date('2026-11-29T04:00:00Z'))
  assert.equal(r, 'applied')
  assert.equal(written.length, 1)
})

test('D4：bound 记录已不存在（findUnique 落空）⇒ fail-open 放行（不引入新的静默丢写）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', generationRecordId: 'rec-gone' } }])
  const { prisma } = fakePrismaWithRecords(session, {})
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'rec-old', new Date('2026-11-29T04:00:00Z'))
  assert.equal(r, 'applied')
})

test('D4：未传 incomingCreatedAt（旧调用方）⇒ 行为不变（守卫 fail-open）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating', generationRecordId: 'rec-new' } }])
  const { prisma, written } = fakePrismaWithRecords(session, {
    'rec-new': { createdAt: new Date('2026-11-29T05:00:00Z') },
  })
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'rec-old')
  assert.equal(r, 'applied')
  assert.equal(written.length, 1)
})

test('D4：节点未绑定记录 ⇒ 放行（孤儿修复路径不受守卫影响）', async () => {
  const session = canvasSession([{ id: 'n1', data: { status: 'generating' } }])
  const { prisma } = fakePrismaWithRecords(session, {})
  const svc = new CanvasNodeStatusService(prisma)
  const r = await svc.reconcileTerminal('s1', 'n1', 'failed', 'rec-old', new Date('2026-11-29T04:00:00Z'))
  assert.equal(r, 'applied')
})
