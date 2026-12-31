import { describe, expect, it } from 'vitest'
import {
  extractShareUrl,
  isShortLinkHost,
  normalizeUrl,
  platformOfRoute,
  routeByHost,
  unsupportedErrorCodeForHost,
} from './webContentRoute'

describe('extractShareUrl', () => {
  it('从抖音分享文本抽出 URL 并剥离尾随中文标点', () => {
    const text = '7.43 复制打开抖音，看看【某某】的作品 https://v.douyin.com/iYxxxxxx/ 复制此链接，打开Dou音搜索'
    expect(extractShareUrl(text)).toBe('https://v.douyin.com/iYxxxxxx/')
  })

  it('中文标点包裹与换行', () => {
    expect(extractShareUrl('看这个（https://www.bilibili.com/video/BV1rv2rzpEYd）好看')).toBe(
      'https://www.bilibili.com/video/BV1rv2rzpEYd',
    )
  })

  it('无 http(s) URL ⇒ null', () => {
    expect(extractShareUrl('8.23 复制打开，口令 abcdef')).toBeNull()
    expect(extractShareUrl('ftp://example.com/a.mp4')).toBeNull()
    expect(extractShareUrl('')).toBeNull()
  })
})

describe('normalizeUrl', () => {
  it('host 小写 + 去 hash + 剥离跟踪参数', () => {
    const out = normalizeUrl(
      'HTTPS://WWW.Bilibili.COM/video/BV1rv2rzpEYd?spm_id_from=333.1007&vd_source=abc&p=2#reply',
    )
    expect(out).toBe('https://www.bilibili.com/video/BV1rv2rzpEYd?p=2')
  })

  it('非法/非 http(s) ⇒ null', () => {
    expect(normalizeUrl('not a url')).toBeNull()
    expect(normalizeUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('routeByHost', () => {
  it('平台域路由', () => {
    expect(routeByHost('https://www.bilibili.com/video/BV1rv2rzpEYd')).toBe('bilibili')
    expect(routeByHost('https://b23.tv/abc')).toBe('bilibili')
    expect(routeByHost('https://v.douyin.com/iYxxxxxx/')).toBe('douyin')
    expect(routeByHost('https://fanqienovel.com/page/123')).toBe('fanqie')
    expect(routeByHost('https://novelquickapp.com/s/abc')).toBe('hongguo')
  })

  it('媒体直链与通用页', () => {
    expect(routeByHost('https://cdn.example.com/a/b.mp4')).toBe('direct')
    expect(routeByHost('https://cdn.example.com/a/b.MP3?x=1')).toBe('direct')
    expect(routeByHost('https://www.quanben.io/n/example/1.html')).toBe('generic-html')
  })

  it('已知不支持站点：YouTube/TikTok 是 egress_blocked，起点等是 unsupported_site', () => {
    expect(routeByHost('https://www.youtube.com/watch?v=abc')).toBe('unsupported')
    expect(unsupportedErrorCodeForHost('www.youtube.com')).toBe('egress_blocked')
    expect(routeByHost('https://www.qidian.com/book/1')).toBe('unsupported')
    expect(unsupportedErrorCodeForHost('www.qidian.com')).toBe('unsupported_site')
  })

  it('非法 URL ⇒ unsupported', () => {
    expect(routeByHost('nope')).toBe('unsupported')
    expect(routeByHost('file:///etc/passwd')).toBe('unsupported')
  })

  it('短链域名识别', () => {
    expect(isShortLinkHost('v.douyin.com')).toBe(true)
    expect(isShortLinkHost('b23.tv')).toBe(true)
    expect(isShortLinkHost('www.bilibili.com')).toBe(false)
  })

  it('平台名归一', () => {
    expect(platformOfRoute('bilibili')).toBe('bilibili')
    expect(platformOfRoute('generic-html')).toBe('direct')
    expect(platformOfRoute('direct')).toBe('direct')
  })
})
