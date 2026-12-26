import { describe, expect, it } from 'vitest'
import { recommendQuotaRetryModel } from './quota-retry-candidates'

describe('recommendQuotaRetryModel（L2-D：复用 shared 推荐内核的候选组装）', () => {
  it('两个同渠道文本模型 → 推荐另一个，排除失败模型自身', () => {
    const got = recommendQuotaRetryModel({
      failedModel: 'platform::agnes-2.5-flash',
      platformModels: [
        { name: 'agnes-2.5-flash', capability: 'text' },
        { name: 'agnes-3.0-flash', capability: 'text' },
      ],
    })
    expect(got?.modelKey).toBe('platform::agnes-3.0-flash')
    expect(got?.displayName).toBe('agnes-3.0-flash')
  })

  it('平台渠道只有失败模型一个 → null（零候选不渲染按钮）', () => {
    expect(
      recommendQuotaRetryModel({
        failedModel: 'platform::agnes-2.5-flash',
        platformModels: [{ name: 'agnes-2.5-flash', capability: 'text' }],
      }),
    ).toBeNull()
  })

  it('其它候选 availability=unavailable → 不推荐', () => {
    expect(
      recommendQuotaRetryModel({
        failedModel: 'platform::agnes-2.5-flash',
        platformModels: [
          { name: 'agnes-2.5-flash', capability: 'text' },
          { name: 'agnes-3.0-flash', capability: 'text', availability: 'unavailable' },
        ],
      }),
    ).toBeNull()
  })

  it('成功率高的候选优先，成功率缺失排末位', () => {
    const got = recommendQuotaRetryModel({
      failedModel: 'platform::agnes-2.5-flash',
      platformModels: [
        { name: 'agnes-2.5-flash', capability: 'text' },
        { name: 'agnes-2.0-flash', capability: 'text' },
        { name: 'agnes-3.0-flash', capability: 'text' },
      ],
      healthRows: [
        { model: 'agnes-2.0-flash', channelId: 'platform', successRate: 0.95 } as never,
        { model: 'agnes-3.0-flash', channelId: 'platform', successRate: 0.4 } as never,
      ],
    })
    expect(got?.modelKey).toBe('platform::agnes-2.0-flash')
  })

  it('⭐ L3-B：cooldownUntilOf 命中的候选被排除（复用 shared 冷却过滤）', () => {
    const got = recommendQuotaRetryModel({
      failedModel: 'platform::agnes-2.5-flash',
      platformModels: [
        { name: 'agnes-2.5-flash', capability: 'text' },
        { name: 'agnes-3.0-flash', capability: 'text' },
        { name: 'agnes-2.5-pro', capability: 'text' },
      ],
      cooldownUntilOf: (key) => (key === 'platform::agnes-3.0-flash' ? 2000 : undefined),
      now: 1000,
    })
    expect(got?.modelKey).toBe('platform::agnes-2.5-pro')
  })
})
