import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { PlanChangeSet } from '@lnkpi/shared'
import AskUserCard from './AskUserCard.vue'

/** D2：确认卡「将要发生的变更」区块渲染（缺省键不出现，旧卡形态不变）。 */
function mountCard(changes?: PlanChangeSet) {
  return mount(AskUserCard, {
    props: {
      questions: [
        {
          id: 'plan_confirm',
          question: '是否按此方案执行？',
          options: [
            { label: '开始执行', value: 'execute' },
            { label: '调整计划', value: 'refine' },
            { label: '仅保留方案', value: 'keep' },
          ],
          allowOther: true,
          plan: {
            summary: '配图并连线',
            steps: [{ content: '建节点' }],
            ...(changes ? { changes } : {}),
          },
        },
      ],
    },
  })
}

describe('AskUserCard — D2 变更承诺预览', () => {
  it('有 changes ⇒ 渲染统计与逐条明细（节点与连线）', () => {
    const w = mountCard([
      { type: 'add_node', payload: { id: 'plan-chg-A1B2C3D4-0', nodeType: 'image', data: { title: '主视觉' } } },
      { type: 'update_node', payload: { id: 'n1', data: { title: '改文案' } } },
      { type: 'remove_node', payload: { id: 'n2' } },
      { type: 'add_edge', payload: { id: 'e9', source: 'n1', target: 'plan-chg-A1B2C3D4-0' } },
      { type: 'remove_edge', payload: { id: 'e1' } },
    ])
    const block = w.find('[data-test="plan-changes"]')
    expect(block.exists()).toBe(true)
    expect(block.find('.ask-plan-meta-label').text()).toBe('将要发生的变更')
    expect(block.find('.ask-plan-scope-row').text()).toBe('节点 新增 1 / 修改 1 / 删除 1 · 连线 新增 1 / 删除 1')
    const rows = block.findAll('.ask-plan-change-row')
    expect(rows).toHaveLength(5)
    expect(rows[0].text()).toContain('image')
    expect(rows[0].text()).toContain('主视觉')
    expect(rows[3].text()).toContain('n1 → plan-chg-A1B2C3D4-0')
    expect(rows[4].text()).toContain('e1')
  })

  it('无 changes ⇒ 区块不渲染（键不出现纪律）', () => {
    const w = mountCard()
    expect(w.find('[data-test="plan-changes"]').exists()).toBe(false)
  })
})
