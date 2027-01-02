import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ProjectCoverPicker from './ProjectCoverPicker.vue'

const { findOne, uploadCover } = vi.hoisted(() => ({
  findOne: vi.fn(),
  uploadCover: vi.fn(),
}))

vi.mock('@/services/sessions-api', () => ({ sessionsApi: { findOne } }))
vi.mock('@/services/canvas-api', () => ({ canvasApi: { uploadCover } }))

const dialogStub = {
  props: ['modelValue', 'title'],
  template: '<div><slot /><slot name="footer" /></div>',
}

describe('ProjectCoverPicker · 上传本地图片（U-3）', () => {
  it('上传成功后以返回的 coverNodeId 发射 pick', async () => {
    findOne.mockResolvedValue({ data: { data: { canvasData: { nodes: [] } } } })
    uploadCover.mockResolvedValue({
      data: { data: { coverUrl: '/api/uploads/u1/c.png', coverNodeId: 'cover_123', pinnedCoverNodeId: 'cover_123' } },
    })
    const wrapper = mount(ProjectCoverPicker, {
      props: { sessionId: 's1' },
      global: { stubs: { 'el-dialog': dialogStub } },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="project-cover-upload"]').text()).toContain('上传本地图片')
    const input = wrapper.find('[data-testid="project-cover-upload-input"]')
    expect(input.attributes('accept')).toBe('image/png,image/jpeg,image/webp,image/gif')

    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'cover.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()

    expect(uploadCover).toHaveBeenCalledWith('s1', file)
    expect(wrapper.emitted('pick')?.[0]).toEqual(['cover_123'])
  })

  it('上传失败展示内联错误且不发射 pick', async () => {
    findOne.mockResolvedValue({ data: { data: { canvasData: { nodes: [] } } } })
    uploadCover.mockRejectedValue(new Error('bad image'))
    const wrapper = mount(ProjectCoverPicker, {
      props: { sessionId: 's1' },
      global: { stubs: { 'el-dialog': dialogStub } },
    })
    await flushPromises()

    const input = wrapper.find('[data-testid="project-cover-upload-input"]')
    const file = new File([new Uint8Array([0x00])], 'bad.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()

    expect(wrapper.find('[data-testid="project-cover-upload-error"]').text()).toContain('上传封面失败')
    expect(wrapper.emitted('pick')).toBeFalsy()
  })
})
