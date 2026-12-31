import { Type } from 'typebox'
import type { LnkpiTool, LnkpiToolContext } from './types.js'
import type { NestClient } from './nest-client.js'

type Result = { content: Array<{ type: 'text'; text: string }>; details: undefined }

function result(payload: unknown): Result {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], details: undefined }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function createVideoTimelineTools(client: NestClient): LnkpiTool[] {
  return [
    {
      tier: 'write_light',
      name: "video_timeline_create",
      label: '创建视频时间线',
      description:
        'Create a video timeline draft from existing canvas image/video/audio node ids. Does NOT render. Use when the user wants to assemble shots, mix images with video, or cut a short film.',
      summary: '把画布素材节点编成时间线草稿（不渲染）',
      parameters: Type.Object({
        title: Type.String({ description: 'Draft node title' }),
        source_node_ids: Type.Array(Type.String(), { description: 'Canvas node ids, in visual order' }),
      }),
      execute: async (
        _id,
        p: { title: string; source_node_ids: string[] },
        _u,
        tc: LnkpiToolContext,
      ): Promise<Result> => {
        try {
          const data = await client.post('/agent/internal/video-timeline/create', {
            sessionId: tc.sessionId,
            userId: tc.userId,
            title: p.title,
            sourceNodeIds: p.source_node_ids,
          })
          return result({ ok: true, ...(data as object) })
        } catch (err) {
          return result({ ok: false, error: message(err) })
        }
      },
    },
    {
      tier: 'write_light',
      name: "video_timeline_edit",
      label: '编辑视频时间线',
      description:
        'Edit a timeline draft: add/trim/reorder/remove clips, set audio start/volume, export settings, or request_render. Saving never starts rendering.',
      summary: '编辑时间线片段与导出设置',
      parameters: Type.Object({
        node_id: Type.String(),
        ops: Type.Array(
          Type.Object(
            {
              op: Type.String(),
              node_id: Type.Optional(Type.String()),
              at: Type.Optional(Type.Number()),
            },
            { additionalProperties: true },
          ),
        ),
        save: Type.Optional(Type.Boolean()),
      }),
      execute: async (
        _id,
        p: { node_id: string; ops: unknown[]; save?: boolean },
        _u,
        tc: LnkpiToolContext,
      ): Promise<Result> => {
        try {
          const data = await client.post('/agent/internal/video-timeline/edit', {
            sessionId: tc.sessionId,
            userId: tc.userId,
            nodeId: p.node_id,
            ops: p.ops,
            save: p.save,
          })
          return result({ ok: true, ...(data as object) })
        } catch (err) {
          return result({ ok: false, error: message(err) })
        }
      },
    },
    {
      tier: 'gen',
      name: "video_timeline_render",
      label: '渲染视频时间线',
      description:
        'Render a confirmed timeline draft into a final video node. Requires the draft to be in user-confirmed pending_confirm state; never call without user approval.',
      summary: '按已确认时间线渲染成片',
      parameters: Type.Object({ node_id: Type.String() }),
      execute: async (
        _id,
        p: { node_id: string },
        _u,
        tc: LnkpiToolContext,
      ): Promise<Result> => {
        try {
          const data = await client.post('/agent/internal/video-timeline/render', {
            sessionId: tc.sessionId,
            userId: tc.userId,
            nodeId: p.node_id,
          })
          return result({ ok: true, ...(data as object) })
        } catch (err) {
          return result({ ok: false, error: message(err) })
        }
      },
    },
    {
      tier: 'write_light',
      name: "video_frame_capture",
      label: '截取视频帧',
      description:
        'Deterministically extract one frame (first / last / current / at) from an existing canvas video node using server-side FFmpeg, and persist it as a new image node with frameCapture provenance. Zero paid generation, no credits consumed.',
      summary: '从视频节点截取首帧/尾帧/当前帧/指定时刻，落 image 节点',
      parameters: Type.Object({
        source_node_id: Type.String({ description: 'Canvas video node id (never a raw URL)' }),
        mode: Type.Union([
          Type.Literal('first'),
          Type.Literal('last'),
          Type.Literal('current'),
          Type.Literal('at'),
        ]),
        scope: Type.Optional(Type.Union([Type.Literal('source'), Type.Literal('timeline')])),
        at_sec: Type.Optional(Type.Number()),
        playhead_sec: Type.Optional(Type.Number()),
        timeline_node_id: Type.Optional(Type.String()),
        clip_node_id: Type.Optional(Type.String()),
      }),
      execute: async (
        _id,
        p: {
          source_node_id: string
          mode: 'first' | 'last' | 'current' | 'at'
          scope?: 'source' | 'timeline'
          at_sec?: number
          playhead_sec?: number
          timeline_node_id?: string
          clip_node_id?: string
        },
        _u,
        tc: LnkpiToolContext,
      ): Promise<Result> => {
        try {
          const data = await client.post('/agent/internal/video-timeline/capture-frame', {
            sessionId: tc.sessionId,
            userId: tc.userId,
            nodeId: p.source_node_id,
            mode: p.mode,
            scope: p.scope,
            atSec: p.at_sec,
            playheadSec: p.playhead_sec,
            timelineNodeId: p.timeline_node_id,
            clipNodeId: p.clip_node_id,
          })
          return result({ ok: true, ...(data as object) })
        } catch (err) {
          return result({ ok: false, error: message(err) })
        }
      },
    },
  ]
}
