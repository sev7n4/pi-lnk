import { describe, expect, it } from 'vitest'
import { isStaleBusyTurn, STALE_BUSY_TAKEOVER_HINT } from './staleBusyTurn'

describe('isStaleBusyTurn（D11 发送入口对账接管判定）', () => {
  it('probe 返回 null（端点异常）⇒ 无法证伪 busy ⇒ 不接管', () => {
    expect(isStaleBusyTurn(null)).toBe(false)
  })
  it('outcome=active ⇒ 服务端真活跃 ⇒ 不接管', () => {
    expect(isStaleBusyTurn({ outcome: 'active', lastSeq: 3 })).toBe(false)
  })
  it('outcome=settled ⇒ busy 是残留态 ⇒ 接管', () => {
    expect(isStaleBusyTurn({ outcome: 'settled', lastSeq: 3 })).toBe(true)
  })
  it('outcome=missing ⇒ 服务端无此回合 ⇒ 接管', () => {
    expect(isStaleBusyTurn({ outcome: 'missing', lastSeq: 0 })).toBe(true)
  })
  it('提示文案常量存在且非空（接管 toast 的唯一来源）', () => {
    expect(STALE_BUSY_TAKEOVER_HINT.length).toBeGreaterThan(0)
  })
})
