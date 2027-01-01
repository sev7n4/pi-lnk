import { describe, expect, it } from 'vitest'
import { mergeProbedMedia, parseFfprobeJson, probeMediaFile } from './probe-media'

describe('probe-media', () => {
  it('parseFfprobeJson：取视频流宽高与 format 时长，非法 JSON 返回空对象', () => {
    expect(
      parseFfprobeJson(
        JSON.stringify({
          format: { duration: '12.345' },
          streams: [
            { codec_type: 'audio', codec_name: 'aac' },
            { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264' },
          ],
        }),
      ),
    ).toEqual({ durationSec: 12.35, width: 1280, height: 720, codec: 'h264' })
    expect(parseFfprobeJson('not json')).toEqual({})
  })

  it('probeMediaFile：ffprobe 失败返回空对象不抛', async () => {
    const res = await probeMediaFile('/nonexistent.mp4', async () => {
      throw new Error('ENOENT')
    })
    expect(res).toEqual({})
  })

  it('⭐ mergeProbedMedia：实测优先于适配器自报（生产缺陷回归：B 站 <=720p 实下 1280×720 却回执 1920×1080）', () => {
    expect(
      mergeProbedMedia(
        { durationSec: 185, width: 1920, height: 1080 },
        { durationSec: 184.5, width: 1280, height: 720, codec: 'h264' },
      ),
    ).toEqual({ durationSec: 184.5, width: 1280, height: 720 })
  })

  it('mergeProbedMedia：探测不到时逐字段回退自报，全部缺失返回空对象', () => {
    expect(mergeProbedMedia({ durationSec: 185, width: 1920 }, { codec: 'h264' })).toEqual({
      durationSec: 185,
      width: 1920,
    })
    expect(mergeProbedMedia({}, {})).toEqual({})
  })
})
