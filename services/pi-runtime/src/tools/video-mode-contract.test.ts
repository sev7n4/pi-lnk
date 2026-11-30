import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('set_node_generation_params exposes all four video modes', () => {
	const source = readFileSync(new URL('./canvas-write.ts', import.meta.url), 'utf8')
	for (const mode of [
		'text_to_video',
		'image_to_video',
		'first_last_frame',
		'reference_to_video',
	]) {
		assert.ok(source.includes(mode), `missing video mode: ${mode}`)
	}
})
