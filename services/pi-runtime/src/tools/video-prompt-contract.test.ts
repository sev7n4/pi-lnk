import { test } from 'node:test'
import assert from 'node:assert/strict'
import { videoContractReminder, VIDEO_MOTION_CONTRACT_REMINDER, VIDEO_PRESET_QUALITY_REMINDER } from './video-prompt-contract.js'

test('target_type=video → 返回纠偏文本', () => {
	const out = videoContractReminder({ target_type: 'video', prompt: '一只狼' })
	assert.ok(out && out.length > 0)
	// 根治 P2/D6：契约提醒后必须追加「下一步」顺序指引（生产取证第 1 次 set 报节点不存在）
	assert.ok(out.startsWith(VIDEO_MOTION_CONTRACT_REMINDER))
	assert.match(out, /list_video_prompt_presets/)
	assert.match(out, /set_video_prompt_preset/)
	assert.match(out, /apply-sidebar-attachments/)
	assert.match(out, /propose_generation/)
})

test('target_type=image → null（不误触发）', () => {
	assert.equal(videoContractReminder({ target_type: 'image' }), null)
})

test('target_type 缺失/非字符串 → null（形态不符不猜）', () => {
	assert.equal(videoContractReminder({}), null)
	assert.equal(videoContractReminder({ target_type: 42 }), null)
	assert.equal(videoContractReminder(null), null)
})

test('纠偏文本 ≤340 字且含六段式索引与铁律', () => {
	assert.ok(VIDEO_MOTION_CONTRACT_REMINDER.length <= 340)
	assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /运镜/)
	assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /只描述运动|只写运动/)
})

test('纠偏文本明确对象引用段 header、canonical 短标签与 @I1 区分', () => {
	assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /对象引用段/)
	assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /第一行/)
	assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /\(I1\)/)
	assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /@I1/)
})

test('专业模板质量提醒覆盖五类语义风险与权威 label 来源', () => {
	assert.match(VIDEO_PRESET_QUALITY_REMINDER, /list_video_prompt_presets/)
	assert.match(VIDEO_PRESET_QUALITY_REMINDER, /高级感/)
	assert.match(VIDEO_PRESET_QUALITY_REMINDER, /配色/)
	assert.match(VIDEO_PRESET_QUALITY_REMINDER, /静帧外观/)
	assert.match(VIDEO_PRESET_QUALITY_REMINDER, /景深/)
	assert.match(VIDEO_PRESET_QUALITY_REMINDER, /one continuous take/)
})
