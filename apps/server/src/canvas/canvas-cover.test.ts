import { describe, expect, it } from 'vitest'
import { readCover } from './canvas-cover'

const t = (iso: string) => ({ generationStartedAt: iso })

function canvas(nodes: unknown[]): string {
  return JSON.stringify({ nodes, edges: [] })
}

function node(id: string, type: string, data: Record<string, unknown>) {
  return { id, type, position: { x: 0, y: 0 }, data }
}

describe('readCover 四层优先级（C-1..C-3）', () => {
  it('C-1a: 最近成功视频的首帧优先于生成时间更晚的图片', () => {
    const raw = canvas([
      node('v1', 'video', { status: 'completed', url: 'https://cdn/v1.mp4', coverUrl: 'https://cdn/v1-first.png', ...t('2027-01-01T10:00:00Z') }),
      node('i1', 'image', { status: 'completed', url: 'https://cdn/i1.png', ...t('2027-01-01T12:00:00Z') }),
    ])
    expect(readCover(raw)).toEqual({ coverUrl: 'https://cdn/v1-first.png', coverNodeId: 'v1' })
  })

  it('C-1b: 无首帧产物时取最近成功图片；最新视频/音频不遮掉更早图片', () => {
    const raw = canvas([
      node('i1', 'image', { status: 'completed', url: 'https://cdn/i1.png', ...t('2027-01-01T10:00:00Z') }),
      node('v1', 'video', { status: 'completed', url: 'https://cdn/v1.mp4', ...t('2027-01-01T11:00:00Z') }),
      node('a1', 'audio', { status: 'completed', url: 'https://cdn/a1.wav', ...t('2027-01-01T12:00:00Z') }),
    ])
    expect(readCover(raw)).toEqual({ coverUrl: 'https://cdn/i1.png', coverNodeId: 'i1' })
  })

  it('C-2: frameCapture.sourceNodeId 抽帧 image 节点作为视频首帧，按时间倒序取最新', () => {
    const raw = canvas([
      node('v1', 'video', { status: 'completed', url: 'https://cdn/v1.mp4', coverUrl: 'https://cdn/v1-first.png', ...t('2027-01-01T10:00:00Z') }),
      node('f1', 'image', { status: 'completed', url: 'https://cdn/f1.png', frameCapture: { sourceNodeId: 'v1' }, ...t('2027-01-01T11:00:00Z') }),
      node('i1', 'image', { status: 'completed', url: 'https://cdn/i1.png', ...t('2027-01-01T12:00:00Z') }),
    ])
    expect(readCover(raw)).toEqual({ coverUrl: 'https://cdn/f1.png', coverNodeId: 'f1' })
  })

  it('C-2 反例：无 sourceNodeId 的普通图片不属于视频首帧层', () => {
    const raw = canvas([
      node('v1', 'video', { status: 'completed', url: 'https://cdn/v1.mp4', coverUrl: 'https://cdn/v1-first.png', ...t('2027-01-01T10:00:00Z') }),
      node('i1', 'image', { status: 'completed', url: 'https://cdn/i1.png', ...t('2027-01-01T12:00:00Z') }),
    ])
    expect(readCover(raw).coverNodeId).toBe('v1')
  })

  it('C-3: pinned 优先于一切自动层；节点删除或为视频时降级不裂图', () => {
    const raw = canvas([
      node('v1', 'video', { status: 'completed', url: 'https://cdn/v1.mp4', coverUrl: 'https://cdn/v1-first.png', ...t('2027-01-01T10:00:00Z') }),
      node('p1', 'image', { status: 'completed', url: 'https://cdn/pinned.png', ...t('2027-01-01T08:00:00Z') }),
    ])
    expect(readCover(raw, 'p1')).toEqual({ coverUrl: 'https://cdn/pinned.png', coverNodeId: 'p1' })
    expect(readCover(raw, 'deleted')).toEqual({ coverUrl: 'https://cdn/v1-first.png', coverNodeId: 'v1' })
    expect(readCover(raw, 'v1')).toEqual({ coverUrl: 'https://cdn/v1-first.png', coverNodeId: 'v1' })
  })

  it('排除 blob: 与未完成节点；缺 id 不参与候选', () => {
    const raw = canvas([
      node('b1', 'video', { status: 'completed', url: 'blob:https://lnkpi-web.vercel.app/abc', coverUrl: 'blob:https://x/def', ...t('2027-01-01T14:00:00Z') }),
      node('e1', 'image', { status: 'error', url: 'https://cdn/err.png', ...t('2027-01-01T13:00:00Z') }),
      { id: '', type: 'image', position: { x: 0, y: 0 }, data: { status: 'completed', url: 'https://cdn/noid.png', ...t('2027-01-01T12:00:00Z') } },
      node('ok', 'image', { status: 'completed', url: 'https://cdn/ok.png', ...t('2027-01-01T10:00:00Z') }),
    ])
    expect(readCover(raw)).toEqual({ coverUrl: 'https://cdn/ok.png', coverNodeId: 'ok' })
  })

  it('坏 JSON / null 降级为 null，不抛错', () => {
    expect(readCover('{not json', 'p1')).toEqual({ coverUrl: null, coverNodeId: null })
    expect(readCover(null)).toEqual({ coverUrl: null, coverNodeId: null })
    expect(readCover(canvas([]))).toEqual({ coverUrl: null, coverNodeId: null })
  })
})
