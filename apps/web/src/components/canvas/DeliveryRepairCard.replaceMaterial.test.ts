import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DeliveryRepairCard from './DeliveryRepairCard.vue'
import type { RepairHandoff, RepairOption } from '@lnkpi/shared'

/**
 * G-1b · 修复项卡片「替换素材」区块判据（真渲染）。
 *
 * ⭐⭐ **本判据锁住的是「用户点了有没有反应」**：
 * - 选了文件 ⇒ 必须**真的**上传并调替换端点（点了不能没反应）；
 * - 失败时必须给出**精确**原因（不能一律「操作失败」）；
 * - 文件类型不匹配 ⇒ **不发请求**（服务端按源节点类型落素材 ⇒ 错配会静默存错）；
 * - 服务端没声明可替换节点 ⇒ **不渲染入口**（不给点了没反应的按钮）。
 */

const rearm = vi.fn()
const replaceMaterial = vi.fn()
vi.mock('@/services/canvas-api', () => ({
	canvasApi: {
		rearmDeliveryExecution: (...args: unknown[]) => rearm(...args),
		replaceDeliveryMaterial: (...args: unknown[]) => replaceMaterial(...args),
	},
}))

const upload = vi.fn()
vi.mock('@/services/upload-api', () => ({
	uploadApi: {
		upload: (...args: unknown[]) => upload(...args),
	},
}))

const zeroCost: RepairOption = {
	kind: 'retry_render',
	label: '重试渲染',
	addsPayment: false,
	estimatedDuration: '秒级',
	expectedArtifact: '成片 mp4',
	reusePath: '执行器内部',
}

const handoff: RepairHandoff = {
	stepKey: 'render',
	stepStatus: 'failed',
	failureReason: '渲染失败:draft1',
	errorCode: 'unknown',
	repairOptions: [zeroCost],
	autoTried: [],
	replaceableNodeIds: ['src1'],
}

const replaceableNodes = [{ id: 'src1', title: '镜头1', kind: 'video' as const }]

function mountCard(props: Record<string, unknown> = {}) {
	return mount(DeliveryRepairCard, {
		props: {
			sessionId: 's1',
			nodeId: 'plan1',
			handoff,
			options: [zeroCost],
			replaceableNodes,
			...props,
		},
		attachTo: document.body,
	})
}

/** 给文件输入塞一个真实 File（⛔ 不用 `setValue`：VTU 对 file input 支持不稳）。 */
async function pickFile(wrapper: ReturnType<typeof mountCard>, selector: string, file: File) {
	const input = wrapper.find(selector)
	const el = input.element as HTMLInputElement
	Object.defineProperty(el, 'files', { value: [file], configurable: true })
	await input.trigger('change')
}

beforeEach(() => {
	rearm.mockReset()
	replaceMaterial.mockReset()
	upload.mockReset()
})
afterEach(() => {
	document.body.innerHTML = ''
})

describe('G-1b · DeliveryRepairCard 替换素材区块', () => {
	it('AC-D29-a · 服务端声明了可替换节点 ⇒ 渲染区块 + 文件输入的 accept 与节点类型一致', () => {
		const w = mountCard()
		expect(document.body.querySelector('[data-test="delivery-repair-replace"]')).not.toBeNull()
		const input = document.body.querySelector(
			'[data-test="delivery-repair-replace-input-src1"]',
		) as HTMLInputElement
		expect(input).not.toBeNull()
		expect(input.accept).toBe('video/*')
		expect(document.body.querySelector('[data-test="delivery-repair-replace-src1"]')?.textContent).toContain(
			'镜头1',
		)
		w.unmount()
	})

	it('AC-D29-b · ⭐ 服务端未声明可替换节点 ⇒ **不渲染**该区块（不给点了没反应的入口）', () => {
		const w = mountCard({ replaceableNodes: [] })
		expect(document.body.querySelector('[data-test="delivery-repair-replace"]')).toBeNull()
		w.unmount()
	})

	it('AC-D29-c · ⭐ 选文件 ⇒ 真的上传 + 真的调替换端点（点了不能没反应）', async () => {
		upload.mockResolvedValue({ url: '/api/uploads/u1/new.mp4' })
		replaceMaterial.mockResolvedValue({ data: { data: { execution: {} } } })
		const w = mountCard()

		await pickFile(
			w,
			'[data-test="delivery-repair-replace-input-src1"]',
			new File(['x'], 'new.mp4', { type: 'video/mp4' }),
		)

		await vi.waitFor(() => expect(replaceMaterial).toHaveBeenCalledTimes(1))
		expect(upload).toHaveBeenCalledTimes(1)
		expect(replaceMaterial).toHaveBeenCalledWith('s1', 'plan1', 'src1', '/api/uploads/u1/new.mp4')
		await vi.waitFor(() => expect(w.emitted('done')?.[0]).toEqual(['replace_material']))
		w.unmount()
	})

	it('AC-D29-d · ⛔ 文件类型与源节点类型不符 ⇒ 不发任何请求 + 精确提示', async () => {
		const w = mountCard()

		await pickFile(
			w,
			'[data-test="delivery-repair-replace-input-src1"]',
			new File(['x'], 'a.png', { type: 'image/png' }),
		)

		await vi.waitFor(() =>
			expect(document.body.querySelector('[data-test="delivery-repair-error"]')?.textContent).toContain(
				'视频',
			),
		)
		expect(upload).not.toHaveBeenCalled()
		expect(replaceMaterial).not.toHaveBeenCalled()
		w.unmount()
	})

	it('AC-D29-e · ⭐ 替换失败 ⇒ 展示**精确**原因（不是「操作失败」）', async () => {
		upload.mockResolvedValue({ url: '/api/uploads/u1/new.mp4' })
		replaceMaterial.mockRejectedValue({
			response: { data: { code: 0, message: 'x', data: { reason: 'material_write_skipped' } } },
		})
		const w = mountCard()

		await pickFile(
			w,
			'[data-test="delivery-repair-replace-input-src1"]',
			new File(['x'], 'new.mp4', { type: 'video/mp4' }),
		)

		await vi.waitFor(() =>
			expect(document.body.querySelector('[data-test="delivery-repair-error"]')?.textContent).toContain(
				'暂存',
			),
		)
		expect(w.emitted('failed')?.[0]).toEqual(['material_write_skipped'])
		w.unmount()
	})

	it('AC-D29-f · ⛔ 上传失败 ⇒ 不调替换端点（不得拿空地址去改画布）', async () => {
		upload.mockRejectedValue(new Error('上传失败'))
		const w = mountCard()

		await pickFile(
			w,
			'[data-test="delivery-repair-replace-input-src1"]',
			new File(['x'], 'new.mp4', { type: 'video/mp4' }),
		)

		await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1))
		expect(replaceMaterial).not.toHaveBeenCalled()
		w.unmount()
	})
})
