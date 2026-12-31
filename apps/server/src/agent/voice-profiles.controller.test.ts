import { describe, expect, it } from 'vitest'
import { VoiceProfilesController } from './voice-profiles.controller.js'

describe('VoiceProfilesController — 用户侧音色台账只读端点', () => {
  it('⭐ 只按 req.user.sub 查台账，且过滤掉无合规 refUrl 留痕的 cloned 音色', async () => {
    let seenWhere: unknown
    const prisma = {
      voiceProfileRecord: {
        findMany: async ({ where }: any) => {
          seenWhere = where
          return [
            { profileId: 'vp-cloned-ok', profileName: 'lnk-u1-voice', displayName: '林晚', source: 'cloned', refUrl: '/api/uploads/u1/voice.wav', createdAt: new Date(0) },
            { profileId: 'vp-cloned-bad', profileName: 'lnk-u1-bad', displayName: '坏留痕', source: 'cloned', refUrl: 'https://evil.example.com/a.wav', createdAt: new Date(0) },
            { profileId: 'vp-designed', profileName: 'lnk-u1-design', displayName: '设计音色', source: 'designed', refUrl: null, createdAt: new Date(0) },
          ]
        },
      },
    }
    const ctrl = new VoiceProfilesController(prisma as any)
    const res = await ctrl.list({ user: { sub: 'u-real' } } as any)
    expect(seenWhere).toEqual({ userId: 'u-real' })
    expect(res).toEqual({
      code: 0,
      message: 'ok',
      data: [
        { profileId: 'vp-cloned-ok', profileName: 'lnk-u1-voice', displayName: '林晚', source: 'cloned', refUrl: '/api/uploads/u1/voice.wav', createdAt: new Date(0) },
        { profileId: 'vp-designed', profileName: 'lnk-u1-design', displayName: '设计音色', source: 'designed', refUrl: null, createdAt: new Date(0) },
      ],
    })
  })
})
