import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'

/** reactive 才能真实模拟 store 的 ref<previewTarget> ⇒ computed/watch 会随赋值更新 */
const editor = reactive({
  previewTarget: null as null | Record<string, unknown>,
  closeMediaPreview: vi.fn(),
  openImageEditor: vi.fn(),
})
vi.mock('@/stores/canvasEditor', () => ({
  useCanvasEditorStore: () => editor,
}))
vi.mock('@/composables/useMediaInspector', () => ({ useMediaInspector: () => ({ openInspector: vi.fn() }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: {} }) }))

import MediaPreviewOverlay from './MediaPreviewOverlay.vue'

/**
 * 组件用 Teleport 挂到 body：任一用例中途失败未 unmount，残留 DOM 会污染下一个用例
 * （实测：残留的图片灯箱让「视频不给 1:1」误判为存在 1:1 按钮）。每个用例后清空。
 */
afterEach(() => {
  document.body.innerHTML = ''
})

function previewButtons(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
}

describe('MediaPreviewOverlay hub actions', () => {
  it('hides edit/save without nodeId', async () => {
    editor.previewTarget = { url: 'https://cdn/a.png', kind: 'image' }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()
    expect(document.body.textContent).not.toContain('编辑')
    expect(document.body.textContent).not.toContain('存入资产库')
    wrapper.unmount()
  })

  it('edit button closes preview and opens editor with nodeId', async () => {
    editor.previewTarget = { url: 'https://cdn/a.png', kind: 'image', nodeId: 'n1' }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()
    const editBtn = previewButtons().find((b) => (b.textContent ?? '').trim() === '编辑')
    expect(editBtn).toBeTruthy()
    editBtn!.click()
    expect(editor.closeMediaPreview).toHaveBeenCalled()
    expect(editor.openImageEditor).toHaveBeenCalledWith({ nodeId: 'n1', url: 'https://cdn/a.png' })
    wrapper.unmount()
  })
})

/**
 * 灯箱微调（2026-10-08）：默认「适应窗口」，可切「1:1 原始尺寸」——
 * 看抠图边缘 / 文字细节时不被缩放糊掉；图片双击同样可切。
 */
describe('MediaPreviewOverlay 原始尺寸切换', () => {
  function mediaEl(): HTMLElement {
    const el = document.body.querySelector('.preview-media')
    expect(el, '找不到媒体主体').toBeTruthy()
    return el as HTMLElement
  }

  function maskEl(): HTMLElement {
    const el = document.body.querySelector('.media-preview-mask')
    expect(el, '找不到遮罩层').toBeTruthy()
    return el as HTMLElement
  }

  /** Teleport 到 body 后 `wrapper.find` 找不到节点，只能在 document 上派发事件。 */
  async function dblclickMedia(wrapper: ReturnType<typeof mount>): Promise<void> {
    mediaEl().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await wrapper.vm.$nextTick()
  }

  it('默认适应窗口，点 1:1 后媒体与遮罩都进入 is-actual，再点回适应', async () => {
    editor.previewTarget = { url: 'https://cdn/a.png', kind: 'image', nodeId: 'n1' }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()

    expect(mediaEl().classList.contains('is-actual')).toBe(false)

    const toActual = previewButtons().find((b) => (b.textContent ?? '').trim() === '1:1')
    expect(toActual, '缺少 1:1 按钮').toBeTruthy()
    toActual!.click()
    await wrapper.vm.$nextTick()

    expect(mediaEl().classList.contains('is-actual')).toBe(true)
    expect(maskEl().classList.contains('is-actual')).toBe(true)

    const backToFit = previewButtons().find((b) => (b.textContent ?? '').trim() === '适应')
    expect(backToFit, '切到 1:1 后按钮文案应变成「适应」').toBeTruthy()
    backToFit!.click()
    await wrapper.vm.$nextTick()

    expect(mediaEl().classList.contains('is-actual')).toBe(false)
    wrapper.unmount()
  })

  it('双击图片也能来回切换原始尺寸', async () => {
    editor.previewTarget = { url: 'https://cdn/a.png', kind: 'image' }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()

    await dblclickMedia(wrapper)
    expect(mediaEl().classList.contains('is-actual')).toBe(true)

    await dblclickMedia(wrapper)
    expect(mediaEl().classList.contains('is-actual')).toBe(false)
    wrapper.unmount()
  })

  it('视频不给 1:1 切换（只对图片有意义）', async () => {
    editor.previewTarget = { url: 'https://cdn/v.mp4', kind: 'video', nodeId: 'n1' }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()

    const labels = previewButtons().map((b) => (b.textContent ?? '').trim())
    expect(labels).not.toContain('1:1')
    wrapper.unmount()
  })
})

/**
 * 灯箱减法（2026-10-12 用户口径）：底部 prompt/label 文本条删除——
 * 长提示词横在画面底部污染视觉；prompt 统一走「更多信息」抽屉查看。
 */
describe('MediaPreviewOverlay 底部提示词条删除', () => {
  it('有 label 的预览不再渲染底部文本条', async () => {
    editor.previewTarget = {
      url: 'https://cdn/a.png',
      kind: 'image',
      nodeId: 'n1',
      label: '皮克斯3D动画风格，一只睿智的老狐狸，橙色皮毛带有白色腹部',
    }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()
    expect(document.body.textContent).not.toContain('皮克斯3D动画风格')
    expect(document.body.querySelector('p.absolute.bottom-4'), '底部提示词条不得复活').toBeNull()
    wrapper.unmount()
  })
})

/**
 * PC 灯箱视频加载期尺寸兜底（2026-12-26）：
 * <video> 在 loadedmetadata 前没有固有宽高 ⇒ 浏览器按默认 300×150 渲染成居中的小黑框。
 * 加载态必须给显式容器比例，且加载失败要显式报出，不能静默停在 0:00 转圈。
 */
describe('MediaPreviewOverlay 视频加载态与失败反馈', () => {
  function videoEl(): HTMLVideoElement {
    const el = document.body.querySelector<HTMLVideoElement>('video.preview-video')
    expect(el, '找不到灯箱视频主体').toBeTruthy()
    return el!
  }

  function mountVideo() {
    editor.previewTarget = { url: 'https://cdn/v.mp4', kind: 'video', nodeId: 'n1' }
    return mount(MediaPreviewOverlay, { attachTo: document.body })
  }

  it('元数据到达前用显式 16:9 兜底，不塌缩为浏览器默认 300×150', async () => {
    const wrapper = mountVideo()
    await wrapper.vm.$nextTick()

    expect(videoEl().classList.contains('is-loading')).toBe(true)
    const css = await import('./MediaPreviewOverlay.vue?raw')
    const loadingRule = css.default.match(/\.preview-video\.is-loading\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(loadingRule).toMatch(/aspect-ratio\s*:/)
    expect(loadingRule).toMatch(/width\s*:/)
    wrapper.unmount()
  })

  it('loadedmetadata 后交还视频固有比例，不销毁视频元素', async () => {
    const wrapper = mountVideo()
    await wrapper.vm.$nextTick()

    const video = videoEl()
    video.dispatchEvent(new Event('loadedmetadata'))
    await wrapper.vm.$nextTick()

    expect(document.body.contains(video)).toBe(true)
    expect(video.classList.contains('is-loading')).toBe(false)
    wrapper.unmount()
  })

  it('加载失败时显式提示，而不是静默停在转圈', async () => {
    const wrapper = mountVideo()
    await wrapper.vm.$nextTick()

    videoEl().dispatchEvent(new Event('error'))
    await wrapper.vm.$nextTick()

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('视频加载失败')
    wrapper.unmount()
  })

  it('切换预览目标后加载态与失败提示重置', async () => {
    const wrapper = mountVideo()
    await wrapper.vm.$nextTick()

    videoEl().dispatchEvent(new Event('error'))
    await wrapper.vm.$nextTick()
    expect(document.body.querySelector('[role="alert"]')).toBeTruthy()

    editor.previewTarget = { url: 'https://cdn/v2.mp4', kind: 'video', nodeId: 'n2' }
    await wrapper.vm.$nextTick()

    expect(document.body.querySelector('[role="alert"]')).toBeNull()
    expect(videoEl().classList.contains('is-loading')).toBe(true)
    wrapper.unmount()
  })

  it('视频加载态与失败态都不误渲染音频卡片', async () => {
    const wrapper = mountVideo()
    await wrapper.vm.$nextTick()
    expect(document.body.querySelector('.preview-audio-card')).toBeNull()

    videoEl().dispatchEvent(new Event('error'))
    await wrapper.vm.$nextTick()
    expect(document.body.querySelector('.preview-audio-card')).toBeNull()
    wrapper.unmount()
  })

  it('音频预览仍正常渲染音频卡片', async () => {
    editor.previewTarget = { url: 'https://cdn/a.mp3', kind: 'audio', nodeId: 'n1' }
    const wrapper = mount(MediaPreviewOverlay, { attachTo: document.body })
    await wrapper.vm.$nextTick()

    expect(document.body.querySelector('.preview-audio-card audio')).toBeTruthy()
    expect(document.body.querySelector('video.preview-video')).toBeNull()
    wrapper.unmount()
  })
})
