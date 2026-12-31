import { api } from '@/services/api'
import type { FrameCaptureMode, FrameCaptureScope } from '@lnkpi/shared'

export interface FrameCaptureRequest {
  sessionId: string
  /** 画布上 type==='video' 的节点 id；不接受裸 URL。 */
  nodeId: string
  mode: FrameCaptureMode
  scope?: FrameCaptureScope
  atSec?: number
  playheadSec?: number
  timelineNodeId?: string
  clipNodeId?: string
}

export interface FrameCaptureResponse {
  ok: true
  nodeId: string
  title: string
  atSec: number
  frameIndex: number
  frameRateEstimated: boolean
  deduped: boolean
  persistedUrl?: string
  width: number
  height: number
}

export interface FrameCaptureCallResult {
  ok: boolean
  result?: FrameCaptureResponse
  error?: string
}

/**
 * 浏览器帧截取入口：与 agent 通道共用服务端 VideoFrameCaptureService，
 * 只传 mode / 时刻 / 节点 id，绝不在前端用 canvas.toBlob 生成帧产物（spec §6.3 / §11.2）。
 */
export async function captureVideoFrame(input: FrameCaptureRequest): Promise<FrameCaptureCallResult> {
  if (!input.sessionId || !input.nodeId) return { ok: false, error: '缺少画布或视频节点' }
  try {
    const post = await api.post('/video-timeline/capture-frame', input)
    const body = post.data as Partial<FrameCaptureResponse> & { error?: string; message?: string }
    if (!body?.ok || !body.nodeId) {
      return { ok: false, error: body?.error ?? body?.message ?? '帧截取失败' }
    }
    return { ok: true, result: body as FrameCaptureResponse }
  } catch (err: unknown) {
    const e = err as { response?: { status?: number; data?: { message?: string; error?: string } }; message?: string }
    const status = e?.response?.status
    if (status === 503) return { ok: false, error: e.response?.data?.message ?? '服务端帧截取未启用' }
    return { ok: false, error: e?.response?.data?.error ?? e?.response?.data?.message ?? e?.message ?? '帧截取失败' }
  }
}

/** 前端时间码 mm:ss.ff（百分之一秒）→ 秒；不合法返回 null，绝不猜值。 */
export function parseTimecodeInput(raw: string): number | null {
  const m = /^(\d{1,3}):([0-5]\d)\.(\d{1,2})$/.exec(raw.trim())
  if (!m) return null
  const sec = Number(m[1]) * 60 + Number(m[2]) + Number(m[3].padEnd(2, '0')) / 100
  return Number.isFinite(sec) ? sec : null
}
