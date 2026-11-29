import { mount } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ConnectorSheet from './ConnectorSheet.vue'

// fix round 1：mock 升级为可访问引用（断言 grant 调用参数）+ 可控 reject（错误反馈）。
const storeMocks = vi.hoisted(() => ({
  items: [{ id: 'filesystem-demo', label: 'Filesystem（示例）', description: '受限目录读写', status: 'available', toolCount: 0, authRequired: false }],
  load: vi.fn(),
  grant: vi.fn(),
  revoke: vi.fn(),
}))

vi.mock('../../stores/connectors', () => ({
  useConnectorStore: () => storeMocks,
}))

describe('ConnectorSheet', () => {
  it('渲染平台预置 connector 且可启用：grant 带 (id, sessionId)', async () => {
    const w = mount(ConnectorSheet, { props: { open: true, sessionId: 's1' } })
    expect(w.text()).toContain('Filesystem（示例）')
    const btn = w.find('[data-testid="grant-filesystem-demo"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    // fix round 1（minor ⑥）：断言 grant 载荷 = 连接器 id + 当前会话
    expect(storeMocks.grant).toHaveBeenCalledWith('filesystem-demo', 's1')
    expect(btn.exists()).toBe(true)
  })

  it('open=false 不渲染面板', () => {
    const w = mount(ConnectorSheet, { props: { open: false, sessionId: 's1' } })
    expect(w.find('[data-testid="connector-sheet"]').exists()).toBe(false)
  })

  it('点关闭 emit close', async () => {
    const w = mount(ConnectorSheet, { props: { open: true, sessionId: 's1' } })
    await w.get('[data-testid="close-connector-sheet"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('grant 失败：行内错误反馈（不静默），请求结束后按钮恢复可点', async () => {
    let rejectFn: (reason: Error) => void = () => {}
    storeMocks.grant.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectFn = reject }),
    )
    const w = mount(ConnectorSheet, { props: { open: true, sessionId: 's1' } })
    const btn = w.find('[data-testid="grant-filesystem-demo"]')
    await btn.trigger('click')
    // in-flight：按钮禁用防双击
    expect(btn.attributes('disabled')).toBeDefined()
    rejectFn(new Error('denied by policy'))
    await flushPromises()
    // 行内错误可见（role=alert），busy 复位、按钮恢复
    const error = w.find('[data-testid="connector-action-error"]')
    expect(error.exists()).toBe(true)
    expect(error.text()).toContain('denied by policy')
    expect(btn.attributes('disabled')).toBeUndefined()
  })

  it('grant 成功：不显示错误行', async () => {
    storeMocks.grant.mockResolvedValueOnce(undefined)
    const w = mount(ConnectorSheet, { props: { open: true, sessionId: 's1' } })
    await w.find('[data-testid="grant-filesystem-demo"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="connector-action-error"]').exists()).toBe(false)
  })
})
