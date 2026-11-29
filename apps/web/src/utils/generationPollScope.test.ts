/**
 * 生成记录轮询范围判据（纯函数层）。
 *
 * ⭐ 契约：**终态记录不进入持续轮询**（否则 77 个节点的画布每轮 77 条串行请求，
 *   长期占死同源连接槽位 ⇒ 画布载荷请求饿死 ⇒ 画布显示为空）。
 */
import { describe, expect, it } from 'vitest'
import { isRecordInflight, pickInflightRecords, shouldPollNode } from './generationPollScope'

describe('生成记录轮询范围', () => {
  it('只有服务端还在跑的记录才算 in-flight', () => {
    expect(isRecordInflight('generating')).toBe(true)
    expect(isRecordInflight('pending')).toBe(true)
    expect(isRecordInflight('completed')).toBe(false)
    expect(isRecordInflight('failed')).toBe(false)
    expect(isRecordInflight('error')).toBe(false)
    expect(isRecordInflight(undefined)).toBe(false)
  })

  it('pickInflightRecords：77 条终态记录 ⇒ 选出 0 条（变异点：不过滤）', () => {
    const records = Array.from({ length: 77 }, (_, i) => ({
      id: `rec-${i}`,
      status: 'completed',
    }))
    expect(pickInflightRecords(records).length, '终态记录不得进轮询队列').toBe(0)

    const mixed = [
      { id: 'a', status: 'completed' },
      { id: 'b', status: 'generating' },
      { id: 'c', status: 'completed' },
      { id: 'd', status: 'pending' },
    ]
    expect(pickInflightRecords(mixed).map((r) => r.id)).toEqual(['b', 'd'])
  })

  it('shouldPollNode：无 recordId / 无状态 / 终态 ⇒ 都不轮询', () => {
    expect(shouldPollNode('generating', false), '没有 recordId ⇒ 没什么可轮询').toBe(false)
    expect(shouldPollNode('completed', true)).toBe(false)
    expect(shouldPollNode('failed', true)).toBe(false)
    expect(shouldPollNode('error', true)).toBe(false)
    expect(shouldPollNode(undefined, true), '无状态 ⇒ 交给 list 一次性回填').toBe(false)
    expect(shouldPollNode('', true)).toBe(false)
  })

  it('shouldPollNode：生成中才轮询', () => {
    expect(shouldPollNode('generating', true)).toBe(true)
    expect(shouldPollNode('pending', true)).toBe(true)
  })
})

// ── D3（2026-11-29）：「记录→节点状态」对账判据 ──────────────────────────
//
// 生产事故形态（会话 cmx05m9d200a6pb01n0dxfvd7，节点 video-1795925583522-10）：
// - 旧实现 reconcileMissingGenerationRecords 对 desc 列表用 `byNodeId.set` 后写覆盖先写
//   ⇒ 最终留下**最老**记录 ⇒ 把最老失败贴回节点（oldest-wins bug）；
// - pre-terminal 节点被任意旧记录贴回失败 ⇒ 重试瞬间回失败态。
//
// 变异纪律：M2 破坏 pickLatestRecordByNode 排序 / M3 破坏 mayApplyReconcileRecord
// pre-terminal 守卫，下方对应用例必须红。

import { isRecordNewer, mayApplyReconcileRecord, pickLatestRecordByNode } from './generationPollScope'

describe('isRecordNewer', () => {
  it('createdAt 更晚 ⇒ 更新', () => {
    expect(isRecordNewer({ createdAt: '2026-11-29T05:00:00Z' }, { createdAt: '2026-11-29T04:00:00Z' })).toBe(true)
  })

  it('createdAt 更早 ⇒ 不算更新', () => {
    expect(isRecordNewer({ createdAt: '2026-11-29T04:00:00Z' }, { createdAt: '2026-11-29T05:00:00Z' })).toBe(false)
  })

  it('createdAt 相同 ⇒ 不算更新（desc 列表先者即更新，保持先者）', () => {
    const t = '2026-11-29T05:00:00Z'
    expect(isRecordNewer({ createdAt: t }, { createdAt: t })).toBe(false)
  })

  it('任一侧 createdAt 不可解析 ⇒ 保守判否（不推翻先者）', () => {
    expect(isRecordNewer({ createdAt: undefined }, { createdAt: '2026-11-29T05:00:00Z' })).toBe(false)
    expect(isRecordNewer({ createdAt: '2026-11-29T05:00:00Z' }, { createdAt: null })).toBe(false)
  })
})

describe('pickLatestRecordByNode', () => {
  const rec = (id: string, nodeId: string | null, createdAt: string) => ({ id, nodeId, createdAt })

  it('desc 列表（新在前）下必须留下**最新**记录（复现 oldest-wins bug）', () => {
    const records = [
      rec('rec-new', 'n1', '2026-11-29T05:00:00Z'),
      rec('rec-mid', 'n1', '2026-11-29T04:30:00Z'),
      rec('rec-old', 'n1', '2026-11-29T04:00:00Z'),
    ]
    const map = pickLatestRecordByNode(records)
    expect(map.get('n1')!.id).toBe('rec-new')
  })

  it('乱序列表同样按 createdAt 取最新', () => {
    const records = [
      rec('rec-old', 'n1', '2026-11-29T04:00:00Z'),
      rec('rec-new', 'n1', '2026-11-29T05:00:00Z'),
      rec('rec-mid', 'n1', '2026-11-29T04:30:00Z'),
    ]
    expect(pickLatestRecordByNode(records).get('n1')!.id).toBe('rec-new')
  })

  it('无 nodeId 的记录不参与分组；不同节点各自留最新', () => {
    const records = [
      rec('a-new', 'n1', '2026-11-29T05:00:00Z'),
      rec('a-old', 'n1', '2026-11-29T04:00:00Z'),
      rec('b', null, '2026-11-29T06:00:00Z'),
      rec('c-new', 'n2', '2026-11-29T05:30:00Z'),
      rec('c-old', 'n2', '2026-11-29T04:10:00Z'),
    ]
    const map = pickLatestRecordByNode(records)
    expect(map.size).toBe(2)
    expect(map.get('n1')!.id).toBe('a-new')
    expect(map.get('n2')!.id).toBe('c-new')
  })

  it('createdAt 不可解析的记录不会顶掉可解析的先者（保守）', () => {
    const records = [
      rec('rec-parsed', 'n1', '2026-11-29T05:00:00Z'),
      rec('rec-unparsed', 'n1', undefined as unknown as string),
    ]
    expect(pickLatestRecordByNode(records).get('n1')!.id).toBe('rec-parsed')
  })
})

describe('mayApplyReconcileRecord', () => {
  it('pre-terminal + 同一条记录 ⇒ 放行（节点卡死在自身记录终态的修复路径）', () => {
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'generating', nodeRecordId: 'rec-1', recordId: 'rec-1' }),
    ).toBe(true)
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'fallback_pending', nodeRecordId: 'rec-1', recordId: 'rec-1' }),
    ).toBe(true)
  })

  it('pre-terminal + 不同记录 ⇒ 拒绝（旧记录不得踩掉进行中的新绑定）', () => {
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'generating', nodeRecordId: 'rec-new', recordId: 'rec-old' }),
    ).toBe(false)
  })

  it('pre-terminal + 未绑定 ⇒ 拒绝（intent window：发起即解绑后不得被旧记录绑回）', () => {
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'generating', nodeRecordId: null, recordId: 'rec-old' }),
    ).toBe(false)
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'generating', nodeRecordId: undefined, recordId: 'rec-old' }),
    ).toBe(false)
  })

  it('draft ⇒ 拒绝（用户取消优先）', () => {
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'draft', nodeRecordId: 'rec-1', recordId: 'rec-1' }),
    ).toBe(false)
  })

  it('终态节点 ⇒ 放行（历史失败/completed 回填走既有语义）', () => {
    for (const s of ['completed', 'failed', 'error']) {
      expect(
        mayApplyReconcileRecord({ nodeStatus: s, nodeRecordId: 'rec-old', recordId: 'rec-new' }),
      ).toBe(true)
    }
  })

  it('无状态/未知旧状态 ⇒ 放行（存量节点宽容，与 B3 迁移表口径一致）', () => {
    expect(
      mayApplyReconcileRecord({ nodeStatus: undefined, nodeRecordId: null, recordId: 'rec-1' }),
    ).toBe(true)
    expect(
      mayApplyReconcileRecord({ nodeStatus: 'legacy_unknown', nodeRecordId: 'rec-old', recordId: 'rec-1' }),
    ).toBe(true)
  })
})
