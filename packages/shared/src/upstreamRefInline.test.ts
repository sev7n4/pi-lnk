import { describe, expect, it } from 'vitest'
import {
  isUpstreamPassthroughHost,
  needsUpstreamRefInline,
  parseUploadRefPath,
  upstreamRefInlineIndexes,
} from './upstreamRefInline'

describe('parseUploadRefPath', () => {
  it('parses relative upload path', () => {
    expect(parseUploadRefPath('/api/uploads/u1/a.png')).toEqual({ userId: 'u1', fileName: 'a.png' })
  })

  it('parses absolute upload URL with query', () => {
    expect(
      parseUploadRefPath('http://119.29.173.89:8888/api/uploads/u1/a.png?v=1'),
    ).toEqual({ userId: 'u1', fileName: 'a.png' })
  })

  it('returns null for third-party CDN', () => {
    expect(parseUploadRefPath('https://cdn.example.com/a.png')).toBeNull()
  })
})

describe('needsUpstreamRefInline', () => {
  it('inlines lnkpi uploads regardless of host/port', () => {
    expect(needsUpstreamRefInline('/api/uploads/u/x.png')).toBe(true)
    expect(
      needsUpstreamRefInline('http://119.29.173.89:8888/api/uploads/u/x.png'),
    ).toBe(true)
    expect(needsUpstreamRefInline('https://app.example.com/api/uploads/u/x.png')).toBe(true)
  })

  it('passes through public HTTPS CDN on 443', () => {
    expect(needsUpstreamRefInline('https://platform-outputs.agnes-ai.space/out.png')).toBe(false)
    expect(needsUpstreamRefInline('https://cdn.example.com/ref.jpg')).toBe(false)
  })

  it('inlines non-standard ports and loopback', () => {
    expect(needsUpstreamRefInline('http://119.29.173.89:8888/other.png')).toBe(true)
    expect(needsUpstreamRefInline('http://127.0.0.1:3000/x.png')).toBe(true)
    expect(needsUpstreamRefInline('http://localhost/api/x.png')).toBe(true)
  })

  it('skips already inlined data URLs', () => {
    expect(needsUpstreamRefInline('data:image/png;base64,abc')).toBe(false)
  })
})

describe('upstreamRefInlineIndexes', () => {
  it('returns indexes needing inline only', () => {
    expect(
      upstreamRefInlineIndexes([
        'https://cdn.example/a.png',
        'http://119.29.173.89:8888/api/uploads/u/x.png',
      ]),
    ).toEqual([1])
  })
})

describe('isUpstreamPassthroughHost（平台自有产物域，2026-12-31）', () => {
  it('平台产物域及其子域 → 透传（真）', () => {
    expect(isUpstreamPassthroughHost('https://platform-outputs.agnes-ai.space/images/a.png')).toBe(true)
    expect(isUpstreamPassthroughHost('https://cos-platform-outputs.agnes-ai.cn/a.png')).toBe(true)
    expect(isUpstreamPassthroughHost('https://a.platform-outputs.agnes-ai.space/a.png')).toBe(true)
    expect(isUpstreamPassthroughHost('https://PLATFORM-OUTPUTS.AGNES-AI.SPACE/a.png')).toBe(true)
  })

  it('外域 CDN / 近似域 / 非法 URL → 不透传（假）', () => {
    expect(isUpstreamPassthroughHost('https://hima.auto/dam/a.jpg')).toBe(false)
    expect(isUpstreamPassthroughHost('https://platform-outputs.agnes-ai.space.evil.com/a.png')).toBe(false)
    expect(isUpstreamPassthroughHost('not a url')).toBe(false)
    expect(isUpstreamPassthroughHost('')).toBe(false)
  })
})
