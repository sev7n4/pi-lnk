import { describe, expect, it } from 'vitest'
import { buildRepairOptions, repairActionsForStep, REPAIR_ACTIONS } from './deliveryRepair'
import type { DeliveryExecutionStepKey } from './deliveryExecution'

/**
 * ⭐⭐ **S-15：交回选项必须与失败步对齐**（2026-12-12 生产取证）。
 *
 * 缺陷形态（修复前）：`buildRepairOptions` 对**所有**非 generate 步都塞 `retry_render`
 * ⇒ timeline 失败的交回卡片给出「重试渲染」⇒ **选项与执行器真能做的动作错配**
 * ⇒ 用户点了没反应（= A2-3 要消灭的「悬挂」形态）。
 *
 * ⚠️ **本文件此前零覆盖**：`buildRepairOptions` 在全仓只有 3 个调用点、**没有任何单测**
 * ⇒ 缺陷在测试盲区里活着（S-15 被生产取证抓到，不是被测试抓到的）。
 *
 * 判据口径：**逐字段写死**「哪一步 ⇒ 哪些 kind」，且断言**不含**别的步的动作
 * （只断言「包含」会被「全量塞所有动作」的变异逃过）。
 */
const STEP_KEYS: DeliveryExecutionStepKey[] = ['generate', 'timeline', 'trim', 'render']

describe('S-15 · 交回选项与失败步对齐', () => {
	it('timeline 失败 ⇒ 给「重试创建时间线草稿 / 重试导出参数写回」，**不给**「重试渲染」', () => {
		const options = buildRepairOptions('timeline', { fallbackMaterialAvailable: false })
		const kinds = options.map((o) => o.kind)
		expect(kinds).toContain('retry_timeline_create')
		expect(kinds).toContain('retry_export_writeback')
		expect(kinds, 'timeline 失败不得给出重试渲染').not.toContain('retry_render')
		expect(kinds, 'timeline 失败不得给出重试裁剪').not.toContain('retry_trim')
	})

	it('trim 失败 ⇒ 只给「重试裁剪」（+ 跨步付费项），不给渲染/时间线动作', () => {
		const kinds = buildRepairOptions('trim', { fallbackMaterialAvailable: false }).map((o) => o.kind)
		expect(kinds).toContain('retry_trim')
		expect(kinds).not.toContain('retry_render')
		expect(kinds).not.toContain('retry_timeline_create')
		expect(kinds).not.toContain('retry_export_writeback')
	})

	it('render 失败 ⇒ 给「重试渲染」，不给时间线/裁剪动作', () => {
		const kinds = buildRepairOptions('render', { fallbackMaterialAvailable: false }).map((o) => o.kind)
		expect(kinds).toContain('retry_render')
		expect(kinds).not.toContain('retry_timeline_create')
		expect(kinds).not.toContain('retry_export_writeback')
		expect(kinds).not.toContain('retry_trim')
	})

	it('generate 失败 ⇒ 只给付费的「重试生成」（自动路径对它零能力）', () => {
		const options = buildRepairOptions('generate', { fallbackMaterialAvailable: false })
		const kinds = options.map((o) => o.kind)
		expect(kinds).toEqual(['resubmit_generate'])
		expect(options[0]!.addsPayment, '付费项必须如实标注').toBe(true)
	})

	it('本步候选必须与 repairActionsForStep 同源（同一份动作清单）', () => {
		for (const step of STEP_KEYS) {
			const stepKinds = repairActionsForStep(step)
				.filter((a) => a.kind !== 'resubmit_generate')
				.map((a) => a.kind)
			const optionKinds = buildRepairOptions(step, { fallbackMaterialAvailable: false })
				.map((o) => o.kind)
				.filter((k) => k !== 'resubmit_generate')
			expect(optionKinds, `${step} 的选项必须来自该步的动作清单`).toEqual(stepKinds)
		}
	})

	it('D-2 内容降级：仅当画布有其它可用素材时出现（改变交付语义 ⇒ 只能交回点选）', () => {
		const withMaterial = buildRepairOptions('render', { fallbackMaterialAvailable: true }).map((o) => o.kind)
		const without = buildRepairOptions('render', { fallbackMaterialAvailable: false }).map((o) => o.kind)
		expect(withMaterial).toContain('degrade_content')
		expect(without).not.toContain('degrade_content')
	})

	it('付费项「重试生成」恒在（跨步出路），且 addsPayment 如实为 true', () => {
		for (const step of STEP_KEYS) {
			const options = buildRepairOptions(step, { fallbackMaterialAvailable: false })
			const paid = options.filter((o) => o.addsPayment)
			expect(paid.map((o) => o.kind), `${step} 的付费项`).toEqual(['resubmit_generate'])
		}
	})

	it('交回件永不为空（空交回 ⇒ 用户无从下手）', () => {
		for (const step of STEP_KEYS) {
			for (const fallbackMaterialAvailable of [false, true]) {
				expect(
					buildRepairOptions(step, { fallbackMaterialAvailable }).length,
					`${step}/${fallbackMaterialAvailable}`,
				).toBeGreaterThan(0)
			}
		}
	})

	it('每个选项的代价标注字段必须齐全（交回契约 §5.5）', () => {
		for (const step of STEP_KEYS) {
			for (const o of buildRepairOptions(step, { fallbackMaterialAvailable: true })) {
				expect(o.label, `${step}/${o.kind} label`).toBeTruthy()
				expect(o.estimatedDuration, `${step}/${o.kind} estimatedDuration`).toBeTruthy()
				expect(o.expectedArtifact, `${step}/${o.kind} expectedArtifact`).toBeTruthy()
				expect(o.reusePath, `${step}/${o.kind} reusePath`).toBeTruthy()
				expect(typeof o.addsPayment).toBe('boolean')
			}
		}
	})

	it('选项 kind 必须都在 REPAIR_ACTIONS 登记（禁自造动作）', () => {
		const registered = new Set(REPAIR_ACTIONS.map((a) => a.kind))
		for (const step of STEP_KEYS) {
			for (const o of buildRepairOptions(step, { fallbackMaterialAvailable: true })) {
				expect(registered.has(o.kind), `${step}/${o.kind} 必须已登记`).toBe(true)
			}
		}
	})
})
