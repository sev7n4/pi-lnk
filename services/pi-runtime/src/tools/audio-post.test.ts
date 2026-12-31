import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAudioPostTools } from './audio-post.js'

const calls: Array<{ path: string; body: Record<string, unknown> }> = []
let nextPostResult: unknown = { status: 'generating', async: true }

const client = {
	post: async (path: string, body: unknown) => {
		calls.push({ path, body: body as Record<string, unknown> })
		return nextPostResult
	},
} as never

const tools = createAudioPostTools(client)
const byName = (name: string) => tools.find((t) => t.name === name)!
const ctx = { sessionId: 's1', userId: 'u1' }

test('registers two narrow gen tools (separate_audio_tracks / dub_video), not a god-tool', () => {
	assert.deepEqual(tools.map((t) => [t.name, t.tier]), [
		['separate_audio_tracks', 'gen'],
		['dub_video', 'gen'],
	])
	// 两个工具都要求确认锚点 node_id + 源资产 source_node_id（禁止只给 URL 裸生成）
	for (const t of tools) {
		const props = (t.parameters as { properties?: Record<string, unknown> }).properties ?? {}
		assert.ok(props.node_id, `${t.name} 缺 node_id`)
		assert.ok(props.source_node_id, `${t.name} 缺 source_node_id`)
	}
})

test('separate_audio_tracks forwards camelCase body and snake→camel params', async () => {
	calls.length = 0
	nextPostResult = { status: 'generating', async: true }
	const tool = byName('separate_audio_tracks')
	const res = await tool.execute(
		'id',
		{
			node_id: 'anchor-1',
			source_node_id: 'audio-1',
			prompt: '拆出人声/伴奏',
			output_format: 'wav',
			sample_rate: 44100,
		} as never,
		undefined as never,
		ctx as never,
		undefined as never,
		undefined as never,
	)
	assert.equal(calls[0]?.path, '/agent/internal/start-audio-transform')
	assert.deepEqual(calls[0]?.body, {
		sessionId: 's1',
		userId: 'u1',
		nodeId: 'anchor-1',
		taskType: 'separate_audio',
		sourceNodeId: 'audio-1',
		prompt: '拆出人声/伴奏',
		outputFormat: 'wav',
		sampleRate: 44100,
	})
	const payload = JSON.parse((res.content[0] as { text: string }).text) as {
		ok: boolean
		data: Record<string, unknown>
	}
	assert.equal(payload.ok, true)
	assert.equal(payload.data.status, 'generating')
})

test('dub_video forwards target language and optional dubbing config; never sends prompt', async () => {
	calls.length = 0
	const tool = byName('dub_video')
	await tool.execute(
		'id',
		{
			node_id: 'anchor-2',
			source_node_id: 'video-1',
			target_language: 'en',
			glossary: [{ source: '画布', target: 'canvas' }],
			dialogue_enhancement: 'high',
			loudness_mode: 'adaptive',
			include_video: false,
			output_format: 'mp3',
		} as never,
		undefined as never,
		ctx as never,
		undefined as never,
		undefined as never,
	)
	const body = calls[0]?.body ?? {}
	assert.equal(body.taskType, 'dubbing_video')
	assert.equal(body.sourceNodeId, 'video-1')
	assert.equal(body.targetLanguage, 'en')
	assert.deepEqual(body.glossary, [{ source: '画布', target: 'canvas' }])
	assert.equal(body.dialogueEnhancement, 'high')
	assert.equal(body.loudnessMode, 'adaptive')
	assert.equal(body.includeVideo, false)
	// 翻配禁止 prompt
	assert.equal('prompt' in body, false)
})

test('dub_video maps custom_subtitle_url → customSubtitleUrl', async () => {
	calls.length = 0
	const tool = byName('dub_video')
	await tool.execute(
		'id',
		{
			node_id: 'a',
			source_node_id: 'v',
			target_language: 'ja',
			custom_subtitle_url: 'https://x/s.srt',
		} as never,
		undefined as never,
		ctx as never,
		undefined as never,
		undefined as never,
	)
	assert.equal(calls[0]?.body.customSubtitleUrl, 'https://x/s.srt')
	assert.equal('custom_subtitle_url' in (calls[0]?.body ?? {}), false)
})
