import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Work } from '@lnkpi/shared'
import SharePage from './SharePage.vue'
import AppSlider from '@/components/ui/AppSlider.vue'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(HERE, rel), 'utf8')

const { getMock, likeMock, copyMock, pushMock, backMock, openLoginMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  likeMock: vi.fn(),
  copyMock: vi.fn(),
  pushMock: vi.fn(),
  backMock: vi.fn(),
  openLoginMock: vi.fn(),
}))

vi.mock('@/services/works-api', () => ({ worksApi: { get: getMock, like: likeMock } }))
vi.mock('@/utils/copyToClipboard', () => ({ copyTextToClipboard: copyMock }))
vi.mock('element-plus', () => ({ ElMessage: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ isLoggedIn: true, openLogin: openLoginMock }),
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'w_1' } }),
  useRouter: () => ({ push: pushMock, back: backMock }),
}))

const work: Work = {
  id: 'w_1',
  title: '炽翎',
  coverUrl: 'https://cdn/cover.jpg',
  playbackUrl: 'https://cdn/video.mp4',
  playbackKind: 'video',
  type: 'shortfilm',
  authorId: 'u_1',
  authorName: '包包',
  sessionId: 'sess_1',
  likes: 125,
  views: 900,
  createdAt: '2026-05-07T00:00:00.000Z',
}

async function mountPage(overrides: Partial<Work> = {}) {
  getMock.mockResolvedValue({ data: { data: { ...work, ...overrides } } })
  const wrapper = mount(SharePage)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  getMock.mockReset()
  likeMock.mockReset()
  copyMock.mockReset()
  pushMock.mockReset()
  backMock.mockReset()
  likeMock.mockResolvedValue({ data: { data: { ...work, likes: 126 } } })
  copyMock.mockResolvedValue(undefined)
})

describe('SharePage 沉浸式作品播放页（参考图 3，排除付费按钮）', () => {
  it('加载作品并呈现播放器 + 控制栏 + 信息条', async () => {
    const wrapper = await mountPage()
    expect(getMock).toHaveBeenCalledWith('w_1')
    expect(wrapper.find('h1').text()).toBe('《炽翎》')
    expect(wrapper.text()).toContain('@包包')
    expect(wrapper.text()).toContain('2026-05-07')
    expect(wrapper.find('video').exists()).toBe(true)
    expect(wrapper.findComponent(AppSlider).exists()).toBe(true)
    expect(wrapper.find('input[type="range"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('1x')
    expect(wrapper.find('[aria-label="循环播放"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="静音"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="全屏"]').exists()).toBe(true)
  })

  it('动作胶囊含立即观看 / 查看制作过程 / ❤点赞 / 分享，不含红框付费能量按钮', async () => {
    const wrapper = await mountPage()
    const actions = wrapper.find('.meta-actions').text()
    expect(actions).toContain('立即观看')
    expect(actions).toContain('查看制作过程')
    expect(actions).toContain('125')
    expect(wrapper.find('[aria-label="分享作品"]').exists()).toBe(true)
    expect(actions).not.toContain('$')
    expect(actions).not.toContain('⚡')
    // 无 sessionId 时不渲染制作过程入口（不出现点了没反应的按钮）
    const withoutSession = await mountPage({ sessionId: undefined })
    expect(withoutSession.find('.meta-actions').text()).not.toContain('查看制作过程')
  })

  it('点赞调用 worksApi.like 且单次会话防重入；分享复制链接', async () => {
    const wrapper = await mountPage()
    const likeBtn = wrapper.find('[aria-label="点赞 炽翎"]')
    await likeBtn.trigger('click')
    await flushPromises()
    expect(likeMock).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('126')
    await likeBtn.trigger('click')
    expect(likeMock).toHaveBeenCalledTimes(1)

    await wrapper.find('[aria-label="分享作品"]').trigger('click')
    await flushPromises()
    expect(copyMock).toHaveBeenCalled()
  })

  it('制作过程 / 作者入口路由与原契约一致', async () => {
    const wrapper = await mountPage()
    const processBtn = wrapper.findAll('button').find((b) => b.text().includes('查看制作过程'))!
    await processBtn.trigger('click')
    expect(pushMock).toHaveBeenCalledWith('/share/w_1/process')
    await wrapper.find('.author-btn').trigger('click')
    expect(pushMock).toHaveBeenCalledWith('/creator/u_1')
  })

  it('移动端 iOS 安全区与 44px 触控目标、App.vue 沉浸白名单接线', async () => {
    const css = read('SharePage.vue')
    expect(css).toContain('env(safe-area-inset-top')
    expect(css).toContain('env(safe-area-inset-bottom')
    expect(css).toContain('@media (max-width: 767px)')
    expect(css).toContain('var(--lnk-touch-target)')
    expect(read('../App.vue')).toContain("route.name === 'share'")
  })
})
