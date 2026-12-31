import { describe, expect, it, vi } from 'vitest'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { GenerateAudioDto, StudioController } from './studio.controller'

/**
 * Seed-Audio 1.5 生成参数 DTO 透传回归锁（计划 2027-01-01 M2）。
 *
 * ① DTO 必须显式声明 Seed 字段（否则 ValidationPipe whitelist 会剥离 ⇒ 静默丢参）；
 * ② controller 必须把字段原样传给 studioService.generateAudio options。
 */

function makeController() {
  const studioService = { generateAudio: vi.fn(async () => ({ id: 'g1' })) }
  const controller = new StudioController(
    studioService as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  )
  return { controller, studioService }
}

const req = { user: { sub: 'u1' }, on: vi.fn() }

describe('GenerateAudioDto Seed 字段声明与 controller 透传', () => {
  it('DTO 保留全部 Seed 字段（whitelist 不剥离）且校验通过', async () => {
    const dto = plainToInstance(GenerateAudioDto, {
      text: '念一句',
      model: 'doubao-seed-audio-1-5',
      kind: 'design',
      taskType: 'reference_audio',
      voice: 'zh_female_vv_uranus_bigtts',
      include: ['video_url', 'subtitles.srt'],
      watermark: true,
      outputFormat: 'ogg_opus',
      sampleRate: 48000,
      speechRate: 10,
      loudnessRate: -5,
      pitchRate: 2,
      sessionId: 's1',
      nodeId: 'n1',
    })
    const errors = await validate(dto, { whitelist: true })
    expect(errors).toEqual([])
    expect(dto.taskType).toBe('reference_audio')
    expect(dto.include).toEqual(['video_url', 'subtitles.srt'])
    expect(dto.watermark).toBe(true)
    expect(dto.outputFormat).toBe('ogg_opus')
    expect(dto.sampleRate).toBe(48000)
    expect(dto.speechRate).toBe(10)
    expect(dto.loudnessRate).toBe(-5)
    expect(dto.pitchRate).toBe(2)
  })

  it('非法类型（sampleRate 字符串 / include 非字符串项）⇒ 校验报错', async () => {
    const dto = plainToInstance(GenerateAudioDto, {
      text: '念一句',
      sampleRate: '48000',
      include: [123],
    })
    const errors = await validate(dto, { whitelist: true })
    expect(errors.map((e) => e.property).sort()).toEqual(['include', 'sampleRate'])
  })

  it('controller.generateAudio 把 Seed 字段原样传入 studioService.generateAudio options', async () => {
    const { controller, studioService } = makeController()
    const dto = plainToInstance(GenerateAudioDto, {
      text: '念一句',
      model: 'doubao-seed-audio-1-5',
      kind: 'design',
      taskType: 'reference_audio',
      voice: 'zh_female_vv_uranus_bigtts',
      include: ['video_url'],
      watermark: true,
      outputFormat: 'ogg_opus',
      sampleRate: 48000,
      speechRate: 10,
      loudnessRate: -5,
      pitchRate: 2,
      sessionId: 's1',
      nodeId: 'n1',
    })
    await controller.generateAudio(req as never, dto)
    expect(studioService.generateAudio).toHaveBeenCalledTimes(1)
    const [userId, text, options] = studioService.generateAudio.mock.calls[0] as unknown as [
      string,
      string,
      Record<string, unknown>,
    ]
    expect(userId).toBe('u1')
    expect(text).toBe('念一句')
    expect(options).toMatchObject({
      model: 'doubao-seed-audio-1-5',
      kind: 'design',
      taskType: 'reference_audio',
      voice: 'zh_female_vv_uranus_bigtts',
      include: ['video_url'],
      watermark: true,
      outputFormat: 'ogg_opus',
      sampleRate: 48000,
      speechRate: 10,
      loudnessRate: -5,
      pitchRate: 2,
    })
  })
})
