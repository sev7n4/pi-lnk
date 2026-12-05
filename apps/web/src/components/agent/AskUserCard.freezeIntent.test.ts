import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AskUserCard from './AskUserCard.vue'

function mountCard(intent?: 'script_freeze') {
  return mount(AskUserCard, {
    props: {
      questions: [{
        id: 'plan_confirm',
        question: '是否按此方案执行？',
        options: [
          { label: '开始执行', value: 'execute' },
          { label: '调整计划', value: 'refine' },
        ],
        allowOther: true,
        plan: { summary: '冻结剧本', steps: [{ content: '写定稿全文' }] },
        ...(intent ? { intent } : {}),
      }],
    },
  })
}

describe('AskUserCard — 剧本冻结标识', () => {
  it('intent=script_freeze ⇒ 题面渲染「这是剧本冻结」', () => {
    const w = mountCard('script_freeze')
    expect(w.text()).toContain('这是剧本冻结')
    expect(w.find('[data-test="script-freeze-badge"]').exists()).toBe(true)
  })

  it('无 intent ⇒ 不渲染徽标（其他确认卡零变化）', () => {
    const w = mountCard()
    expect(w.text()).not.toContain('这是剧本冻结')
    expect(w.find('[data-test="script-freeze-badge"]').exists()).toBe(false)
  })
})
