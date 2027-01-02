import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Work } from '@lnkpi/shared'
import WorkCard from './WorkCard.vue'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(HERE, rel), 'utf8')

const { likeMock, copyMock, openLoginMock } = vi.hoisted(() => ({
  likeMock: vi.fn(),
  copyMock: vi.fn(),
  openLoginMock: vi.fn(),
}))

vi.mock('@/services/works-api', () => ({ worksApi: { like: likeMock } }))
vi.mock('@/utils/copyToClipboard', () => ({ copyTextToClipboard: copyMock }))
vi.mock('element-plus', () => ({ ElMessage: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ isLoggedIn: true, openLogin: openLoginMock }),
}))

// type 只能取 'canvas' | 'shortfilm'（WorkType）—— 必须显式标注，
// 否则对象字面量被推断为 { type: string }，vue-tsc -b 会拒绝传给 Work
const work: Work = {
  id: 'w_1', title: '星海回响', coverUrl: 'https://cdn/x.jpg', type: 'shortfilm',
  authorId: 'u_1', authorName: '墨行者', likes: 12, views: 340,
  createdAt: '2026-10-01T00:00:00.000Z',
}

function mountCard(props: { work?: Work } = {}) {
  return mount(WorkCard, { props: { work: props.work ?? work } })
}

beforeEach(() => {
  likeMock.mockReset()
  copyMock.mockReset()
  openLoginMock.mockReset()
  likeMock.mockResolvedValue({ data: { data: { ...work, likes: 13 } } })
  copyMock.mockResolvedValue(undefined)
})

describe('WorkCard 竞品全出血长方形卡片', () => {
  it('封面仅保留项目名称、❤点赞、分享，撤除外围白底与作者/浏览/分类/观看', () => {
    const wrapper = mountCard()
    expect(wrapper.find('article').classes()).toContain('aspect-[10/7]')
    expect(wrapper.find('article').classes()).not.toContain('lnk-media-card')
    expect(wrapper.text()).toContain('星海回响')
    expect(wrapper.text()).toContain('12')
    expect(wrapper.find('[data-testid="work-like"] svg').attributes('fill')).toBe('currentColor')
    expect(wrapper.find('[data-testid="work-share"]').exists()).toBe(true)
    // 旧外卡信息全部撤出
    expect(wrapper.text()).not.toContain('墨行者')
    expect(wrapper.text()).not.toContain('浏览')
    expect(wrapper.text()).not.toContain('画布')
    expect(wrapper.text()).not.toContain('短片')
    expect(wrapper.text()).not.toContain('观看')
    expect(wrapper.text()).not.toContain('制作过程')
    expect(wrapper.find('[data-testid="work-cover-actions"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="work-cover-primary"]').exists()).toBe(false)
  })

  it('hover 只淡出常驻三要素（指针设备）且不新增任何浮层；触屏恒显', () => {
    const src = read('WorkCard.vue')
    expect(src).toContain('@media (hover: hover) and (pointer: fine)')
    expect(src).toContain('.work-tile:hover .work-caption')
    expect(src).toContain('opacity: 0')
    expect(src).toContain('pointer-events: none')
    expect(src).not.toContain('group-hover:opacity-100')
    expect(src).not.toContain('group-hover:scale-105')

    const wrapper = mountCard()
    const before = wrapper.find('[data-testid="work-cover-caption"]').html()
    expect(wrapper.find('[data-testid="work-cover-caption"]').classes()).toContain('work-caption')
    // 鼠标进入不往 DOM 里追加任何按钮/浮层
    void wrapper.find('article').trigger('mouseenter')
    expect(wrapper.find('[data-testid="work-cover-caption"]').html()).toBe(before)
    expect(wrapper.findAll('button')).toHaveLength(2)
  })

  it('hover 仅驱动视频自动播放：进入 play、离开 pause 并归零', async () => {
    const videoWork: Work = {
      ...work,
      playbackKind: 'video',
      playbackUrl: 'https://cdn/x.mp4',
    }
    const wrapper = mountCard({ work: videoWork })
    const video = wrapper.find('video')
    expect(video.exists()).toBe(true)
    const play = vi.fn().mockResolvedValue(undefined)
    const pause = vi.fn()
    Object.defineProperty(video.element, 'play', { value: play })
    Object.defineProperty(video.element, 'pause', { value: pause })

    await wrapper.find('article').trigger('mouseenter')
    await flushPromises()
    expect(play).toHaveBeenCalledTimes(1)
    await wrapper.find('article').trigger('mouseleave')
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('点卡片主体进播放页；点❤点赞、点分享复制均阻止冒泡', async () => {
    const wrapper = mountCard()
    await wrapper.find('[data-testid="work-like"]').trigger('click')
    await flushPromises()
    expect(likeMock).toHaveBeenCalledWith('w_1')
    expect(wrapper.text()).toContain('13')
    expect(wrapper.emitted('viewWork')).toBeUndefined()

    await wrapper.find('[data-testid="work-share"]').trigger('click')
    await flushPromises()
    expect(copyMock).toHaveBeenCalledWith(expect.stringContaining('/share/w_1'))
    expect(wrapper.emitted('viewWork')).toBeUndefined()

    await wrapper.find('article').trigger('click')
    expect(wrapper.emitted('viewWork')).toEqual([['w_1']])
  })

  it('PC 发现页与移动端发现页签共用同一 WorkCard（同构）', () => {
    const community = read('../../pages/CommunityPage.vue')
    const mobile = read('../mobile/DiscoverPane.vue')
    expect(community).toContain('@/components/works/WorkCard.vue')
    expect(mobile).toContain('@/components/works/WorkCard.vue')
  })
})
