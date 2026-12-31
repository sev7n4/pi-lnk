import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createVideoTimelineTools } from './video-timeline.js'

const calls: Array<{ path: string; body: Record<string, unknown> }> = []
/**
 * mock 的是 `NestClient.post` 的**返回值**，也就是服务端响应体的 `data` 字段。
 *
 * ⚠️ 2026-12-08 修复后（内部端点补 `{code:0,message,data}` 包络，data **展平** service 的内层 data）：
 * 真实返回值是 **顶层 nodeId**（与 `upsert_media_node` 等画布工具同构，
 * 也与 `skills/video-timeline-editing/SKILL.md`「返回值 `nodeId` 是草稿节点」一致）。
 * 修复前 mock 的是 `{ok:true, data:{nodeId}}`（nodeId 被多包一层）⇒ 与真实形状不符，
 * 且让工具结果里的 nodeId 落到 `data.nodeId` ⇒ skill 文案契约失配。
 */
let nextPostResult: unknown = { nodeId: 'vt_1', trackCount: 2, estimatedVisualDurationSec: 5 }
const client = {
  post: async (path: string, body: unknown) => {
    calls.push({ path, body: body as Record<string, unknown> })
    return nextPostResult
  },
} as never

const tools = createVideoTimelineTools(client)
const byName = (name: string) => tools.find((t) => t.name === name)!

test('timeline and frame capture tools are registered with expected tiers', () => {
  assert.deepEqual(tools.map((t) => [t.name, t.tier]), [
    ['video_timeline_create', 'write_light'],
    ['video_timeline_edit', 'write_light'],
    ['video_timeline_render', 'gen'],
    ['video_frame_capture', 'write_light'],
  ])
})

test('video_frame_capture forwards mode/playhead and never accepts a raw url', async () => {
  calls.length = 0
  nextPostResult = { ok: true, nodeId: 'vfnode_1', title: '镜头一 · 尾帧', atSec: 2.96, frameIndex: 74, deduped: false }
  const tool = byName('video_frame_capture')
  const res = await tool.execute('id', {
    source_node_id: 'v1', mode: 'last', scope: 'timeline', playhead_sec: 0.6, timeline_node_id: 'vt_1',
  } as never, undefined as never, { sessionId: 's1', userId: 'u1' } as never, undefined as never, undefined as never)
  assert.equal(calls[0]?.path, '/agent/internal/video-timeline/capture-frame')
  assert.deepEqual(calls[0]?.body, {
    sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'last', scope: 'timeline',
    atSec: undefined, playheadSec: 0.6, timelineNodeId: 'vt_1', clipNodeId: undefined,
  })
  const payload = JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>
  assert.equal(payload.ok, true)
  assert.equal(payload.nodeId, 'vfnode_1')
  assert.equal(payload.frameIndex, 74)
})

test('create forwards node ids and never accepts urls', async () => {
  calls.length = 0
  const tool = byName('video_timeline_create')
  const res = await tool.execute('id', { title: '雨夜回家', source_node_ids: ['v1', 'i1'] } as never, undefined as never, {
    sessionId: 's1', userId: 'u1',
  } as never, undefined as never, undefined as never)
  assert.equal(calls[0]?.path, '/agent/internal/video-timeline/create')
  assert.deepEqual(calls[0]?.body, {
    sessionId: 's1', userId: 'u1', title: '雨夜回家', sourceNodeIds: ['v1', 'i1'],
  })
  assert.match((res.content[0] as { text: string }).text, /"ok":true/)
})

/**
 * 契约钉死：nodeId 必须在**顶层**。
 * 依据：`skills/video-timeline-editing/SKILL.md` L17「返回值 `nodeId` 是草稿节点」——
 * 模型按顶层 nodeId 取合成节点；若被 `data` 多包一层，skill 文案与工具结果不一致。
 */
test('create exposes nodeId at top level (skill contract: 返回值 nodeId 是草稿节点)', async () => {
  calls.length = 0
  nextPostResult = { nodeId: 'vt_1', trackCount: 2, estimatedVisualDurationSec: 5 }
  const tool = byName('video_timeline_create')
  const res = await tool.execute('id', { title: '雨夜回家', source_node_ids: ['v1'] } as never, undefined as never, {
    sessionId: 's1', userId: 'u1',
  } as never, undefined as never, undefined as never)
  const payload = JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>
  assert.equal(payload.ok, true)
  assert.equal(payload.nodeId, 'vt_1')
  assert.equal((payload.data as Record<string, unknown> | undefined)?.nodeId, undefined)
})

/**
 * 业务失败必须**照旧可见**（不能被包络吞掉、也不能被展开成 ok:true）。
 * 修复前服务端把业务失败原样抛出 ⇒ runtime 侧报 `empty envelope`（看不出真正原因）；
 * 修复后 data = {ok:false, error} ⇒ 模型看到可据以行动的 error。
 */
test('business failure propagates as ok:false with the real error (not swallowed)', async () => {
  calls.length = 0
  nextPostResult = { ok: false, error: 'timeline_draft_not_found' }
  const tool = byName('video_timeline_edit')
  const res = await tool.execute('id', { node_id: 'vt_x', ops: [{ op: 'remove', node_id: 'v1' }] } as never, undefined as never, {
    sessionId: 's1', userId: 'u1',
  } as never, undefined as never, undefined as never)
  const payload = JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>
  assert.equal(payload.ok, false)
  assert.equal(payload.error, 'timeline_draft_not_found')
})

test('edit forwards ops and save marker', async () => {
  calls.length = 0
  const tool = byName('video_timeline_edit')
  await tool.execute('id', { node_id: 'vt_1', ops: [{ op: 'request_render' }], save: true } as never, undefined as never, {
    sessionId: 's1', userId: 'u1',
  } as never, undefined as never, undefined as never)
  assert.deepEqual(calls[0]?.body, {
    sessionId: 's1', userId: 'u1', nodeId: 'vt_1', ops: [{ op: 'request_render' }], save: true,
  })
})

test('render carries no self-reported confirmation field', async () => {
  calls.length = 0
  const tool = byName('video_timeline_render')
  await tool.execute('id', { node_id: 'vt_1' } as never, undefined as never, {
    sessionId: 's1', userId: 'u1',
  } as never, undefined as never, undefined as never)
  assert.deepEqual(calls[0]?.body, { sessionId: 's1', userId: 'u1', nodeId: 'vt_1' })
})
