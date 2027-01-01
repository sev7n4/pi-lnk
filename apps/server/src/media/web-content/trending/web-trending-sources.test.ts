import { describe, expect, it } from 'vitest'
import {
  mapBilibiliRanking,
  mapBilibiliSearch,
  mapDouyinHotList,
  mapFanqieRank,
  mapWeiboHotSearch,
  stripHtmlHighlight,
} from './web-trending-sources'

const NOW_SEC = 1_790_000_000

describe('mapDouyinHotList', () => {
  it('热度原值、榜单原序、URL 编码、resultKind=topic；缺 hot_value 剔除', () => {
    const out = mapDouyinHotList({
      status_code: 0,
      data: {
        word_list: [
          { word: '春日 穿搭', hot_value: 9_876_543, position: 3, event_time: NOW_SEC },
          { word: '无热度' },
          { word: '', hot_value: 100 },
          null,
        ],
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      title: '春日 穿搭',
      url: 'https://www.douyin.com/search/' + encodeURIComponent('春日 穿搭'),
      platform: 'douyin',
      resultKind: 'topic',
      order: 3,
      publishedAt: new Date(NOW_SEC * 1000).toISOString(),
    })
    expect(out[0]!.metrics).toEqual([
      { source: 'douyin.hot_list.hot_value', label: '热度值', value: 9_876_543 },
    ])
  })

  it('iesdouyin 备用接口（active_time，无 position）同口径映射', () => {
    const out = mapDouyinHotList({
      data: { word_list: [{ word: '备用词', hot_value: 12345, active_time: NOW_SEC }] },
    })
    expect(out).toHaveLength(1)
    expect(out[0]!.order).toBe(1)
    expect(out[0]!.resultKind).toBe('topic')
    expect(out[0]!.publishedAt).toBe(new Date(NOW_SEC * 1000).toISOString())
  })
})

describe('mapWeiboHotSearch', () => {
  it('ok!==1 返回空；hotgovs 不入候选；num 原值与 realpos 原序', () => {
    expect(mapWeiboHotSearch({ ok: 0, data: { realtime: [{ word: 'x', num: 1 }] } })).toEqual([])
    const out = mapWeiboHotSearch({
      ok: 1,
      data: {
        hotgovs: [{ word: '置顶政务', num: 99999999 }],
        realtime: [
          { word: '热门 A', word_scheme: '#热门 A#', num: 4_321_000, realpos: 2 },
          { word: '无热度' },
        ],
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      title: '热门 A',
      url: 'https://s.weibo.com/weibo?q=' + encodeURIComponent('#热门 A#'),
      platform: 'weibo',
      resultKind: 'topic',
      order: 2,
    })
    expect(out[0]!.metrics).toEqual([
      { source: 'weibo.hot_search.num', label: '热度值', value: 4_321_000 },
    ])
  })
})

describe('mapBilibiliRanking', () => {
  it('code!==0 返回空；与 popular 同口径且标 resultKind=media', () => {
    expect(mapBilibiliRanking({ code: -352 })).toEqual([])
    const out = mapBilibiliRanking({
      code: 0,
      data: {
        list: [{ bvid: 'BVrank', title: '排行视频', pubdate: NOW_SEC, stat: { view: 500, like: 20, danmaku: 3 } }],
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      url: 'https://www.bilibili.com/video/BVrank',
      platform: 'bilibili',
      resultKind: 'media',
      order: 1,
      publishedAt: new Date(NOW_SEC * 1000).toISOString(),
    })
    expect(out[0]!.metrics.map((m) => m.source)).toEqual([
      'bilibili.stat.view',
      'bilibili.stat.like',
      'bilibili.stat.danmaku',
    ])
  })
})

describe('stripHtmlHighlight / mapBilibiliSearch', () => {
  it('剥 <em class="keyword"> 与实体', () => {
    expect(stripHtmlHighlight('<em class="keyword">AI</em> &amp; <b>短剧</b> &#39;爆款&#39; &quot;测试&quot;')).toBe(
      "AI & 短剧 '爆款' \"测试\"",
    )
  })

  it('bvid → 标准视频 URL、play/like/danmaku/favorites 原值且缺字段不补 0、无 order、resultKind=media；非 video/无 bvid 剔除', () => {
    const out = mapBilibiliSearch({
      code: 0,
      data: {
        result: [
          {
            type: 'video',
            bvid: 'BVsearch1',
            title: '<em class="keyword">AI</em> 短剧 &amp; 分镜',
            pubdate: NOW_SEC,
            play: 123_456,
            like: 4_000,
            danmaku: 300,
            favorites: 200,
          },
          { type: 'video', bvid: 'BVsearch2', title: '无指标', pubdate: NOW_SEC },
          { type: 'bili_user', bvid: 'BVx', title: '用户卡片' },
          { type: 'video', title: '缺 bvid' },
        ],
      },
    })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      title: 'AI 短剧 & 分镜',
      url: 'https://www.bilibili.com/video/BVsearch1',
      platform: 'bilibili',
      resultKind: 'media',
      publishedAt: new Date(NOW_SEC * 1000).toISOString(),
    })
    expect(out[0]!.order).toBeUndefined()
    expect(out[0]!.metrics).toEqual([
      { source: 'bilibili.search.play', label: '播放', value: 123_456 },
      { source: 'bilibili.search.like', label: '点赞', value: 4_000 },
      { source: 'bilibili.search.danmaku', label: '弹幕', value: 300 },
      { source: 'bilibili.search.favorites', label: '收藏', value: 200 },
    ])
    expect(out[1]!.metrics).toEqual([])
  })
})

describe('mapFanqieRank（PUA fail-closed）', () => {
  it('书名 PUA 混淆超过阈值 ⇒ 整榜空，不输出不可读标题', () => {
    const out = mapFanqieRank({
      rank: {
        book_list: [
          { bookId: '123', bookName: '探\ue000郎\ue001\ue002\ue003\ue004', readCount: 999 },
          { bookId: '456', bookName: '可读书名', readCount: 100 },
        ],
      },
    })
    expect(out).toEqual([])
  })

  it('无 PUA 时按原序与在读/字数原值输出', () => {
    const out = mapFanqieRank({
      rank: {
        book_list: [{ bookId: '789', bookName: '可读书名', readCount: 5000, wordNumber: 120000 }],
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      url: 'https://fanqienovel.com/page/789',
      platform: 'fanqie',
      resultKind: 'media',
      order: 1,
    })
    expect(out[0]!.metrics.map((m) => m.value)).toEqual([5000, 120000])
  })
})
