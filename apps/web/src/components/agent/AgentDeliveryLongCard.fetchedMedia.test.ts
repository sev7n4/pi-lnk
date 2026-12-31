import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { resetAudioPlaybackForTest } from '@/utils/audioPlayback'
import AgentDeliveryLongCard from './AgentDeliveryLongCard.vue'
import type { DeliveryItem } from './deliverySummary'

/**
 * 方案 B 长条卡（spec 2027-01-01-web-content-fetch-trending-design.md §5.3 / §9）：
 * - 无 nodeId 的抓取产物：隐藏编辑 / 加引用 / 定位（fail-closed），仍可看缩略图、副标题取
 *   服务端回执的 durationSec / charCount、来源角标取 platform；
 * - 有 nodeId 的条目：三按钮仍在（判别式：既有断言不变，避免「按钮全坏」被误判通过）。
 */
afterEach(() => {
  resetAudioPlaybackForTest()
})

function mountCard(
  item: DeliveryItem,
  node: { id: string; type: string; data?: Record<string, unknown> } | null = null,
  thumbUrl?: string,
) {
  return mount(AgentDeliveryLongCard, { props: { item, node, thumbUrl }, attachTo: document.body })
}

const fetchedText: DeliveryItem = {
  key: 'asset:ast-1',
  assetId: 'ast-1',
  mediaKind: 'text',
  url: 'https://cdn.example.com/assets/ast-1.md',
  platform: 'web',
  sourceUrl: 'https://example.com/book/1',
  charCount: 1200,
  chapterCount: 2,
  nodeType: 'text',
  title: '某小说 · 第 1 章',
}

const fetchedVideo: DeliveryItem = {
  key: 'asset:ast-2',
  assetId: 'ast-2',
  mediaKind: 'video',
  url: 'https://cdn.example.com/assets/ast-2.mp4',
  platform: 'bilibili',
  sourceUrl: 'https://www.bilibili.com/video/BV1xx',
  durationSec: 125,
  nodeType: 'video',
  title: 'B 站视频 · 三体解说',
}

describe('AgentDeliveryLongCard — 无 nodeId 的抓取产物', () => {
  it('文本类：副标题取 charCount、显示平台角标、隐藏编辑/引用/定位三按钮', () => {
    const w = mountCard(fetchedText)
    const card = w.find('[data-test="delivery-tile-asset:ast-1"]')
    expect(card.exists()).toBe(true)
    expect(card.find('[data-testid="delivery-tile-name"]').text()).toBe('某小说 · 第 1 章')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('共 1200 字')
    expect(card.find('[data-testid="delivery-tile-platform"]').text()).toBe('网页')
    expect(card.find('[data-test="delivery-edit-asset:ast-1"]').exists()).toBe(false)
    expect(card.find('[data-test="delivery-add-asset:ast-1"]').exists()).toBe(false)
    expect(card.find('[data-test="delivery-locate-asset:ast-1"]').exists()).toBe(false)
    w.unmount()
  })

  it('视频类：副标题取 durationSec（m:ss），缩略图取 thumb-url，隐藏三按钮', () => {
    const w = mountCard(fetchedVideo, null, fetchedVideo.url)
    const card = w.find('[data-test="delivery-tile-asset:ast-2"]')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('2:05')
    expect(card.find('[data-testid="delivery-tile-platform"]').text()).toBe('B 站')
    const thumb = card.find('[data-testid="delivery-tile-thumb"]')
    expect(thumb.exists()).toBe(true)
    expect(thumb.attributes('src')).toBe(fetchedVideo.url)
    expect(card.find('[data-test="delivery-locate-asset:ast-2"]').exists()).toBe(false)
    w.unmount()
  })

  it('音频类：播放按钮仍渲染（不依赖画布节点），副标题取 durationSec', () => {
    const audioItem: DeliveryItem = {
      key: 'asset:ast-3',
      assetId: 'ast-3',
      mediaKind: 'audio',
      url: 'https://cdn.example.com/assets/ast-3.mp3',
      durationSec: 32,
      nodeType: 'audio',
      title: '音频产物',
    }
    const w = mountCard(audioItem)
    const card = w.find('[data-test="delivery-tile-asset:ast-3"]')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('0:32')
    expect(card.find('[data-test="delivery-audio-play-asset:ast-3"]').exists()).toBe(true)
    expect(card.find('[data-test="delivery-locate-asset:ast-3"]').exists()).toBe(false)
    w.unmount()
  })

  it('缺 durationSec / charCount 时退回类型名（不造数）', () => {
    const w = mountCard({
      key: 'asset:ast-4',
      assetId: 'ast-4',
      mediaKind: 'text',
      url: 'https://cdn.example.com/assets/ast-4.md',
      nodeType: 'text',
      title: '纯文档',
    })
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('纯文本')
    expect(w.find('[data-testid="delivery-tile-platform"]').exists()).toBe(false)
    w.unmount()
  })

  it('未知平台标识符原样透出（不丢信息、不编造平台名）', () => {
    const w = mountCard({ ...fetchedText, platform: 'hongguo' })
    expect(w.find('[data-testid="delivery-tile-platform"]').text()).toBe('红果')
    w.unmount()
  })
})

describe('AgentDeliveryLongCard — 有 nodeId 的条目（判别式对照）', () => {
  it('三个按钮都在且指向 item.key（既有 artifact 断言零变化）', () => {
    const item: DeliveryItem = {
      key: 'n1',
      nodeId: 'n1',
      nodeType: 'text',
      title: '分镜表',
      assetId: 'ast-9',
      mediaKind: 'text',
      url: 'https://cdn.example.com/9.md',
    }
    const w = mountCard(item, { id: 'n1', type: 'text', data: { content: '五个分镜' } })
    const card = w.find('[data-test="delivery-tile-n1"]')
    expect(card.find('[data-test="delivery-edit-n1"]').exists()).toBe(true)
    expect(card.find('[data-test="delivery-add-n1"]').exists()).toBe(true)
    expect(card.find('[data-test="delivery-locate-n1"]').exists()).toBe(true)
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('共 4 字')
    w.unmount()
  })

  it('节点有 durationMs 时优先用节点实况（既有口径优先于回执 durationSec）', () => {
    const w = mountCard(fetchedVideo, {
      id: 'v1',
      type: 'video',
      data: { url: fetchedVideo.url, durationMs: 12000 },
    })
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('0:12')
    w.unmount()
  })
})
